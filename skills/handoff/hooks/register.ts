import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionMessage } from 'claude-code'

import type { AutoMode, RunningTask } from '../types'

// `/handoff auto` turns this on for one conversation, `/handoff auto always` for all. While it is on, an
// automatic compaction becomes a handoff: the model writes the handoff file,
// and the conversation restarts holding only that file. Everything else,
// including a typed /compact, stays the engine's own.
const AUTO = { plugin: 'handoff', key: 'auto' } as const
/** `/handoff auto always`, kept across conversations. */
const ALWAYS = 'always'

/**
 * `/handoff auto at 60`: how full the context may get, in percent, before a
 * handoff between two turns. A full context waits for nobody and can come in the
 * middle of a step; between turns nothing is half done.
 */
const EARLY = 'early'
const EARLY_DEFAULT = 70
const earlyAt = async ($: EngineInterface) => {
  const at = await $.store.get(EARLY).catch(() => undefined)

  return at === false ? undefined : typeof at === 'number' ? at : EARLY_DEFAULT
}

/**
 * Marks the /compact this mod asks for. `$.session.compact` would be plainer, but
 * it is refused in the desktop app, where a compaction is always a command.
 */
const EARLY_COMPACT = 'as an auto handoff'

/** Worktrees share the setting of the repository they belong to. */
const projects = new Map<string, string>()
const projectOf = async ($: EngineInterface) => {
  const root = await $.session.root()
  const known = projects.get(root)
  if (known) return known
  const shared = await ask($, root, 'rev-parse', '--path-format=absolute', '--git-common-dir')
  const main = shared?.replace(/[\\/]\.git$/, '')
  // A folder inside a repository is a project of its own; only a worktree is mapped.
  const top = main && main !== shared ? await ask($, root, 'rev-parse', '--show-toplevel') : undefined
  const project = main && top === root ? main : root
  projects.set(root, project)

  return project
}
const projectKey = (project: string) => `project:${project}`

/** What was chosen in this conversation, or else for the project, or else for all. */
const isAuto = async ($: EngineInterface) => {
  const here = (await $.state.get(AUTO)).value
  if (typeof here === 'boolean') return here
  try {
    const project = await $.store.get(projectKey(await projectOf($)))

    return typeof project === 'boolean' ? project : (await $.store.get(ALWAYS)) === true
  } catch {
    return false
  }
}

/** The answer to `/handoff status`. */
const describeStatus = async ($: EngineInterface) => {
  const here = (await $.state.get(AUTO)).value
  const always = await $.store.get(ALWAYS).then(
    value => (value === true ? 'on' : 'off'),
    () => 'unknown, the setting could not be read',
  )
  const early = await earlyAt($)
  const project = await projectOf($)
  const forProject = await $.store.get(projectKey(project)).catch(() => undefined)
  const isSet = typeof forProject === 'boolean'
  const why =
    typeof here === 'boolean'
      ? `set here with /handoff auto${here ? '' : ' off'}`
      : `nothing set here, so it follows the setting for ${isSet ? 'this project' : 'every conversation'}`

  return [
    `This conversation: auto handoff is ${(await isAuto($)) ? 'on' : 'off'} (${why}).`,
    `This project (${project}): ${isSet ? (forProject ? 'on' : 'off') : 'not set'}.`,
    `Every conversation on this computer: ${always}.`,
    `Between turns it hands off ${early ? `from ${early}% of the context` : 'never, only when the context is full'}. Change that with /handoff auto at <percent>|off.`,
    'Change it with /handoff auto [off] here, /handoff auto on|off project, or /handoff auto always [off] everywhere.',
  ].join('\n')
}

/** Shown after the mod's name, so together it reads "handoff auto". */
const STATUS = 'auto'
let isShown = false
/** Whether the desktop app draws the mod's own label, which says the same and more. */
let hasOwnLabel = false
const showStatus = async ($: EngineInterface) => {
  const isOn = !hasOwnLabel && (await isAuto($))
  // Clears only a label of its own: `always off` may have come from another window.
  if (isOn || isShown) $.ui.status(isOn ? STATUS : undefined)
  isShown = isOn
  // It follows what was typed here, and settings changed in another window.
  if (hasOwnLabel) $.ui.invalidate('ui.render')
}

/** The same choice as typing /handoff auto or /handoff auto off. */
const setHere = async ($: EngineInterface, isOn: boolean) => {
  await $.state.set(AUTO, isOn satisfies AutoMode, { lasts: 'transcript' })
  await showStatus($)
}

/** What /handoff auto always [off] does. Resolves to what it says. */
const setAlways = async ($: EngineInterface, isOn: boolean) => {
  await $.store.set(ALWAYS, isOn)
  if (isOn) await $.state.set(AUTO, null, { lasts: 'transcript' })
  await showStatus($)
  const here = await isAuto($)

  return isOn
    ? `Auto handoff is on for every conversation, except where you typed /handoff auto off or /handoff auto off project. In this one it is ${here ? 'on' : 'off, because of this project'}. Turn it off with /handoff auto always off.`
    : `Auto handoff is no longer on for every conversation, only where you turned it on for a conversation or a project. In this one it is ${here ? 'still on; turn it off with /handoff auto off' : 'off'}.`
}

