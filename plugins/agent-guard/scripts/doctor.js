#!/usr/bin/env node
'use strict';

// Is the guard live here? A guard that is not running looks exactly like a guard with nothing to
// say: the rules file sits in the project, and no call is ever refused. This finds out.
//
//   /agent-guard:doctor                         in a session: proof, since the hooks either saw it or not
//   node scripts/doctor.js [--project DIR]      in a terminal: what the files on disk say
//
// The proof: started from the plugin's skill, this command goes through the guard like any other, and
// guard.js leaves a stamp under the session's id when it sees it. A fresh stamp means the hooks run,
// whatever the settings seem to say. None means they do not, and the settings then say why.
//
// Reads settings, changes nothing, and prints no setting but the ones that concern the guard.
// Exit 1 when the guard is not running here, or nothing would make it speak.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { environment, envsOf, findConfig, modeOf, resolve, unknownFields } = require('./rules');

const NAME = 'agent-guard';
const ROOT = path.join(__dirname, '..');
const OLDEST_NODE = 20;

// --- the stamp ------------------------------------------------------------------------------------

// By session: another one open at the same time, where the guard is live, must not answer for this one.
const stampFile = (sessionId) => path.join(os.tmpdir(), `agent-guard-live-${String(sessionId || 'none').replace(/[^\w-]/g, '')}.json`);
const FRESH_MS = 60 * 1000;
const IS_DOCTOR = /[\\/]scripts[\\/]doctor\.js\b/;

// Called by guard.js on every shell command, so the test comes first and is cheap.
function stamp(command, sessionId) {
  if (!IS_DOCTOR.test(command || '')) return;
  try {
    fs.writeFileSync(stampFile(sessionId), JSON.stringify({ at: Date.now() }));
  } catch {
    // The doctor then reports hooks that did not run, and a temp folder nobody can write is news too.
  }
}

function takeStamp(sessionId, now = Date.now()) {
  const found = readJson(stampFile(sessionId)).json;
  fs.rmSync(stampFile(sessionId), { force: true });
  return found && now - found.at >= 0 && now - found.at < FRESH_MS ? found : null;
}

// --- what is on disk ------------------------------------------------------------------------------

function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return {};
  }
  try {
    return { json: JSON.parse(text.replace(/^\uFEFF/, '')) };
  } catch (e) {
    return { error: e.message };
  }
}

function managedDir() {
  if (process.platform === 'win32') return 'C:\\Program Files\\ClaudeCode';
  return process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : '/etc/claude-code';
}

// Every settings file that applies, lowest precedence first: a key in a later one wins. Managed
// settings may also come from the registry, a configuration profile or the server; those are not seen.
function settingsFiles({ projectDir, userDir, managed }) {
  let parts = [];
  try {
    parts = fs.readdirSync(path.join(managed, 'managed-settings.d')).filter((f) => f.endsWith('.json')).sort();
  } catch {
    // No drop-in folder.
  }
  return [
    { scope: 'user', file: path.join(userDir, 'settings.json') },
    { scope: 'project', file: path.join(projectDir, '.claude', 'settings.json') },
    { scope: 'local', file: path.join(projectDir, '.claude', 'settings.local.json') },
    { scope: 'managed', file: path.join(managed, 'managed-settings.json') },
    ...parts.map((f) => ({ scope: 'managed', file: path.join(managed, 'managed-settings.d', f) })),
  ].map((s) => ({ ...s, ...readJson(s.file) }));
}

const samePath = (a, b) => {
  const norm = (p) => path.resolve(String(p)).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
};

const olderThan = (a, b) => {
  const [x, y] = [a, b].map((v) => String(v).split('.').map(Number));
  const i = [0, 1, 2].find((n) => x[n] !== y[n]);
  return i !== undefined && x[i] < y[i];
};

