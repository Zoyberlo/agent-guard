'use strict';

// Turns a rules file into the flat list of rules guard.js enforces, and decides which of them a
// tool call trips. Shared by guard.js, stop.js and check.js, so the checker analyses exactly the
// set the engine answers from: a second copy would drift, and check.js would then report on rules
// the engine does not run. Three projects once carried their own copies of the engine; within
// three months no two of them were the same.

const fs = require('fs');
const os = require('os');
const path = require('path');

const PRESETS_DIR = path.join(__dirname, '..', 'presets');
// block: exit 2, the message goes back to the model. ask: the owner's permission prompt opens,
// with the message as its reason. warn: the call goes through and the message reaches the model.
const ACTIONS = ['block', 'ask', 'warn'];
const OVERRIDES = [...ACTIONS, 'off'];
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
      if (!OVERRIDES.includes(action)) {
        problems.push(`${from}: actions["${id}"] is ${JSON.stringify(action)}; use ${OVERRIDES.join(', ')}`);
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

const actionOf = (rule) => (ACTIONS.includes(rule.action) ? rule.action : 'block');

// One tool may be written as a string. Left as a string it would still "work", as a substring
// test: "EditWrite".includes("Write") is true, and a typo would match tools nobody named.
const toolsOf = (rule) => (rule.tools === undefined ? ['Edit', 'Write'] : [].concat(rule.tools));

// Absolute in any convention: POSIX, drive-lettered, or a UNC share. Checked by hand rather than
// with path.isAbsolute because this runs on Windows against paths that are often POSIX.
function isAbsolute(p) {
  return p.startsWith('/') || p.startsWith('\\') || /^[A-Za-z]:/.test(p);
}

// The Stop hook asks about every added line, so a pattern is compiled once, not once per line.
// No flags, so test() keeps no state between calls.
const compiled = new Map();
function regex(source) {
  if (!compiled.has(source)) compiled.set(source, new RegExp(source));
  return compiled.get(source);
}

// Where the hook process runs, which is where the agent's commands start: Windows, a Linux inside WSL,
// or any other system (macOS counts as linux here). Found out on every call and never configured, so
// nobody has to keep it right. A project on a WSL share, opened by Claude Code on Windows, is windows.
// AGENT_GUARD_ENV is how check.js asks for another one.
const ENVIRONMENTS = ['windows', 'wsl', 'linux'];
function environment(env = process.env) {
  if (ENVIRONMENTS.includes(env.AGENT_GUARD_ENV)) return env.AGENT_GUARD_ENV;
  if (process.platform === 'win32') return 'windows';
  return process.platform === 'linux' && (env.WSL_DISTRO_NAME || env.WSL_INTEROP || /microsoft/i.test(os.release())) ? 'wsl' : 'linux';
}

// The environments a rule is for: all of them unless its `env` names some.
function envsOf(rule) {
  if (rule.env === undefined) return ENVIRONMENTS;
  const list = [].concat(rule.env);
  const odd = list.find((name) => !ENVIRONMENTS.includes(name));
  if (odd !== undefined || !list.length) throw new Error(`"env" is ${JSON.stringify(rule.env)}; use ${ENVIRONMENTS.join(', ')}`);
  return list;
}

// Tools that do another tool's job under other field names. A command run through Monitor is a
// shell command, and a notebook cell is an edit to a file, so every rule written for Bash or Edit
// holds for them without each rule having to name them. A rule may still name them itself.
const SAME_AS = {
  Monitor: (input) => ({ tool: 'Bash', input }),
  NotebookEdit: (input) => ({
    tool: 'Edit',
    input: { file_path: input.notebook_path, new_string: input.new_source === undefined ? '' : input.new_source },
  }),
};

// A command without the documents it writes: `cat > README.md <<'EOF'` puts the text that follows in a
// file, and a guide that names `docker volume rm` runs nothing. Only what cat or tee write to a file
// people read; a script or code written this way is still looked at, and so is all that a shell or an
// interpreter is fed.
const OPENS = /\b(?:cat|tee)\b[^\n]*<<-?\s*(["']?)([A-Za-z_]\w*)\1/;
const DOCUMENT = /(?:>>?|\btee(?:\s+-a)?)\s*(?:"[^"\n]*|'[^'\n]*|[^\s"'|;&<>]*)\.(?:mdx?|txt|rst|adoc|html?)\b/i;
function withoutDocuments(command) {
  if (!command.includes('<<')) return command;
  const out = [];
  let end = null;
  for (const line of command.split('\n')) {
    if (end !== null && line.trim() !== end) continue;
    end = null;
    out.push(line);
    const opens = OPENS.exec(line);
    if (opens && DOCUMENT.test(line) && !/\|\s*(?:\w*sh|python3?|node|php)\b/.test(line)) end = opens[2];
  }
  // Never closed: not a heredoc after all, so nothing was a document.
  return end === null ? out.join('\n') : command;
}

// Every rule a tool call trips, in rule order. A rule matches when every condition it declares
// matches; a rule that declares none matches nothing, since the alternative is an empty rule
// silently blocking the whole session. A rule that throws (a broken regex, a `tools` that is not
// a list) is skipped and named in `broken`, and never takes the rules beside it down with it.
//
// `requiresSkill` narrows a match rather than making one: a rule whose conditions hold is a hit only
// while the skill it names is not loaded, and its message then ends with how to load it. `need`
// answers that (skills.js, forCall). A caller that cannot know, as the Stop hook cannot, leaves it
// out, and such a rule stays quiet there.
function matchRules(rules, payload, projectDir, need = null) {
  const tool = String(payload.tool_name || '');
  const same = SAME_AS[tool] ? SAME_AS[tool](payload.tool_input || {}) : null;
  const names = same ? [tool, same.tool] : [tool];
  const input = same ? same.input : payload.tool_input || {};
  // A relative path would silently miss a rule written with a leading slash, and a guard that
  // stops matching depending on how the call was phrased is worse than no guard. Resolve, then
  // normalise separators so one pattern covers POSIX, Windows and UNC alike.
  const rawPath = String(input.file_path || '');
  const filePath = rawPath
    ? (isAbsolute(rawPath) ? rawPath : path.resolve(projectDir, rawPath)).replace(/\\/g, '/')
    : '';
  const command = String(input.command || '');
  const plain = withoutDocuments(command);
  const body = JSON.stringify(input);

  const here = environment();
  const hits = [];
  const broken = [];
  for (const rule of rules) {
    try {
      if (!envsOf(rule).includes(here)) continue;
      if (!toolsOf(rule).some((t) => names.includes(t))) continue;
      const tests = [
        [rule.path, () => filePath.includes(rule.path)],
        [rule.pathRegex, () => regex(rule.pathRegex).test(filePath)],
        [rule.command, () => (rule.documents ? command : plain).includes(rule.command)],
        [rule.commandRegex, () => regex(rule.commandRegex).test(rule.documents ? command : plain)],
        [rule.content, () => body.includes(rule.content)],
        [rule.contentRegex, () => regex(rule.contentRegex).test(body)],
      ].filter(([value]) => value);
      if (!tests.length || !tests.every(([, test]) => test())) continue;
      if (rule.requiresSkill === undefined) {
        hits.push(rule);
        continue;
      }
      const missing = need ? need(rule.requiresSkill, filePath) : null;
      if (missing && missing.problem) broken.push(`rule "${rule.id || 'unnamed'}" ${missing.problem}, and is skipped`);
      else if (missing) hits.push({ ...rule, message: [rule.message, missing.how].filter(Boolean).join(' ') });
    } catch (e) {
      broken.push(`rule "${rule.id || 'unnamed'}" is malformed (${e.message}) and is skipped`);
    }
  }
  return { hits, broken, subject: filePath || command || tool };
}

// "mode" in the project's own rules file. In observe mode a block or an ask becomes a warning and
// is logged as OBSERVE, so a stricter level can run on a project before it bites. A preset cannot
// set it: what a level does is the project's decision. AGENT_GUARD_ENFORCE=1 forces enforce, which
// is how check.js tests what the rules would do; nothing can force observe from outside the file.
const MODES = ['enforce', 'observe'];
function modeOf(config) {
  if (process.env.AGENT_GUARD_ENFORCE === '1' || !config || config.mode === undefined) return { mode: 'enforce' };
  if (MODES.includes(config.mode)) return { mode: config.mode };
  return { mode: 'enforce', problem: `"mode" is ${JSON.stringify(config.mode)}, not "enforce" or "observe", so every rule is enforced` };
}

// Cases can stay ASCII: a marker stands for a character a rule looks for, so a rule against
// Cyrillic or the em dash can be tested from a file that contains neither.
const MARKERS = {
  '{{cyrillic}}': '\u043f\u043b\u0430\u043d',
  '{{em-dash}}': '\u2014',
  '{{hebrew}}': '\u05e9\u05dc\u05d5\u05dd',
};
function unmark(raw) {
  return raw.replace(/\{\{(?:[a-z-]+|U\+[0-9A-Fa-f]{4,6})\}\}/g, (m) =>
    MARKERS[m] || (m.startsWith('{{U+') ? String.fromCodePoint(parseInt(m.slice(4, -2), 16)) : m)
  );
}

// Fields of the project's own file that the engine does not know. It ignores them, so a rule with
// "contnet" just loses that condition and fires on more than it should. The fields come from the
// schema; one that starts with an underscore is a note.
function unknownFields(config) {
  let known;
  try {
    known = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'agent-guard.schema.json'), 'utf8')).properties;
  } catch {
    return [];
  }
  const odd = (object, fields, where) =>
    Object.keys(object && typeof object === 'object' ? object : {})
      .filter((key) => !(key in fields) && !key.startsWith('_'))
      .map((key) => `${where}: there is no field "${key}"; start a note's name with _`);
  const rules = Array.isArray(config && config.rules) ? config.rules : [];
  return [...odd(config, known, 'the rules file'), ...rules.flatMap((r) => odd(r, known.rules.items.properties, `rule "${(r && r.id) || 'unnamed'}"`))];
}

module.exports = {
  ACTIONS,
  ENVIRONMENTS,
  MODES,
  PRESETS_DIR,
  actionOf,
  environment,
  envsOf,
  findConfig,
  listPresets,
  loadPreset,
  matchRules,
  modeOf,
  resolve,
  toolsOf,
  unknownFields,
  unmark,
};
