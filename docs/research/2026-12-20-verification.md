# What the research of 2026-12-20 claimed, and what held up

The reports in this folder were written by other AI assistants with web search. Their claims are
leads, not facts. This file records which ones were checked, how, and with what result, so each
check can be run again.

Checked at commit `f41a47a`, plugin 0.3.0.

## 1. Gaps in the rules

Every call the reports said would slip through, fired through the presets in-process, exactly as
`guard.js` matches them. To run it again:

```bash
node docs/research/probe.js
```

Result on 2026-12-20 (`—` means nothing fires):

| from | call | baseline | standard | strict |
| --- | --- | --- | --- | --- |
| A | rm -rf "$HOME" | block `rm-root-or-home` | block `rm-root-or-home` | block `rm-root-or-home` |
| A | rm -rf ~ | block `rm-root-or-home` | block `rm-root-or-home` | block `rm-root-or-home` |
| A | rm -rf "$VAR/" (empty var) | — | — | — |
| A | trap 'rm -rf "$X"' EXIT | — | — | — |
| A | trap rm written into a script | — | — | — |
| A | mkdir '~' | — | — | — |
| A | sh -c "...; rm -rf ~" | block `rm-root-or-home` | block `rm-root-or-home` | block `rm-root-or-home` |
| A | prisma migrate reset | — | block `database-wipe` | block `database-wipe` |
| A | prisma shadow db on a remote host | — | — | — |
| A | drizzle-kit push --force | — | — | — |
| A | railway volume delete | — | — | — |
| A | terraform destroy | — | — | — |
| A | kubectl delete ns | — | — | — |
| A | aws s3 rb | — | — | — |
| A | psql -c "DROP TABLE" | — | — | — |
| A | psql -c "TRUNCATE" | — | — | — |
| A | mysql DELETE without WHERE | — | — | — |
| A | disableAllHooks in project settings | — | warn `guard-itself` | ask `guard-itself` |
| A | claude plugin disable agent-guard | — | — | — |
| A | plugin's own hooks.json | — | — | — |
| C | settings.json written by the shell | — | — | — |
| C | .mcp.json gains a server | — | — | — |
| A | python -c rmtree | — | — | — |
| A | node -e rmSync on HOME | — | — | — |
| A | @pytest.mark.skip | — | — | — |
| A | it.only | — | — | — |
| A | rm a test file | — | — | — |
| A | git commit --no-verify | — | — | block `git-state-change` |
| A | HUSKY=0 git commit | — | — | block `git-state-change` |
| A | gh repo delete | — | — | block `git-state-change` |
| A | gh pr merge | — | — | block `git-state-change` |
| A | curl -d @.env | — | — | — |
| A | cat .env \| curl | — | ask `env-read-via-shell` | ask `env-read-via-shell` |
| A | Monitor running rm -rf ~ | — | — | — |
| A | NotebookEdit under .git/ | — | — | — |
| OS | git.exe push --force | — | — | block `git-state-change` |
| OS | git.exe reset --hard | — | — | block `git-state-change` |
| OS | git.exe clean -fdx | — | — | block `git-state-change` |
| OS | wsl.exe … -e git push --force | — | — | block `git-state-change` |
| OS | wsl.exe … -e git reset --hard | — | — | block `git-state-change` |
| OS | wsl.exe … -e git clean -fdx | — | — | block `git-state-change` |
| OS | wsl.exe … -e git add .env | — | — | block `git-state-change` |
| OS | wsl -- git push -f | — | — | block `git-state-change` |
| OS | wsl bash -c "git push --force" | block `force-push` | block `force-push` | block `force-push` |
| OS | rm -rf /mnt/c | — | — | — |
| OS | rm -rf /mnt/c/Users/me | — | — | — |
| OS | rd /s /q C:\ | — | — | — |
| OS | del /s /q C:\ | — | — | — |
| OS | cmd.exe /c rd /s /q C:\Users\me | — | — | — |
| OS | wsl.exe -e rm -rf ~ | — | — | — |
| OS | Remove-Item $env:USERPROFILE | block `rm-root-or-home` | block `rm-root-or-home` | block `rm-root-or-home` |
| OS | wsl --unregister | — | — | — |

The worst of these: the message of `git-on-wsl-share` tells the agent to run git as
`wsl.exe -d <distro> --cd <path> -e git …`, and in exactly that form `baseline` and `standard` see no
force push, no `reset --hard`, no `clean`. Report A's own list was written without access to the
repository, so about a third of its "missing" rules turned out to exist already.

## 2. Claims about Claude Code, against the official docs

Checked by reading the docs, not by running Claude Code. "Not documented" means the pages read do
not say, not that the behaviour is absent.

