# Roadmap

Where agent-guard is going, and why. Written 2026-12-20, at version 0.3.0.

## Decisions that shape everything below

- **Claude Code only.** One hook protocol, done properly. No export to Codex or Gemini CLI rules,
  and no attempt to normalise other agents' hook payloads.
- **Public from the first day.** It is built for the owner's projects, and it is handed to other
  people as it is. So the rules format is a contract: a rule id, a field or a preset name does not
  change or disappear without a changelog entry and a migration note.
- **Windows first.** Claude Code on Windows (the CLI and the desktop app), with projects on a local
  drive or on a WSL share. Claude Code inside WSL, in the cloud and in CI is supported when someone
  needs it, not before.
- **No runtime dependencies.** Node and nothing else, unless the parser trial below proves a
  vendored parser is worth it.
- **Fail open.** A guard that crashes or cannot read its rules lets the call through and says so.
  Claude Code's `onFailure: "block"` is not used: a broken guard would then block every call.
- **Every rule earns its place.** It names something that went wrong, it says what to do instead,
  and it has cases for what it must stop and what it must leave alone.

## 0.4: close the holes, then add rules

### The engine sees every way in

| gap | what happens today | fix |
|---|---|---|
| `Monitor` runs shell commands | a command sent through `Monitor` passes every shell rule | add `Monitor` to the matcher and treat its `command` as a shell command |
| `NotebookEdit` names its file `notebook_path` | path rules never see a notebook edit | add it to the matcher; read `notebook_path` as the path and `new_source` as the content |
| `PreSkillShellCommand` | shell commands that skills inject are not checked | register the guard for it once its input is confirmed on a live session |
| `disableAllHooks` in a project's settings | takes effect mid-session; `standard` only warns | block it, and `claude plugin disable` or `uninstall` of agent-guard |
| settings reloads | an edit made by a script slips past the Edit rule | a `ConfigChange` hook that refuses a reload turning the guard off, if its input allows it |

### What block and ask mean in each permission mode

Checked against the docs on 2026-12-20:

| mode | block | ask |
|---|---|---|
| default, acceptEdits | blocks | prompts |
| auto | blocks | prompts the user; it does not go to the classifier |
| dontAsk | blocks | denied, since nobody is asked |
| bypassPermissions | not stated; deny rules hold in every mode, so it very likely blocks | **not documented** |

So before 0.4 ships: run both on a live session in bypassPermissions. If an ask is waved through
there, the guard reads `permission_mode` from the hook input (if it is there) and turns an ask into
a block in that mode, so a rule about secrets or publishing still holds for people who skip prompts.
Whatever the result, the README says it.

### Rules

Each comes from a published incident or from the research of 2026-12-20, and none of them is
covered today.

| rule | stops | level |
|---|---|---|
| `rm` on `"$VAR/…"` | a delete that becomes `/` when the variable is empty; `"${VAR:?}/"` passes | baseline, block |
| `rm` on home, root or `"$VAR/"` written into a script or a `trap` | the delete the agent writes now and runs later | baseline, block; re-checked at Stop |
| a directory named `~` | the `rm -rf ~` that a later glob turns it into | baseline, block |
| infrastructure teardown | `terraform destroy`, `kubectl delete ns`, `railway volume delete`, `aws s3 rb`, `gcloud … delete`, `az group delete` | standard ask, strict block |
| SQL that drops data, run from the shell | `DROP`, `TRUNCATE`, `DELETE` without `WHERE` through `psql`, `mysql`, `sqlite3`; `drizzle-kit push --force` | standard, joins `database-wipe` |
| skipping the project's git hooks | `--no-verify`, `git commit -n`, `HUSKY=0`, `SKIP=` | standard, block |
| GitHub CLI that cannot be undone | `gh repo delete` blocks; `gh release delete` and `gh pr merge` ask | standard |
| tests switched off | `pytest.mark.skip`, `xfail`, `.only`, `fdescribe`, deleting a test file | standard, warn |
| secrets sent out | `curl -d @.env`, uploads of key and credential files | standard, block |
| more secret formats | `secret-in-content` knows 7 formats; add the prefixed ones from gitleaks' default config (MIT, notice kept): `sk-ant-`, `sk-proj-`, `AIza`, `rk_live_`, `npm_`, `pypi-`, `gho_`/`ghs_`/`ghu_`/`ghr_`, `SG.`, Slack webhooks, Telegram bot tokens. Prefixes only: entropy scoring is for scanners, not for a guard that must not cry wolf. | standard, block |
| deletes inside inline code | `python -c` with `rmtree`, `node -e` with `rmSync` on home or root | standard, warn |

