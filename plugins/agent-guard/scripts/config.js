#!/usr/bin/env node
'use strict';

// ConfigChange hook: a settings file changed on disk during the session, and Claude Code is about
// to reload it. Edit and Write go through the guard, but a script or a shell redirect does not,
// and `disableAllHooks` takes effect from the next call. So the reload is judged as if the new file
// had been written with Write, by the project's own `guard-off-in-settings` rule and nothing else:
// a settings file holds keys and tokens legitimately, and refusing a reload over those would only
// get in the way. Exit 2 refuses the reload; the settings already loaded stay in effect until the
// session restarts.
//
// Claude Code shows a refused reload to nobody, and the file keeps the change for the next session
// to load. So each refusal is also noted for the session, and the Stop hook tells the owner at the
// end of the turn, if the file still has it (see reloadNotice).
//
// The rule is taken as the project resolved it: an `actions` entry that turns it off turns this
// off, and observe mode logs the reload instead of refusing it. Every failure allows the reload.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { actionOf, findConfig, matchRules, modeOf, resolve } = require('./rules');

const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const RULE = 'guard-off-in-settings';
// Policy settings cannot be refused, and skills are not settings.
const SOURCES = ['user_settings', 'project_settings', 'local_settings'];

// The rule that judges a reload, as the project resolved it, or null when it would refuse nothing.
function refusingRule(rules) {
  const rule = rules.find((r) => r.id === RULE);
  return rule && actionOf(rule) !== 'warn' ? rule : null;
}

// Whether the file, as it is on disk now, would be refused. A file that is gone or unreadable is not.
function turnsGuardOff(rule, file) {
  let content;
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch {
    return false;
  }
  const probe = { tool_name: 'Write', tool_input: { file_path: file, content } };
  return matchRules([rule], probe, projectDir).hits.length > 0;
}

// --- refusals noted for the Stop hook, one file per session ---------------------------------------

const notesFile = (sessionId) =>
  path.join(os.tmpdir(), `agent-guard-reloads-${String(sessionId || 'none').replace(/[^\w-]/g, '')}.json`);

function readReloads(sessionId) {
  try {
    const list = JSON.parse(fs.readFileSync(notesFile(sessionId), 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function noteReload(sessionId, file, verdict) {
  const list = readReloads(sessionId);
  if (list.some((r) => r.file === file && r.verdict === verdict)) return;
  try {
    fs.writeFileSync(notesFile(sessionId), JSON.stringify([...list, { file, verdict }]));
  } catch {
    // The log line still records it.
  }
}

function clearReloads(sessionId) {
  try {
    fs.unlinkSync(notesFile(sessionId));
  } catch {
    // Nothing was noted, or it is already gone.
  }
}

// What the owner reads at the end of the turn, for the noted reloads whose file still turns the
// guard off; null when none does.
function reloadNotice(rules, sessionId) {
  const rule = refusingRule(rules);
  const standing = rule ? readReloads(sessionId).filter((r) => turnsGuardOff(rule, r.file)) : [];
  if (!standing.length) return null;
  const files = (verdict) => standing.filter((r) => r.verdict === verdict).map((r) => `  ${r.file}`);
  const parts = [];
  if (files('BLOCK').length) {
    parts.push([
      `agent-guard refused to load a settings change, because it turns the guard off [${RULE}]:`,
      ...files('BLOCK'),
      'This session keeps the settings it had. The change is still in the file, so the next session',
      'loads it. If you did not make it, undo it there; if you did, it takes effect in a new session.',
    ].join('\n'));
  }
  if (files('OBSERVE').length) {
    parts.push([
      `agent-guard (observe mode) let a settings change load that turns the guard off [${RULE}]:`,
      ...files('OBSERVE'),
      'Enforcing, it would have refused the reload.',
    ].join('\n'));
  }
  return parts.join('\n\n');
}

// --- the hook ------------------------------------------------------------------------------------

function log(verdict, subject) {
  try {
    const line = [new Date().toISOString(), verdict, RULE, subject.replace(/\s+/g, ' ').slice(0, 300)];
    fs.appendFileSync(path.join(projectDir, '.claude', 'agent-guard.log'), line.join('\t') + '\n');
  } catch {
    // Logging never affects the verdict.
  }
}

function main() {
  const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (!SOURCES.includes(payload.source) || typeof payload.file_path !== 'string') return;

  const found = findConfig(projectDir, process.env.AGENT_GUARD_RULES);
  if (!found || found.error) return;
  const { rules } = resolve(found.config, { label: path.basename(found.file) });
  const rule = refusingRule(rules);
  if (!rule || process.env.AGENT_GUARD_OFF === '1') return;
  if (!turnsGuardOff(rule, payload.file_path)) return;

  const subject = `reload of ${payload.file_path}`;
  if (modeOf(found.config).mode === 'observe') {
    log('OBSERVE', subject);
    noteReload(payload.session_id, payload.file_path, 'OBSERVE');
    return;
  }
  log('BLOCK', subject);
  noteReload(payload.session_id, payload.file_path, 'BLOCK');
  process.stderr.write(`BLOCKED by rule "${RULE}": the settings reload was refused. ${rule.message}\n`);
  process.exit(2);
}

if (require.main === module) {
  try {
    main();
  } catch {
    // A file that cannot be read or parsed is not a reason to refuse the owner's settings.
  }
}

module.exports = { clearReloads, readReloads, reloadNotice };
