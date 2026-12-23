import { expect, test } from 'claude-code/testing'

const HANDOFF = '# Handoff: x\n\n## Goal\ng\n\n## State\ns\n\n## Next steps\n1. go\n'
const SUMMARY = [{ role: 'user', text: 'engine summary', toolUses: [] }]
const PRESENT = { isFullscreen: false, columns: 80 }

const engine = (on: any, reply: any, env: Record<string, string> = { HOME: '/h' }) => {
  const files: Record<string, string> = {}
  let auto: unknown
  on('state.get', () => ({ value: { value: auto, version: 1 } }))
  on('state.set', (_: any, e: any) => {
    auto = e.value
    return { value: { isSet: true, version: 1 } }
  })
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('env.get', (_: any, e: any) => ({ value: env[e.name] }))
  on('session.root', () => ({ value: '/w/app' }))
  on('session.id', () => ({ value: 'sid' }))
  on('session.redact', (_: any, e: any) => ({ value: e.text }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('fs.read', () => ({ value: '```markdown\n# Handoff: t\n```' }))
  on('fs.write', (_: any, e: any) => {
    files[e.path] = String(e.content ?? e.text ?? e.data ?? '')
    return { value: undefined }
  })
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
