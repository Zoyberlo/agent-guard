#!/usr/bin/env node
'use strict';

// Works out how a project with rules of its own would look on the presets, and shows it. Changes
// nothing by itself: the proposal is printed, and written only where --out says.
//
//   node scripts/migrate.js [--project DIR] [--level LEVEL] [--add a,b] [--cases FILE] [--out DIR]
//
// A rule goes only when the presets are shown to hold it: they stop every call its cases stop, and a
// call made up for every alternative in its own patterns (samples.js), at least as hard, wherever the
// rule held: Windows, WSL, Linux. The cases alone are not enough, since one may speak for half a
// rule. What cannot be shown stays the project's.
//
// Then the whole old set is set against the new one: the project's cases, and those of the presets it
// extended. A call that comes out weaker is a mistake here, and the exit code is 1. A call the
// project meant to leave alone, and a preset now stops, is the owner's to decide: accept it, or turn
// that rule off in "actions".

const fs = require('fs');
const path = require('path');
const { ENVIRONMENTS, PRESETS_DIR, actionOf, envsOf, findConfig, listPresets, loadPreset, matchRules, resolve, toolsOf, unmark } = require('./rules');
const { LEVELS, assess, report, suggest } = require('./assess');
const { samplesOf } = require('./samples');

const SEVERITY = { none: 0, warn: 1, ask: 2, block: 3 };
const SCHEMA_URL = 'https://raw.githubusercontent.com/Zoyberlo/agent-guard/main/plugins/agent-guard/agent-guard.schema.json';

// Work any project does. An add-on that stops one of these is a way of working and not a set of
// traps (study-only refuses every edit), so it is the owner's to choose.
const ORDINARY = [
  ...['/p/src/app.js', '/p/app/Http/a.php', '/p/README.md'].map((file_path) => ({ tool_name: 'Edit', tool_input: { file_path, old_string: 'a', new_string: 'b' } })),
  ...['npm test', 'git status', 'ls -la'].map((command) => ({ tool_name: 'Bash', tool_input: { command } })),
];

// What the guard would answer to a call in one environment: a block wins wherever it stands, then an
// ask, then a warning. A rule that waits for a skill waits unless the case says the skill is loaded.
function verdict(rules, payload, projectDir, env, loaded = []) {
  const before = process.env.AGENT_GUARD_ENV;
  process.env.AGENT_GUARD_ENV = env;
  try {
    const { hits } = matchRules(rules, payload, projectDir, (name) => ([].concat(loaded).includes(name) ? null : { how: '' }));
    for (const action of ['block', 'ask', 'warn']) {
      const rule = hits.find((r) => actionOf(r) === action);
      if (rule) return { action, id: rule.id };
    }
    return { action: 'none', id: null };
  } finally {
    if (before === undefined) delete process.env.AGENT_GUARD_ENV;
    else process.env.AGENT_GUARD_ENV = before;
  }
}

const say = ({ action, id }) => (id ? `${action} by ${id}` : 'let through');
const callText = ({ tool_name, tool_input: i }) => `${tool_name} ${(i.command || `${i.file_path}: ${i.new_string || i.content || ''}`).replace(/\s+/g, ' ').slice(0, 90)}`;
const envsOfRule = (rule) => {
  try {
    return envsOf(rule);
  } catch {
    return ENVIRONMENTS; // check.js says what is wrong with it
  }
};
const casesOf = (name) => {
  try {
    return JSON.parse(unmark(fs.readFileSync(path.join(PRESETS_DIR, `${name}.cases.json`), 'utf8')));
  } catch {
    return [];
  }
};

