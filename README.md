# ai-skills

A pack of skills for Claude Code. Each one lives in `skills/<name>/SKILL.md`.

| Skill | What it does |
|---|---|
| [`/handoff`](skills/handoff/SKILL.md) | Moves the current work into a fresh session instead of compacting |
| [`/timewarp`](skills/timewarp/SKILL.md) | Dates Claude's commits, and the files in them, by a timeline of your own |
| [`/recap`](skills/recap/SKILL.md) | Tells what was done over a day or a week in every project, in a style of your own |

[![Tests](https://github.com/vlukyanets/ai-skills/actions/workflows/test.yml/badge.svg)](https://github.com/vlukyanets/ai-skills/actions/workflows/test.yml)

## Install

From this folder, link a skill into your personal skills so it works in every project:

```bash
ln -s "$PWD/skills/handoff" ~/.claude/skills/handoff
```

Edits to `SKILL.md` take effect right away. Start a new session after changing anything in `hooks/`.

## /handoff

```
/handoff                      write the handoff and switch
/handoff finish the parser    same, with a focus for the next session
/handoff resume               continue from the newest handoff
/handoff resume <file>        continue from a specific one
/handoff list                 the newest handoff of every project
/handoff panel                the same in a panel beside the chat
/handoff done                 mark this project's work finished, so list leaves it out
/handoff done off             take that back
/handoff auto                 from now on, hand off instead of compacting
/handoff auto off             back to normal compaction
/handoff auto always          the same in every conversation
/handoff auto always off      only where you typed /handoff auto
/handoff auto off project     never in this project, whatever always says
/handoff auto on project      always in this project
/handoff auto at 60           hand off between turns from 60% of the context (70 by default)
/handoff auto at off          only when the context is full
/handoff status               is auto mode on, here and in every conversation
```

Handoffs are saved in `~/.claude/handoffs/<project>/`, outside the project, where `<project>` is its path with `-` for `/` (`/home/ann/shop` becomes `-home-ann-shop`). Each new handoff deletes the ones older than 30 days, in every project, but always keeps each project's newest. The age is Claude Code's own `cleanupPeriodDays` setting, which also decides how long it keeps old conversations. To keep a handoff for good, rename it so it no longer starts with a date. Claude Code protects `~/.claude`, so `/handoff` may ask you to approve the write; auto mode below does not ask. In the desktop app the new session starts by itself. In a terminal, type `/clear`, then `/handoff resume`.

### All projects at a glance

`/handoff panel`, or `Show handoffs of all projects` in the right-click menu of the desktop app, opens a panel with every project: those waiting for you first, then those in progress, then the last ones done. Each shows a line Claude wrote for you: what it is about, and what comes next. `Done` and `Reopen` do the same as `/handoff done` and `/handoff done off`. Other chats write handoffs too; `Refresh` shows the newest.

### Work still running

Subagents, background commands, monitors and workflows keep running through a handoff.

- `/handoff` first waits for short ones whose result is needed, and leaves servers and long ones running. It never stops anything by itself.
- `/handoff auto` waits for nothing. After the context is cleared, Claude gets the exact list from Claude Code, so it does not start them twice.
- `/handoff resume` checks each one first: finished, still going, or lost.

It also compares the branch and commits with those in the handoff, and Claude tells you what changed in between.

They all end when the Claude Code process they were started in ends. In the desktop app, keep the old session open until they are done.

### Auto mode

`/handoff auto` applies to the current conversation only, and stays on if you resume it. `/handoff auto always` turns it on in every conversation, old and new, in all projects. `/handoff auto off project` leaves out the project you are in, its git worktrees included. What you choose in a single conversation wins over the project, and the project wins over always. When the context fills up, Claude:

1. writes a handoff to `~/.claude/handoffs/<project>/<date>-auto.md`
2. clears the context
3. continues the same task from that file, without waiting for you

In the desktop app, `Auto handoff: on` or `off` at the right under the prompt shows whether it is on. Right-click a message to turn it on or off `here`, the same as typing `/handoff auto` or `/handoff auto off`, or `everywhere`, the same as `/handoff auto always` or `/handoff auto always off`. A terminal shows a `handoff auto` label while it is on.

It does not wait for the context to be full: once it is 70% full, the handoff happens between two turns, when nothing is half done. You see a `/compact as an auto handoff` in the chat, and Claude waits for your next message. If a single turn fills the context, the handoff still happens in the middle of it.

Your newest messages are carried over (very long ones lose their middle), and so are any tool results Claude had not used yet. A short message says so, in your language: what Claude is working on, or what it needs from you. If the handoff cannot be written, normal compaction runs instead. A `/compact` you type yourself always compacts.

This part is a Claude Code mod in `skills/handoff/hooks/`. Run its tests with:

```bash
claude plugin test skills/handoff
```

## /timewarp

```
/timewarp start 2026-12-20 10:00   start the project's timeline there
/timewarp hours 10-19 mon-fri      skip nights and weekends; without days, every day counts
/timewarp hours off                run around the clock
/timewarp +2h                      move it forward (also +30m, +1d)
/timewarp status                   what it reads now, and the last commits
/timewarp off                      back to real time
```

It does nothing until you start it. From then on the timeline runs at the speed of real time, in this project and its git worktrees, in every conversation, until you turn it off. A label at the bottom, such as `Timewarp: 21 Dec 10:40`, shows what it reads; it is brought up to date with each message and command, not every minute. In the desktop app, right-click a message to move the timeline an hour forward or turn it off.

- A commit Claude makes gets the timeline's date as both author and committer date. The files in it get that date as their modification time, except those edited again since.
- Dates never go back and are never in the future. A start before the last commit is refused, and if a later commit appears, such as one you make yourself in a terminal, new ones follow it.
- Your own commits from a terminal keep the real time, and commits already made are never rewritten.
- A command that goes to another repository and commits there gets the timeline's date too, but its files and the log do not.
- If git's dates cannot be set, Claude's git commands are refused instead of committing with the real time.
- The real time of each commit is kept in `~/.claude/timewarp/<project>/log.tsv`, outside the project.

It does not change what others record by themselves: GitHub keeps its own times for pushes, pull requests and CI runs. Git does not store modification times, so those exist on your disk only.

This part is a mod in `skills/timewarp/hooks/`. Run its tests with:

```bash
claude plugin test skills/timewarp
```

## /recap

```
/recap                          today
/recap yesterday                also week, month, 3d, 2026-12-20 or 2026-12-20..2026-12-24
/recap week shop                one project only
/recap week as report           in another style, this once
/recap week, one paragraph      with a wish for this recap only
/recap style                    the styles, and which one is the default
/recap style report             make it the default
/recap style new boss <text>    create your own from a description, or from a finished report you paste
```

It covers every project Claude Code still has a conversation for. A mod collects the facts and Claude only words them:

- your own commits, by the repository's `user.email`, on all branches, each counted once after a rebase. Those dated by `/timewarp` count at their real time.
- what is not committed or not pushed
- the newest handoff: where the work stands and what comes next, unless it is marked done
- titles of conversations, which show work without commits. Their text never reaches the recap. What was found in each is remembered, so only the first recap has to go through them all.

A day runs from 04:00 to 04:00, so work past midnight counts for the evening before. `week` is the last 7 days and `month` the last 30. Claude Code deletes old conversations after `cleanupPeriodDays` (30 by default), so older periods may miss projects.

### Styles

| Style | For |
|---|---|
| `brief` | yourself: what was done and where you stopped. The default |
| `report` | a client or a manager: finished results in plain words |
| `standup` | a daily standup: done, next, blocked |

Your own live in `~/.claude/recap/styles/<name>.md` and work in every project. One named like a built-in style replaces it. A style is plain text, with a sample if you like:

```markdown
For my boss. Formal, 10 lines at most, no branches or unfinished work.

## Sample
**Shop**: customers can now use coupons
- fewer abandoned carts expected
```

It sets the tone, language, length, sections and layout, but never the facts. Claude Code protects `~/.claude`, so creating a style may ask you to approve the write.

The mod is in `skills/recap/hooks/`. Run its tests with:

```bash
claude plugin test skills/recap
```
