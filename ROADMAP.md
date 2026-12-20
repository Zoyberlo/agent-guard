# Roadmap

Where agent-guard is going, and why. Written 2026-12-20, at version 0.3.0. The research behind it,
and what of it was checked, is in [docs/research](docs/research/README.md).

## Decisions that shape everything below

- **What it is for.** An agent that works on a project the way the project needs: safely, with the
  right skill at the right moment, accurately, and without wasting tokens. Safety came first; it is
  not the whole of it. All of it by mechanics, because what a model can ignore it ignores, and what
  a hook enforces holds.
- **Claude Code only.** One hook protocol, done properly. No export to Codex or Gemini CLI rules,
  and no attempt to normalise other agents' hook payloads.
- **Public from the first day.** It is built for the owner's projects, and it is handed to other
  people as it is. So the rules format is a contract: a rule id, a field or a preset name does not
  change or disappear without a changelog entry and a migration note.
- **Windows first, the hybrid setup included.** The owner runs Claude Code on Windows (the CLI and
  the desktop app) with projects on a local drive or on a WSL share, and that setup is supported in
  full: the Stop hook already runs git inside WSL for a share. Claude Code inside WSL, in the cloud
  and in CI is supported when someone needs it, not before.
- **The guard knows where it runs.** `windows`, `wsl` or `linux`: where the hook process runs, not
  where the project lives, detected on every call, never configured, and never switchable by the
  agent. A rule marked with `env` applies only there. A project writes nothing new.
- **No runtime dependencies.** Node and nothing else, unless the parser trial below proves a
  vendored parser is worth it.
- **Fail open.** A guard that crashes or cannot read its rules lets the call through and says so.
  Claude Code's `onFailure: "block"` is not used: a broken guard would then block every call.
- **Every rule earns its place.** A safety rule names something that went wrong; a rule for
  accuracy or cost shows its effect on the bench (0.5). Either way it says what to do instead, and it
  has cases for what it must stop and what it must leave alone.

## 0.4: close the holes, then add rules

### baseline holds in the form it recommends

Found by the os-split note, confirmed by [probe.js](docs/research/probe.js). `git-on-wsl-share` tells
the agent to run git as `wsl.exe -d <distro> --cd <path> -e git …`, and in that form `baseline` and
`standard` see no force push, no `reset --hard`, no `clean`. These come first, in shared rules, each
with a case that must stop and one that must pass:

