import { expect, test } from 'claude-code/testing'

const HANDOFF = '# Handoff: x\n\n## Goal\ng\n\n## State\ns\n\n## Next steps\n1. go\n'
const SUMMARY = [{ role: 'user', text: 'engine summary', toolUses: [] }]
const PRESENT = { isFullscreen: false, columns: 80 }

let agents: any[] = []
let labels: unknown[] = []
let toasts: string[] = []
let asked: string[] = []
let repo: Record<string, string | null> = {}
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
  asked = []
  on('session.usage', () => ({ value: { startedAt: 0, rateLimits: [], context: { window: 1000, breakdown: { rawMaxTokens: 1000 } } } }))
  on('session.measure', (_: any, e: any) => ({ changed: e.changed }))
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
  toasts = []
  on('ui.toast', (_: any, e: any) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('env.get', (_: any, e: any) => ({ value: env[e.name] }))
  on('session.root', () => ({ value: '/w/app' }))
  on('session.id', () => ({ value: 'sid' }))
  on('session.redact', (_: any, e: any) => ({ value: e.text }))
  on('process.run', (_: any, e: any) => {
    const answer = repo[(e.argv ?? e.command ?? e.cmd).slice(1).join(' ')]

    return { value: { exitCode: answer === null ? 1 : 0, stdout: answer ?? '', stderr: '' } }
  })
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
  on('command.run', (_: any, e: any) => {
    if (e.command === 'compact') asked.push(e.args)
    return { text: 'skill ran' }
  })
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

test('list and the panel use the line written for the user', async ($, on) => {
  const files = engine(on, good)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  folders = stored()
  const waiting = '/h/.claude/handoffs/-w-gone/2025-01-02-1000-b.md'
  contents = {
    '/h/.claude/handoffs/-w-app/2026-02-01-1000-recent.md':
      '# Handoff: parser, `fix/x` (PR 7)\n\n- In short: Fixing the parser. Tests come next.\n- Directory: /w/app, branch main\n\n## Next steps\n1. Run `t.sh`\n',
    [waiting]: '# Handoff: job\n\n- In short: Pick a name for the job.\n- Directory: /w/gone, branch main\n\n## Next steps\n1. WAIT (name): rename\n',
  }
  const { text } = await run($, 'list')
  expect(text).toMatch(/1\. \/w\/app, 10 days ago\n   Fixing the parser\. Tests come next\.\n   ~/)
  expect(text).toMatch(/80 days ago, waiting for you\n   Pick a name for the job\.\n   ~/)

  expect((await run($, 'panel')).text).toBe('The panel is open.')
  for (const surface of ['terminal', 'desktop'] as const) {
    const panel = await $.ui.mount({
      plugin: 'handoff',
      component: 'Pane',
      requestId: 'handoffs',
      surface,
      props: { title: 'Projects', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
    } as any)
    expect(await panel.find({ type: 'Text', text: /Waiting for you/ } as any)).toBeDefined()
    expect(await panel.find({ type: 'Text', text: /Pick a name/ } as any)).toBeDefined()
    expect(await panel.find({ type: 'Text', text: /^Done$/ } as any)).toBeUndefined()
    await panel.press({ key: `done:${waiting}` } as any)
    expect(files[waiting]).toMatch(/^# Handoff: job\n\n> \*\*Done\*\*/)
    const original = contents[waiting] as string
    contents = { ...contents, [waiting]: files[waiting] as string }
    await panel.press({ key: 'refresh' } as any)
    expect(await panel.find({ type: 'Text', text: /Waiting for you/ } as any)).toBeUndefined()
    await panel.press({ key: `reopen:${waiting}` } as any)
    expect(files[waiting]).toBe(original)
    contents = { ...contents, [waiting]: original }
    await panel.unmount()
  }
  folders = {}
  contents = {}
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
  expect(await status()).toMatch(/This conversation: auto handoff is off \(nothing set here.*\nThis project \(\/w\/app\): not set\.\nEvery conversation on this computer: off\./)
  await run($, 'auto')
  expect(await status()).toMatch(/is on \(set here with \/handoff auto\)\.\nThis.*\nEvery.*: off\./)
  await run($, 'auto always')
  expect(await status()).toMatch(/is on \(nothing set here.*\nThis.*\nEvery.*: on\./)
  await run($, 'auto off')
  expect(await status()).toMatch(/is off \(set here with \/handoff auto off\)\.\nThis.*\nEvery.*: on\./)
  store = {}
})

test('done hides a project from the list until it is taken back', async ($, on) => {
  const files = engine(on, good)
  folders = stored()
  const path = '/h/.claude/handoffs/-w-app/2026-02-01-1000-recent.md'
  const original = '# Handoff: parser\n\n- Directory: /w/app, branch main\n'
  contents = { [path]: original }
  expect((await run($, 'done')).text).toMatch(/Marked done: parser/)
  expect(files[path]).toMatch(/^# Handoff: parser\n\n> \*\*Done\*\* \d{4}-\d\d-\d\d\n\n- Directory/)
  contents = { [path]: files[path] ?? '' }
  expect((await run($, 'done')).text).toMatch(/Already marked done/)
  const { text } = await run($, 'list')
  expect(text.includes('parser')).toBe(false)
  expect(text).toMatch(/Marked done and left out: 1\./)
  expect((await run($, 'done off /w/app')).text).toMatch(/No longer marked done/)
  expect(files[path]).toBe(original)
  folders = {}
  contents = {}
})

test('done as the start of a sentence is still a focus', async ($, on) => {
  engine(on, good)
  expect((await run($, 'done with the parser, now the tests')).text).toBe('skill ran')
  expect((await run($, 'done')).text).toMatch(/No handoffs for \/w\/app/)
})

const NEW = 'b'.repeat(40)
const OLD = 'a'.repeat(40)
const resume = async ($: any, on: any, git: Record<string, string | null>, commit = `- Commit: ${OLD}\n`) => {
  engine(on, good)
  folders = stored()
  contents = { '/h/.claude/handoffs/-w-app/2026-02-01-1000-recent.md': `# Handoff: p\n\n- Directory: /w/app, branch main\n${commit}` }
  repo = { 'rev-parse HEAD': NEW, 'rev-parse --abbrev-ref HEAD': 'main', [`cat-file -t ${OLD}`]: 'commit', ...git }
  const answer = (await run($, 'resume')).context?.join()
  folders = {}
  contents = {}
  repo = {}
  return answer
}

test('resume reports new commits and another branch', async ($, on) => {
  const note = await resume($, on, {
    'rev-parse --abbrev-ref HEAD': 'fix',
    [`log --oneline -20 ${OLD}..HEAD`]: 'bbb newer work',
    'status --short': ' M a.ts',
  })
  expect(note).toMatch(/Branch: CHANGED from main to fix\./)
  expect(note).toMatch(/New since the handoff:\nbbb newer work/)
  expect(note).toMatch(/Uncommitted now[^\n]*\n M a\.ts/)
})

test('resume reports an unchanged repository', async ($, on) => {
  const note = await resume($, on, { 'rev-parse HEAD': OLD })
  expect(note).toMatch(/Branch: still main\.\nCommits: none since the handoff\./)
  expect(note).toMatch(/\(nothing\)/)
})

test('resume reports a rewritten history and a missing commit', async ($, on) => {
  expect(await resume($, on, { [`merge-base --is-ancestor ${OLD} HEAD`]: null })).toMatch(/no longer in this branch's history/)
})

test('resume copes with a missing commit, an older handoff and no git', async ($, on) => {
  expect(await resume($, on, { [`cat-file -t ${OLD}`]: null })).toMatch(/is not in this repository/)
})

test('resume of a handoff with no commit says so', async ($, on) => {
  expect(await resume($, on, {}, '')).toMatch(/recorded none to compare with/)
})

test('resume outside git adds nothing', async ($, on) => {
  expect(await resume($, on, { 'rev-parse HEAD': null })).toBe(undefined)
})

test('a project can be left out of always, and a conversation still decides for itself', async ($, on) => {
  store = { always: true }
  engine(on, good)
  await run($, 'auto off project')
  expect(store['project:/w/app']).toBe(false)
  expect(await isHandoff($)).toBe(false)
  expect((await run($, 'status')).text).toMatch(/is off \(nothing set here, so it follows the setting for this project\)\.\nThis project \(\/w\/app\): off\.\nEvery.*: on\./)
  expect((await run($, 'auto always')).text).toMatch(/off, because of this project/)
  await run($, 'auto')
  expect(await isHandoff($)).toBe(true)
  await run($, 'auto on project')
  store.always = false
  expect(await isHandoff($)).toBe(true)
  store = {}
})

const measure = async ($: any, tokens: number) => {
  await $.session.measure({ context: { tokens, window: 5000 }, rateLimits: [], changed: ['context'] })
  await new Promise<void>(resolve => resolve())
}

test('between turns it hands off from 70%, once, and again only when refilled', async ($, on) => {
  engine(on, good)
  await measure($, 900)
  expect(asked).toEqual([])
  await run($, 'auto')
  await measure($, 690)
  expect(asked).toEqual([])
  await measure($, 710)
  expect(asked).toEqual(['as an auto handoff'])
  await measure($, 400)
  await measure($, 690)
  expect(asked.length).toBe(1)
  await measure($, 720)
  expect(asked.length).toBe(2)
  // The fixed part alone is over the limit: no handoff after every turn.
  await measure($, 705)
  await measure($, 715)
  expect(asked.length).toBe(2)
})

test('the limit can be changed and switched off', async ($, on) => {
  store = {}
  engine(on, good)
  await run($, 'auto')
  expect((await run($, 'auto at 5')).text).toMatch(/from 20 to 95/)
  await run($, 'auto at off')
  await measure($, 950)
  expect(asked).toEqual([])
  expect((await run($, 'status')).text).toMatch(/never, only when the context is full/)
  await run($, 'auto at 50%')
  await measure($, 510)
  expect(asked.length).toBe(1)
  expect((await run($, 'status')).text).toMatch(/from 50% of the context/)
  store = {}
})

test('an early handoff keeps the last answer and waits for the user', async ($, on) => {
  engine(on, good)
  await run($, 'auto')
  const early = (instructions?: string) =>
    ($ as any).session.compact({
      trigger: 'manual',
      ...(instructions && { instructions }),
      messages: [
        { role: 'user', text: 'which one?', toolUses: [] },
        { role: 'assistant', text: 'A or B?', toolUses: [] },
        { role: 'user', text: '<command-name>/compact</command-name>', toolUses: [] },
      ],
    })
  const { messages } = await early('as an auto handoff')
  expect(messages.length).toBe(2)
  expect(messages[0].text).toMatch(/<message>\nwhich one\?\n<\/message>/)
  expect(messages[0].text).toMatch(/Wait for the user's next message/)
  expect(messages[0].text.includes('command-name')).toBe(false)
  expect(messages[1].text).toBe('A or B?')
  expect((await early()).messages[0].text).toBe('engine summary')
})

const mode = (surface: string, modes: string[] = []) =>
  ({ plugin: 'handoff', component: 'SessionMode', requestId: 'session-mode', surface, props: { modes } }) as any

test('the desktop app gets a label, and a switch in the right-click menu', async ($, on) => {
  engine(on, good)
  const label = await $.ui.mount(mode('desktop'))
  const menu = await $.ui.mount({
    plugin: 'handoff',
    component: 'ContextMenu',
    requestId: 'menu:1',
    surface: 'desktop',
    props: { row: { component: 'AssistantMessage', requestId: 'm1' } },
  } as any)
  const shown = async () => [
    (await label.find({ type: 'Text', text: /Auto handoff/ }))?.text,
    (await menu.find({ type: 'Button', key: 'auto' }))?.text,
  ]
  expect(await shown()).toEqual(['Auto handoff: off', 'Turn auto handoff on here'])
  // A button there would get a background from the app.
  expect(await label.find({ type: 'Button' })).toBeUndefined()
  await menu.press({ key: 'auto' } as any)
  expect(await shown()).toEqual(['Auto handoff: on', 'Turn auto handoff off here'])
  expect((await compact($, 'auto')).messages[0].text).toMatch(/# Handoff: x/)
  // The small label stays away.
  expect(labels.filter(Boolean)).toEqual([])
  await menu.press({ key: 'auto' } as any)
  expect(await shown()).toEqual(['Auto handoff: off', 'Turn auto handoff on here'])
  await run($, 'auto')
  expect(await shown()).toEqual(['Auto handoff: on', 'Turn auto handoff off here'])
  await label.unmount()
  await menu.unmount()
})

test('a terminal keeps its label of its own', async ($, on) => {
  engine(on, good)
  const ui = await $.ui.mount(mode('terminal', ['focus']))
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await run($, 'auto')
  expect(labels).toEqual(['auto'])
  await ui.unmount()
})

test('the menu also switches every conversation', async ($, on) => {
  store = {}
  engine(on, good)
  const menu = await $.ui.mount({
    plugin: 'handoff',
    component: 'ContextMenu',
    requestId: 'menu:2',
    surface: 'desktop',
    props: { row: { component: 'AssistantMessage', requestId: 'm1' } },
  } as any)
  const label = await $.ui.mount(mode('desktop'))
  const rows = async () => [
    (await menu.find({ type: 'Button', key: 'auto' }))?.text,
    (await menu.find({ type: 'Button', key: 'always' }))?.text,
  ]
  expect(await rows()).toEqual(['Turn auto handoff on here', 'Turn auto handoff on everywhere'])
  await menu.press({ key: 'always' } as any)
  expect(store.always).toBe(true)
  expect(await rows()).toEqual(['Turn auto handoff off here', 'Turn auto handoff off everywhere'])
  // One conversation can still differ, and stays so.
  await menu.press({ key: 'auto' } as any)
  expect(await rows()).toEqual(['Turn auto handoff on here', 'Turn auto handoff off everywhere'])
  await menu.press({ key: 'always' } as any)
  expect(store.always).toBe(false)
  expect(await rows()).toEqual(['Turn auto handoff on here', 'Turn auto handoff on everywhere'])
  await menu.unmount()
  await label.unmount()
  store = {}
})

test('the message after a handoff is the line written for the user', async ($, on) => {
  const early = {
    trigger: 'manual',
    instructions: 'as an auto handoff',
    messages: [{ role: 'user', text: 'ask', toolUses: [] }, { role: 'assistant', text: 'done', toolUses: [] }],
  }
  const reply = { ...good, text: HANDOFF.replace('x\n', 'shop, `fix/cart` (PR 7 open); more\n\n- In short: Fixing the cart. Next: your yes to the new design.\n') }
  engine(on, reply)
  await run($, 'auto')
  await compact($, 'auto')
  await ($ as any).session.compact(early)
  // Claude's own message, in the user's language, stands in place of ours.
  const file = reply.text
  reply.text = `Message: Прибрал длинный чат. Жду ваше решение по скидке.\n\n${file}`
  await ($ as any).session.compact(early)
  expect(toasts.pop()).toBe('Прибрал длинный чат. Жду ваше решение по скидке.')
  // Left out by the model: the title, without its asides.
  reply.text = HANDOFF.replace('x\n', 'shop, `fix/cart` (PR 7 open); more\n')
  await ($ as any).session.compact(early)
  reply.text = HANDOFF.replace('x\n', `x\n\n- In short: ${'word '.repeat(60)}\n`)
  await ($ as any).session.compact(early)
  expect(toasts.slice(0, 3)).toEqual([
    'Long chat tidied up, still working. Fixing the cart. Next: your yes to the new design.',
    'Long chat tidied up. Fixing the cart. Next: your yes to the new design.',
    'Long chat tidied up. shop, fix/cart',
  ])
  expect(toasts[3]).toMatch(/ word…$/)
})

test('a failed handoff says that the context is compacted instead', async ($, on) => {
  engine(on, { isAnswered: false, reason: 'api-error' })
  await run($, 'auto')
  await compact($, 'auto')
  expect(toasts).toEqual([
    "Couldn't tidy up the long chat, so it was compacted the usual way: no handoff written: api-error",
  ])
})
