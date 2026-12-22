#!/usr/bin/env node
'use strict';

// Works out how a project with rules of its own would look on the presets, and shows it. Changes
// nothing by itself: the proposal is printed, and written only where --out says.
//
//   node scripts/migrate.js [--project DIR] [--level standard] [--add a,b] [--cases FILE] [--out DIR]
//
// A rule is judged by the project's own cases, not by its name: a preset holds it when every call
// its cases stop is stopped by the preset too, and at least as hard. Then it goes, in favour of
// `extends`. A rule no case speaks for is kept, since nothing would show what is lost with it.
//
// Then every old case is put to the proposal. A call that comes out weaker is a mistake here, and
// the exit code is 1. A call the project meant to leave alone, and a preset now stops, is the owner's
// to decide: accept it, or turn that rule off in "actions".

const fs = require('fs');
const path = require('path');
const { PRESETS_DIR, actionOf, environment, findConfig, listPresets, loadPreset, matchRules, resolve, unmark } = require('./rules');

const LEVELS = ['baseline', 'standard', 'strict'];
const SEVERITY = { none: 0, warn: 1, ask: 2, block: 3 };
const SCHEMA_URL = 'https://raw.githubusercontent.com/Zoyberlo/agent-guard/main/plugins/agent-guard/agent-guard.schema.json';

// What the guard would answer to a call: a block wins wherever it stands, then an ask, then a warning.
function verdict(rules, payload, projectDir) {
  const { hits } = matchRules(rules, payload, projectDir);
  for (const action of ['block', 'ask', 'warn']) {
    const rule = hits.find((r) => actionOf(r) === action);
    if (rule) return { action, id: rule.id };
  }
  return { action: 'none', id: null };
}

const say = ({ action, id }) => (id ? `${action} by ${id}` : 'let through');
const casesOf = (name) => {
  try {
    return JSON.parse(unmark(fs.readFileSync(path.join(PRESETS_DIR, `${name}.cases.json`), 'utf8')));
  } catch {
    return [];
  }
};

// The proposal, as data: { config, cases, dropped, kept, weaker, stricter, stopped }. `written` are the
// cases as they stand in the file, with its markers, and are what the new cases file is made of.
function propose({ config, cases, written = cases, projectDir, level = 'standard', add = [] }) {
  const own = resolve({ rules: config.rules || [] }).rules;
  const already = [].concat(config.extends || []);
  const evidence = (rule) => cases.filter((c) => c.expect === rule.id);
  // How a set of rules answers the calls a rule's cases stop: all as hard, all but softer, or not all.
  const answers = (rules, rule) => evidence(rule).map((c) => verdict(rules, c.payload, projectDir));
  const holds = (rules, rule) => {
    const got = answers(rules, rule);
    return got.length > 0 && got.every((v) => SEVERITY[v.action] >= SEVERITY[actionOf(rule)]);
  };
  const rulesOf = (names) => resolve({ extends: names }).rules;

  // An add-on comes along when it was asked for, was there before, or holds a rule the level does not
  // and stops nothing the project let through: study-only refuses nearly every edit, so it would hold
  // any rule about edits, and the project's work with it.
  const base = [...new Set([level, ...already.filter((n) => !LEVELS.includes(n)), ...add])];
  const addOns = listPresets().filter((n) => !LEVELS.includes(n) && !base.includes(n));
  const intrudes = (n) => cases.some((c) => !c.expect && verdict(rulesOf([n]), c.payload, projectDir).id);
  const wanted = addOns.filter((n) => !intrudes(n) && own.some((rule) => !holds(rulesOf(base), rule) && holds(rulesOf([n]), rule)));
  const names = [...base, ...wanted];
  const inherited = rulesOf(names);

  const actions = { ...(config.actions || {}) };
  const dropped = [];
  const kept = [];
  for (const rule of own) {
    const got = answers(inherited, rule);
    const twin = inherited.find((r) => r.id === rule.id);
    if (holds(inherited, rule)) {
      dropped.push({ rule, by: [...new Set(got.map((v) => v.id))], cases: got.length });
      continue;
    }
    // Every call is stopped, by one rule, only softer: that rule in the project's own strength does it.
    const by = [...new Set(got.map((v) => v.id))];
    if (got.length && by.length === 1 && by[0]) {
      actions[by[0]] = actionOf(rule);
      dropped.push({ rule, by, cases: got.length, raised: actionOf(rule) });
      continue;
    }
    const why = !got.length ? 'no case speaks for it' : got.some((v) => v.id) ? `the presets stop ${got.filter((v) => v.id).length} of its ${got.length} cases` : 'only this project has it';
    // Under the same id it replaces the preset's rule, which is right when it covers what that one
    // does. When it does not, both stay, and the project's takes a name of its own.
    const from = twin && names.map((n) => [...(resolve({ extends: n }).presets || []), n]).flat().find((n) => (loadPreset(n).rules || []).some((r) => r.id === rule.id));
    const theirs = from ? casesOf(from).filter((c) => c.expect === rule.id) : [];
    const missed = theirs.filter((c) => !matchRules([rule], c.payload, projectDir).hits.length);
    kept.push({ rule, why, id: missed.length ? `${rule.id}-own` : rule.id, replaces: Boolean(twin) && !missed.length, missed: missed.length });
  }

  const { rules: _, extends: __, actions: ___, ...rest } = config;
  const next = {
    $schema: SCHEMA_URL,
    ...rest,
    extends: names.length === 1 ? names[0] : names,
    ...(Object.keys(actions).length ? { actions } : {}),
    ...(kept.length ? { rules: kept.map((k) => ({ ...k.rule, id: k.id })) } : {}),
  };

  // Every old case, put to the proposal.
  const { rules, problems } = resolve(next);
  const weaker = [];
  const stricter = [];
  const stopped = [];
  const nextCases = cases.map((c, i) => {
    const now = verdict(rules, c.payload, projectDir);
    const before = c.expect ? { action: actionOf(own.find((r) => r.id === c.expect) || {}), id: c.expect } : { action: 'none', id: null };
    if (!c.expect && now.id) {
      stopped.push({ c, now });
      return written[i]; // As it was, so check.js fails on it until the owner decides.
    }
    if (SEVERITY[now.action] < SEVERITY[before.action]) weaker.push({ c, before, now });
    else if (SEVERITY[now.action] > SEVERITY[before.action]) stricter.push({ c, before, now });
    return c.expect ? { ...written[i], expect: now.id, verdict: now.action } : written[i];
  });
  return { config: next, cases: nextCases, names, wanted, dropped, kept, weaker, stricter, stopped, problems };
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
        const script = (/([\w.-]+\.(?:[cm]?js|sh|py))\b/.exec(h.command || '') || [])[1];
        if (script && /\.claude\b/.test(h.command)) found.push({ file: `.claude/${name}`, event, script });
      }
    }
  }
  return found;
}

