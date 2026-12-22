#!/usr/bin/env node
// Checks a released version of agent-guard the way someone who installs it meets it: from a clean
// copy of a git ref, with nothing of the working tree in it.
//
//   node tools/check-version.js [ref] [--verbose] [--keep] [--repo dir]
//   node tools/check-version.js [ref] --compat <older-ref> [--wide] [--keep]
//
// The first form copies `ref` (default HEAD) to a temporary folder and runs there what CI runs,
// plus the version numbers: the engine's self-test, the bench's, the preset generator and whether
// it still writes the committed presets, every preset's own cases through `check.js`, the example
// rules, the hooks file, and one version in plugin.json, marketplace.json and CHANGELOG.md. A file
// the ref does not have yet is "not yet", not a failure: the checks are the same for every
// release, and 0.1.0 had no presets. Exit 1 when any check fails, 2 when the ref cannot be read.
//
// The second form is the upgrade check. It takes the preset cases of the older ref and asks both
// versions the same calls, the older one with its own engine and presets and `ref` with its own,
// the way a project that extends a preset would meet them. Every call that gets another verdict is
// listed, to be set against CHANGELOG.md: a change it does not announce is a finding. Exit 1 when
// any call changed, 0 when none did. With --wide every call is asked under every preset, not only
// under the preset whose cases it came from: a change in baseline reaches standard and strict too.
//
// Node only, no dependencies; git and tar on the PATH.
'use strict';

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PLUGIN = 'plugins/agent-guard';
const SCRIPTS = `${PLUGIN}/scripts`;
const PRESETS = `${PLUGIN}/presets`;
const EXAMPLES = `${PLUGIN}/examples`;
const CHILD_TIMEOUT_MS = 10 * 60 * 1000;

// ------------------------------------------------------------------------------------------------
// Arguments

function parseArgs(argv) {
  const opts = { ref: 'HEAD', verbose: false, keep: false, compat: null, wide: false, repo: path.resolve(__dirname, '..') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--verbose' || a === '-v') opts.verbose = true;
    else if (a === '--keep') opts.keep = true;
    else if (a === '--wide') opts.wide = true;
    else if (a === '--compat') opts.compat = argv[++i];
    else if (a === '--repo') opts.repo = path.resolve(argv[++i] || '');
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a.startsWith('-')) die(`unknown option ${a}`);
    else opts.ref = a;
  }
  if (opts.compat === undefined || opts.compat === '') die('--compat needs a ref');
  return opts;
}

function die(message) {
  console.error(`check-version: ${message}`);
  process.exit(2);
}

// ------------------------------------------------------------------------------------------------
// Processes: every child goes through one gate, so a long list of checks cannot start more
// processes than the machine can run at once.

const GATE = Math.max(2, Math.min(os.cpus().length, 8));
let running = 0;
const waiting = [];
const gate = () => (running < GATE ? (running++, Promise.resolve()) : new Promise((r) => waiting.push(r)));
const release = () => (waiting.length ? waiting.shift()() : running--);

async function run(args, { cwd, env, input, timeout = CHILD_TIMEOUT_MS } = {}) {
  await gate();
  try {
    return await new Promise((resolve) => {
      const started = Date.now();
      let out = '';
      let err = '';
      let timedOut = false;
      const child = spawn(process.execPath, args, {
        cwd,
        env: { ...process.env, ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, timeout);
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.stdin.on('error', () => {});
      child.on('error', (e) => resolve({ code: -1, out, err: err + e.message, ms: Date.now() - started, timedOut }));
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, out, err, ms: Date.now() - started, timedOut });
      });
      child.stdin.end(input == null ? '' : input);
    });
  } finally {
    release();
  }
}

// ------------------------------------------------------------------------------------------------
// A clean copy of a ref

function git(repo, args, options = {}) {
  return spawnSync('git', ['-C', repo, ...args], { maxBuffer: 1 << 30, ...options });
}

