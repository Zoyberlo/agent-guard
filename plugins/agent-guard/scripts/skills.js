#!/usr/bin/env node
'use strict';

// Which skills a conversation has loaded, for rules with `requiresSkill`: such a rule holds a call
// back until the skill it names has been loaded here.
//
// As a hook this script only writes down what was loaded. A skill arrives two ways, and each has
// its own event: the model calls the Skill tool (PostToolUse), or the owner types /name, which
// never touches that tool (UserPromptExpansion). A subagent has a context of its own under the same
// session_id, so what it loaded is kept apart by its agent_id. /clear starts a new session_id, and
// the record with it; compaction keeps both, and Claude Code puts loaded skills back after it.
//
// guard.js asks the other half: is this skill loaded, and if not, can it be? A rule that names a
// skill nobody can load would refuse every call it matches for good, so it is reported and skipped,
// the way a rule with a broken regex is.
//
// Nothing here blocks. A skill that could not be written down is asked for once more, and loading
// it again costs a line.

const fs = require('fs');
const os = require('os');
const path = require('path');

const MAIN = 'main';
const bare = (name) => String(name || '').trim().replace(/^\//, '');

// --- the record: one file per session, one line per skill -----------------------------------------
// Appended, never rewritten: two skills loaded in one message run this hook twice at once, and a
// file read, changed and written back would lose one of them.

const recordFile = (sessionId) =>
  path.join(os.tmpdir(), `agent-guard-skills-${String(sessionId).replace(/[^\w-]/g, '')}.log`);

function note(sessionId, agentId, names) {
  if (!sessionId) return;
  const lines = [...new Set(names.map(bare).filter(Boolean))].map((name) => `${agentId || MAIN}\t${name}\n`);
  if (lines.length) fs.appendFileSync(recordFile(sessionId), lines.join(''));
}

function loaded(sessionId, agentId) {
  if (!sessionId) return new Set();
  try {
    const who = agentId || MAIN;
    const lines = fs.readFileSync(recordFile(sessionId), 'utf8').split('\n').map((line) => line.split('\t'));
    return new Set(lines.filter(([agent, name]) => agent === who && name).map(([, name]) => name));
  } catch {
    return new Set();
  }
}

function forget(sessionId) {
  try {
    fs.unlinkSync(recordFile(sessionId));
  } catch {
    // Nothing was loaded.
  }
}

// --- skills and agents on disk --------------------------------------------------------------------

const userDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');

// Every .claude that can hold a skill for this call: the user's, the project's and those above it,
// and those above the file being edited, since a monorepo's packages carry their own.
function claudeDirs(projectDir, filePath) {
  const dirs = [];
  for (const start of [projectDir, filePath && path.dirname(filePath)].filter(Boolean)) {
    for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
      dirs.push(path.join(dir, '.claude'));
      if (path.dirname(dir) === dir) break;
    }
  }
  return [...new Set([...dirs, userDir()])];
}

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// The YAML block at the top of a skill or an agent, as text. Only a few plain keys are looked for
// in it, so no YAML parser is needed. Claude Code takes yes, on and 1 for true, in any case.
const frontmatter = (text) => (/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text) || [])[1] || '';

function findSkill(name, projectDir, filePath) {
  for (const dir of claudeDirs(projectDir, filePath)) {
    const text = read(path.join(dir, 'skills', name, 'SKILL.md')) ?? read(path.join(dir, 'commands', `${name}.md`));
    if (text === null) continue;
    const head = frontmatter(text);
    return {
      byHand: /^disable-model-invocation:\s*["']?(?:true|yes|on|1)\b/im.test(head),
      forked: /^context:\s*["']?fork\b/m.test(head),
    };
  }
  return null;
}

// The skills an agent is started with (`skills:` in its file). They are in its context from the
// first turn, no hook hears of them, and the agent may not even have the Skill tool.
function preloaded(agentType, projectDir) {
  if (!agentType) return [];
  for (const dir of claudeDirs(projectDir).map((d) => path.join(d, 'agents'))) {
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
    } catch {
      continue;
    }
    for (const file of files) {
      const head = frontmatter(read(path.join(dir, file)) || '');
      const name = (/^name:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(head) || [])[1] || file.slice(0, -3);
      if (name !== agentType) continue;
      const list = /^skills:[ \t]*(.*(?:\r?\n[ \t]*-[ \t]+.*)*)/m.exec(head);
      return list ? list[1].split(/[\r\n,[\]]+/).map((s) => s.replace(/^\s*-\s+/, '').replace(/["']/g, '').trim()).filter(Boolean) : [];
    }
  }
  return [];
}

// --- what guard.js asks ---------------------------------------------------------------------------

// Why this skill can never satisfy a rule, or null when it can. A name with a colon belongs to a
// plugin or a nested folder, and where a plugin lives is Claude Code's business, so it is trusted.
function impossible(name, projectDir, filePath) {
  if (name.includes(':')) return null;
  const skill = findSkill(name, projectDir, filePath);
  if (!skill) return `requires the skill "${name}", and there is no .claude/skills/${name}/SKILL.md in the project or the user's own folder`;
  if (skill.forked) return `requires the skill "${name}", which runs in a fork (context: fork), so its text never reaches the conversation`;
  return null;
}

// One call's view of its skills. need(name) says nothing when the skill is loaded, { how } when it
// is not and what to do about it, and { problem } when nothing could be done.
function forCall(payload, projectDir) {
  const has = loaded(payload.session_id, payload.agent_id);
  // A skill's own shell commands run while it is loading, before anything is written down.
  if (payload.command_name) has.add(bare(payload.command_name));
  let preload = null;
  return (required, filePath) => {
    if (typeof required !== 'string' || !bare(required)) {
      return { problem: `has a "requiresSkill" that is not a skill's name (${JSON.stringify(required)})` };
    }
    const name = bare(required);
    if (has.has(name)) return null;
    if (preload === null) preload = payload.agent_id ? preloaded(payload.agent_type, projectDir) : [];
    if (preload.includes(name)) return null;
    const problem = impossible(name, projectDir, filePath);
    if (problem) return { problem };
    const skill = findSkill(name, projectDir, filePath);
    return {
      how: skill && skill.byHand
        ? `Only the owner can load the skill "${name}": ask them to type /${name}, then make this call again.`
        : `Load the skill "${name}" first: call the Skill tool with skill "${name}", follow what it says, then make this call again.`,
    };
  };
}

// --- the hook -------------------------------------------------------------------------------------

function main() {
  const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
  let names = [];
  if (payload.hook_event_name === 'UserPromptExpansion') {
    if (payload.expansion_type === 'slash_command') names = [payload.command_name];
  } else if (payload.tool_name === 'Skill') {
    const result = payload.tool_response || {};
    // A forked skill hands back its answer; its text stays in the fork.
    if (result.success !== false && result.status !== 'forked') names = [(payload.tool_input || {}).skill, result.commandName];
  }
  if (!names.some(Boolean)) return;

  // Written down only where a rule will ask.
  const { findConfig, resolve } = require('./rules');
  const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const found = findConfig(projectDir, process.env.AGENT_GUARD_RULES);
  if (!found || found.error || !resolve(found.config).rules.some((rule) => rule.requiresSkill)) return;
  note(payload.session_id, payload.agent_id, names);
}

if (require.main === module) {
  try {
    main();
  } catch {
    // The rule asks for the skill again.
  }
}

module.exports = { forCall, forget, impossible, note };
