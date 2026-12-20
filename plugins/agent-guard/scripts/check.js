#!/usr/bin/env node
'use strict';

// Checks a project's rules file rather than the engine. `selftest.js` proves guard.js works;
// this proves the rules in front of it are alive.
//
// The failure it exists for: a rule whose path was mistyped, or whose directory has since been
// renamed, never fires. Nothing says so. It sits in the file looking like coverage, and the
// behaviour it was written to stop goes unstopped — which is worse than having written no rule,
// because someone believes it is there.
//
// Usage:
//   node scripts/check.js                       # rules of the current project
//   node scripts/check.js --project /path/to    # another project
//   node scripts/check.js --cases cases.json    # also assert what each case should trip
//   node scripts/check.js --rules some.json     # check a rules file that is not installed

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { PRESETS_DIR, findConfig, resolve } = require('./rules');

const GUARD = path.join(__dirname, 'guard.js');
const COMMAND_TOOLS = ['Bash', 'PowerShell'];

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const projectDir = path.resolve(arg('--project', process.env.CLAUDE_PROJECT_DIR || process.cwd()));
const casesFile = arg('--cases', null);
// A rules file can be checked before it is installed anywhere: reviewing a
// set someone sent you, or testing the examples and presets this plugin ships,
// none of which live at .claude/agent-guard.json in the current project.
const rulesFile = arg('--rules', null) && path.resolve(arg('--rules', null));

const found = findConfig(projectDir, rulesFile);
if (!found) {
  console.error(
    rulesFile ? `no rules file at ${rulesFile}` : `no .claude/agent-guard.json under ${projectDir}`
  );
  process.exit(2);
}
if (found.error) {
  console.error(`cannot parse ${found.file} — ${found.error}`);
  process.exit(2);
}

// The same resolution guard.js performs, from the same module, so what is checked here is the
// set the engine actually enforces, presets included.
const own = path.basename(found.file);
const { rules, from, presets, problems } = resolve(found.config, { label: own });
const inherited = from.filter((f) => f !== own).length;
console.log(
  `${found.file}: ${rules.length} rule(s)` +
    (presets.length ? `, ${inherited} of them from ${presets.join(', ')}` : '') +
    '\n'
);

for (const problem of problems) console.log(`  PROBLEM    ${problem}`);
if (problems.length) console.log('');

// Ask the guard itself, so this checks the engine's real behaviour rather than a second
// implementation of the matching that could drift from it.
function fire(payload) {
  const result = spawnSync(process.execPath, [GUARD], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: {
      ...process.env,
      CLAUDE_PROJECT_DIR: projectDir,
      AGENT_GUARD_QUIET: '1',
      // The engine must answer from the same file this is analysing.
      ...(rulesFile ? { AGENT_GUARD_RULES: rulesFile } : {}),
    },
  });
  const out = (result.stderr || '') + (result.stdout || '');
  const block = out.match(/BLOCKED by rule "([^"]+)"/);
  const warn = out.match(/agent-guard \[([^\]]+)\]/);
  return {
    id: block ? block[1] : warn ? warn[1] : null,
    verdict: block ? 'block' : warn ? 'warn' : 'none',
    code: result.status,
  };
}

// A probe that a rule should match, derived from the rule's own conditions. A path rule is asked
// with its own substring; a regex rule cannot be inverted, so it is reported as unprovable rather
// than guessed at — a wrong guess would report a live rule as dead.
function probe(rule) {
  const tools = rule.tools || ['Edit', 'Write'];
  const tool = tools[0];
  if (COMMAND_TOOLS.includes(tool)) {
    if (rule.command) return { tool_name: tool, tool_input: { command: rule.command } };
    return null;
  }
  if (!rule.path) return null;
  const file_path = rule.path.startsWith('/')
    ? path.posix.join(projectDir.replace(/\\/g, '/'), rule.path, 'probe.txt')
    : `${projectDir.replace(/\\/g, '/')}/probe-${rule.path}.txt`;
  const input = { file_path };
  if (rule.content) input.content = rule.content;
  return { tool_name: tool, tool_input: input };
}

