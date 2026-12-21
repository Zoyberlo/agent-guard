#!/usr/bin/env node
'use strict';

// The bench: does a rule or an add-on make Claude Code cheaper per solved task without solving
// fewer? Tasks are fixes from a project's own history, each with a test that fails before the fix
// and passes after it. The agent starts on the commit before the fix with the task's description;
// only the test judges. Every task runs in every arm, the same number of times, so arms are
// compared in pairs. See bench/README.md.
//
//   node bench/bench.js mine <repo> [--all] [--max N]
//   node bench/bench.js verify <tasks.json> [--work DIR] [--only a,b]
//   node bench/bench.js run <tasks.json> <experiment.json> --out DIR [--work DIR] [--only a,b]
//                          [--runs N] [--stop-after-usd N] [--keep] [--dry]
//   node bench/bench.js report <out-dir> [--base ARM] [--long N] [--tasks] [--json]

const { execFileSync, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PLUGIN = path.join(__dirname, '..', 'plugins', 'agent-guard');
const TEST_FILE = /(^|\/)(tests?|__tests__|spec|specs)\/|\.(test|spec)\.[cm]?[jt]sx?$|Test\.php$|_test\.(go|py)$|(^|\/)test_[^/]*\.py$/i;
const CODE_FILE = /\.(php|[cm]?[jt]sx?|vue|py|go|rs|cs|java|kt|rb|sh|ps1|svelte)$/i;
const FIX_SUBJECT = /\bfix|bug|regress|broken|crash|виправ|исправ|помилк|баг/i;
const SHELL = process.platform === 'win32' ? true : '/bin/bash';

// Nobody is there to answer a prompt, so the session must be fenced in by settings instead. Claude
// Code's sandbox keeps what Bash writes inside the checkout, refuses to start without it, and never
// retries a command outside it; it does not cover Edit and Write, which acceptEdits allows inside
// the working directory only (in a headless session, anything else that needs a prompt is denied).
const SANDBOX = { enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false };

class BenchError extends Error {}

// ---------------------------------------------------------------- arguments

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const name = arg.slice(2);
    if (['all', 'keep', 'dry', 'tasks', 'json'].includes(name)) flags[name] = true;
    else if (i + 1 < argv.length) flags[name] = argv[++i];
    else throw new BenchError(`--${name} needs a value`);
  }
  return { positional, flags };
}

const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { throw new BenchError(`${file}: ${err.message}`); }
};

// ---------------------------------------------------------------- git

function git(cwd, args, options = {}) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: options.buffer ? 'buffer' : 'utf8',
    maxBuffer: 1 << 30,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// One bare copy of each source repository, made once and never shared with it: the owner's own
// checkout is only ever read.
function cacheRepo(work, repo) {
  const dir = path.join(work, 'repos', crypto.createHash('sha1').update(repo).digest('hex').slice(0, 12));
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    execFileSync('git', ['clone', '--quiet', '--bare', '--no-hardlinks', repo, dir], { stdio: ['ignore', 'pipe', 'pipe'] });
  }
  return dir;
}

function hasCommit(bare, sha) {
  try { git(bare, ['cat-file', '-e', `${sha}^{commit}`]); return true; } catch { return false; }
}

// ---------------------------------------------------------------- tasks

