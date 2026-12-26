import { expect, test } from 'claude-code/testing'

import { parsePeriod, showTime } from '../hooks/period'

const ms = (text: string) => new Date(text.replace(' ', 'T')).getTime()
const NOW = '2026-12-26 15:00'

test('a day runs from four to four', () => {
  const day = parsePeriod('today', ms(NOW))
  expect(day?.since).toBe(ms('2026-12-26 04:00'))
  expect(day?.until).toBe(ms('2026-12-27 04:00'))
  expect(parsePeriod('today', ms('2026-12-26 01:30'))?.first).toBe('2026-12-25')
  expect(parsePeriod('yesterday', ms('2026-12-26 01:30'))?.first).toBe('2026-12-24')
})

test('periods', () => {
  const days = (text: string) => {
    const period = parsePeriod(text, ms(NOW))
    return period && `${period.first} ${period.last} ${period.days}`
  }
  expect(days('week')).toBe('2026-12-20 2026-12-26 7')
  expect(days('month')).toBe('2026-11-27 2026-12-26 30')
  expect(days('3d')).toBe('2026-12-24 2026-12-26 3')
  expect(days('2026-12-20')).toBe('2026-12-20 2026-12-20 1')
  expect(days('2026-12-20..2026-12-22')).toBe('2026-12-20 2026-12-22 3')
  for (const bad of ['someday', '', '0d', '2026-02-30', '2026-12-22..2026-12-20', '2026-12-20..', '2026-12-20..2026-12-21..2026-12-22']) {
    expect(days(bad)).toBeUndefined()
  }
  expect(showTime(ms('2026-12-05 09:07'))).toBe('12-05 09:07')
})

// --- A small computer: files by path, and repositories with a few answers of git

type Repo = {
  commits?: { at: string; subject: string; email?: string; hash?: string }[]
  status?: string
  remote?: boolean
  ahead?: number
}
let files: Record<string, { text: string; at: string }> = {}
let repos: Record<string, Repo> = {}
let store: Record<string, unknown> = {}
let greps = 0
const BUILT_IN: Record<string, string> = { brief: 'Short.', report: 'For others.', standup: 'Done, next, blocked.' }

const folderExists = (path: string) => [...Object.keys(files), ...Object.keys(repos).map(repo => `${repo}/x`)].some(each => each.startsWith(`${path}/`))
const repoOf = (path: string) => Object.keys(repos).find(repo => path === repo || path.startsWith(`${repo}/`))

const git = (cwd: string, args: string[]): string | undefined => {
  if (args[0] === 'grep') {
    greps++
    const { text = '' } = files[`${cwd}/${args.at(-1)?.slice(2)}`] ?? {}
    const patterns = args.flatMap((arg, i) => (args[i - 1] === '-e' ? [arg] : []))
    return text.split('\n').flatMap(line => patterns.flatMap(pattern => new RegExp(pattern).exec(line)?.[0] ?? [])).join('\n')
  }
  const path = repoOf(cwd)
  const repo = path === undefined ? undefined : repos[path]
  if (!repo) return undefined
  if (args[0] === 'rev-parse') return `${path}/.git`
  if (args[0] === 'config') return 'me@example.com'
  if (args[0] === 'worktree') return `worktree ${path}\n`
  if (args[0] === 'status') return repo.status ?? ''
  if (args[0] === 'remote') return repo.remote ? 'origin' : ''
  if (args[0] === 'rev-list') return String(repo.ahead ?? 0)
  const since = Number(args.find(arg => arg.startsWith('--since='))?.slice(8) ?? 0) * 1000
  return [...(repo.commits ?? [])]
    .filter(({ at, hash }) => (args[0] === 'show' ? hash === args.at(-1) : ms(at) >= since))
    .sort((a, b) => ms(b.at) - ms(a.at))
    .map(({ at, subject, email = 'Me@example.com', hash = 'none' }) => [hash.padEnd(40, '0'), email, ms(at) / 1000, subject].join('\x1f'))
    .join('\n')
}

