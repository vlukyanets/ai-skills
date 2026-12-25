import { expect, test } from 'claude-code/testing'

const HANDOFF = '# Handoff: x\n\n## Goal\ng\n\n## State\ns\n\n## Next steps\n1. go\n'
const SUMMARY = [{ role: 'user', text: 'engine summary', toolUses: [] }]
const PRESENT = { isFullscreen: false, columns: 80 }

let agents: any[] = []
let labels: unknown[] = []
let contents: Record<string, string> = {}
let missing: string[] = []
let store: Record<string, unknown> = {}
let folders: Record<string, any[]> = {}
let removed: string[] = []
let days: unknown
let results: Record<string, any> = {}
const engine = (on: any, reply: any, env: Record<string, string> = { HOME: '/h' }) => {
  const files: Record<string, string> = {}
  const state: Record<string, unknown> = {}
  on('store.get', (_: any, e: any) => ({ value: store[e.key] }))
  on('store.set', (_: any, e: any) => {
    store[e.key] = e.value
    return { value: undefined }
  })
  on('state.get', (_: any, e: any) => ({ value: { value: state[e.key], version: 1 } }))
  on('state.set', (_: any, e: any) => {
    state[e.key] = e.value
    return { value: { isSet: true, version: 1 } }
  })
  labels = []
  on('ui.status', (_: any, e: any) => {
    labels.push(e.text)
    return { value: undefined }
  })
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('ui.toast', () => ({ value: undefined }))
  on('env.get', (_: any, e: any) => ({ value: env[e.name] }))
  on('session.root', () => ({ value: '/w/app' }))
  on('session.id', () => ({ value: 'sid' }))
  on('session.redact', (_: any, e: any) => ({ value: e.text }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('fs.read', (_: any, e: any) => ({ value: contents[e.path] ?? '```markdown\n# Handoff: t\n```' }))
  on('fs.write', (_: any, e: any) => {
    files[e.path] = String(e.content ?? e.text ?? e.data ?? '')
    return { value: undefined }
  })
  removed = []
  on('settings.read', () => ({ value: days === undefined ? {} : { cleanupPeriodDays: days } }))
  on('fs.exists', (_: any, e: any) => ({ value: !missing.includes(e.path) }))
  on('fs.list', (_: any, e: any) => ({ value: folders[e.path] ?? [] }))
  on('fs.remove', (_: any, e: any) => {
    removed.push(e.path)
    return { value: undefined }
  })
  on('agent.list', () => ({ value: agents }))
  on('tool.call', (_: any, e: any) => ({ result: results[e.tool] ?? {}, isError: false }))
  on('session.append', (_: any, e: any, next: any) => next(e))
  on('model.fork', () => ({ value: reply }))
  on('command.run', () => ({ text: 'skill ran' }))
  on('session.compact', () => ({ messages: SUMMARY }))
  return files
}
const compact = ($: any, trigger: string) =>
  $.session.compact({ trigger, messages: [{ role: 'user', text: 'latest ask', toolUses: [] }] })
const run = ($: any, args: string) =>
  $.command.run({ command: 'handoff', args, origin: { kind: 'composer' }, presentation: PRESENT })
const good = { isAnswered: true, text: HANDOFF, usage: {} }

test('a long message keeps its start and end', async ($, on) => {
  engine(on, good)
  await run($, 'auto')
  const { messages } = await ($ as any).session.compact({
    trigger: 'auto',
    messages: [
      { role: 'user', text: `FIRST ${'x'.repeat(20000)} LAST`, toolUses: [] },
      { role: 'assistant', text: 'ok', toolUses: [] },
    ],
  })
  expect(messages[0].text).toMatch(/FIRST/)
  expect(messages[0].text).toMatch(/LAST/)
})

test('off: compaction is the engine\'s own', async ($, on) => {
  engine(on, good)
  expect((await compact($, 'auto')).messages[0].text).toBe('engine summary')
})

test('on: the conversation restarts from the handoff', async ($, on) => {
  const files = engine(on, good)
  await run($, 'auto')
  const { messages } = await compact($, 'auto')
  expect(messages.length).toBe(2)
  expect(messages[0].text).toMatch(/# Handoff: x/)
  expect(messages[1].text).toBe('latest ask')
  const paths = Object.keys(files)
  expect(paths.length).toBe(1)
  expect(paths[0]).toMatch(/^\/h\/\.claude\/handoffs\/-w-app\/[\d-]+-auto\.md$/)
})

test('CLAUDE_CONFIG_DIR moves the handoffs too', async ($, on) => {
  const files = engine(on, good, { HOME: '/h', CLAUDE_CONFIG_DIR: '/c' })
  await run($, 'auto')
  await compact($, 'auto')
  expect(Object.keys(files)[0]).toMatch(/^\/c\/handoffs\/-w-app\//)
})

test('on: a typed /compact still compacts', async ($, on) => {
  engine(on, good)
  await run($, 'auto')
  expect((await compact($, 'manual')).messages[0].text).toBe('engine summary')
})

test('a failed or incomplete handoff falls back to compaction', async ($, on) => {
  engine(on, { isAnswered: true, text: 'sorry', usage: {} })
  await run($, 'auto')
  expect((await compact($, 'auto')).messages[0].text).toBe('engine summary')
})

test('auto off, and other arguments reach the skill', async ($, on) => {
  engine(on, good)
  await run($, 'auto')
  await run($, 'auto off')
  expect((await compact($, 'auto')).messages[0].text).toBe('engine summary')
  expect((await run($, 'resume')).text).toBe('skill ran')
})

test('on: the last calls and results are kept whole', async ($, on) => {
  engine(on, good)
  await run($, 'auto')
  const use = (id: string) => ({ tool_use_id: id, tool: 'Read', input: {} })
  const result = (id: string) => ({ tool_use_id: id, text: `r-${id}`, isError: false })
  const rows = [
    { role: 'user', text: 'ask', toolUses: [] },
    { role: 'assistant', text: '', toolUses: [use('a')] },
    { role: 'user', text: '', toolUses: [], toolResults: [result('a')] },
    { role: 'assistant', text: '', toolUses: [use('b')] },
    { role: 'assistant', text: '', toolUses: [use('c')] },
    { role: 'user', text: '', toolUses: [], toolResults: [result('b')] },
    { role: 'user', text: '', toolUses: [], toolResults: [result('c')] },
  ]
  const { messages } = await ($ as any).session.compact({ trigger: 'auto', messages: rows })
  expect(messages.length).toBe(5)
  expect(messages[0].text).toMatch(/<message>\nask\n/)
  expect(messages[1].toolUses[0].tool_use_id).toBe('b')
})

test('a second handoff quotes the user, not the first restart', async ($, on) => {
  engine(on, good)
  await run($, 'auto')
  const first = (await compact($, 'auto')).messages
  const { messages } = await ($ as any).session.compact({
    trigger: 'auto',
    messages: [first[0], { role: 'user', text: 'first ask', toolUses: [] }, { role: 'assistant', text: 'ok', toolUses: [] }],
  })
  expect(messages[0].text.split('The context was full').length).toBe(2)
  expect(messages[0].text).toMatch(/first ask/)
})

const note = (id: string, status: string) =>
  `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n</task-notification>`
const append = ($: any, door: string, text: string) =>
  $.session.append({
    message: { type: 'user', role: 'user', content: [{ type: 'text', text }] },
    door,
    origin: { kind: 'engine' },
    uuid: 'u',
  })
const shell = ($: any, id: string) => {
  results = { Bash: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: id, backgroundOutputPath: `/t/${id}.output` } }
  return $.tool.call({ tool: 'Bash', command: `run ${id}`, description: `job ${id}` })
}

test('running work is listed after the restart, finished work is not', async ($, on) => {
  engine(on, good)
  agents = [
    { id: 'a1', type: 'Explore', status: 'running', description: 'look', kind: 'local_agent' },
    { id: 'a2', type: 'Explore', status: 'completed', description: 'old', kind: 'local_agent' },
    { id: 'a3', type: 'Explore', status: 'running', description: 'nested', kind: 'local_agent', parentId: 'a1' },
  ]
  await run($, 'auto')
  for (const id of ['b1', 'b2', 'b3']) await shell($, id)
  await append($, 'delivery', note('b1', 'completed'))
  await append($, 'tool-result', note('b2', 'completed'))
  await append($, 'delivery', note('b3', 'running'))
  const { text } = (await compact($, 'auto')).messages[0]
  agents = []
  expect(text).toMatch(/- subagent `a1`/)
  expect(text.includes('`a2`')).toBe(false)
  expect(text.includes('`a3`')).toBe(false)
  expect(text.includes('`b1`')).toBe(false)
  expect(text).toMatch(/- shell `b2`: job b2; command: run b2; output: \/t\/b2\.output/)
  expect(text).toMatch(/`b3`/)
})

test('stopped work leaves the list', async ($, on) => {
  engine(on, good)
  await shell($, 'b1')
  await shell($, 'b2')
  await ($ as any).tool.call({ tool: 'TaskStop', task_id: 'b1' })
  const list = (await run($, '')).context.join()
  expect(list.includes('`b1`')).toBe(false)
  expect(list).toMatch(/`b2`/)
})

test('the end of a turn corrects the list', async ($, on) => {
  engine(on, good)
  on('classic.Stop', () => ({}))
  await run($, 'auto')
  await shell($, 'b1')
  await shell($, 'b2')
  await ($ as any).classic.Stop({
    stop_hook_active: false,
    background_tasks: [
      { id: 'b2', type: 'shell', status: 'running', description: 'job b2', command: 'run b2' },
      { id: 'm1', type: 'monitor', status: 'running', description: 'watch' },
      { id: 'a1', type: 'subagent', status: 'running', description: 'look' },
    ],
  })
  const { text } = (await compact($, 'auto')).messages[0]
  expect(text.includes('`b1`')).toBe(false)
  expect(text).toMatch(/`b2`.*output: \/t\/b2\.output/)
  expect(text).toMatch(/- monitor `m1`: watch/)
  expect(text.includes('`a1`')).toBe(false)
})

test('a plain /handoff gets the list, resume does not', async ($, on) => {
  engine(on, good)
  await shell($, 'b1')
  expect((await run($, 'finish it')).context.join()).toMatch(/shell `b1`/)
  expect((await run($, 'resume')).context).toBe(undefined)
})

const file = (name: string, age: number) =>
  ({ name, kind: 'file', size: 1, mtimeMs: Date.now() - age * 24 * 60 * 60 * 1000, isLink: false })
const dir = (name: string) => ({ name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })
const stored = () => ({
  '/h/.claude/handoffs': [dir('-w-app'), dir('-w-gone'), file('2020-01-01-1000-loose.md', 90)],
  '/h/.claude/handoffs/-w-app': [
    file('2026-01-01-1000-old.md', 40),
    file('2026-01-02-100000-auto.md', 31),
    file('notes.md', 90),
    file('2026-02-01-1000-recent.md', 10),
  ],
  '/h/.claude/handoffs/-w-gone': [file('2025-01-01-1000-a.md', 90), file('2025-01-02-1000-b.md', 80)],
})

test('old handoffs go, the newest of each project and other files stay', async ($, on) => {
  engine(on, good)
  folders = stored()
  days = undefined
  await run($, '')
  expect(removed.sort()).toEqual([
    '/h/.claude/handoffs/-w-app/2026-01-01-1000-old.md',
    '/h/.claude/handoffs/-w-app/2026-01-02-100000-auto.md',
    '/h/.claude/handoffs/-w-gone/2025-01-01-1000-a.md',
  ])
  folders = {}
})

test('cleanupPeriodDays sets the age, and an auto handoff cleans up too', async ($, on) => {
  engine(on, good)
  folders = stored()
  days = 35
  await run($, 'auto')
  expect(removed).toEqual([])
  await compact($, 'auto')
  expect(removed.length).toBe(2)
  folders = {}
  days = undefined
})

test('resume deletes nothing', async ($, on) => {
  engine(on, good)
  folders = stored()
  await run($, 'resume')
  expect(removed).toEqual([])
  folders = {}
})

test('the label comes back with every turn while auto is on, and only then', async ($, on) => {
  engine(on, good)
  const turn = (agentId?: string) => ($ as any).turn.start({ text: 'hi', turnId: 't', ...(agentId && { agentId }) })
  await turn()
  expect(labels).toEqual([])
  await run($, 'auto')
  labels = []
  await turn()
  await turn('a1')
  expect(labels).toEqual(['auto'])
  await run($, 'auto off')
  labels = []
  await turn()
  expect(labels).toEqual([])
})

const isHandoff = async ($: any) => (await compact($, 'auto')).messages[0].text !== 'engine summary'

test('always: a new conversation hands off without being asked', async ($, on) => {
  store = { always: true }
  engine(on, good)
  expect(await isHandoff($)).toBe(true)
  await ($ as any).turn.start({ text: 'hi', turnId: 't' })
  expect(labels).toEqual(['auto'])
  store = {}
})

test('always: auto off still wins in one conversation', async ($, on) => {
  store = { always: true }
  engine(on, good)
  await run($, 'auto off')
  expect(await isHandoff($)).toBe(false)
  await run($, 'auto always')
  expect(await isHandoff($)).toBe(true)
  store = {}
})

test('always off keeps a conversation that was turned on by itself', async ($, on) => {
  store = {}
  engine(on, good)
  await run($, 'auto always')
  expect(store.always).toBe(true)
  expect((await run($, 'auto always off')).text).toMatch(/In this one it is off/)
  expect(await isHandoff($)).toBe(false)
  await run($, 'auto')
  expect((await run($, 'auto always off')).text).toMatch(/still on/)
  expect(await isHandoff($)).toBe(true)
  store = {}
})

test('list shows the newest handoff of each project, newest first', async ($, on) => {
  engine(on, good)
  folders = stored()
  contents = {
    '/h/.claude/handoffs/-w-app/2026-02-01-1000-recent.md':
      '# Handoff: parser\n\n- Directory: /w/app/src/deep, branch main\n\n## Next steps\n1. Run the\n   tests\n2. WAIT (ok): push\n\n## Open questions\nNone\n',
    '/h/.claude/handoffs/-w-gone/2025-01-02-1000-b.md':
      '# Handoff: old job\n\n- Directory: /w/gone (not a git repository)\n\n## Next steps\n1. WAIT (user picks a name): rename\n',
  }
  missing = ['/w/gone']
  const { text } = await run($, 'list')
  expect(text).toMatch(/1\. \/w\/app, 10 days ago\n   parser\n   Next: Run the tests\n   ~\/\.claude/)
  expect(text).toMatch(/2\. \/w\/gone \(folder deleted\), 80 days ago\n   old job\n   Waiting for you: \(user picks a name\): rename/)
  expect(text.includes('old.md')).toBe(false)
  expect(removed).toEqual([])
  folders = {}
  contents = {}
  missing = []
})

test('list copes with no handoffs and with files that lost their headings', async ($, on) => {
  engine(on, good)
  expect((await run($, 'list')).text).toMatch(/No handoffs yet/)
  folders = stored()
  contents = { '/h/.claude/handoffs/-w-app/2026-02-01-1000-recent.md': 'edited by hand' }
  expect((await run($, 'list')).text).toMatch(/1\. -w-app, 10 days ago\n   \(no title\)\n   ~/)
  folders = {}
  contents = {}
})

test('status tells this conversation and every conversation apart', async ($, on) => {
  store = {}
  engine(on, good)
  const status = async () => (await run($, 'status')).text
  expect(await status()).toMatch(/This conversation: auto handoff is off \(nothing set here.*\nEvery conversation on this computer: off\./)
  await run($, 'auto')
  expect(await status()).toMatch(/is on \(set here with \/handoff auto\)\.\nEvery.*: off\./)
  await run($, 'auto always')
  expect(await status()).toMatch(/is on \(nothing set here.*\nEvery.*: on\./)
  await run($, 'auto off')
  expect(await status()).toMatch(/is off \(set here with \/handoff auto off\)\.\nEvery.*: on\./)
  store = {}
})