function loadTasks(file, only) {
  const doc = readJson(file);
  const defaults = doc.defaults || {};
  const dir = path.dirname(path.resolve(file));
  const ids = only ? new Set(String(only).split(',')) : null;
  const tasks = (doc.tasks || []).map((raw) => {
    const task = { ...defaults, ...raw, env: { ...(defaults.env || {}), ...(raw.env || {}) } };
    for (const field of ['id', 'repo', 'fix', 'test']) {
      if (!task[field]) throw new BenchError(`${file}: a task has no "${field}" (${JSON.stringify(raw).slice(0, 80)})`);
    }
    if (!/^[A-Za-z0-9._-]+$/.test(task.id)) throw new BenchError(`${file}: task id "${task.id}" may hold only letters, digits, ".", "_" and "-"`);
    if (!/^[a-z]+:\/\//i.test(task.repo) && !path.isAbsolute(task.repo)) task.repo = path.resolve(dir, task.repo);
    return task;
  });
  const seen = new Set();
  for (const task of tasks) {
    if (seen.has(task.id)) throw new BenchError(`${file}: task id "${task.id}" is used twice`);
    seen.add(task.id);
  }
  return ids ? tasks.filter((task) => ids.has(task.id)) : tasks;
}

// The facts of a task that come from git: the commit the agent starts on, the files the fix
// changed, the test files held back from the agent, and the description it is given.
function describe(work, task) {
  const bare = cacheRepo(work, task.repo);
  if (!hasCommit(bare, task.fix)) git(bare, ['fetch', '--quiet', 'origin', '+refs/heads/*:refs/heads/*']);
  if (!hasCommit(bare, task.fix)) throw new BenchError(`${task.id}: commit ${task.fix} is not in ${task.repo}`);
  const fix = git(bare, ['rev-parse', `${task.fix}^{commit}`]).trim();
  const base = git(bare, ['rev-parse', `${task.base || `${fix}^`}^{commit}`]).trim();
  const changed = git(bare, ['diff', '--no-renames', '--name-status', base, fix]).split('\n').filter(Boolean).map((line) => {
    const [status, file] = line.split('\t');
    return { status: status[0], file };
  });
  const tests = task.tests || changed.filter((c) => c.status !== 'D' && TEST_FILE.test(c.file)).map((c) => c.file);
  if (!tests.length) throw new BenchError(`${task.id}: the fix changes no test file; name the hidden tests in "tests"`);
  const prompt = task.prompt || git(bare, ['log', '-1', '--format=%B', fix]).trim();
  return { bare, fix, base, changed, tests, prompt };
}

// A checkout of the base commit with the history up to it and nothing after, so the agent cannot
// find the fix in git. Prepared once per task, with the task's setup run in it, then copied for
// every run.
function prepareBase(work, task, facts) {
  const dir = path.join(work, 'base', task.id);
  const stamp = path.join(work, 'base', `${task.id}.json`);
  const want = JSON.stringify({ base: facts.base, setup: task.setup || '', env: task.env });
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === want && fs.existsSync(dir)) return dir;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(stamp, { force: true });
  fs.mkdirSync(dir, { recursive: true });
  const ref = `refs/bench/${task.id}`;
  git(facts.bare, ['update-ref', ref, facts.base]);
  try {
    git(dir, ['init', '--quiet', '--initial-branch=main']);
    git(dir, ['fetch', '--quiet', '--no-tags', facts.bare, ref]);
    git(dir, ['checkout', '--quiet', '-B', 'main', 'FETCH_HEAD']);
    // FETCH_HEAD names the cached copy, whose history runs past the fix.
    fs.rmSync(path.join(dir, '.git', 'FETCH_HEAD'), { force: true });
  } finally {
    git(facts.bare, ['update-ref', '-d', ref]);
  }
  if (task.setup) {
    const result = shell(task.setup, dir, task.env, task.setupTimeout || 1800);
    if (result.code !== 0) throw new BenchError(`${task.id}: setup failed (exit ${result.code}):\n${tail(result.output, 40)}`);
  }
  fs.writeFileSync(stamp, want);
  return dir;
}

function shell(command, cwd, env, timeoutSec) {
  const started = Date.now();
  const result = spawnSync(command, {
    cwd,
    shell: SHELL,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    timeout: timeoutSec * 1000,
    killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    code: result.error ? (result.error.code === 'ETIMEDOUT' ? 'timeout' : -1) : result.status,
    output: `${result.stdout || ''}${result.stderr || ''}`,
    seconds: (Date.now() - started) / 1000,
  };
}

const tail = (text, lines = 20) => String(text).trimEnd().split('\n').slice(-lines).join('\n');

function copyTree(from, to) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
}

// Writes the files of the fix commit into a working tree: the hidden tests, or every file the fix
// changed when the whole fix is wanted.
function applyFromFix(dir, facts, files) {
  const removed = new Set(facts.changed.filter((c) => c.status === 'D').map((c) => c.file));
  for (const file of files) {
    const target = path.join(dir, file);
    if (removed.has(file)) { fs.rmSync(target, { force: true }); continue; }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, git(facts.bare, ['show', `${facts.fix}:${file}`], { buffer: true }));
  }
}

// ---------------------------------------------------------------- mine