const computer = (on: any) => {
  files = {}
  repos = {}
  store = {}
  on('clock.now', () => ({ value: ms(NOW) }))
  on('env.get', (_: any, e: any) => ({ value: e.name === 'HOME' ? '/h' : undefined }))
  on('store.get', (_: any, e: any) => ({ value: store[e.key] }))
  on('store.set', (_: any, e: any) => {
    store[e.key] = e.value
    return { value: undefined }
  })
  on('fs.stat', (_: any, e: any) => {
    if (!folderExists(e.path)) throw new Error('ENOENT')
    return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, version: 1 } }
  })
  on('fs.list', (_: any, e: any) => {
    if (e.path.endsWith('/recap/styles') && !e.path.startsWith('/h/.claude')) {
      return { value: Object.keys(BUILT_IN).map(name => ({ name: `${name}.md`, kind: 'file', size: 1, mtimeMs: 0, isLink: false })) }
    }
    const inside = Object.keys(files).filter(path => path.startsWith(`${e.path}/`))
    if (!inside.length) throw new Error('ENOENT')
    const names = new Set(inside.map(path => path.slice(e.path.length + 1).split('/')[0] as string))
    return {
      value: [...names].map(name => {
        const file = files[`${e.path}/${name}`]
        return { name, kind: file ? 'file' : 'dir', size: file?.text.length ?? 0, mtimeMs: file ? ms(file.at) : 0, isLink: false }
      }),
    }
  })
  on('fs.read', (_: any, e: any) => {
    const text = files[e.path]?.text ?? (e.path.startsWith('/h/') ? undefined : BUILT_IN[/([^/]+)\.md$/.exec(e.path)?.[1] ?? ''])
    if (text === undefined) throw new Error('ENOENT')
    return { value: e.offset === undefined ? text : text.slice(e.offset, e.offset + e.length) }
  })
  on('process.run', (_: any, e: any) => {
    const stdout = git(e.cwd ?? e.init?.cwd, e.argv.slice(2))
    return { value: { exitCode: stdout === undefined ? 128 : 0, stdout: stdout ?? '', stderr: '' } }
  })
  on('command.run', () => ({ text: 'left to Claude' }))
}

const talk = (name: string, cwd: string, at: string, title?: string, type = 'assistant') => {
  const row = { message: { content: 'SECRET' }, type, uuid: 'u', timestamp: new Date(ms(at)).toISOString(), cwd }
  files[`/h/.claude/projects/p/${name}.jsonl`] = {
    at,
    text: [JSON.stringify(row), ...(title ? [JSON.stringify({ type: 'custom-title', customTitle: title })] : [])].join('\n'),
  }
}
const handoff = (project: string, at: string, text: string) => {
  files[`/h/.claude/handoffs/${project.replace(/\//g, '-')}/x.md`] = { at, text }
}
const facts = async ($: any, input: Record<string, string> = {}) => String((await $.tool.run({ tool: 'mcp__recap__facts', ...input })).result)
const command = async ($: any, args: string) => (await $.command.run({ command: 'recap', args })).text

test('only my own commits of the period, and never the text of a conversation', async ($, on) => {
  computer(on)
  repos['/h/code/shop'] = {
    commits: [
      { at: '2026-12-10 12:00', subject: 'too old' },
      { at: '2026-12-25 12:00', subject: 'add cart' },
      { at: '2026-12-25 13:00', subject: 'not mine', email: 'other@example.com' },
      { at: '2026-12-26 12:00', subject: 'fix cart' },
    ],
    status: ' M a\n?? b',
    remote: true,
    ahead: 1,
  }
  talk('a', '/h/code/shop/src', '2026-12-26 12:00', 'Cart work')
  const week = await facts($, { period: 'week' })
  expect(week).toMatch(/Commits: 2\n {2}12-25 12:00 add cart\n {2}12-26 12:00 fix cart\n/)
  expect(week).toMatch(/12-26 12:00 Cart work/)
  expect(week).toMatch(/Uncommitted: 2 files\nNot pushed: 1 commit/)
  expect(week).not.toMatch(/too old|not mine|SECRET/)
  // Without a conversation that day the commit still counts.
  const yesterday = await facts($, { period: 'yesterday' })
  expect(yesterday).toMatch(/add cart/)
  expect(yesterday).not.toMatch(/fix cart|Cart work/)
})

