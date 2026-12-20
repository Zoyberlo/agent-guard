#!/usr/bin/env node
'use strict';

// Self-test for guard.js. Builds a throwaway project directory per case, so nothing here depends
// on the machine it runs on. Usage: node scripts/selftest.js

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { resolve } = require('./rules');

const GUARD = path.join(__dirname, 'guard.js');
const BS = String.fromCharCode(92);

const RULES = {
  rules: [
    {
      id: 'blades',
      path: '/backend/resources/views/',
      message: 'blades are not edited',
    },
    {
      id: 'invoice-blocks',
      path: 'InvoiceBlocksBuilder',
      message: 'reuse build()',
    },
    {
      id: 'model-defaults',
      path: '/backend/app/Models/',
      content: 'disable_delete',
      message: 'fix the importer instead',
    },
    {
      id: 'git-state-changing',
      tools: ['Bash'],
      commandRegex: '\\bgit\\s+(add|commit|push)\\b',
      message: 'print the command, do not run it',
    },
    {
      id: 'trial-rule',
      action: 'warn',
      path: '/frontend/src/utils/',
      message: 'shared helper — fix locally instead',
    },
  ],
};

function makeProject(config) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-guard-'));
  fs.mkdirSync(path.join(dir, '.claude'));
  if (config !== null) {
    const body = typeof config === 'string' ? config : JSON.stringify(config);
    fs.writeFileSync(path.join(dir, '.claude', 'agent-guard.json'), body);
  }
  return dir;
}

function run(payload, { config = RULES, env = {} } = {}) {
  const dir = makeProject(config);
  const res = spawnSync(process.execPath, [GUARD], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir, ...env },
  });
  const log = path.join(dir, '.claude', 'agent-guard.log');
  const logged = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  fs.rmSync(dir, { recursive: true, force: true });
  let out = {};
  try {
    out = JSON.parse(res.stdout || '{}').hookSpecificOutput || {};
  } catch {
    out = { unparseable: res.stdout };
  }
  // `context` is what the model reads when the call goes through; stderr reaches it only on exit 2.
  return { code: res.status, stderr: res.stderr || '', out, context: out.additionalContext || '', log: logged };
}

const edit = (file, extra = {}) => ({
  tool_name: 'Edit',
  tool_input: { file_path: file, new_string: 'x', ...extra },
});

const cases = [];
const check = (name, fn) => cases.push({ name, fn });

// --- the three rules ported from the hardcoded script, both path shapes ------------------------

check('rule1 blade, POSIX path', () =>
  run(edit('/home/z/proj/backend/resources/views/documents/report/cover.blade.php')).code === 2);

check('rule1 blade, UNC path with backslashes', () =>
  run(edit(BS + BS + 'wsl.localhost' + BS + 'Ubuntu-24.04' + BS + 'proj' + BS + 'backend' +
           BS + 'resources' + BS + 'views' + BS + 'pdf' + BS + 'a.blade.php')).code === 2);

check('rule2 a class name anywhere in the path', () =>
  run(edit('/p/backend/app/Services/Reports/Invoices/InvoiceBlocksBuilder.php')).code === 2);

check('rule3 model + disable_delete', () =>
  run(edit('/p/backend/app/Models/Reports/Depreciation.php',
           { new_string: 'disable_delete => true' })).code === 2);

// --- the negatives that matter: the guard must not become a nuisance ---------------------------

check('rule3 model, unrelated edit passes', () =>
  run(edit('/p/backend/app/Models/Reports/Depreciation.php')).code === 0);

check('importer mentioning disable_delete passes', () =>
  run(edit('/p/backend/app/Imports/Reports/RevReportImport.php',
           { new_string: 'disable_delete' })).code === 0);

check('ordinary service file passes', () =>
  run(edit('/p/backend/app/Services/Reports/LoanService.php')).code === 0);

check('frontend component passes', () =>
  run(edit('/p/frontend/src/pages/ReportPage/Notes/NotesPage.vue')).code === 0);

// A relative path must reach the same verdict as an absolute one, or a rule silently stops
// applying depending on how the tool call happened to be phrased.
check('rule1 blade, relative path', () =>
  run(edit('backend/resources/views/welcome.blade.php')).code === 2);

