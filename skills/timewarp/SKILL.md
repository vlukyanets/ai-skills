---
name: timewarp
description: Use only when the user types /timewarp to date Claude's commits, and the files in them, by a timeline of their own instead of the real time.
argument-hint: "start <YYYY-MM-DD> [HH:MM] | hours <10-19> [mon-fri] | hours off | +<2h> | status | off"
disable-model-invocation: true
---

# Timewarp

The mod in this skill's folder answers `/timewarp` before you see it. If you are reading this, it is not loaded: tell the user the timeline is **not** running, that commits would get the real time, and that restarting Claude Code should load it. Then stop. Do not set commit or file dates by hand instead.