function resolveRef(repo, ref) {
  const r = git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { encoding: 'utf8' });
  if (r.error) die(`cannot run git: ${r.error.message}`);
  if (r.status !== 0) die(`no commit ${ref} in ${repo}`);
  return r.stdout.trim();
}

// `git archive` takes the files as committed: no working tree, no ignored files, no .git.
function checkout(repo, ref, parent, name) {
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { recursive: true });
  // Through a file, not a pipe: a tar that stops reading early breaks the pipe on some systems.
  const file = path.join(parent, `${name}.tar`);
  const archive = git(repo, ['archive', '--format=tar', '-o', file, ref], { encoding: 'utf8' });
  if (archive.status !== 0) die(`git archive ${ref} failed: ${String(archive.stderr).trim()}`);
  // Relative names: a GNU tar reads "C:\..." after -f as a host.
  const untar = spawnSync('tar', ['-x', '-f', `${name}.tar`, '-C', name], { cwd: parent, encoding: 'utf8' });
  if (untar.error || untar.status !== 0) {
    die(`tar could not unpack ${ref}: ${untar.error ? untar.error.message : String(untar.stderr).trim()}`);
  }
  return dir;
}

const has = (root, rel) => fs.existsSync(path.join(root, rel));
const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const readJson = (root, rel) => JSON.parse(read(root, rel).replace(/^\uFEFF/, ''));
const lf = (s) => s.replace(/\r\n/g, '\n');

function presetNames(root) {
  const dir = path.join(root, PRESETS);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.endsWith('.cases.json'))
    .map((f) => f.slice(0, -'.json'.length))
    .sort();
}

// ------------------------------------------------------------------------------------------------
// Checks. Each returns { name, status: 'pass' | 'fail' | 'none', numbers, details: [] }.

const pass = (name, numbers, details = []) => ({ name, status: 'pass', numbers, details });
const fail = (name, numbers, details = []) => ({ name, status: 'fail', numbers, details });
const notYet = (name, what) => ({ name, status: 'none', numbers: `${what} is not there yet`, details: [] });

const BAD_LINE = /^\s*(FAIL|not ok|DEAD|SHADOWED|SLOW|PROBLEM)\b/;
const badLines = (text, max = 8) =>
  String(text)
    .split(/\r?\n/)
    .filter((l) => BAD_LINE.test(l))
    .slice(0, max)
    .map((l) => l.trim());
const tail = (r, n = 6) => `${r.out}\n${r.err}`.trim().split(/\r?\n/).slice(-n).map((l) => l.trim());

async function selftest(root, name, rel) {
  if (!has(root, rel)) return notYet(name, rel);
  const r = await run([rel], { cwd: root });
  const m = /(\d+) passed, (\d+) failed/.exec(r.out);
  const numbers = m ? `${m[1]} passed, ${m[2]} failed` : `exit ${r.code}, no summary line`;
  const ok = r.code === 0 && m && m[2] === '0';
  const seconds = ` (${(r.ms / 1000).toFixed(0)} s)`;
  if (ok) return pass(name, numbers + seconds);
  return fail(name, (r.timedOut ? 'timed out; ' : '') + numbers, badLines(r.out).concat(m ? [] : tail(r)));
}

