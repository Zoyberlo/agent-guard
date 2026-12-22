# The rules against 129,000 calls that were really made

2026-12-22. A case says what a rule does to a call somebody thought of. `tools/replay.js` puts the calls
of past Claude Code sessions to the rules instead, as if each were being made now. Asked of 0.6.0,
with the owner's own history on Windows: 1,584 session files, 129,169 different calls. The presets had
passed more than a thousand cases of their own, and several rules were wrong. Counts only; the calls
stay private.

## Before and after

`standard`, share of all calls:

| | 0.6.0 | after the fixes |
| --- | --- | --- |
| blocked | 0.5% | 0.4% |
| asked | 0.3% | 0.3% |
| warned | **12.4%** | **3.8%** |

`baseline` blocked 53 calls and blocks 24 now, each of them what it is for: Docker volumes deleted,
a hard reset, a plain force push.

## What was wrong

| rule | hits | what they were |
| --- | --- | --- |
| `rm-root-or-home` | 10 → 0 | **All false.** The arguments of a command ran on over the end of its line, so `rm a.php` and a `cd /` two lines below read as `rm … /`. Three more were a path in a comment, `del` in Python, and `Join-Path $env:USERPROFILE 'folder'`. |
| `trap-deferred-delete`, and the same in `delete-in-script` | 14 → 0 | All were `TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT`, the usual and safe form. It is left alone now unless the variable is set again. |
| `rm-empty-variable` | 5 → 0 | The variable was set to a path a line above, in plain sight. |
| `wsl-inline-script` | 13,277 → 809 | See below. |
| `git-on-wsl-share` | 224 → 204 | Reading history (`log`, `show`) failed 3 times in 89 and is let through; `status` after another command was missed 62 times and is caught. |
| `curl-pipe-shell` | 6 → 3 | A pipe inside a search pattern, and a guide that shows the command. |
| `invisible-characters` | 48 → 45 | The byte-order mark that Windows PowerShell 5.1 needs at the start of a script. |
| `suppression-added`, `swallowed-error` | 420 → 257 | Throwaway scripts in temp folders. |

A document written with `cat > README.md <<'EOF'` is no longer searched for commands: it runs nothing.
A script written that way still is.

## What the outcomes say

The history also holds how each call ended, so a warning can be set against what happened next.

| | calls | ended in a syntax or quoting error |
| --- | --- | --- |
| no rule matched | 55,469 | 0.6% |
| `wsl … bash -c`, as 0.6.0 warned about it | 13,277 | 1–3% for most forms |
| `wsl … bash -c`, as it warns now | 846 | **14.5%** |
| the same, left alone now | 16,993 | 1.9% |

The trap is real and narrow: a `$` that a shell expands, in a script that reaches `bash` without `-e` or
in double quotes. The rule had been warning about every pipe and redirect.

Three rules earned their place on the same evidence: `heredoc-escapes` (6.6% syntax errors),
`msys-path-conversion` (a path turned into `C:/Program Files/Git/…` in 5%, against 0.1% elsewhere) and
`pkill-self-match` (21.6% failed, against 2.4%).

## What the warnings are worth

Asked later the same day of `standard` as 0.6.2 shipped it, over 165 days: of the calls a rule matched, how
many ended in the failure the rule is about, against all other shell calls.

| rule | calls | its own failure | elsewhere |
| --- | --- | --- | --- |
| `wsl-inline-script` | 879 | 18.4% | 1.4% |
| `pkill-self-match` | 239 | 7.5% | 1.8% |
| `heredoc-escapes` | 296 | 6.8% | 0.6% |
| `msys-path-conversion` | 1,348 | 5.1% | 0.1% |
| `powershell-encoding` | 125 | 4.8% | 3.2% |
| `scripted-edit` | 1,623 | 1.3% | 1.0% |

`scripted-edit` gave three warnings in ten and says nothing about how the call will end; on
[the bench](2026-12-21-bench-pilot.md) it was also where the guarded arm spent more. `formatter-whole-tree`
matched any command that names a formatter. `scratch-in-tmp` matched one tool that is no longer used. Others
fired fewer than thirty times and nothing shows that they helped. Twelve such rules moved to an add-on,
`hints`, and `standard` warns about 2.0% of calls instead of 3.8%.

Three kinds of rule stayed without such proof, on purpose. The ones that guard against a result that only
looks right (`piped-test-gate`, `test-file-deleted`, `suppression-added`, `analyzer-baseline`,
`migration-edit`) cannot show in an exit code. `test-file-deleted` leaves the agent's own probes alone now, and
`suppression-added` leaves documents alone. The ones that block what cannot be undone are insurance: 11 of
`baseline`'s 14 never fired, and a rule that does not fire puts nothing in the context. And
`guard-itself` watches the guard.

Even the best of these warns more often about a call that would have worked than about one that fails.

## What this does not show

One person's work on one machine, most of it Laravel, Vue and WSL. A call the guard would have
stopped is counted, not what the agent would have done instead. And a rule with no hit here is not
a useless one: `rm -rf ~` is in no history because it did not happen.
