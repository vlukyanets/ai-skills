/** Work past midnight belongs to the evening before. */
const DAY_STARTS = 4
const pad = (n: number) => String(n).padStart(2, '0')

export type Period = {
  since: number
  until: number
  /** The first and the last day, `YYYY-MM-DD`. */
  first: string
  last: string
  days: number
}

export const showDay = (time: number) => {
  const at = new Date(time)

  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}
/** `12-26 15:04` */
export const showTime = (time: number) => {
  const at = new Date(time)

  return `${showDay(time).slice(5)} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/** A day by its date, so that a change of the clocks in between does not matter. */
type Day = [year: number, month: number, day: number]
const startOf = ([year, month, day]: Day, plus = 0) => new Date(year, month, day + plus, DAY_STARTS).getTime()

const parseDay = (text: string): Day | undefined => {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!parts) return undefined
  const day: Day = [Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])]

  // Date rolls 2026-02-30 over to March.
  return showDay(startOf(day)) === text ? day : undefined
}

/** The day a time counts for. */
export const dayOf = (time: number) => {
  const at = new Date(time)

  return showDay(new Date(at.getFullYear(), at.getMonth(), at.getDate() - (at.getHours() < DAY_STARTS ? 1 : 0), 12).getTime())
}

const COUNTS: Record<string, number> = { today: 1, week: 7, month: 30 }

/** Resolves to undefined when the text is not a period. */
export const parsePeriod = (text: string, now: number): Period | undefined => {
  const at = new Date(now)
  const today: Day = [at.getFullYear(), at.getMonth(), at.getDate() - (at.getHours() < DAY_STARTS ? 1 : 0)]
  const make = (first: Day, plusFirst: number, last: Day, plusLast: number): Period => {
    const since = startOf(first, plusFirst)
    const until = startOf(last, plusLast + 1)

    return {
      since,
      until,
      first: showDay(since),
      last: showDay(startOf(last, plusLast)),
      days: Math.round((until - since) / 86_400_000),
    }
  }

  const count = COUNTS[text] ?? Number(/^([1-9]\d{0,3})d$/.exec(text)?.[1])
  if (count) return make(today, 1 - count, today, 0)
  if (text === 'yesterday') return make(today, -1, today, -1)

  const [from = '', to = from, ...rest] = text.split('..')
  const first = parseDay(from)
  const last = parseDay(to)
  if (!first || !last || rest.length || startOf(first) > startOf(last)) return undefined

  return make(first, 0, last, 0)
}
