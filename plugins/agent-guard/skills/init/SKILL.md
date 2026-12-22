---
name: init
description: Starts an agent-guard rules file for this project. Use when the project has none and the owner wants the guard to enforce rules here.
disable-model-invocation: true
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/init.js" *) Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/check.js" *)
---

The owner wants this project guarded. What there is to choose from, what the project itself suggests,
and what its past sessions on this machine say of the rules:

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/init.js" || true`

1. If it says that a rules file is already there, tell the owner that and end your turn. Do not edit
   the file.
2. Tell the owner in a few plain sentences what suits this project and why, with the numbers that show
   it: what each level would have stopped, which warnings point at a real trap here, which show no sign
   of use. With no past sessions, say that the advice rests on the files alone. Count the matters of
   taste as theirs: name one only where the numbers say something, such as a habit already kept.
3. Ask for a level, add-ons and rules to turn off in one question. Recommend `standard` with what is
   suggested, without the warnings suggested "off", and observe mode first when the project is in daily
   use: the rules then warn and refuse nothing.
4. Write the file with the owner's choice (the script also puts the guard's log and state in
   .gitignore):
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/init.js" --level <level> --add <a,b> --write`, plus
   `--off <rule,rule>` and `--observe` if they want them.
5. Tell them the rules hold from the next call on, that the log is `.claude/agent-guard.log`, and
   that `/agent-guard:doctor` says whether the guard is live.
