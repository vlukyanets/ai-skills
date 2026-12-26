import type { EngineInterface } from 'claude-code'

import { dayOf, showDay, showTime } from './period'
import type { Period } from './period'

// What was done in every project in a period. Only reads. Of conversations it
// takes the folder, the time and the title, never the text.
//
// Whatever takes `$` is a function declaration: past an import the engine
// follows `$` into nothing else.

const MAX_COMMITS = 200
const MAX_TITLES = 15
const MAX_LATER = 30
const MAX_SECTION = 1500

const isDefined = <T>(value: T | undefined): value is T => value !== undefined
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

/** Like Promise.all over a map, with a few at a time: each may start a process. */
const mapSome = async <T, R>(items: readonly T[], act: (item: T) => Promise<R>, atOnce = 8) => {
  const results: R[] = []
  let next = 0
  const work = async () => {
    for (let at = next++; at < items.length; at = next++) results[at] = await act(items[at] as T)
  }
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, work))

  return results
}

// --- Paths

const parentOf = (path: string) => {
  const parent = path.replace(/[\\/]+[^\\/]*$/, '')

  return parent === '' && path !== '/' ? '/' : /^[A-Za-z]:$/.test(parent) ? `${parent}/` : parent
}
const parentsOf = (path: string) => {
  const parents: string[] = []
  for (let at = parentOf(path); at && at !== (parents.at(-1) ?? path); at = parentOf(at)) parents.push(at)

  return parents
}
const nameOf = (path: string) => path.replace(/^.*[\\/]/, '') || path

export async function homeOf($: EngineInterface) {
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
  if (!home) throw new Error('cannot find the home folder')

  return home
}
export async function claudeFolder($: EngineInterface) {
  return (await $.env.get('CLAUDE_CONFIG_DIR')) || `${await homeOf($)}/.claude`
}

async function isFolder($: EngineInterface, path: string) {
  return $.fs.stat(path).then(
    stat => stat.kind === 'dir',
    () => false,
  )
}
/** The files in a folder that match; none if there is no such folder. */
export async function filesIn($: EngineInterface, folder: string, name: RegExp) {
  const entries = await $.fs.list(folder).catch(() => [])

  return entries
    .filter(entry => entry.kind === 'file' && name.test(entry.name))
    .map(entry => ({ path: `${folder}/${entry.name}`, name: entry.name, time: entry.mtimeMs, size: entry.size }))
}
async function readText($: EngineInterface, path: string) {
  return $.fs.read(path).then(String, () => '')
}

async function git($: EngineInterface, cwd: string, ...args: string[]) {
  try {
    // Without optional locks a status does not get in the way of the user's own git.
    const ran = await $.process.run(['git', '--no-optional-locks', ...args], { cwd, timeoutMs: 60_000 })

    return ran.exitCode === 0 ? ran.stdout.trim() : undefined
  } catch {
    return undefined
  }
}

// --- Conversations

type Talk = { folder: string; time?: number; title?: string }
/** What is kept of a conversation, so that next time only its new end is read. */
type Seen = {
  size: number
  title?: string | undefined
  /** By folder: the last answer of each day, a day being that of a period. */
  days: Record<string, Record<string, number>>
}
/** Bump it when what is kept changes. */
const SEEN = 'seen-1'

// Claude's own rows only: the app also writes records of its own, such as a
// reconnect, to idle conversations. Inside a text these quotes would be escaped.
const ANSWER = '"type":"assistant","uuid":"[^"]*","timestamp":"[^"]*"[^{}]*"cwd":"[^"]*"'
const TITLE = '^\\{"type":"(custom|ai)-title".*$'
const CHUNK = 4 * 1024 * 1024
/** More than this is left to git, which is faster from the start than the mod by chunks. */
const MAX_TAIL = 4 * CHUNK
/** Covers a row's end that was cut where the last reading stopped. */
const OVERLAP = 64 * 1024

const parseString = (text: string | undefined) => {
  try {
    return text === undefined ? undefined : String(JSON.parse(text))
  } catch {
    return undefined
  }
}

/** Adds the found rows to what is known of the conversation. */
const note = (seen: Seen, rows: Iterable<string>) => {
  for (const row of rows) {
    if (row.startsWith('{')) {
      seen.title = parseString(/"(?:customTitle|aiTitle)":("(?:[^"\\]|\\.)*")/.exec(row)?.[1]) ?? seen.title
      continue
    }
    const cwd = parseString(/"cwd":("(?:[^"\\]|\\.)*")$/.exec(row)?.[1])
    const at = Date.parse(/"timestamp":"([^"]*)"/.exec(row)?.[1] ?? '')
    if (!cwd || Number.isNaN(at)) continue
    const days = (seen.days[cwd] ??= {})
    const day = dayOf(at)
    days[day] = Math.max(at, days[day] ?? at)
  }
}