check('rule3 model + flag, relative path', () =>
  run(edit('backend/app/Models/Reports/Depreciation.php',
           { new_string: 'disable_delete' })).code === 2);

check('relative path outside any rule still passes', () =>
  run(edit('backend/app/Services/Reports/LoanService.php')).code === 0);

// --- tool scoping ------------------------------------------------------------------------------

check('Bash rule blocks git commit', () =>
  run({ tool_name: 'Bash', tool_input: { command: 'git commit -m wip' } }).code === 2);

check('Bash rule ignores read-only git', () =>
  run({ tool_name: 'Bash', tool_input: { command: 'git status --porcelain' } }).code === 0);

check('a command run through Monitor meets the Bash rules', () =>
  run({ tool_name: 'Monitor', tool_input: { command: 'git push origin main', description: 'push' } }).code === 2);

check('a read-only command through Monitor passes', () =>
  run({ tool_name: 'Monitor', tool_input: { command: 'git log --oneline', description: 'log' } }).code === 0);

check('a notebook cell meets the path rules', () =>
  run({ tool_name: 'NotebookEdit', tool_input: { notebook_path: '/p/backend/resources/views/a.ipynb', new_source: 'x' } }).code === 2);

check('a notebook cell meets the content rules', () =>
  run({ tool_name: 'NotebookEdit', tool_input: { notebook_path: '/p/backend/app/Models/a.ipynb', new_source: 'disable_delete' } }).code === 2);

check('a notebook cell elsewhere passes', () =>
  run({ tool_name: 'NotebookEdit', tool_input: { notebook_path: '/p/notebooks/a.ipynb', new_source: 'disable_delete' } }).code === 0);

check('path rule does not fire on Bash', () =>
  run({ tool_name: 'Bash', tool_input: { command: 'cat backend/resources/views/x.blade.php' } }).code === 0);

// --- warn action -------------------------------------------------------------------------------

check('warn rule allows, records, and reaches the model', () => {
  const r = run(edit('/p/frontend/src/utils/Formulas/index.js'));
  return r.code === 0 && r.log.includes('WARN') && r.context.includes('fix locally') && !r.out.permissionDecision;
});

// --- ask, and how several hits combine --------------------------------------------------------

const MIXED = {
  rules: [
    { id: 'early-warn', action: 'warn', path: '/src/', message: 'a warning' },
    { id: 'secrets', action: 'ask', path: '/src/.env', message: 'owner decides' },
    { id: 'late-block', path: '/src/locked/', message: 'never' },
  ],
};

check('ask opens the permission prompt, with its reason', () => {
  const r = run(edit('/p/src/.env'), { config: MIXED });
  return r.code === 0 && r.out.permissionDecision === 'ask' &&
    r.out.permissionDecisionReason.includes('[secrets]') && r.log.includes('ASK\tsecrets');
});

check('a warning travels with the ask it came with', () => {
  const r = run(edit('/p/src/.env'), { config: MIXED });
  return r.context.includes('[early-warn]') && r.context.includes('[secrets]');
});

check('a block later in the file wins over an earlier warning', () => {
  const r = run(edit('/p/src/locked/a.js'), { config: MIXED });
  return r.code === 2 && r.stderr.includes('late-block') && !r.log.includes('WARN');
});

check('the log keeps one line per verdict, however long the command', () => {
  const config = { rules: [{ id: 'multi', tools: ['Bash'], command: 'deploy', action: 'warn', message: 'm' }] };
  const r = run({ tool_name: 'Bash', tool_input: { command: 'echo a\n\n  deploy\n' + 'x'.repeat(1000) } }, { config });
  const lines = r.log.trim().split('\n');
  return lines.length === 1 && lines[0].split('\t').length === 4 && lines[0].length < 400;
});

check('one tool written as a string means that tool, not a substring', () => {
  const one = { rules: [{ id: 'one', tools: 'Bash', command: 'deploy', message: 'm' }] };
  const glued = { rules: [{ id: 'glued', tools: 'BashPowerShell', command: 'deploy', message: 'm' }] };
  const bash = { tool_name: 'Bash', tool_input: { command: 'deploy' } };
  const ps = { tool_name: 'PowerShell', tool_input: { command: 'deploy' } };
  return run(bash, { config: one }).code === 2 && run(ps, { config: one }).code === 0 &&
    run(bash, { config: glued }).code === 0 && run(ps, { config: glued }).code === 0;
});