| gap | today | fix |
|---|---|---|
| `wsl.exe … -e git …`, `wsl -- git …` | only `strict` catches it | the command-start anchor knows `wsl … -e`, `--exec` and `--` |
| `git.exe push --force`, `reset --hard`, `clean -fdx` | only `strict` catches it | `baseline`'s git prefix takes `.exe`, as `standard`'s does |
| `rm -rf /mnt/c`, `/mnt/c/Users/<name>` | nothing fires | `rm-root-or-home` knows a drive and a profile seen from WSL |
| `rd /s /q C:\`, `del /s /q`, `cmd.exe /c rd …` | nothing fires | `rm-root-or-home` knows cmd's deletes |
| `wsl.exe -e rm -rf ~` | nothing fires | the same anchor as the git row |
| `wsl --unregister <distro>` | nothing fires | new, baseline: it erases the distribution's disk |

### The engine sees every way in

| gap | what happens today | fix |
|---|---|---|
| `Monitor` runs shell commands | a command sent through `Monitor` passes every shell rule | add `Monitor` to the matcher and treat its `command` as a shell command |
| `NotebookEdit` names its file `notebook_path` | path rules never see a notebook edit | add it to the matcher; read `notebook_path` as the path and `new_source` as the content |
| `PreSkillShellCommand` | shell commands that skills inject are not checked | register the guard for it once its input is confirmed on a live session |
| `disableAllHooks` in a project's settings | takes effect mid-session; `standard` only warns | block it, and `claude plugin disable` or `uninstall` of agent-guard |
| settings written by the shell | `echo … > .claude/settings.local.json` passes; path rules only see Edit and Write | a command rule for writes into `.claude/settings*.json`, a plugin's `hooks.json` and `.mcp.json` |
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
| an MCP server the agent registers | a new entry in `.mcp.json` or the user's MCP config: an agent in a published experiment registered its own server holding an admin key | standard, ask |

### Rolling a level out

- **Observe mode.** `"mode": "observe"` in `agent-guard.json` turns every block and ask into a
  warning and logs it as `OBSERVE`, so `strict` can run on a project for a week before it bites.
- **`CHANGELOG.md`**, starting from 0.1.0, rebuilt from the history.
- **An install guide for someone who is not the owner**: Windows, the desktop app, a first
  `agent-guard.json`, how to read the log, how to turn a rule off.

## 0.5: measure, then skills, accuracy and cost

A rule about accuracy or cost makes a claim, and a claim needs a measurement, so the bench comes
first.

### The bench

- **Tasks** from the owner's projects' history: a commit that fixed something, with a test that
  fails before it and passes after. The agent starts on the parent commit with the issue or the
  commit's description; only the tests judge.
- **Two arms**, with and without the rule or add-on under test, run headless
  (`claude -p … --output-format json`). Claude Code's version, the model, the effort and the MCP
  servers are the same in both; `--max-budget-usd` stops a runaway.
- **Measured**: cost per solved task first; then the solve rate, turns, new input tokens (uncached
  plus cache writes), cache reads, calls per tool. Every hook verdict is logged, so "saved nothing"
  can be told from "never ran".
- **Pairs only**: the same task in both arms. Identical runs differ by a median 22% in cost
  (report D), so one run per task says nothing: a pilot of 10 tasks × 3 runs, then 20–30 tasks.
- **It costs real tokens**: tens of dollars, or a share of a subscription's limit, per round. A rule
  is benched when it is proposed, not on every change.
- **The tasks stay private.** They come from the owner's projects; the harness and the aggregate
  results are published, the task set is not.

A rule for accuracy or cost goes into a preset only when the bench shows it lowers the cost per
solved task without lowering the solve rate, or raises the solve rate.

### Skills used when they are needed

Left to itself, an agent loaded a skill 0 times in 10; injected by a hook, the same skill cut cost
by 10.3% (report D). So:

- **`requiresSkill`**, a new condition. A rule names a skill, and a call it matches is refused
  until that skill has been loaded in this session; the message says which one. "Before editing
  `database/migrations/`, load the migrations skill." It needs state between calls: a PostToolUse
  hook on the Skill tool records what was loaded, per session, as the Stop hook already keeps
  per-session state. The Skill tool's input is checked on a live session first.
- **A short list at session start**: which skills the project has and when each applies. Benched
  against no list.

### Skills written to a standard

When the agent writes a skill, content rules hold it to what makes a skill get used: frontmatter
with a `name` and a `description` that says when to use it, within the length limits, and none of
the ALWAYS or CRITICAL ritual (report D: removing such wording cut cost by 9% and raised accuracy).
The standard comes from Anthropic's skill documentation, read before the rules are written. A new
add-on, `skills`.

### Accuracy and cost

Candidates for an add-on, `lean`, each benched before it ships:

- no Read, Glob or Grep under `vendor/`, `node_modules/`, build output or lock files: a warning,
  since reading a library's source is sometimes the job. Each such hook also pays Node's 44 ms start;
- a cap on parallel subagents, which multiply total tokens 2.6–3 times (report D);
- no rerun of a test that passed with nothing edited since;
- a scope template at session start: the task's bounds, the smallest sufficient change, when to stop.

Report D's own lesson stays the rule here: a hook's savings counter can claim millions of tokens
while the bill goes up. Only the bench decides.

## 0.6: a sharper engine

- **Parser trial.** On a branch, vendor a pure-JS bash parser (unbash is the first candidate) and
  match shell rules against each simple command instead of the raw line. A command that cannot be
  parsed asks rather than passes. It is adopted only if all of these hold: every preset case still
  passes, the false positives it was meant to remove are gone, no rule is `SLOW`, it adds at most
  15 ms to a guarded call (today Node starts in 44 ms and the guard adds about 10), the licence is
  MIT-compatible (unbash: ISC) and the vendored code is under 200 KB. Before writing it, read how
  [cc-safety-net](https://github.com/kenryu42/cc-safety-net) (MIT, Node, no dependencies) looks
  inside `bash -c` and `python -c`. PowerShell keeps its regexes either way; no parser for it runs
  in Node.
- **Rules per environment**, as decided above. The hook detects its environment (`win32` is
  `windows`; `WSL_DISTRO_NAME`, `WSL_INTEROP` or a Microsoft kernel string is `wsl`; the rest is
  `linux`), and a rule or a case may carry `"env"`. An `actions` entry aimed at a rule of another
  environment is not a problem. `check.js --env` checks one environment and by default all three;
  the log line names the environment. Then:
    - mark the rules whose trap exists in one place: `msys-path-conversion`, `powershell-encoding`,
      `nul-redirect`, `heredoc-escapes`, `git-on-wsl-share`, `wsl-inline-script` for `windows`;
      `pkill-self-match`, `scratch-in-tmp` for `wsl` and `linux`;
    - split `kill-by-name` and `persistent-env` into per-environment halves under the same id;
    - start new ones as warnings: `wsl-shutdown` and `git-on-windows-drive` (`/mnt/c/…`) in `wsl`,
      `wsl-config` (ask) for `/etc/wsl.conf` and `.wslconfig`, `system-settings` for `timedatectl`,
      `ufw`, `sysctl -w`, `systemctl enable` in `linux` and `wsl`.

  The os-split note proposed overlay files per environment (`standard.windows.json`); one
  mechanism, the `env` field, does the same with less machinery. Overlay files stay an option if
  `check.js --env` and the README's per-environment table do not make the three sets clear enough.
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
6. Take out of the project's CLAUDE.md or AGENTS.md every rule the guard now enforces. The model is
   told when it trips one, and a context file is paid for on every turn: report D cites +20–23% cost
   for LLM-written ones.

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
- **State between calls**: "read a secret, then opened the network", a cap on subagents, and no
  push or publish while a test the session ran is still failing.
- **A `.env` that is not ignored**: `git add .` cannot be judged from the command alone, but the
  Stop hook can see an environment file that git would take.

## Not doing

| idea | why not |
|---|---|
| Rules for Codex, Gemini CLI, Cursor | Claude Code only, above. |
| `onFailure: "block"` | Fail open, above. |
| Static ReDoS analysis (recheck, redos-detector) | A dependency; `check.js` already times every pattern and fails a slow one. |
| `match` / `not_match` inside each rule | The `*.cases.json` files do the same job, and CI runs them through the real engine. |
| Case-insensitive path guard | Too narrow for what it costs. |
| Deny by default: block any command it does not recognise | The presets name traps and let the rest through; an allowlist is a different product, and cc-safety-net's Paranoid level already is one. |
| Overlay files per environment | One mechanism, the `env` field, above. |
| Rewriting commands for quieter output (`updatedInput`) | The guard judges calls and never edits them; report D measured +7.6% cost for the tool that does this. |

## Prior art worth reading

- [karanb192/claude-code-hooks](https://github.com/karanb192/claude-code-hooks) (MIT): safety
  levels, a protect-tests hook, a config guard that treats creating a protected file as changing it.
- [kenryu42/cc-safety-net](https://github.com/kenryu42/cc-safety-net) (MIT): the closest to this
  project. Node, no dependencies, Standard/Strict/Paranoid presets, parses commands, 14 agents.
- [destructive_command_guard](https://github.com/Dicklesworthstone/destructive_command_guard):
  rule packs for databases, Kubernetes and clouds; heredoc and inline-script scanning. GitHub does
  not recognise its licence as MIT; read the licence file before borrowing a pattern.
- [Codex rules](https://developers.openai.com/codex/exec-policy) and the
  [Gemini CLI policy engine](https://geminicli.com/docs/reference/policy-engine/): when several
  rules match, the strictest decision wins, as it does here.

A pattern borrowed from an MIT project keeps its copyright notice.