// The proposal, as data. `written` are the cases as they stand in the file, with its markers, and are
// what the new cases file is made of.
function propose({ config, cases, written = cases, projectDir, level, add = [] }) {
  const old = resolve(config);
  const own = resolve({ rules: config.rules || [] }).rules.map((rule) => old.rules.find((r) => r.id === rule.id) || rule);
  const already = [].concat(config.extends || []).filter((n) => typeof n === 'string');
  // The level the project is on is kept unless another is asked for.
  const oldLevel = LEVELS.filter((n) => old.presets.includes(n)).pop();
  const start = level || oldLevel || 'standard';
  // Asked for thousands of times, and each time it would read the preset files again.
  const resolved = new Map();
  const rulesOf = (names) => {
    const key = names.join();
    if (!resolved.has(key)) resolved.set(key, resolve({ extends: names }).rules);
    return resolved.get(key);
  };

  // Every call that speaks for a rule, in every environment where it must hold.
  const proof = new Map();
  for (const rule of own) {
    const envs = envsOfRule(rule);
    const alone = [{ ...rule, requiresSkill: undefined }];
    const tools = toolsOf(rule).filter((t) => ['Bash', 'PowerShell', 'Edit', 'Write'].includes(t));
    const { calls, whole } = samplesOf(rule, tools, (payload) => verdict(alone, payload, projectDir, envs[0]).id !== null);
    const told = cases.filter((c) => c.expect === rule.id).map((c) => ({ payload: c.payload, envs: c.env ? [].concat(c.env) : envs }));
    proof.set(rule, { whole: whole && rule.requiresSkill === undefined, cases: told.length, calls: [...told, ...calls.map((payload) => ({ payload, envs }))] });
  }
  // How a set of rules answers all of that, and the first call it answers too softly.
  const trial = (rules, rule) => {
    const answers = proof.get(rule).calls.flatMap(({ payload, envs }) => envs.map((env) => ({ payload, env, now: verdict(rules, payload, projectDir, env) })));
    const lost = answers.find((a) => SEVERITY[a.now.action] < SEVERITY[actionOf(rule)]);
    return { answers, lost, by: [...new Set(answers.map((a) => a.now.id))], holds: answers.length > 0 && !lost };
  };

  // An add-on comes along when it was asked for, was there before, or holds a rule the level does not
  // and stops nothing the project let through.
  const base = [...new Set([start, ...already.filter((n) => !LEVELS.includes(n)), ...add])];
  const addOns = listPresets().filter((n) => !LEVELS.includes(n) && !base.includes(n));
  const quiet = [...cases.filter((c) => !c.expect).map((c) => c.payload), ...ORDINARY];
  const intrudes = (n) => ENVIRONMENTS.some((env) => quiet.some((payload) => verdict(rulesOf([n]), payload, projectDir, env).id));
  const wanted = addOns.filter((n) => !intrudes(n) && own.some((rule) => !trial(rulesOf(base), rule).holds && trial(rulesOf([n]), rule).holds));
  const names = [...base, ...wanted];
  const inherited = rulesOf(names);

  // For a rule that stays: a level or an add-on that would hold it whole, or most of it.
  const nearest = (rule) => {
    const tried = listPresets().filter((n) => !names.includes(n) && !intrudes(n)).map((n) => ({ n, t: trial(rulesOf([n]), rule) }));
    const whole = tried.find(({ t }) => t.holds);
    if (whole) return `"${whole.n}" would hold it`;
    const share = (t) => t.answers.filter((a) => SEVERITY[a.now.action] >= SEVERITY[actionOf(rule)]).length / (t.answers.length || 1);
    const best = tried.sort((a, b) => share(b.t) - share(a.t))[0];
    return best && share(best.t) >= 0.5 ? `"${best.n}" would hold most of it, and let through ${callText(best.t.lost.payload)}` : null;
  };

  const actions = { ...(config.actions || {}) };
  const dropped = [];
  const kept = [];
  for (const rule of own) {
    const { whole, cases: told } = proof.get(rule);
    const t = trial(inherited, rule);
    // Every call is stopped, by one rule, only softer: that rule in the project's own strength does it.
    const raise = !t.holds && t.by.length === 1 && t.by[0];
    if (whole && (t.holds || raise)) {
      if (raise) actions[raise] = actionOf(rule);
      dropped.push({ rule, by: t.by.filter(Boolean), cases: told, made: proof.get(rule).calls.length - told, raised: raise ? actionOf(rule) : null });
      continue;
    }
    const why = rule.requiresSkill !== undefined ? 'it waits for a skill of this project'
      : !t.answers.length ? 'no case speaks for it, and its pattern cannot be tried'
        : t.lost && t.by.some(Boolean) ? `${(nearest(rule) || '').endsWith('hold it') ? `${nearest(rule)}; these presets` : 'the presets'} stop part of it, and let through ${callText(t.lost.payload)}${t.lost.now.id ? ` (only ${t.lost.now.action})` : ''}${t.answers.some((a) => a.env !== t.lost.env && SEVERITY[a.now.action] >= SEVERITY[actionOf(rule)] && a.payload === t.lost.payload) ? ` on ${t.lost.env}` : ''}`
          : t.lost ? nearest(rule) || 'only this project has it'
            : `${t.by.filter(Boolean).join(', ')} stops all that could be tried, but part of its pattern could not be`;
    // Under the same id it replaces the preset's rule, which is right when it covers what that one
    // does. When it does not, both stay, and the project's takes a name of its own.
    const twin = inherited.find((r) => r.id === rule.id);
    const from = twin && names.flatMap((n) => [...(resolve({ extends: n }).presets || []), n]).find((n) => (loadPreset(n).rules || []).some((r) => r.id === rule.id));
    const missed = (from ? casesOf(from) : []).filter((c) => c.expect === rule.id && !verdict([rule], c.payload, projectDir, envsOfRule(rule)[0]).id);
    kept.push({ rule, why, id: missed.length ? `${rule.id}-own` : rule.id, replaces: Boolean(twin) && !missed.length, missed: missed.length });
  }

  const { rules: _, extends: __, actions: ___, ...rest } = config;
  const next = {
    $schema: SCHEMA_URL,
    ...rest,
    extends: names.length === 1 ? names[0] : names,
    ...(Object.keys(actions).length ? { actions } : {}),
    ...(kept.length ? { rules: kept.map((k) => ({ ...(config.rules || []).find((r) => r.id === k.rule.id), id: k.id })) } : {}),
  };

  // The old set against the new one, by what each really answers.
  const { rules, problems } = resolve(next);
  const weaker = [];
  const stricter = [];
  const stopped = [];
  const compare = (c, label, note) => {
    const envs = c.env ? [].concat(c.env) : ENVIRONMENTS;
    let worst = null;
    for (const env of envs) {
      const before = verdict(old.rules, c.payload, projectDir, env, c.loaded);
      const now = verdict(rules, c.payload, projectDir, env, c.loaded);
      const move = SEVERITY[now.action] - SEVERITY[before.action];
      if (move < 0) return weaker.push({ label, before, now, env, call: c.payload });
      if (move > 0 && !worst) worst = { label, before, now, env, call: c.payload };
    }
    if (worst && note) (worst.before.id ? stricter : stopped).push(worst);
    return undefined;
  };
  const here = (c) => [].concat(c.env || ENVIRONMENTS);
  const nextCases = cases.map((c, i) => {
    compare(c, c.label || 'unnamed', true);
    if (!c.expect) return written[i]; // Left as it was, so check.js fails on it until the owner decides.
    const env = here(c).find((e) => verdict(rules, c.payload, projectDir, e, c.loaded).id) || here(c)[0];
    const now = verdict(rules, c.payload, projectDir, env, c.loaded);
    return { ...written[i], expect: now.id, verdict: now.action };
  });
  for (const name of old.presets) for (const c of casesOf(name)) compare(c, `${name}: ${c.label}`, false);
  const strangers = [...new Set(cases.map((c) => c.expect).filter((id) => id && !old.rules.some((r) => r.id === id)))];

  return { config: next, cases: nextCases, names, wanted, oldLevel, dropped, kept, weaker, stricter, stopped, problems: [...problems, ...strangers.map((id) => `a case expects "${id}", and there is no rule by that name`)] };
}

