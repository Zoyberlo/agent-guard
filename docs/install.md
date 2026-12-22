# Installing agent-guard

For someone who has not installed a Claude Code plugin before, on Windows, with the Claude Code CLI
or the Claude desktop app. Ten minutes, most of it reading.

Where this guide says what Claude Code does, it follows Claude Code's own documentation, linked at
each step. Where the documentation is silent, the guide says so.

## 1. Before you start

- **Claude Code** 2.1.139 or newer, the CLI or the desktop app. The guard's hooks start `node` without a
  shell, which older versions cannot do.
- **Node.js** 20 or newer, on the `PATH` of the terminal you start Claude Code from. The guard is a
  Node script. An old Node cannot even read it, and then nothing is checked and nothing says so. Check with `node --version`; if it is missing, install it from
  [nodejs.org](https://nodejs.org). Claude Code's
  [plugin troubleshooting page](https://code.claude.com/docs/en/plugins/troubleshooting) gives the
  same fix when a plugin needs Node.
- **Git for Windows** is recommended: the Stop hook needs `git`. The guard itself needs no shell.

## 2. Install the plugin

The repository is its own marketplace, `zoyberlo-plugins`, and the plugin in it is `agent-guard`
([installing plugins](https://code.claude.com/docs/en/plugins/install)).

**From a terminal:**

```powershell
claude plugin marketplace add Zoyberlo/agent-guard
```

```powershell
claude plugin install agent-guard@zoyberlo-plugins
```

**Inside a Claude Code session**, the same as slash commands:

```
/plugin marketplace add Zoyberlo/agent-guard
/plugin install agent-guard@zoyberlo-plugins
```

**In the desktop app**, the `+` next to the message box opens **Add plugins**, where a marketplace
can be added and the plugin installed ([desktop app](https://code.claude.com/docs/en/desktop)).
The terminal, the desktop app's local sessions and the VS Code extension on one computer read the
same settings, so a plugin installed in one is there in the others. The desktop app's
documentation says plugins are not available in its WSL and cloud sessions.

Both installs above use the `user` scope: every project on this computer gets the plugin, and does
nothing with it until the project asks (step 3). A project can instead ask for the plugin itself,
for everyone who clones it: see
[Installing where Claude Code runs](../plugins/agent-guard/README.md#installing-where-claude-code-runs).

The plugin takes effect in a new session, or after `/reload-plugins` in an open one.

## 3. Turn it on in a project

An installed plugin does nothing in a project that has no rules file. Type `/agent-guard:init` in a
session there: it looks at the project and at your past sessions in it, says which rules suit it and
why, asks, and writes the file. A project that already
has rules and a guard of its own takes `/agent-guard:migrate` instead.

Or create `.claude/agent-guard.json` by hand:

```json
{ "extends": "baseline" }
```

`baseline` blocks only what cannot be undone and has a safe alternative: a delete aimed at the root
or a home directory, a plain force push, `git reset --hard`, hand edits under `.git/`, and a few
more. It is safe to turn on without reading it first.

Add the files the plugin writes to the project's `.gitignore` (`init` does it for you):

```
.claude/agent-guard.log
.claude/agent-guard.state.json
```

## 4. See that it works

In the project, in a new session, ask Claude Code to *use its Write tool to create an empty file at
`.git/agent-guard-probe`*. `baseline` blocks any edit under `.git/` made with Edit or Write, so the
call is refused with a message that starts `BLOCKED by rule "git-internals"`. (Through the shell, a
`touch` there is not this rule's business, so name the tool.) If the file appears instead, the guard is
not running; see step 7. (If it did run without the guard, the file is harmless: delete it.)

The block is also a line in `.claude/agent-guard.log`.

## 5. Read the log

Every verdict is one line in `.claude/agent-guard.log`, separated by tabs: the time, the verdict,
the rule's id, and the path or command it was about.

| verdict | means |
| --- | --- |
| `BLOCK` | the call was refused, and the model was told why; with `reload of` and a settings file, a settings change was kept from taking effect, and the owner is told when the turn ends |
| `ASK` | the owner was asked; the log does not say what they answered |
| `WARN` | the call went through, and the model was told the rule |
| `OBSERVE` | observe mode: it would have blocked or asked, and only warned |
| `STOP` | the Stop hook found a line that breaks a rule, written past the editor |
| `BYPASS` | `AGENT_GUARD_OFF=1` let a call through that a rule matched |

## 6. Go stricter, and turn a rule off

`standard` adds the traps that quietly give a wrong result, secrets, and files only the owner
changes; `strict` also keeps git, CI and infrastructure with the owner. The
[plugin's README](../plugins/agent-guard/README.md#levels) lists what each holds.

Try a stricter level in **observe mode** first. Nothing blocks or asks; the model is warned
instead, and the log shows what would have happened:

```json
{ "extends": "standard", "mode": "observe" }
```

After a week, read the `OBSERVE` lines. A rule that fired where it should not have is turned off or
down, and the mode line goes:

```json
{ "extends": "standard", "actions": { "kill-by-name": "warn", "heredoc-escapes": "off" } }
```

`actions` sets any inherited rule to `block`, `ask`, `warn` or `off`. A rule of the project's own
with the same `id` replaces the inherited one, which is how a rule is narrowed rather than turned
off.

Change the mode and the actions yourself: in `standard`, the agent is stopped from switching the
guard off or into observe mode.

## 7. When it does not seem to work

Type `/agent-guard:doctor` in a session. It says whether the guard runs in this project, and what to
do when it does not. No such command? Then the plugin is not on here, which is the answer:
`claude plugin list` shows whether it is installed and enabled.

To look by hand:

- **Is the plugin there and enabled?** `claude plugin list`, or the Installed tab of `/plugin`.
- **Are its hooks loaded?** `/hooks` lists every hook by where it comes from. Six show as from
  agent-guard: `PreToolUse`, `PostToolUse`, `UserPromptExpansion`, `PreSkillShellCommand`,
  `ConfigChange` and `Stop`
  ([hooks guide](https://code.claude.com/docs/en/hooks-guide)).
- **Did it run?** Start Claude Code with `claude --debug`, or run `/debug` in a session (the desktop
  app included); the debug log shows each hook and its exit code.
- **Is the rules file valid JSON?** A file the guard cannot read turns every rule off, and the
  model is told to tell you.
- **Is `node` found, and new enough?** Run `node --version` in the terminal you start Claude Code
  from; it must say 20 or more.
- **A settings change you made does nothing?** If the log has `BLOCK` `guard-off-in-settings`
  `reload of …`, the guard refused to load it mid-session because it turns the guard off, and the
  turn ended with a message naming the file. It takes effect in the next session; to keep the
  guard, undo it.

Every failure inside the guard lets the call through rather than blocking the session; that is
deliberate.

## 8. Update, disable, remove

A plugin from this marketplace does not update itself unless auto-update is turned on for the
marketplace in `/plugin`. To update by hand:

```powershell
claude plugin marketplace update zoyberlo-plugins
```

```powershell
claude plugin update agent-guard@zoyberlo-plugins
```

An update arrives only when the plugin's version number changes; the new version loads in the next
session or after `/reload-plugins`. [CHANGELOG.md](../CHANGELOG.md) says what changed and what a
project has to do about it.

To switch it off for a while, `claude plugin disable agent-guard@zoyberlo-plugins` (and
`claude plugin enable` to bring it back). To remove it,
`claude plugin uninstall agent-guard@zoyberlo-plugins`. Both are also in the Installed tab of
`/plugin` ([plugins CLI reference](https://code.claude.com/docs/en/plugins/cli-reference)).
