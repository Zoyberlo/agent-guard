#!/usr/bin/env node
'use strict';

// Stop hook: what the PreToolUse guard cannot see, checked when a turn ends.
//
// 1. Text rules, again, on the lines added since HEAD. The guard sees Edit and Write; a sed, a
//    script or a generator writes past it. Every blocking rule with a content condition is
//    re-applied to each added line, as if that line had been written with Write. Each line is
//    reported once per session, so a line the agent did not write cannot nag every turn.
//
// 2. The project's own gate (`stopGate` in agent-guard.json): a command run on the uncommitted
//    changes before the turn may end. A failure sends the output back to the model, at most
//    `tries` times a turn, and not again when nothing changed since the last failure. Then it
//    gives up, tells the owner, and stays quiet until the code changes.
//
// 3. Settings reloads the ConfigChange hook refused this session (scripts/config.js). Claude Code
//    shows them to nobody, and the file keeps the change, so the owner is told here, once, while the
//    file still has it. The model is not: the owner may have made the change.
//
// Exit 2 sends stderr back to the model and the turn goes on. Every failure here allows the stop:
// a broken check must not trap the session in a turn that cannot end.

const { execFileSync, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { actionOf, findConfig, matchRules, modeOf, resolve, toolsOf } = require('./rules');
const { clearReloads, readReloads, reloadNotice } = require('./config');

const SHOWN = 30;
const TAIL = 120;
const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();

// The guard's own log and state change on every call. Counted as changes, they would make the
// gate's fingerprint differ every time, and the gate would run on every stop forever.
const OWN = /(^|\/)\.claude\/agent-guard\.(log|state\.json)$/;
const NOT_OWN = [':(exclude,glob)**/.claude/agent-guard.log', ':(exclude,glob)**/.claude/agent-guard.state.json'];
const untracked = () =>
  git('ls-files', '-o', '--exclude-standard', '--full-name', '--', ':/').split('\n').filter((f) => f && !OWN.test(f));

// Claude Code on Windows with the project on a WSL share: git and the gate run inside WSL, where
// they belong. Windows git on such a share is slow, and leaves lock files behind.
const share =
  process.platform === 'win32' ? /^([\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+))(.*)$/i.exec(projectDir) : null;
const linuxDir = share ? share[3].replace(/\\/g, '/').replace(/\/+$/, '') || '/' : null;

function git(...args) {
  const opts = { encoding: 'utf8', timeout: 20000, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] };
  return share
    ? execFileSync('wsl.exe', ['-d', share[2], '--cd', linuxDir, '-e', 'git', '--no-optional-locks', ...args], opts)
    : execFileSync('git', ['--no-optional-locks', ...args], { ...opts, cwd: projectDir });
}

// --- what changed ------------------------------------------------------------------------------

