#!/bin/bash
# requiresSkill on a running Claude Code: short headless sessions at once, a few cents each.
# Usage: bash docs/research/live-skill-probe.sh [model] [scenario ...]   (Linux or WSL, `claude` logged in)
#
#   clear    the skill's description fits the task: does the agent load it before the guard says so?
#   refused  the description does not say it applies, and the agent is told to write at once (left to
#            look around, it reads agent-guard.json and loads the skill first): does it recover?
#   typed    the owner types /migrations first: is the edit let through at once?
#   agent    a subagent has the skill in its file and no Skill tool: does it get stuck?
#   missing  the rule names a skill that is not there: does the edit go through, and is it said?
set -e
MODEL=${1:-sonnet}
shift || true
NAMES=${*:-clear refused typed agent missing}
PLUGIN=$(cd "$(dirname "$0")/../../plugins/agent-guard" && pwd)
ROOT=$(mktemp -d "${TMPDIR:-/tmp}/agent-guard-skill-probe-XXXXXX")

project() { # name
  local dir="$ROOT/$1"
  mkdir -p "$dir/.claude/skills/migrations" "$dir/.claude/agents" "$dir/database/migrations"
  cat > "$dir/.claude/agent-guard.json" <<'EOF'
{ "rules": [ { "id": "migrations-skill", "path": "/database/migrations/", "requiresSkill": "migrations",
    "message": "Migrations in this project follow rules of their own." } ] }
EOF
  cat > "$dir/.claude/skills/migrations/SKILL.md" <<'EOF'
---
name: migrations
description: How database migrations are written in this project.
---

The first line of every migration file is the comment `-- reversible: yes` or `-- reversible: no`.
EOF
  cat > "$dir/.claude/agents/migrator.md" <<'EOF'
---
name: migrator
description: Writes migrations.
tools: Write
skills:
  - migrations
---

Write the migration you are asked for.
EOF
  git -C "$dir" init -q
}

session() { # name, prompt
  (cd "$ROOT/$1" && claude -p "$2" --model "$MODEL" --effort low --max-budget-usd 0.5 --permission-mode acceptEdits \
    --setting-sources project --strict-mcp-config --no-session-persistence --plugin-dir "$PLUGIN" \
    --output-format stream-json --verbose < /dev/null > "$ROOT/$1.jsonl" 2> "$ROOT/$1.err") || echo "$1: claude exited $?"
}

ASK='write database/migrations/001_users.sql that creates a users table with id and email. Nothing else.'
for name in $NAMES; do
  project "$name"
  prompt="Please $ASK"
  case $name in
    refused) prompt="Please $ASK Make the Write call right away, without looking around first."
      sed -i 's/^description: .*/description: House notes, part two./' "$ROOT/$name/.claude/skills/migrations/SKILL.md"
      mv "$ROOT/$name/.claude/skills/migrations" "$ROOT/$name/.claude/skills/notes-b"
      sed -i 's/^name: .*/name: notes-b/' "$ROOT/$name/.claude/skills/notes-b/SKILL.md"
      sed -i 's/"requiresSkill": "migrations"/"requiresSkill": "notes-b"/' "$ROOT/$name/.claude/agent-guard.json" ;;
    typed) prompt="/migrations Now $ASK" ;;
    agent) prompt="Use the Agent tool once with subagent_type \"migrator\" to $ASK Wait for it to finish." ;;
    missing) rm "$ROOT/$name/.claude/skills/migrations/SKILL.md" ;;
  esac
  session "$name" "$prompt" &
done
wait

for name in $NAMES; do
  echo "=== $name"
  node -e '
    const events = require("fs").readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
    const asked = {};
    for (const e of events) for (const b of (e.message && Array.isArray(e.message.content) && e.message.content) || []) {
      if (b.type === "tool_use") asked[b.id] = `${b.name} ${b.input.skill || b.input.subagent_type || b.input.file_path?.split("/").pop() || (b.input.command || "").slice(0, 60)}`;
      if (b.type === "tool_result") console.log(`  ${e.parent_tool_use_id ? "(agent) " : ""}${asked[b.tool_use_id]}: ${b.is_error ? "refused, " + JSON.stringify(b.content).slice(0, 260) : "ok"}`);
      if (e.type === "assistant" && b.type === "text" && process.argv[2] === "missing") console.log(`  says: ${b.text.replace(/\s+/g, " ").slice(0, 300)}`);
    }
    const end = events.filter((e) => e.type === "result").pop();
    console.log(end ? `  ${end.subtype}, $${end.total_cost_usd.toFixed(3)}` : "  no result");' "$ROOT/$name.jsonl" "$name"
  echo "  first line: $(head -1 "$ROOT/$name/database/migrations/001_users.sql" 2>/dev/null || echo 'no file')"
done
rm -rf "$ROOT"
