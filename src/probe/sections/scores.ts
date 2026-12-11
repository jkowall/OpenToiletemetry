/** Section 8: the scores object, its agreement with the score series, and flow sanity. */
import { THRONE_SERIES } from '../../contracts/throne.ts'
import { isNil, jsType, toNumber } from '../access.ts'
import type { ProbeContext } from '../context.ts'
import { code, show, table } from '../markdown.ts'
import { DOCUMENTED_SCORE_KEYS, agreement, latestNumber, ranked, rowsOf } from '../model.ts'
import type { SessionView } from '../model.ts'
import { byCountDesc, compareText, inc, numbersAgree, rowCount, share } from '../stats.ts'
import { hiddenNamesLine } from '../kanon.ts'

const S = THRONE_SERIES
const DOCUMENTED_SCORES: readonly string[] = DOCUMENTED_SCORE_KEYS
const MAX_TYPE_COLUMNS = 6

function score(session: SessionView, key: string): number | null {
  return toNumber(session.scores?.[key])
}

function nullRates(ctx: ProbeContext): string[] {
  const { sessions, names } = ctx.model
  const byType = new Map<string, SessionView[]>()
  for (const session of sessions) {
    const group = byType.get(session.type)
    if (group === undefined) byType.set(session.type, [session])
    else group.push(session)
  }
  const sizes = new Map([...byType].map(([type, group]): [string, number] => [type, group.length]))
  const types = byCountDesc(sizes).map(([type]) => type)
  const shownTypes = types.slice(0, MAX_TYPE_COLUMNS)

  const extra = new Set<string>()
  for (const session of sessions) {
    for (const key of Object.keys(session.scores ?? {})) if (!DOCUMENTED_SCORES.includes(key)) extra.add(key)
  }
  const namedExtra = [...extra].filter((key) => names.scores.label(key) !== null).sort(compareText)
  const hiddenExtra = extra.size - namedExtra.length
  const keys = [...DOCUMENTED_SCORES, ...namedExtra]

  const rows = keys.map((key) => {
    const without = (group: readonly SessionView[]): string =>
      share(group.filter((s) => isNil(s.scores?.[key])).length, group.length)
    const kinds = new Map<string, number>()
    for (const session of sessions) {
      const value = session.scores?.[key]
      if (!isNil(value)) inc(kinds, jsType(value))
    }
    return [
      `${show(names.scores.label(key) ?? key)}${DOCUMENTED_SCORES.includes(key) ? '' : ' (**NOT DOCUMENTED**)'}`,
      without(sessions),
      ...shownTypes.map((type) => without(byType.get(type) ?? [])),
      byCountDesc(kinds)
        .map(([kind, n]) => `${kind} ${n}`)
        .join(', ') || 'no values',
    ]
  })
  const lines = table(
    ['score', 'all sessions', ...shownTypes.map((type) => `type ${show(type)}`), 'JS types of the values'],
    rows,
  )
  if (hiddenExtra > 0) lines.push('', hiddenNamesLine(hiddenExtra, 'score keys'))
  if (types.length > shownTypes.length) {
    lines.push('', `${types.length - shownTypes.length} less frequent session types are not shown as columns.`)
  }
  return lines
}

function scoreAgreement(ctx: ProbeContext): string[] {
  const { sessions } = ctx.model
  const pairs: { label: string; other: string; read: (s: SessionView) => number | null; key: string }[] = [
    { key: 'bristolStoolScale', other: code(S.userBss), label: 'series', read: (s) => latestNumber(s, S.userBss) },
    { key: 'bristolStoolScale', other: code(S.bss), label: 'series', read: (s) => latestNumber(s, S.bss) },
    { key: 'gutHealthScore', other: code(S.gutHealthScore), label: 'series', read: (s) => latestNumber(s, S.gutHealthScore) },
    { key: 'hydrationScore', other: code(S.hydration), label: 'series', read: (s) => latestNumber(s, S.hydration) },
    { key: 'bathroomHabitsScore', other: code(S.habitsScore), label: 'series', read: (s) => latestNumber(s, S.habitsScore) },
    { key: 'bathroomHabitsScore', other: '`bathroomHabits.score`', label: 'field', read: (s) => toNumber(s.habits?.['score']) },
  ]
  const rows = pairs.map((pair) => {
    const result = agreement(sessions, (s) => score(s, pair.key), pair.read, numbersAgree)
    return [
      code(`scores.${pair.key}`),
      `${pair.label} ${pair.other}`,
      String(result.both),
      share(result.agree, result.both),
      String(result.onlyA),
      String(result.onlyB),
    ]
  })

  // Which entry does the score follow when the user and the device disagree?
  let disagree = 0
  let followsUser = 0
  let followsDevice = 0
  for (const session of sessions) {
    const user = latestNumber(session, S.userBss)
    const device = latestNumber(session, S.bss)
    const chosen = score(session, 'bristolStoolScale')
    if (user === null || device === null || chosen === null || numbersAgree(user, device)) continue
    disagree += 1
    if (numbersAgree(chosen, user)) followsUser += 1
    else if (numbersAgree(chosen, device)) followsDevice += 1
  }
  return [
    ...table(['score', 'compared with', 'sessions with both', 'equal', 'score only', 'other only'], rows),
    '',
    `Sessions where \`${S.userBss}\` and \`${S.bss}\` are both present and differ, with a score: ${disagree}. The score equals the user entry in ${share(followsUser, disagree)} and the device estimate in ${share(followsDevice, disagree)}.`,
  ]
}

interface FlowPairs {
  pairs: number
  avgAboveMax: number
  ambiguousSessions: number
  unusable: number
  /** sessions with both series and equal row counts, whose pairs were compared */
  sessions: number
}

/** Pairs urine.flow.avg with urine.flow.max by rank, only where the row counts match. */
export function flowPairs(sessions: readonly SessionView[]): FlowPairs {
  const result: FlowPairs = { pairs: 0, avgAboveMax: 0, ambiguousSessions: 0, unusable: 0, sessions: 0 }
  for (const session of sessions) {
    const avg = ranked(rowsOf(session, S.urineFlowAvg))
    const max = ranked(rowsOf(session, S.urineFlowMax))
    if (avg.length === 0 || max.length === 0) continue
    if (avg.length !== max.length) {
      result.ambiguousSessions += 1
      continue
    }
    result.sessions += 1
    for (const [k, avgRow] of avg.entries()) {
      const a = toNumber(avgRow.value)
      const m = toNumber(max[k]?.value)
      if (a === null || m === null) {
        result.unusable += 1
        continue
      }
      result.pairs += 1
      if (a > m) result.avgAboveMax += 1
    }
  }
  return result
}

export function scoresSection(ctx: ProbeContext): string[] {
  const flow = flowPairs(ctx.model.sessions)
  return [
    '## 8. Scores',
    '',
    '### Share of sessions with no value (null or absent), by session type',
    '',
    ...nullRates(ctx),
    '',
    '### Agreement between scores and their series',
    '',
    ...scoreAgreement(ctx),
    '',
    '### Flow sanity',
    '',
    `- Flow rows where \`urine.flow.avg\` is greater than \`urine.flow.max\`, of the matched avg and max pairs in ${flow.sessions} sessions: ${share(flow.avgAboveMax, flow.pairs, flow.sessions)}`,
    `- Not compared: ${flow.ambiguousSessions} sessions with unequal avg and max row counts; pairs with a non-numeric value ${rowCount(flow.unusable, flow.sessions)}`,
  ]
}
