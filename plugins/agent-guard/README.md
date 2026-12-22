# agent-guard

Turns a project's written rules into rules that actually hold.

A rule in `AGENTS.md` or `CLAUDE.md` is advisory: it works only while the agent reads it and keeps
reading it. This plugin registers six hooks, so the rules it carries are enforced by the harness
whether or not anything was read:

- **`PreToolUse`** (`scripts/guard.js`) sees every `Edit`, `Write`, `Bash` and `PowerShell` call
  before it runs, and `Monitor` and `NotebookEdit` as a shell command and an edit. A rule scoped to
  any other tool is never asked.
- **`PreSkillShellCommand`** (the same `guard.js`) sees the shell commands a skill runs as it
  loads, which `PreToolUse` never sees. They meet the `Bash` and `PowerShell` rules. A blocked one
  does not run, and the model reads `[not run: blocked by hook: …]` with the rule's message where
  its output would have been. An ask is refused the same way: Claude Code cannot ask there.
- **`PostToolUse`** on the Skill tool and **`UserPromptExpansion`** (`scripts/skills.js`) write down
  which skills the session has loaded, by the model or typed by the owner, for rules that wait for
  one. See [Rules that wait for a skill](#rules-that-wait-for-a-skill). They block nothing.
- **`ConfigChange`** (`scripts/config.js`) runs when a settings file changes on disk mid-session.
  It refuses the reload when the new file turns the guard off, by the project's own
  `guard-off-in-settings` rule (`standard`), so a script cannot do what an `Edit` may not. The
  owner is told when the turn ends.
- **`Stop`** (`scripts/stop.js`) runs when a turn ends. It re-checks text rules on the lines the turn
  added, runs the project's own gate, and tells the owner of a settings reload refused. See
  [The Stop hook](#the-stop-hook).

## How it splits

- **The engine** (`scripts/`) ships in the plugin and is project-agnostic.
- **Presets** (`presets/`) ship beside it: ready rule sets, one per level of strictness, plus add-ons.
- **The rules** live in each project at `.claude/agent-guard.json`, which may extend presets.

Install once, then every repo declares its own rules. A project without that file is unaffected.
Three commands help with it, none of which the model can start by itself:

- **`/agent-guard:init`** starts the file: it says which level, add-ons and rules suit the project and
  why, asks, and writes them. See [what it goes by](#what-suits-a-project).
- **`/agent-guard:migrate`** moves a project with rules of its own onto the presets. A rule goes only
  when the presets are shown to hold it: they stop every call the project's cases say it stops, and
  a call made up for every alternative in its pattern, at least as hard, wherever it held. The rest
  stays the project's, with the call that a preset would have let through. It shows the proposal and
  what is left to decide, and changes nothing before a yes. The files it replaces are kept beside
  the new ones as `*.before`.
- **`/agent-guard:doctor`** says whether the guard is [running](#checking-that-the-guard-is-running).

## What a rule does

| `action` | the call | what the model sees | use it for |
|---|---|---|---|
| `block` (default) | refused | the message, as the reason | what has a safe alternative doing the same job |
| `ask` | waits for the owner's permission prompt; refused where nobody can be asked | the message, whichever way the owner answers | judgement calls: secrets, publishing, new dependencies |
| `warn` | goes through | the message, added to its context | traps where a false positive is plausible |

When several rules fire on one call, a block wins wherever it sits in the file, and carries its own
message. Otherwise every ask and warning that fired reaches the model together, and one ask is
enough for the prompt.

A block holds in every permission mode, `bypassPermissions` included. An ask prompts the owner
even in `bypassPermissions`, where every other prompt is skipped. In a headless session
(`claude -p`) nobody can answer, so it is refused in every mode, and the model reads the message
([live session](../../docs/research/2026-12-20-live-session.md)).

Every verdict is one line in `.claude/agent-guard.log`: time, verdict (`BLOCK`, `ASK`, `WARN`,
`OBSERVE`, `BYPASS`, or `STOP` for a line the Stop hook found), rule, and the path or command, cut
to 300 characters.

## Presets: choosing a level of strictness

A project takes a level whole, adds what fits it, then adjusts:

```json
{
  "extends": ["standard", "laravel"],
  "actions": { "heredoc-escapes": "block", "kill-by-name": "warn" },
  "rules": [
    { "id": "no-prod-config", "pathRegex": "config/prod\\.", "message": "Deployed, not edited." }
  ]
}
```

- `extends` names one preset or a list of them. Their rules come first, in the order a reader
  would get by pasting each preset above whatever extends it; the project's own rules follow.
- `actions` changes what an inherited rule does: `"block"`, `"ask"`, `"warn"`, or `"off"` to drop it.
- A project rule with the same `id` as an inherited one **replaces** it in place, which is how a
  rule is narrowed rather than turned off.

A preset is a rules file like any other, so it can extend a lower level and use `actions` itself.

### Levels

Each level contains the one before it.

| level | rules | what goes in it |
|---|---|---|
| `baseline` | 12, all block | Only what cannot be undone from inside the session and has a safe alternative. Safe to turn on without reading it. |
| `standard` | +55: 20 block, 12 ask, 23 warn | Traps that quietly give a wrong result, files only the owner changes, secrets. Every rule comes from something that went wrong in a real project. |
| `strict` | +5, and 22 promoted | `standard`'s warnings become blocks or asks. The agent changes no repository state and no infrastructure: state-changing git, `gh` and `glab` are printed for the owner to run; CI, deploys, new tools and new dependencies ask. |

`baseline` stops a delete aimed at the root, a drive or a home directory (`rm`, `Remove-Item`, cmd's
`rd` and `del`, and a Windows drive or profile seen from WSL as `/mnt/c`), the same reached through a
search or a listing (`find ~ -delete`, `ls ~ | xargs rm`, `gci $HOME | Remove-Item`), a plain force push
(`--force-with-lease` is fine), `git reset --hard` and its relatives, `git clean -f`, hand edits
under `.git/`, deleting Docker volumes, and `wsl --unregister`. Its rules hold when the command
goes through `git.exe`, `cmd /c` or `wsl.exe … -e`, the form `git-on-wsl-share` recommends.

It also stops the deletes that reach the root or a home later: `rm -rf "$DIR/"` (the root when
`DIR` is empty; `"${DIR:?}/"` passes), a single-quoted `trap` that deletes whatever a variable
holds at exit, the same deletes written into a script, and a directory named `~`.

`standard` adds, by theme:

| theme | rules |
|---|---|
| Irreversible or outward | `curl-pipe-shell`, `database-wipe` (a test database is exempt), `sql-drops-data`, `infra-teardown` (ask), `gh-repo-delete`, `gh-cannot-undo` (ask), `delete-ci-config`, `kill-by-name`, `system-settings`, `publish` (ask), `inline-code-delete` (warn) |
| Secrets | `secret-in-content` (15 token formats), `secrets-sent-out`, `commit-secrets`, `force-add-ignored`, `credential-in-command` (ask), `secrets-and-env` (ask), `env-via-shell` (ask), `env-read-via-shell` (ask) |
| The guard and what Claude Code loads | `guard-off-switch` (also disabling or uninstalling the plugin), `guard-off-in-settings` (also `disableAllHooks`), `guard-files-by-shell`, `installed-plugins`, `mcp-server-config` (ask), `mcp-server-add` (ask), `guard-itself` (warn) |
| The machine | `persistent-env` (ask), `shell-profile` (ask), `windows-device-name`, `git-on-wsl-share` |
| A wrong result in silence | `piped-test-gate`, `heredoc-escapes`, `pkill-self-match`, `wsl-inline-script`, `msys-path-conversion` (all warn) |
| Text that breaks later | `invisible-characters`, `ps1-smart-quotes` |
| Scope creep | `migration-edit` (warn), `delete-agent-notes` (ask) |
| Hiding a problem | `skip-git-hooks`; `suppression-added` (also a skipped, expected-to-fail or `.only` test), `test-file-deleted`, `analyzer-baseline` (warn) |

`strict` adds `git-state-change`, `ci-and-deploy` (ask), `install-tools` (ask), `new-dependency`
(ask) and `unpinned-latest` (warn), and blocks `infra-teardown`.

Each rule's `message` says what went wrong once and what to do instead; the preset files are the
reference.

### Add-ons

Add-ons extend nothing. A project lists them beside a level.

| add-on | rules | for |
|---|---|---|
| `english-only` | `no-cyrillic` | Code and agent docs in English. Translation and scratch folders are left alone. |
| `no-em-dash` | `no-em-dash` | No U+2014 in code files. Scratch folders are left alone. |
| `plain-commits` | `commit-trailer`, `commit-body`, `commit-subject-case` | One lowercase subject line, no body, no trailer. |
| `study-only` | `study-only-edit`, `study-only-shell` (ask) | A mode: findings, not fixes. Edits outside the notes ask first. |
| `skills` | `skill-no-description`, `skill-long-description`; `skill-says-no-when`, `skill-first-person`, `skill-too-long`, `skill-shouts` (warn) | When the agent writes a `SKILL.md`: what gets a skill found and followed, by [Anthropic's guide](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices). To make sure a skill is loaded, see [Rules that wait for a skill](#rules-that-wait-for-a-skill). |
| `laravel` | `test-db-pointer`, `test-env-fallback`, `tinker-execute`, `migration-backfill` | The artisan traps that wiped a development database. |
| `hints` | `scripted-edit`, `powershell-encoding`, `scratch-in-tmp`, `zip-backslashes`, `synthetic-input`, `swallowed-error`, `silenced-install`, `gitignore-inline-comment`, `nul-redirect`, `formatter-whole-tree`, `dependency-upgrade`, `rg-misses-hidden` (all warn) | Warnings that were in `standard` until 0.7 and [showed no gain](https://github.com/Zoyberlo/agent-guard/blob/main/docs/research/2026-12-22-past-sessions.md). Take it, or copy the one rule you need. |

### Cases

Every preset ships a `<name>.cases.json` beside it, with cases for what each rule must stop and for
what it must leave alone. A preset rule without cases is not finished. When a project extends a
preset, `check.js` runs that preset's cases against the project's resolved rules too. There, a
stricter rule reaching a call first passes: `strict` blocks the `git push --tags` that `standard`
would only ask about.

Cases can stay ASCII. `{{cyrillic}}`, `{{hebrew}}`, `{{em-dash}}` and `{{U+XXXX}}` stand for the
characters a rule looks for.

The resolver never fails the call. An unknown preset, a cycle between presets, or an `actions`
entry aimed at a rule that is not there is reported and skipped, and every other rule still holds.
The model is told, so it can tell the owner; `check.js` reports the same things as `PROBLEM`.

### What suits a project

`init` and `migrate` say which rules suit a project, and why. They go by its files (Laravel, skills of its
own) and by Claude Code's past sessions in it on this machine, read once, when the command runs:

- **What each level would have done** to the calls really made there, and which rules would have
  stopped most. `migrate` sets the rules as they are beside its proposal.
- **Which warnings point at a real trap there, and which do not.** How often a rule fires says little. So a
  rule whose trap ends in an error is held against how the calls it matched ended, next to calls of
  the same length that nothing matched. One that matched 336 calls, of which 1 failed where 9 would
  have been usual, is noise in that project, and is suggested `off`. Rules against a result that only
  looks right leave no such trace, and are not judged.
- **What the habit is**, for the add-ons that are a matter of taste: how many edits hold Cyrillic or an em
  dash, how many of the last commits have a body. The owner says whether that is to change.

It gives counts and rule names, and never a command. It sends nothing anywhere; the counts do reach the
session that runs the command. With fewer than 200 past calls it judges no rule.

## The Stop hook

The guard sees `Edit` and `Write`. A `sed`, a script or a generator writes past it. So when a turn
ends:

1. **Text rules again.** Every blocking rule with a `content` or `contentRegex` condition is applied
   to each line added since `HEAD`, untracked files included, as if that line had been written with
   `Write`. A hit sends the file, line and rule back to the model, and the turn goes on. Each line is
   reported once per session. A rule can opt out with `"onStop": false`. A merge in progress is skipped.
2. **The project's gate.** `stopGate` in `agent-guard.json` is a command run on the uncommitted
   changes before the turn may end:

   ```json
   { "extends": "standard", "stopGate": { "command": "npm test --silent", "tries": 3 } }
   ```

   A plain string works too; `tries` defaults to 3. A failure sends the last 120 lines of output
   back to the model. After `tries` failures, or a second failure on unchanged code, it gives up,
   tells the owner, and stays quiet until the code changes. A pass is remembered until the code
   changes, so an unchanged tree never runs it twice. State is kept in
   `.claude/agent-guard.state.json`.
3. **Settings reloads refused this session.** Claude Code shows a refused reload to nobody, and the
   file keeps the change, so the next session would load it unannounced. The owner is told once,
   with the file's path, as long as the file still turns the guard off. The model is not told: the
   owner may have made the change. A stop sent back to the model holds the notice for the next one.

With the project on a WSL share (`\\wsl.localhost\<distro>\...`) and Claude Code on Windows, git
and the gate run inside WSL, where they belong.

Every failure inside the Stop hook allows the stop. `AGENT_GUARD_DEBUG=1` shows what went wrong.

Add both files the plugin writes to `.gitignore`:

```
.claude/agent-guard.log
.claude/agent-guard.state.json
```

## Checking that the guard is running

A guard that is not running looks exactly like a guard with nothing to say. Type this in a session:

```
/agent-guard:doctor
```

It is proof, not a guess: the command itself goes through the guard, which leaves a stamp when it
sees it, so the doctor knows whether the hooks ran in this very session. Then it says what stands in
the way: the plugin not installed for this project or turned off, `disableAllHooks`, hooks reserved
for the organization, Node older than 20, a broken install, no rules file or one that cannot be
read, observe mode, a guard of the project's own running beside this one. It changes nothing, and
the model cannot start it by itself, so it costs no context until you type it.

From a terminal, `node scripts/doctor.js --project /path/to/repo` reads the files alone and exits 1
when they would keep the guard from running. It cannot see managed settings that come from the
registry, a configuration profile or the server.

## Checking that the rules are alive

A rule whose path was mistyped, or whose directory has since been renamed,
never fires — and nothing says so. It sits in the file looking like coverage
while the behaviour it was written to stop goes unstopped. That is worse than
having written no rule at all, because somebody believes it is there.

```bash
node scripts/check.js                                   # this project's rules
node scripts/check.js --project /path/to/repo
node scripts/check.js --cases .claude/agent-guard.cases.json
```

Each rule is fired through `guard.js` itself, so this checks the engine's real
behaviour rather than a second implementation of the matching that could drift
from it. A rule whose own conditions do not match it is reported `DEAD`; one
that a different rule intercepts first is `SHADOWED`; a regex rule is
`unprovable` until a case proves it, because a regex cannot be inverted into a
probe and guessing would report a live rule as dead.

A rule can also fail by never answering. A pattern with two free-running
stretches in a row (`git[^;]*\spush[^;]*\s--tags`) tries every split of a long
line that almost matches, and the hook hangs. One preset rule once took eleven
minutes on an 85 KB command. Each pattern is timed on long inputs grown from its
own cases, and one that takes over 400 ms is reported `SLOW`.

Cases are also where a rule proves it stays *off* the paths it should not
touch, which is usually the harder half:

```json
[
  { "label": "state-changing git", "expect": "git-writes", "verdict": "block",
    "payload": { "tool_name": "Bash", "tool_input": { "command": "git commit -m x" } } },
  { "label": "read-only git", "expect": null,
    "payload": { "tool_name": "Bash", "tool_input": { "command": "git log" } } }
]
```

`expect: null` asserts silence. A case that expects a rule is asked in an environment where the rule
holds; `"env": "linux"` on a case names one, and `--env wsl` runs only what holds there. Exit is non-zero if any rule is dead or slow or
any case disagrees, so this belongs in CI next to the linters.

See [`examples/agent-guard.cases.example.json`](examples/agent-guard.cases.example.json).

## Rule format

```json
{
  "rules": [
    {
      "id": "blades",
      "path": "/backend/resources/views/",
      "message": "Blade templates are not edited — fix the importer instead."
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `id` | Name in the log. Required in practice; defaults to `unnamed`. |
| `message` | What the agent is told when the rule fires. Say what to do instead, not just "no". |
| `tools` | Which tools the rule applies to: a list, or one tool name. Defaults to `["Edit", "Write"]`. A rule for `Bash` also holds for a command run through `Monitor`, and a rule for `Edit` for a notebook cell (`NotebookEdit`, whose `notebook_path` is read as the path and `new_source` as the content). |
| `path` | Substring of the file path. |
| `pathRegex` | Regular expression against the file path. |
| `command` / `commandRegex` | The same, against a shell command. Needs `"tools": ["Bash"]` or `["Bash", "PowerShell"]`. |
| `content` / `contentRegex` | Matched against the whole tool input as JSON, so it sees the text being written. A newline in it is `\n`. |
| `env` | `"windows"`, `"wsl"`, `"linux"`, or a list: the rule holds only where Claude Code runs on such a system, which the hook finds out by itself. macOS counts as `linux`. A project on a WSL share opened by Claude Code on Windows is `windows`. Everywhere when left out. |
| `requiresSkill` | A skill's name. The rule fires only until that skill is loaded. See [Rules that wait for a skill](#rules-that-wait-for-a-skill). |
| `action` | `"block"` (default), `"ask"` or `"warn"`. |
| `documents` | `true` makes a rule about commands look into documents too: the text that `cat` or `tee` write to a `.md`, `.txt` or `.html` file from a heredoc. Left out, such text is not searched, since a guide may name a command without running it. A script or code written that way always is. |
| `onStop` | `false` keeps a content rule out of the Stop hook's re-check. |

At the top level, beside `rules`:

| Field | Meaning |
|---|---|
| `extends` | A preset name, or a list of them. See [Presets](#presets-choosing-a-level-of-strictness). |
| `actions` | `{ "rule-id": "block" \| "ask" \| "warn" \| "off" }` for rules inherited from a preset. |
| `stopGate` | A command, or `{ "command", "tries" }`, run when a turn ends. See [The Stop hook](#the-stop-hook). |
| `mode` | `"enforce"` (the default) or `"observe"`. See [Observe mode](#observe-mode). Read from the project's own file only; a preset cannot set it. |
| `description` | Free text. Ignored by the engine. |

Conditions are ANDed — `path` plus `content` fires only when both match, which is how you write a
narrow rule like "not this flag, in these files" without banning a whole directory. A rule that
declares no conditions matches nothing rather than everything.

Paths are resolved to absolute and normalised to forward slashes before matching, so one pattern
covers POSIX, Windows and UNC paths alike.

A field that starts with an underscore is a note. Any other field the guard does not know is ignored
by it, and reported by `check.js`: with a mistyped condition a rule fires on more than it should.

An editor can catch that as you type. Put the schema's address in the file, and it completes the
fields, the presets and the ids of inherited rules:

```json
{
  "$schema": "https://raw.githubusercontent.com/Zoyberlo/agent-guard/main/plugins/agent-guard/agent-guard.schema.json",
  "extends": "standard"
}
```

See `examples/agent-guard.example.json` for the shapes in one file, all but `requiresSkill`, which
needs a skill to name.

## Rules that wait for a skill

A skill says how a kind of work is done here, and it helps only if it was read before the work. This
rule makes sure of it:

```json
{
  "id": "migrations-skill",
  "path": "/database/migrations/",
  "requiresSkill": "migrations",
  "message": "Migrations in this project follow rules of their own."
}
```

An edit under `database/migrations/` is refused until the `migrations` skill has been loaded in this
conversation. The guard adds what to do to the message ("Load the skill "migrations" first: call
the Skill tool…"), the agent loads it and makes the call again. After that the rule is silent.
`action` works as for any rule: `warn` only reminds.

- **What counts as loaded**: the model calling the Skill tool, or the owner typing `/migrations`. It
  lasts as long as the session, a resume and a compaction included; `/clear` starts over.
- **A subagent has a context of its own**, so it loads the skill itself, whatever the main
  conversation has. One that carries the skill in its file (`skills:`) already has it. Give it to an
  agent that has no Skill tool this way, or the rule stops that agent for good.
- **The name** is the skill's folder: `migrations` for `.claude/skills/migrations/SKILL.md`, whatever
  `name:` in the file says, since that is the name hooks are given. The skill may be the project's, a
  package's own above the edited file, or in your user folder; for a plugin's, write `plugin:skill`.
  Commands in `.claude/commands` count too.
- **A skill nobody can load** never blocks. If there is no such skill, or it runs in a fork
  (`context: fork`, where its text stays), the rule is skipped, the model is asked to tell the
  owner, and `check.js` reports it `DEAD`. A plugin's skill cannot be looked up, so its name is
  taken as written. A skill bundled with Claude Code has no file, so it cannot be named here.
- **A skill only the owner may load** (`disable-model-invocation: true`) is asked of the owner.
- The rule needs a condition of its own (a path, a command): `requiresSkill` alone matches nothing.
  The Stop hook does not check it, so a file written by a script gets past it.

A case can ask as a session that has the skill:

```json
{ "label": "with the skill", "loaded": ["migrations"], "expect": null,
  "payload": { "tool_name": "Write", "tool_input": { "file_path": "database/migrations/a.sql", "content": "x" } } }
```

## Installing where Claude Code runs

A plugin is installed per Claude Code installation. Claude Code on Windows (the CLI or the desktop
app) and Claude Code inside WSL are two installations, and each needs it.

A project can ask for the plugin itself, in `.claude/settings.json`:

```json
{
  "extraKnownMarketplaces": {
    "zoyberlo-plugins": { "source": { "source": "github", "repo": "Zoyberlo/agent-guard" } }
  },
  "enabledPlugins": { "agent-guard@zoyberlo-plugins": true }
}
```

That names the plugin for everyone who clones the repository. Each installation still installs it
once, after trusting the folder:

```bash
claude plugin install agent-guard@zoyberlo-plugins --scope project
```

Hooks are read when a session starts, so the guard goes live in the next session.

## Promoting a rule instead of guessing

Start a candidate as `"action": "warn"`. The model sees its message and the log records a `WARN`
line, but the call goes through. After a week the log says whether it fires on real work or only
gets in the way — then promote it to `ask` or `block`, or delete it. The point is to decide on
evidence rather than on impression.

## Observe mode

The same, for a whole level at once:

```json
{ "extends": "strict", "mode": "observe" }
```

Every rule that would block or ask warns instead: the model reads its message, the call goes
through, and the log records an `OBSERVE` line. The Stop hook shows the owner what it would have
sent back, and logs it the same way; the `stopGate` is not a rule and runs as configured. After a
week, the `OBSERVE` lines say which rules to turn down in `actions` before the mode line goes.

`check.js` checks a project in observe mode as if it enforced, since its cases say what the rules
do. `AGENT_GUARD_ENFORCE=1` does the same for the guard. Nothing outside the file can switch a
project into observe mode, and in `standard` the agent cannot write it there
(`guard-off-in-settings`).

## Escape hatch

`AGENT_GUARD_OFF=1` turns every rule into a pass and records a `BYPASS` line. For the genuine
exception, not for a rule that is merely inconvenient — if it is inconvenient, fix the rule.
`standard` blocks the agent from setting it.

## Failure behaviour

Every failure path allows the call: unparseable input, a missing or malformed rules file, a broken
regex in one rule. A guard that wedges a session is worse than one that misses a case. A malformed
rules file or a broken rule is reported to the model, with a request to tell the owner, so it
cannot disarm everything in silence.

## Tests

```bash
node scripts/selftest.js
```

132 cases covering both path conventions, tool scoping (`Monitor` and `NotebookEdit` included), a skill's shell commands, settings reloads and the owner told of a refused one, rules that wait for a skill, what the doctor makes of a broken setup, environments, the schema, `init`, `migrate` and what they make of past sessions, observe mode, the three actions and which one wins, the
log, the escape hatch, every fail-open path, how presets resolve (order, replacement, `actions`,
diamonds and cycles), the Stop hook's text re-check and gate, and `check.js` catching a slow
pattern. Run it after touching the engine.

The preset files and the schema are generated: a rule is changed in `tools/gen-presets.js` at the
repository root, and running it rewrites them. CI fails when the two differ.

A preset is checked with its own cases:

```bash
node scripts/check.js --rules presets/standard.json --cases presets/standard.cases.json
```
