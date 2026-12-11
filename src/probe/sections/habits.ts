/** Section 7: the bathroomHabits object, and whether it agrees with the matching series. */
import { THRONE_SERIES } from '../../contracts/throne.ts'
import { isNil, jsType, toNumber } from '../access.ts'
import { classifyValue } from '../classify.ts'
import type { ProbeContext } from '../context.ts'
import { code, show, table } from '../markdown.ts'
import { agreement, latestNumber } from '../model.ts'
import type { SessionView } from '../model.ts'
import { byCountDesc, compareText, inc, numbersAgree, share } from '../stats.ts'
import { K_MIN_SESSIONS } from '../kanon.ts'
import type { NamePolicy } from '../kanon.ts'

const S = THRONE_SERIES

/** Documented bathroomHabits fields and the series that should carry the same quantity. */
export const HABIT_FIELDS: readonly { field: string; series: string }[] = [
  { field: 'activeEvacuationTimeS', series: S.habitsActiveEvacuation },
  { field: 'numberOfEvacuations', series: S.habitsEvacuations },
  { field: 'score', series: S.habitsScore },
  { field: 'timeToFirstEvacuationS', series: S.habitsTimeToFirst },
  { field: 'totalSessionTimeS', series: S.habitsTotalSessionTime },
  { field: 'totalTpWads', series: S.habitsTpWads },
  { field: 'wrapUpTimeS', series: S.habitsWrapUp },
]

/** JS type of a value; for strings, also the format class of the text. */
function valueKind(value: unknown): string {
  return typeof value === 'string' ? `string (${classifyValue(value).label})` : jsType(value)
}

function fieldRow(field: string, withObject: readonly SessionView[], stool: readonly SessionView[]): string[] {
  let absent = 0
  let isNull = 0
  const kinds = new Map<string, number>()
  for (const session of withObject) {
    const value = session.habits?.[field]
    if (value === undefined) absent += 1
    else if (value === null) isNull += 1
    else inc(kinds, valueKind(value))
  }
  const n = withObject.length
  const stoolWithout = stool.filter((s) => isNil(s.habits?.[field])).length
  return [
    code(field),
    share(absent, n),
    share(isNull, n),
    share(stoolWithout, stool.length),
    byCountDesc(kinds)
      .map(([kind, count]) => `${kind} ${count}`)
      .join(', ') || 'no values',
  ]
}

/** Undocumented bathroomHabits keys: named only when the name policy allows, else counted. */
function undocumentedHabitKeys(extraKeys: ReadonlyMap<string, number>, policy: NamePolicy): string {
  if (extraKeys.size === 0) return 'Undocumented keys inside bathroomHabits: none.'
  const named: string[] = []
  let hidden = 0
  for (const [key, n] of [...extraKeys.entries()].sort((a, b) => compareText(a[0], b[0]))) {
    const label = policy.label(key)
    if (label === null) hidden += 1
    else named.push(`${show(label)} (${n} sessions)`)
  }
  const parts = [...named, ...(hidden > 0 ? [`${hidden} more counted but not named (fewer than ${K_MIN_SESSIONS} sessions, or not shaped like a schema identifier)`] : [])]
  return `Undocumented keys inside bathroomHabits: ${parts.join(', ')}.`
}

export function habitsSection(ctx: ProbeContext): string[] {
  const { sessions, names } = ctx.model
  const withObject = sessions.filter((s) => s.habits !== null)
  const stool = sessions.filter((s) => s.hasStool === true)
  const stoolWithObject = stool.filter((s) => s.habits !== null).length

  const known = new Set(HABIT_FIELDS.map((f) => f.field))
  const extraKeys = new Map<string, number>()
  for (const session of withObject) {
    for (const key of Object.keys(session.habits ?? {})) if (!known.has(key)) inc(extraKeys, key)
  }

  const pairs = [
    ...HABIT_FIELDS,
    { field: 'timeToFirstEvacuationS', series: S.pooTimeToFirst },
  ]
  const agreementRows = pairs.map(({ field, series }) => {
    const result = agreement(
      sessions,
      (s) => toNumber(s.habits?.[field]),
      (s) => latestNumber(s, series),
      numbersAgree,
    )
    return [
      code(field),
      code(series),
      String(result.both),
      share(result.agree, result.both),
      String(result.onlyA),
      String(result.onlyB),
    ]
  })

  return [
    '## 7. bathroomHabits',
    '',
    `- Sessions with a bathroomHabits object: ${share(withObject.length, sessions.length)}`,
    `- Stool sessions (hasStool true) with a bathroomHabits object: ${share(stoolWithObject, stool.length)}`,
    '',
    '### Null rate and JS type per field',
    '',
    '"key absent" and "null" are shares of the sessions that have the object. The stool column counts a session with no object as having no value.',
    '',
    ...table(
      ['field', 'key absent', 'null', 'no value, share of stool sessions', 'JS types of the values'],
      HABIT_FIELDS.map(({ field }) => fieldRow(field, withObject, stool)),
    ),
    '',
    undocumentedHabitKeys(extraKeys, names.habits),
    '',
    '### Agreement with the matching series',
    '',
    'Compared as numbers. When a series repeats, the latest row by (timestamp, index) is used.',
    '',
    ...table(
      ['field', 'series', 'sessions with both', 'equal', 'field only', 'series only'],
      agreementRows,
    ),
  ]
}
