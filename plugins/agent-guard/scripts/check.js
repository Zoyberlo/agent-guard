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
//   node scripts/check.js --env wsl             # only what holds in one environment
//
// A rule for one environment is asked as if in it, wherever this runs, so one run covers them all.

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { ENVIRONMENTS, PRESETS_DIR, actionOf, environment, envsOf, findConfig, resolve, toolsOf, unmark } = require('./rules');
const skills = require('./skills');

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
const onlyEnv = arg('--env', null);
if (onlyEnv && !ENVIRONMENTS.includes(onlyEnv)) {
  console.error(`--env is ${onlyEnv}; use ${ENVIRONMENTS.join(', ')}`);
  process.exit(2);
}

// The environment to ask in, out of those that would do: the one named on the command line, else
// this one, else the first. null when --env leaves it out.
function askIn(envs) {
  if (onlyEnv) return envs.includes(onlyEnv) ? onlyEnv : null;
  return envs.includes(environment()) ? environment() : envs[0];
}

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

// A mistyped field is not an error to the engine, which does not know it: a rule with "contnet" just
// loses that condition and fires on more than it should. The fields come from the schema; one that
// starts with an underscore is a note.
const SCHEMA = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'agent-guard.schema.json'), 'utf8'));
function unknownFields(object, known, where) {
  for (const key of Object.keys(object || {})) {
    if (!(key in known) && !key.startsWith('_')) problems.push(`${where}: there is no field "${key}"; start a note's name with _`);
  }
}
unknownFields(found.config, SCHEMA.properties, own);
for (const rule of Array.isArray(found.config.rules) ? found.config.rules : []) {
  unknownFields(rule, SCHEMA.properties.rules.items.properties, `rule "${(rule && rule.id) || 'unnamed'}"`);
}

for (const problem of problems) console.log(`  PROBLEM    ${problem}`);
if (problems.length) console.log('');

// Ask the guard itself, so this checks the engine's real behaviour rather than a second
// implementation of the matching that could drift from it.
// `loaded` names the skills the asking session has loaded, for a rule with `requiresSkill`.
const SESSION = `check-${process.pid}`;
function fire(payload, loaded, env) {
  if (loaded) skills.note(SESSION, null, [].concat(loaded));
  const result = spawnSync(process.execPath, [GUARD], {
    input: JSON.stringify(loaded ? { ...payload, session_id: SESSION } : payload),
    encoding: 'utf8',
    env: {
      ...process.env,
      CLAUDE_PROJECT_DIR: projectDir,
      AGENT_GUARD_OFF: '',
      // The cases say what the rules do; a project in observe mode is checked as if it enforced.
      AGENT_GUARD_ENFORCE: '1',
      AGENT_GUARD_ENV: env,
      // The engine must answer from the same file this is analysing.
      ...(rulesFile ? { AGENT_GUARD_RULES: rulesFile } : {}),
    },
  });
  if (loaded) skills.forget(SESSION);
  const code = result.status;
  const block = (result.stderr || '').match(/BLOCKED by rule "([^"]+)"/);
  if (code === 2 && block) return { id: block[1], verdict: 'block', code };

  let out = {};
  try {
    out = JSON.parse(result.stdout || '{}').hookSpecificOutput || {};
  } catch {
    // No JSON: the engine allowed the call without a word.
  }
  const firstId = (s) => (/agent-guard \[([^\]]+)\]/.exec(s || '') || [])[1] || null;
  if (out.permissionDecision === 'ask') return { id: firstId(out.permissionDecisionReason), verdict: 'ask', code };
  const warned = firstId(out.additionalContext);
  return { id: warned, verdict: warned ? 'warn' : 'none', code };
}

