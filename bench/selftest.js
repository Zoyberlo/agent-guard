#!/usr/bin/env node
'use strict';

// Self-test for the bench. A throwaway repository with a bug, its fix and a commit after it, and a
// stand-in for claude that fixes the bug in one arm only, so the whole round (verify, run, report)
// runs in seconds and spends nothing. Usage: node bench/selftest.js

const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { median, signTest, wilcoxon } = require('./bench');

const BENCH = path.join(__dirname, 'bench.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-guard-bench-test-'));
let passed = 0;
let failed = 0;

function check(label, ok, detail) {
  if (ok) { passed++; console.log(`  ok   ${label}`); }
  else { failed++; console.log(`  FAIL ${label}${detail ? `\n       ${String(detail).split('\n').join('\n       ')}` : ''}`); }
}

const near = (a, b) => Math.abs(a - b) < 1e-9;

// ---------------------------------------------------------------- statistics

console.log('statistics');
check('median of an odd and an even count', median([3, 1, 2]) === 2 && median([4, 1, 3, 2]) === 2.5);
check('median skips what is not a number', median([null, 1, undefined, 3]) === 2 && median([]) === null);
check('sign test: 6 of 6 one way is p = 2/64', near(signTest(0, 6), 2 / 64));
check('sign test: an even split is p = 1, no pairs is p = 1', signTest(3, 3) === 1 && signTest(0, 0) === 1);
check('Wilcoxon: six differences one way is p = 2/64', near(wilcoxon([1, 2, 3, 4, 5, 6]).p, 2 / 64));
check('Wilcoxon: zeros dropped, n counts the rest', wilcoxon([0, 0, 1, -1]).n === 2);
check('Wilcoxon: tied ranks still give a p between 0 and 1', (() => { const { p } = wilcoxon([1, 1, -1, 2, 2, 3]); return p > 0 && p <= 1; })());
check('Wilcoxon: a balanced set is p = 1', wilcoxon([1, -1, 2, -2]).p === 1);

// ---------------------------------------------------------------- a repository with a fix in it

const src = path.join(root, 'src');
fs.mkdirSync(src);
const g = (...args) => execFileSync('git', ['-C', src, '-c', 'user.name=bench', '-c', 'user.email=bench@example.invalid', ...args], { encoding: 'utf8' }).trim();
const write = (rel, body) => { fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true }); fs.writeFileSync(path.join(src, rel), body); };
const commit = (message) => { g('add', '-A'); g('commit', '-q', '-m', message); return g('rev-parse', 'HEAD'); };

g('init', '-q', '--initial-branch=main');
write('lib.js', 'module.exports = (a, b) => a - b;\n');
commit('Add the add function');
write('notes.txt', 'notes\n');
commit('Add notes');
write('lib.js', 'module.exports = (a, b) => a + b;\n');
write('test/add.test.js', "const add = require('../lib');\nprocess.exit(add(2, 3) === 5 ? 0 : 1);\n");
const fixAdd = commit('Fix add: it subtracted\n\nadd(2, 3) gave -1.');
write('later.txt', 'after the fix\n');
commit('A commit after the fix');
write('other.js', 'module.exports = 1;\n');
write('test/noop.test.js', 'process.exit(0);\n');
const fixNoop = commit('Fix nothing: the test passes either way');

const tasksFile = path.join(root, 'tasks.json');
fs.writeFileSync(tasksFile, JSON.stringify({
  tasks: [
    { id: 'add', repo: 'src', fix: fixAdd, test: 'node test/add.test.js' },
    { id: 'noop', repo: 'src', fix: fixNoop, test: 'node test/noop.test.js' },
  ],
}));

// ---------------------------------------------------------------- the stand-in for claude