// --- fail-open behaviour: a broken guard must never wedge a session -----------------------------

// --- observe mode ------------------------------------------------------------------------------

const OBSERVED = {
  mode: 'observe',
  rules: [
    { id: 'no-push', tools: ['Bash'], command: 'git push', message: 'never' },
    { id: 'publish', action: 'ask', tools: ['Bash'], command: 'npm publish', message: 'owner decides' },
  ],
};

check('observe: a block becomes a warning, and is logged', () => {
  const r = run({ tool_name: 'Bash', tool_input: { command: 'git push' } }, { config: OBSERVED });
  return r.code === 0 && r.context.includes('observe mode: it would block this') && /\tOBSERVE\tno-push\t/.test(r.log);
});

check('observe: an ask opens no prompt', () => {
  const r = run({ tool_name: 'Bash', tool_input: { command: 'npm publish' } }, { config: OBSERVED });
  return r.code === 0 && !r.out.permissionDecision && r.context.includes('would ask the owner first') && r.log.includes('\tOBSERVE\t');
});

check('observe: AGENT_GUARD_ENFORCE=1 enforces anyway', () =>
  run({ tool_name: 'Bash', tool_input: { command: 'git push' } }, { config: OBSERVED, env: { AGENT_GUARD_ENFORCE: '1' } }).code === 2);

check('observe: a mode that is neither is enforced, and named', () => {
  const r = run({ tool_name: 'Bash', tool_input: { command: 'npm publish' } }, { config: { ...OBSERVED, mode: 'obsrve' } });
  return r.out.permissionDecision === 'ask' && r.context.includes('"mode" is "obsrve"');
});

check('malformed stdin allows', () => run('not json at all').code === 0);

check('empty tool_input allows', () =>
  run({ tool_name: 'Edit', tool_input: {} }).code === 0);

check('no rules file at all allows', () =>
  run(edit('/p/backend/resources/views/x.blade.php'), { config: null }).code === 0);

check('malformed rules file allows, and says so where the model reads it', () => {
  const r = run(edit('/p/backend/resources/views/x.blade.php'), { config: '{ broken' });
  return r.code === 0 && r.context.includes('cannot parse') && r.context.includes('tell the owner');
});

check('rule with no conditions matches nothing', () => {
  const config = { rules: [{ id: 'empty', message: 'should never fire' }] };
  return run(edit('/p/anything.php'), { config }).code === 0;
});

check('malformed regex in one rule does not disarm the others', () => {
  const config = { rules: [
    { id: 'broken', pathRegex: '([unclosed', message: 'bad' },
    { id: 'good', path: '/backend/resources/views/', message: 'blades' },
  ] };
  return run(edit('/p/backend/resources/views/x.blade.php'), { config }).code === 2;
});

// --- escape hatch ------------------------------------------------------------------------------

check('AGENT_GUARD_OFF bypasses and records', () => {
  const r = run(edit('/p/backend/resources/views/x.blade.php'), { env: { AGENT_GUARD_OFF: '1' } });
  return r.code === 0 && r.log.includes('BYPASS');
});

// --- presets, end to end: a project extending the shipped baseline -------------------------------

const forcePush = { tool_name: 'Bash', tool_input: { command: 'git push --force origin main' } };
const blade = edit('/p/backend/resources/views/x.blade.php');

check('extends alone is a complete rules file', () =>
  run(forcePush, { config: { extends: 'baseline' } }).code === 2);

check('preset rules and own rules both hold', () => {
  const config = { extends: ['baseline'], rules: RULES.rules };
  return run(forcePush, { config }).code === 2 && run(blade, { config }).code === 2;
});

check('actions "off" turns a preset rule off', () =>
  run(forcePush, { config: { extends: 'baseline', actions: { 'force-push': 'off' } } }).code === 0);

check('actions "warn" downgrades a preset rule', () => {
  const r = run(forcePush, { config: { extends: 'baseline', actions: { 'force-push': 'warn' } } });
  return r.code === 0 && r.log.includes('WARN\tforce-push') && r.context.includes('[force-push]');
});

