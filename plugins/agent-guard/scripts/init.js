#!/usr/bin/env node
'use strict';

// Starts a rules file for a project that has none. Without --write it only says what it would do.
//
//   node scripts/init.js [--project DIR] [--level standard] [--add a,b] [--observe] [--write]
//
// The level and the add-ons are the owner's to choose. What the project itself shows (Laravel, skills
// of its own) is suggested, and nothing is guessed about how the owner likes to work.

const fs = require('fs');
const path = require('path');
const { findConfig, listPresets, loadPreset, resolve } = require('./rules');
const { SCHEMA_URL } = require('./migrate');

const LEVELS = ['baseline', 'standard', 'strict'];
const WRITTEN = ['.claude/agent-guard.log', '.claude/agent-guard.state.json'];

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

// Add-ons the project itself speaks for, with what was seen. Looks at the root and one level down,
// where a backend usually is.
function suggest(projectDir) {
  let dirs = [];
  try {
    dirs = fs.readdirSync(projectDir, { withFileTypes: true }).filter((e) => e.isDirectory() && !/^(?:\.|node_modules$|vendor$)/.test(e.name)).map((e) => e.name);
  } catch {
    // Said later, when the file cannot be written.
  }
  const found = {};
  for (const dir of ['', ...dirs]) {
    const composer = readJson(path.join(projectDir, dir, 'composer.json'));
    if (composer && composer.require && composer.require['laravel/framework'] && !found.laravel) found.laravel = `${path.posix.join(dir, 'composer.json')} requires laravel/framework`;
  }
  if (fs.existsSync(path.join(projectDir, '.claude', 'skills'))) found.skills = 'the project has skills in .claude/skills';
  return found;
}

function main(argv) {
  const after = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const stop = (text) => {
    console.error(text);
    process.exitCode = 2;
  };
  const projectDir = path.resolve(after('--project') || process.env.CLAUDE_PROJECT_DIR || process.cwd());
  const found = findConfig(projectDir);
  if (found) return stop(`${found.file} is already there. Edit it, or see what migrate.js makes of it.`);

  const addOns = listPresets().filter((n) => !LEVELS.includes(n));
  const suggested = suggest(projectDir);
  const level = after('--level') || 'standard';
  const add = argv.includes('--add') ? (after('--add') || '').split(',').filter(Boolean) : Object.keys(suggested);
  const unknown = add.find((n) => !addOns.includes(n));
  if (!LEVELS.includes(level) || unknown) return stop(`no level or add-on "${unknown || level}"; levels: ${LEVELS.join(', ')}; add-ons: ${addOns.join(', ')}`);

  const names = [level, ...add];
  const config = { $schema: SCHEMA_URL, ...(argv.includes('--observe') ? { mode: 'observe' } : {}), extends: names.length === 1 ? level : names };
  const text = `${JSON.stringify(config, null, 2)}\n`;
  const file = path.join(projectDir, '.claude', 'agent-guard.json');
  const about = (n) => `  ${n.padEnd(14)} ${loadPreset(n).description}`;

  if (!argv.includes('--write')) {
    console.log(`No rules file in ${projectDir} yet. Nothing is written without --write.\n\nLevels, each with all of the one before it:\n${LEVELS.map(about).join('\n')}\n\nAdd-ons:\n${addOns.map(about).join('\n')}`);
    for (const [name, why] of Object.entries(suggested)) console.log(`\nSuggested: ${name}, since ${why}.`);
    console.log(`\nWould write ${file}, ${resolve(config).rules.length} rule(s):\n${text}`);
    return undefined;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { flag: 'wx' });
  console.log(`Wrote ${file}: ${resolve(config).rules.length} rule(s) from ${names.join(', ')}.`);

  // The guard's log and state change on every call and belong in nobody's commit.
  const ignore = path.join(projectDir, '.gitignore');
  if (fs.existsSync(ignore)) {
    const before = fs.readFileSync(ignore, 'utf8');
    const lines = before.split(/\r?\n/).map((l) => l.trim());
    const missing = WRITTEN.filter((l) => !lines.includes(l) && !lines.includes(`/${l}`));
    if (missing.length) {
      const eol = before.includes('\r\n') ? '\r\n' : '\n';
      fs.appendFileSync(ignore, (before && !before.endsWith('\n') ? eol : '') + missing.join(eol) + eol);
      console.log(`Added to .gitignore: ${missing.join(', ')}`);
    }
  }
  return undefined;
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { suggest };
