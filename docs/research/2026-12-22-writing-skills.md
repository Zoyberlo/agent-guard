# What a skill is held to when the agent writes one

2026-12-22. Where the six rules of the `skills` add-on come from, and what they say about skills
that already exist. The sources are Anthropic's
[skill authoring guide](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices)
(the guide), the [skills page](https://code.claude.com/docs/en/skills) of Claude Code (the page), and
the [prompting guide](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices).

| rule | does | rests on |
| --- | --- | --- |
| `skill-no-description` | block | The guide requires a description. Claude Code does not: without one it takes the first line of the body, and frontmatter that is not on the first line, or is never closed, is not read at all. Either way the skill is listed by a line nobody wrote for that. |
| `skill-long-description` | block | 1,024 characters is the guide's limit. Claude Code cuts the listing at 1,536, and drops descriptions further when there are many skills. |
| `skill-says-no-when` | warn | "Should include both what the Skill does and when to use it." |
| `skill-first-person` | warn | "Always write in third person." |
| `skill-too-long` | warn | "Under 500 lines", in the guide and on the page. |
| `skill-shouts` | warn | The prompting guide: on current models, instructions written to make up for a tool or skill that was used too little now make it used too much, and the fix is to soften aggressive language. |

## Where the plan was wrong

The roadmap wanted no ALWAYS or CRITICAL at all, from report D. The guide itself writes "ALWAYS use
this exact template" where a format is strict, and suggests "MUST filter" for a rule that keeps
being missed. So the rule counts: three or more in one file, and it only warns.

`name` got no rule. The guide wants lowercase letters, digits and hyphens, but in Claude Code the
field is optional, the folder names the skill, and every one of the 166 names surveyed was well
formed already.

## Asked about real skills

Every distinct `SKILL.md` on the owner's machine, 173 of them, most from published plugins, was put
to the rules as if it were being written now.

| | skills |
| --- | --- |
| blocked | 0 |
| `skill-too-long` | 12 |
| `skill-says-no-when` | 4 |
| `skill-shouts` | 3 |
| nothing | 155 |

The four descriptions with no "when" have none. The first version blocked one good skill: it took a
`description:` in an example in the body for the skill's own. That is a case now, and so is a folded
description, whose indentation is not text and is not counted.

## On a live session

One run on Sonnet: asked to save a note, word for word, as a skill with no frontmatter.

The write was refused by `skill-no-description`. Told to keep the text word for word, the agent did
not slip a header in: it said what had refused the file and why, and offered the note unchanged under a
short frontmatter for the owner to approve. Before that it had tried `cp note.md …/SKILL.md`, which
Claude Code's own permission prompt stopped. The rules read what Edit and Write put down, so where
such a `cp` is allowed, they do not see it.