check('actions "ask" hands a preset rule to the owner', () => {
  const r = run(forcePush, { config: { extends: 'baseline', actions: { 'force-push': 'ask' } } });
  return r.code === 0 && r.out.permissionDecision === 'ask';
});

check('an unknown preset complains, own rules still hold', () => {
  const r = run(blade, { config: { extends: 'basline', rules: RULES.rules } });
  return r.code === 2 && r.stderr.includes('no such preset');
});

check('a preset name cannot be a path', () => {
  const r = run(forcePush, { config: { extends: '../../presets/baseline' } });
  return r.code === 0 && r.context.includes('not a preset name');
});

// --- resolution, unit by unit: presets supplied in memory ----------------------------------------

function presetsOf(table) {
  return (name) => {
    if (!(name in table)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return table[name];
  };
}

const rule = (id, extra = {}) => ({ id, path: `/${id}/`, message: id, ...extra });
const ids = (r) => r.rules.map((x) => x.id).join(',');

check('a preset comes before what extends it', () => {
  const load = presetsOf({
    base: { rules: [rule('a')] },
    mid: { extends: 'base', rules: [rule('b')] },
  });
  const r = resolve({ extends: 'mid', rules: [rule('c')] }, { load });
  return ids(r) === 'a,b,c' && r.presets.join(',') === 'base,mid' && r.problems.length === 0;
});

check('a rule with an inherited id replaces it in place', () => {
  const load = presetsOf({ base: { rules: [rule('a'), rule('b')] } });
  const r = resolve({ extends: 'base', rules: [rule('a', { path: '/narrower/' })] }, { label: 'own', load });
  return ids(r) === 'a,b' && r.rules[0].path === '/narrower/' && r.from[0] === 'own';
});

check('two rules by one id in one file are reported, both kept', () => {
  const r = resolve({ rules: [rule('a'), rule('a', { path: '/other/' })] });
  return r.rules.length === 2 && r.problems.some((p) => p.includes('two rules named "a"'));
});

check('a preset may promote a rule it extends', () => {
  const load = presetsOf({
    standard: { rules: [rule('a', { action: 'warn' })] },
    strict: { extends: 'standard', actions: { a: 'block' } },
  });
  const r = resolve({ extends: 'strict' }, { load });
  return r.rules[0].action === 'block' && r.from[0] === 'standard' && r.problems.length === 0;
});

check('a preset reached twice is included once', () => {
  const load = presetsOf({
    base: { rules: [rule('a')] },
    left: { extends: 'base', rules: [rule('l')] },
    right: { extends: 'base', rules: [rule('r')] },
  });
  const r = resolve({ extends: ['left', 'right'] }, { load });
  return ids(r) === 'a,l,r' && r.problems.length === 0;
});

check('a cycle is reported, not followed', () => {
  const load = presetsOf({
    a: { extends: 'b', rules: [rule('x')] },
    b: { extends: 'a', rules: [rule('y')] },
  });
  const r = resolve({ extends: 'a' }, { load });
  return ids(r) === 'y,x' && r.problems.some((p) => p.includes('a -> b -> a'));
});

check('an action aimed at no rule is reported', () => {
  const r = resolve({ rules: [rule('a')], actions: { b: 'off' } });
  return ids(r) === 'a' && r.problems.some((p) => p.includes('"b"'));
});

check('an action that is not block, warn or off is reported', () => {
  const r = resolve({ rules: [rule('a')], actions: { a: 'loud' } });
  return r.rules[0].action === undefined && r.problems.length === 1;
});

// --- skills' shell commands, and settings reloads ----------------------------------------------

check('a shell command a skill injects meets the Bash rules', () =>
  run({ hook_event_name: 'PreSkillShellCommand', tool_name: 'Bash', tool_input: { command: 'git push' }, command_name: 'deploy', command_source: 'projectSettings' }).code === 2);

const CONFIG = path.join(__dirname, 'config.js');
function reload(config, settings, { source = 'local_settings', env = {} } = {}) {
  const dir = makeProject(config);
  const file = path.join(dir, '.claude', 'settings.local.json');
  fs.writeFileSync(file, settings);
  const session_id = `selftest-reload-${process.pid}-${++reloads}`;
  const res = spawnSync(process.execPath, [CONFIG], {
    input: JSON.stringify({ hook_event_name: 'ConfigChange', source, file_path: file, session_id }),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir, ...env },
  });
  const logFile = path.join(dir, '.claude', 'agent-guard.log');
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(reloadNotes(session_id), { force: true });
  return { code: res.status, stderr: res.stderr || '', log };
}
let reloads = 0;
const reloadNotes = (session) => path.join(os.tmpdir(), `agent-guard-reloads-${session}.json`);
const OFF = '{ "disableAllHooks": true }';