// What stands outside the rules file: hooks that run the project's own engine, and the files they run.
function leftovers(projectDir) {
  const found = [];
  for (const name of ['settings.json', 'settings.local.json']) {
    let settings;
    try {
      settings = JSON.parse(fs.readFileSync(path.join(projectDir, '.claude', name), 'utf8'));
    } catch {
      continue;
    }
    for (const [event, groups] of Object.entries(settings.hooks || {})) {
      for (const h of [].concat(groups).flatMap((g) => (g && g.hooks) || [])) {
        const script = (/(\.claude[\\/][^\s"']*\.(?:[cm]?js|sh|py))\b/.exec(h.command || '') || [])[1];
        if (script) found.push({ file: `.claude/${name}`, event, script: script.replace(/\\/g, '/') });
      }
    }
  }
  return found;
}

function main(argv) {
  const after = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const projectDir = path.resolve(after('--project') || process.env.CLAUDE_PROJECT_DIR || process.cwd());
  // On stdout: the skill shows the model only that.
  const stop = (text) => {
    console.log(text);
    process.exitCode = 2;
  };
  const level = after('--level');
  const add = (after('--add') || '').split(',').filter(Boolean);
  const unknown = [...(level ? [level] : []), ...add].find((n) => !listPresets().includes(n));
  if (unknown || (level && !LEVELS.includes(level))) return stop(`There is no level or add-on "${unknown || level}". Levels: ${LEVELS.join(', ')}. Add-ons: ${listPresets().filter((n) => !LEVELS.includes(n)).join(', ')}.`);
  const found = findConfig(projectDir);
  if (!found) return stop(`There is no rules file under ${projectDir}; /agent-guard:init starts one.`);
  if (found.error) return stop(`${found.file} cannot be read: ${found.error}`);

  const casesFile = after('--cases') || path.join(path.dirname(found.file), 'agent-guard.cases.json');
  let written = [];
  let cases = [];
  if (fs.existsSync(casesFile)) {
    try {
      const raw = fs.readFileSync(casesFile, 'utf8').replace(/^\uFEFF/, '');
      written = JSON.parse(raw);
      cases = JSON.parse(unmark(raw));
      if (!Array.isArray(cases) || cases.some((c) => !c || !c.payload)) throw new Error('not a list of cases, each with a payload');
    } catch (e) {
      return stop(`${casesFile} cannot be read: ${e.message}. The cases are what shows that nothing is lost, so mend the file first.`);
    }
  }
  const p = propose({ config: found.config, cases, written, projectDir, level, add });

  const print = (title, list, line, most = 40) => {
    if (list.length) console.log(`\n${title}\n${list.slice(0, most).map((x) => `  ${line(x)}`).join('\n')}${list.length > most ? `\n  ...and ${list.length - most} more` : ''}`);
  };
  console.log(`${found.file}: ${(found.config.rules || []).length} rule(s) of its own, ${cases.length} case(s)`);
  console.log(`Proposed: extends ${p.names.join(', ')}${p.wanted.length ? ` (${p.wanted.join(', ')}: a rule of the project's is there and not in the level)` : ''}${p.oldLevel ? `; it was on ${p.oldLevel}` : ''}`);
  print(`WEAKER than before (${p.weaker.length}). Do not take this proposal as it is:`, p.weaker, (s) => `${s.label}, on ${s.env}: was ${say(s.before)}, now ${say(s.now)}`);
  print(`Go, the presets hold them (${p.dropped.length}):`, p.dropped, (d) => `${d.rule.id}: ${d.by.join(', ')}; shown by ${d.cases} case(s) and ${d.made} call(s) made from its pattern${d.raised ? `; "actions" sets it to ${d.raised}` : ''}`);
  print(`Stay the project's own (${p.kept.length}):`, p.kept, (k) => `${k.rule.id}: ${k.why}${k.replaces ? '; replaces the preset\'s rule of that name' : k.missed ? `; kept as ${k.id} beside the preset's, which stops ${k.missed} call(s) this one does not` : ''}`);
  print(`For the owner to decide, calls the project let through that a preset now stops (${p.stopped.length}):`, p.stopped, (s) => `${s.label}: ${say(s.now)}`);
  print(`Stricter than before (${p.stricter.length}):`, p.stricter, (s) => `${s.label}: was ${s.before.action}, now ${say(s.now)}`);
  print('Problems:', p.problems, (x) => x);
  print('To take out by hand once the new rules are in, or both guards run:', leftovers(projectDir), (l) => `${l.file}: the ${l.event} hook that runs ${l.script}. Read it first: it may do more than the plugin does.`);

  process.exitCode = p.weaker.length || p.problems.length ? 1 : 0;
  const out = after('--out');
  if (!out) {
    const more = Object.entries(suggest(projectDir)).filter(([n]) => !p.names.includes(n));
    for (const [name, why] of more) console.log(`\nSuggested: --add ${name}, since ${why}.`);
    const proposal = resolve(p.config).rules;
    const on = [...proposal, ...resolve({ extends: more.map(([n]) => n) }).rules].map((r) => r.id);
    console.log(`\n${report(assess(projectDir, { 'the rules now': resolve(found.config).rules, 'this proposal': proposal }), new Set(on))}`);
    return console.log(`\n${JSON.stringify(p.config, null, 2)}`);
  }
  if (p.weaker.length && !argv.includes('--force')) return console.log('\nNot written, since it is weaker than what the project has. --force writes it all the same.');
  try {
    fs.mkdirSync(out, { recursive: true });
    const put = (name, text) => {
      const file = path.join(out, name);
      // What stood there is kept: these files are often not in git. The first one kept is the original.
      if (fs.existsSync(file) && !fs.existsSync(`${file}.before`)) fs.renameSync(file, `${file}.before`);
      fs.writeFileSync(file, text);
    };
    put('agent-guard.json', `${JSON.stringify(p.config, null, 2)}\n`);
    if (p.cases.length) put('agent-guard.cases.json', `[\n${p.cases.map((c) => `  ${JSON.stringify(c)}`).join(',\n')}\n]\n`);
  } catch (e) {
    return stop(`\nCannot write to ${path.resolve(out)}: ${e.message}`);
  }
  return console.log(`\nWritten to ${path.resolve(out)}. A file that was there is beside the new one, as *.before.`);
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { SCHEMA_URL, leftovers, propose };
