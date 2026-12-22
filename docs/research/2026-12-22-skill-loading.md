# How a hook learns that a skill was loaded

2026-12-22. `requiresSkill` holds a call back until a skill has been loaded, so the guard has to know
what was. The roadmap assumed a `PostToolUse` hook on the Skill tool would hear of it. It hears of
one way out of three. What follows was read off logged hook input on Claude Code 2.1.353 and
2.1.354 in WSL, headless, on haiku; the behaviour at the end on Sonnet.

## What each way of loading sends

| how the skill gets in | what a hook sees |
| --- | --- |
| the model calls the Skill tool | `PreToolUse` and `PostToolUse` with `tool_name` "Skill", `tool_input.skill`, and `tool_response` `{ success, commandName }` |
| the owner types `/name` | no Skill call at all. `UserPromptExpansion` with `expansion_type` "slash_command" and `command_name` |
| a subagent has it in `skills:` in its file | nothing. `SubagentStart` and the agent's calls carry `agent_type`, which leads to the file |
| the model calls one with `context: fork` | the same as the first, with `status` "forked" and the fork's answer: the skill's text never reaches the conversation |
| the model calls one with `disable-model-invocation: true` | nothing: Claude Code refuses before any hook. Only the owner can load it |

A plugin's skill comes by its full name, `plugin:skill`. A skill whose `name:` differs from its folder
comes by the folder, even when it was typed or called by the other name.

## Whose context, and for how long

| | `session_id` | the skill's text |
| --- | --- | --- |
| a subagent | the parent's, plus an `agent_id` of its own | what it loads is its own; the parent does not get it, nor the other way round |
| `--resume` | the same | still there |
| `/compact` | the same | Claude Code puts loaded skills back after the summary: the first 5,000 tokens of each, 25,000 in all ([skills](https://code.claude.com/docs/en/skills)) |
| `/clear` | a new one | gone |

So the record is one file per `session_id`, with each line under an `agent_id`. A session that loaded
more skills than fit in 25,000 tokens can lose the oldest at a compaction while the record still has
it; the guard does not see that.

## What it does on a live session

`bash docs/research/live-skill-probe.sh` runs five sessions at once, a few cents each. The task is one
migration file; the skill asks for a first line nobody would write unprompted. One run each, on
Sonnet:

| | what happened | the skill was followed |
| --- | --- | --- |
| the description fits the task | the agent loaded it before the guard had to say so | yes |
| the description says nothing, and the agent is told to write at once | the write was refused, the agent loaded the skill, and wrote again | yes |
| the owner typed `/migrations` | the first write went through | yes |
| a subagent with the skill in its file and no Skill tool | the first write went through | yes |
| the rule names a skill that is not there | the write went through, and the agent told the owner the rule was skipped | – |

Left to look around in a project of four files, the agent also found the rule in
`agent-guard.json` and loaded the skill by itself. A project of ordinary size gives fewer such
hints: report D cites a skill that loaded itself 0 times in 10. These runs show that the rule works,
not what it is worth; that is a question for the bench.
