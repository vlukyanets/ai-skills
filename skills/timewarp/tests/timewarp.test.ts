import { expect, test } from 'claude-code/testing'

import { gitDate, parseHours, parseMoment, parseSpan, read, show } from '../hooks/clock'

const HOUR = 3_600_000
const ms = (text: string) => new Date(text.replace(' ', 'T')).getTime()
const WORK = { from: 600, to: 1140, days: [1, 2, 3, 4, 5] }

test('without hours the timeline runs at the speed of real time', () => {
  const line = { isOn: true, real: ms('2026-12-25 16:00'), alt: ms('2026-12-20 10:00') }
  expect(show(read(line, ms('2026-12-25 16:40')))).toBe('2026-12-20 10:40')
})

test('hours skip nights and weekends', () => {
  // 2026-12-18 is a Friday.
  const line = { isOn: true, real: ms('2026-12-24 12:00'), alt: ms('2026-12-18 18:30'), hours: WORK }
  expect(show(read(line, ms('2026-12-24 12:20')))).toBe('2026-12-18 18:50')
  expect(show(read(line, ms('2026-12-24 13:00')))).toBe('2026-12-21 10:30')
  expect(show(read(line, ms('2026-12-24 22:00')))).toBe('2026-12-22 10:30')
})

test('the timeline never passes real time and never goes back', () => {
  const line = { isOn: true, real: ms('2026-12-18 18:59'), alt: ms('2026-12-18 18:58'), hours: WORK }
  let before = 0
  for (let now = line.real; now < ms('2026-12-23 12:00'); now += 7 * 60_000) {
    const time = read(line, now)
    if (time > now || time < before) throw new Error(`${show(now)} reads ${show(time)}`)
    before = time
  }
  expect(show(read(line, ms('2026-12-20 12:00')))).toBe('2026-12-18 18:59')
})

test('what the user types is read strictly', () => {
  expect(parseHours('10-19 mon-fri')).toEqual(WORK)
  expect(parseHours('9:30-18')).toEqual({ from: 570, to: 1080, days: [0, 1, 2, 3, 4, 5, 6] })
  expect(parseHours('10-19 sat-mon')).toEqual({ from: 600, to: 1140, days: [0, 1, 6] })
  for (const bad of ['19-10', '10-25', '10-19 foo', '10', '10-19 mon-']) expect(parseHours(bad)).toBeUndefined()
  expect(parseMoment('2026-12-20 10:00', 0)).toBe(ms('2026-12-20 10:00'))
  expect(parseMoment('2026-12-20', 600)).toBe(ms('2026-12-20 10:00'))
  for (const bad of ['2026-02-30', '2026-12-20 25:00', 'yesterday', '']) expect(parseMoment(bad, 0)).toBeUndefined()
  expect(parseSpan('1d 2h30m')).toBe(26.5 * HOUR)
  for (const bad of ['2', 'h', '-2h', '']) expect(parseSpan(bad)).toBeUndefined()
  expect(gitDate(ms('2026-12-20 10:00'))).toMatch(/^@\d+ [+-]\d{4}$/)
})

