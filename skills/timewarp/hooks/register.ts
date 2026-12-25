import type { EngineInterface, Register } from 'claude-code'

import { gitDate, nextOpen, parseHours, parseMoment, parseSpan, read, show, showDay, showHours, showShort, touchDate } from './clock'
import type { Timeline } from './clock'

// While a project's timeline is on, git gets its date from the environment, set
// just before each command Claude runs. The command itself is not touched, so
// permission rules see what Claude wrote.

const USAGE = [
  '/timewarp start <YYYY-MM-DD> [HH:MM]   start the timeline there',
  '/timewarp hours 10-19 [mon-fri]        skip everything outside these hours; hours off removes them',
  '/timewarp +2h                          move it forward (also +30m, +1d)',
  '/timewarp status                       what it reads now, and the last commits',
  '/timewarp off                          back to real time',
].join('\n')

const git = async ($: EngineInterface, cwd: string, ...args: string[]) => {
  try {
    const ran = await $.process.run(['git', ...args], { cwd })

    return ran.exitCode === 0 ? ran.stdout.trimEnd() : undefined
  } catch {
    return undefined
  }
}

/** Worktrees share the timeline of the repository they belong to. */
const placeOf = async ($: EngineInterface) => {
  const root = await $.session.root()
  const top = (await git($, root, 'rev-parse', '--show-toplevel')) ?? root
  const shared = await git($, root, 'rev-parse', '--path-format=absolute', '--git-common-dir')

  return { top, project: shared && /[\\/]\.git$/.test(shared) ? shared.replace(/[\\/]\.git$/, '') : top }
}

const load = async ($: EngineInterface, project: string) =>
  (await $.store.get(`project:${project}`)) as Partial<Timeline> | undefined
const save = ($: EngineInterface, project: string, timeline: Partial<Timeline>) =>
  $.store.set(`project:${project}`, timeline)
const isRunning = (timeline?: Partial<Timeline>): timeline is Timeline => timeline?.isOn === true

const headTime = async ($: EngineInterface, top: string) =>
  Number((await git($, top, 'log', '-1', '--format=%ct')) ?? 0) * 1000

/** The date for a commit made now: after the last commit, and never in the future. */
const dateNow = async ($: EngineInterface, top: string, timeline: Timeline) => {
  const now = await $.clock.now()
  const time = read(timeline, now)
  const last = await headTime($, top)

  return Math.floor(Math.min(now, last >= time ? last + 1000 : time) / 1000) * 1000
}

/** Resolves to why it failed, if it did. */
const setDates = async ($: EngineInterface, date: string | undefined) => {
  const author = await $.env.set('GIT_AUTHOR_DATE', date)
  const committer = await $.env.set('GIT_COMMITTER_DATE', date)

  return author.deny ?? committer.deny
}

/** What the label says the timeline reads; undefined while it is off. */
let shown: number | undefined
let isSmallSent = false
/** Whether the desktop app draws the mod's own label, larger than the app's. */
let hasOwnLabel = false
const label = ($: EngineInterface, time: number | undefined) => {
  shown = time
  const small = hasOwnLabel ? undefined : time
  if (small !== undefined || isSmallSent) $.ui.status(small === undefined ? undefined : show(small))
  isSmallSent = small !== undefined
  if (hasOwnLabel) $.ui.invalidate('ui.render')
}

/** Sets what git sees and the label to the project's timeline as it is now. */
const refresh = async ($: EngineInterface) => {
  const { top, project } = await placeOf($)
  const timeline = await load($, project)
  if (!isRunning(timeline)) {
    // Another window may have turned it off. Dates that are not ours stay.
    if (shown !== undefined) await setDates($, undefined)
    label($, undefined)

    return undefined
  }
  const time = await dateNow($, top, timeline)
  const failed = await setDates($, gitDate(time))
  issued.add(time)
  label($, time)

  return { top, project, failed }
}

const logPath = async ($: EngineInterface, project: string) => {
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
  if (!home) throw new Error('no home folder')

  return `${home}/.claude/timewarp/${project.replace(/[^a-zA-Z0-9]/g, '-')}/log.tsv`
}
const readLog = async ($: EngineInterface, path: string) => ((await $.fs.exists(path)) ? String(await $.fs.read(path)) : '')

/** Dates handed to git by this process: they tell its commits from pulled ones. */
const issued = new Set<number>()
/** HEAD up to which commits were looked at. */
let seen: { top: string; head: string | undefined } | undefined
let settling: Promise<unknown> = Promise.resolve()