async function readTalk($: EngineInterface, folder: string, name: string, size: number, known?: Seen): Promise<Seen> {
  if (known?.size === size) return known
  if (known && size > known.size && size - known.size < MAX_TAIL) {
    const seen: Seen = structuredClone(known)
    for (let at = Math.max(0, known.size - OVERLAP); at < size; at += CHUNK - OVERLAP) {
      const text = String(await $.fs.read(`${folder}/${name}`, { offset: at, length: CHUNK }))
      note(seen, [...text.matchAll(new RegExp(`${ANSWER}|${TITLE}`, 'gm'))].map(match => match[0]))
    }

    return { ...seen, size }
  }
  // Conversations reach 100 MB, so git picks the rows instead of the mod reading them all.
  const found = await git($, folder, 'grep', '--no-index', '-a', '-h', '-o', '-E', '-e', ANSWER, '-e', TITLE, '--', `./${name}`)
  const seen: Seen = { size, days: {} }
  note(seen, (found ?? '').split('\n'))

  return seen
}

/** Every kept conversation by folder; no time if Claude answered nothing there in the period. */
async function talksIn($: EngineInterface, folder: string, period: Period): Promise<Talk[]> {
  const kept = (await $.store.get(SEEN).catch(() => undefined)) as Record<string, Seen> | undefined
  const folders = (await $.fs.list(folder).catch(() => [])).filter(entry => entry.kind === 'dir')
  const files = (
    await mapSome(folders, async entry =>
      (await filesIn($, `${folder}/${entry.name}`, /\.jsonl$/)).map(file => ({ ...file, folder: `${folder}/${entry.name}` })),
    )
  ).flat()
  const read = new Map(
    await mapSome(files, async file => [file.path, await readTalk($, file.folder, file.name, file.size, kept?.[file.path])] as const),
  )
  // Deleted conversations drop out. It only saves time, so a failure is no matter.
  if (files.some(({ path }) => read.get(path) !== kept?.[path]) || Object.keys(kept ?? {}).length !== files.length) {
    await $.store.set(SEEN, Object.fromEntries(read)).catch(() => undefined)
  }

  return [...read.values()].flatMap(({ days, title }) =>
    Object.entries(days).map(([cwd, times]) => {
      const inside = Object.values(times).filter(at => at >= period.since && at < period.until)

      return { folder: cwd, ...(inside.length && { time: Math.max(...inside) }), ...(title !== undefined && { title }) }
    }),
  )
}

// --- Projects

/** The main repository of a folder, or the folder itself; a deleted one stands for its nearest parent. */
async function rootOf($: EngineInterface, folder: string) {
  let path: string | undefined = folder
  if (!(await isFolder($, folder))) {
    path = undefined
    for (const parent of parentsOf(folder)) {
      if (await isFolder($, parent)) {
        path = parent
        break
      }
    }
  }
  const shared = path && (await git($, path, 'rev-parse', '--path-format=absolute', '--git-common-dir'))

  // Without its repository, a deleted worktree still belongs to the project it was in.
  return shared
    ? { path: shared.replace(/[\\/]\.git$/, ''), isRepo: true }
    : { path: folder.replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, ''), isRepo: false }
}

type Commit = { time: number; subject: string }

async function commitsOf($: EngineInterface, claude: { timewarp: string }, repo: string, since: number, until: number) {
  const email = (await git($, repo, 'config', 'user.email'))?.toLowerCase()
  if (!email) return []

  // Commits dated by /timewarp count at the real time from its log.
  const real = new Map<string, number>()
  for (const line of (await readText($, `${claude.timewarp}/${repo.replace(/[^a-zA-Z0-9]/g, '-')}/log.tsv`)).split('\n')) {
    const [when = '', , hash] = line.split('\t')
    const time = new Date(when.replace(' ', 'T')).getTime()
    if (hash && !Number.isNaN(time)) real.set(hash, time)
  }

  const format = '--format=%H%x1f%ae%x1f%at%x1f%s'
  const from = `--since=${Math.floor(since / 1000)}`
  const moved = [...real].filter(([, time]) => time >= since && time < until).map(([hash]) => hash)
  const found = await Promise.all([
    // Not --all, which would count stashes.
    git($, repo, 'log', '--branches', '--remotes', '--no-merges', from, format),
    git($, repo, 'log', 'HEAD', '--no-merges', from, format),
    ...moved.map(hash => git($, repo, 'show', '-s', format, hash)),
  ])

  const commits = new Map<string, Commit>()
  for (const line of found.filter(isDefined).join('\n').split('\n')) {
    const [hash = '', author = '', stamp = '', ...subject] = line.split('\x1f')
    if (author.toLowerCase() !== email) continue
    const time = real.get(hash.slice(0, 10)) ?? Number(stamp) * 1000
    // A rebase or a cherry-pick keeps the author's time and the subject.
    if (time >= since && time < until) commits.set(`${stamp} ${subject.join(' ')}`, { time, subject: subject.join(' ') })
  }

  // Git lists the newest first; the sort keeps the order of equal times.
  return [...commits.values()].reverse().sort((a, b) => a.time - b.time)
}

