'use strict';

// Looks at a project, and at Claude Code's past sessions in it on this machine, and says which rules
// suit it and why. init.js and migrate.js show it to the owner, who decides.
//
// How often a rule would have fired says little: one fired 390 times in a project, on calls that
// failed less often than others. So a rule whose trap ends in an error is held against what became
// of the calls it matched, next to calls of the same length that nothing matched, since a long
// command fails more often than a short one. A rule against a result that only looks right leaves no
// such trace, and is not judged here.
//
// Reads only. It gives counts and rule names, never a command: past commands hold paths and, at
// times, secrets.

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { actionOf, loadPreset, matchRules, resolve } = require('./rules');

const LEVELS = ['baseline', 'standard', 'strict'];
// Add-ons made of traps, which past sessions can speak for, and add-ons that are the owner's taste.
// study-only is neither: it is a mode for a session, and is never suggested.
const TRAPS = ['laravel', 'skills', 'hints'];
const TASTE = ['english-only', 'no-em-dash', 'plain-commits'];
// Rules whose trap shows as a failed call.
const LOUD = ['wsl-inline-script', 'msys-path-conversion', 'heredoc-escapes', 'pkill-self-match', 'nul-redirect', 'tinker-execute'];

const GUARDED = ['Bash', 'PowerShell', 'Monitor', 'Edit', 'Write', 'NotebookEdit'];
const SHELLS = ['Bash', 'PowerShell'];
const LENGTHS = [60, 120, 250, 500, 1000, 2000];
const ENOUGH = 200; // calls; fewer say nothing
const MOST = 2e9; // bytes of session files, the newest first: about ten seconds

// --- past sessions -----------------------------------------------------------------------------

const historyRoot = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