let env: Record<string, string | undefined> = {}
let store: Record<string, any> = {}
let files: Record<string, string> = {}
let touched: string[][] = []
let ran: (string | undefined)[] = []
let labels: unknown[] = []
let now = 0
let repo: { hash: string; time: number; files: string[] }[] = []
let dirty: string[] = []
let refuse = false
let toasts: string[] = []
const engine = (on: any, onBash: () => void = () => undefined) => {
  env = { HOME: '/h' }
  store = {}
  files = {}
  touched = []
  ran = []
  labels = []
  now = ms('2026-12-25 16:00')
  repo = [{ hash: 'aaa', time: ms('2026-12-19 12:00'), files: ['old'] }]
  dirty = []
  refuse = false
  toasts = []
  on('clock.now', () => ({ value: now }))
  on('session.root', () => ({ value: '/w/app' }))
  on('env.get', (_: any, e: any) => ({ value: env[e.name] }))
  on('env.set', (_: any, e: any) => {
    if (refuse) return { value: { deny: 'held' } }
    env[e.name] = e.value
    return { value: {} }
  })
  on('store.get', (_: any, e: any) => ({ value: store[e.key] }))
  on('store.set', (_: any, e: any) => {
    store[e.key] = e.value
    return { value: undefined }
  })
  on('ui.status', (_: any, e: any) => {
    labels.push(e.text)
    return { value: undefined }
  })
  on('ui.toast', (_: any, e: any) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('fs.exists', (_: any, e: any) => ({ value: e.path in files }))
  on('fs.read', (_: any, e: any) => ({ value: files[e.path] }))
  on('fs.write', (_: any, e: any) => {
    files[e.path] = String(e.content ?? e.text ?? e.data ?? '')
    return { value: undefined }
  })
  on('process.run', (_: any, e: any) => {
    const argv: string[] = e.argv ?? e.command ?? e.cmd
    const args = argv.slice(1).join(' ')
    const head = repo.at(-1)
    let out: string | undefined = ''
    if (argv[0] === 'touch') touched.push(argv)
    else if (args.includes('--show-toplevel')) out = '/w/app'
    else if (args.includes('--git-common-dir')) out = '/w/app/.git'
    else if (args.includes('--verify')) out = head?.hash
    else if (args.startsWith('log -1')) out = head && String(head.time / 1000)
    else if (args.startsWith('log --reverse')) {
      const from = repo.findIndex(c => c.hash === argv.at(-1)?.split('..')[0])
      out = repo.slice(from + 1).map(c => `${c.hash} ${c.time / 1000} msg ${c.hash}`).join('\n')
    } else if (args.startsWith('diff-tree')) out = repo.find(c => c.hash === argv.at(-1))?.files.join('\0')
    else if (args.startsWith('diff ')) out = dirty.join('\0')

    return { value: { exitCode: out === undefined ? 1 : 0, stdout: out ?? '', stderr: '' } }
  })
  on('tool.run', () => {
    ran.push(env.GIT_COMMITTER_DATE)
    onBash()
    return { result: { stdout: '', stderr: '', interrupted: false } }
  })
  on('tool.check', () => ({ decision: 'allow' }))
}
const type = async ($: any, args: string, command = 'timewarp') =>
  (await $.command.run({
    command,
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 80 },
  })).text
const bash = ($: any, command = 'git commit -m x') => $.tool.call({ tool: 'Bash', command })
const envTime = () => Number(/^@(\d+)/.exec(env.GIT_COMMITTER_DATE ?? '')?.[1]) * 1000
const commit = (hash: string, names: string[]) => () => repo.push({ hash, time: envTime(), files: names })

test('off, nothing is changed', async ($, on) => {
  engine(on)
  await bash($)
  expect(ran).toEqual([undefined])
  expect(labels).toEqual([])
})

test('a commit, its files and the log get the timeline date', async ($, on) => {
  engine(on, commit('bbb', ['a.txt', 'b.txt']))
  expect(await type($, 'start 2026-12-20 10:00')).toMatch(/starts at sun 2026-12-20 10:00/)
  dirty = ['b.txt']
  now += 40 * 60_000
  await bash($)
  expect(ran).toEqual([gitDate(ms('2026-12-20 10:40'))])
  expect(env.GIT_AUTHOR_DATE).toBe(env.GIT_COMMITTER_DATE)
  expect(touched.map(t => t.slice(-3))).toEqual([['202612201040.00', '--', 'a.txt']])
  expect(files['/h/.claude/timewarp/-w-app/log.tsv']).toBe('2026-12-25 16:40\t2026-12-20 10:40\tbbb\tmsg bbb\n')
  expect(await type($, 'status')).toMatch(/2026-12-20 10:40 \(2026-12-25 16:40\) bbb msg bbb/)
})

