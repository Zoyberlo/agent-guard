---
name: init
description: Starts an agent-guard rules file for this project. Use when the project has none and the owner wants the guard to enforce rules here.
disable-model-invocation: true
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/init.js" *) Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/check.js" *)
---

The owner wants this project guarded. What there is to choose from, and what the project itself
suggests:

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/init.js" || true`

1. If a rules file is already there, say so and stop; `/agent-guard:migrate` is for a file with rules
   of the project's own.
2. Ask the owner for a level and add-ons in one question. Recommend `standard` with what is suggested,
   and observe mode first when the project is in daily use: the rules then warn and refuse nothing.
3. Write the file with the owner's choice (the script also puts the guard's log and state in
   .gitignore):
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/init.js" --level <level> --add <a,b> --write`, plus
   `--observe` if they want it.
4. Tell them the rules hold from the next call on, that the log is `.claude/agent-guard.log`, and
   that `/agent-guard:doctor` says whether the guard is live.