// A probe that a rule should match, derived from the rule's own conditions. A path rule is asked
// with its own substring; a regex rule cannot be inverted, so it is reported as unprovable rather
// than guessed at — a wrong guess would report a live rule as dead.
function probe(rule) {
  const tool = toolsOf(rule)[0];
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
let elsewhere = 0; // rules --env leaves out
const unprovable = new Set();
const live = new Set();

rules.forEach((rule, i) => {
  const id = rule.id || '(unnamed)';
  const tag = from[i] !== own ? `  [${from[i]}]` : '';
  let env;
  try {
    env = askIn(envsOf(rule));
  } catch (e) {
    console.log(`  DEAD       ${id} — ${e.message}${tag}`);
    dead++;
    return;
  }
  if (!env) {
    elsewhere++;
    return;
  }
  const declared = ['path', 'pathRegex', 'command', 'commandRegex', 'content', 'contentRegex']
    .filter((k) => rule[k]);
  if (declared.length === 0) {
    const only = rule.requiresSkill ? 'declares only "requiresSkill"; say which calls wait for the skill' : 'declares no condition';
    console.log(`  DEAD       ${id} — ${only}, so it can never match${tag}`);
    dead++;
    return;
  }
  // The guard skips such a rule and tells the model; here it is the owner who is told.
  if (rule.requiresSkill !== undefined) {
    const why = typeof rule.requiresSkill === 'string' && rule.requiresSkill.trim()
      ? skills.impossible(rule.requiresSkill.trim().replace(/^\//, ''), projectDir)
      : 'has a "requiresSkill" that is not a skill\'s name';
    if (why) {
      console.log(`  DEAD       ${id} — ${why}${tag}`);
      dead++;
      return;
    }
  }
  const payload = probe(rule);
  if (!payload) {
    console.log(`  unprovable ${id} — ${declared.join(', ')}; give it a case in --cases${tag}`);
    unprovable.add(id);
    return;
  }
  const got = fire(payload, undefined, env);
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
// "loaded": ["skill"] asks as a session that has loaded those skills. "env" asks in that environment;
// without it, a case that expects a rule is asked where the rule holds.
// `verdictFor` lets a caller say what a case should now produce when the rules file has changed a
// rule's action since the case was written.
const SEVERITY = { none: 0, warn: 1, ask: 2, block: 3 };

// `inherited` marks a preset's cases run against the set that extends it. There, a stricter rule
// reaching the call first is the design, not a failure: strict prints every push for the owner,
// so the publish rule that would have asked never gets the chance. The call is still guarded, at
// least as hard as the case expected, so it passes; but it proves nothing about the rule it named.
function runCases(cases, source, verdictFor = (c) => c.verdict, inherited = false) {
  console.log(`\n${cases.length} case(s) from ${source}`);
  for (const c of cases) {
    const aim = rules.find((r) => r.id === c.expect);
    const env = askIn(c.env ? [].concat(c.env) : aim ? envsOf(aim) : ENVIRONMENTS);
    if (!env) continue;
    const got = fire(c.payload, c.loaded, env);
    const wantId = c.expect ?? null;
    const wantVerdict = verdictFor(c) ?? (wantId ? null : 'none');
    let ok = got.id === wantId && (!wantVerdict || got.verdict === wantVerdict);
    let note = '';
    if (!ok && inherited && wantId && SEVERITY[got.verdict] > SEVERITY[wantVerdict || 'block']) {
      ok = true;
      note = `  (stricter than ${wantId})`;
    }
    failed += ok ? 0 : 1;
    // A rule a case fires is proven, whatever the probe could not derive.
    if (ok && got.id && got.id === wantId) {
      live.add(got.id);
      unprovable.delete(got.id);
    }
    const detail = `${got.id || 'nothing'} (${got.verdict}, exit ${got.code})`;
    const wanted = ok ? '' : `  wanted ${wantId || 'nothing'}${wantVerdict ? ` (${wantVerdict})` : ''}`;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${(c.label || '').padEnd(28)} ${detail}${wanted}${note}`);
  }
}

function readCases(file) {
  try {
    return JSON.parse(unmark(fs.readFileSync(file, 'utf8')));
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
    runCases(relevant, `preset ${name}`, (c) => actionOf(rules[owned(c)]), true);
  }
}

const allCases = [];
for (const name of presets) {
  const file = path.join(PRESETS_DIR, `${name}.cases.json`);
  if (fs.existsSync(file)) allCases.push(...(readCases(file) || []));
}

if (casesFile) {
  const cases = readCases(casesFile);
  if (cases) {
    runCases(cases, casesFile);
    allCases.push(...cases);
  }
}

// A rule can also fail by never answering. A pattern with nested or overlapping repeats (the
// shape `git[^;]*\spush[^;]*\s…`) backtracks without end on a long line that almost matches, and
// the hook hangs until Claude Code gives up on it. This happened: one such rule took eleven
// minutes on an 85 KB command. Each pattern is timed on long inputs grown from its own cases:
// the case repeated, and the case without its last word repeated, which is the near miss that
// makes a backtracking pattern try every split. A linear pattern takes a few ms here, and one that
// is quadratic in the number of places it can start (fine on any real command) under 100 ms; a
// runaway one does not finish at all, so the line sits well clear of both.
const vm = require('vm');
const SLOW_MS = 400;
const STRESS_LEN = 20000;
const sandbox = vm.createContext({ re: null, s: '' });
const timedTest = new vm.Script('re.test(s)');

// Processor time, not the clock: on a busy machine a pattern waits its turn, and is no slower for it.
function millis(source, input) {
  sandbox.re = new RegExp(source);
  sandbox.s = input;
  const start = process.cpuUsage();
  try {
    timedTest.runInContext(sandbox, { timeout: SLOW_MS * 8 });
  } catch {
    return Infinity;
  }
  const used = process.cpuUsage(start);
  return (used.user + used.system) / 1000;
}

const grow = (s) => (s ? s.repeat(Math.ceil(STRESS_LEN / s.length)).slice(0, STRESS_LEN) : '');
function stressInputs(seeds) {
  const out = new Set(['"git push origin ', 'a ', '-x ', '\\n', 'x\\ny ', '| ', '&& '].map(grow));
  for (const seed of seeds) {
    out.add(grow(seed));
    out.add(grow(`${seed.replace(/\S+\s*$/, '')} `));
    out.add(grow(`"${seed.slice(0, Math.ceil(seed.length / 2))}`));
  }
  return [...out].filter(Boolean);
}

const FIELDS = { pathRegex: 'path', commandRegex: 'command', contentRegex: 'content' };
let slow = 0;
rules.forEach((rule, i) => {
  const mine = allCases.filter((c) => c.expect === rule.id).map((c) => c.payload?.tool_input || {});
  for (const [key, kind] of Object.entries(FIELDS)) {
    if (!rule[key]) continue;
    try {
      new RegExp(rule[key]);
    } catch {
      continue; // already reported by the engine as a malformed rule
    }
    const seeds = mine.map((input) =>
      kind === 'path' ? String(input.file_path || '') : kind === 'command' ? String(input.command || '') : JSON.stringify(input)
    );
    let worst = 0;
    for (const input of stressInputs(seeds)) {
      worst = Math.max(worst, millis(rule[key], input));
      if (worst > SLOW_MS) break; // one runaway input is the finding; the rest would only wait
    }
    if (worst > SLOW_MS) {
      const tag = from[i] !== own ? `  [${from[i]}]` : '';
      const took = worst === Infinity ? `over ${SLOW_MS * 8} ms` : `${Math.round(worst)} ms`;
      console.log(`  SLOW       ${rule.id} — ${key} took ${took} on a ${STRESS_LEN / 1000} KB input; it can hang the hook${tag}`);
      slow++;
    }
  }
});
failed += slow;

console.log(`\n${live.size} live, ${unprovable.size} unprovable, ${dead} dead, ${slow} slow, ${problems.length} problem(s)`);
if (unprovable.size) {
  console.log(`unproven: ${[...unprovable].join(', ')} — a regex rule needs a case`);
}
if (failed) {
  if (failed > slow) console.error('\nA dead rule is worse than a missing one: it looks like coverage.');
  if (slow) console.error('\nA slow rule stalls every call it is asked about; rewrite its repeats so they cannot overlap.');
  process.exit(1);
}
