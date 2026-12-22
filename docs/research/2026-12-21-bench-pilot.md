# The bench's first rounds

2026-12-21. The first rounds on [the bench](../../bench/README.md): ten real tasks, two arms, three
runs of each task in each arm. The tasks and the sessions stay private; what follows is aggregate.

## Setup

- **Tasks.** Ten fixes from the owner's Laravel and Vue projects, each with a test that fails
  before the fix and passes after it (`verify`): four backend (PHPUnit), six frontend (Vitest).
  Commit messages such as "line height fixes" say nothing an agent could act on, so each prompt was
  rewritten as the problem, the way an issue would put it, without naming the fix. Tests that need
  the database were left out: the migrations are written for MySQL, and the sandbox blocks its
  socket.
- **Sessions.** Claude Code 2.1.353, `claude-sonnet-5-5` at effort medium, headless, at most $2 a
  session. `acceptEdits` and Claude Code's Bash sandbox set to fail closed, the user's own settings
  and plugins left out, no MCP servers. Every session in both arms started with the same model and
  permission mode.
- **The fence, checked first.** A probe session tried to write outside its checkout: `touch ~/…`
  failed with `Read-only file system`, a Write outside was denied, nothing appeared outside.
  PHPUnit, `php artisan test` and Vitest ran inside the sandbox.

## Round 1: does the guard cost anything?

`control`, no plugin, against `standard`: agent-guard 0.4.0 with `"extends": ["standard"]`.

| | control | standard |
|---|---|---|
| runs | 30 | 30 |
| solved | 21 (70%) | 21 (70%) |
| **cost per solved task** | **$0.336** | **$0.392** |
| median cost per run | $0.204 | $0.232 |
| median turns | 12.5 | 15 |
| median new input tokens | 27,826 | 28,707 |
| median cache reads | 358,116 | 461,689 |
| median output tokens | 5,808 | 7,005 |
| Edit and Write calls per run | 1.57 | 2.47 |

In pairs (the same task and run in both arms, 30 pairs): the median change in cost per run was
**+10.9%, Wilcoxon p = 0.092**; new input tokens p = 0.061. No pair was solved by one arm only.

What the guard did: it blocked nothing. Its hooks ran 442 times (339 on Bash) and all of them exited
0. It warned 15 times: `scripted-edit` 14 times, `heredoc-escapes` once.

Where the cost went, task by task. Six tasks drew a warning; in five of them the guarded arm cost more
(+13% to +45%), in one less (−8%). The four tasks with no warning went −22%, −20%, −5% and +54%:
noise of the size report D warns about. So the guard costs nothing while it is silent; a warning
costs what the agent does about it. `scripted-edit` tells it to make edits with the Edit tool rather
than a script, and Edit and Write calls rose by more than half.

What this does not show:

- that the guard costs 11%: p = 0.09 on ten tasks is a direction, not a result;
- anything about the solve rate: seven tasks were solved in all six sessions and three in none, so no
  pair could disagree. A set with tasks of middle difficulty, or more tasks, is needed for that.

`scripted-edit` has its reason (one scripted cut ate about 85 lines with no git to undo it; a
`.replace()` doubled a 946-line file); the bench now shows what it costs. The next question is
`standard` with `scripted-edit` off against `standard` as it is.

The round took 82 minutes and $15.29 at API prices.

## Round 2: a project's context files

`control` against `context`: the project's own `CLAUDE.md` (48 lines) and `AGENTS.md` (167
lines), with the knowledge base and the manual-check notes they point to (136 files, 1.9 MB),
copied in from one snapshot. `CLAUDE.md` opens by telling the agent to read `AGENTS.md` in full.
No plugin in either arm.

The round was stopped after seven tasks, 19 pairs, once every finished task pointed the same way:
the remaining sessions would have cost the subscription's limit without changing the answer.

