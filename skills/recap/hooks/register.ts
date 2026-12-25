import type { EngineInterface, Register } from 'claude-code'

import { claudeFolder, collect, filesIn } from './facts'
import { parsePeriod } from './period'

// Claude reads the user's words and writes the recap. The mod gives it the facts,
// with the style, through one tool, and answers /recap style by itself.

const FIRST = 'brief'
const DEFAULT = 'default'

const ownStyles = async ($: EngineInterface) => `${await claudeFolder($)}/recap/styles`

/** By name; one of the user's own replaces a built-in one. */
const loadStyles = async ($: EngineInterface) => {
  const styles = new Map<string, { path: string; isOwn: boolean }>()
  for (const [folder, isOwn] of [[`${$.plugin.root}/styles`, false], [await ownStyles($), true]] as const) {
    for (const { path, name } of await filesIn($, folder, /\.md$/)) styles.set(name.slice(0, -3), { path, isOwn })
  }

  return new Map([...styles].sort(([a], [b]) => (a < b ? -1 : 1)))
}
const defaultStyle = async ($: EngineInterface) => {
  const name = await $.store.get(DEFAULT)

  return typeof name === 'string' ? name : FIRST
}
const unknownStyle = (name: string, styles: ReadonlyMap<string, unknown>) =>
  `No style "${name}". There are: ${[...styles.keys()].join(', ')}.`

const listStyles = async ($: EngineInterface) => {
  const styles = await loadStyles($)
  const current = await defaultStyle($)
  const rows = await Promise.all(
    [...styles].map(async ([name, { path, isOwn }]) => {
      const about = String(await $.fs.read(path)).split('\n').find(line => line.trim()) ?? ''

      return `${name === current ? '*' : ' '} ${name}: ${about.slice(0, 120)}${isOwn ? ' (your own)' : ''}`
    }),
  )

  return [
    'Recap styles, * is the default:',
    ...rows,
    ...(styles.has(current) ? [] : [`The default was ${current}, which no longer exists, so ${FIRST} is used.`]),
    '',
    '/recap as <name>                 use one once',
    '/recap style <name>              make it the default',
    '/recap style new <name> <text>   create your own from a description or a finished report',
    `Your own are in ${await ownStyles($)}`,
  ].join('\n')
}

const setDefault = async ($: EngineInterface, name: string) => {
  const styles = await loadStyles($)
  if (!styles.has(name)) return unknownStyle(name, styles)
  await $.store.set(DEFAULT, name)

  return `The default recap style is now ${name}.`
}

const facts = async ($: EngineInterface, input: Record<string, unknown>) => {
  const given = (key: string) => (typeof input[key] === 'string' && input[key].trim()) || undefined
  const period = parsePeriod(given('period') ?? 'today', await $.clock.now())
  if (!period) {
    return `Unknown period "${given('period')}". Use today, yesterday, week, month, 3d, 2026-12-20 or 2026-12-20..2026-12-24.`
  }
  const styles = await loadStyles($)
  const asked = given('style')
  if (asked && !styles.has(asked)) return unknownStyle(asked, styles)
  const wanted = asked ?? (await defaultStyle($))
  const name = styles.has(wanted) ? wanted : FIRST
  const style = styles.get(name)
  if (!style) throw new Error(`the style ${name} is missing from the plugin`)

  const found = await collect($, period, given('project'))
  if (found.problem !== undefined) return found.problem

  return [
    found.text,
    `\n=== Style: ${name} ===`,
    ...(name === wanted ? [] : [`Tell the user: the default style ${wanted} no longer exists, so ${name} was used.`]),
    String(await $.fs.read(style.path)).trim(),
  ].join('\n')
}

const why = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'facts',
      title: 'Collect facts for a recap',
      description:
        'Only for /recap: what the user did in all their projects in a period (commits, work not committed or pushed, handoffs, conversation titles), followed by the style to write the recap in.',
      inputSchema: {
        type: 'object',
        properties: {
          period: {
            type: 'string',
            description: 'today (the default), yesterday, week (the last 7 days), month (the last 30), 3d, 2026-12-20 or 2026-12-20..2026-12-24',
          },
          project: { type: 'string', description: 'Only this project, by its folder name' },
          style: { type: 'string', description: 'A style by name; left out, the default one' },
        },
      },
      isReadOnly: true,
      isConcurrencySafe: true,
    })

    return next(e)
  })

  on('tool.run', { tool: 'mcp__recap__facts' }, async ($, e) => {
    try {
      return { result: await facts($, e as unknown as Record<string, unknown>) }
    } catch (error) {
      return { deny: `The facts could not be collected: ${why(error)}` }
    }
  })

  // Linked as a skill the command is `recap`; installed as a plugin it carries the plugin's name too.
  on('command.run', { command: /^(recap:)?recap$/ }, async ($, e, next) => {
    const name = /^style(?:\s+([a-z0-9-]+))?$/i.exec(e.args.trim())
    if (!name || name[1]?.toLowerCase() === 'new') return next(e)
    try {
      return { text: name[1] ? await setDefault($, name[1].toLowerCase()) : await listStyles($) }
    } catch (error) {
      return { text: `Failed: ${why(error)}` }
    }
  })
}
