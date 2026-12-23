import type { EngineInterface, Register, SessionMessage } from 'claude-code'

import type { AutoMode } from '../types'

// `/handoff auto` turns this on for one conversation. While it is on, an
// automatic compaction becomes a handoff: the model writes the handoff file,
// and the conversation restarts holding only that file. Everything else,
// including a typed /compact, stays the engine's own.
const AUTO = { plugin: 'handoff', key: 'auto' } as const
const STATUS = 'handoff: auto'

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

/** `<Claude folder>/handoffs/<project path with - for />`, as SKILL.md describes it. */
const handoffFolder = async ($: EngineInterface, root: string) => {
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
  const claude = (await $.env.get('CLAUDE_CONFIG_DIR')) || (home && `${home}/.claude`)
  if (!claude) throw new Error('cannot find the Claude folder')

  return `${claude}/handoffs/${root.replace(/[\\/:]/g, '-')}`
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
  const [shape, status, log, branch] = await Promise.all([
    template($),
    git($, root, 'status', '--short'),
    git($, root, 'log', '--oneline', '-5'),
    git($, root, 'rev-parse', '--abbrev-ref', 'HEAD'),
  ])

  const reply = await $.model.fork({
    prompt: `The context is full. It is about to be cleared, and you will continue from a handoff file alone. Write that file now. You have no tools: reply with the file's text and nothing else, starting at "# Handoff:".

Use this template. Keep every heading, writing "None" where there is nothing. Aim for one page, and refer to files by path:line instead of pasting them. Mark a step WAIT only if the user must approve or answer something first. Work you are in the middle of is not WAIT. For a secret, write what it is for, never its value. Only list as verified what you saw run. A message starting "${RESTART}" was automatic: the user did not write it.${keepsResults ? ' The last tool calls and their results stay in the conversation after the file, so do not plan to repeat them.' : ''}

${shape}

Facts for the State section:
- Written: ${now}; directory: ${root}; branch: ${branch}
- git status --short:
${cut(status, 3000)}
- git log --oneline -5:
${log}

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

  return { path, text }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    if ((await $.state.get(AUTO)).value) $.ui.status(STATUS)

    return next(e)
  })

  on('command.run', { command: 'handoff' }, async ($, e, next) => {
    const args = e.args.trim().toLowerCase()
    if (args === 'auto' || args === 'auto on') {
      await $.state.set(AUTO, true satisfies AutoMode, { lasts: 'transcript' })
      $.ui.status(STATUS)

      return {
        text: 'Auto handoff is on for this conversation. When the context fills up, Claude will write a handoff file, clear the context and continue from that file. Turn it off with /handoff auto off.',
      }
    }
    if (args === 'auto off') {
      await $.state.set(AUTO, false, { lasts: 'transcript' })
      $.ui.status(undefined)

      return { text: 'Auto handoff is off. The context will be compacted as usual.' }
    }

    return next(e)
  })

  on('session.compact', async ($, e, next) => {
    if (e.agentId || !(await $.state.get(AUTO)).value) return next(e)
    // A summary computed ahead would only be thrown away.
    if (e.trigger === 'precompute') return { skip: 'auto handoff is on' }
    if (e.trigger !== 'auto') return next(e)

    try {
      const kept = unanswered(e.messages)
      const keepsResults = kept.some(m => m.toolResults?.length)
      const { path, text } = await writeHandoff($, e.messages, keepsResults)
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