/** Long enough to read two sentences; the engine's own 4 seconds are not. */
const TOAST_MS = 10_000
/** What a handoff is about, in the line written for the user; the title is for Claude, so only up to its first aside. */
const summaryOf = (text: string) => {
  const written = /^- In short:\s*([^<\s].*)$/m.exec(text)?.[1]
  const title = /^# Handoff:\s*(.+)$/m.exec(text)?.[1]?.split(/;| \(/)[0]

  return { isWritten: written !== undefined, summary: shorten(written ?? title ?? '') }
}
const shorten = (text: string) => {
  const line = text.replace(/[`*]/g, '').trim()

  return line.length > 200 ? `${line.slice(0, 200).replace(/\s+\S*$/, '')}…` : line
}

/** What the user is told once the context is cleared: Claude's own words for it, or else ours. */
const describeHandoff = (reply: string, text: string, isEarly: boolean) => {
  const message = /^Message:\s*([^<\s].*)$/m.exec(reply)?.[1]
  if (message) return shorten(message)
  const { summary } = summaryOf(text)

  return `${isEarly ? 'Long chat tidied up.' : 'Long chat tidied up, still working.'}${summary && ` ${summary}`}`
}

// Kept for this process only: background work ends with it.
const running = atom({ plugin: 'handoff', key: 'running' } as const, [] as readonly RunningTask[])
/** Bookkeeping only: a failure here must never fail the tool call it follows. */
const track = async (
  $: EngineInterface,
  change: (tasks: readonly RunningTask[]) => readonly RunningTask[],
) => {
  try {
    await update($, running, change)
  } catch {
    // The next end of turn sets the list right.
  }
}
const started = ($: EngineInterface, task: RunningTask) =>
  track($, tasks => [...tasks.filter(t => t.id !== task.id), task])
const ended = ($: EngineInterface, ids: readonly string[]) =>
  track($, tasks => tasks.filter(t => !ids.includes(t.id)))

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}\n[cut]` : text

/** Keeps both ends: a long paste often has the request before or after it. */
const ends = (text: string, max: number) =>
  text.length > max
    ? `${text.slice(0, max / 2)}\n[middle cut, see the old transcript]\n${text.slice(-max / 2)}`
    : text

/** The rows the fork may not have seen: it replays the last request only. */
const latestRows = (messages: readonly SessionMessage[]) =>
  messages
    .slice(-6)
    .map(m => {
      const calls = m.toolUses.map(use => `[tool] ${cut(JSON.stringify(use), 1500)}`)
      const results = (m.toolResults ?? []).map(r => `[tool result] ${cut(r.text ?? '', 1500)}`)

      return [`${m.role}: ${cut(m.text, 3000)}`, ...calls, ...results].join('\n')
    })
    .join('\n\n')
    .slice(-16000)

/**
 * What is running now, one line each, or undefined when that cannot be told.
 * The engine lists this after its own compaction, but not after one a mod answers.
 */
const runningWork = async ($: EngineInterface) => {
  try {
    const agents = (await $.agent.list()).filter(
      a => !a.parentId && ['pending', 'running', 'waiting', 'idle'].includes(a.status),
    )
    const tasks = await read($, running)

    return [
      ...agents.map(
        a => `- ${a.kind === 'in_process_teammate' ? 'teammate' : 'subagent'} \`${a.name ?? a.id}\` (${a.type}, ${a.status}): ${a.description}`,
      ),
      ...tasks.map(t =>
        [
          `- ${t.type} \`${t.id}\`: ${t.description}`,
          t.command && t.command !== t.description && `command: ${cut(t.command, 500)}`,
          t.output && `output: ${t.output}`,
        ]
          .filter(Boolean)
          .join('; '),
      ),
    ]
  } catch {
    return undefined
  }
}

const age = (ms: number) => {
  const minutes = Math.max(0, Math.floor((Date.now() - ms) / 60_000))
  const [n, unit] =
    minutes < 60 ? [minutes, 'minute'] : minutes < 48 * 60 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day']

  return n === 0 ? 'just now' : `${n} ${unit}${n === 1 ? '' : 's'} ago`
}

const oneLine = (text: string, max: number) => {
  const line = text.replace(/\s+/g, ' ').trim()

  return line.length > max ? `${line.slice(0, max)}…` : line
}

const LISTED = 20

/** Written under the title by `/handoff done`. */
const DONE = /^> \*\*Done\*\*.*\n\n?/m

type HandoffFile = { path: string; mtimeMs: number }

/** A project's handoffs, newest first; none when it has no folder. */
const handoffsIn = async ($: EngineInterface, folder: string): Promise<HandoffFile[]> => {
  if (!(await $.fs.exists(folder))) return []

  return (await $.fs.list(folder))
    .filter(f => f.kind === 'file' && HANDOFF_NAME.test(f.name))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .map(f => ({ path: `${folder}/${f.name}`, mtimeMs: f.mtimeMs }))
}

const fullPath = async ($: EngineInterface, path: string) =>
  (path.startsWith('~') ? `${await $.env.get('HOME')}${path.slice(1)}` : path).replace(/(.)[\\/]+$/, '$1')

/** Marks a handoff as finished, or takes the mark off. Resolves to whether it changed. */
const setDone = async ($: EngineInterface, path: string, isDone: boolean) => {
  const text = await $.fs.read(path)
  if (DONE.test(text) === isDone) return false
  const mark = `> **Done** ${stamp(new Date()).slice(0, 10)}\n\n`
  await $.fs.write(
    path,
    isDone ? (/^# .*\n+/.test(text) ? text.replace(/^# .*\n+/, head => `${head.trimEnd()}\n\n${mark}`) : mark + text) : text.replace(DONE, ''),
  )
  // The panel may be open.
  $.ui.invalidate('ui.render')

  return true
}

/** `/handoff done`: the list then leaves the project out until it gets a newer handoff. */
const markDone = async ($: EngineInterface, isDone: boolean, project?: string) => {
  const root = project ? await fullPath($, project) : await $.session.root()
  const [file] = await handoffsIn($, await handoffFolder($, root))
  if (!file) return `No handoffs for ${root}.`

  const title = /^# Handoff:\s*(.+)$/m.exec(await $.fs.read(file.path))?.[1] ?? file.path
  if (!(await setDone($, file.path, isDone))) return `Already ${isDone ? 'marked done' : 'not marked done'}: ${title}`

  return isDone
    ? `Marked done: ${title}\n/handoff list leaves this project out until its next handoff. Undo with /handoff done off${project ? ` ${project}` : ''}.`
    : `No longer marked done: ${title}`
}

type Project = {
  /** Its folder, `~` for the home folder. */
  name: string
  isGone: boolean
  /** Its newest handoff. */
  path: string
  shortPath: string
  mtimeMs: number
  isDone: boolean
  summary: string
  /** The first next step, where the summary does not tell it already. */
  step?: string
  isWaiting: boolean
}

/** Every project by its newest handoff, newest first, read from the template's own headings. */
const listProjects = async ($: EngineInterface): Promise<Project[]> => {
  const all = await allHandoffs($)
  if (!(await $.fs.exists(all))) return []
  const home = await $.env.get('HOME')
  const short = (path: string) => (home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path)

  const projects = await Promise.all(
    (await $.fs.list(all)).map(async (project): Promise<Project | undefined> => {
      if (project.kind !== 'dir') return undefined
      const [file] = await handoffsIn($, `${all}/${project.name}`)
      if (!file) return undefined
      const text = await $.fs.read(file.path).catch(() => '')
      const written = /^- Directory:\s*`?(\/.*?|[A-Za-z]:.*?)`?(?:,\s|\s\(|\s*$)/m.exec(text)?.[1]
      const directory = written && rootOf(written, project.name)
      const steps = /^## Next steps\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] ?? ''
      const step = /^\s*1[.)]\s+([\s\S]*?)(?=^\s*\d+[.)]\s|(?![\s\S]))/m.exec(steps)?.[1]
      const { isWritten, summary } = summaryOf(text)

      return {
        name: directory ? short(directory) : project.name,
        isGone: directory ? !(await $.fs.exists(directory).catch(() => true)) : false,
        path: file.path,
        shortPath: short(file.path),
        mtimeMs: file.mtimeMs,
        isDone: DONE.test(text),
        summary: summary || '(no title)',
        ...(step && !isWritten && { step: oneLine(step.replace(/^WAIT\s*/, ''), 200) }),
        isWaiting: /^WAIT\b/.test(step ?? ''),
      }
    }),
  )

  return projects.filter(project => project !== undefined).sort((a, b) => b.mtimeMs - a.mtimeMs)
}
const headOf = ({ name, isGone, mtimeMs }: Project) => `${name}${isGone ? ' (folder deleted)' : ''}, ${age(mtimeMs)}`

/** The answer to `/handoff list`. */
const listHandoffs = async ($: EngineInterface) => {
  const projects = await listProjects($)
  const open = projects.filter(({ isDone }) => !isDone)
  const finished = projects.length - open.length
  if (!open.length) {
    return finished ? `Nothing open: the newest handoff of every project (${finished}) is marked done.` : 'No handoffs yet. /handoff writes one.'
  }

  return [
    'The newest handoff of each project. Some may still be going in another chat.',
    ...open.slice(0, LISTED).map((project, i) =>
      [
        `${i + 1}. ${headOf(project)}${project.isWaiting && !project.step ? ', waiting for you' : ''}`,
        `   ${project.summary}`,
        ...(project.step ? [`   ${project.isWaiting ? 'Waiting for you' : 'Next'}: ${project.step}`] : []),
        `   ${project.shortPath}`,
      ].join('\n'),
    ),
    ...(open.length > LISTED ? [`and ${open.length - LISTED} older`] : []),
    ...(finished ? [`Marked done and left out: ${finished}.`] : []),
    'When one is finished, type /handoff done in its folder, or /handoff done <folder> from anywhere. /handoff panel shows them beside the chat.',
    'To continue one, open Claude Code in its folder and type /handoff resume. If the folder is deleted, type /handoff resume with the full path of the file.',
  ].join('\n\n')
}

const PANEL = 'handoffs'
const openPanel = ($: EngineInterface) => $.ui.open({ id: PANEL, title: 'Projects' })

const RESTART = 'The context was full, so it was cleared.'

/**
 * The rows nobody has answered yet, kept as they are: a prompt just sent, or
 * the last tool results with the calls they belong to. Compaction usually comes
 * right after a large result, and dropping it would mean doing that work again.
 */
const unanswered = (messages: readonly SessionMessage[]): readonly SessionMessage[] => {
  let start = messages.length
  while (start > 0 && messages[start - 1]?.role === 'user') start--
  const results = new Set(
    messages.slice(start).flatMap(m => (m.toolResults ?? []).map(r => r.tool_use_id)),
  )
  const prompts = () => {
    const last = messages.at(-1)

    return last?.role === 'user' && !last.toolResults?.length ? [last] : []
  }
  if (results.size === 0) return messages.slice(start).filter(m => !m.text.startsWith(RESTART))

  // Calls made together can be several rows, with results in between.
  const open = new Set(results)
  while (start > 0 && open.size > 0) {
    start--
    const row = messages[start]
    for (const r of row?.toolResults ?? []) {
      results.add(r.tool_use_id)
      open.add(r.tool_use_id)
    }
    for (const use of row?.toolUses ?? []) open.delete(use.tool_use_id)
  }
  const kept = messages.slice(start)
  const isPaired =
    open.size === 0 && kept.every(m => m.toolUses.every(use => results.has(use.tool_use_id)))
  const size = kept.reduce(
    (sum, m) => sum + (m.toolResults ?? []).reduce((n, r) => n + r.text.length, m.text.length),
    0,
  )

  return isPaired && size <= 120_000 ? kept : prompts()
}

/** The newest things the user said, word for word, oldest first. */
const latestPrompts = (messages: readonly SessionMessage[]) =>
  messages
    .filter(m => m.role === 'user' && !m.toolResults?.length && m.text.trim())
    // Rows a command leaves behind, such as the /compact of an early handoff.
    .filter(m => !/^\s*<(local-command-|command-name>\/(compact|handoff)\b)/.test(m.text))
    .flatMap(m =>
      // An earlier restart is not the user's words, but it quotes them.
      m.text.startsWith(RESTART)
        ? [...m.text.matchAll(/<message>\n([\s\S]*?)\n<\/message>/g)].map(found => found[1] ?? '')
        : [m.text],
    )
    .slice(-3)
    .map(text => ends(text, 6000))

const stamp = (now: Date) => {
  const two = (n: number) => String(n).padStart(2, '0')

  return (
    `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}` +
    `-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  )
}

const git = async ($: EngineInterface, cwd: string, ...args: string[]) => {
  try {
    const ran = await $.process.run(['git', ...args], { cwd })

    return ran.stdout.trim() || '(empty)'
  } catch {
    return '(not available)'
  }
}

/** `<Claude folder>/handoffs`: one folder in it for each project. */
const allHandoffs = async ($: EngineInterface) => {
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
  const claude = (await $.env.get('CLAUDE_CONFIG_DIR')) || (home && `${home}/.claude`)
  if (!claude) throw new Error('cannot find the Claude folder')

  return `${claude}/handoffs`
}

/** The project's own folder, its path with `-` for `/`, as SKILL.md describes it. */
const folderName = (root: string) => root.replace(/[\\/:]/g, '-')
const handoffFolder = async ($: EngineInterface, root: string) =>
  `${await allHandoffs($)}/${folderName(root)}`

/** The project root: work can happen, and be written down, in a directory beneath it. */
const rootOf = (directory: string, folder: string) => {
  for (let path = directory; path; path = path.replace(/[\\/]?[^\\/]*$/, '')) {
    if (folderName(path) === folder) return path
  }

  return directory
}

const DAY = 24 * 60 * 60 * 1000
const HANDOFF_NAME = /^\d{4}-\d{2}-\d{2}-\d{4}(\d{2})?-.+\.md$/

/**
 * Deletes handoffs as old as the transcripts Claude Code itself deletes
 * (`cleanupPeriodDays`, 30 by default). Every project is looked through, since a
 * deleted worktree never comes back to do it. Each keeps its newest handoff, and
 * a file not named like a handoff is left alone.
 */
const deleteOld = async ($: EngineInterface) => {
  try {
    const days = Number(await $.settings.read({ key: 'cleanupPeriodDays' }))
    const oldest = Date.now() - (days > 0 ? days : 30) * DAY
    const all = await allHandoffs($)
    if (!(await $.fs.exists(all))) return

    for (const project of await $.fs.list(all)) {
      if (project.kind !== 'dir') continue
      const files = (await $.fs.list(`${all}/${project.name}`))
        .filter(f => f.kind === 'file' && HANDOFF_NAME.test(f.name))
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
      for (const file of files.slice(1)) {
        if (file.mtimeMs < oldest) await $.fs.remove(`${all}/${project.name}/${file.name}`)
      }
    }
  } catch {
    // Housekeeping only: the next handoff tries again.
  }
}

/** What git answers, or undefined when it fails. */
const ask = async ($: EngineInterface, cwd: string, ...args: string[]) => {
  try {
    const ran = await $.process.run(['git', ...args], { cwd })

    return ran.exitCode === 0 ? ran.stdout.trimEnd() : undefined
  } catch {
    return undefined
  }
}

/** How the repository differs from what the handoff being resumed recorded. */
const changesSince = async ($: EngineInterface, name: string) => {
  try {
    const root = await $.session.root()
    const folder = await handoffFolder($, root)
    const path = !name
      ? (await handoffsIn($, folder))[0]?.path
      : /^([~/]|[A-Za-z]:)/.test(name)
        ? await fullPath($, name)
        : `${folder}/${name}`
    if (!path || !(await $.fs.exists(path))) return undefined
    const text = await $.fs.read(path)
    const head = await ask($, root, 'rev-parse', 'HEAD')
    if (!head) return undefined

    const lines: string[] = []
    const oldBranch = /^- Directory:.*\bbranch `?([^\s`,;)]+)/m.exec(text)?.[1]
    const branch = await ask($, root, 'rev-parse', '--abbrev-ref', 'HEAD')
    if (oldBranch && branch) {
      lines.push(oldBranch === branch ? `Branch: still ${branch}.` : `Branch: CHANGED from ${oldBranch} to ${branch}.`)
    }

    const commit = /^- Commit:\s*`?([0-9a-f]{7,64})\b/m.exec(text)?.[1]
    if (!commit) lines.push('Commits: the handoff recorded none to compare with; compare its text with the log.')
    else if (!(await ask($, root, 'cat-file', '-t', commit))) {
      lines.push(`Commits: CHANGED. The recorded commit ${commit.slice(0, 10)} is not in this repository.`)
    } else if (head.startsWith(commit)) lines.push('Commits: none since the handoff.')
    else {
      const isAhead = (await ask($, root, 'merge-base', '--is-ancestor', commit, 'HEAD')) !== undefined
      const log = (await ask($, root, 'log', '--oneline', '-20', `${commit}..HEAD`)) || '(none)'
      lines.push(
        isAhead
          ? `Commits: CHANGED. New since the handoff:\n${log}`
          : `Commits: CHANGED. The recorded commit ${commit.slice(0, 10)} is no longer in this branch's history (reset, rebase, or another branch). Only here:\n${log}`,
      )
    }
    const status = await ask($, root, 'status', '--short')
    if (status !== undefined) lines.push(`Uncommitted now, to compare with the handoff's list:\n${cut(status, 3000) || '(nothing)'}`)

    return `Repository compared with ${path} by Claude Code:\n${lines.join('\n')}`
  } catch {
    return undefined
  }
}

/** SKILL.md holds the one copy of the template. */
const template = async ($: EngineInterface) => {
  const skill = await $.fs.read(`${$.plugin.root}/SKILL.md`)
  const found = /```markdown\n([\s\S]*?)\n```/.exec(skill)?.[1]
  if (!found) throw new Error('no template in SKILL.md')

  return found.replaceAll('${CLAUDE_SESSION_ID}', await $.session.id())
}

const writeHandoff = async ($: EngineInterface, messages: readonly SessionMessage[], keepsResults: boolean, isEarly: boolean) => {
  const root = await $.session.root()
  const now = stamp(new Date())
  const [shape, status, log, branch, work, commit] = await Promise.all([
    template($),
    git($, root, 'status', '--short'),
    git($, root, 'log', '--oneline', '-5'),
    git($, root, 'rev-parse', '--abbrev-ref', 'HEAD'),
    runningWork($),
    ask($, root, 'rev-parse', 'HEAD'),
  ])

  const reply = await $.model.fork({
    prompt: `The context is full. It is about to be cleared, and you will continue from a handoff file alone. Write that file now. You have no tools: reply with one message line, then the file's text and nothing else, starting at "# Handoff:".

The message line is "Message: " and what the user will read in a small notice, not part of the file. Write it in the language they write in, 160 characters at most, the way a friendly colleague would say it: that you tidied up the long chat ${isEarly ? 'and what you need from them or what comes next' : 'and are still working, and on what'}. Plain words: no branches, commits, file names, issue numbers or terms such as context, compaction or handoff. Do not promise that everything was kept.

Use this template. Keep every heading, writing "None" where there is nothing. Aim for one page, and refer to files by path:line instead of pasting them. Mark a step WAIT only if the user must approve or answer something first. Work you are in the middle of is not WAIT. For a secret, write what it is for, never its value. Only list as verified what you saw run. A message starting "${RESTART}" was automatic: the user did not write it.${keepsResults ? ' The last tool calls and their results stay in the conversation after the file, so do not plan to repeat them.' : ''}

${shape}

Facts for the State and Running work sections:
- Written: ${now}; directory: ${root}; branch: ${branch}; commit: ${commit ?? 'None'}
- git status --short:
${cut(status, 3000)}
- git log --oneline -5:
${log}${work ? `\n- Running now, the complete list; add why each was started and what to do with its result:\n${work.join('\n') || 'nothing'}` : ''}

The newest messages follow. Some may be missing from the conversation above, so include what they change.

${latestRows(messages)}`,
  })
  if (!reply.isAnswered) throw new Error(`no handoff written: ${reply.reason}`)

  const start = reply.text.indexOf('# Handoff')
  const isWhole = ['## Goal', '## State', '## Next steps'].every(h => reply.text.includes(h))
  if (start < 0 || !isWhole) throw new Error('the handoff was incomplete')

  // The next resume compares with this one, so it is not left to the model.
  const text = (await $.session.redact(reply.text.slice(start))).replace(/^- Commit:.*$/m, `- Commit: ${commit ?? 'None'}`)
  const path = `${await handoffFolder($, root)}/${now}-auto.md`
  await $.fs.write(path, `${text}\n`)
  await deleteOld($)

  $.ui.invalidate('ui.render')

  return { path, text, message: describeHandoff(await $.session.redact(reply.text.slice(0, start)), text, isEarly) }
}

export const register: Register = on => {
  // Follows the main conversation's background work, whether auto mode is on or not.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    const result = ran.isError ? undefined : ran.result
    if (!e.agentId && result?.backgroundTaskId) {
      await started($, {
        id: result.backgroundTaskId,
        type: 'shell',
        description: e.description ?? cut(e.command, 200),
        command: e.command,
        output: result.backgroundOutputPath,
      })
    }

    return ran
  })

  on('tool.call', { tool: 'Monitor' }, async ($, e, next) => {
    const ran = await next(e)
    const result = ran.isError ? undefined : ran.result
    if (!e.agentId && result?.taskId) {
      await started($, { id: result.taskId, type: 'monitor', description: e.description ?? 'monitor' })
    }

    return ran
  })

  on('tool.call', { tool: 'Workflow' }, async ($, e, next) => {
    const ran = await next(e)
    const result = ran.isError ? undefined : ran.result
    if (!e.agentId && result?.taskId) {
      await started($, { id: result.taskId, type: 'workflow', description: result.workflowName ?? 'workflow' })
    }

    return ran
  })

  on('tool.call', { tool: 'TaskStop' }, async ($, e, next) => {
    const ran = await next(e)
    const id = e.task_id ?? e.shell_id
    if (!ran.deny && !ran.isError && id) await ended($, [id])

    return ran
  })

  on('session.append', async ($, e, next) => {
    if (!e.agentId && !['tool-result', 'response', 'compaction'].includes(e.door)) {
      const row = JSON.stringify(e.message.content ?? '')
      const ids = [...row.matchAll(/<task-notification>(.*?)<\/task-notification>/gs)]
        .filter(([, note]) => /<status>(completed|failed|killed|stopped)<\/status>/.test(note ?? ''))
        .flatMap(([, note]) => /<task-id>([^<]+)<\/task-id>/.exec(note ?? '')?.[1] ?? [])
      if (ids.length) await ended($, ids)
    }

    return next(e)
  })

  // The end of a turn carries the engine's own list: it settles anything missed.
  on('classic.Stop', async ($, e, next) => {
    const now = e.background_tasks?.filter(t => t.type !== 'subagent' && t.type !== 'teammate')
    if (now) {
      await track($, tasks =>
        now.map(t => ({
          ...tasks.find(known => known.id === t.id),
          id: t.id,
          type: t.type,
          description: t.description,
          ...(t.command && { command: t.command }),
        })),
      )
    }

    return next(e)
  })

  // A reopened conversation starts before the desktop app listens, so the label
  // sent at the start can be missed. It is sent again when a window joins and
  // with every turn.
  on('session.start', async ($, e, next) => {
    await showStatus($)

    return next(e)
  })
  on('session.attach', async ($, e, next) => {
    await showStatus($)

    return next(e)
  })
  on('turn.start', async ($, e, next) => {
    if (!e.agentId) await showStatus($)

    return next(e)
  })

  // The desktop app draws the label above small, so there the mod draws its own,
  // at the right under the prompt. It is text: the app puts a background behind
  // every button in that place.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    if (e.surface !== 'desktop') return next(e)
    const isOn = await isAuto($)
    const beneath = await next(e)
    const { Box, Text } = $.ui.resolve(e)
    if (!hasOwnLabel) {
      hasOwnLabel = true
      // The small label, if it was sent before, would say it twice.
      if (isShown) $.ui.status(undefined)
      isShown = false
    }

    // Another mod's label may stand before this one.
    const mark = beneath.type === 'engine' ? '' : '· '

    return Box({
      gap: 'sm',
      children: [beneath, Text({ dimColor: !isOn, children: [`${mark}Auto handoff: ${isOn ? 'on' : 'off'}`] })],
    })
  })

  // Every project with an open handoff, those waiting for the user first.
  on('ui.render', { component: 'Pane', requestId: PANEL }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const projects = await listProjects($)
    const open = projects.filter(({ isDone }) => !isDone)
    const card = (project: Project) =>
      Box({
        flexDirection: 'row',
        justifyContent: 'space-between',
        gap: 1,
        children: [
          Box({
            flexDirection: 'column',
            flexShrink: 1,
            children: [Text({ bold: true, children: [headOf(project)] }), Text({ dimColor: project.isDone, children: [project.summary] })],
          }),
          Button({
            key: `${project.isDone ? 'reopen' : 'done'}:${project.path}`,
            label: project.isDone ? 'Reopen' : 'Done',
            onPress: async () => void (await setDone($, project.path, !project.isDone)),
          }),
        ],
      })
    const section = (title: string, some: Project[]) =>
      some.length ? [Box({ flexDirection: 'column', gap: 1, children: [Text({ dimColor: true, children: [title] }), ...some.map(card)] })] : []

    return Box({
      flexDirection: 'column',
      gap: 1,
      children: [
        ...(open.length ? [] : [Text({ dimColor: true, children: [projects.length ? 'Nothing open.' : 'No handoffs yet. /handoff writes one.'] })]),
        ...section('Waiting for you', open.filter(({ isWaiting }) => isWaiting)),
        ...section('In progress', open.filter(({ isWaiting }) => !isWaiting).slice(0, LISTED)),
        ...section('Done', projects.filter(({ isDone }) => isDone).slice(0, 5)),
        // Other chats write handoffs too, and nothing tells this one.
        Button({ key: 'refresh', label: 'Refresh', onPress: () => $.ui.invalidate('ui.render') }),
      ],
    })
  })

  // The switches for it, in the menu a right-click opens in the conversation. Each
  // does what its row says, even if the setting has changed since it was drawn.
  on('ui.render', { component: 'ContextMenu' }, async ($, e) => {
    const { Box, Button } = $.ui.resolve(e)
    const here = await isAuto($)
    const always = (await $.store.get(ALWAYS).catch(() => undefined)) === true

    return Box({
      flexDirection: 'column',
      children: [
        Button({
          key: 'auto',
          label: `Turn auto handoff ${here ? 'off' : 'on'} here`,
          onPress: () => setHere($, !here),
        }),
        Button({
          key: 'always',
          label: `Turn auto handoff ${always ? 'off' : 'on'} everywhere`,
          // Said, since the label under the prompt shows this conversation only.
          onPress: async () => $.ui.toast(await setAlways($, !always), { timeoutMs: TOAST_MS }),
        }),
        Button({ key: 'panel', label: 'Show handoffs of all projects', onPress: async () => void (await openPanel($)) }),
      ],
    })
  })

  on('command.run', { command: 'handoff' }, async ($, e, next) => {
    const args = e.args.trim().toLowerCase()
    if (args === 'auto' || args === 'auto on') {
      await setHere($, true)

      return {
        text: 'Auto handoff is on for this conversation. When the context fills up, Claude will write a handoff file, clear the context and continue from that file. Turn it off with /handoff auto off.',
      }
    }
    if (args === 'auto off') {
      await setHere($, false)

      return { text: 'Auto handoff is off for this conversation. The context will be compacted as usual.' }
    }
    const at = /^auto at (?:(\d{1,3})\s*%?|(off))$/.exec(args)
    if (at) {
      const percent = Number(at[1])
      if (!at[2] && (percent < 20 || percent > 95)) return { text: 'Give a percentage from 20 to 95, or off.' }
      await $.store.set(EARLY, at[2] ? false : percent)

      return {
        text: `${at[2] ? 'Auto handoff now waits until the context is full' : `Auto handoff now happens between turns once the context is ${percent}% full`}, in every conversation where it is on. In this one it is ${(await isAuto($)) ? 'on' : 'off'}.`,
      }
    }
    const forProject = /^auto (on|off) project$/.exec(args)?.[1]
    if (forProject) {
      const project = await projectOf($)
      await $.store.set(projectKey(project), forProject === 'on')
      await $.state.set(AUTO, null, { lasts: 'transcript' })
      await showStatus($)

      return {
        text: `Auto handoff is ${forProject} for the project ${project}, this conversation included, whatever /handoff auto always says. /handoff auto [off] still decides for a single conversation.`,
      }
    }
    if (/^auto always( on| off)?$/.test(args)) return { text: await setAlways($, !args.endsWith(' off')) }

    if (args === 'status') return { text: await describeStatus($) }
    // Only these forms: "/handoff done with the parser, now the tests" is a focus.
    const done = /^done(\s+off)?(?:\s+([~/].*|[a-z]:[\\/].*))?$/i.exec(e.args.trim())
    if (done) {
      try {
        return { text: await markDone($, !done[1], done[2]) }
      } catch (error) {
        return { text: `Could not mark the handoff: ${error instanceof Error ? error.message : error}` }
      }
    }
    if (args === 'panel') {
      const opened = await openPanel($).catch(() => undefined)

      return { text: opened?.isPlaced ? 'The panel is open.' : `There is no room for a panel here.\n\n${await listHandoffs($).catch(() => '')}`.trim() }
    }
    if (args === 'list') {
      try {
        return { text: await listHandoffs($) }
      } catch (error) {
        return { text: `Could not list the handoffs: ${error instanceof Error ? error.message : error}` }
      }
    }

    // Written by the model: hand it the exact list, which it may have lost sight of.
    const ran = await next(e)
    if (/^resume(\s|$)/.test(args)) {
      const changes = await changesSince($, e.args.trim().slice('resume'.length).trim())

      return changes ? { ...ran, context: [...(ran.context ?? []), changes] } : ran
    }
    await deleteOld($)
    const work = await runningWork($)
    if (!work) return ran

    return {
      ...ran,
      context: [
        ...(ran.context ?? []),
        `Running work, the complete list from Claude Code for step 2 of /handoff:\n${work.join('\n') || 'nothing is running'}`,
      ],
    }
  })

  // Raised after each turn of the main conversation.
  let floor = 0
  let isAsked = false
  on('session.measure', async ($, e, next) => {
    const tokens = e.context.tokens
    try {
      if (tokens && !isAsked && (await isAuto($))) {
        const at = await earlyAt($)
        // Counted against the window the engine compacts at, which can be smaller than the model's.
        const window = at && (await $.session.usage({ breakdown: 'summary' })).context.breakdown?.rawMaxTokens
        // After a handoff, wait until a good part has filled again: the fixed part alone may be over a low limit.
        if (tokens < floor) floor = tokens
        const isRefilled = !floor || (window && tokens >= floor + window * 0.15)
        if (at && window && tokens >= (window * at) / 100 && isRefilled) {
          isAsked = true
          floor = tokens
          $.command
            .run({ command: 'compact', args: EARLY_COMPACT })
            .catch(() => undefined)
            .then(() => {
              isAsked = false
            })
        }
      }
    } catch {
      // The full context still hands off.
    }

    return next(e)
  })

  on('session.compact', async ($, e, next) => {
    if (e.agentId || !(await isAuto($))) return next(e)
    // A summary computed ahead would only be thrown away.
    if (e.trigger === 'precompute') return { skip: 'auto handoff is on' }
    const isEarly = e.trigger === 'manual' && e.instructions?.trim() === EARLY_COMPACT
    if (e.trigger !== 'auto' && !isEarly) return next(e)

    try {
      // Between turns, the user's next message may well answer the last thing said.
      const answer = isEarly ? e.messages.findLast(m => m.role === 'assistant') : undefined
      const kept = isEarly ? (answer?.text.trim() && !answer.toolUses.length ? [answer] : []) : unanswered(e.messages)
      const keepsResults = kept.some(m => m.toolResults?.length)
      const { path, text, message } = await writeHandoff($, e.messages, keepsResults, isEarly)
      const work = await runningWork($)
      const prompts = latestPrompts(isEarly ? e.messages : e.messages.slice(0, e.messages.length - kept.length))
      $.ui.toast(message, { timeoutMs: TOAST_MS })

      return {
        messages: [
          {
            role: 'user',
            toolUses: [],
            text: `${RESTART} You are continuing the same work from the handoff file you wrote, saved at ${path}. Its text:

${text}

The user's newest messages, word for word, oldest first:

${prompts.map(p => `<message>\n${p}\n</message>`).join('\n')}

${work?.length ? `Still running, listed by Claude Code just now, so trust it over the file:\n${work.join('\n')}\nThey ran on through the restart. You are notified when each one ends; for one that ended just now, the notice follows. Do not start any of them again.\n` : work ? 'No background work is running now, whatever the file says.\n' : ''}
${isEarly ? 'This happened between two turns: the last request was answered, and nothing is in progress. Wait for the user\'s next message and do what it says, using the file. Start a next step only if they ask for it.' : 'Follow "New session, start here", then carry on without asking whether to continue. Stop only at a step marked WAIT.'}${isEarly ? (kept.length ? ' Your last answer follows, kept as it was.' : '') : kept.length ? ' What comes after this message is the newest part of the conversation, kept as it was.' : ''}`,
          },
          ...kept,
        ],
      }
    } catch (error) {
      $.ui.toast(
        `Couldn't tidy up the long chat, so it was compacted the usual way: ${error instanceof Error ? error.message : error}`,
        { timeoutMs: TOAST_MS },
      )

      return next(e)
    }
  })
}