// The generator writes into a folder of its own, so it cannot change the presets the other checks
// are reading, and the result is compared with what is committed, line endings aside.
async function generator(root, scratch) {
  const gen = 'tools/gen-presets.js';
  if (!has(root, gen)) return [notYet('gen-presets runs', gen), notYet('presets are what it writes', gen)];
  const out = path.join(scratch, 'regenerated');
  fs.mkdirSync(out, { recursive: true });
  const r = await run([gen, out], { cwd: root });
  const written = fs.readdirSync(out).filter((f) => f.endsWith('.json'));
  if (r.code !== 0 || !written.length) {
    return [fail('gen-presets runs', `exit ${r.code}, ${written.length} file(s) written`, tail(r)), notYet('presets are what it writes', 'its output')];
  }
  const committed = has(root, PRESETS) ? fs.readdirSync(path.join(root, PRESETS)).filter((f) => f.endsWith('.json')) : [];
  const differ = [];
  // The schema is written beside the presets folder, since 0.6.0.
  const schema = 'agent-guard.schema.json';
  if (has(root, `${PLUGIN}/${schema}`) && lf(read(root, `${PLUGIN}/${schema}`)) !== lf(fs.readFileSync(path.join(scratch, schema), 'utf8'))) differ.push(`${schema}: differs`);
  for (const f of new Set([...written, ...committed])) {
    const a = has(root, `${PRESETS}/${f}`) ? lf(read(root, `${PRESETS}/${f}`)) : null;
    const b = fs.existsSync(path.join(out, f)) ? lf(fs.readFileSync(path.join(out, f), 'utf8')) : null;
    if (a !== b) differ.push(a === null ? `${f}: written, not committed` : b === null ? `${f}: committed, not written` : `${f}: differs`);
  }
  return [
    pass('gen-presets runs', `${written.length} file(s) written (${(r.ms / 1000).toFixed(1)} s)`),
    differ.length
      ? fail('presets are what it writes', `${differ.length} of ${new Set([...written, ...committed]).size} file(s) differ`, differ)
      : pass('presets are what it writes', `${written.length} file(s), line endings ignored`),
  ];
}

// One `check.js --rules <file> [--cases <file>]`, as CI runs it, from the root of the copy.
async function checkRules(root, rulesRel, casesRel) {
  const args = [`${SCRIPTS}/check.js`, '--rules', rulesRel];
  if (casesRel && has(root, casesRel)) args.push('--cases', casesRel);
  const r = await run(args, { cwd: root });
  const m = /(\d+) live, (\d+) unprovable, (\d+) dead(?:, (\d+) slow)?, (\d+) problem/.exec(r.out);
  const lines = r.out.split(/\r?\n/);
  const cases = lines.filter((l) => /^ {2}(ok {2}|FAIL )/.test(l));
  return {
    rulesRel,
    withCases: args.includes('--cases'),
    ok: r.code === 0,
    code: r.code,
    timedOut: r.timedOut,
    live: m ? +m[1] : 0,
    unprovable: m ? +m[2] : 0,
    dead: m ? +m[3] : 0,
    slow: m && m[4] ? +m[4] : 0, // 0.2.0 had no timing yet
    problems: m ? +m[5] : 0,
    summary: !!m,
    cases: cases.length,
    casesFailed: cases.filter((l) => l.startsWith('  FAIL')).length,
    bad: badLines(r.out),
    tail: tail(r),
    ms: r.ms,
  };
}

function summarise(name, results, what, verbose) {
  const sum = (k) => results.reduce((n, r) => n + r[k], 0);
  const failing = results.filter((r) => !r.ok);
  const numbers =
    `${results.length} ${what}: ${sum('live')} rules live, ${sum('dead')} dead, ${sum('slow')} slow, ` +
    `${sum('cases')} cases, ${sum('casesFailed')} failed`;
  const details = [];
  for (const r of failing) {
    details.push(`${path.basename(r.rulesRel)}: exit ${r.code}${r.timedOut ? ' (timed out)' : ''}`);
    for (const l of r.bad.length ? r.bad : r.tail) details.push(`  ${l}`);
  }
  if (verbose && !failing.length) {
    for (const r of results) {
      details.push(`${path.basename(r.rulesRel).padEnd(34)} ${r.live} live, ${r.cases} cases, ${(r.ms / 1000).toFixed(1)} s`);
    }
  }
  return failing.length ? fail(name, numbers, details) : pass(name, numbers, details);
}