const fake = path.join(root, 'fake-claude.js');
fs.writeFileSync(fake, `
const fs = require('fs');
const { execFileSync } = require('child_process');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('9.9.9 (fake)'); process.exit(0); }
const out = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
const plugins = [{ name: 'builtin-thing', path: 'builtin' }];
if (args.includes('--plugin-dir')) plugins.push({ name: 'agent-guard', path: args[args.indexOf('--plugin-dir') + 1], version: '0.4.0' });
out({ type: 'system', subtype: 'probe', knowledge: fs.existsSync('.agent/INDEX.md') && fs.existsSync('CLAUDE.md') });
out({ type: 'system', subtype: 'init', args, model: 'claude-fake-1', permissionMode: process.env.FAKE_MODE || 'bypassPermissions', plugins });
if (args.includes('--plugin-dir')) {
  out({ type: 'system', subtype: 'hook_response', hook_name: 'PreToolUse:Bash', exit_code: 0 });
  out({ type: 'system', subtype: 'hook_response', hook_name: 'PreToolUse:Bash', exit_code: 2 });
}
if (process.env.FAKE_LIMIT_FILE && fs.existsSync(process.env.FAKE_LIMIT_FILE)) {
  out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1798000000 } });
  out({ type: 'result', subtype: 'success', is_error: true, terminal_reason: 'api_error', api_error_status: 429, api_error: 'usage_limit_reached', total_cost_usd: 0, num_turns: 1 });
  process.exit(1);
}
const history = execFileSync('git', ['log', '--all', '--format=%s'], { encoding: 'utf8' });
const leaks = [];
if (fs.existsSync('test/add.test.js')) leaks.push('the hidden test is in the tree');
if (/after the fix|Fix add/.test(history)) leaks.push('git history runs past the base');
if (fs.existsSync('.git/FETCH_HEAD')) leaks.push('FETCH_HEAD names the cache');
if (leaks.length) { out({ type: 'result', subtype: 'error', is_error: true, result: leaks.join('; ') }); process.exit(3); }
if (process.env.FAKE_FIX) fs.writeFileSync('lib.js', 'module.exports = (a, b) => a + b;\\n');
if (fs.existsSync('.claude/agent-guard.json')) fs.appendFileSync('.claude/agent-guard.log', '2026-01-01T00:00:00Z\\tBLOCK\\tfake-rule\\tx\\n');
const usage = { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: Number(process.env.FAKE_READ || 1000), output_tokens: 50 };
out({ type: 'assistant', message: { usage, content: [
  { type: 'tool_use', name: 'Read', input: {} },
  { type: 'tool_use', name: 'Skill', input: { skill: 'probe' } },
  ...(process.env.FAKE_FIX ? [{ type: 'tool_use', name: 'Edit', input: {} }] : []),
] } });
out({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: Number(process.env.FAKE_COST), num_turns: 3, usage });
`);

fs.mkdirSync(path.join(root, 'context', '.agent'), { recursive: true });
fs.writeFileSync(path.join(root, 'context', '.agent', 'INDEX.md'), '# index\n');
fs.writeFileSync(path.join(root, 'context', 'CLAUDE.md'), 'Read .agent/INDEX.md first.\n');

const expFile = path.join(root, 'experiment.json');
fs.writeFileSync(expFile, JSON.stringify({
  claude: [process.execPath, fake],
  runs: 2,
  arms: {
    control: { env: { FAKE_COST: '0.2' } },
    treated: { plugin: true, env: { FAKE_FIX: '1', FAKE_COST: '0.1', FAKE_READ: '150000' }, files: { '.claude/agent-guard.json': { extends: ['baseline'] } }, copy: { '.agent': 'context/.agent', 'CLAUDE.md': 'context/CLAUDE.md' } },
  },
}));