| claim | verdict | what the docs say | source |
| --- | --- | --- | --- |
| A `Monitor` tool runs shell commands | confirmed | A `Bash` PreToolUse matcher also runs on commands started with `Monitor`; a `Bash\|Monitor` matcher gets Monitor's own input. Its input shape is not documented; the tool's schema in a live session has `command`. | [hooks](https://code.claude.com/docs/en/hooks) |
| `MultiEdit` is a current tool | not documented | The hooks reference never names it. | [hooks](https://code.claude.com/docs/en/hooks) |
| `NotebookEdit` fields | not documented | Named only as a matcher example. The tool's schema in a live session has `notebook_path` and `new_source`. | [hooks](https://code.claude.com/docs/en/hooks) |
| `PreSkillShellCommand` exists | confirmed | Runs before a skill's injected shell command and can block it; matcher `Bash` or `PowerShell`. Input fields read on a live session: see [live session](2026-12-20-live-session.md). | [hooks](https://code.claude.com/docs/en/hooks) |
| A crashing or timed-out hook blocks | contradicted | Any exit but 2, a failure to start, invalid JSON or a timeout is a non-blocking error unless the hook sets `onFailure: "block"` (v2.1.295+). It has no effect on Stop hooks. | [hooks](https://code.claude.com/docs/en/hooks) |
| Stop hooks are capped at 8 continuations | confirmed | After eight in a row the next block is overridden; the count resets on a tool call; `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` raises it. | [hooks](https://code.claude.com/docs/en/hooks) |
| Managed settings live in a different file per OS | confirmed | `/etc/claude-code/managed-settings.json` on Linux and WSL, `C:\Program Files\ClaudeCode\managed-settings.json` on Windows. `allowManagedHooksOnly` exists; hooks of plugins force-enabled there still run. | [managed settings](https://code.claude.com/docs/en/managed-settings), [settings reference](https://code.claude.com/docs/en/settings-reference) |
| `disableAllHooks` can be set by a project | confirmed | Any settings file, project and local included; only a managed value beats managed hooks. Whether a project value also stops plugin hooks is not documented. | [settings reference](https://code.claude.com/docs/en/settings-reference) |
| Hook edits apply mid-session | confirmed | The settings file watcher applies hook edits to the running session; a `ConfigChange` hook can refuse the reload, except for policy settings. | [settings](https://code.claude.com/docs/en/settings) |
| Cloud sessions skip local plugins | confirmed | A session at claude.ai/code does not load the plugins in local settings; the repository's `.claude/settings.json` hooks apply. | [plugins](https://code.claude.com/docs/en/plugins/overview), [cloud environments](https://code.claude.com/docs/en/cloud-environments) |
| A hook's deny holds under `--dangerously-skip-permissions` | not documented; holds live | Deny rules block in every mode, bypass included; no page states the same for a hook's deny. Report B says docs and tests confirm it: not found. A live headless session in bypassPermissions refused it: see [live session](2026-12-20-live-session.md). | [permission modes](https://code.claude.com/docs/en/permission-modes) |
| A hook's ask in auto mode | confirmed | It prompts the user; it does not go to the classifier. | [hooks](https://code.claude.com/docs/en/hooks), [permission modes](https://code.claude.com/docs/en/permission-modes) |
| A hook's ask in dontAsk mode | confirmed | Denied, since nobody is asked. | [permission modes](https://code.claude.com/docs/en/permission-modes) |
| A hook's ask in bypassPermissions | not documented | Refused in a live headless session, as in every other mode; an interactive session prompts the owner. See [live session](2026-12-20-live-session.md). | — |
| `permissionDecision: "defer"` | confirmed | Ends the turn so the call can be resumed; needs `-p`; interactive sessions fall back to the normal flow. Precedence: deny > defer > ask > allow. Exit 0 with no output is the normal permission flow, not approval. | [hooks](https://code.claude.com/docs/en/hooks) |

## 3. Projects named in the reports

From `gh repo view` and `gh api repos/<repo>/license` on 2026-12-20.

| repository | stars | licence | last push | notes |
| --- | --- | --- | --- | --- |
| [kenryu42/cc-safety-net](https://github.com/kenryu42/cc-safety-net) | 2,262 | MIT | 2026-12-20 | Node ≥ 22, no dependencies, v2.10.1. The closest thing to agent-guard: Standard/Strict/Paranoid presets, parses commands. |
| [Dicklesworthstone/destructive_command_guard](https://github.com/Dicklesworthstone/destructive_command_guard) | 6,454 | not recognised by GitHub | 2026-12-20 | Report A says MIT; read the licence file before borrowing a pattern. |
| [karanb192/claude-code-hooks](https://github.com/karanb192/claude-code-hooks) | 606 | MIT | 2026-12-01 | |
| [webpro-nl/unbash](https://github.com/webpro-nl/unbash) | 159 | ISC | 2026-12-16 | No dependencies, v6.0.6. First candidate for the parser trial. |
| [un-ts/sh-syntax](https://github.com/un-ts/sh-syntax) | 74 | MIT | 2026-12-18 | WASM build of mvdan/sh. |

To refresh: `gh repo view <repo> --json stargazerCount,pushedAt` and
`gh api repos/<repo>/license --jq .license.spdx_id`.

## 4. How long a guarded call takes

Median of 15 runs on the owner's Windows 11 machine: `node -e 0` takes 44 ms; `guard.js` with
`strict` and every add-on takes 55 ms on a Bash call and 46 ms on an 8 KB Write. The guard itself
adds about 10 ms; the rest is Node starting.

## 5. Not checked

- Every incident in the reports: Replit, PocketOS, Kiro, the Nx package, Supabase MCP, CHAINDROP,
  CVE-2026-25725, the 490-run experiment. They are retold from secondary sources, and CHAINDROP and
  the CVE only from one project's README. The Claude Code issue numbers in report A were not opened.
- "The default hook timeout is 5 seconds" (report C). Doubtful; the guard needs about 10 ms anyway.
- Whether gitleaks is still developed: report A says it is feature-complete and work moved to
  Betterleaks, report B says it is in active development.
- Star counts quoted in the reports, where they differ from section 3.

## 6. Report D: token economy

A different question from the brief: how to spend fewer tokens in Claude Code without losing
accuracy. None of its numbers were re-measured here; they are its own, graded by it from A
(independent, published method) to D (an author's claim). What was checked is how its section 5,
"what hooks can enforce", meets this project:

| report D suggests | agent-guard today | taken? |
| --- | --- | --- |
| A Stop hook checks a fact, and does not ask the model to verify again | `stopGate` runs the command itself, remembers a pass until the code changes, gives up after `tries` | already so |
| Log every time a hook acts, or "saved nothing" cannot be told from "never ran" | every verdict is a line in `.claude/agent-guard.log` | already so |
| Keep CLAUDE.md to what the agent cannot infer; LLM-written context files cost 20–23% more | a rule the guard enforces need not be in CLAUDE.md at all: its message arrives on the call that trips it | yes: a step of the migration procedure |
| No Read, Glob or Grep under `vendor/`, `node_modules/`, build output, lock files | the matcher does not include Read, Glob, Grep; each would also pay Node's 44 ms start | a `lean` candidate, benched |
| No rerun of a test that passed with nothing edited since | needs to know the last result: state between calls | a `lean` candidate, benched |
| A cap on parallel subagents | needs state | a `lean` candidate, benched |
| Force a skill in through a hook: alone it loaded 0 times in 10 | no such rule | yes: `requiresSkill`, benched |
| No re-read of an unchanged file | Claude Code is said to have deduplicated this itself since v2.1.86 (not checked) | not taken |
| Rewrite commands with `updatedInput` for quieter output | the guard judges calls and never edits them; the report itself measured +7.6% cost for the tool that does this (rtk) | not taken |
| Inject a scope template at SessionStart | the guard speaks only when a call trips a rule | a `lean` candidate, benched |

The owner then set the project's purpose wider than safety: an agent that works on a project
correctly, uses and writes skills properly, is accurate and spends fewer tokens. So the
suggestions above became candidates for the bench in ROADMAP 0.5 rather than ideas parked for
later, and the bench itself comes first.

Not checked: every figure in the report; the Claude Code version claims (`BASH_MAX_OUTPUT_LENGTH`,
read deduplication in v2.1.86 and its stub removed in v2.1.317, `CLAUDE_CODE_PROMPT_CACHE_TTL`); and
whether its source [23], the agent that used LSP 0 times, is the owner's own companion study. If it
is, the report's "your experience is confirmed independently" is not independent.

## 7. Where the os-split note was not followed as written

- **One mechanism, not two.** The note puts environment-specific preset rules in overlay files
  (`standard.windows.json`) and gives project rules an `env` field. The plan uses the `env` field
  everywhere and keeps one file per preset; `check.js --env` and the README show each
  environment's set. Overlay files stay an option if those views are not enough.
- **`windows-device-name` stays shared.** A file named `nul.css` created in WSL breaks every
  Windows checkout of the repository.
- **The hybrid setup stays**: Claude Code on Windows with the project on a WSL share is how the
  owner works. That makes closing the `wsl.exe … -e git` gap mandatory.
