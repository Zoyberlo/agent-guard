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
      id: 'printable-blocks',
      path: 'NotesPrintableBlocksBuilder',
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
  return { code: res.status, stderr: res.stderr || '', log: logged };
}

const edit = (file, extra = {}) => ({
  tool_name: 'Edit',
  tool_input: { file_path: file, new_string: 'x', ...extra },
});

const cases = [];
const check = (name, fn) => cases.push({ name, fn });

// --- the three rules ported from the hardcoded script, both path shapes ------------------------

check('rule1 blade, POSIX path', () =>
  run(edit('/home/z/proj/backend/resources/views/documents/fs/cover.blade.php')).code === 2);

check('rule1 blade, UNC path with backslashes', () =>
  run(edit(BS + BS + 'wsl.localhost' + BS + 'Ubuntu-24.04' + BS + 'proj' + BS + 'backend' +
           BS + 'resources' + BS + 'views' + BS + 'pdf' + BS + 'a.blade.php')).code === 2);

check('rule2 NotesPrintableBlocksBuilder', () =>
  run(edit('/p/backend/app/Services/ReportFS/Notes/NotesPrintableBlocksBuilder.php')).code === 2);

check('rule3 model + disable_delete', () =>
  run(edit('/p/backend/app/Models/ReportFS/Depreciation.php',
           { new_string: 'disable_delete => true' })).code === 2);

// --- the negatives that matter: the guard must not become a nuisance ---------------------------

check('rule3 model, unrelated edit passes', () =>
  run(edit('/p/backend/app/Models/ReportFS/Depreciation.php')).code === 0);

check('importer mentioning disable_delete passes', () =>
  run(edit('/p/backend/app/Imports/FsReport/RevReportImport.php',
           { new_string: 'disable_delete' })).code === 0);

check('ordinary service file passes', () =>
  run(edit('/p/backend/app/Services/ReportFS/LoanService.php')).code === 0);

check('frontend component passes', () =>
  run(edit('/p/frontend/src/pages/ReportPage/Notes/NotesPage.vue')).code === 0);

// A relative path must reach the same verdict as an absolute one, or a rule silently stops
// applying depending on how the tool call happened to be phrased.
check('rule1 blade, relative path', () =>
  run(edit('backend/resources/views/welcome.blade.php')).code === 2);

check('rule3 model + flag, relative path', () =>
  run(edit('backend/app/Models/ReportFS/Depreciation.php',
           { new_string: 'disable_delete' })).code === 2);

check('relative path outside any rule still passes', () =>
  run(edit('backend/app/Services/ReportFS/LoanService.php')).code === 0);

// --- tool scoping ------------------------------------------------------------------------------

check('Bash rule blocks git commit', () =>
  run({ tool_name: 'Bash', tool_input: { command: 'git commit -m wip' } }).code === 2);

check('Bash rule ignores read-only git', () =>
  run({ tool_name: 'Bash', tool_input: { command: 'git status --porcelain' } }).code === 0);

check('path rule does not fire on Bash', () =>
  run({ tool_name: 'Bash', tool_input: { command: 'cat backend/resources/views/x.blade.php' } }).code === 0);

// --- warn action -------------------------------------------------------------------------------

check('warn rule allows but records', () => {
  const r = run(edit('/p/frontend/src/utils/FsFormulas/index.js'));
  return r.code === 0 && r.log.includes('WARN') && r.stderr.includes('fix locally');
});

// --- fail-open behaviour: a broken guard must never wedge a session -----------------------------

check('malformed stdin allows', () => run('not json at all').code === 0);

check('empty tool_input allows', () =>
  run({ tool_name: 'Edit', tool_input: {} }).code === 0);

check('no rules file at all allows', () =>
  run(edit('/p/backend/resources/views/x.blade.php'), { config: null }).code === 0);

check('malformed rules file allows and complains', () => {
  const r = run(edit('/p/backend/resources/views/x.blade.php'), { config: '{ broken' });
  return r.code === 0 && r.stderr.includes('cannot parse');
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
  return r.code === 0 && r.log.includes('WARN\tforce-push') && r.stderr.includes('[force-push]');
});

check('an unknown preset complains, own rules still hold', () => {
  const r = run(blade, { config: { extends: 'basline', rules: RULES.rules } });
  return r.code === 2 && r.stderr.includes('no such preset');
});

check('a preset name cannot be a path', () => {
  const r = run(forcePush, { config: { extends: '../../presets/baseline' } });
  return r.code === 0 && r.stderr.includes('not a preset name');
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