| | control | context |
|---|---|---|
| runs | 19 | 19 |
| solved | 13 (68%) | 13 (68%) |
| **cost per solved task** | **$0.325** | **$0.577** |
| median cost per run | $0.224 | $0.361 |
| median turns | 9 | 13 |
| median new input tokens | 31,714 | 46,368 |
| median cache reads | 258,869 | 522,592 |
| Read calls per run | 0.79 | 3.37 |
| Write calls per run | 0.26 | 0.79 |

In pairs: the median change in cost per run was **+82%, Wilcoxon p < 0.001**; new input tokens
p = 0.001. Each of the six tasks finished in both arms cost more with the files, from +35% to
+107%. No pair was solved by one arm only.

The files cost about four-fifths more and did not get one more task past its test. The agent did
what they say: it read `AGENTS.md` and the knowledge base (four times the Read calls) and wrote
more besides. That is more than the 20–23% report D cites for LLM-written context files, and in
the same direction.

What the tests cannot see: these files also ask for formatted code, manual-check notes and a
change kept to what it proves. A test does not measure that, so the round says what the files cost,
not that they are worth nothing. The files are today's, and the tasks start from commits months
older, so some of what they describe was not there yet; both arms worked on the same commits.
The next question is which part of them pays for itself: the same round without the instruction
to read `AGENTS.md` in full, or with only the rules the guard does not already enforce.

The first attempt at this round ran into the subscription's five-hour limit after 12 sessions. The
48 sessions after it returned at once with an API error and no work, and the bench recorded them as
unsolved: the report then read 3 solved of 30 in each arm and a "significant" difference in cost,
both artefacts. The bench now stops the round when the API refuses a session, records nothing for
it, says when the limit resets, and starts from that session on the next run. The round was run
again from the start.

## Round 3: the same files cut short, with the guard

2026-12-22. `full`, the context files of round 2 as they were, against `lean`: one file of 23 lines (1.7 KB
where `CLAUDE.md` and `AGENTS.md` had 13.6 KB), three skills holding what was taken out (running and
testing, handing off, keeping the knowledge base), and agent-guard 0.6.2 with `standard` and the project's
own rules. The knowledge base was the same in both. Claude Code 2.1.354, `claude-sonnet-5-6` at effort
medium. Five tasks, two runs each, chosen among those every earlier session had solved: the round could
show that cutting does harm, not that it helps solve more.

| | full | lean |
|---|---|---|
| runs | 10 | 10 |
| solved | 10 | 10 |
| **cost per solved task** | **$0.634** | **$0.541** |
| median turns | 30 | 25 |
| median new input tokens | 85,129 | 68,037 |
| wrote a test of its own | 8 | 9 |
| ran the tests | 10 | 10 |
| ran the formatter | 4 | 0 |
| wrote manual-check rows | 8 | 0 |

In pairs: the median change in cost per run was **−16.3%, Wilcoxon p = 0.084**; nine pairs of ten were
cheaper, one cost twice as much.

**The saving is work left out, not text left out.** The full files ask for a page of manual checks for the
owner after a finished feature, and the agent wrote it after eight of ten bug fixes. By an estimate from
each request's tokens that took about 22% of the full arm's cost. Without it the median change is −4.8%,
with pairs from −20% to +170%: no difference. The short file says a small fix needs neither the rows nor
the formatter, and the agent did neither. None of the three skills was loaded in any session. So what a context file costs is mostly what it tells the agent
to do. Cutting its words did no harm that these tests could see, and saved little by itself; the thing to
settle, instruction by instruction, is whether the work is wanted. That is likely true of much of round
2's 82% too, which this round did not measure again.

The guard blocked nothing here and warned 13 times in ten sessions, nine of them `rg-misses-hidden`, mostly
where the search named its file or the hidden directory itself. The rule is quiet there now.

## How many sessions a question needs

Identical runs differ by a median 22%, so one run per arm says little, but the tasks differ from
each other more than runs of one task do. A large effect showed in every task by the fourth; the
guard's 11% did not settle in ten. From here a round goes in steps: five tasks at two runs each,
then stop if every task points the same way, or add tasks if they do not. Tasks, not runs per task,
are what to add.