const plainPath = (p) => {
  const s = p.replace(/\\/g, '/').replace(/^\/\/wsl\$\//i, '//wsl.localhost/').replace(/\/+$/, '');
  return process.platform === 'win32' ? s.toLowerCase() : s;
};

// Every session file under a folder, the newest first.
function sessionFiles(dir, skip = () => false) {
  const files = [];
  (function walk(at) {
    let list = [];
    try {
      list = fs.readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of list) {
      const p = path.join(at, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.endsWith('.jsonl') && !skip(at)) {
        try {
          const { mtimeMs, size } = fs.statSync(p);
          files.push({ file: p, mtimeMs, size });
        } catch {
          // Gone since it was listed.
        }
      }
    }
  })(dir);
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

// Where a session was started: the first directory it names.
function startedIn(text) {
  for (let from = 0; from < text.length; ) {
    const end = text.indexOf('\n', from) < 0 ? text.length : text.indexOf('\n', from);
    const line = text.slice(from, end);
    from = end + 1;
    if (!line.includes('"cwd"')) continue;
    try {
      const { cwd } = JSON.parse(line);
      if (typeof cwd === 'string') return cwd;
    } catch {
      // A line cut short.
    }
  }
  return null;
}

// What the harness or the owner answered instead of running the call.
const NOT_RUN = /^\s*(?:<tool_use_error>\s*Cancelled|PreToolUse|Permission |The user doesn't want|The server-side auto mode)|hook error/;

// The guarded calls of one session file, each with what became of it: true for failed, false for not,
// null when it never ran or nothing says. `seen` keeps a call to one mention, however often a resumed
// session repeats it.
function callsIn(text, seen = new Set()) {
  const calls = [];
  const open = new Map();
  for (const line of text.split('\n')) {
    if (!line.includes('tool_use')) continue; // a result names its tool_use_id
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    for (const part of entry && entry.message && Array.isArray(entry.message.content) ? entry.message.content : []) {
      if (!part) continue;
      if (part.type === 'tool_use' && GUARDED.includes(part.name) && part.input) {
        const key = part.name + JSON.stringify(part.input);
        if (seen.has(key)) continue;
        seen.add(key);
        const call = { tool_name: part.name, tool_input: part.input, cwd: entry.cwd || '/', at: entry.timestamp, failed: null };
        calls.push(call);
        open.set(part.id, call);
      } else if (part.type === 'tool_result' && open.has(part.tool_use_id)) {
        const said = typeof part.content === 'string' ? part.content : [].concat(part.content || []).map((c) => (c && c.text) || '').join('');
        if (!part.is_error) open.get(part.tool_use_id).failed = false;
        else if (!NOT_RUN.test(said.slice(0, 400))) open.get(part.tool_use_id).failed = true;
        open.delete(part.tool_use_id);
      }
    }
  }
  return calls;
}

// Claude Code keeps a project's sessions in a folder named after its path, with a dash for every
// character that is not a letter or a digit. Two projects can share such a name, and a session in a
// subdirectory or a worktree has a longer one, so the directory a session names decides.
function sessionsOf(projectDir, { root = historyRoot(), most = MOST } = {}) {
  const spellings = new Set([projectDir]);
  try {
    spellings.add(fs.realpathSync(projectDir));
  } catch {
    // Not there; its sessions may still be.
  }
  for (const p of [...spellings]) {
    if (/^[\\/]{2}wsl\.localhost[\\/]/i.test(p)) spellings.add(p.replace(/wsl\.localhost/i, 'wsl$$'));
    if (/^[\\/]{2}wsl\$[\\/]/i.test(p)) spellings.add(p.replace(/wsl\$/i, 'wsl.localhost'));
  }
  const names = [...spellings].map((p) => p.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase());
  const homes = [...spellings].map(plainPath);
  let dirs = [];
  try {
    dirs = fs.readdirSync(root).filter((d) => names.some((n) => d.toLowerCase() === n || d.toLowerCase().startsWith(n.length > 200 ? n.slice(0, 200) : `${n}-`)));
  } catch {
    // No history on this machine.
  }
  const calls = [];
  const seen = new Set();
  const files = dirs.flatMap((d) => sessionFiles(path.join(root, d))).sort((a, b) => b.mtimeMs - a.mtimeMs);
  let read = 0;
  let bytes = 0;
  let cut = false;
  for (const { file, size } of files) {
    if (bytes + size > most) {
      cut = true;
      break;
    }
    bytes += size;
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const cwd = startedIn(text);
    if (!cwd || !homes.some((h) => plainPath(cwd) === h || plainPath(cwd).startsWith(`${h}/`))) continue;
    read++;
    for (const call of callsIn(text, seen)) calls.push(call);
  }
  return { files: read, calls, cut };
}

// --- what the project shows ----------------------------------------------------------------------

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

// Add-ons the project's files speak for, with what was seen. Looks at the root and one level down,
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

// How many of the last commits the plain-commits rules would have stopped: each is put to them as the
// command that would have made it. null without a repository or commits.
function commits(projectDir) {
  const args = ['--no-optional-locks', 'log', '-100', '--no-merges', '--format=%s%x1f%b%x1e'];
  const options = { encoding: 'utf8', timeout: 15000, maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'ignore'] };
  // As in stop.js: git on a WSL share runs inside WSL.
  const share = process.platform === 'win32' ? /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)(.*)$/i.exec(projectDir) : null;
  let out;
  try {
    out = share
      ? execFileSync('wsl.exe', ['-d', share[1], '--cd', share[2].replace(/\\/g, '/') || '/', '-e', 'git', ...args], options)
      : execFileSync('git', args, { ...options, cwd: projectDir });
  } catch {
    return null;
  }
  const { rules } = loadPreset('plain-commits');
  const quoted = (s) => `-m "${s.replace(/["'\s]+/g, ' ').trim()}"`;
  const all = out.split('\x1e').map((c) => c.trim()).filter(Boolean).map((c) => c.split('\x1f'));
  const against = all.filter(([subject, body = '']) => {
    const command = `git commit ${quoted(subject)}${body.trim() ? ` ${quoted(body)}` : ''}`;
    return matchRules(rules, { tool_name: 'Bash', tool_input: { command } }, projectDir).hits.length;
  }).length;
  return all.length ? { all: all.length, against } : null;
}

// --- the assessment ------------------------------------------------------------------------------

// `sets` are the rule sets to compare, by name: what each would have done to the past calls.
function assess(projectDir, sets, options) {
  const { files, calls, cut } = sessionsOf(projectDir, options);
  const result = { files, cut, calls: calls.length, edits: 0, sets: {}, loud: {}, taste: {}, commits: commits(projectDir), from: null, to: null };

  // The sets share most of their rules, and differ in what those do. Each is matched once.
  const rules = new Map(); // what a rule matches, whatever it then does -> { rule, does: set name -> action }
  const add = (rule, name) => {
    const { action: _, message: __, ...matches } = rule;
    const key = JSON.stringify(matches);
    if (!rules.has(key)) rules.set(key, { rule, does: {}, trap: false });
    if (name) rules.get(key).does[name] = actionOf(rule);
    return rules.get(key);
  };
  for (const [name, list] of Object.entries(sets)) {
    result.sets[name] = { block: 0, ask: 0, warn: 0, stops: {} };
    for (const rule of list) add(rule, name).trap = true;
  }
  const from = {}; // rule id -> the preset it is in
  for (const preset of [...LEVELS, ...TRAPS, ...TASTE]) {
    for (const rule of loadPreset(preset).rules || []) {
      from[rule.id] = preset;
      if (preset !== 'strict') add(rule).trap = !TASTE.includes(preset);
    }
  }
  for (const preset of TASTE) result.taste[preset] = 0;
  const about = new Map([...rules.values()].map((r) => [r.rule, r]));
  const list = [...about.keys()];

  const rest = LENGTHS.concat(Infinity).map(() => ({ calls: 0, failed: 0 }));
  const lengthOf = (call) => LENGTHS.filter((n) => String(call.tool_input.command || '').length > n).length;
  const loud = {};
  for (const call of calls) {
    if (call.at && (!result.from || call.at < result.from)) result.from = call.at;
    if (call.at && (!result.to || call.at > result.to)) result.to = call.at;
    const shell = SHELLS.includes(call.tool_name);
    if (!shell && call.tool_name !== 'Monitor') result.edits++;
    const hits = matchRules(list, call, call.cwd).hits.map((rule) => about.get(rule)).filter(Boolean);

    for (const [name, set] of Object.entries(result.sets)) {
      const worst = ['block', 'ask', 'warn'].find((action) => hits.some((h) => h.does[name] === action));
      if (worst) set[worst]++;
      for (const h of hits) if (h.does[name] === 'block' || h.does[name] === 'ask') set.stops[h.rule.id] = (set.stops[h.rule.id] || 0) + 1;
    }
    for (const preset of TASTE) if (hits.some((h) => from[h.rule.id] === preset)) result.taste[preset]++;

    if (!shell || call.failed === null) continue;
    const at = lengthOf(call);
    if (!hits.some((h) => h.trap)) {
      rest[at].calls++;
      rest[at].failed += call.failed ? 1 : 0;
    }
    // Under two of them at once, nobody can say which one it failed by.
    const ids = [...new Set(hits.map((h) => h.rule.id).filter((id) => LOUD.includes(id)))];
    if (ids.length === 1) (loud[ids[0]] = loud[ids[0]] || []).push([at, call.failed]);
  }
  for (const [id, ended] of Object.entries(loud)) {
    const failed = ended.filter(([, bad]) => bad).length;
    const expected = ended.reduce((sum, [at]) => sum + (rest[at].calls ? rest[at].failed / rest[at].calls : 0), 0);
    result.loud[id] = { calls: ended.length, failed, expected, preset: from[id], verdict: verdictOn(failed, expected) };
  }
  return result;
}

// pays: far more failures than chance would give. idle: enough calls to have shown it, and nothing.
function verdictOn(failed, expected) {
  if (failed >= 5 && failed >= 2 * expected && failed - expected >= 2 * Math.sqrt(expected)) return 'pays';
  if (expected >= 5 && failed <= 1.5 * expected) return 'idle';
  return null;
}

// The same in words. `on` are the rules that are in force or about to be: only those are worth turning off.
function report(a, on) {
  const n = (x) => x.toLocaleString('en-US');
  const share = (x) => `${n(x)} (${((100 * x) / a.calls).toFixed(1)}%)`;
  const lines = [];
  if (a.calls < ENOUGH) {
    lines.push(a.calls ? `Only ${a.calls} past call(s) of this project on this machine, too few to judge the rules by.` : 'No past sessions of this project on this machine, so this goes by its files alone.');
  } else {
    lines.push(`Past sessions of this project: ${a.files} file(s)${a.cut ? ', the newest' : ''}, ${n(a.calls)} different calls, ${String(a.from).slice(0, 10)} to ${String(a.to).slice(0, 10)}. Had the rules been there:`);
    for (const [name, s] of Object.entries(a.sets)) {
      const most = Object.entries(s.stops).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([id, c]) => `${id} ${n(c)}`).join(', ');
      lines.push(`  ${name}: blocks ${share(s.block)}, asks about ${share(s.ask)}, warns about ${share(s.warn)}${most ? `. Stops most: ${most}` : ''}`);
    }
    const of = (verdict) => Object.entries(a.loud).filter(([id, r]) => r.verdict === verdict && (verdict === 'pays' || on.has(id))).sort((x, y) => y[1].calls - x[1].calls);
    const line = ([id, r]) => `  ${id} (${r.preset}): ${n(r.calls)} calls, ${r.failed} failed, where calls of that length fail about ${Math.round(r.expected)} times${on.has(id) ? '' : '. Not in the rules proposed: copy this one into "rules"'}`;
    if (of('pays').length) lines.push('', 'Warnings that point at a real trap here:', ...of('pays').map(line));
    if (of('idle').length) lines.push('', 'Warnings with no sign of use here, since the calls they match end like any others. Suggested "off":', ...of('idle').map(line));
  }

  const taste = [];
  const kept = (against, all) => (against ? `go against it, ${((100 * against) / all).toFixed(1)}%` : 'go against it: kept already, so it would only hold that');
  if (a.edits >= ENOUGH) for (const preset of ['english-only', 'no-em-dash']) taste.push(`  ${preset}: ${n(a.taste[preset])} of ${n(a.edits)} edits ${kept(a.taste[preset], a.edits)}`);
  if (a.commits && a.commits.all >= 20) taste.push(`  plain-commits: ${a.commits.against} of the last ${a.commits.all} commits ${kept(a.commits.against, a.commits.all)}`);
  if (taste.length) lines.push('', 'A matter of taste, for the owner to say. So far:', ...taste);
  return lines.join('\n');
}

module.exports = { LEVELS, LOUD, TASTE, TRAPS, assess, callsIn, historyRoot, report, sessionFiles, sessionsOf, suggest, verdictOn };
