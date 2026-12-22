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
  // On stdout: the skill shows the model only that.
  const stop = (text) => {
    console.log(text);
    process.exitCode = 2;
  };
  const projectDir = path.resolve(after('--project') || process.env.CLAUDE_PROJECT_DIR || process.cwd());
  const found = findConfig(projectDir);
  if (found) return stop(`${found.file} is already there, and nothing was changed. Say so to the owner and stop here: a file with rules of the project's own is for /agent-guard:migrate, and a level or an add-on is changed in its "extends", by the owner.`);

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
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { flag: 'wx' });
  } catch (e) {
    return stop(`Cannot write ${file}: ${e.message}. Nothing was changed.`);
  }
  console.log(`Wrote ${file}: ${resolve(config).rules.length} rule(s) from ${names.join(', ')}.`);

  // The guard's log and state change on every call and belong in nobody's commit.
  const ignore = path.join(projectDir, '.gitignore');
  const byHand = `Add these lines to .gitignore yourself: ${WRITTEN.join(', ')}`;
  if (fs.existsSync(ignore)) {
    let raw;
    try {
      raw = fs.readFileSync(ignore);
    } catch (e) {
      return console.log(`Cannot read .gitignore (${e.message}). ${byHand}`);
    }
    // PowerShell 5.1 writes UTF-16 with >, and git does not read such a file either.
    if (raw.includes(0)) return console.log(`.gitignore is not UTF-8, so git ignores nothing by it. Save it as UTF-8. ${byHand}`);
    const before = raw.toString('utf8');
    const lines = before.split(/\r?\n/).map((l) => l.trim());
    const missing = WRITTEN.filter((l) => !lines.includes(l) && !lines.includes(`/${l}`));
    if (missing.length) {
      const eol = before.includes('\r\n') ? '\r\n' : '\n';
      try {
        fs.appendFileSync(ignore, (before && !before.endsWith('\n') ? eol : '') + missing.join(eol) + eol);
      } catch (e) {
        return console.log(`Cannot write .gitignore (${e.message}). ${byHand}`);
      }
      console.log(`Added to .gitignore: ${missing.join(', ')}`);
    }
  }
  return undefined;
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { suggest };