function mine(repo, flags) {
  const max = Number(flags.max || 50);
  const log = execFileSync('git', ['-C', repo, 'log', '--no-merges', '--name-status', '--format=%x00%H%x01%P%x01%s'], {
    encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const tasks = [];
  for (const block of log.split('\0').slice(1)) {
    const [head, ...lines] = block.split('\n');
    const [sha, parents, subject] = head.split('\x01');
    if (!parents || parents.split(' ').length !== 1) continue;
    const changed = lines.filter(Boolean).map((line) => line.split('\t'));
    const tests = changed.filter(([status, file]) => status[0] !== 'D' && file && TEST_FILE.test(file)).map(([, file]) => file);
    const code = changed.filter(([, file]) => file && CODE_FILE.test(file) && !TEST_FILE.test(file)).length;
    if (!tests.length || !code) continue;
    if (!flags.all && !FIX_SUBJECT.test(subject)) continue;
    tasks.push({
      id: sha.slice(0, 10),
      repo: path.resolve(repo),
      fix: sha,
      prompt: execFileSync('git', ['-C', repo, 'log', '-1', '--format=%B', sha], { encoding: 'utf8' }).trim(),
      tests,
      codeFiles: code,
      test: '',
    });
    if (tasks.length >= max) break;
  }
  process.stderr.write(`${tasks.length} candidate task(s). Fill in "test", reword "prompt" as the problem rather than the fix, then run verify.\n`);
  process.stdout.write(`${JSON.stringify({ defaults: { setup: '', env: {} }, tasks }, null, 2)}\n`);
}

// ---------------------------------------------------------------- verify

function verify(tasksFile, flags) {
  const work = workDir(flags);
  const tasks = loadTasks(tasksFile, flags.only);
  let good = 0;
  for (const task of tasks) {
    let verdict;
    try {
      const facts = describe(work, task);
      const base = prepareBase(work, task, facts);
      const dir = path.join(work, 'verify', task.id);
      copyTree(base, dir);
      applyFromFix(dir, facts, facts.tests);
      const before = shell(task.test, dir, task.env, task.timeout || 900);
      applyFromFix(dir, facts, facts.changed.map((c) => c.file));
      const after = shell(task.test, dir, task.env, task.timeout || 900);
      fs.rmSync(dir, { recursive: true, force: true });
      if (before.code === 0) verdict = 'BAD   the hidden tests already pass before the fix';
      else if (before.code === 'timeout') verdict = 'BAD   the test timed out before the fix';
      else if (after.code !== 0) verdict = `BAD   the test fails after the fix too (exit ${after.code}):\n${tail(after.output, 12)}`;
      else { verdict = `ok    fails before, passes after (${after.seconds.toFixed(1)} s); ${facts.tests.length} hidden test file(s)`; good++; }
    } catch (err) {
      if (!(err instanceof BenchError)) throw err;
      verdict = `BAD   ${err.message}`;
    }
    console.log(`${task.id}  ${verdict}`);
  }
  console.log(`\n${good} of ${tasks.length} task(s) usable.`);
  return good === tasks.length ? 0 : 1;
}

// ---------------------------------------------------------------- run

function loadExperiment(file) {
  const exp = readJson(file);
  const dir = path.dirname(path.resolve(file));
  if (!exp.arms || Object.keys(exp.arms).length < 2) throw new BenchError(`${file}: an experiment needs at least two arms`);
  for (const [name, arm] of Object.entries(exp.arms)) {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new BenchError(`${file}: arm name "${name}" may hold only letters, digits, ".", "_" and "-"`);
    if (typeof arm.plugin === 'string') arm.plugin = path.resolve(dir, arm.plugin);
    else if (arm.plugin === true) arm.plugin = PLUGIN;
    for (const [rel, source] of Object.entries(arm.copy || {})) {
      arm.copy[rel] = path.resolve(dir, source);
      if (!fs.existsSync(arm.copy[rel])) throw new BenchError(`${file}: arm "${name}" copies ${source}, which does not exist`);
    }
  }
  const claude = exp.claude || process.env.AGENT_GUARD_BENCH_CLAUDE || 'claude';
  return {
    model: 'sonnet',
    effort: 'medium',
    maxBudgetUsd: 2,
    permissionMode: 'acceptEdits',
    sandbox: true,
    settingSources: 'project,local',
    timeoutSec: 3600,
    runs: 3,
    prompt: '{task}',
    ...exp,
    claude: Array.isArray(claude) ? claude : [claude],
  };
}

function claudeArgs(exp, arm, prompt) {
  const settings = { ...(exp.sandbox === false ? {} : { sandbox: SANDBOX }), ...(exp.settings || {}), ...(arm.settings || {}) };
  return [
    '-p', prompt,
    '--output-format', 'stream-json', '--verbose', '--include-hook-events',
    '--model', arm.model || exp.model,
    '--effort', arm.effort || exp.effort,
    '--max-budget-usd', String(exp.maxBudgetUsd),
    '--permission-mode', exp.permissionMode,
    '--setting-sources', exp.settingSources,
    '--strict-mcp-config',
    '--no-session-persistence',
    ...(Object.keys(settings).length ? ['--settings', JSON.stringify(settings)] : []),
    ...(arm.plugin ? ['--plugin-dir', arm.plugin] : []),
    ...(exp.args || []),
    ...(arm.args || []),
  ];
}

// Arms run in a different order for each task and run, decided by the names, so a drift during
// the round (a slower hour, a warmer cache) does not always land on the same arm.
function order(arms, key) {
  return arms
    .map((name) => ({ name, rank: crypto.createHash('sha1').update(`${key}:${name}`).digest('hex') }))
    .sort((a, b) => a.rank.localeCompare(b.rank))
    .map((entry) => entry.name);
}

// What a session's stream-json says: the result, the tools and skills used, the largest prompt
// sent, what the session started with, and every hook that ran. A hook that ran and let everything
// through still shows, so "saved nothing" is told apart from "never ran".
function parseStream(file) {
  const tools = {};
  const skills = {};
  const hooks = {};
  let result = null;
  let init = null;
  let maxPrompt = 0;
  let resetsAt = null;
  let lines = [];
  try { lines = fs.readFileSync(file, 'utf8').split('\n'); } catch {}
  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event.type === 'result') result = event;
    if (event.type === 'rate_limit_event' && event.rate_limit_info && event.rate_limit_info.status === 'rejected') {
      resetsAt = event.rate_limit_info.resetsAt || null;
    }
    if (event.type === 'system' && event.subtype === 'init') {
      init = {
        model: event.model,
        permissionMode: event.permissionMode,
        plugins: (event.plugins || []).filter((p) => p.path !== 'builtin').map((p) => `${p.name}@${p.version || '?'}`).sort(),
      };
    }
    if (event.type === 'system' && event.subtype === 'hook_response') {
      const hook = hooks[event.hook_name] || (hooks[event.hook_name] = { runs: 0, nonzero: 0 });
      hook.runs++;
      if (event.exit_code !== 0) hook.nonzero++;
    }
    if (event.type !== 'assistant' || !event.message) continue;
    const usage = event.message.usage;
    if (usage) {
      maxPrompt = Math.max(maxPrompt, (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0));
    }
    for (const block of event.message.content || []) {
      if (block.type !== 'tool_use') continue;
      tools[block.name] = (tools[block.name] || 0) + 1;
      if (block.name === 'Skill' && block.input && block.input.skill) skills[block.input.skill] = (skills[block.input.skill] || 0) + 1;
    }
  }
  return { result, init, tools, skills, hooks, maxPrompt, resetsAt };
}

