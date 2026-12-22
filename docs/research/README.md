# Research

What the roadmap rests on. The reports are kept as they arrived, in Ukrainian, so a claim can be
traced to where it came from. They were written by AI assistants with web search and are leads,
not facts: [the verification](2026-12-20-verification.md) says which claims were checked and how
they came out.

| file | what it is |
| --- | --- |
| [2026-12-20-brief.md](2026-12-20-brief.md) | The brief given to each assistant: what agent-guard is, ten questions, the answer format. |
| [2026-12-20-report-a-existing-rules.md](2026-12-20-report-a-existing-rules.md) | Report A. Existing rule sets and hooks, answers to all ten questions, 16 rules it thought missing. Could not open this repository, so about a third of those already existed. |
| [2026-12-20-report-b-hooks-policy-secrets.md](2026-12-20-report-b-hooks-policy-secrets.md) | Report B, short. Hook exit codes, `onFailure`, bypass mode, OPA and Cedar, secret scanners. |
| [2026-12-20-report-c-libraries-and-incidents.md](2026-12-20-report-c-libraries-and-incidents.md) | Report C. cc-safety-net, config protection, incidents of 2025–2026, distribution channels. |
| [2026-12-20-report-d-token-economy.md](2026-12-20-report-d-token-economy.md) | Report D, on a different question: saving tokens in Claude Code without losing accuracy, and what of it hooks can enforce. |
| [2026-12-20-os-split-note.md](2026-12-20-os-split-note.md) | A design note on separate rule sets for Windows, WSL and Linux, written from this repository at `e93ef86`. Found the `wsl.exe … -e git` and `/mnt/c` gaps. |
| [2026-12-20-verification.md](2026-12-20-verification.md) | What was checked, how, and the result: gaps probed through the presets, Claude Code claims against the docs, repository facts, timings. |
| [probe.js](probe.js) | Re-runs the gap probes against the presets as they stand: `node docs/research/probe.js`. |
| [2026-12-20-live-session.md](2026-12-20-live-session.md) | What a running Claude Code showed: block and ask in each permission mode, the input of `PreSkillShellCommand` and `ConfigChange`, and the guard holding there. |
| [live-probe.sh](live-probe.sh) | Re-runs those sessions headless on haiku, for a few cents: `bash docs/research/live-probe.sh`. |
| [2026-12-22-past-sessions.md](2026-12-22-past-sessions.md) | The rules put to 129,000 calls from past sessions: which were wrong, and what the outcomes say. |
| [2026-12-22-writing-skills.md](2026-12-22-writing-skills.md) | Where the `skills` add-on's rules come from, and what they say about 173 real skills. |
| [2026-12-22-skill-loading.md](2026-12-22-skill-loading.md) | What hooks receive when a skill is loaded, by the model, the owner or a subagent, and `requiresSkill` on a live session. |
| [live-skill-probe.sh](live-skill-probe.sh) | Re-runs the `requiresSkill` sessions, for a few cents each: `bash docs/research/live-skill-probe.sh`. |
| [2026-12-21-bench-pilot.md](2026-12-21-bench-pilot.md) | The bench's first rounds on ten real tasks, aggregate only: what the `standard` guard costs, a project's context files, and the same files cut short. |
| [2026-12-22-tools-beside-the-guard.md](2026-12-22-tools-beside-the-guard.md) | Serena, OpenSpec, Graphify and Claude Code's own language plugins: what each measured, and why `init` suggests none. |

A new round of research goes in as `YYYY-MM-DD-…` files beside these, with its own verification.
