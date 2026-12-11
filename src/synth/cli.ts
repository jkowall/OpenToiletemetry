/**
 * Generate the synthetic demo dataset.
 *
 *   node src/synth/cli.ts --seed 20261209 --days 180 --end 2026-12-08 --out fixtures/demo/sessions.json
 *
 * Options: --seed N, --days N, --end YYYY-MM-DD, --tz IANA_ZONE, --out PATH (stdout if omitted).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { parseArgs } from 'node:util'
import { DEMO_DAYS, DEMO_SEED, serializeSessions } from './demo.ts'
import { generateSessions } from './generate.ts'

function main(): void {
  const { values } = parseArgs({
    options: {
      seed: { type: 'string', default: String(DEMO_SEED) },
      days: { type: 'string', default: String(DEMO_DAYS) },
      end: { type: 'string' },
      tz: { type: 'string' },
      out: { type: 'string' },
    },
  })
  const seed = Number(values.seed)
  const days = Number(values.days)
  if (!Number.isInteger(seed) || !Number.isInteger(days) || days < 1) {
    throw new Error('--seed and --days must be integers, days >= 1')
  }
  if (!values.end) throw new Error('--end YYYY-MM-DD is required (the last local day)')
  const sessions = generateSessions({
    seed,
    days,
    endDate: values.end,
    ...(values.tz ? { timezone: values.tz } : {}),
  })
  const json = serializeSessions(sessions)
  if (values.out) {
    mkdirSync(dirname(values.out), { recursive: true })
    writeFileSync(values.out, json)
    process.stderr.write(`wrote ${sessions.length} sessions to ${values.out}\n`)
  } else {
    process.stdout.write(json)
  }
}

try {
  main()
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
  process.exitCode = 1
}