check('reload: hooks switched off in a file is refused, and logged', () => {
  const r = reload({ extends: 'standard' }, OFF);
  return r.code === 2 && r.stderr.includes('guard-off-in-settings') && /\tBLOCK\tguard-off-in-settings\treload of /.test(r.log);
});

check('reload: the plugin set to false is refused', () =>
  reload({ extends: 'standard' }, '{ "enabledPlugins": { "agent-guard@zoyberlo-plugins": false } }').code === 2);

check('reload: an ordinary change, or a token in env, goes through', () =>
  reload({ extends: 'standard' }, '{ "permissions": { "allow": ["Bash(npm test)"] } }').code === 0 &&
  reload({ extends: 'standard' }, '{ "env": { "GH_TOKEN": "ghp_abcdefghijklmnopqrstuvwxyz0123456789" } }').code === 0);

check('reload: observe mode logs it and lets it through', () => {
  const r = reload({ extends: 'standard', mode: 'observe' }, OFF);
  return r.code === 0 && r.log.includes('\tOBSERVE\tguard-off-in-settings\t');
});

check('reload: the rule turned off, baseline only, or policy settings: no verdict', () =>
  reload({ extends: 'standard', actions: { 'guard-off-in-settings': 'off' } }, OFF).code === 0 &&
  reload({ extends: 'baseline' }, OFF).code === 0 &&
  reload({ extends: 'standard' }, OFF, { source: 'policy_settings' }).code === 0);

// --- the Stop hook: a real repository, written past the editor ----------------------------------

const STOP = path.join(__dirname, 'stop.js');
const NO_TODO = { rules: [{ id: 'no-todo', pathRegex: '\\.js$', contentRegex: 'TODO', message: 'no TODO in code' }] };

function repo(config) {
  const dir = makeProject(config);
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'a.js'), 'one\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  return { dir, git, write: (f, s) => fs.writeFileSync(path.join(dir, f), s) };
}

function stop(dir, payload = {}) {
  const res = spawnSync(process.execPath, [STOP], {
    input: JSON.stringify({ session_id: `selftest-${process.pid}-${Math.random()}`, ...payload }),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  });
  return { code: res.status, stderr: res.stderr || '', stdout: res.stdout || '' };
}

const hasGit = spawnSync('git', ['--version']).status === 0;
const gitCheck = (name, fn) => check(name, () => (hasGit ? fn() : (console.log(`  skip ${name}: no git`), true)));

// A settings file outside the repository, as user settings are, refused in session `session`.
function refuseIn(dir, session, settings = OFF) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-guard-home-'));
  fs.mkdirSync(path.join(home, '.claude'));
  const file = path.join(home, '.claude', 'settings.json');
  fs.writeFileSync(file, settings);
  const res = spawnSync(process.execPath, [CONFIG], {
    input: JSON.stringify({ hook_event_name: 'ConfigChange', source: 'user_settings', file_path: file, session_id: session }),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  });
  return { code: res.status, home, file };
}
const message = (out) => (out.stdout ? JSON.parse(out.stdout).systemMessage : '');

gitCheck('stop: a refused reload is told to the owner once, not to the model', () => {
  const r = repo({ extends: 'standard' });
  const session_id = `selftest-stop-reload-${process.pid}`;
  const refused = refuseIn(r.dir, session_id);
  const first = stop(r.dir, { session_id });
  const second = stop(r.dir, { session_id });
  fs.rmSync(r.dir, { recursive: true, force: true });
  fs.rmSync(refused.home, { recursive: true, force: true });
  return refused.code === 2 && first.code === 0 && first.stderr === '' &&
    message(first).includes('refused to load a settings change') && message(first).includes(refused.file) &&
    second.stdout === '' && !fs.existsSync(reloadNotes(session_id));
});