test('two commits at the same moment stay in order, and pulled ones are left alone', async ($, on) => {
  const next = [commit('bbb', ['a']), () => repo.push({ hash: 'ccc', time: ms('2026-12-20 11:00'), files: ['pulled'] }), () => undefined]
  engine(on, () => next.shift()?.())
  await type($, 'start 2026-12-20 10:00')
  await bash($)
  await bash($)
  await bash($)
  expect(ran).toEqual(['2026-12-20 10:00:00', '2026-12-20 10:00:01', '2026-12-20 11:00:01'].map(t => gitDate(ms(t))))
  expect(touched.map(t => t.at(-1))).toEqual(['a'])
  expect(await type($, 'status')).toMatch(/last commit is later than the timeline's own sun 2026-12-20 10:00/)
})

test('a start in the future or before the last commit is refused', async ($, on) => {
  engine(on)
  expect(await type($, 'start 2026-12-26 10:00')).toMatch(/cannot be in the future/)
  expect(await type($, 'start 2026-12-18 10:00')).toMatch(/last commit here is from sat 2026-12-19 12:00/)
  await bash($)
  expect(ran).toEqual([undefined])
})

test('it can be moved, but not past real time', async ($, on) => {
  engine(on)
  expect(await type($, '+2h')).toMatch(/is off/)
  await type($, 'start 2026-12-20 10:00')
  expect(await type($, '+2h')).toMatch(/reads sun 2026-12-20 12:00/)
  expect(await type($, '+9d')).toMatch(/Not moved/)
  await bash($)
  expect(ran).toEqual([gitDate(ms('2026-12-20 12:00'))])
})

test('hours can be set before or during a timeline', async ($, on) => {
  engine(on)
  expect(await type($, 'hours 10-19 mon-fri')).toMatch(/10:00-19:00, mon tue wed thu fri.*It is off/)
  expect(await type($, 'start 2026-12-20')).toMatch(/starts at mon 2026-12-21 10:00/)
  expect(await type($, 'hours off')).toMatch(/around the clock/)
  now += 12 * HOUR
  expect(await type($, 'status')).toMatch(/reads mon 2026-12-21 22:00/)
})

test('off goes back to real time', async ($, on) => {
  engine(on)
  await type($, 'start 2026-12-20 10:00')
  await type($, 'off')
  await bash($)
  expect(ran).toEqual([undefined])
  expect(labels.at(-1)).toBeUndefined()
})

test('git is not run with the real time when the date cannot be set', async ($, on) => {
  engine(on)
  await type($, 'start 2026-12-20 10:00')
  refuse = true
  await bash($)
  expect(ran).toEqual([])
  await bash($, 'ls')
  expect(ran.length).toBe(1)
})

test('anything else shows the usage', async ($, on) => {
  engine(on)
  expect(await type($, 'strat 2026-12-20')).toMatch(/\/timewarp start/)
  expect(await type($, 'status', 'timewarp:timewarp')).toMatch(/^Off for/)
})

test('the desktop app gets a label and menu rows while the timeline runs', async ($, on) => {
  engine(on)
  const mount = (component: string, props: any) =>
    $.ui.mount({ plugin: 'timewarp', component, requestId: component, surface: 'desktop', props } as any)
  const line = await mount('SessionMode', { modes: [] })
  const menu = await mount('ContextMenu', { row: { component: 'AssistantMessage', requestId: 'm1' } })
  const text = async () => (await line.find({ type: 'Text', text: /Timewarp/ }))?.text
  expect(await text()).toBeUndefined()
  expect(await menu.find({ type: 'Button' })).toBeUndefined()
  await type($, 'start 2026-12-24 10:00')
  expect(await text()).toBe('Timewarp: 24 Dec 10:00')
  // The app's small label stays away.
  expect(labels.filter(Boolean)).toEqual([])
  await menu.press({ key: 'hour' } as any)
  expect(await text()).toBe('Timewarp: 24 Dec 11:00')
  expect(toasts).toEqual([])
  await type($, '+1d 4h 30m')
  await menu.press({ key: 'hour' } as any)
  expect(await text()).toBe('Timewarp: 25 Dec 15:30')
  expect(toasts.join()).toMatch(/Not moved/)
  await menu.press({ key: 'off' } as any)
  expect(await text()).toBeUndefined()
  expect(await menu.find({ type: 'Button' })).toBeUndefined()
  await bash($)
  expect(ran).toEqual([undefined])
  await line.unmount()
  await menu.unmount()
})

test('a terminal gets the label under the prompt', async ($, on) => {
  engine(on)
  await type($, 'start 2026-12-20 10:00')
  expect(labels).toEqual(['2026-12-20 10:00'])
})