### Rolling a level out

- **Observe mode.** `"mode": "observe"` in `agent-guard.json` turns every block and ask into a
  warning and logs it as `OBSERVE`, so `strict` can run on a project for a week before it bites.
- **`CHANGELOG.md`**, starting from 0.1.0, rebuilt from the history.
- **An install guide for someone who is not the owner**: Windows, the desktop app, a first
  `agent-guard.json`, how to read the log, how to turn a rule off.

## 0.5: accuracy

- **Parser trial.** On a branch, vendor a pure-JS bash parser (unbash is the first candidate) and
  match shell rules against each simple command instead of the raw line. A command that cannot be
  parsed asks rather than passes. It is adopted only if all of these hold: every preset case still
  passes, the false positives it was meant to remove are gone, no rule is `SLOW`, a guarded call
  stays under 50 ms, the licence is MIT-compatible and the vendored code is under 200 KB.
  PowerShell keeps its regexes either way; no parser for it runs in Node.
- **`doctor`.** A command that answers "is the guard live here?": the plugin enabled in this
  installation, no `disableAllHooks` in any settings scope, the hooks registered, Node new enough.
  The failure it exists for is the same as `check.js`'s: a guard that is not running looks exactly
  like a guard with nothing to say.
- **A JSON schema for `agent-guard.json`**, so an editor flags a mistyped field before the guard
  quietly ignores it.
- **`init` and `migrate`.** `init` writes a first `agent-guard.json` for a project from a level and
  the add-ons it asks about. `migrate` reads a project's existing rules and cases, says which rules
  a preset already holds, writes the `extends` version, keeps what is the project's own, and lists
  what it could not map. Built for the procedure below.

## Bringing a project onto the plugin

The rules in the presets came from projects that each carry their own copy of `guard.js`, and those
copies have drifted apart. Once agent-guard has what a project needs, that project moves onto the
plugin, one project at a time:

1. Install the plugin for the project.
2. Sort its rules. One a preset already holds goes, in favour of `extends`. One the project
   narrowed or reworded stays under the same id, which replaces the preset's in place. One that
   only makes sense there stays in `rules`.
3. Remove the project's own hook wiring and its copy of `guard.js`. Left in place, both run, and
   every call is checked twice by two engines that disagree.
4. Keep its cases beside the config and run `check.js`: every old case passes, against the new
   set, before the old engine goes.
5. Optionally a week in observe mode, if the move changed what blocks.

## 1.0: a format people can rely on

The rules format, the preset names and the rule ids are frozen; a change after this is a major
version. Needs: the schema, the changelog, a migration note for every rename since 0.1, and a
few weeks of the presets running on real projects without a rule being reworded.

## When someone needs it

- **Claude Code inside WSL**: an install guide; the plugin is installed per installation.
- **Cloud sessions** (claude.ai/code) load no local plugins: a vendored copy of the engine under
  `.claude/` with its hooks in the committed `.claude/settings.json`.
- **Managed settings** for a team: `enabledPlugins` plus `allowManagedHooksOnly`, one file per OS.
- **CI scan mode**: the Stop hook's re-check run over a pull request's diff.
- **State between calls**: "read a secret, then opened the network", and a cap on subagents.

## Not doing

| idea | why not |
|---|---|
| Rules for Codex, Gemini CLI, Cursor | Claude Code only, above. |
| `onFailure: "block"` | Fail open, above. |
| Static ReDoS analysis (recheck, redos-detector) | A dependency; `check.js` already times every pattern and fails a slow one. |
| `match` / `not_match` inside each rule | The `*.cases.json` files do the same job, and CI runs them through the real engine. |
| Case-insensitive path guard | Too narrow for what it costs. |

## Prior art worth reading

- [karanb192/claude-code-hooks](https://github.com/karanb192/claude-code-hooks) (MIT): safety
  levels, a protect-tests hook, a config guard that treats creating a protected file as changing it.
- [destructive_command_guard](https://github.com/Dicklesworthstone/destructive_command_guard)
  (MIT): rule packs for databases, Kubernetes and clouds; heredoc and inline-script scanning.
- [Codex rules](https://developers.openai.com/codex/exec-policy) and the
  [Gemini CLI policy engine](https://geminicli.com/docs/reference/policy-engine/): when several
  rules match, the strictest decision wins, as it does here.

A pattern borrowed from an MIT project keeps its copyright notice.