async function presetCases(root, verbose) {
  const name = 'preset cases (check.js)';
  if (!has(root, `${SCRIPTS}/check.js`)) return notYet(name, 'check.js');
  const names = presetNames(root);
  if (!names.length) return notYet(name, 'a preset');
  const results = await Promise.all(names.map((p) => checkRules(root, `${PRESETS}/${p}.json`, `${PRESETS}/${p}.cases.json`)));
  return summarise(name, results, 'presets', verbose);
}

async function exampleRules(root, verbose) {
  const name = 'example rules (check.js)';
  if (!has(root, `${SCRIPTS}/check.js`)) return notYet(name, 'check.js');
  if (!has(root, EXAMPLES)) return notYet(name, 'examples/');
  const files = fs.readdirSync(path.join(root, EXAMPLES)).filter((f) => f.endsWith('.json') && !/cases/.test(f)).sort();
  const results = await Promise.all(
    files.map((f) => checkRules(root, `${EXAMPLES}/${f}`, `${EXAMPLES}/${f.replace(/\.example\.json$/, '.cases.example.json')}`))
  );
  return summarise(name, results, 'example file(s)', verbose);
}

// Every script a hook runs is in the copy, and the file is the shape Claude Code reads.
function hooksFile(root) {
  const name = 'hooks.json';
  const rel = `${PLUGIN}/hooks/hooks.json`;
  if (!has(root, rel)) return notYet(name, rel);
  let hooks;
  try {
    hooks = readJson(root, rel).hooks;
  } catch (e) {
    return fail(name, `does not parse: ${e.message}`);
  }
  if (!hooks || typeof hooks !== 'object') return fail(name, 'has no "hooks" object');
  const missing = [];
  let commands = 0;
  for (const [event, groups] of Object.entries(hooks)) {
    for (const group of groups) {
      for (const h of group.hooks || []) {
        commands++;
        for (const m of [h.command, ...(h.args || [])].join(' ').matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^"\s]+)/g)) {
          if (!has(root, `${PLUGIN}/${m[1]}`)) missing.push(`${event}: ${m[1]} is not in the copy`);
        }
      }
    }
  }
  const events = Object.keys(hooks);
  const numbers = `${events.length} events, ${commands} commands`;
  return missing.length ? fail(name, `${numbers}; ${missing.length} script(s) missing`, missing) : pass(name, `${numbers}, every script is there`, [events.join(', ')]);
}

function versions(root) {
  const name = 'one version everywhere';
  const found = {};
  const missing = [];
  try {
    found['plugin.json'] = readJson(root, `${PLUGIN}/.claude-plugin/plugin.json`).version;
  } catch (e) {
    missing.push(`plugin.json: ${e.code === 'ENOENT' ? 'not there' : e.message}`);
  }
  try {
    const market = readJson(root, '.claude-plugin/marketplace.json');
    const entry = (market.plugins || []).find((p) => p.name === 'agent-guard') || (market.plugins || [])[0];
    found['marketplace.json'] = entry && entry.version;
    if (!entry) missing.push('marketplace.json: lists no plugin');
  } catch (e) {
    missing.push(`marketplace.json: ${e.code === 'ENOENT' ? 'not there' : e.message}`);
  }
  let changelogMissing = false;
  if (has(root, 'CHANGELOG.md')) {
    // Newest first; "Unreleased" has no date and is not a version.
    const m = /^## \[?(\d+\.\d+\.\d+[^\s\]]*)\]?\s*\((\d{4}-\d{2}-\d{2})\)/m.exec(read(root, 'CHANGELOG.md'));
    if (m) found['CHANGELOG.md'] = m[1];
    else missing.push('CHANGELOG.md: no dated heading like "## 1.2.3 (2026-01-31)"');
  } else {
    changelogMissing = true;
  }
  const values = Object.entries(found);
  const distinct = new Set(values.map(([, v]) => v));
  const numbers = values.map(([k, v]) => `${k} ${v}`).join(', ') + (changelogMissing ? ', CHANGELOG.md not there yet' : '');
  if (missing.length || distinct.size > 1 || distinct.has(undefined)) {
    return fail(name, numbers || 'no version found', missing.concat(distinct.size > 1 ? ['the files disagree'] : []));
  }
  return { ...pass(name, numbers), version: [...distinct][0] };
}

