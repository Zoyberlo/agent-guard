#!/usr/bin/env node
'use strict';

// ConfigChange hook: a settings file changed on disk during the session, and Claude Code is about
// to reload it. Edit and Write go through the guard, but a script or a shell redirect does not,
// and `disableAllHooks` takes effect from the next call. So the reload is judged as if the new file
// had been written with Write, by the project's own `guard-off-in-settings` rule and nothing else:
// a settings file holds keys and tokens legitimately, and refusing a reload over those would only
// get in the way. Exit 2 refuses the reload; the settings already loaded stay in effect until the
// session restarts. Claude Code shows nobody a refused reload, so the log is where it is seen.
//
// The rule is taken as the project resolved it: an `actions` entry that turns it off turns this
// off, and observe mode logs the reload instead of refusing it. Every failure allows the reload.

const fs = require('fs');
const path = require('path');
const { actionOf, findConfig, matchRules, modeOf, resolve } = require('./rules');

const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const RULE = 'guard-off-in-settings';
// Policy settings cannot be refused, and skills are not settings.
const SOURCES = ['user_settings', 'project_settings', 'local_settings'];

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
  const rule = rules.find((r) => r.id === RULE);
  if (!rule || actionOf(rule) === 'warn' || process.env.AGENT_GUARD_OFF === '1') return;

  const content = fs.readFileSync(payload.file_path, 'utf8');
  const probe = { tool_name: 'Write', tool_input: { file_path: payload.file_path, content } };
  if (!matchRules([rule], probe, projectDir).hits.length) return;

  const subject = `reload of ${payload.file_path}`;
  if (modeOf(found.config).mode === 'observe') {
    log('OBSERVE', subject);
    return;
  }
  log('BLOCK', subject);
  process.stderr.write(`BLOCKED by rule "${RULE}": the settings reload was refused. ${rule.message}\n`);
  process.exit(2);
}

try {
  main();
} catch {
  // A file that cannot be read or parsed is not a reason to refuse the owner's settings.
}