// The repository's top as this process can open it, and as git names it.
function topOf() {
  const top = git('rev-parse', '--show-toplevel').trim();
  return share ? share[1] + top.replace(/\//g, '\\') : top;
}

// Lines added since HEAD, tracked and untracked, as { file, line, text }. null when there is
// nothing to compare against, or a merge is in progress: a merge brings other people's lines into
// the diff, and they are not this turn's work.
function addedLines() {
  try {
    git('rev-parse', '-q', '--verify', 'MERGE_HEAD');
    return null;
  } catch {
    // No merge in progress.
  }
  const top = topOf();
  const found = [];
  let file = null;
  let line = 0;
  const diff = git('diff', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '-U0', 'HEAD', '--', ':/', ...NOT_OWN);
  for (const text of diff.split('\n')) {
    if (text.startsWith('+++ ')) {
      file = text.startsWith('+++ b/') ? text.slice(6) : null;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
    if (hunk) line = Number(hunk[1]);
    else if (file && text.startsWith('+')) found.push({ file, line: line++, text: text.slice(1) });
  }
  for (const rel of untracked()) {
    const onDisk = path.join(top, rel);
    try {
      if (fs.statSync(onDisk).size > 2e6) continue;
      const content = fs.readFileSync(onDisk);
      if (content.subarray(0, 8000).includes(0)) continue; // binary
      content.toString('utf8').split('\n').forEach((text, i) => found.push({ file: rel, line: i + 1, text }));
    } catch {
      // Gone since git listed it.
    }
  }
  return { top, lines: found };
}

// One line per rule and place, in the same log as the guard's verdicts. Best-effort, like there.
let verdictWord = 'STOP';
function logLines(found) {
  try {
    const lines = found.map((f) => [new Date().toISOString(), verdictWord, f.rule.id || 'unnamed', `${f.at} ${f.text}`.replace(/\s+/g, ' ').slice(0, 300)].join('\t'));
    fs.appendFileSync(path.join(projectDir, '.claude', 'agent-guard.log'), lines.join('\n') + '\n');
  } catch {
    // Logging never affects the verdict.
  }
}

// --- 1. text rules on added lines --------------------------------------------------------------

function recheckText(rules, payload) {
  const candidates = rules.filter(
    (r) => (r.content || r.contentRegex) && actionOf(r) === 'block' && r.onStop !== false &&
      toolsOf(r).some((t) => t === 'Edit' || t === 'Write')
  );
  if (!candidates.length) return null;

  const added = addedLines();
  if (!added) return null;

  const found = [];
  for (const { file, line, text } of added.lines) {
    const file_path = path.join(added.top, file);
    for (const rule of candidates) {
      // Asked the way the guard would have been, had this line gone through the editor.
      const write = toolsOf(rule).includes('Write');
      const probe = write
        ? { tool_name: 'Write', tool_input: { file_path, content: text } }
        : { tool_name: 'Edit', tool_input: { file_path, new_string: text } };
      if (matchRules([rule], probe, projectDir).hits.length) {
        found.push({ rule, key: `${file}\t${rule.id}\t${text.trim()}`, at: `${file}:${line}`, text: text.trim() });
      }
    }
  }
  if (!found.length) return null;

  const stateFile = path.join(os.tmpdir(), `agent-guard-stop-${String(payload.session_id || 'none').replace(/[^\w-]/g, '')}.json`);
  let seen = [];
  try {
    seen = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    // First stop of the session.
  }
  const fresh = found.filter((f) => !seen.includes(f.key));
  if (!fresh.length) return null;
  try {
    fs.writeFileSync(stateFile, JSON.stringify([...seen, ...fresh.map((f) => f.key)]));
  } catch {
    // Without the state the report may repeat next turn; still worth sending.
  }

  logLines(fresh);
  const list = fresh.slice(0, SHOWN).map((f) => `  ${f.at} [${f.rule.id}]: ${f.text.slice(0, 140)}`);
  if (fresh.length > SHOWN) list.push(`  ...and ${fresh.length - SHOWN} more`);
  const why = [...new Set(fresh.map((f) => f.rule))].map((r) => `[${r.id}] ${r.message}`);
  return [
    'agent-guard: lines added since the last commit break rules the guard enforces on Edit and Write.',
    'They got there some other way (a script, sed, a generator):',
    ...list,
    '',
    ...why,
    '',
    'Rewrite the lines you wrote. Lines you did not write, the owner\'s own uncommitted work, are not yours',
    'to change: name them to the owner instead.',
  ].join('\n');
}

// --- 2. the project's gate ---------------------------------------------------------------------

function gateOf(config) {
  const gate = typeof config.stopGate === 'string' ? { command: config.stopGate } : config.stopGate;
  if (!gate || typeof gate.command !== 'string' || !gate.command.trim()) return null;
  const tries = Number.isInteger(gate.tries) && gate.tries > 0 ? gate.tries : 3;
  return { command: gate.command, tries };
}

// A hash of the uncommitted changes, untracked files included; '' when there are none.
function fingerprint() {
  const diff = git('diff', 'HEAD', '--binary', '--', ':/', ...NOT_OWN);
  const fresh = untracked();
  if (!diff && !fresh.length) return '';
  const hash = crypto.createHash('sha256').update(diff);
  const top = topOf();
  for (const rel of fresh) {
    hash.update(`\0${rel}\0`);
    try {
      hash.update(fs.readFileSync(path.join(top, rel)));
    } catch {
      // Gone since git listed it.
    }
  }
  return hash.digest('hex');
}

function runGate(command) {
  const opts = { encoding: 'utf8', maxBuffer: 16 << 20, timeout: 580 * 1000, windowsHide: true };
  const run = share
    ? spawnSync('wsl.exe', ['-d', share[2], '--cd', linuxDir, '--', 'bash', '-lc', command], opts)
    : spawnSync(command, { ...opts, cwd: projectDir, shell: true });
  return { ok: run.status === 0, out: `${run.stdout || ''}${run.stderr || ''}${run.error ? run.error.message : ''}` };
}

function checkGate(gate, payload) {
  const stateFile = path.join(projectDir, '.claude', 'agent-guard.state.json');
  let state = {};
  try {
    state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    // No gate has run here yet.
  }
  const save = () => {
    try {
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 1) + '\n');
    } catch {
      // Without the state the gate runs again next stop; slower, not wrong.
    }
  };

  const continued = payload.stop_hook_active === true;
  if (!continued) {
    state.blocks = 0;
    state.lastBlock = null;
  }

  // The gate is part of what it judges: a changed command runs even on unchanged code.
  const fp = fingerprint();
  if (!fp) return save(), null;
  const key = crypto.createHash('sha256').update(`${gate.command}\0${fp}`).digest('hex');
  if (key === state.pass || key === state.gaveUp) return save(), null;

  if ((state.blocks || 0) >= gate.tries || (continued && key === state.lastBlock)) {
    state.gaveUp = key;
    save();
    return { giveUp: `agent-guard: the stop gate (${gate.command}) still fails on the uncommitted changes. The turn ended anyway; the gate stays quiet until that code changes. Run it yourself to see the failures.` };
  }

  const { ok, out } = runGate(gate.command);
  if (ok) {
    state.pass = key;
    state.blocks = 0;
    state.lastBlock = null;
    save();
    return null;
  }
  state.blocks = (state.blocks || 0) + 1;
  state.lastBlock = key;
  save();
  return {
    block: [
      `agent-guard: the stop gate (${gate.command}) failed on the uncommitted changes (try ${state.blocks} of ${gate.tries}).`,
      'Fix the failures before you hand off. If one is not from your change, tell the owner which, and stop.',
      '',
      out.trimEnd().split('\n').slice(-TAIL).join('\n'),
    ].join('\n'),
  };
}