// Scripts a hooks.json names that are not there; null when there is no hooks.json at all.
function missingScripts(root) {
  const { json } = readJson(path.join(root, 'hooks', 'hooks.json'));
  if (!json || !json.hooks) return null;
  const commands = Object.values(json.hooks).flat().flatMap((h) => h.hooks || []).map((h) => [h.command, ...(h.args || [])].join(' '));
  return [...new Set(commands.map((c) => (/\$\{CLAUDE_PLUGIN_ROOT\}[\\/]([^"'\s]+)/.exec(c) || [])[1]).filter(Boolean))].filter(
    (rel) => !fs.existsSync(path.join(root, rel))
  );
}

// --- the diagnosis --------------------------------------------------------------------------------

// Lines of { level: ok | warn | fail, text }, and the verdict. `live` is a stamp, null when a session
// asked and there was none, undefined when nobody could have left one.
function diagnose({ projectDir, userDir, managed = managedDir(), live, env = process.env, node = process.versions.node }) {
  const lines = [];
  const say = (level, text) => lines.push({ level, text });
  const settings = settingsFiles({ projectDir, userDir, managed });
  const value = (key) => settings.filter((s) => s.json && s.json[key] !== undefined).pop();

  // 1. Why the hooks would not run.
  const stops = [];
  for (const s of settings) if (s.error) say('warn', `${s.file} is not valid JSON (${s.error}), so what it sets is not in force.`);

  const off = value('disableAllHooks');
  if (off && off.json.disableAllHooks === true) stops.push(`"disableAllHooks" is true in ${off.file}: no hook runs, this plugin's included. Remove that line.`);

  const record = readJson(path.join(env.CLAUDE_CODE_PLUGIN_CACHE_DIR || path.join(userDir, 'plugins'), 'installed_plugins.json')).json;
  const installs = Object.entries((record && record.plugins) || {})
    .filter(([id]) => id.startsWith(`${NAME}@`))
    .flatMap(([id, list]) => [].concat(list).map((entry) => ({ id, ...entry })))
    .filter((entry) => !entry.projectPath || samePath(entry.projectPath, projectDir));
  // The highest file that mentions a plugin decides for it; one nobody mentions is on.
  const decided = (id) => settings.filter((s) => s.json && s.json.enabledPlugins && typeof s.json.enabledPlugins[id] === 'boolean').pop();
  const on = installs.filter((entry) => {
    const by = decided(entry.id);
    return !by || by.json.enabledPlugins[entry.id];
  });

  const only = settings.filter((s) => s.scope === 'managed' && s.json && s.json.allowManagedHooksOnly === true).pop();
  if (only && !on.some((entry) => (decided(entry.id) || {}).scope === 'managed')) {
    stops.push(`"allowManagedHooksOnly" is true in ${only.file}: only hooks your organization sets may run.`);
  }

  const mine = readJson(path.join(ROOT, '.claude-plugin', 'plugin.json')).json || {};
  if (!installs.length) {
    const wanted = settings.flatMap((s) => Object.entries((s.json && s.json.enabledPlugins) || {})).find(([id, v]) => v === true && id.startsWith(`${NAME}@`));
    stops.push(`The plugin is not installed for this project. Run: claude plugin install ${wanted ? wanted[0] : `${NAME}@zoyberlo-plugins`}`);
  } else if (!on.length) {
    const by = decided(installs[0].id);
    stops.push(`The plugin is installed but turned off in ${by.file}. Run: claude plugin enable ${installs[0].id}`);
  } else {
    for (const entry of on) {
      const gone = fs.existsSync(entry.installPath || '') ? missingScripts(entry.installPath) : null;
      if (gone === null) stops.push(`${entry.installPath} has no hooks in it. Run: claude plugin update ${entry.id}`);
      else if (gone.length) stops.push(`${entry.installPath} lacks ${gone.join(', ')}. Run: claude plugin update ${entry.id}`);
      else say('ok', `Installed and on: ${entry.id} ${entry.version} (${entry.scope}).`);
      if (mine.version && olderThan(entry.version, mine.version)) {
        say('warn', `Version ${entry.version} is installed, and ${mine.version} is out. Run: claude plugin marketplace update ${entry.id.split('@')[1]}, then claude plugin update ${entry.id}`);
      }
    }
  }

  if (Number(node.split('.')[0]) < OLDEST_NODE) stops.push(`Node ${node} cannot read the guard's scripts, and nothing says so. Install Node ${OLDEST_NODE} or newer.`);
  else say('ok', `Node ${node}.`);

  if (live) {
    say('ok', 'The hooks run: the guard saw this very command.');
    // It ran, so whatever the files suggest did not stop it: a plugin loaded for the session, say.
    stops.forEach((text) => say('warn', `The guard runs in this session all the same, but: ${text}`));
  } else {
    if (live === null) say('fail', 'The hooks do not run: the guard did not see this command.');
    stops.forEach((text) => say('fail', text));
    if (live === null && !stops.length) {
      say('fail', 'Nothing on disk explains it. Hooks are read when a session starts, so start a new one or type /reload-plugins; if it stays, `claude --debug` logs every hook.');
    }
  }
  const runs = Boolean(live) || (live === undefined && !stops.length);

  // 2. Whether it has anything to say.
  let speaks = false;
  const found = findConfig(projectDir, env.AGENT_GUARD_RULES);
  if (!found) say('fail', `No rules file: ${path.join(projectDir, '.claude', 'agent-guard.json')} is not there, so the guard is silent here. Start with { "extends": "baseline" }.`);
  else if (found.error) say('fail', `${found.file} cannot be read (${found.error}), so every rule is off.`);
  else {
    const { rules, presets, problems } = resolve(found.config, { label: path.basename(found.file) });
    const { mode, problem } = modeOf(found.config);
    const holds = (rule) => {
      try {
        return envsOf(rule).includes(environment(env));
      } catch {
        return false; // check.js says what is wrong with it
      }
    };
    const here = rules.filter(holds).length;
    speaks = here > 0;
    const others = rules.length - here;
    say(speaks ? 'ok' : 'fail', `${here} rule(s) in force on ${environment(env)}${presets.length ? `, from ${presets.join(', ')} and the project's own file` : ''}${others ? `; ${others} more are for another system` : ''}.`);
    if (mode === 'observe') say('warn', `Observe mode: the rules warn and nothing is refused. Take the "mode" line out of ${found.file} to enforce them.`);
    // The guard does not know such a field, and a rule whose only condition is mistyped stops nothing.
    unknownFields(found.config).forEach((p) => say('warn', p));
    [...problems, ...(problem ? [problem] : [])].forEach((p) => say('warn', p));
  }
  if (env.AGENT_GUARD_OFF === '1') {
    speaks = false;
    say('fail', 'AGENT_GUARD_OFF=1 is set: every rule lets everything through.');
  }

  // 3. A second guard. Projects that had the engine before the plugin carry a copy of their own.
  for (const s of settings) {
    const own = Object.values((s.json && s.json.hooks) || {}).flat().flatMap((h) => (h && h.hooks) || []).map((h) => ({ command: [h.command, ...(h.args || [])].join(' ') })).find((h) => /guard\.[cm]?js\b/.test(h.command));
    if (!own) continue;
    say('warn', runs
      ? `${s.file} also runs a guard of its own (${own.command}). Both check every call, and the older one knows none of the newer rules.`
      : `${s.file} runs a guard of its own (${own.command}). That one may be working; this plugin is not.`);
  }

  const verdict = !runs ? 'The guard is NOT running here.'
    : !speaks ? 'The guard runs, and has no rule to enforce here.'
      : live ? 'The guard is live here.'
        : 'Nothing on disk stops the guard here. To see it run, type /agent-guard:doctor in a session.';
  return { lines, runs, speaks, verdict };
}

// --- the command ----------------------------------------------------------------------------------

function main(argv) {
  const after = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const projectDir = path.resolve(after('--project') || process.env.CLAUDE_PROJECT_DIR || process.cwd());
  const result = diagnose({
    projectDir,
    userDir: process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
    live: argv.includes('--session') ? takeStamp(after('--session')) : undefined,
  });
  const mark = { ok: '  ok    ', warn: '  warn  ', fail: '  FAIL  ' };
  console.log(`agent-guard doctor: ${projectDir}\n`);
  for (const { level, text } of result.lines) console.log(mark[level] + text);
  console.log(`\n${result.verdict}`);
  process.exitCode = result.runs && result.speaks ? 0 : 1;
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { diagnose, stamp, takeStamp };
