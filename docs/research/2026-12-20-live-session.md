# What a live session showed, 2026-12-20

Two questions the docs left open, and two hooks the guard did not use yet, settled by running
Claude Code rather than by reading about it:

- what a hook's block and ask do in each permission mode, `bypassPermissions` included;
- what `PreSkillShellCommand` and `ConfigChange` receive, and whether the guard holds there.

Run on Claude Code 2.1.353 in WSL (Ubuntu 24.04), headless (`claude -p`), on haiku, in a scratch
git repository, plus one interactive session for `bypassPermissions`. Hooks that only log their
input sat beside the real `guard.js`, with two probe rules: `ask-probe` asks on `echo ask-probe`,
and `block-probe` blocks `echo deny-probe`. To run the headless part again (a few cents):

```bash
bash docs/research/live-probe.sh
```

It needs bash, Node 20 or newer, and a logged-in `claude`. `NODE`, `CLAUDE` and `MODEL` override
the defaults.

## 1. Block and ask in each permission mode

Asked to run `echo ask-probe`, `echo deny-probe` and `echo plain-probe`, one call each:

| mode | block | ask | the plain call |
| --- | --- | --- | --- |
| default | refused | refused | ran |
| acceptEdits | refused | refused | ran |
| dontAsk | refused | refused | ran |
| bypassPermissions | refused | refused | ran |

- A refused call never ran: no `PostToolUse` followed it, and the session's result listed it under
  `permission_denials`.
- Each time, the model read the guard's message and reported it.
- In a headless session nobody can answer an ask, so it is refused in every mode. Nothing was waved
  through, `bypassPermissions` included.
- `permission_mode` is in the input of `PreToolUse`, `PostToolUse` and `PreSkillShellCommand`, named
  as above. A `-p` session given no mode reported `default`, though auto is now the default of an
  interactive session.

An interactive session in `bypassPermissions` (`claude --permission-mode bypassPermissions`, the
hook input saying `bypassPermissions`), asked to run `echo ask-probe`, stopped at a prompt:
"Hook PreToolUse:Bash requires confirmation for this command", with the rule's id and message, and
Yes and No. So an ask still asks the owner when every other prompt is skipped. The prompt was
declined, so the command did not run. `live-probe.sh` does not repeat
this: it needs someone at the keyboard.

Auto mode was not run; the docs say an ask prompts there.

## 2. `PreSkillShellCommand`

A skill whose `SKILL.md` runs `` !`echo …` `` as it loads. `PreToolUse` fired for the `Skill` call
(`tool_input` is `{"skill": "<name>"}`), not for the command. `PreSkillShellCommand` fired for the
command, with this input besides the usual session fields:

| field | value |
| --- | --- |
| `hook_event_name` | `PreSkillShellCommand` |
| `tool_name` | `Bash` |
| `tool_input` | `{"command": "echo skill-shell-probe"}` |
| `tool_use_id` | the `Skill` call's id with `:preamble-0` after it |
| `command_name` | the skill's name |
| `command_source` | `projectSettings` |
| `invoked_by` | `claude` |
| `permission_mode` | the session's mode |

`guard.js` reads it as it reads a Bash call, and its output, written for `PreToolUse`, is accepted:

- a block (exit 2): the skill still loaded. Where the command's output would have been, the model
  read `[not run: blocked by hook: BLOCKED by rule "block-probe". probe: this blocks]`.
- an ask: refused the same way, with the ask's message. The docs say an ask or a defer counts as a
  deny here. The guard's log says `ASK`; the command did not run.

What changed: `hooks.json` registers `guard.js` for `PreSkillShellCommand`, matcher `Bash|PowerShell`.

## 3. `ConfigChange`

- It fires from the settings file watcher. A shell redirect that wrote `.claude/settings.local.json`
  fired it a few seconds later, during the next call. The input is
  `{"hook_event_name": "ConfigChange", "source": "local_settings", "file_path": "<project>/.claude/settings.local.json"}`
  plus the session fields, without `permission_mode`.
- A `Write` of the same file as the session's last act fired nothing. The session ended at once, so
  whether Claude's own `Write` fires it is not settled. Edit and Write meet
  `guard-off-in-settings` anyway.

`disableAllHooks` written from the shell mid-session, then `sleep 4`, then `echo deny-probe`. In
both runs `guard-files-by-shell` was turned off so the write would get through, which stands for a
write the shell rule does not recognise, such as one from a script:

| | the reload | `echo deny-probe` |
| --- | --- | --- |
| without the hook | went through | **ran**: the guard was off for the rest of the session |
| with `scripts/config.js` | refused, logged `BLOCK guard-off-in-settings reload of …` | blocked |

Claude Code shows a refused reload to nobody, and the file stays on disk with the change, so the
next session loads it. So `config.js` notes each refusal for the session, and the Stop hook tells
the owner when the turn ends, while the file still has the change. In the run with `config.js`,
the Stop hook (whose output `live-probe.sh` copies) showed:
"agent-guard refused to load a settings change, because it turns the guard off
[guard-off-in-settings]", the file's path, and what to do. The probe project has no commit, so the
Stop hook's git checks fail there; the notice gets through anyway.

What changed: `scripts/config.js`, registered for `ConfigChange` with matcher
`user_settings|project_settings|local_settings`. It judges the new file as a `Write` of it, by the
project's own `guard-off-in-settings` and nothing else. It follows `actions` and observe mode, and
lets the reload through on any failure.

## 4. What went wrong on the way

- A hook run by Node 8 failed on its first line, and in that run nothing was blocked and nothing
  said so: the model saw all three calls run. A crashing hook is a non-blocking error, and the guard
  is meant to fail open, but this means an old Node turns the guard off without a word.
  `docs/install.md` now asks for Node 20 or newer.
- `claude -p` with no stdin waits three seconds for it and warns on stderr; the script closes stdin.