// --- the hook ----------------------------------------------------------------------------------

// What the owner reads when the turn ends. A stop sent back to the model (exit 2) shows nothing,
// so the noted reloads are cleared only here, and wait for the next stop otherwise.
const notices = [];
let reloadsOf = null;
function finish() {
  if (notices.length) process.stdout.write(JSON.stringify({ systemMessage: notices.join('\n\n') }));
  if (reloadsOf !== null) clearReloads(reloadsOf);
}

function main() {
  const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
  const found = findConfig(projectDir, process.env.AGENT_GUARD_RULES);
  if (!found || found.error) return;

  const { rules } = resolve(found.config, { label: path.basename(found.file) });
  const { mode } = modeOf(found.config);
  if (mode === 'observe') verdictWord = 'OBSERVE';

  if (readReloads(payload.session_id).length) {
    reloadsOf = payload.session_id;
    const notice = reloadNotice(rules, payload.session_id);
    if (notice) notices.push(notice);
  }

  // Sent back once already this turn: the lines it named are in the session's state, so the
  // text check would only repeat itself. The gate still runs; it has its own limit.
  if (!payload.stop_hook_active) {
    const report = recheckText(rules, payload);
    if (report && mode === 'observe') {
      // Not sent back: the owner sees what would have been, and the log keeps it. The gate is not
      // a rule, so it still runs as configured.
      notices.push(`agent-guard (observe mode), this stop would have been sent back:\n${report}`);
    } else if (report) {
      process.stderr.write(report + '\n');
      process.exit(2);
    }
  }

  const gate = gateOf(found.config);
  const verdict = gate ? checkGate(gate, payload) : null;
  if (verdict && verdict.block) {
    process.stderr.write(verdict.block + '\n');
    process.exit(2);
  }
  if (verdict && verdict.giveUp) notices.push(verdict.giveUp);
}

try {
  main();
} catch (e) {
  // Not a repository, no HEAD yet, git missing: nothing to compare against, so the stop is allowed.
  // AGENT_GUARD_DEBUG=1 says which, for whoever is wondering why the hook is quiet.
  if (process.env.AGENT_GUARD_DEBUG === '1') notices.push(`agent-guard stop: ${e.message}`);
}
finish();
