# agent-guard

Turns a project's written rules into rules that actually hold.

A rule in `AGENTS.md` or `CLAUDE.md` is advisory: it works only while the agent reads it and keeps
reading it. This plugin registers a `PreToolUse` hook, so the rules it carries are enforced by the
harness before the tool call happens — whether or not anything was read.

## How it splits

- **The engine** (`scripts/guard.js`) ships in the plugin and is project-agnostic.
- **Presets** (`presets/`) ship beside it: ready rule sets, one per level of strictness.
- **The rules** live in each project at `.claude/agent-guard.json`, which may extend a preset.

Install once, then every repo declares its own rules. A project without that file is unaffected.

The hook sees `Edit`, `Write`, `Bash` and `PowerShell`. A rule scoped to any other tool is never
asked.

## Presets: choosing a level of strictness

A project takes a level whole, then adjusts it:

```json
{
  "extends": "baseline",
  "actions": { "clean-untracked": "warn" },
  "rules": [
    { "id": "no-prod-config", "pathRegex": "config/prod\\.", "message": "Deployed, not edited." }
  ]
}
```

- `extends` names one preset or a list of them. Their rules come first, in the order a reader
  would get by pasting each preset above whatever extends it; the project's own rules follow.
- `actions` changes what an inherited rule does: `"block"`, `"warn"`, or `"off"` to drop it.
- A project rule with the same `id` as an inherited one **replaces** it in place, which is how a
  rule is narrowed rather than turned off.

A preset is a rules file like any other, so it can extend a lower level and use `actions` itself.

| level | what goes in it | state |
|---|---|---|
| `baseline` | Only what cannot be undone from inside the session, and has a safe alternative that does the same job. Everything blocks. Safe to turn on without reading it. | shipped |
| `standard` | `baseline`, plus traps that quietly produce a wrong result: a pipe hiding a failing test's exit code, a heredoc rewriting escapes, `pkill -f` matching its own shell. A rule starts as `warn` where false positives are plausible. | planned |
| `strict` | `standard` with its warnings promoted to blocks, plus process rules: no commits or pushes by the agent, no edits to CI config or lockfiles. | planned |

What `baseline` holds now:

| rule | stops | allows instead |
|---|---|---|
| `rm-root-or-home` | `rm -rf /`, `rm -rf ~`, `Remove-Item -Recurse C:\` and the like | any path below them |
| `force-push` | `git push --force`, `-f`, `+branch` | `--force-with-lease` |
| `discard-uncommitted` | `git reset --hard`, `git checkout -- .`, `git restore .` | `git stash push -u`, `git reset --keep` |
| `clean-untracked` | `git clean -f…` | `git clean -n`, deleting named paths |
| `git-internals` | Edit or Write under `.git/` | git's own commands |

Every preset ships a `<name>.cases.json` beside it, with cases for what each rule must stop and
for what it must leave alone. A preset rule without cases is not finished. When a project extends
a preset, `check.js` runs that preset's cases against the project's resolved rules too.

The resolver never fails the call. An unknown preset, a cycle between presets, or an `actions`
entry aimed at a rule that is not there is reported on stderr and skipped, and every other rule
still holds. `check.js` reports the same things as `PROBLEM` and exits non-zero.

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

`expect: null` asserts silence. Exit is non-zero if any rule is dead or any
case disagrees, so this belongs in CI next to the linters.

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
| `tools` | Which tools the rule applies to. Defaults to `["Edit", "Write"]`. |
| `path` | Substring of the file path. |
| `pathRegex` | Regular expression against the file path. |
| `command` / `commandRegex` | The same, against a Bash command. Needs `"tools": ["Bash"]`. |
| `content` / `contentRegex` | Matched against the whole tool input, so it sees the text being written. |
| `action` | `"block"` (default) or `"warn"`. |

At the top level, beside `rules`:

| Field | Meaning |
|---|---|
| `extends` | A preset name, or a list of them. See [Presets](#presets-choosing-a-level-of-strictness). |
| `actions` | `{ "rule-id": "block" \| "warn" \| "off" }` for rules inherited from a preset. |
| `description` | Free text. Ignored by the engine. |

Conditions are ANDed — `path` plus `content` fires only when both match, which is how you write a
narrow rule like "not this flag, in these files" without banning a whole directory. A rule that
declares no conditions matches nothing rather than everything.

Paths are resolved to absolute and normalised to forward slashes before matching, so one pattern
covers POSIX, Windows and UNC paths alike.

See `examples/agent-guard.example.json` for every shape in one file.

## Promoting a rule instead of guessing

Start a candidate as `"action": "warn"`. It prints its message and records a `WARN` line in
`.claude/agent-guard.log`, but lets the call through. After a week the log says whether it fires on
real work or only gets in the way — then promote it to blocking, or delete it. The point is to
decide on evidence rather than on impression.

## Escape hatch

`AGENT_GUARD_OFF=1` turns every rule into a pass and records a `BYPASS` line. For the genuine
exception, not for a rule that is merely inconvenient — if it is inconvenient, fix the rule.

## Failure behaviour

Every failure path allows the call: unparseable input, a missing or malformed rules file, a broken
regex in one rule. A guard that wedges a session is worse than one that misses a case. A malformed
rules file complains on stderr so it cannot disarm everything in silence.

## Tests

```bash
node scripts/selftest.js
```

36 cases covering both path conventions, tool scoping, the warn action, the escape hatch, every
fail-open path, and how presets resolve: order, replacement, `actions`, diamonds and cycles. Run it
after touching the engine.

A preset is checked with its own cases:

```bash
node scripts/check.js --rules presets/baseline.json --cases presets/baseline.cases.json
```
