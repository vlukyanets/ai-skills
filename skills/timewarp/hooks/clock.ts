/** Working hours in minutes from midnight, and the days they hold on (0 is Sunday). */
export type Hours = { from: number; to: number; days: number[] }

/** `alt` is what the timeline read at the real moment `real`. Both in ms. */
export type Timeline = { isOn: boolean; real: number; alt: number; hours?: Hours }

const NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const pad = (n: number) => String(n).padStart(2, '0')

// Through the local calendar, so a day with a clock change keeps its hours.
const at = (day: Date, minutes: number, shift = 0) =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate() + shift, 0, minutes).getTime()

/** The first moment from `ms` on that is inside the hours. */
export const nextOpen = (ms: number, hours?: Hours) => {
  if (!hours) return ms
  const day = new Date(ms)
  for (let shift = 0; shift <= 7; shift++) {
    if (!hours.days.includes(new Date(at(day, 0, shift)).getDay())) continue
    if (ms < at(day, hours.to, shift)) return Math.max(ms, at(day, hours.from, shift))
  }

  return ms
}

/** The last moment up to `ms` that is inside the hours. */
const lastOpen = (ms: number, hours?: Hours) => {
  if (!hours) return ms
  const day = new Date(ms)
  for (let shift = 0; shift >= -7; shift--) {
    if (!hours.days.includes(new Date(at(day, 0, shift)).getDay())) continue
    if (ms >= at(day, hours.from, shift)) return Math.min(ms, at(day, hours.to, shift) - 1000)
  }

  return ms
}

/** What the timeline reads at the real moment `now`: never later than `now` itself. */
export const read = ({ real, alt, hours }: Timeline, now: number) => {
  let left = Math.max(0, now - real)
  let time = nextOpen(alt, hours)
  while (hours && time <= now) {
    const close = at(new Date(time), hours.to)
    if (left < close - time) break
    left -= close - time
    time = nextOpen(close, hours)
  }
  time += left

  return time <= now ? time : lastOpen(now, hours)
}

/** `10-19`, `9:30-18 mon-fri`, `10-19 mon,wed,fri`. No days means every day. */
export const parseHours = (text: string): Hours | undefined => {
  const [, h1, m1 = '0', h2, m2 = '0', days = 'sun-sat'] =
    /^(\d{1,2})(?::(\d\d))?\s*-\s*(\d{1,2})(?::(\d\d))?(?:\s+([a-z,-]+))?$/.exec(text) ?? []
  const from = Number(h1) * 60 + Number(m1)
  const to = Number(h2) * 60 + Number(m2)
  if (!h1 || !(from < to) || to > 1440 || Number(m1) > 59 || Number(m2) > 59) return undefined

  const on = new Set<number>()
  for (const part of days.split(',')) {
    const [first = -1, last = first, ...rest] = part.split('-').map(name => NAMES.indexOf(name))
    if (first < 0 || last < 0 || rest.length) return undefined
    for (let day = first; ; day = (day + 1) % 7) {
      on.add(day)
      if (day === last) break
    }
  }

  return { from, to, days: [...on].sort() }
}

/** `2026-12-20 10:00`, or a date alone, which begins at `minutes`. */
export const parseMoment = (text: string, minutes: number) => {
  const found = /^(\d{4})-(\d\d)-(\d\d)(?:[ t]+(\d{1,2}):(\d\d))?$/.exec(text)
  if (!found) return undefined
  const [year = 0, month = 0, day = 0] = found.slice(1, 4).map(Number)
  const time = found[4] ? Number(found[4]) * 60 + Number(found[5]) : minutes
  if (time >= 1440 || Number(found[5] ?? 0) > 59) return undefined
  const date = new Date(year, month - 1, day, 0, time)

  // February 30 would silently become March.
  return date.getMonth() === month - 1 && date.getDate() === day ? date.getTime() : undefined
}

/** `2h`, `1d 30m`, in ms. */
export const parseSpan = (text: string) => {
  if (!/^(\d+\s*[dhm]\s*)+$/.test(text)) return undefined
  const unit = { d: 86_400_000, h: 3_600_000, m: 60_000 }

  return [...text.matchAll(/(\d+)\s*([dhm])/g)].reduce((sum, [, n, u]) => sum + Number(n) * unit[u as 'd'], 0)
}

export const show = (ms: number) => {
  const d = new Date(ms)

  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** `21 Dec 10:40`, for a label. */
export const showShort = (ms: number) => {
  const d = new Date(ms)

  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
export const showDay = (ms: number) => `${NAMES[new Date(ms).getDay()]} ${show(ms)}`
export const showHours = ({ from, to, days }: Hours) => {
  const time = (m: number) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`

  return `${time(from)}-${time(to)}, ${days.length === 7 ? 'every day' : days.map(d => NAMES[d]).join(' ')}`
}

/** As git takes it: the zone is the one in force on that day. */
export const gitDate = (ms: number) => {
  const zone = -new Date(ms).getTimezoneOffset()

  return `@${Math.floor(ms / 1000)} ${zone < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(zone) / 60))}${pad(Math.abs(zone) % 60)}`
}

/** As `touch -t` takes it, on Linux and macOS alike. */
export const touchDate = (ms: number) => `${show(ms).replace(/[- :]/g, '')}.${pad(new Date(ms).getSeconds())}`
