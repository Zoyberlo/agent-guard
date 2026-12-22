# agent-guard

**A Claude Code plugin that turns a project's written rules into rules the
harness enforces.**

A `PreToolUse` hook reads the rules the project declares in
`.claude/agent-guard.json` and blocks, asks the owner, or warns on tool
calls that break them. A `Stop` hook checks what the turn changed before
it may end. The engine ships with the plugin; the rules live in each repository,
so one install serves every project and a repository without that file is
unaffected.

## Why a hook and not an instruction

Because the difference was measured, and it was not close.

A companion project spent months asking whether giving a coding agent
better tools makes it better. Across [twelve pre-registered
comparisons](https://github.com/Zoyberlo/repoatlas/blob/main/docs/article.md)
one consistent pattern showed up in the tool-call records: **everything the
model could choose to ignore, it ignored.**

- an agent with a language-server tool attached called it **0 times out of 8**
- an agent handed a ranked repository map used it **0.8 times per run**
- a prompt telling it to start with that map cost turns and changed nothing

And everything mechanical held. The one benchmark where the index won, it
won because the shell was *withheld* — not because the agent was persuaded
to prefer the index.

> A rule the model must remember is advisory.
> A rule the harness enforces is a fact.

That is the whole design. `CLAUDE.md` describes; this decides.

## Install

```bash
claude plugin marketplace add Zoyberlo/agent-guard
```

```bash
claude plugin install agent-guard@zoyberlo-plugins
```

Then, in any project that should be guarded, create
`.claude/agent-guard.json`. The shortest useful one takes a ready level of
strictness:

```json
{ "extends": "baseline" }
```

For every shape a rules file can take, start from
[the example](./plugins/agent-guard/examples/agent-guard.example.json).

Hooks are read when a session starts, so the guard goes live in the
**next** session, or after `/reload-plugins`.

New to plugins, or on the desktop app? [docs/install.md](./docs/install.md)
walks through it: installing, a first rules file, checking that it works,
reading the log, trying a stricter level in observe mode, and turning a
rule off. [CHANGELOG.md](./CHANGELOG.md) says what changed in each version.

## A rule

```json
{
  "rules": [
    {
      "id": "no-prod-config",
      "tools": ["Edit", "Write"],
      "pathRegex": "config/(production|prod)\\.",
      "message": "Production config is changed by a deploy, not by an edit."
    },
    {
      "id": "piped-test-gate",
      "action": "warn",
      "tools": ["Bash"],
      "commandRegex": "(pytest|npm test)[^|;]*\\|[^&;]*&&",
      "message": "A pipe between a check and the && that depends on it reads the pipe's exit code, not the check's."
    }
  ]
}
```

Rules match on `path`, `pathRegex`, `command`, `commandRegex`, `content` or
`contentRegex`. `action` is `block` (the call is refused and the message
goes back to the model), `ask` (the owner gets a permission prompt) or
`warn` (the call goes through and the message reaches the model). New
rules are worth starting at `warn` and letting `.claude/agent-guard.log`
decide whether they earn a block.

The full field reference is in
[plugins/agent-guard/README.md](./plugins/agent-guard/README.md).

## Levels of strictness

The plugin ships presets, ready rule sets for one level of strictness each,
and add-ons a project lists beside its level:

```json
{ "extends": ["standard", "english-only"], "actions": { "kill-by-name": "warn" } }
```

`actions` sets an inherited rule to `block`, `ask`, `warn` or `off`, and a
rule of the project's own with the same `id` replaces the inherited one.

| level | rules | holds |
| --- | --- | --- |
| `baseline` | 14 | only what cannot be undone and has a safe alternative: `rm -rf ~`, a system directory or a drive (cmd's `rd` and `del`, `/mnt/c` from WSL included), the same reached through `find -delete`, `xargs rm` or a listing piped into `Remove-Item`, `rm -rf "$DIR/"` with `DIR` unchecked, a delete deferred into a `trap` or a script, a directory named `~`, a plain force push, `git reset --hard`, `git clean -f`, hand edits under `.git/`, deleting Docker volumes, `wsl --unregister`, writing over a disk, `chmod -R` on the root. Also through `git.exe`, `cmd /c`, `wsl.exe -e`, `timeout` and `sudo -u`. Everything blocks. |
| `standard` | 57 | `baseline`, plus traps that quietly give a wrong result, secrets, files only the owner changes |
| `strict` | 62 | `standard` with its warnings promoted; the agent changes no repository state and no infrastructure |

| add-on | for |
| --- | --- |
| `english-only` | no Cyrillic in code or agent docs |
| `no-em-dash` | no em dash in code |
| `plain-commits` | one lowercase subject line, no body, no trailer |
| `study-only` | findings, not fixes: edits outside the notes ask first |
| `skills` | a skill the agent writes has a description that gets it found, and a length and tone that get it followed |
| `laravel` | the artisan traps, such as tests wiping the development database |
| `hints` | warnings that showed no gain on past sessions, for whoever has been bitten by one: scripted edits, encodings, silenced errors, whole-tree formats |

Every rule was collected from something that went wrong in a real project.

Each preset ships with cases for what every rule must stop and what it must
leave alone, and a project that extends a preset inherits those cases in
`check.js`.

## Check that your rules are alive

This is the part most rule systems lack, and the reason to have it is
narrow: **a rule that has silently stopped matching looks exactly like a
rule that is holding.** It is still written down, still believed, and no
longer doing anything.

```bash
node plugins/agent-guard/scripts/selftest.js
node plugins/agent-guard/scripts/check.js --cases .claude/agent-guard.cases.json
```

The first proves the engine — matching, precedence, and what a malformed
rule does to the rules beside it. The second fires each of *your* rules
through the real engine and reports it as `live`, `DEAD`, `SHADOWED` or
`unprovable`, times every pattern on long inputs and reports one that can
hang the hook as `SLOW`, and runs whatever cases you have written,
including cases that assert silence.

It earns its keep. On its first run against a real rule set, a
client-CI rule that read correctly failed its own cases: the separator
after the repository name was consumed twice, so a workflow at a
repository root never matched at all.

## Writing rules that are worth having

The rules worth keeping are not the ones that sound prudent. They are the
ones that name a thing that actually went wrong. From a real project's set:

| rule | what it came from |
| --- | --- |
| `piped-test-gate` | `pytest \| tail && git commit` reads the *pipe's* exit code. Committed a failing suite three times. |
| `heredoc-escapes` | a heredoc turns `\n` into a real newline. Broke a test module and a library function four times. |
| `pkill-self-match` | `pkill -f` matches the shell holding the pattern. A waiter loop never exited; an inline `pkill` killed its own shell. |
| `client-project-write` | a benchmark has no business writing into the code it measures. |

Each message says what broke and what to do instead, because a message
that only says "not allowed" gets worked around.

## Layout

```
.claude-plugin/marketplace.json    the marketplace manifest
plugins/agent-guard/
  .claude-plugin/plugin.json       the plugin manifest
  hooks/hooks.json                 registers the hooks: PreToolUse, skill loading, ConfigChange, Stop
  scripts/guard.js                 the engine, project-agnostic; also checks a skill's shell commands
  scripts/skills.js                notes which skills a session has loaded, for `requiresSkill`
  scripts/doctor.js                says whether the guard is running in a project, and why not
  scripts/init.js, migrate.js      start a rules file, or move a project's own rules onto the presets
  scripts/assess.js                what suits a project, by its files and its past sessions
  skills/                          these as commands: /agent-guard:doctor, :init, :migrate
  agent-guard.schema.json          the rules file, for editors
  scripts/config.js                refuses a settings reload that turns the guard off
  scripts/stop.js                  the Stop hook: text re-check and the project's gate
  scripts/rules.js                 resolves presets and matches rules; shared by all three
  scripts/selftest.js              the engine's own tests
  scripts/check.js                 checks a project's rules are live
  presets/                         levels of strictness and add-ons, each with its cases
  examples/                        a starting rules file, and cases for it
  THIRD-PARTY-NOTICES.md           the licence of the secret formats taken from gitleaks
tools/gen-presets.js               writes presets/ and the schema from readable sources; CI fails if they differ
tools/replay.js                    puts the calls of past sessions to the rules and counts what fires
tools/check-version.js             checks a release from a clean copy of its commit, or against an older one
bench/                             measures what a rule or add-on does to cost and solve rate
docs/install.md                    installing it, for someone who never installed a plugin
CHANGELOG.md                       what changed in each version, and what to do about it
docs/research/                     the research the roadmap rests on, and probe.js to re-check it
```

Every failure path in the engine deliberately **allows**: a guard that
wedges a session is worse than one that misses a case. A malformed rules
file is reported on stderr and the tool call proceeds.

## Licence

MIT.
