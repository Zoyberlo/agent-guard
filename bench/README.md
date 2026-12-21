# The bench

A rule for accuracy or cost makes a claim, and the bench is how the claim is checked: does Claude
Code, with the rule or add-on, solve the same tasks for less, or solve more of them? A rule goes into
a preset only when it lowers the **cost per solved task** without lowering the solve rate, or raises
the solve rate ([ROADMAP](../ROADMAP.md), 0.5).

A task is a fix from a project's own history, with a test that fails before the fix and passes
after it. The agent starts on the commit before the fix, with a description of the problem, and
only the test judges. Every task runs in every arm, the same number of times, so the arms are
compared in pairs: identical runs differ by a median 22% in cost, so one run per arm says nothing.

## What stays private

The tasks come from the owner's projects, and a round leaves copies of those projects, the agent's
full sessions and the test output on disk. None of it goes into this repository: keep the tasks
file and the results in `bench/private/` (ignored by git) or anywhere outside the repository. What
is published is the harness and the report's aggregate table. The report leaves task ids out
unless `--tasks` asks for them.

## A round, step by step

All commands run from the repository root. Run a round on Linux or WSL, where `claude` is logged
in. The bench works on Windows too, but every command in `setup` and `test` then runs in `cmd.exe`.

1. **Find candidates.** `node bench/bench.js mine <repo> > bench/private/tasks.json` lists the
   commits that change a test together with code and read like a fix (`--all` drops the "reads
   like a fix" filter, `--max N` caps the list). For each candidate it drafts a task.
2. **Edit the tasks.** Fill in `test`, the command that judges, and `setup` if the project needs
   one. Rewrite `prompt` as the problem, the way an issue would put it: a commit message often
   names the fix itself.
3. **Verify.** `node bench/bench.js verify bench/private/tasks.json` checks that each task's
   hidden tests fail before the fix and pass after it. Drop or repair the tasks it calls `BAD`.
   It runs no agent and costs nothing.
4. **Write the experiment** (below), starting from [experiments/example.json](experiments/example.json).
5. **Look before spending.** `node bench/bench.js run <tasks> <experiment> --out bench/private/out --dry`
   prints how many sessions the round will run and the exact `claude` command of each arm.
6. **Run.** The same command without `--dry`. `--stop-after-usd N` ends the round once this
   invocation has spent N dollars. Running the same command again continues where it stopped and
   never repeats a finished session. `--only a,b` runs some tasks only. When the API refuses a
   session, a usage limit say, the round stops there, records nothing for that session and says
   when the limit resets: a refused session says nothing about the arm, and every session after it
   would be refused too.
7. **Report.** `node bench/bench.js report bench/private/out` (with `--base ARM` when the base arm is
   not called `control`).

## Tasks

```json
{
  "defaults": { "setup": "cd backend && composer install -q", "env": { "DB_CONNECTION": "sqlite", "DB_DATABASE": ":memory:" } },
  "tasks": [
    {
      "id": "invoice-rounding",
      "repo": "/home/me/projects/app",
      "fix": "3f2a91c",
      "prompt": "An invoice with three lines of 0.10 shows a total of 0.31.",
      "test": "cd backend && php artisan test --filter=InvoiceTotalTest"
    }
  ]
}
```

| field | |
|---|---|
| `id` | Letters, digits, `.`, `_`, `-`. Names the task's folder in the results. |
| `repo` | A path or URL. A relative path is read from the tasks file's folder. The bench only reads it: it works from its own bare copy. |
| `fix` | The fix commit. The agent starts on its parent, or on `base` if given. |
| `prompt` | What the agent is told. Defaults to the fix commit's message. |
| `tests` | The hidden test files, taken from the fix commit once the agent has finished. Defaults to the test files the fix added or changed. |
| `test` | The command that judges: exit 0 is solved. Runs in the task's checkout. |
| `setup` | Run once per task in the prepared checkout, before any session: installing dependencies, say. |
| `env` | Variables for `setup`, `test` and the session. Point a test database somewhere disposable here. |
| `timeout` | Seconds the test may take; 900 by default. |

Anything in `defaults` applies to every task that does not set it; `env` is merged.

The checkout the agent gets holds the project's history up to the commit it starts on, and nothing
after: `git log --all` cannot show it the fix.

## Experiments

```json
{
  "model": "sonnet",
  "effort": "medium",
  "maxBudgetUsd": 2,
  "runs": 3,
  "arms": {
    "control": {},
    "standard": { "plugin": true, "files": { ".claude/agent-guard.json": { "extends": ["standard"] } } }
  }
}
```

The same for every arm:

| field | default | |
|---|---|---|
| `claude` | `claude` | The command, or a list: command and leading arguments. `AGENT_GUARD_BENCH_CLAUDE` also sets it. |
| `model`, `effort` | `sonnet`, `medium` | An arm may override them, when the model or the effort is what is under test. |
| `maxBudgetUsd` | 2 | Passed as `--max-budget-usd`: a runaway session stops there. |
| `permissionMode` | `acceptEdits` | Edits inside the checkout need no prompt; in a headless session anything that would prompt is denied. See Safety. |
| `sandbox` | `true` | Claude Code's Bash sandbox, set to fail closed. `false` leaves it out. See Safety. |
| `settingSources` | `project,local` | The user's own settings, and the plugins installed for the user, stay out of every arm. |
| `settings`, `args`, `env` | none | Extra settings (passed as `--settings`), extra arguments, extra variables. |
| `runs` | 3 | Runs of each task in each arm. `--runs N` overrides it. |
| `prompt` | `{task}` | A template: `{task}` is the task's prompt. |
| `timeoutSec` | 3600 | A session still running then is killed. |
| `logs` | `.claude/agent-guard.log` | Files where hooks log their verdicts, counted per run. |

What makes an arm different: `plugin` (`true` is this repository's plugin, or a path to another),
`files` (written into the checkout before the session: a string as it is, anything else as JSON),
`copy` (files or folders copied into the checkout, target path to source path, such as a project's
`CLAUDE.md` and the knowledge base it points to; copy from a snapshot, so every run sees the same),
and any of `settings`, `args`, `env`, `model`, `effort`, `prompt`, `logs`. What `files` and `copy`
bring in is left out of the change a run records.

Every session also gets `--strict-mcp-config` (no MCP servers), `--no-session-persistence` and
stream-json output with hook events. The arms run in a different order for each task and run, so a
slow hour does not always fall on the same arm.

## What a run records

One `<arm>.<run>.json` per session, beside the session's stream and the test's output:

- `solved`, and the session's `outcome` (`success`, or how it ended: out of budget, out of turns);
- `costUsd`, `turns`, and `tokens`: `input`, `cacheWrite`, `cacheRead`, `output`;
- `maxPromptTokens`, the largest prompt sent, to tell a session that crossed the long-context line;
- `tools` and `skills`: calls per tool, and each skill loaded;
- `started`: the model, the permission mode and the plugins the session actually started with;
- `hooks`: how often each hook ran and how often it did not exit 0, so a hook that never ran is
  told from one that let everything through;
- `guard`: the verdicts the hooks logged;
- `changed`: files, lines added and lines deleted against the starting commit, leaving out the
  arm's own files and the logs.

## The report

Per arm: runs, solved, **cost per solved task**, the median cost, turns, new input tokens
(uncached plus cache writes), cache reads and output tokens, the plugins loaded, every hook's runs,
calls per tool, and the verdicts logged. Then each arm against the base, in pairs (the same task and
run in both):

- cost: the median paired change, in dollars and in percent, with a two-sided exact Wilcoxon
  signed-rank test; the same test on new input tokens;
- solving: the pairs where only one arm solved the task, with a sign test.

A pair where either session's prompt passed `--long` tokens (200,000 by default) is left out of the
paired tests: past that line a session is billed differently. The report says when the arms did
not start with the same model or permission mode. `--json` prints the numbers instead of the table.

## Cost and safety

A round spends real tokens, or a share of a subscription's limit: each task runs arms × runs
sessions, and each may spend up to `maxBudgetUsd`. Start with `--dry`, then a few tasks with
`--only`, and cap the round with `--stop-after-usd`.

Nobody is there to answer a prompt, so every session is fenced in by its settings, the same in
every arm:

- **Bash runs in Claude Code's sandbox** ([sandboxing](https://code.claude.com/docs/en/sandboxing)):
  it writes only to the checkout and the temp directory. `failIfUnavailable` stops the session at
  startup when the sandbox cannot run, where Claude Code would otherwise run commands outside it,
  and `allowUnsandboxedCommands: false` takes away the retry outside it. On Linux and WSL2 it
  needs `bubblewrap` and `socat` (`sudo apt-get install bubblewrap socat`); it does not run on
  Windows itself. Its network goes through a proxy with nothing allowed, and Unix sockets are
  blocked, so a task's tests should need neither.
- **Edit and Write are not sandboxed.** `acceptEdits` lets them change files in the checkout
  without a prompt; a change anywhere else would need one, and in a headless session it is denied.
  `bypassPermissions` would let them write anywhere.
- **The work directory** (`~/.cache/agent-guard-bench`, or `--work`) is outside the temp
  directory, so a session cannot write to the bare copies or to another task's checkout.

The sandbox limits writes, not reads: a session could still read the owner's projects, history
included. The agent has no reason to look, and it would be the same in every arm.

The checkout is removed after each session (`--keep` keeps it).

## Its own test

`node bench/selftest.js` runs a whole round on a throwaway repository with a stand-in for `claude`:
mine, verify, run, resume, the spending cap and the report, in seconds and for nothing. CI runs it.
