#!/usr/bin/env node
'use strict';

// Generic PreToolUse guard. The engine is project-agnostic; the rules it enforces live in the
// project at .claude/agent-guard.json, so one installed plugin serves every repo. That file may
// extend the presets shipped beside this script (see rules.js).
//
// Protocol: exit 2 blocks the tool call and hands stderr back to the model. Exit 0 with JSON on
// stdout either opens the owner's permission prompt ("ask") or adds context the model reads
// ("warn"). The model never sees stderr from a hook that exits 0, so nothing meant for it goes
// there. Every failure path deliberately allows — a guard that wedges the session is worse than
// one that misses a case.

const fs = require('fs');
const path = require('path');
const { actionOf, findConfig, matchRules, modeOf, resolve } = require('./rules');
const { forCall } = require('./skills');
const { stamp } = require('./doctor');

const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();

function respond(fields) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...fields } }));
}

const text = (rule) => `agent-guard [${rule.id || 'unnamed'}]: ${rule.message}`;

// One line per verdict. A command can run to pages and carry newlines, which would split a line
// of the log into several; the log is for counting verdicts, not for replaying calls.
function log(verdict, id, subject) {
  if (process.env.AGENT_GUARD_CHECK === '1') return; // check.js asking: a case is not a call
  try {
    const line = [new Date().toISOString(), verdict, id || 'unnamed', subject.replace(/\s+/g, ' ').slice(0, 300)];
    fs.appendFileSync(path.join(projectDir, '.claude', 'agent-guard.log'), line.join('\t') + '\n');
  } catch {
    // Logging is best-effort and never affects the verdict.
  }
}

function main() {
  let payload;
  try {
    payload = JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    return;
  }

  // The doctor asks whether the hooks run, rules or no rules.
  stamp((payload.tool_input || {}).command, payload.session_id);

  // AGENT_GUARD_RULES names a file directly, which is how check.js can test a rules set that is
  // not installed anywhere — without it, `check.js --rules` would analyse one file while the
  // engine answered from another, and report every rule dead.
  const found = findConfig(projectDir, process.env.AGENT_GUARD_RULES);

  // No rules file means the project has not opted in. Installed plugin, zero behaviour.
  if (!found) return;

  if (found.error) {
    // Blocking every call over a typo would wedge the session. Saying it where the model reads
    // it means the owner hears of it, rather than every rule being off in silence.
    respond({
      additionalContext: `agent-guard: cannot parse ${found.file} (${found.error}). Every rule is off until it is fixed; tell the owner.`,
    });
    return;
  }

  // A preset that cannot be found, an override aimed at nothing or a broken regex is reported
  // and skipped; the rest of the set still holds.
  const { rules, problems } = resolve(found.config, { label: path.basename(found.file) });
  const { hits, broken, subject } = matchRules(rules, payload, projectDir, forCall(payload, projectDir));
  const { mode, problem } = modeOf(found.config);
  const notes = [...problems, ...broken, ...(problem ? [problem] : [])].map((p) => `agent-guard: ${p}. Tell the owner.`);

  if (process.env.AGENT_GUARD_OFF === '1') {
    hits.forEach((rule) => log('BYPASS', rule.id, subject));
    if (notes.length) respond({ additionalContext: notes.join('\n\n') });
    return;
  }

  // Observe mode: what would have blocked or asked is said to the model as a warning and logged,
  // and the call goes through.
  if (mode === 'observe') {
    const held = hits.filter((rule) => actionOf(rule) !== 'warn');
    const warns = hits.filter((rule) => actionOf(rule) === 'warn');
    held.forEach((rule) => log('OBSERVE', rule.id, subject));
    warns.forEach((rule) => log('WARN', rule.id, subject));
    const would = (rule) => (actionOf(rule) === 'block' ? 'would block this' : 'would ask the owner first');
    const context = [
      ...held.map((rule) => `agent-guard [${rule.id || 'unnamed'}] (observe mode: it ${would(rule)}): ${rule.message}`),
      ...warns.map(text),
      ...notes,
    ].join('\n\n');
    if (context) respond({ additionalContext: context });
    return;
  }

  // A block wins wherever it sits in the file: a warning earlier in the list must not let a
  // call through that a later rule forbids.
  const block = hits.find((rule) => actionOf(rule) === 'block');
  if (block) {
    log('BLOCK', block.id, subject);
    process.stderr.write([`BLOCKED by rule "${block.id || 'unnamed'}".`, block.message, ...notes].join('\n\n') + '\n');
    process.exit(2);
  }

  const asks = hits.filter((rule) => actionOf(rule) === 'ask');
  const warns = hits.filter((rule) => actionOf(rule) === 'warn');
  asks.forEach((rule) => log('ASK', rule.id, subject));
  warns.forEach((rule) => log('WARN', rule.id, subject));

  const context = [...asks.map(text), ...warns.map(text), ...notes].join('\n\n');
  if (asks.length) {
    respond({
      permissionDecision: 'ask',
      permissionDecisionReason: asks.map(text).join('\n\n'),
      additionalContext: context,
    });
  } else if (context) {
    respond({ additionalContext: context });
  }
}

try {
  main();
} catch {
  // An unexpected error allows the call.
}