let dead = 0;
const unprovable = new Set();
const live = new Set();

rules.forEach((rule, i) => {
  const id = rule.id || '(unnamed)';
  const tag = from[i] !== own ? `  [${from[i]}]` : '';
  const declared = ['path', 'pathRegex', 'command', 'commandRegex', 'content', 'contentRegex']
    .filter((k) => rule[k]);
  if (declared.length === 0) {
    console.log(`  DEAD       ${id} — declares no condition, so it can never match${tag}`);
    dead++;
    return;
  }
  const payload = probe(rule);
  if (!payload) {
    console.log(`  unprovable ${id} — ${declared.join(', ')}; give it a case in --cases${tag}`);
    unprovable.add(id);
    return;
  }
  const got = fire(payload);
  if (got.id === id) {
    console.log(`  live       ${id} (${got.verdict})${tag}`);
    live.add(id);
  } else if (got.id) {
    console.log(`  SHADOWED   ${id} — its own probe trips "${got.id}" first${tag}`);
    dead++;
  } else {
    console.log(`  DEAD       ${id} — its own conditions do not match it${tag}`);
    dead++;
  }
});

let failed = dead + problems.length;

// Cases are how a regex rule earns "live", and how a rule proves it stays off the paths it should
// not touch. Format: [{ "label": …, "payload": {…}, "expect": "rule-id"|null, "verdict": "block" }]
// `verdictFor` lets a caller say what a case should now produce when the rules file has changed a
// rule's action since the case was written.
function runCases(cases, source, verdictFor = (c) => c.verdict) {
  console.log(`\n${cases.length} case(s) from ${source}`);
  for (const c of cases) {
    const got = fire(c.payload);
    const wantId = c.expect ?? null;
    const wantVerdict = verdictFor(c) ?? (wantId ? null : 'none');
    const ok = got.id === wantId && (!wantVerdict || got.verdict === wantVerdict);
    failed += ok ? 0 : 1;
    // A rule a case fires is proven, whatever the probe could not derive.
    if (ok && got.id) {
      live.add(got.id);
      unprovable.delete(got.id);
    }
    const detail = `${got.id || 'nothing'} (${got.verdict}, exit ${got.code})`;
    const wanted = ok ? '' : `  wanted ${wantId || 'nothing'}${wantVerdict ? ` (${wantVerdict})` : ''}`;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${(c.label || '').padEnd(28)} ${detail}${wanted}`);
  }
}

function readCases(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.log(`\n  FAIL cannot read cases from ${file} — ${e.message}`);
    failed++;
    return null;
  }
}

// A preset ships its own cases, and a project that extends it inherits them: otherwise every
// regex rule in a preset would be "unprovable" in every project that uses it. Only the cases that
// expect a rule run here. A case asserting silence was written against the preset alone, and a
// project's own rules may rightly fire on it. A rule the project replaced is its own now and is
// skipped; one whose action the project changed is expected to produce the new action.
for (const name of presets) {
  const file = path.join(PRESETS_DIR, `${name}.cases.json`);
  if (!fs.existsSync(file)) continue;
  const cases = readCases(file);
  if (!cases) continue;
  const owned = (c) => rules.findIndex((r, i) => r.id === c.expect && from[i] === name);
  const relevant = cases.filter((c) => c.expect && owned(c) >= 0);
  if (relevant.length) {
    runCases(relevant, `preset ${name}`, (c) => (rules[owned(c)].action === 'warn' ? 'warn' : 'block'));
  }
}

if (casesFile) {
  const cases = readCases(casesFile);
  if (cases) runCases(cases, casesFile);
}

console.log(`\n${live.size} live, ${unprovable.size} unprovable, ${dead} dead, ${problems.length} problem(s)`);
if (unprovable.size) {
  console.log(`unproven: ${[...unprovable].join(', ')} — a regex rule needs a case`);
}
if (failed) {
  console.error('\nA dead rule is worse than a missing one: it looks like coverage.');
  process.exit(1);
}
