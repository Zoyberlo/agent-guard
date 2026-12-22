#!/usr/bin/env node
'use strict';

// Puts the tool calls of past Claude Code sessions to a set of rules, as if each were made now: how
// often would it get in the way of work that was really done? A case says what a rule does to a
// call somebody thought of; this says what it does to the ones nobody did.
//
//   node tools/replay.js [--preset standard | --rules FILE] [--history DIR] [--against FILE] [--save FILE]
//                        [--show rule-id] [--skip TEXT]
//
// Reads ~/.claude/projects and writes nothing there. The output is counts. --show prints what a rule
// matched, on this screen only: past commands hold private paths and, at times, secrets, and what
// looks like one is masked, which is no promise. --save keeps the matched calls in a file, for
// --against to compare with after a rule was changed; keep that file out of any repository.
// --skip leaves out sessions whose folder has TEXT in its name, such as this project's own.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { actionOf, matchRules, resolve } = require('../plugins/agent-guard/scripts/rules');

const argv = process.argv.slice(2);
const after = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const history = after('--history') || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
const { rules } = resolve(after('--rules') ? JSON.parse(fs.readFileSync(after('--rules'), 'utf8')) : { extends: after('--preset') || 'standard' });
const TOOLS = ['Bash', 'PowerShell', 'Monitor', 'Edit', 'Write', 'NotebookEdit'];

const files = [];
(function walk(dir) {
  let list = [];
  try {
    list = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of list) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (entry.name.endsWith('.jsonl') && !(after('--skip') && dir.includes(after('--skip')))) files.push(p);
  }
})(history);

const seen = new Set();
const fired = {}; // rule id -> { action, calls }
const total = { calls: 0, block: 0, ask: 0, warn: 0 };
for (const file of files) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  for (const line of text.split('\n')) {
    if (!line.includes('"tool_use"')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const content = entry.message && Array.isArray(entry.message.content) ? entry.message.content : [];
    for (const { type, name, input } of content) {
      if (type !== 'tool_use' || !TOOLS.includes(name) || !input) continue;
      const key = name + JSON.stringify(input);
      if (seen.has(key)) continue; // one call, once, however often a resumed session repeats it
      seen.add(key);
      total.calls++;
      const { hits } = matchRules(rules, { tool_name: name, tool_input: input }, entry.cwd || '/');
      const worst = ['block', 'ask', 'warn'].find((action) => hits.some((r) => actionOf(r) === action));
      if (worst) total[worst]++;
      for (const rule of hits) (fired[rule.id] = fired[rule.id] || { action: actionOf(rule), calls: [] }).calls.push(input.command || `${name} ${input.file_path || input.notebook_path}`);
    }
  }
}

const share = (n) => `${n} (${((100 * n) / (total.calls || 1)).toFixed(1)}%)`;
console.log(`${files.length} session files, ${total.calls} different calls: ${share(total.block)} blocked, ${share(total.ask)} asked, ${share(total.warn)} warned\n`);
const before = after('--against') ? JSON.parse(fs.readFileSync(after('--against'), 'utf8')) : null;
for (const id of new Set([...Object.keys(fired).sort((a, b) => fired[b].calls.length - fired[a].calls.length), ...Object.keys(before || {})])) {
  const now = fired[id] || { action: before[id].action, calls: [] };
  let change = '';
  if (before) {
    const old = new Set((before[id] || { calls: [] }).calls);
    change = `  was ${String(old.size).padStart(6)}, newly caught ${now.calls.filter((c) => !old.has(c)).length}`;
  }
  console.log(`${now.action.padEnd(5)} ${String(now.calls.length).padStart(6)}${change}  ${id}`);
}
if (after('--save')) fs.writeFileSync(after('--save'), JSON.stringify(fired));

const shown = after('--show');
if (shown) {
  const rule = rules.find((r) => r.id === shown);
  const mask = (s) => s
    .replace(/(sk-ant|ghp_|github_pat_|xox|AKIA|AIza|eyJ)[\w.-]+/g, '$1***')
    .replace(/((?:pass(?:word|wd)?|token|secret|key)\w*["']?\s*[=:]\s*)["']?[^\s"']+/gi, '$1***')
    .replace(/\s+/g, ' ');
  console.log(`\n${shown}:`);
  for (const call of ((fired[shown] || {}).calls || []).slice(0, 40)) {
    const m = rule.commandRegex ? new RegExp(rule.commandRegex).exec(call) : null;
    console.log(`  ${mask(m ? `${call.slice(Math.max(0, m.index - 40), m.index)}[[${m[0].slice(0, 120)}]]` : call.slice(0, 160))}`);
  }
}