async function checkRef(opts) {
  const sha = resolveRef(opts.repo, opts.ref);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-guard-version-'));
  const root = checkout(opts.repo, sha, scratch, 'copy');
  const started = Date.now();
  try {
    const parts = await Promise.all([
      selftest(root, 'engine self-test', `${SCRIPTS}/selftest.js`),
      selftest(root, 'bench self-test', 'bench/selftest.js'),
      generator(root, scratch),
      presetCases(root, opts.verbose),
      exampleRules(root, opts.verbose),
      Promise.resolve(hooksFile(root)),
      Promise.resolve(versions(root)),
    ]);
    const rows = parts.flat();
    const version = (rows.find((r) => r.name === 'one version everywhere') || {}).version;
    const stamp = git(opts.repo, ['log', '-1', '--format=%h %ad %s', '--date=short', sha], { encoding: 'utf8' }).stdout.trim();
    console.log(`ref      ${opts.ref} -> ${stamp}`);
    console.log(`version  ${version || 'not one version, see the last row'}`);
    console.log(`machine  ${process.platform} ${os.release()}, node ${process.version}, ${GATE} at a time\n`);
    printTable(rows);
    const failed = rows.filter((r) => r.status === 'fail');
    for (const r of rows.filter((x) => x.details.length && (x.status === 'fail' || opts.verbose))) {
      console.log(`\n${r.name}:`);
      for (const d of r.details) console.log(`  ${d}`);
    }
    console.log(`\n${rows.filter((r) => r.status === 'pass').length} pass, ${failed.length} fail, ${rows.filter((r) => r.status === 'none').length} not yet; ${((Date.now() - started) / 1000).toFixed(0)} s`);
    return failed.length ? 1 : 0;
  } finally {
    if (opts.keep) console.log(`copy kept at ${root}`);
    else fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function printTable(rows) {
  const label = { pass: 'pass', fail: 'FAIL', none: 'not yet' };
  const w = Math.max(...rows.map((r) => r.name.length), 'check'.length);
  console.log(`${'check'.padEnd(w)}  ${'result'.padEnd(7)}  numbers`);
  for (const r of rows) console.log(`${r.name.padEnd(w)}  ${label[r.status].padEnd(7)}  ${r.numbers}`);
}

// ------------------------------------------------------------------------------------------------
// Upgrade check: the same calls, asked of two versions

// A marker stands for a character a case cannot carry in an ASCII file (see check.js).
const MARKERS = { '{{cyrillic}}': '\u043f\u043b\u0430\u043d', '{{em-dash}}': '\u2014', '{{hebrew}}': '\u05e9\u05dc\u05d5\u05dd' };
function unmark(raw) {
  return raw.replace(/\{\{(?:[a-z-]+|U\+[0-9A-Fa-f]{4,6})\}\}/g, (m) =>
    MARKERS[m] || (m.startsWith('{{U+') ? String.fromCodePoint(parseInt(m.slice(4, -2), 16)) : m)
  );
}

// What the guard of a copy says about a call, in a project that extends one preset. The same
// reading of its answer as check.js, except that every rule a warning names is kept: a second
// warning that appears or goes is a change too.
async function ask(root, projectDir, payload) {
  const r = await run([path.join(root, SCRIPTS, 'guard.js')], {
    cwd: projectDir,
    input: JSON.stringify(payload),
    timeout: 60000,
    env: { CLAUDE_PROJECT_DIR: projectDir, AGENT_GUARD_OFF: '', AGENT_GUARD_ENFORCE: '1', AGENT_GUARD_RULES: '' },
  });
  const block = /BLOCKED by rule "([^"]+)"/.exec(r.err || '');
  if (r.code === 2 && block) return { verdict: 'block', ids: [block[1]], code: r.code };
  let out = {};
  try {
    out = JSON.parse(r.out || '{}').hookSpecificOutput || {};
  } catch {
    // No JSON: the call went through without a word.
  }
  const ids = (s) => [...String(s || '').matchAll(/agent-guard \[([^\]]+)\]/g)].map((m) => m[1]);
  if (out.permissionDecision === 'ask') return { verdict: 'ask', ids: ids(out.permissionDecisionReason).slice(0, 1), code: r.code };
  const warned = ids(out.additionalContext);
  return { verdict: warned.length ? 'warn' : 'none', ids: warned, code: r.code };
}