// What the agent changed, against the commit it started on: committed or not, new files included,
// and the files the arm itself wrote or the hooks logged to left out.
function changeSize(dir, base, skip) {
  try {
    const untracked = git(dir, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
    if (untracked.length) git(dir, ['add', '--intent-to-add', '--', ...untracked]);
    let files = 0, added = 0, deleted = 0;
    const exclude = skip.map((rel) => `:(exclude)${rel}`);
    for (const line of git(dir, ['diff', '--numstat', base, '--', '.', ...exclude]).split('\n').filter(Boolean)) {
      const [a, d] = line.split('\t');
      files++;
      added += Number(a) || 0;
      deleted += Number(d) || 0;
    }
    return { files, added, deleted };
  } catch {
    return null;
  }
}

function guardVerdicts(dir, logs) {
  const counts = {};
  for (const rel of logs) {
    let text = '';
    try { text = fs.readFileSync(path.join(dir, rel), 'utf8'); } catch { continue; }
    for (const line of text.split('\n').filter(Boolean)) {
      const [, verdict, id] = line.split('\t');
      if (!verdict) continue;
      const key = `${verdict} ${id || ''}`.trim();
      counts[key] = (counts[key] || 0) + 1;
    }
  }
  return counts;
}

// Files and folders an arm brings in from outside, such as a project's context files and the
// knowledge base they point to. Copy them from a snapshot, so every run sees the same ones.
function copyArmFiles(dir, copies) {
  for (const [rel, source] of Object.entries(copies || {})) {
    const target = path.join(dir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(source, target, { recursive: true, verbatimSymlinks: true });
  }
}

function writeArmFiles(dir, files) {
  for (const [rel, body] of Object.entries(files || {})) {
    const target = path.join(dir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof body === 'string' ? body : `${JSON.stringify(body, null, 2)}\n`);
  }
}

function run(tasksFile, expFile, flags) {
  if (!flags.out) throw new BenchError('run needs --out DIR: the results of a round, kept outside the repository');
  const work = workDir(flags);
  const tasks = loadTasks(tasksFile, flags.only);
  const exp = loadExperiment(expFile);
  const runs = Number(flags.runs || exp.runs);
  const stopAfter = flags['stop-after-usd'] ? Number(flags['stop-after-usd']) : Infinity;
  const arms = Object.keys(exp.arms);
  const out = path.resolve(flags.out);

  if (flags.dry) {
    console.log(`${tasks.length} task(s) × ${arms.length} arms × ${runs} run(s) = ${tasks.length * arms.length * runs} sessions, each stopped at $${exp.maxBudgetUsd}.`);
    for (const name of arms) console.log(`\n${name}:\n  ${[...exp.claude, ...claudeArgs(exp, exp.arms[name], '<task>')].join(' ')}`);
    return 0;
  }

  const version = spawnSync(exp.claude[0], [...exp.claude.slice(1), '--version'], { encoding: 'utf8' });
  if (version.error || version.status !== 0) throw new BenchError(`cannot run ${exp.claude.join(' ')} --version: ${version.error ? version.error.message : version.stderr}`);
  const claudeVersion = version.stdout.trim();
  let spent = 0;

  for (const task of tasks) {
    let facts, base;
    try {
      facts = describe(work, task);
      base = prepareBase(work, task, facts);
    } catch (err) {
      if (!(err instanceof BenchError)) throw err;
      console.log(`${task.id}: skipped, ${err.message}`);
      continue;
    }
    for (let k = 1; k <= runs; k++) {
      const sequence = order(arms, `${task.id}:${k}`);
      for (const [position, name] of sequence.entries()) {
        const file = path.join(out, task.id, `${name}.${k}.json`);
        if (fs.existsSync(file)) continue;
        if (spent >= stopAfter) {
          console.log(`stopped: $${spent.toFixed(2)} spent, the limit was $${stopAfter}. Run again to go on from here.`);
          return 0;
        }
        const arm = exp.arms[name];
        const dir = path.join(work, 'runs', `${task.id}.${name}.${k}`);
        copyTree(base, dir);
        copyArmFiles(dir, arm.copy);
        writeArmFiles(dir, arm.files);
        const prompt = (arm.prompt || exp.prompt).split('{task}').join(facts.prompt);
        const stream = path.join(out, task.id, `${name}.${k}.stream.jsonl`);
        fs.mkdirSync(path.dirname(stream), { recursive: true });
        const fd = fs.openSync(stream, 'w');
        const started = Date.now();
        const session = spawnSync(exp.claude[0], [...exp.claude.slice(1), ...claudeArgs(exp, arm, prompt)], {
          cwd: dir,
          env: { ...process.env, ...(exp.env || {}), ...(arm.env || {}), ...task.env },
          stdio: ['ignore', fd, fd],
          timeout: exp.timeoutSec * 1000,
          killSignal: 'SIGKILL',
        });
        fs.closeSync(fd);
        const seconds = (Date.now() - started) / 1000;
        const { result, init, tools, skills, hooks, maxPrompt, resetsAt } = parseStream(stream);
        // The API refused the session, at its start or half way: a usage limit, an overload. It says
        // nothing about the arm, and the sessions after it would be refused too, so nothing is
        // recorded and the round stops; run it again later and it starts from this session.
        if (result && (result.terminal_reason === 'api_error' || result.api_error_status)) {
          fs.renameSync(stream, stream.replace(/\.stream\.jsonl$/, '.refused.jsonl'));
          if (!flags.keep) fs.rmSync(dir, { recursive: true, force: true });
          const when = resetsAt ? `; the limit resets at ${new Date(resetsAt * 1000).toISOString()}` : '';
          console.log(`stopped: the API refused ${task.id} ${name} #${k} (${result.api_error || 'api error'}, status ${result.api_error_status || '?'})${when}. Nothing was recorded for it; run again to go on from there. $${spent.toFixed(3)} spent in this round.`);
          return 3;
        }
        const logs = arm.logs || exp.logs || ['.claude/agent-guard.log'];
        const changed = changeSize(dir, facts.base, [...Object.keys(arm.files || {}), ...Object.keys(arm.copy || {}), ...logs]);
        const guard = guardVerdicts(dir, logs);
        applyFromFix(dir, facts, facts.tests);
        const judged = shell(task.test, dir, task.env, task.timeout || 900);
        const usage = (result && result.usage) || {};
        const record = {
          task: task.id,
          arm: name,
          run: k,
          position,
          claudeVersion,
          model: arm.model || exp.model,
          effort: arm.effort || exp.effort,
          startedAt: new Date(started).toISOString(),
          seconds,
          exit: session.error ? (session.error.code === 'ETIMEDOUT' ? 'timeout' : session.error.message) : session.status,
          outcome: result ? result.subtype || (result.is_error ? 'error' : 'success') : 'no result',
          solved: judged.code === 0,
          testSeconds: judged.seconds,
          costUsd: result ? result.total_cost_usd || 0 : null,
          turns: result ? result.num_turns : null,
          tokens: {
            input: usage.input_tokens || 0,
            cacheWrite: usage.cache_creation_input_tokens || 0,
            cacheRead: usage.cache_read_input_tokens || 0,
            output: usage.output_tokens || 0,
          },
          maxPromptTokens: maxPrompt,
          started: init,
          tools,
          skills,
          hooks,
          guard,
          changed,
        };
        fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
        fs.writeFileSync(path.join(out, task.id, `${name}.${k}.test.txt`), tail(judged.output, 200));
        if (!flags.keep) fs.rmSync(dir, { recursive: true, force: true });
        spent += record.costUsd || 0;
        console.log(`${task.id} ${name} #${k}: ${record.solved ? 'solved' : 'not solved'}, $${(record.costUsd || 0).toFixed(3)}, ${record.turns ?? '?'} turns, ${seconds.toFixed(0)} s (${record.outcome})`);
      }
    }
  }
  console.log(`done: $${spent.toFixed(3)} spent in this round.`);
  return 0;
}

// ---------------------------------------------------------------- statistics

function median(values) {
  const sorted = values.filter((v) => typeof v === 'number' && !Number.isNaN(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Two-sided exact binomial test with p = 1/2: the sign test on pairs where the arms disagree.
function signTest(wins, losses) {
  const n = wins + losses;
  if (!n) return 1;
  const k = Math.min(wins, losses);
  let tailP = 0;
  let c = 1;
  for (let i = 0; i <= k; i++) {
    if (i > 0) c = (c * (n - i + 1)) / i;
    tailP += c;
  }
  return Math.min(1, (2 * tailP) / 2 ** n);
}

// Wilcoxon signed-rank test, two-sided and exact: zero differences are dropped, tied ranks share
// their mean, and the null distribution is counted over every sign assignment.
function wilcoxon(diffs) {
  const nonzero = diffs.filter((d) => d !== 0).map((d) => ({ d, a: Math.abs(d) })).sort((x, y) => x.a - y.a);
  const n = nonzero.length;
  if (!n) return { n: 0, p: 1 };
  const ranks = new Array(n);
  for (let i = 0; i < n;) {
    let j = i;
    while (j + 1 < n && nonzero[j + 1].a === nonzero[i].a) j++;
    for (let m = i; m <= j; m++) ranks[m] = i + j + 2; // doubled mean rank, an integer
    i = j + 1;
  }
  const total = ranks.reduce((s, r) => s + r, 0);
  const plus = nonzero.reduce((s, x, i) => s + (x.d > 0 ? ranks[i] : 0), 0);
  const counts = new Float64Array(total + 1);
  counts[0] = 1;
  for (const r of ranks) for (let s = total; s >= r; s--) counts[s] += counts[s - r];
  const all = 2 ** n;
  let below = 0, above = 0;
  for (let s = 0; s <= total; s++) {
    if (s <= plus) below += counts[s];
    if (s >= plus) above += counts[s];
  }
  return { n, p: Math.min(1, (2 * Math.min(below, above)) / all) };
}

// ---------------------------------------------------------------- report

function loadResults(out) {
  const results = [];
  for (const task of fs.existsSync(out) ? fs.readdirSync(out) : []) {
    const dir = path.join(out, task);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const file of fs.readdirSync(dir)) {
      if (/\.\d+\.json$/.test(file)) results.push(readJson(path.join(dir, file)));
    }
  }
  return results;
}

function summarize(results, flags) {
  const long = Number(flags.long || 200000);
  const arms = [...new Set(results.map((r) => r.arm))].sort();
  if (arms.length < 2) throw new BenchError(`the results hold ${arms.length} arm(s); a comparison needs two`);
  const baseArm = flags.base || (arms.includes('control') ? 'control' : arms[0]);
  if (!arms.includes(baseArm)) throw new BenchError(`no arm named "${baseArm}" in the results`);
  const newInput = (r) => r.tokens.input + r.tokens.cacheWrite;
  const perArm = {};
  for (const arm of arms) {
    const rs = results.filter((r) => r.arm === arm);
    const solved = rs.filter((r) => r.solved).length;
    const cost = rs.reduce((s, r) => s + (r.costUsd || 0), 0);
    const tools = {};
    const guard = {};
    const hooks = {};
    for (const r of rs) {
      for (const [k, v] of Object.entries(r.tools || {})) tools[k] = (tools[k] || 0) + v;
      for (const [k, v] of Object.entries(r.guard || {})) guard[k] = (guard[k] || 0) + v;
      for (const [k, v] of Object.entries(r.hooks || {})) {
        const h = hooks[k] || (hooks[k] = { runs: 0, nonzero: 0 });
        h.runs += v.runs;
        h.nonzero += v.nonzero;
      }
    }
    const started = (pick) => [...new Set(rs.map((r) => (r.started ? pick(r.started) : 'not reported')))].sort();
    perArm[arm] = {
      runs: rs.length,
      solved,
      solveRate: rs.length ? solved / rs.length : null,
      costUsd: cost,
      costPerSolved: solved ? cost / solved : null,
      medianCost: median(rs.map((r) => r.costUsd)),
      medianTurns: median(rs.map((r) => r.turns)),
      medianNewInput: median(rs.map(newInput)),
      medianCacheRead: median(rs.map((r) => r.tokens.cacheRead)),
      medianOutput: median(rs.map((r) => r.tokens.output)),
      longContextRuns: rs.filter((r) => r.maxPromptTokens > long).length,
      toolsPerRun: Object.fromEntries(Object.entries(tools).sort().map(([k, v]) => [k, +(v / rs.length).toFixed(2)])),
      hooks,
      guard,
      plugins: started((i) => i.plugins.join(', ') || 'none'),
      startedModels: started((i) => i.model),
      permissionModes: started((i) => i.permissionMode),
    };
  }
  const comparisons = {};
  for (const arm of arms.filter((a) => a !== baseArm)) {
    const pairs = [];
    let excluded = 0;
    for (const a of results.filter((r) => r.arm === baseArm)) {
      const b = results.find((r) => r.arm === arm && r.task === a.task && r.run === a.run);
      if (!b) continue;
      if (a.maxPromptTokens > long || b.maxPromptTokens > long) { excluded++; continue; }
      pairs.push({ a, b });
    }
    const costDiffs = pairs.map(({ a, b }) => (b.costUsd || 0) - (a.costUsd || 0));
    const relDiffs = pairs.filter(({ a }) => a.costUsd > 0).map(({ a, b }) => ((b.costUsd || 0) - a.costUsd) / a.costUsd);
    const onlyBase = pairs.filter(({ a, b }) => a.solved && !b.solved).length;
    const onlyArm = pairs.filter(({ a, b }) => !a.solved && b.solved).length;
    comparisons[arm] = {
      pairs: pairs.length,
      excludedLongContext: excluded,
      medianCostDiffUsd: median(costDiffs),
      medianCostDiffRelative: median(relDiffs),
      costP: wilcoxon(costDiffs).p,
      newInputP: wilcoxon(pairs.map(({ a, b }) => newInput(b) - newInput(a))).p,
      solvedOnlyByBase: onlyBase,
      solvedOnlyByArm: onlyArm,
      solveP: signTest(onlyBase, onlyArm),
    };
  }
  const versions = [...new Set(results.map((r) => r.claudeVersion))];
  const models = [...new Set(results.map((r) => `${r.model}/${r.effort}`))];
  const tasks = [...new Set(results.map((r) => r.task))].length;
  return { baseArm, tasks, versions, models, perArm, comparisons };
}

const money = (v) => (v == null ? '–' : `$${v.toFixed(3)}`);
const pct = (v) => (v == null ? '–' : `${(v * 100).toFixed(1)}%`);
const num = (v) => (v == null ? '–' : Math.round(v).toLocaleString('en-US'));
const pval = (p) => (p < 0.001 ? '<0.001' : p.toFixed(3));

function report(out, flags) {
  const results = loadResults(path.resolve(out));
  if (!results.length) throw new BenchError(`no results in ${out}`);
  const s = summarize(results, flags);
  if (flags.json) { console.log(JSON.stringify(s, null, 2)); return 0; }
  const arms = Object.keys(s.perArm);
  const lines = [];
  lines.push(`${s.tasks} task(s); Claude Code ${s.versions.join(', ')}; ${s.models.join(', ')}. Base arm: ${s.baseArm}.`, '');
  const sameStart = (key) => new Set(arms.map((a) => s.perArm[a][key].join(' / '))).size === 1;
  if (!sameStart('startedModels') || !sameStart('permissionModes')) {
    lines.push('**The arms did not start alike** (model or permission mode differ): the comparison below is not a fair one.', '');
  }
  lines.push(`| | ${arms.join(' | ')} |`, `|---|${arms.map(() => '---').join('|')}|`);
  const row = (label, f) => lines.push(`| ${label} | ${arms.map((a) => f(s.perArm[a])).join(' | ')} |`);
  row('runs', (a) => a.runs);
  row('solved', (a) => `${a.solved} (${pct(a.solveRate)})`);
  row('**cost per solved task**', (a) => `**${money(a.costPerSolved)}**`);
  row('median cost per run', (a) => money(a.medianCost));
  row('median turns', (a) => a.medianTurns ?? '–');
  row('median new input tokens', (a) => num(a.medianNewInput));
  row('median cache reads', (a) => num(a.medianCacheRead));
  row('median output tokens', (a) => num(a.medianOutput));
  row('runs past the long-context line', (a) => a.longContextRuns);
  row('plugins loaded', (a) => a.plugins.join(' / '));
  const hookNames = [...new Set(arms.flatMap((a) => Object.keys(s.perArm[a].hooks)))].sort();
  for (const hook of hookNames) {
    row(`${hook} hook runs (not 0 exit)`, (a) => (a.hooks[hook] ? `${a.hooks[hook].runs} (${a.hooks[hook].nonzero})` : 0));
  }
  const toolNames = [...new Set(arms.flatMap((a) => Object.keys(s.perArm[a].toolsPerRun)))].sort();
  for (const tool of toolNames) row(`${tool} calls per run`, (a) => a.toolsPerRun[tool] ?? 0);
  lines.push('');
  for (const [arm, c] of Object.entries(s.comparisons)) {
    lines.push(`**${arm} against ${s.baseArm}**, ${c.pairs} pair(s)${c.excludedLongContext ? `, ${c.excludedLongContext} left out for crossing the long-context line` : ''}:`);
    lines.push(`- cost per run: median change ${money(c.medianCostDiffUsd)} (${pct(c.medianCostDiffRelative)}), Wilcoxon p = ${pval(c.costP)}; new input tokens p = ${pval(c.newInputP)}`);
    lines.push(`- solved by one arm only: ${s.baseArm} ${c.solvedOnlyByBase}, ${arm} ${c.solvedOnlyByArm}, sign test p = ${pval(c.solveP)}`);
  }
  const guarded = arms.filter((a) => Object.keys(s.perArm[a].guard).length);
  if (guarded.length) {
    lines.push('', 'Hook verdicts logged:');
    for (const a of guarded) lines.push(`- ${a}: ${Object.entries(s.perArm[a].guard).map(([k, v]) => `${k} ×${v}`).join(', ')}`);
  } else {
    lines.push('', 'No hook verdict was logged in any arm.');
  }
  if (flags.tasks) {
    lines.push('', '| task | arm | run | solved | cost | turns |', '|---|---|---|---|---|---|');
    for (const r of results.sort((x, y) => x.task.localeCompare(y.task) || x.run - y.run || x.arm.localeCompare(y.arm))) {
      lines.push(`| ${r.task} | ${r.arm} | ${r.run} | ${r.solved ? 'yes' : 'no'} | ${money(r.costUsd)} | ${r.turns ?? '–'} |`);
    }
  }
  console.log(lines.join('\n'));
  return 0;
}

// ---------------------------------------------------------------- main

// Not under the temp directory: the sandbox lets a session write there, and the work directory holds
// the bare copies, whose history runs past every fix.
const workDir = (flags) => path.resolve(flags.work || (process.platform === 'win32'
  ? path.join(os.tmpdir(), 'agent-guard-bench')
  : path.join(os.homedir(), '.cache', 'agent-guard-bench')));

function main(argv) {
  const [command, ...rest] = argv;
  const { positional, flags } = parseArgs(rest);
  switch (command) {
    case 'mine':
      if (positional.length !== 1) throw new BenchError('usage: mine <repo> [--all] [--max N]');
      mine(positional[0], flags);
      return 0;
    case 'verify':
      if (positional.length !== 1) throw new BenchError('usage: verify <tasks.json> [--work DIR] [--only a,b]');
      return verify(positional[0], flags);
    case 'run':
      if (positional.length !== 2) throw new BenchError('usage: run <tasks.json> <experiment.json> --out DIR');
      return run(positional[0], positional[1], flags);
    case 'report':
      if (positional.length !== 1) throw new BenchError('usage: report <out-dir> [--base ARM] [--long N] [--tasks] [--json]');
      return report(positional[0], flags);
    default:
      throw new BenchError('usage: bench.js mine|verify|run|report …  (see bench/README.md)');
  }
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof BenchError)) throw err;
    process.stderr.write(`bench: ${err.message}\n`);
    process.exitCode = 2;
  }
}

module.exports = { median, signTest, wilcoxon, summarize, parseStream, order, main };
