# Tools beside the guard

Should `/agent-guard:init` also suggest other tools for a project? Three were named: Serena, OpenSpec and
Graphify. Checked on 2026-12-22 from their repositories and their own evaluations. None was installed or
run here, so this is about what they show, not about how they work.

| tool | version | what it adds | what its authors measured |
| --- | --- | --- | --- |
| [Serena](https://github.com/oraios/serena) | 2.1.0 | an MCP server: find, rename and edit code by symbol | [agents judging it for themselves](https://github.com/oraios/serena/blob/main/docs/04-evaluation/000_evaluation-intro.md) after about 20 tasks; no solve rate or cost against a control |
| [OpenSpec](https://github.com/Fission-AI/OpenSpec) | 2.4.2 | a proposal, specs, a design and a task list before code is written | nothing in its readme |
| [Graphify](https://github.com/Graphify-Labs/graphify) | 0.9.132 | a graph of the code to query instead of searching, and a hook that points searches at it | [82.0% of key facts against 70.8%](https://github.com/Graphify-Labs/graphify/blob/main/BENCHMARKS.md) for search and read, on six questions about one repository, in its own harness; the rest of the benchmark is about remembering conversations |

## Against what was measured before

[Twelve comparisons](https://github.com/Zoyberlo/repoatlas/blob/main/docs/article.md) of a code index with plain
search are the nearest evidence there is for work like this:

- With a checkout at hand, the index gained nothing in eleven of twelve. It held where the agent had no
  files to search. That speaks against Serena and Graphify as a default.
- An agent given a language-server tool called it 0 times out of 8. A tool that waits to be called is
  easily left alone.
- Two clarifying questions raised accuracy more than every tool together. That speaks for the idea behind
  OpenSpec, to agree on what to build first. It does not speak for its form: up to four documents for a
  change, when paperwork was about a fifth of the cost in [the bench's third round](2026-12-21-bench-pilot.md).

## What is left to try

Claude Code has [language plugins](https://code.claude.com/docs/en/plugins/code-intelligence) of its own, PHP, Go and
TypeScript among them. They give the agent type errors after each edit without being asked, which is the
kind of help that is not ignored. Untested here, above all with Claude Code on Windows and the project on a WSL share.

## Decision

`init` suggests rules and nothing else. A tool gets a line there when it has been shown to help: more solved, or
the same for less, on the bench or over some weeks in one project. Two things to know if one is installed by hand:
OpenSpec's one-line installers pipe a download into a shell, which `curl-pipe-shell` blocks (the npm package
does not), and its usage statistics are on until turned off.