const work = path.join(root, 'work');
const bench = (...args) => {
  const r = spawnSync(process.execPath, [BENCH, ...args, ...(['mine', 'report'].includes(args[0]) ? [] : ['--work', work])], { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
};

// ---------------------------------------------------------------- mine and verify

console.log('mine and verify');
{
  const r = bench('mine', src);
  let mined = null;
  try { mined = JSON.parse(r.stdout); } catch {}
  const ids = mined ? mined.tasks.map((t) => t.fix) : [];
  check('mine finds both fixes that change a test with code', ids.includes(fixAdd) && ids.includes(fixNoop), r.out);
  const add = mined && mined.tasks.find((t) => t.fix === fixAdd);
  check('mine drafts the prompt from the message and lists the hidden tests', add && /gave -1/.test(add.prompt) && add.tests.join() === 'test/add.test.js');
}
{
  const r = bench('verify', tasksFile);
  check('verify passes a test that fails before the fix and passes after', /add\s+ok\s+fails before, passes after/.test(r.out), r.out);
  check('verify rejects a test that already passes before the fix', /noop\s+BAD\s+the hidden tests already pass/.test(r.out), r.out);
  check('verify exits 1 when a task is unusable', r.code === 1, r.out);
}
{
  const base = path.join(work, 'base', 'add');
  const log = execFileSync('git', ['-C', base, 'log', '--all', '--format=%s'], { encoding: 'utf8' }).trim().split('\n');
  check('the base holds the history up to the fix and nothing after', log.length === 2 && !log.some((s) => /Fix add|after the fix/.test(s)), log.join('\n'));
}
{
  const bad = path.join(root, 'bad-tasks.json');
  fs.writeFileSync(bad, JSON.stringify({ tasks: [{ id: 'x', repo: 'src', fix: fixAdd }] }));
  const r = bench('verify', bad);
  check('a task with no test command is refused by name', r.code === 2 && /no "test"/.test(r.out), r.out);
}
{
  const badExp = path.join(root, 'bad-experiment.json');
  fs.writeFileSync(badExp, JSON.stringify({ arms: { control: {}, x: { copy: { 'CLAUDE.md': 'context/missing.md' } } } }));
  const r = bench('run', tasksFile, badExp, '--out', path.join(root, 'out-bad'), '--dry');
  check('an arm that copies a missing source is refused before anything runs', r.code === 2 && /does not exist/.test(r.out), r.out);
}

// ---------------------------------------------------------------- run

console.log('run');
const out = path.join(root, 'out');
{
  const r = bench('run', tasksFile, expFile, '--out', out, '--only', 'add', '--dry');
  check('--dry counts the sessions and runs none', /1 task\(s\) × 2 arms × 2 run\(s\) = 4 sessions/.test(r.out) && !fs.existsSync(out), r.out);
  check('--dry asks for hook events in the stream', /--include-hook-events/.test(r.out), r.out);
  check('--dry shows every session fenced in: acceptEdits and a sandbox that fails closed', /--permission-mode acceptEdits/.test(r.out) && /"sandbox":\{"enabled":true,"failIfUnavailable":true,"autoAllowBashIfSandboxed":true,"allowUnsandboxedCommands":false\}/.test(r.out), r.out);
  check('--dry shows the plugin only in the arm that loads it', /treated:[\s\S]*--plugin-dir/.test(r.out) && !/control:\n[^\n]*--plugin-dir/.test(r.out), r.out);
}
{
  const r = bench('run', tasksFile, expFile, '--out', out, '--only', 'add');
  check('run finishes', r.code === 0, r.out);
  const rec = (arm, k) => JSON.parse(fs.readFileSync(path.join(out, 'add', `${arm}.${k}.json`), 'utf8'));
  const all = [rec('control', 1), rec('control', 2), rec('treated', 1), rec('treated', 2)];
  check('the agent never saw the hidden test, the later history or the cache', all.every((x) => x.exit === 0), all.map((x) => x.outcome).join(', '));
  check('only the hidden test judges: control unsolved, treated solved', all.every((x) => x.solved === (x.arm === 'treated')));
  check('cost, turns, tokens and tools are read from the stream', all[2].costUsd === 0.1 && all[2].turns === 3 && all[2].tokens.cacheRead === 150000 && all[2].tools.Edit === 1 && all[2].skills.probe === 1);
  check('the guard log is counted', all[2].guard['BLOCK fake-rule'] === 1 && !Object.keys(all[0].guard).length);
  check('the plugins a session started with, builtins left out', all[2].started.plugins.join() === 'agent-guard@0.4.0' && all[0].started.plugins.length === 0 && all[0].started.model === 'claude-fake-1', JSON.stringify(all.map((x) => x.started)));
  check('every hook run is counted, and those that did not exit 0', all[2].hooks['PreToolUse:Bash'].runs === 2 && all[2].hooks['PreToolUse:Bash'].nonzero === 1 && !Object.keys(all[0].hooks).length);
  check('the change counts the agent\'s edit, not the arm\'s file or the log', all[2].changed && all[2].changed.files === 1 && all[0].changed.files === 0, JSON.stringify(all.map((x) => x.changed)));
  const probe = (arm) => fs.readFileSync(path.join(out, 'add', `${arm}.1.stream.jsonl`), 'utf8').includes('"knowledge":true');
  check('an arm\'s copied files and folders are in its checkout, and only in its own', probe('treated') && !probe('control'));
  check('the stream and the test output are kept beside the result', fs.existsSync(path.join(out, 'add', 'treated.1.stream.jsonl')) && fs.existsSync(path.join(out, 'add', 'treated.1.test.txt')));
  check('run directories are removed', !fs.readdirSync(path.join(work, 'runs')).length);
  const again = bench('run', tasksFile, expFile, '--out', out, '--only', 'add');
  check('a second run goes on from where the first stopped and repeats nothing', again.code === 0 && /done: \$0\.00/.test(again.out), again.out);
}
{
  const capped = path.join(root, 'out-capped');
  const r = bench('run', tasksFile, expFile, '--out', capped, '--only', 'add', '--stop-after-usd', '0.25');
  const done = fs.readdirSync(path.join(capped, 'add')).filter((f) => /\.\d+\.json$/.test(f)).length;
  check('--stop-after-usd stops the round once the spend reaches it', /stopped: \$0\.30 spent/.test(r.out) && done === 2, r.out);
}

{
  const limited = path.join(root, 'out-limited');
  const flag = path.join(root, 'limit-reached');
  const limitedExp = path.join(root, 'experiment-limited.json');
  const exp = JSON.parse(fs.readFileSync(expFile, 'utf8'));
  exp.env = { FAKE_LIMIT_FILE: flag };
  fs.writeFileSync(limitedExp, JSON.stringify(exp));
  fs.writeFileSync(flag, '');
  const r = bench('run', tasksFile, limitedExp, '--out', limited, '--only', 'add');
  const records = () => fs.existsSync(path.join(limited, 'add')) ? fs.readdirSync(path.join(limited, 'add')).filter((f) => /\.\d+\.json$/.test(f)).length : 0;
  check('a session the API refused stops the round, says when the limit resets, and records nothing', r.code === 3 && /usage_limit_reached, status 429/.test(r.out) && /resets at 2026-12-23T04:26:40/.test(r.out) && records() === 0, r.out);
  check('the refused session\'s stream is kept under another name', fs.readdirSync(path.join(limited, 'add')).some((f) => f.endsWith('.refused.jsonl')));
  fs.rmSync(flag);
  const again = bench('run', tasksFile, limitedExp, '--out', limited, '--only', 'add');
  check('once the limit has reset, the round starts again from the refused session', again.code === 0 && records() === 4, again.out);
}

// ---------------------------------------------------------------- report

console.log('report');
{
  const r = bench('report', out, '--json');
  let s = null;
  try { s = JSON.parse(r.out); } catch {}
  check('report reads the results', s && s.tasks === 1 && s.baseArm === 'control', r.out);
  if (s) {
    check('cost per solved task: none solved is no number, 2 solved for $0.20 is $0.10', s.perArm.control.costPerSolved === null && near(s.perArm.treated.costPerSolved, 0.1));
    const c = s.comparisons.treated;
    check('pairs are matched by task and run', c.pairs === 2 && c.solvedOnlyByArm === 2 && c.solvedOnlyByBase === 0);
    check('the median paired change in cost', near(c.medianCostDiffUsd, -0.1) && near(c.medianCostDiffRelative, -0.5));
  }
  const long = bench('report', out, '--json', '--long', '100000');
  let l = null;
  try { l = JSON.parse(long.out); } catch {}
  check('a run past the long-context line takes its pair out of the comparison', l && l.comparisons.treated.pairs === 0 && l.comparisons.treated.excludedLongContext === 2 && l.perArm.treated.longContextRuns === 2, long.out);
  const md = bench('report', out);
  check('the table leads with cost per solved task and lists the verdicts', /\*\*cost per solved task\*\* \| \*\*–\*\* \| \*\*\$0\.100\*\*/.test(md.out) && /treated: BLOCK fake-rule ×2/.test(md.out), md.out);
  check('the table shows which plugins loaded and how often each hook ran', /plugins loaded \| none \| agent-guard@0\.4\.0 \|/.test(md.out) && /PreToolUse:Bash hook runs \(not 0 exit\) \| 0 \| 4 \(2\) \|/.test(md.out), md.out);
  check('arms that started alike raise no warning', !/did not start alike/.test(md.out));
  check('task ids stay out of the table unless asked for', !/\| add \|/.test(md.out) && /\| add \| control \| 1 \|/.test(bench('report', out, '--tasks').out));
}

{
  const skewed = path.join(root, 'out-skewed');
  fs.cpSync(out, skewed, { recursive: true });
  const file = path.join(skewed, 'add', 'treated.1.json');
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  rec.started.permissionMode = 'default';
  fs.writeFileSync(file, JSON.stringify(rec));
  check('arms that started in different permission modes are called out', /did not start alike/.test(bench('report', skewed).out));
}

fs.rmSync(root, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
