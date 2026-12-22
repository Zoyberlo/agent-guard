# Changelog

What changed in each version of the agent-guard plugin, newest first. Rule ids, rule fields and
preset names are a contract: a change to one is listed here, with what a project has to do about
it. "Nothing to do" is said when that is the case.

## 0.8.1 (2026-12-22)

### Fixed

- **`msys-path-conversion` warned about paths Git Bash leaves alone**: inside a quoted script
  (`wsl.exe -- bash -lc "cat /home/me/a"`), after a redirect, and in `//wsl.localhost/...`. It now speaks only of a
  path that is an argument of its own, and of one after a quoted `a|b`, which it used to miss. On 131,000 past calls
  it warns 123 times instead of 1,215; of the calls it still warns about 41% had failed, of those it let go 5%.
- **`database-wipe` lets go of a test database named in the statement itself**: `DROP DATABASE app_test`,
  `dropdb app_test`. The test name must be the whole target: `app_latest`, or a list with another database in it, is
  still blocked, and so is `DROP SCHEMA`.
- **`no-em-dash` and `no-cyrillic` leave scratch files alone**: anything under `tmp`, `temp` or `scratchpad`, as
  `swallowed-error` already did. A quarter of what the two blocked in past sessions was there.
  **What to do:** nothing, unless your project keeps code in a folder of that name. Then add a rule of your own.

## 0.8.0 (2026-12-22)

### Added