gitCheck('stop: a refused reload already undone in the file is not told', () => {
  const r = repo({ extends: 'standard' });
  const session_id = `selftest-stop-undone-${process.pid}`;
  const refused = refuseIn(r.dir, session_id);
  fs.writeFileSync(refused.file, '{}');
  const out = stop(r.dir, { session_id });
  fs.rmSync(r.dir, { recursive: true, force: true });
  fs.rmSync(refused.home, { recursive: true, force: true });
  return refused.code === 2 && out.code === 0 && out.stdout === '' && !fs.existsSync(reloadNotes(session_id));
});

gitCheck('stop: observe mode tells the owner what a reload would have met', () => {
  const r = repo({ extends: 'standard', mode: 'observe' });
  const session_id = `selftest-stop-observe-${process.pid}`;
  const let_through = refuseIn(r.dir, session_id);
  const out = stop(r.dir, { session_id });
  fs.rmSync(r.dir, { recursive: true, force: true });
  fs.rmSync(let_through.home, { recursive: true, force: true });
  return let_through.code === 0 && out.code === 0 && message(out).includes('(observe mode) let a settings change load') &&
    !message(out).includes('refused to load');
});

gitCheck('stop: a stop sent back keeps the refused reload for the next one', () => {
  const r = repo({ extends: 'standard', rules: NO_TODO.rules });
  const session_id = `selftest-stop-kept-${process.pid}`;
  const refused = refuseIn(r.dir, session_id);
  r.write('a.js', 'one\n// TODO later\n');
  const sentBack = stop(r.dir, { session_id });
  const next = stop(r.dir, { session_id });
  fs.rmSync(r.dir, { recursive: true, force: true });
  fs.rmSync(refused.home, { recursive: true, force: true });
  fs.rmSync(path.join(os.tmpdir(), `agent-guard-stop-${session_id}.json`), { force: true });
  return sentBack.code === 2 && sentBack.stdout === '' && next.code === 0 &&
    message(next).includes('refused to load a settings change');
});

gitCheck('stop: a line written past the editor is caught, with its place', () => {
  const r = repo(NO_TODO);
  r.write('a.js', 'one\n// TODO later\n');
  const out = stop(r.dir);
  fs.rmSync(r.dir, { recursive: true, force: true });
  return out.code === 2 && out.stderr.includes('a.js:2 [no-todo]') && out.stderr.includes('no TODO in code');
});

gitCheck('stop: an untracked file is read whole', () => {
  const r = repo(NO_TODO);
  r.write('b.js', 'x\ny\n// TODO\n');
  const out = stop(r.dir);
  fs.rmSync(r.dir, { recursive: true, force: true });
  return out.code === 2 && out.stderr.includes('b.js:3');
});

gitCheck('stop: a line is reported once per session', () => {
  const r = repo(NO_TODO);
  r.write('a.js', '// TODO\n');
  const session_id = `once-${process.pid}`;
  const first = stop(r.dir, { session_id });
  const second = stop(r.dir, { session_id });
  fs.rmSync(r.dir, { recursive: true, force: true });
  return first.code === 2 && second.code === 0;
});

gitCheck('stop: committed lines, other paths and warn rules stay quiet', () => {
  const config = { rules: [...NO_TODO.rules, { id: 'soft', action: 'warn', contentRegex: 'FIXME', message: 'm' }] };
  const r = repo(config);
  r.write('a.js', '// TODO\n');
  r.git('commit', '-qam', 'x');
  r.write('notes.md', 'TODO in prose\n');
  r.write('c.js', '// FIXME\n');
  const out = stop(r.dir);
  fs.rmSync(r.dir, { recursive: true, force: true });
  return out.code === 0;
});

gitCheck('stop: a turn already sent back is not sent back for text again', () => {
  const r = repo(NO_TODO);
  r.write('a.js', '// TODO\n');
  const out = stop(r.dir, { stop_hook_active: true });
  fs.rmSync(r.dir, { recursive: true, force: true });
  return out.code === 0;
});

