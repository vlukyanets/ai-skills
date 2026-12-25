# ai-skills

A pack of skills for Claude Code. Each one lives in `skills/<name>/SKILL.md`.

| Skill | What it does |
|---|---|
| [`/handoff`](skills/handoff/SKILL.md) | Moves the current work into a fresh session instead of compacting |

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

It does not wait for the context to be full: once it is 70% full, the handoff happens between two turns, when nothing is half done. You see a `/compact as an auto handoff` in the chat, and Claude waits for your next message. If a single turn fills the context, the handoff still happens in the middle of it.

Your newest messages are carried over (very long ones lose their middle), and so are any tool results Claude had not used yet. If the handoff cannot be written, normal compaction runs instead. A `/compact` you type yourself always compacts.

This part is a Claude Code mod in `skills/handoff/hooks/`. Run its tests with:

```bash
claude plugin test skills/handoff
```