function main(argv) {
  const after = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const projectDir = path.resolve(after('--project') || process.env.CLAUDE_PROJECT_DIR || process.cwd());
  const stop = (text) => {
    console.error(text);
    process.exitCode = 2;
  };
  const level = after('--level') || 'standard';
  const add = (after('--add') || '').split(',').filter(Boolean);
  const unknown = [level, ...add].find((n) => !listPresets().includes(n));
  if (!LEVELS.includes(level) || unknown) return stop(`no level or add-on "${unknown || level}"; levels: ${LEVELS.join(', ')}; add-ons: ${listPresets().filter((n) => !LEVELS.includes(n)).join(', ')}`);
  const found = findConfig(projectDir);
  if (!found) return stop(`no rules file under ${projectDir}; init.js starts one`);
  if (found.error) return stop(`cannot read ${found.file}: ${found.error}`);

  const casesFile = after('--cases') || path.join(path.dirname(found.file), 'agent-guard.cases.json');
  const raw = fs.existsSync(casesFile) ? fs.readFileSync(casesFile, 'utf8') : '[]';
  const cases = JSON.parse(unmark(raw));
  const p = propose({ config: found.config, cases, written: JSON.parse(raw), projectDir, level, add });

  const print = (title, list, line) => {
    if (list.length) console.log(`\n${title}\n${list.map((x) => `  ${line(x)}`).join('\n')}`);
  };
  console.log(`${found.file}: ${(found.config.rules || []).length} rule(s) of its own, ${cases.length} case(s), asked as on ${environment()}`);
  console.log(`Proposed: extends ${p.names.join(', ')}${p.wanted.length ? ` (${p.wanted.join(', ')} because it holds a rule the level does not)` : ''}`);
  print(`Go, the presets hold them (${p.dropped.length}):`, p.dropped, (d) => `${d.rule.id}: ${d.by.join(', ')}, all ${d.cases} case(s)${d.raised ? `; "actions" sets it to ${d.raised}` : ''}`);
  print(`Stay the project's own (${p.kept.length}):`, p.kept, (k) => `${k.rule.id}: ${k.why}${k.replaces ? '; replaces the preset\'s rule of that name' : k.missed ? `; kept as ${k.id} beside the preset's, which stops ${k.missed} call(s) this one does not` : ''}`);
  print(`For the owner to decide, calls the project let through that a preset now stops (${p.stopped.length}):`, p.stopped, (s) => `${s.c.label || 'unnamed'}: ${say(s.now)}`);
  print(`Stricter than before (${p.stricter.length}):`, p.stricter, (s) => `${s.c.label || 'unnamed'}: was ${s.before.action}, now ${say(s.now)}`);
  print(`WEAKER than before (${p.weaker.length}), so this proposal is wrong:`, p.weaker, (s) => `${s.c.label || 'unnamed'}: was ${say(s.before)}, now ${say(s.now)}`);
  print('Problems:', p.problems, (x) => x);
  print('To take out by hand once the new rules are in, or both guards run:', leftovers(projectDir), (l) => `${l.file}: the ${l.event} hook that runs .claude/${l.script}. Read it first: it may do more than the plugin does.`);

  const out = after('--out');
  if (out) {
    fs.mkdirSync(out, { recursive: true });
    const put = (name, text) => {
      const file = path.join(out, name);
      // What stood there is kept: these files are often not in git. The first one kept is the original.
      if (fs.existsSync(file) && !fs.existsSync(`${file}.before`)) fs.renameSync(file, `${file}.before`);
      fs.writeFileSync(file, text);
    };
    put('agent-guard.json', `${JSON.stringify(p.config, null, 2)}\n`);
    if (p.cases.length) put('agent-guard.cases.json', `[\n${p.cases.map((c) => `  ${JSON.stringify(c)}`).join(',\n')}\n]\n`);
    console.log(`\nWritten to ${path.resolve(out)}. A file that was there is beside the new one, as *.before.`);
  } else {
    console.log(`\n${JSON.stringify(p.config, null, 2)}`);
  }
  process.exitCode = p.weaker.length || p.problems.length ? 1 : 0;
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { SCHEMA_URL, leftovers, propose };
