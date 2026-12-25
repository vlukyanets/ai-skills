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

/** What was chosen in this conversation, or else for all of them. */
const isAuto = async ($: EngineInterface) => {
  const here = (await $.state.get(AUTO)).value
  if (typeof here === 'boolean') return here
  try {
    return (await $.store.get(ALWAYS)) === true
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
  const why =
    typeof here === 'boolean'
      ? `set here with /handoff auto${here ? '' : ' off'}`
      : 'nothing set here, so it follows the setting for every conversation'

  return [
    `This conversation: auto handoff is ${(await isAuto($)) ? 'on' : 'off'} (${why}).`,
    `Every conversation on this computer: ${always}.`,
    'Change it with /handoff auto [off] here, or /handoff auto always [off] everywhere.',
  ].join('\n')
}

/** Shown after the mod's name, so together it reads "handoff auto". */
const STATUS = 'auto'
let isShown = false
const showStatus = async ($: EngineInterface) => {
  const isOn = await isAuto($)
  // Clears only a label of its own: `always off` may have come from another window.
  if (isOn || isShown) $.ui.status(isOn ? STATUS : undefined)
  isShown = isOn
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

/** The newest handoff of each project, newest first, read from the template's own headings. */
const listHandoffs = async ($: EngineInterface) => {
  const all = await allHandoffs($)
  const none = 'No handoffs yet. /handoff writes one.'
  if (!(await $.fs.exists(all))) return none

  const newest: { path: string; mtimeMs: number; folder: string }[] = []
  for (const project of await $.fs.list(all)) {
    if (project.kind !== 'dir') continue
    const [file] = (await $.fs.list(`${all}/${project.name}`))
      .filter(f => f.kind === 'file' && HANDOFF_NAME.test(f.name))
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
    if (file) newest.push({ path: `${all}/${project.name}/${file.name}`, mtimeMs: file.mtimeMs, folder: project.name })
  }
  if (!newest.length) return none
  newest.sort((a, b) => b.mtimeMs - a.mtimeMs)

  const home = await $.env.get('HOME')
  const short = (path: string) => (home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path)
  const entries = await Promise.all(
    newest.slice(0, LISTED).map(async ({ path, mtimeMs, folder }, i) => {
      const text = await $.fs.read(path).catch(() => '')
      const title = /^# Handoff:\s*(.+)$/m.exec(text)?.[1] ?? '(no title)'
      const written = /^- Directory:\s*`?(\/.*?|[A-Za-z]:.*?)`?(?:,\s|\s\(|\s*$)/m.exec(text)?.[1]
      const directory = written && rootOf(written, folder)
      const isGone = directory ? !(await $.fs.exists(directory).catch(() => true)) : false
      const steps = /^## Next steps\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] ?? ''
      const step = /^\s*1[.)]\s+([\s\S]*?)(?=^\s*\d+[.)]\s|(?![\s\S]))/m.exec(steps)?.[1]

      return [
        `${i + 1}. ${directory ? short(directory) : folder}${isGone ? ' (folder deleted)' : ''}, ${age(mtimeMs)}`,
        `   ${oneLine(title, 120)}`,
        step && `   ${/^WAIT\b/.test(step) ? 'Waiting for you' : 'Next'}: ${oneLine(step.replace(/^WAIT\s*/, ''), 200)}`,
        `   ${short(path)}`,
      ]
        .filter(Boolean)
        .join('\n')
    }),
  )
  const rest = newest.length - entries.length

  return [
    'The newest handoff of each project. Some may be finished, or still going in another chat.',
    ...entries,
    ...(rest > 0 ? [`and ${rest} older`] : []),
    'To continue one, open Claude Code in its folder and type /handoff resume. If the folder is deleted, type /handoff resume with the full path of the file.',
  ].join('\n\n')
}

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

/** SKILL.md holds the one copy of the template. */
const template = async ($: EngineInterface) => {
  const skill = await $.fs.read(`${$.plugin.root}/SKILL.md`)
  const found = /```markdown\n([\s\S]*?)\n```/.exec(skill)?.[1]
  if (!found) throw new Error('no template in SKILL.md')

  return found.replaceAll('${CLAUDE_SESSION_ID}', await $.session.id())
}

const writeHandoff = async ($: EngineInterface, messages: readonly SessionMessage[], keepsResults: boolean) => {
  const root = await $.session.root()
  const now = stamp(new Date())
  const [shape, status, log, branch, work] = await Promise.all([
    template($),
    git($, root, 'status', '--short'),
    git($, root, 'log', '--oneline', '-5'),
    git($, root, 'rev-parse', '--abbrev-ref', 'HEAD'),
    runningWork($),
  ])

  const reply = await $.model.fork({
    prompt: `The context is full. It is about to be cleared, and you will continue from a handoff file alone. Write that file now. You have no tools: reply with the file's text and nothing else, starting at "# Handoff:".

Use this template. Keep every heading, writing "None" where there is nothing. Aim for one page, and refer to files by path:line instead of pasting them. Mark a step WAIT only if the user must approve or answer something first. Work you are in the middle of is not WAIT. For a secret, write what it is for, never its value. Only list as verified what you saw run. A message starting "${RESTART}" was automatic: the user did not write it.${keepsResults ? ' The last tool calls and their results stay in the conversation after the file, so do not plan to repeat them.' : ''}

${shape}

Facts for the State and Running work sections:
- Written: ${now}; directory: ${root}; branch: ${branch}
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

  const text = await $.session.redact(reply.text.slice(start))
  const path = `${await handoffFolder($, root)}/${now}-auto.md`
  await $.fs.write(path, `${text}\n`)
  await deleteOld($)

  return { path, text }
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

  on('command.run', { command: 'handoff' }, async ($, e, next) => {
    const args = e.args.trim().toLowerCase()
    if (args === 'auto' || args === 'auto on') {
      await $.state.set(AUTO, true satisfies AutoMode, { lasts: 'transcript' })
      await showStatus($)

      return {
        text: 'Auto handoff is on for this conversation. When the context fills up, Claude will write a handoff file, clear the context and continue from that file. Turn it off with /handoff auto off.',
      }
    }
    if (args === 'auto off') {
      await $.state.set(AUTO, false, { lasts: 'transcript' })
      await showStatus($)

      return { text: 'Auto handoff is off for this conversation. The context will be compacted as usual.' }
    }
    if (args === 'auto always' || args === 'auto always on') {
      await $.store.set(ALWAYS, true)
      await $.state.set(AUTO, null, { lasts: 'transcript' })
      await showStatus($)

      return {
        text: 'Auto handoff is on for every conversation, this one included, except those where you typed /handoff auto off. Turn it off with /handoff auto always off.',
      }
    }
    if (args === 'auto always off') {
      await $.store.set(ALWAYS, false)
      await showStatus($)

      return {
        text: `Auto handoff is no longer on for every conversation, only where you typed /handoff auto. In this one it is ${(await isAuto($)) ? 'still on; turn it off with /handoff auto off' : 'off'}.`,
      }
    }

    if (args === 'status') return { text: await describeStatus($) }
    if (args === 'list') {
      try {
        return { text: await listHandoffs($) }
      } catch (error) {
        return { text: `Could not list the handoffs: ${error instanceof Error ? error.message : error}` }
      }
    }

    // Written by the model: hand it the exact list, which it may have lost sight of.
    const ran = await next(e)
    if (args.startsWith('resume')) return ran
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

  on('session.compact', async ($, e, next) => {
    if (e.agentId || !(await isAuto($))) return next(e)
    // A summary computed ahead would only be thrown away.
    if (e.trigger === 'precompute') return { skip: 'auto handoff is on' }
    if (e.trigger !== 'auto') return next(e)

    try {
      const kept = unanswered(e.messages)
      const keepsResults = kept.some(m => m.toolResults?.length)
      const { path, text } = await writeHandoff($, e.messages, keepsResults)
      const work = await runningWork($)
      const prompts = latestPrompts(e.messages.slice(0, e.messages.length - kept.length))
      $.ui.toast(`Context cleared. Continuing from ${path}`)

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
Follow "New session, start here", then carry on without asking whether to continue. Stop only at a step marked WAIT.${kept.length ? ' What comes after this message is the newest part of the conversation, kept as it was.' : ''}`,
          },
          ...kept,
        ],
      }
    } catch (error) {
      $.ui.toast(`Auto handoff failed, compacting instead: ${error instanceof Error ? error.message : error}`)

      return next(e)
    }
  })
}
