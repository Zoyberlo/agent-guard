---
name: doctor
description: Checks whether agent-guard is running in this project, and says why if it is not. Use when no rule ever fires, after installing or updating the plugin, or when a call that should have been refused went through.
disable-model-invocation: true
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/doctor.js" *)
---

The owner asked whether the guard is live here. This is what its own check says:

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/doctor.js" --session "${CLAUDE_SESSION_ID}" || true`

Tell the owner the last line first, then every `FAIL` and `warn` with the command that fixes it. Leave
the fixes to the owner: they change settings, and the settings are theirs.
