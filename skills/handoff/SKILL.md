---
name: handoff
description: Use when the user types /handoff to move the current work into a fresh Claude Code session instead of compacting, /handoff resume to pick up work handed off earlier, or /handoff auto to hand off by itself whenever the context fills up.
argument-hint: "[focus for the next session] | resume [file] | auto [off]"
disable-model-invocation: true
allowed-tools: Bash(git status *), Bash(git diff *), Bash(git log *), Bash(git rev-parse *), Bash(date *), Bash(ls *), Read(~/.claude/handoffs/**)
---

# Handoff

Move this work to a fresh session through a file the user can read and correct. The next session knows only what the file says.

Arguments: `$ARGUMENTS`

- First word is `resume` → go to **Resume**.
- `auto` or `auto off` → the mod in this skill's folder answers these before you see them. If you are reading this, it is not loaded: tell the user auto mode is **not** on, and that restarting Claude Code should load it. Then stop.
- Anything else → go to **Write**. Non-empty arguments are what the next session should focus on: put that first under Next steps.

**Handoff folder:** `~/.claude/handoffs/<project>/`, where `<project>` is the absolute path of the project root with every `/` replaced by `-` (`/home/ann/shop` → `-home-ann-shop`). If `CLAUDE_CONFIG_DIR` is set, it stands in for `~/.claude`. Never put handoffs in the project itself.

## Write

### 1. Reach a safe stopping point

Finish or back out of a half-made edit, then stop: start no new work. Leave commits, stashes and running processes as they are, and record them.

### 2. Check the current state

Run what applies: `git status --short`, `git diff --stat`, `git log --oneline -5`, `git rev-parse --abbrev-ref HEAD`, `date +%Y-%m-%d-%H%M`. Also list anything this session left running: dev servers, background tasks, subagents, sessions, PRs.

Take test results from output you actually saw. Everything else is unverified, and the file says so.

### 3. Write the file

Path: `<handoff folder>/<YYYY-MM-DD-HHMM>-<topic>.md`. Create it with the Write tool, which makes the folder too; a shell heredoc triggers an extra permission prompt.

Claude Code protects `~/.claude`, so it may ask the user to approve this write. If it is refused, do not look for another way in: save the file in your scratchpad directory, tell the user it is there and may be cleaned up, and use its absolute path everywhere below.

Use this template. Keep every heading, writing "None" where there is nothing. Aim for one page, and refer to files by `path:line` instead of pasting them.

```markdown
# Handoff: <topic>

> **New session, start here.** Read this whole file. Compare "State" with
> `git status` and `git log`; if they differ, trust the repo and tell the user
> what changed. Then say in 2-3 lines where things stand, and start on the first
> next step not marked WAIT. If a detail is missing, search the old transcript
> (grep it, it is large) before asking the user. Talk to the user in the language
> given below, from your first message.

- Language: <the language the user writes in; add any different one they want for code, comments or docs>
- Written: <date and time>
- Directory: <absolute path>, branch <branch>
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
- Still running: <processes, ports, tasks, PRs>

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

### 4. Reread it as the next session

Ask: could I do step 1 from this file alone, without breaking an instruction? Fix what is missing.

### 5. Switch

- **A `start_session` tool exists** (Claude desktop app; it may be deferred, so look with ToolSearch): typing /handoff is the user's request to start the session, so start it now with `initiation: "user_asked"`, `context: "fresh"`, `use_worktree: false`. The prompt is `Read <absolute path> and continue the work it describes.`, written in the user's language. The background is the Goal in a sentence or two. If the call is refused, use the next option.
- **Otherwise**: only the user can clear or open a session. Tell them to type `/clear`, then `/handoff resume <file name>`.

End with the file path, the first next step, anything not verified, and, if there are any, the secrets they must supply again. Then make no more edits here: the new session owns these files now.

## Resume

1. With a file argument, use that file (an absolute path as given; a bare name is in the handoff folder, or else in another project's folder beside it, such as a deleted worktree's). Without one, list the handoff folder and take the newest by name. If the newest few cover different topics, ask which. If there are none, say so and stop.
2. Read it in full and follow its "New session, start here" block.
3. Leave the file in place; the user decides when to delete it.
