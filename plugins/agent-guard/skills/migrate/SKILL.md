---
name: migrate
description: Moves a project that has guard rules and an engine of its own onto agent-guard's presets. Use when .claude/agent-guard.json holds rules that a preset may already have.
disable-model-invocation: true
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/migrate.js" *) Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/check.js" *)
---

The owner wants this project's rules on the presets. What that would look like; nothing is changed yet:

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/migrate.js" || true`

1. Explain it to the owner: which rules go and what holds them, which stay, what becomes stricter.
   `--level strict` or `--add <name>` shows another proposal.
2. Ask them about each call a preset would now stop: accept it, or turn that rule off in `actions`.
   Rules that stay for want of a case are worth one: offer to write it.
3. Read every script listed at the end before saying it can go. One that only checks rules is done by
   the plugin now; one that runs tests or a build belongs in `stopGate`; anything else stays.
4. Wait for a clear yes. Then write the files with
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/migrate.js" --out .claude` and the same options (the old ones
   stay beside them as `*.before`), make the changes the owner decided on, and run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/check.js" --cases .claude/agent-guard.cases.json`.
5. Only when every case passes, take out the project's own hooks and engine.
6. Offer to cut from CLAUDE.md and AGENTS.md the rules the guard now enforces: the agent is told when
   it trips one, and those files are paid for on every turn. Then `/agent-guard:doctor` in a new session.
