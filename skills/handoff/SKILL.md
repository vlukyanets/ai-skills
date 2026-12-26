---
name: handoff
description: Use when the user types /handoff to move the current work into a fresh Claude Code session instead of compacting, /handoff resume to pick up work handed off earlier, /handoff auto to hand off by itself whenever the context fills up, /handoff status to see whether that is on, /handoff list or /handoff panel to see the handoffs of every project, or /handoff done to mark one finished.
argument-hint: "[focus for the next session] | resume [file] | auto [off] | auto always [off] | auto on/off project | auto at <percent>/off | status | list | panel | done [off] [folder]"
disable-model-invocation: true
allowed-tools: Bash(git status *), Bash(git diff *), Bash(git log *), Bash(git rev-parse *), Bash(date *), Bash(ls *), Read(~/.claude/handoffs/**)
---

# Handoff

Move this work to a fresh session through a file the user can read and correct. The next session knows only what the file says.

Arguments: `$ARGUMENTS`

- First word is `resume` → go to **Resume**.
- `auto`, `auto off`, `auto always`, `auto always off`, `auto on project`, `auto off project` or `auto at ...` → the mod in this skill's folder answers these before you see them. If you are reading this, it is not loaded: tell the user auto mode is **not** on, and that restarting Claude Code should load it. Then stop.
- `status` alone → the mod answers this too. If you are reading this, say that auto mode is not loaded, so it is off, and that restarting Claude Code should load it. Then stop.
- `done`, alone or followed by `off` and/or a folder path → the mod answers this too. If you are reading this, put the line `> **Done** <YYYY-MM-DD>` under the title of the project's newest handoff (with `off`, remove it). Then stop.
- `panel` alone → the mod answers this too. If you are reading this, say that the panel needs the mod, and that restarting Claude Code should load it. Then stop.
- `list` alone → the mod answers this too. If you are reading this, list the newest file in each folder beside the handoff folder, newest first: project directory, its "In short" line (or else its title) and age. Then stop.
- Anything else → go to **Write**. Non-empty arguments are what the next session should focus on: put that first under Next steps.

**Handoff folder:** `~/.claude/handoffs/<project>/`, where `<project>` is the absolute path of the project root with every `/` replaced by `-` (`/home/ann/shop` → `-home-ann-shop`). If `CLAUDE_CONFIG_DIR` is set, it stands in for `~/.claude`. Never put handoffs in the project itself.

## Write

### 1. Reach a safe stopping point

Finish or back out of a half-made edit, then stop: start no new work. Leave commits and stashes as they are, and record them.

### 2. Settle running work

Find everything this session still has going. A "Running work" note after this command, if there is one, is the complete list of subagents, background commands, monitors and workflows; without it, use your own knowledge and ListAgents. Add dev servers started some other way, scheduled tasks (CronList) and sessions you started. For each:

- **Its result is needed and it should end within about 5 minutes** (most subagents, builds, tests): wait for it, and record the result instead of the task.
- **It is meant to keep going** (dev server, watcher), or its result is not needed: leave it running and record it.
- **Its result is needed but it will take longer**: ask the user whether to wait or hand off now.

Stop nothing unless the user says so. What you leave running still belongs to this Claude Code process: it ends when the process does, and in the desktop app its finish notices come here, not to the new session. So record a way to check on it without notices: output file, port, PID.

### 3. Check the current state

Run what applies: `git status --short`, `git diff --stat`, `git log --oneline -5`, `git rev-parse HEAD`, `git rev-parse --abbrev-ref HEAD`, `date +%Y-%m-%d-%H%M`. Also note open PRs.

Take test results from output you actually saw. Everything else is unverified, and the file says so.

### 4. Write the file

Path: `<handoff folder>/<YYYY-MM-DD-HHMM>-<topic>.md`. Create it with the Write tool, which makes the folder too; a shell heredoc triggers an extra permission prompt.

Claude Code protects `~/.claude`, so it may ask the user to approve this write. If it is refused, do not look for another way in: save the file in your scratchpad directory, tell the user it is there and may be cleaned up, and use its absolute path everywhere below.

Use this template. Keep every heading, writing "None" where there is nothing. Aim for one page, and refer to files by `path:line` instead of pasting them.

```markdown
# Handoff: <topic>

> **New session, start here.** Read this whole file. Compare "State" with
> `git status` and `git log`; if they differ, trust the repo and tell the user
> what changed. Check each entry under "Running work" before you start anything
> it covers: finished, still going, or lost. Then say in 2-3 lines where things stand, and start on the first
> next step not marked WAIT. If a detail is missing, search the old transcript
> (grep it, it is large) before asking the user. Talk to the user in the language
> given below, from your first message.

- Language: <the language the user writes in; add any different one they want for code, comments or docs>
- In short: <for the user, in the language they write in, 120 characters at most:
  what we are doing, then what comes next or what you need from them. Say it the
  way a colleague would aloud: no branches, commits, file names, numbers of
  issues or other shorthand. All on one line.>
- Written: <date and time>
- Directory: <absolute path>, branch <branch>
- Commit: <full hash of HEAD, or None>
- Old session: `${CLAUDE_SESSION_ID}`, transcript at `~/.claude/projects/*/${CLAUDE_SESSION_ID}.jsonl`

## Goal
<What the user wants in the end, and why.>

## User's instructions
<Every rule, preference and limit still in force, close to their own words.
Where they changed their mind, give only the latest version, marked "(changed)".
Then how they like to work, as far as their corrections and choices showed it,
each marked "(inferred)".>

## State
- Done: <what, and in which files>
- In progress: <exactly where it stopped>
- Uncommitted: <files, or None>
- Verified: <command and the result seen>
- Not verified: <what has never been run or checked>
- Open PRs: <links, or None>

## Running work
<One entry for each background command, monitor, subagent, workflow, scheduled
task, session or server still going, or None:>
- <what it is, and why it was started>: id <id>, output <path>, check with
  <file, port or PID>. When it ends: <what to do with the result>. If it was
  lost: <start again with this command | ask the user first>

## Decisions and dead ends
- <Decision>: <why>
- Tried <approach>: <why it failed>

## Findings
<Facts learned along the way that the next session would otherwise have to work
out again: how the project, tools or environment really behave. For each, how it
is known: seen in a run, read in a file, or told by the user. Leave out what the
code or README makes plain.>

## Next steps
1. <First concrete action: file, command, what done looks like>
2. WAIT (<what the user must approve or answer first>): <action>

## Open questions
<Only what the user has to answer.>
```

Secrets (tokens, passwords, keys): write what the secret is for and that the user has it, never its value.

### 5. Reread it as the next session

Ask: could I do step 1 from this file alone, without breaking an instruction? Fix what is missing.

### 6. Switch

- **A `start_session` tool exists** (Claude desktop app; it may be deferred, so look with ToolSearch): typing /handoff is the user's request to start the session, so start it now with `initiation: "user_asked"`, `context: "fresh"`, `use_worktree: false`. The prompt is `Read <absolute path> and continue the work it describes.`, written in the user's language. The background is the Goal in a sentence or two. If the call is refused, use the next option.
- **Otherwise**: only the user can clear or open a session. Tell them to type `/clear`, then `/handoff resume <file name>`.

End with the file path, the first next step, anything not verified, and, if there are any, the secrets they must supply again. If work was left running, say that it stops when this Claude Code process ends, so in the desktop app this session should stay open until then.

Then make no more edits here: the new session owns these files now. If a finish notice still arrives here, pass the result to the new session with SendMessage if you started it, or else add it to the handoff file under Running work.

## Resume

1. With a file argument, use that file (an absolute path as given; a bare name is in the handoff folder, or else in another project's folder beside it, such as a deleted worktree's). Without one, list the handoff folder and take the newest by name. If the newest few cover different topics, ask which. If there are none, say so and stop. If the one you would take has a `> **Done**` line under its title, that work is finished: say so and ask before going on.
2. Read it in full and follow its "New session, start here" block. A "Repository compared with" note after this command, if there is one, has already compared the branch and commits: tell the user everything it marks CHANGED, check whether that work overlaps with the next steps, and compare its uncommitted files with the handoff's.
3. Before the first next step, check every entry under Running work, using the file, port or PID it names and ListAgents:
   - **Finished**: read the result and use it as the entry says. A subagent's output file is its whole transcript, so read only the end.
   - **Still going**: do not start a second one. You may get no notice when it ends, so check again when you need the result.
   - **Lost** (its process is gone and the output has no proper end): start it again only if the entry says so. Otherwise tell the user and ask.
4. Leave the file in place. Old ones are deleted automatically.