async function stateOf($: EngineInterface, repo: string) {
  const listed = (await git($, repo, 'worktree', 'list', '--porcelain')) ?? ''
  const trees = [...listed.matchAll(/^worktree (.+)$/gm)].map(match => match[1] as string)
  const changed = await mapSome(trees, async tree => {
    const files = await git($, tree, 'status', '--porcelain')

    return files ? `Uncommitted: ${plural(files.split('\n').length, 'file')}${tree === repo ? '' : ` in ${tree}`}` : undefined
  })
  const ahead = Number(await git($, repo, 'rev-list', '--count', '--branches', '--not', '--remotes'))
  const push = !(await git($, repo, 'remote')) ? 'Not pushed: no remote' : ahead ? `Not pushed: ${plural(ahead, 'commit')}` : undefined

  return [...changed, push].filter(isDefined)
}

/** The newest handoff of a project folder: when it was written, whether it is still open, and its lines. */
async function handoffOf($: EngineInterface, handoffs: string, folder: string, since: number) {
  const files = await filesIn($, `${handoffs}/${folder.replace(/[\\/:]/g, '-')}`, /\.md$/)
  const newest = files.sort((a, b) => b.time - a.time)[0]
  if (!newest) return undefined
  const text = await readText($, newest.path)
  const title = /^# (?:Handoff:\s*)?(.+)$/m.exec(text)?.[1] ?? newest.name
  const isOpen = !/^> \*\*Done\*\*/m.test(text)
  const lines = [`Newest handoff, ${showDay(newest.time)} ${showTime(newest.time).slice(6)}${isOpen ? '' : ', marked done'}: ${title}`]
  for (const name of [...(newest.time >= since ? ['State'] : []), ...(isOpen ? ['Next steps', 'Open questions'] : [])]) {
    const body = (text.split(new RegExp(`^## ${name}\\n`, 'm'))[1] ?? '').split(/^## /m)[0]?.trim()
    if (!body || body === 'None') continue
    const short = body.length <= MAX_SECTION ? body : `${body.slice(0, MAX_SECTION)} [cut]`
    lines.push(`  ${name}:`, ...short.split('\n').map(line => `    ${line}`))
  }

  return { time: newest.time, isOpen, lines }
}

/** What the newest handoff says about the user's language. */
async function languageOf($: EngineInterface, handoffs: string) {
  const folders = await $.fs.list(handoffs).catch(() => [])
  const files = (await mapSome(folders.filter(entry => entry.kind === 'dir'), entry => filesIn($, `${handoffs}/${entry.name}`, /\.md$/))).flat()
  for (const { path } of files.sort((a, b) => b.time - a.time).slice(0, 5)) {
    const language = /^- Language:\s*(.+)$/m.exec(await readText($, path))?.[1]
    if (language) return language.slice(0, 200)
  }

  return undefined
}

// --- Report

type Root = { path: string; isRepo: boolean; exists: boolean; titles: Map<string, number>; commits: Commit[] }

/** Resolves to the facts, or to why there are none to give for the project asked for. */
export async function collect($: EngineInterface, period: Period, project?: string) {
  const now = await $.clock.now()
  const home = await homeOf($)
  const claude = await claudeFolder($)
  const handoffs = `${claude}/handoffs`
  const places = { timewarp: `${home}/.claude/timewarp` }

  // Without Claude's own scratch folders.
  const talks = (await talksIn($, `${claude}/projects`, period)).filter(talk => !/^(\/private)?\/tmp\/claude-/.test(talk.folder))

  const cwds = [...new Set(talks.map(talk => talk.folder))]
  const found = new Map((await mapSome(cwds, async cwd => [cwd, await rootOf($, cwd)] as const)))
  const roots = new Map<string, Root>()
  for (const { folder, time, title = 'untitled' } of talks) {
    const { path, isRepo } = found.get(folder) as { path: string; isRepo: boolean }
    const root = roots.get(path) ?? { path, isRepo, exists: true, titles: new Map(), commits: [] }
    roots.set(path, root)
    if (time !== undefined) root.titles.set(title, Math.max(time, root.titles.get(title) ?? time))
  }
  await mapSome([...roots.values()], async root => {
    if (root.isRepo) root.commits = await commitsOf($, places, root.path, period.since, period.until)
    else root.exists = await isFolder($, root.path)
  })

  // A plain folder with the repositories of one project in it, such as shop/ with
  // shop/api. Home, and folders right in it such as ~/code, hold unrelated projects.
  const tooHigh = new Set([home, ...parentsOf(home)])
  const isContainer = (path: string) => {
    const root = roots.get(path)

    return root !== undefined && !root.isRepo && !tooHigh.has(path) && parentOf(path) !== home
  }
  const projects = new Map<string, Root[]>()
  for (const root of roots.values()) {
    const top = parentsOf(root.path).filter(isContainer).at(-1) ?? root.path
    projects.set(top, [...(projects.get(top) ?? []), root])
  }
  // A folder that was moved since: its name is found in exactly one other place.
  const isGone = (top: string) => roots.get(top)?.exists === false
  for (const [top, own] of [...projects]) {
    if (!isGone(top)) continue
    const [same, ...others] = [...projects.keys()].filter(each => nameOf(each) === nameOf(top) && !isGone(each))
    if (!same || others.length) continue
    projects.get(same)?.push(...own)
    projects.delete(top)
  }
  let active = [...projects].filter(([, own]) => own.some(root => root.titles.size || root.commits.length))

  if (project) {
    const asked = project.toLowerCase()
    const exact = active.filter(([top, own]) => [top, ...own.map(root => root.path)].some(path => nameOf(path).toLowerCase() === asked))
    const matching = exact.length ? exact : active.filter(([top]) => top.toLowerCase().includes(asked))
    if (!matching.length) {
      const names = active.map(([top]) => nameOf(top)).sort().join(', ')

      return { problem: `No work in a project "${project}" in this period. Projects with work: ${names || 'none'}.` }
    }
    active = matching
  }

  const reports = await mapSome(active, async ([top, own]) => {
    const commits: Commit[] = []
    const titles = new Map<string, number>()
    const lines: string[] = []
    const written: string[] = []
    for (const root of [...own].sort((a, b) => (a.path < b.path ? -1 : 1))) {
      const label = parentsOf(root.path).includes(top) ? `${root.path.slice(top.length + 1)}: ` : ''
      commits.push(...root.commits.map(({ time, subject }) => ({ time, subject: label + subject })))
      for (const [title, time] of root.titles) titles.set(title, Math.max(time, titles.get(title) ?? time))
      if (root.isRepo) lines.push(...(await stateOf($, root.path)).map(line => label + line))
      const handoff = await handoffOf($, handoffs, root.path, period.since)
      if (!handoff) continue
      written.push(...handoff.lines)
      if (!handoff.isOpen) continue
      // They may lie outside the period, but show which steps are already done.
      const later = (await Promise.all(own.filter(each => each.isRepo).map(each => commitsOf($, places, each.path, handoff.time, now)))).flat()
      if (later.length) written.push(`  Commits since this handoff: ${later.length}`, ...later.slice(-MAX_LATER).map(({ subject }) => `    ${subject}`))
    }

    return { top, commits: commits.sort((a, b) => a.time - b.time), titles: [...titles].sort((a, b) => b[1] - a[1]), lines: [...lines, ...written] }
  }, 4)
  reports.sort((a, b) => b.commits.length - a.commits.length || b.titles.length - a.titles.length || (a.top < b.top ? -1 : 1))

  const language = await languageOf($, handoffs)
  const total = reports.reduce((sum, { commits }) => sum + commits.length, 0)

  return {
    text: [
      `Period: ${period.first}${period.days > 1 ? ` to ${period.last}` : ''} (${plural(period.days, 'day')}, each from 04:00 to 04:00)`,
      ...(language ? [`Language, from the newest handoff: ${language}`] : []),
      `Total: ${plural(reports.length, 'project')}, ${plural(total, 'commit')}`,
      ...(reports.length ? [] : ['No work found in this period.']),
      ...reports.flatMap(({ top, commits, titles, lines }) => [
        `\n## ${nameOf(top)}`,
        `Folder: ${top}`,
        `Commits: ${commits.length}${commits.length > MAX_COMMITS ? `, of which the newest ${MAX_COMMITS} are listed` : ''}`,
        ...commits.slice(-MAX_COMMITS).map(({ time, subject }) => `  ${showTime(time)} ${subject}`),
        `Conversations: ${titles.length}`,
        ...titles.slice(0, MAX_TITLES).map(([title, time]) => `  ${showTime(time)} ${title}`),
        ...lines,
      ]),
    ].join('\n'),
  }
}
