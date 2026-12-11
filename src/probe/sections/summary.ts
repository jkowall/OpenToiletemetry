/** Section 3: how list summaries relate to stored detail bodies, and how `updated` behaves. */
import { asString, parseTimeMs } from '../access.ts'
import type { ProbeContext } from '../context.ts'
import type { IndexView } from '../model.ts'
import { share } from '../stats.ts'

const LATE_UPDATE_MS = 3_600_000

function indexLines(index: IndexView): string[] {
  const entries = index.entries
  const withSummary = entries.filter((e) => e.summary !== null)
  let carrying = 0
  let comparable = 0
  let identical = 0
  let sameInstant = 0
  for (const entry of withSummary) {
    const summaryUpdated = asString(entry.summary?.['updated'])
    if (summaryUpdated === null || summaryUpdated === '') continue
    carrying += 1
    const detailUpdated = asString(entry.versions.at(-1)?.['updated'])
    if (detailUpdated === null) continue
    comparable += 1
    if (summaryUpdated === detailUpdated) identical += 1
    const a = parseTimeMs(summaryUpdated)
    const b = parseTimeMs(detailUpdated)
    if (summaryUpdated === detailUpdated || (a !== null && a === b)) sameInstant += 1
  }
  return [
    `- Index entries: ${entries.length}, of which ${withSummary.length} hold a list summary object`,
    `- Summaries carrying \`updated\`: ${share(carrying, withSummary.length)}`,
    `- Summary \`updated\` identical (same string) to the stored detail \`updated\`: ${share(identical, comparable)}`,
    `- Summary \`updated\` the same instant as the stored detail \`updated\`: ${share(sameInstant, comparable)}`,
    `- Ids with more than one stored version: ${entries.filter((e) => e.versions.length > 1).length}`,
    `- Ids with no stored version: ${entries.filter((e) => e.versions.length === 0).length}`,
    `- Ids marked missing from the latest complete list: ${entries.filter((e) => e.missing).length}`,
  ]
}

export function summarySection(ctx: ProbeContext): string[] {
  const { sessions, index } = ctx.model
  const timed = sessions.flatMap((s) =>
    s.createdMs === null || s.updatedMs === null ? [] : [{ created: s.createdMs, updated: s.updatedMs }],
  )
  const late = timed.filter((t) => t.updated - t.created > LATE_UPDATE_MS).length
  const untouched = timed.filter((t) => t.updated === t.created).length
  const earlier = timed.filter((t) => t.updated < t.created).length
  return [
    '## 3. Summary vs detail',
    '',
    ...(index === null
      ? ['No raw index was supplied, so the list summary comparisons are skipped.']
      : indexLines(index)),
    '',
    'From the detail bodies:',
    '',
    `- Sessions with a readable \`created\` and \`updated\`: ${share(timed.length, sessions.length)}`,
    `- \`updated\` more than 1 hour after \`created\`: ${share(late, timed.length)}`,
    `- \`updated\` equal to \`created\`: ${share(untouched, timed.length)}`,
    `- \`updated\` earlier than \`created\`: ${share(earlier, timed.length)}`,
  ]
}
