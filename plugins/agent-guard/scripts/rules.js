'use strict';

// Turns a rules file into the flat list of rules guard.js enforces. Shared by guard.js and
// check.js, so the checker analyses exactly the set the engine answers from: a second copy of
// this resolution would drift, and check.js would then report on rules the engine does not run.

const fs = require('fs');
const path = require('path');

const PRESETS_DIR = path.join(__dirname, '..', 'presets');
const ACTIONS = ['block', 'warn', 'off'];
// A preset is named, never located: a name cannot climb out of the presets directory.
const PRESET_NAME = /^[a-z0-9][a-z0-9-]*$/;

// The project's rules file. null when the project has not opted in, { file, error } when the
// file is there but unreadable, { file, config } otherwise. agent-guard.json is the documented
// name; rules.json is accepted so an older setup keeps working. `named` points at one file
// directly, which is how check.js can test a rules set that is not installed anywhere.
function findConfig(projectDir, named) {
  const candidates = named
    ? [named]
    : ['agent-guard.json', 'rules.json'].map((n) => path.join(projectDir, '.claude', n));
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      return { file, config: JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch (e) {
      return { file, error: e.message };
    }
  }
  return null;
}

function listPresets() {
  try {
    return fs
      .readdirSync(PRESETS_DIR)
      .filter((f) => f.endsWith('.json') && !f.endsWith('.cases.json'))
      .map((f) => f.slice(0, -'.json'.length))
      .sort();
  } catch {
    return [];
  }
}

function loadPreset(name) {
  return JSON.parse(fs.readFileSync(path.join(PRESETS_DIR, `${name}.json`), 'utf8'));
}

// Flattens `extends`, then applies `actions`. The order is what a reader would get by pasting
// each preset's rules above the rules that extend it: a preset's own presets first, then its
// rules. A rule whose id is already in the list from a preset replaces it in place, which is how
// a project narrows a preset's rule rather than turning it off. `actions` changes the action of a
// rule already in the list: "block", "warn", or "off" to drop it.
//
// Nothing here throws on a bad file. Every problem is collected and the rest still resolves, so
// one typo cannot disarm every other rule, and the caller decides how loudly to say so.
function resolve(config, { label = 'rules', load = loadPreset } = {}) {
  const entries = []; // { rule, from }; null once a rule is turned off
  const at = new Map(); // id -> index in entries
  const presets = []; // every preset included, once, in the order its rules appear
  const problems = [];

  function put(rule, from) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
      problems.push(`${from}: a rule that is not an object`);
      return;
    }
    const id = rule.id;
    const prior = id ? at.get(id) : undefined;
    if (prior !== undefined && (!entries[prior] || entries[prior].from !== from)) {
      entries[prior] = { rule, from };
      return;
    }
    // Two rules by one name in one file is a mistake, not an override. Both stay in force, as
    // they always did, but the second can no longer be told apart in the log or by check.js.
    if (prior !== undefined) problems.push(`${from}: two rules named "${id}"; ids must be unique`);
    else if (id) at.set(id, entries.length);
    entries.push({ rule, from });
  }

  function walk(cfg, from, chain) {
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
      problems.push(`${from}: not a JSON object`);
      return;
    }

    for (const name of cfg.extends === undefined ? [] : [].concat(cfg.extends)) {
      if (typeof name !== 'string' || !PRESET_NAME.test(name)) {
        problems.push(`${from}: extends ${JSON.stringify(name)}, which is not a preset name`);
        continue;
      }
      if (chain.includes(name)) {
        problems.push(`${from}: extends "${name}", which extends it back (${[...chain, name].join(' -> ')})`);
        continue;
      }
      if (presets.includes(name)) continue;
      let preset;
      try {
        preset = load(name);
      } catch (e) {
        problems.push(
          e.code === 'ENOENT'
            ? `${from}: extends "${name}", and there is no such preset (have: ${listPresets().join(', ') || 'none'})`
            : `preset "${name}" cannot be read — ${e.message}`
        );
        continue;
      }
      walk(preset, name, [...chain, name]);
      presets.push(name);
    }

    if (cfg.rules !== undefined && !Array.isArray(cfg.rules)) {
      problems.push(`${from}: "rules" is not a list`);
    }
    for (const rule of Array.isArray(cfg.rules) ? cfg.rules : []) put(rule, from);

    if (cfg.actions === undefined) return;
    if (!cfg.actions || typeof cfg.actions !== 'object' || Array.isArray(cfg.actions)) {
      problems.push(`${from}: "actions" is not an object`);
      return;
    }
    for (const [id, action] of Object.entries(cfg.actions)) {
      if (!ACTIONS.includes(action)) {
        problems.push(`${from}: actions["${id}"] is ${JSON.stringify(action)}; use ${ACTIONS.join(', ')}`);
        continue;
      }
      const i = at.get(id);
      // An override aimed at a rule that is not there does nothing, and says nothing, which is
      // the same failure as a dead rule: it reads as a decision that is not being carried out.
      if (i === undefined || !entries[i]) {
        problems.push(`${from}: actions names "${id}", and no rule by that id is in force above it`);
        continue;
      }
      entries[i] = action === 'off' ? null : { rule: { ...entries[i].rule, action }, from: entries[i].from };
    }
  }

  walk(config, label, []);
  const kept = entries.filter(Boolean);
  return { rules: kept.map((e) => e.rule), from: kept.map((e) => e.from), presets, problems };
}

module.exports = { PRESETS_DIR, findConfig, listPresets, loadPreset, resolve };