/** Gives the files of new commits their commit's date, and notes the real time. */
const settle = async ($: EngineInterface, top: string, project: string) => {
  const head = await git($, top, 'rev-parse', '-q', '--verify', 'HEAD')
  const before = seen?.top === top ? seen.head : head
  seen = { top, head }
  if (!head || head === before) return

  const isKnown = before && (await git($, top, 'cat-file', '-e', before)) !== undefined
  const log = await git($, top, 'log', '--reverse', '--format=%H %ct %s', isKnown ? `${before}..${head}` : head)
  const commits = (log ?? '')
    .split('\n')
    .flatMap(line => {
      const [, hash = '', time, subject = ''] = /^(\S+) (\d+) ?(.*)$/.exec(line) ?? []

      return issued.has(Number(time) * 1000) ? [{ hash, time: Number(time) * 1000, subject }] : []
    })
  if (!commits.length) return

  const names = (text: string | undefined) => (text ?? '').split('\0').filter(Boolean)
  // A file edited again since the commit keeps its own time.
  const changed = new Set(names(await git($, top, 'diff', '--name-only', '-z', 'HEAD')))
  for (const { hash, time } of commits) {
    const files = names(
      await git($, top, 'diff-tree', '-r', '--root', '--no-commit-id', '--name-only', '--diff-filter=d', '-z', hash),
    ).filter(name => !changed.has(name))
    for (let i = 0; i < files.length; i += 200) {
      // -c: a file deleted by a later commit must not come back empty.
      await $.process.run(['touch', '-c', '-h', '-t', touchDate(time), '--', ...files.slice(i, i + 200)], { cwd: top })
    }
  }

  const path = await logPath($, project)
  const real = show(await $.clock.now())
  const rows = commits.map(c => `${real}\t${show(c.time)}\t${c.hash.slice(0, 10)}\t${c.subject}\n`)
  await $.fs.write(path, (await readLog($, path)) + rows.join(''))
}

const start = async ($: EngineInterface, text: string) => {
  const { top, project } = await placeOf($)
  const kept = await load($, project)
  const now = await $.clock.now()
  const today = new Date(now)
  const asked = parseMoment(text, kept?.hours?.from ?? today.getHours() * 60 + today.getMinutes())
  if (asked === undefined) return 'Give the start as a date and a time: /timewarp start 2026-12-20 10:00'

  const alt = nextOpen(asked, kept?.hours)
  if (alt > now) return `The timeline cannot be in the future: that is ${showDay(alt)}, and it is ${showDay(now)} now.`
  const last = await headTime($, top)
  if (alt < last) {
    return `Not started: the last commit here is from ${showDay(last)}, so new ones would come before it. Start at that time or later.`
  }
  await save($, project, { ...kept, isOn: true, real: now, alt })
  const failed = (await refresh($))?.failed
  if (failed) {
    await save($, project, { ...kept, isOn: false })
    label($, undefined)

    return `Not started: git's dates cannot be set here (${failed}).`
  }

  return `The timeline of ${project} starts at ${showDay(alt)} and runs on from there. Commits Claude makes in this project, and the files in them, get its dates. Your own commits from a terminal do not. Back to real time with /timewarp off.`
}

const move = async ($: EngineInterface, text: string) => {
  const span = parseSpan(text)
  if (!span) return 'Say how far: /timewarp +2h, +30m or +1d'
  const { project } = await placeOf($)
  const timeline = await load($, project)
  if (!isRunning(timeline)) return 'The timeline is off. Start it with /timewarp start <YYYY-MM-DD> [HH:MM]'

  const now = await $.clock.now()
  const alt = nextOpen(read(timeline, now) + span, timeline.hours)
  if (alt > now) return `Not moved: that would be ${showDay(alt)}, in the future. It reads ${showDay(read(timeline, now))}.`
  await save($, project, { ...timeline, real: now, alt })
  await refresh($)

  return `The timeline now reads ${showDay(alt)}.`
}

const setHours = async ($: EngineInterface, text: string) => {
  const hours = text === 'off' ? undefined : parseHours(text)
  if (!hours && text !== 'off') return 'Give the hours within one day: /timewarp hours 10-19 mon-fri, or /timewarp hours off'
  const { project } = await placeOf($)
  const timeline = await load($, project)
  const { hours: _, ...rest } = timeline ?? {}
  const now = await $.clock.now()
  // What has already passed keeps the hours it passed under.
  await save($, project, {
    ...rest,
    ...(isRunning(timeline) && { real: now, alt: read(timeline, now) }),
    ...(hours && { hours }),
  })
  await refresh($)

  return `${hours ? `Working hours: ${showHours(hours)}. The timeline skips the rest.` : 'No working hours: the timeline runs around the clock.'}${isRunning(timeline) ? '' : ' It is off; start it with /timewarp start <YYYY-MM-DD> [HH:MM]'}`
}

const stop = async ($: EngineInterface) => {
  const { project } = await placeOf($)
  const timeline = await load($, project)
  if (!isRunning(timeline)) return 'The timeline is already off.'
  await save($, project, { ...(timeline.hours && { hours: timeline.hours }), isOn: false })
  await setDates($, undefined)
  label($, undefined)

  return 'The timeline is off. New commits get the real time; the ones already made keep their dates.'
}