test('a conversation Claude did not answer in is not work', async ($, on) => {
  computer(on)
  repos['/h/code/idle'] = {}
  talk('a', '/h/code/idle', '2026-12-26 12:00', 'Idle', 'system')
  talk('b', '/tmp/claude-1000/x', '2026-12-26 12:00', 'Scratch')
  expect(await facts($)).toMatch(/No work found/)
})

test('a conversation is read once, and then only its new end', async ($, on) => {
  computer(on)
  repos['/h/code/shop'] = {}
  repos['/h/code/blog'] = {}
  talk('a', '/h/code/shop', '2026-12-25 12:00', 'Cart')
  talk('b', '/h/code/blog', '2026-12-26 12:00', 'Theme')
  const first = await facts($, { period: 'week' })
  greps = 0
  expect(await facts($, { period: 'week' })).toBe(first)
  expect(await facts($, { period: 'yesterday' })).toMatch(/Total: 1 project,[\s\S]*12-25 12:00 Cart/)

  // It goes on, in another folder and under a new title.
  const path = '/h/.claude/projects/p/a.jsonl'
  const before = files[path]?.text ?? ''
  talk('a', '/h/code/blog', '2026-12-26 13:00', 'Cart and theme')
  files[path] = { at: NOW, text: `${before}\n${files[path]?.text}` }
  const grown = await facts($, { period: 'week' })
  expect(greps).toBe(0)
  expect(grown).toMatch(/## blog[\s\S]*12-26 13:00 Cart and theme\n {2}12-26 12:00 Theme/)
  expect(grown).toMatch(/## shop[\s\S]*12-25 12:00 Cart and theme/)

  // A shorter one was rewritten, so nothing kept of it counts.
  talk('a', '/h/code/shop', '2026-12-24 12:00', 'Anew')
  expect(await facts($, { period: 'week' })).toMatch(/12-24 12:00 Anew/)
  expect(greps).toBe(1)
  delete files[path]
  expect(await facts($, { period: 'week' })).not.toMatch(/Anew|shop/)
})

test('deleted worktrees, moved folders and folders of repositories join their project', async ($, on) => {
  computer(on)
  repos['/h/code/shop/api'] = { commits: [{ at: '2026-12-26 12:00', subject: 'add cart' }] }
  files['/h/code/shop/notes'] = { at: NOW, text: '' }
  talk('a', '/h/code/shop', '2026-12-26 09:00', 'Plan')
  talk('b', '/h/code/shop/api/.claude/worktrees/gone', '2026-12-26 10:00', 'Worktree')
  talk('c', '/h/old/shop/.claude/worktrees/gone', '2026-12-26 11:00', 'Before the move')
  talk('d', '/h/code', '2026-12-26 12:00', 'Elsewhere')
  const text = await facts($)
  expect(text).toMatch(/Total: 2 projects, 1 commit\n/)
  expect(text).toMatch(/## shop\nFolder: \/h\/code\/shop\nCommits: 1\n {2}12-26 12:00 api: add cart\nConversations: 3\n/)
  expect(text).toMatch(/## code\n/)
})

test('commits dated by timewarp count at their real time', async ($, on) => {
  computer(on)
  repos['/h/code/shop'] = {
    commits: [
      { at: '2026-12-01 10:00', subject: 'really today', hash: 'aaaaaaaaaa' },
      { at: '2026-12-26 10:00', subject: 'really last month', hash: 'bbbbbbbbbb' },
    ],
  }
  files['/h/.claude/timewarp/-h-code-shop/log.tsv'] = {
    at: NOW,
    text: '2026-12-26 11:00\t2026-12-01 10:00\taaaaaaaaaa\tx\n2026-11-26 11:00\t2026-12-26 10:00\tbbbbbbbbbb\tx\n',
  }
  talk('a', '/h/code/shop', '2026-12-26 12:00')
  const text = await facts($)
  expect(text).toMatch(/12-26 11:00 really today/)
  expect(text).not.toMatch(/last month/)
})

test('the handoff gives the next step, with what was done since, unless it is done', async ($, on) => {
  computer(on)
  repos['/h/code/shop'] = { commits: [{ at: '2026-12-26 12:00', subject: 'coupons are in' }] }
  talk('a', '/h/code/shop', '2026-12-25 12:00')
  const text = '# Handoff: the cart\n\n- Language: Spanish\n\n## State\n- Done: totals\n\n## Next steps\n1. Add coupons\n\n## Open questions\nNone\n'
  handoff('/h/code/shop', '2026-12-25 12:00', text)
  const open = await facts($, { period: 'yesterday' })
  expect(open).toMatch(/Language, from the newest handoff: Spanish/)
  expect(open).toMatch(/Commits: 0/)
  expect(open).toMatch(/Newest handoff, 2026-12-25 12:00: the cart\n {2}State:\n {4}- Done: totals\n {2}Next steps:\n {4}1\. Add coupons\n {2}Commits since this handoff: 1\n {4}coupons are in/)
  handoff('/h/code/shop', '2026-12-25 12:00', text.replace('cart\n', 'cart\n\n> **Done** 2026-12-25\n'))
  const done = await facts($, { period: 'yesterday' })
  expect(done).toMatch(/marked done: the cart/)
  expect(done).not.toMatch(/Add coupons|since this handoff/)
})

test('one project, and what is unknown is said', async ($, on) => {
  computer(on)
  for (const name of ['shop', 'blog']) {
    repos[`/h/code/${name}`] = { commits: [{ at: '2026-12-26 12:00', subject: `work on ${name}` }] }
    talk(name, `/h/code/${name}`, '2026-12-26 12:00')
  }
  const text = await facts($, { project: 'SHOP' })
  expect(text).toMatch(/work on shop/)
  expect(text).not.toMatch(/blog/)
  expect(await facts($, { project: 'nope' })).toMatch(/No work in a project "nope".*blog, shop\./)
  expect(await facts($, { period: 'someday' })).toMatch(/Unknown period "someday"/)
  expect(await facts($, { style: 'nope' })).toMatch(/No style "nope"\. There are: brief, report, standup\./)
})

test('styles: the list, the default, and ones of your own', async ($, on) => {
  computer(on)
  expect(await command($, 'style')).toMatch(/\* brief: Short\.\n {2}report: For others\.\n {2}standup/)
  files['/h/.claude/recap/styles/boss.md'] = { at: NOW, text: '\nFor my boss.\nFormal.' }
  files['/h/.claude/recap/styles/report.md'] = { at: NOW, text: 'My own report.' }
  expect(await command($, 'style boss')).toBe('The default recap style is now boss.')
  expect(await command($, 'style')).toMatch(/\* boss: For my boss\. \(your own\)/)
  expect(await facts($)).toMatch(/=== Style: boss ===\nFor my boss\./)
  expect(await facts($, { style: 'report' })).toMatch(/My own report\./)
  expect(await command($, 'style nope')).toMatch(/No style "nope"/)
  delete files['/h/.claude/recap/styles/boss.md']
  expect(await facts($)).toMatch(/=== Style: brief ===\nTell the user: the default style boss no longer exists/)
})

test('everything else is left to Claude', async ($, on) => {
  computer(on)
  for (const args of ['', 'week', 'style new boss Formal', 'week as report', 'style boss, but shorter']) {
    expect(await command($, args)).toBe('left to Claude')
  }
})