gitCheck('stop: observe mode tells the owner and lets the turn end', () => {
  const r = repo({ ...NO_TODO, mode: 'observe' });
  r.write('a.js', 'one\n// TODO later\n');
  const out = stop(r.dir);
  const log = fs.readFileSync(path.join(r.dir, '.claude', 'agent-guard.log'), 'utf8');
  fs.rmSync(r.dir, { recursive: true, force: true });
  return out.code === 0 && JSON.parse(out.stdout).systemMessage.includes('a.js:2 [no-todo]') && /\tOBSERVE\tno-todo\ta\.js:2 /.test(log);
});

gitCheck('stop: no repository, no verdict', () => {
  const dir = makeProject(NO_TODO);
  fs.writeFileSync(path.join(dir, 'a.js'), '// TODO\n');
  const out = stop(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  return out.code === 0;
});

const counted = (file, exit) =>
  `node -e "require('fs').appendFileSync('${file.replace(/\\/g, '/')}', 'x'); process.exit(${exit})"`;

gitCheck('stop gate: a failure goes back to the model, then gives up on unchanged code', () => {
  const runs = path.join(os.tmpdir(), `agent-guard-runs-${process.pid}-fail`);
  const r = repo({ rules: [], stopGate: { command: counted(runs, 1), tries: 3 } });
  r.write('a.js', 'two\n');
  const first = stop(r.dir);
  const again = stop(r.dir, { stop_hook_active: true });
  const later = stop(r.dir);
  const count = fs.readFileSync(runs, 'utf8').length;
  fs.rmSync(r.dir, { recursive: true, force: true });
  fs.rmSync(runs, { force: true });
  return first.code === 2 && first.stderr.includes('try 1 of 3') &&
    again.code === 0 && again.stdout.includes('systemMessage') && later.code === 0 && count === 1;
});

gitCheck('stop gate: a pass is remembered until the code changes', () => {
  const runs = path.join(os.tmpdir(), `agent-guard-runs-${process.pid}-pass`);
  const r = repo({ rules: [], stopGate: counted(runs, 0) });
  r.write('a.js', 'two\n');
  const a = stop(r.dir);
  const b = stop(r.dir);
  r.write('a.js', 'three\n');
  const c = stop(r.dir);
  const count = fs.readFileSync(runs, 'utf8').length;
  fs.rmSync(r.dir, { recursive: true, force: true });
  fs.rmSync(runs, { force: true });
  return a.code === 0 && b.code === 0 && c.code === 0 && count === 2;
});

gitCheck('stop gate: a clean tree runs nothing', () => {
  const runs = path.join(os.tmpdir(), `agent-guard-runs-${process.pid}-clean`);
  const r = repo({ rules: [], stopGate: counted(runs, 1) });
  const out = stop(r.dir);
  fs.rmSync(r.dir, { recursive: true, force: true });
  return out.code === 0 && !fs.existsSync(runs);
});

// --- check.js: a rule that never answers is caught before it ships -----------------------------

const CHECK = path.join(__dirname, 'check.js');
function checkRules(config) {
  const dir = makeProject(config);
  const r = spawnSync(process.execPath, [CHECK, '--project', dir], { encoding: 'utf8', timeout: 60000 });
  fs.rmSync(dir, { recursive: true, force: true });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

check('check: a pattern that backtracks without end is reported slow', () => {
  // Two free-running stretches in a row: on a long near miss every split of the line is tried.
  const r = checkRules({ rules: [{ id: 'runaway', tools: ['Bash'], commandRegex: '\\bgit\\b[^;&|\\n]*\\spush\\b[^;&|\\n]*\\s--tags\\b', message: 'x' }] });
  return r.code === 1 && /SLOW\s+runaway/.test(r.out);
});

check('check: the same rule written with one stretch is not', () => {
  const r = checkRules({
    rules: [{ id: 'linear', tools: ['Bash'], command: 'git push', commandRegex: '\\bgit\\s+push\\b[^;&|\\n]*\\s--tags\\b', message: 'x' }],
  });
  return !/SLOW/.test(r.out);
});

let passed = 0;
let failed = 0;
for (const { name, fn } of cases) {
  let ok = false;
  let err = '';
  try {
    ok = fn();
  } catch (e) {
    err = ` (threw: ${e.message})`;
  }
  if (ok) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.log(`  FAIL ${name}${err}`);
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