const describe = async ($: EngineInterface) => {
  const { top, project } = await placeOf($)
  const timeline = await load($, project)
  const path = await logPath($, project)
  const rows = (await readLog($, path)).split('\n').filter(Boolean).slice(-5)
  const now = await $.clock.now()
  const isAhead = isRunning(timeline) && (await headTime($, top)) > read(timeline, now)

  return [
    isRunning(timeline)
      ? `On for ${project}. The timeline reads ${showDay(await dateNow($, top, timeline))}; it is really ${showDay(now)}.`
      : `Off for ${project}: commits get the real time.`,
    ...(isAhead
      ? [`The last commit is later than the timeline's own ${showDay(read(timeline, now))}, so new ones follow that commit instead.`]
      : []),
    `Working hours: ${timeline?.hours ? showHours(timeline.hours) : 'none, it runs around the clock'}.`,
    ...(rows.length
      ? [
          'Last commits, timeline (real):',
          ...rows.map(row => {
            const [real, alt, hash, ...subject] = row.split('\t')

            return `  ${alt} (${real}) ${hash} ${subject.join(' ')}`
          }),
          `All of them: ${path}`,
        ]
      : []),
  ].join('\n')
}

export const register: Register = on => {
  on('tool.run', { tool: 'Bash' }, async ($, e, next) => {
    const at = await refresh($)
    if (!at) return next(e)
    if (at.failed && /\bgit\b/.test(e.command)) {
      return { deny: `timewarp: git's dates could not be set (${at.failed}), so this would commit with the real time. Tell the user; /timewarp off turns the timeline off.` }
    }
    if (seen?.top !== at.top) {
      seen = { top: at.top, head: await git($, at.top, 'rev-parse', '-q', '--verify', 'HEAD') }
    }

    const ran = await next(e)
    // One at a time: calls that ran side by side would note the same commits twice.
    settling = settling.then(() => settle($, at.top, at.project)).catch(() => {
      $.ui.toast('timewarp: the commit has its date, but its files or the log could not be updated')
    })
    await settling

    return ran
  }).catch(($, e, next) =>
    next.called ? next(e) : { deny: 'timewarp: the timeline could not be read, so the command was not run. Tell the user; /timewarp off turns it off.' },
  )

  // Also covers what runs git without Bash, and a label missed at the start.
  on('session.start', async ($, e, next) => {
    await refresh($).catch(() => undefined)

    return next(e)
  })
  on('session.attach', async ($, e, next) => {
    await refresh($).catch(() => undefined)

    return next(e)
  })
  on('turn.start', async ($, e, next) => {
    await refresh($).catch(() => undefined)

    return next(e)
  })

  // Text at the right under the desktop app's prompt. Not a button: the app puts a
  // background behind every button in that place.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    if (e.surface !== 'desktop') return next(e)
    const beneath = await next(e)
    if (!hasOwnLabel) {
      hasOwnLabel = true
      // The app's small label, if it was sent before, would say it twice.
      if (isSmallSent) $.ui.status(undefined)
      isSmallSent = false
    }
    if (shown === undefined) return beneath
    const { Box, Text } = $.ui.resolve(e)
    // Another mod's label may stand before this one.
    const mark = beneath.type === 'engine' ? '' : '· '

    return Box({ gap: 'sm', children: [beneath, Text({ children: [`${mark}Timewarp: ${showShort(shown)}`] })] })
  })

  // In the menu a right-click opens in the conversation, while the timeline runs.
  on('ui.render', { component: 'ContextMenu' }, async ($, e, next) => {
    if (shown === undefined) return next(e)
    const { Box, Button } = $.ui.resolve(e)
    // The label shows that it worked; a refusal has to be said.
    const press = (act: () => Promise<string>, done: RegExp) => async () => {
      const said = await act().catch(error => `Failed: ${error instanceof Error ? error.message : error}`)
      if (!done.test(said)) $.ui.toast(said)
    }

    return Box({
      flexDirection: 'column',
      children: [
        Button({ key: 'hour', label: 'Timewarp: 1 hour forward', onPress: press(() => move($, '1h'), /^The timeline now/) }),
        Button({ key: 'off', label: 'Timewarp: turn off', onPress: press(() => stop($), /^The timeline is/) }),
      ],
    })
  })

  // Linked as a skill the command is `timewarp`; installed as a plugin it carries the plugin's name too.
  on('command.run', { command: /^(timewarp:)?timewarp$/ }, async ($, e) => {
    const args = e.args.trim().toLowerCase()
    const [word = '', ...rest] = args.split(/\s+/)
    const value = rest.join(' ')
    try {
      if (!args || args === 'status') return { text: await describe($) }
      if (word === 'start') return { text: await start($, value) }
      if (word === 'hours' && value) return { text: await setHours($, value) }
      if (args === 'off') return { text: await stop($) }
      if (args.startsWith('+')) return { text: await move($, args.slice(1).trim()) }

      return { text: USAGE }
    } catch (error) {
      return { text: `Failed: ${error instanceof Error ? error.message : error}` }
    }
  })
}