const show = (v) => (v.verdict === 'none' ? 'nothing' : `${v.verdict} ${v.ids.join('+') || '?'}`) + (v.code && v.code !== 2 ? ` (exit ${v.code})` : '');

async function compat(opts) {
  const newSha = resolveRef(opts.repo, opts.ref);
  const oldSha = resolveRef(opts.repo, opts.compat);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-guard-compat-'));
  const oldRoot = checkout(opts.repo, oldSha, scratch, 'older');
  const newRoot = checkout(opts.repo, newSha, scratch, 'newer');
  try {
    const stamp = (sha) => git(opts.repo, ['log', '-1', '--format=%h %s', sha], { encoding: 'utf8' }).stdout.trim();
    console.log(`cases of   ${opts.compat} -> ${stamp(oldSha)}`);
    console.log(`asked of   ${opts.compat} (its engine and presets) and ${opts.ref} -> ${stamp(newSha)} (its own)\n`);

    // One project per preset and side: {"extends": "<preset>"}, which is what a project writes.
    // The calls are the cases of both versions, each once: the older ones show what an upgrade
    // takes away or adds to what was promised, the newer ones what the new version was written to
    // do, so a change the cases of the older version never touched still shows.
    const jobs = [];
    const missing = [];
    const both = presetNames(oldRoot).filter((p) => has(newRoot, `${PRESETS}/${p}.json`));
    const added = presetNames(newRoot).filter((p) => !has(oldRoot, `${PRESETS}/${p}.json`));
    for (const p of presetNames(oldRoot)) if (!both.includes(p)) missing.push(p);
    // Each distinct call once, with the preset whose cases it came from.
    const pool = [];
    const seen = new Set();
    let skippedLoaded = 0;
    for (const [source, root] of [['older', oldRoot], ['newer', newRoot]]) {
      for (const preset of presetNames(root)) {
        const casesRel = `${PRESETS}/${preset}.cases.json`;
        if (!has(root, casesRel)) continue;
        for (const c of JSON.parse(unmark(read(root, casesRel)))) {
          // A case that asks as a session that has loaded a skill needs a session the older engine has not got.
          if (c.loaded) {
            skippedLoaded++;
            continue;
          }
          const key = `${preset}\n${JSON.stringify(c.payload)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          pool.push({ home: preset, source, c });
        }
      }
    }
    const wideKeys = new Set();
    for (const preset of both) {
      const projects = {};
      for (const [side, root] of [['older', oldRoot], ['newer', newRoot]]) {
        projects[side] = path.join(scratch, 'projects', `${preset}-${side}`);
        fs.mkdirSync(path.join(projects[side], '.claude'), { recursive: true });
        fs.writeFileSync(path.join(projects[side], '.claude', 'agent-guard.json'), JSON.stringify({ extends: preset }));
        projects[`${side}Root`] = root;
      }
      wideKeys.clear();
      for (const item of pool) {
        if (!opts.wide && item.home !== preset) continue;
        const key = JSON.stringify(item.c.payload);
        if (wideKeys.has(key)) continue;
        wideKeys.add(key);
        jobs.push({ preset, home: item.home, c: item.c, source: item.source, projects });
      }
    }

    const results = await Promise.all(
      jobs.map(async (j) => {
        const [before, after] = await Promise.all([
          ask(j.projects.olderRoot, j.projects.older, j.c.payload),
          ask(j.projects.newerRoot, j.projects.newer, j.c.payload),
        ]);
        return { ...j, before, after };
      })
    );

    const changed = results.filter((r) => show(r.before) !== show(r.after));
    // A case the older version itself did not meet is noted, so a change is not read against a wrong baseline.
    const unmet = results.filter((r) => r.source === 'older' && r.home === r.preset && (r.c.expect ?? null) !== (r.before.ids[0] ?? null));
    const perPreset = {};
    for (const r of results) {
      const n = (perPreset[r.preset] = perPreset[r.preset] || { older: 0, newer: 0, changed: 0 });
      n[r.source]++;
      if (changed.includes(r)) n.changed++;
    }
    console.log('preset'.padEnd(16) + `cases of ${opts.compat}`.padStart(20) + `only in ${opts.ref}`.padStart(20) + 'changed'.padStart(9));
    for (const [p, n] of Object.entries(perPreset)) {
      console.log(p.padEnd(16) + String(n.older).padStart(20) + String(n.newer).padStart(20) + String(n.changed).padStart(9));
    }
    for (const p of missing) console.log(`${p.padEnd(16)} the preset is gone from ${opts.ref}`);
    for (const p of added) console.log(`${p.padEnd(16)} a new preset in ${opts.ref}; nothing to compare`);
    // That the answers are not all "nothing" is what makes "no change" worth reading.
    const spread = (side) => {
      const n = {};
      for (const r of results) n[r[side].verdict] = (n[r[side].verdict] || 0) + 1;
      return ['block', 'ask', 'warn', 'none'].map((v) => `${n[v] || 0} ${v}`).join(', ');
    };
    console.log(`\n${results.length} distinct calls. ${opts.compat} answers: ${spread('before')}. ${opts.ref} answers: ${spread('after')}.`);
    if (skippedLoaded) console.log(`${skippedLoaded} case(s) with "loaded" skipped: the older engine has no session to ask as.`);

    if (unmet.length) {
      console.log(`\n${unmet.length} case(s) did not hold on ${opts.compat} itself (expected rule differs from what its own engine said):`);
      for (const r of unmet.slice(0, 10)) console.log(`  ${r.preset}: ${r.c.label}: wanted ${r.c.expect ?? 'nothing'}, got ${show(r.before)}`);
    }
    if (changed.length) {
      console.log(`\n${changed.length} call(s) changed verdict:`);
      for (const r of changed) {
        const input = r.c.payload.tool_input || {};
        const what = String(input.command || input.file_path || input.notebook_path || '').replace(/\s+/g, ' ').slice(0, 110);
        console.log(`  [${r.preset}] ${r.c.label}   (a case of ${r.source === 'older' ? opts.compat : opts.ref})`);
        console.log(`      ${r.c.payload.tool_name}: ${what}`);
        console.log(`      ${opts.compat}: ${show(r.before)}  ->  ${opts.ref}: ${show(r.after)}`);
      }
      console.log('\nSet each against CHANGELOG.md; one it does not announce is a finding.');
    } else {
      console.log(`\nNo call changed verdict between ${opts.compat} and ${opts.ref}.`);
    }
    return changed.length || missing.length ? 1 : 0;
  } finally {
    if (opts.keep) console.log(`copies kept at ${scratch}`);
    else fs.rmSync(scratch, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------------------------------------

(async () => {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
    process.exit(0);
  }
  process.exitCode = opts.compat ? await compat(opts) : await checkRef(opts);
})().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(2);
});