- **`/agent-guard:init` and `/agent-guard:migrate` say which rules suit the project, and why.** They put the
  project's own past sessions on this machine to the rules: what each level would have stopped, which
  warnings point at a real trap there, and which show no sign of use. See
  [what suits a project](plugins/agent-guard/README.md#what-suits-a-project). Nothing to do.
- `init.js --off rule,rule` writes those rules as `off` in `actions`.

## 0.7.0 (2026-12-22)

### Changed

- **Twelve warnings left `standard` for a new add-on, `hints`**: `scripted-edit`, `powershell-encoding`,
  `scratch-in-tmp`, `zip-backslashes`, `synthetic-input`, `swallowed-error`, `silenced-install`,
  `gitignore-inline-comment`, `nul-redirect`, `formatter-whole-tree`, `dependency-upgrade` and
  `rg-misses-hidden`. Past sessions showed [no gain from them](docs/research/2026-12-22-past-sessions.md), and
  `standard` warns about half as often without them. `strict`, which blocked or asked on most of them, does not
  have them either.
  **What to do:** nothing, unless you want them. Then add `"hints"` to `extends`. If `actions` in your rules file
  names one of the twelve, take the line out or add `hints`: the guard reports it as aimed at nothing.
- `test-file-deleted` leaves alone what is in `/tmp` or named as a probe (`TmpProbeTest.php`), and
  `suppression-added` leaves documents alone.

### Fixed

- `check.js` wrote every case it asked about into the project's `.claude/agent-guard.log`, among the verdicts on
  real work that the log is for. It writes nothing there now. Lines from earlier runs stay: they come in
  bursts of dozens within a second.
- `rg-misses-hidden` warned about searches that miss nothing: in a named file or directory, with the hidden
  directory named, or on a pipe. It was nine of the guard's 13 warnings in a round of the bench.

## 0.6.2 (2026-12-22)

Found by testing 0.6.1 harder: about 130 ways round the rules, 1,600 made-up projects through
`migrate`, 236 runs of the hooks on broken input, and every rule timed on real and hostile lines.

### Added

- **`wipe-disk`** (`baseline`): `dd of=/dev/sda`, `mkfs`, `wipefs`, `Format-Volume`, `diskpart`.
- **`system-permissions`** (`baseline`): `chmod -R` or `chown -R` on the root or a system directory, and
  `icacls /T` on a drive.
- `rm-root-or-home` also stops a delete of a whole system directory (`/etc`, `/usr`, `C:\Windows`),
  of another user's home (`~deploy`), by `shred`, by `[IO.Directory]::Delete`, and in the other case
  (`remove-item`, `RD /S`, `%userprofile%`).
- `bulk-delete-root-or-home` stops a mirror over a home: `rsync --delete empty/ ~/`, `robocopy /MIR`.

### Fixed

- **A word in front of a command took it past every rule that blocks.** `timeout 60 git push --force`,
  `sudo -u me rm -rf ~`, `nice`, `doas`, `setsid`, `env -i`, `xargs`, `\rm` and `/usr/bin/rm` are seen now.
- `force-push` missed `--mirror` and a quoted `"+main"`; `discard-uncommitted` missed
  `checkout --force` and `switch --discard-changes`.
- `guard-files-by-shell` missed the rules file moved away, emptied by `truncate`, or taken from an older
  commit. `env-read-via-shell` missed `base64 .env`.
- `migrate` let a rule go whose pattern has no end: `push --force` with nothing after it also stops
  `--force-with-lease`, which the preset lets through.

## 0.6.1 (2026-12-22)

The rules were put to 129,000 calls from past sessions
([what came of it](docs/research/2026-12-22-past-sessions.md)). Most of what follows is a false alarm
less; warnings fell from 12.4% of all calls to 3.8%.

### Fixed

- **`migrate` could lose protection without a word.** It let a rule go when a preset stopped the calls
  in the project's cases, and a case may speak for half a rule. Now it also makes up a call for
  every alternative in the rule's own pattern, asks in every environment, and keeps what it cannot
  show. It keeps the level a project is on, never brings in `study-only` unasked, and does not
  write a proposal that is weaker than what was there. If you ran it in 0.6.0, compare with the
  `*.before` files it left.
- **A block may not have held on Windows without Git Bash.** Claude Code runs a hook's command line in
  PowerShell there, which turns exit code 2 into 1. The hooks start `node` directly now, with no
  shell, which needs Claude Code 2.1.139 or newer.
- `init` leaves a `.gitignore` in UTF-16 alone and says so, says plainly what it could not write, and
  tells the model to stop when there is a rules file already.
- `doctor` points out a field the guard does not know.
- A delete after `then`, `do` or `else` was not seen: `if true; then rm -rf ~; fi`. Nor was a quoted
  home inside a quoted script: `bash -c 'rm -rf "$HOME"'`. Every version had both gaps. The first
  is closed for every rule that looks for a command at its start: force pushes, `git clean`, wiped
  databases.
- `rm-root-or-home`, `rm-empty-variable` and `bulk-delete-root-or-home` read the arguments of a
  command on over the end of its line, so `rm a.php` with a `cd /` two lines below was blocked. They
  stop at the line now, unless it is continued, and at a comment.
- `rm-empty-variable` lets a variable pass that the same command has set to a path.
- `trap-deferred-delete` and `delete-in-script` let the usual `TMP=$(mktemp -d); trap 'rm -rf "$TMP"'
  EXIT` pass, unless the variable is set again after the trap.
- `curl-pipe-shell` no longer takes a `|` in a search pattern for a pipe.
- `git-on-wsl-share` lets git read history on the share (`log`, `show`, `blame`), and catches `git
  status` that follows another command there.
- `invisible-characters` allows a byte-order mark at the start of a PowerShell script.
- `suppression-added` and `swallowed-error` leave throwaway scripts in temp folders alone.

### Changed

- `wsl-inline-script` warns only about the forms that break: a `$` that a shell expands, without `-e`
  or in double quotes. Those ended in a syntax error 14.5% of the time, the rest 1.9%.
- **A rule about commands no longer looks into documents**: the text that `cat` or `tee` write to a
  `.md`, `.txt` or `.html` file from a heredoc. A guide may name a command without running it. A rule
  that should look there says `"documents": true`, a new field.

### Added

- `tools/replay.js` puts the calls of your own past sessions to a set of rules and counts what would
  have fired. It is in the repository, not in the plugin.

## 0.6.0 (2026-12-22)

### Added

- **`/agent-guard:init`** starts a rules file: it asks for a level and add-ons, suggests what the
  project shows it needs, and writes nothing before that.
- **`/agent-guard:migrate`** moves a project with rules of its own onto the presets. It judges each rule
  by the project's own cases, shows what goes, what stays and what the owner has to decide, and
  changes nothing until told.
- **`env`**, a new field of a rule and of a case: `"windows"`, `"wsl"`, `"linux"`, or a list. The rule
  holds only where Claude Code runs on such a system. `check.js` asks each rule where it holds;
  `--env` picks one environment.
- **A JSON schema**, `agent-guard.schema.json`. Add its address as `"$schema"` to have an editor
  complete and check the file (see the README). Nothing to do otherwise.

### Changed

- `msys-path-conversion`, `powershell-encoding`, `heredoc-escapes`, `git-on-wsl-share` and
  `wsl-inline-script` hold only on Windows. The traps are Git Bash's and Windows PowerShell's, and
  elsewhere they were false alarms. A project that wants one everywhere copies the rule into its
  own `rules` under the same id, without `env`.
- **`check.js` fails on a field it does not know**, in the project's own file. The guard ignores such a
  field, so a rule with a mistyped condition fired on more than it should. Start a note's name
  with an underscore (`"_note"`).
- `check.js` times a pattern in processor time, so a busy machine no longer makes a good rule `SLOW`.
- `guard-off-in-settings` also stops `AGENT_GUARD_ENV` and `AGENT_GUARD_RULES` in a settings file.

## 0.5.1 (2026-12-22)

### Added

- **`/agent-guard:doctor`**, a command that answers whether the guard is running in this project,
  and if not, why: not installed, turned off, `disableAllHooks`, hooks reserved for the
  organization, an old Node, a broken install, no rules. In a session it is proof and not a guess:
  the guard either saw the doctor's own command or did not. It changes nothing. Nothing to do.

### Changed

- `rm-root-or-home`, `rm-empty-variable` and `delete-in-script` also stop a delete of the hidden files
  alone (`rm -rf ~/.*`, `"$DIR"/.[!.]*`, `~/{*,.*}`): that is `.ssh` and `.aws`, and only the
  plain `*` was caught.
- `bulk-delete-root-or-home` also stops `fd . ~ -X rm`, and a `cd` to the root or a home followed by
  a delete of everything there (`cd ~ && find . -delete`, `cd / && rm -rf *`). A named directory, or
  another `cd` in between, passes.

## 0.5.0 (2026-12-22)

### Added

- **The bench**, `bench/`: measures what a rule or an add-on does to the cost per solved task and
  the solve rate, on fixes from a project's own history, run in pairs. It is not part of the plugin.
  Nothing to do.
- **`baseline`**, now 12 rules: `bulk-delete-root-or-home` stops a delete that takes its targets
  from a search or a listing of the root or a home directory: `find ~ -delete`, `find / -exec rm`,
  `ls ~ | xargs rm -rf`, `gci $HOME | ri -r`. `rm-root-or-home` saw none of them, since the root or
  the home is not an argument of the delete there. A search that starts in a directory under them
  passes. It blocks in every level; a project that runs such a search on purpose sets the rule's id
  to `"off"` in `actions`.
- **`requiresSkill`**, a new field of a rule: the calls it matches are refused until the skill it names
  has been loaded in the conversation, and the message says how to load it. Two new hooks,
  `PostToolUse` on the Skill tool and `UserPromptExpansion`, note what was loaded
  (`scripts/skills.js`). A rule naming a skill that cannot be loaded is reported and skipped. No
  preset uses it yet; nothing to do.
- **`skills`**, a new add-on: a `SKILL.md` the agent writes must have a description, of 1,024
  characters at most. It warns when the description does not say when to use the skill or speaks in
  the first person, when the file runs past 500 lines, and when words in capitals pile up. Add
  `"skills"` to `extends` to use it.
- A case may carry `"loaded": ["skill"]`, and `check.js` then asks as a session that has it.

## 0.4.0 (2026-12-20)

### Added

- **Observe mode.** `"mode": "observe"` in a project's `agent-guard.json` turns every block and ask
  into a warning the model reads, and logs it as `OBSERVE`, so a stricter level can run on a
  project before it bites. The Stop hook shows the owner what it would have sent back instead of
  sending it. `check.js` checks such a project as if it enforced. A preset cannot set the mode,
  and in `standard` the agent cannot switch it on (`guard-off-in-settings`).
- **The engine sees two more tools.** A command run through `Monitor` meets the Bash rules, and a
  notebook cell (`NotebookEdit`) meets the Edit rules: `notebook_path` is read as the path and
  `new_source` as the content.
- **`baseline`**, now 11 rules: `wsl-unregister`, `rm-empty-variable` (`rm -rf "$DIR/"` with `DIR`
  unchecked), `trap-deferred-delete` (a single-quoted trap that deletes a variable read at exit),
  `delete-in-script` (the same deletes written into a script, re-checked at Stop), and
  `tilde-directory` (a directory named `~`).
- **`standard`**, now 55 rules of its own: `guard-files-by-shell`, `installed-plugins`,
  `mcp-server-config` (ask), `mcp-server-add` (ask), `sql-drops-data`, `infra-teardown` (ask;
  `strict` blocks it), `skip-git-hooks`, `gh-repo-delete`, `gh-cannot-undo` (ask),
  `secrets-sent-out`, `test-file-deleted` (warn), `inline-code-delete` (warn).
- **A skill's shell commands are checked.** The guard also runs on `PreSkillShellCommand`, so a
  command a skill runs as it loads meets the `Bash` and `PowerShell` rules. Claude Code cannot ask
  there, so an ask refuses it too.
- **A settings reload that turns the guard off is refused.** A new `ConfigChange` hook,
  `scripts/config.js`, judges a settings file changed on disk mid-session by
  `guard-off-in-settings`. Tested live: without it, `disableAllHooks` written by the shell turned
  the guard off for the rest of the session. Claude Code shows a refused reload to nobody, so the
  Stop hook tells the owner when the turn ends, while the file still has the change.
- The Stop hook logs each line it reports, as `STOP` (or `OBSERVE`).
- `tools/gen-presets.js` writes the presets from readable sources, and CI fails when they differ.
- `THIRD-PARTY-NOTICES.md`, for the secret formats taken from gitleaks.

### Changed

- `baseline`'s rules hold when the command goes through `git.exe`, `cmd /c` or `wsl.exe … -e`, the
  form `git-on-wsl-share` itself recommends. `rm-root-or-home` also knows cmd's `rd` and `del`, a
  profile by path (`C:\Users\<name>`, `/home/<name>`), and a drive or profile seen from WSL
  (`/mnt/c`).
- `guard-off-switch` also stops `claude plugin disable` or `uninstall` of agent-guard and removing
  its marketplace. `guard-off-in-settings` also stops `disableAllHooks`, agent-guard set to false
  under `enabledPlugins`, and observe mode added to `agent-guard.json`.
- `database-wipe` also stops `drizzle-kit push --force` and a Prisma shadow database on a remote
  host.
- `secret-in-content` knows 15 token formats, up from 7: Anthropic, OpenAI, Google, npm, PyPI,
  SendGrid, Telegram, Slack webhooks, and every GitHub token prefix.
- `suppression-added` also warns on a test switched off in pytest, with `.only`, or with Jasmine's
  `fit` and `fdescribe`, and no longer warns on one that was already in the text being replaced.
- The install guide asks for Node 20 or newer. An old Node cannot read the guard's scripts, and
  then no hook runs and nothing says so; tested with Node 8. Nothing to do on a current Node.

Every rule above stops more than it did, except that `suppression-added` no longer warns about a
skip the owner already had. A project that wants an old behaviour
back sets the rule's id in `actions` (`"warn"` or `"off"`), or replaces the rule with its own of
the same id.

## 0.3.0 (2026-12-20)

### Added

- **`standard`**, 43 rules on top of `baseline`: 14 block, 8 ask, 21 warn. Secrets and `.env`
  files, switching the guard off, a pipe hiding a failing test's exit code, PowerShell 5.1 writing
  a BOM, Windows git on a WSL share, `pkill -f` matching its own shell, a formatter run over the
  whole tree, and more, each traced to something that went wrong in a real project.
- **`strict`**, extending `standard`: 20 of its warnings promoted to block or ask, and repository
  state and infrastructure left to the owner (state-changing git, `gh` and `glab`, CI, deploys, new
  tools, new dependencies).
- **Add-ons** beside a level: `english-only`, `no-em-dash`, `plain-commits`, `study-only`,
  `laravel`. `baseline` gains `docker-volumes`.
- **A rule can ask.** `"action": "ask"` opens the owner's permission prompt; the model gets the
  message either way.
- **The Stop hook.** When a turn ends, every blocking content rule is applied again to each line
  added since `HEAD`, untracked files included, so a line written by `sed`, a script or a generator
  is caught. A project's `stopGate` command runs on the uncommitted changes and sends a failure
  back to the model at most `tries` times.
- `check.js` reports a regex that takes too long on a long input as `SLOW`.

### Changed

- A warning reaches the model through `additionalContext`. Before, it went to stderr on exit 0,
  which the model never sees. Nothing to do.
- A `tools` written as one string means that tool, not a substring of the tool's name. A rule that
  relied on the substring (`"tools": "EditWrite"`) names its tools as a list.
- Matching lives in `rules.js`, shared by the guard, the Stop hook and the checker.

## 0.2.0 (2026-12-20)

### Added

- **Presets.** A rules file can `extends` presets that ship with the plugin, set an inherited
  rule's action through `actions`, and replace one by giving its own rule the same `id`.
- **`baseline`**, the first level: a delete aimed at the root or a home directory, a plain force
  push, `git reset --hard` and its relatives, `git clean -f`, hand edits under `.git/`. Every rule
  blocks.
- A project that extends a preset inherits its cases in `check.js`.
- The hook also sees PowerShell.

## 0.1.0 (2026-09-06)

### Added

- The PreToolUse guard: a project-agnostic engine that takes its rules from each repository's
  `.claude/agent-guard.json`, matches them on path, command and content, and blocks or warns.
- `check.js`, which fires every rule through the guard and reports it live, `DEAD`, `SHADOWED` or
  unprovable, and with `--cases` checks what each rule must stop and must leave alone. `--rules`
  checks a rules file before it is installed anywhere.
- `selftest.js`, and CI that runs it and the shipped example rules.
- `AGENT_GUARD_OFF=1`, the owner's escape hatch, logged as `BYPASS`.
