/**
 * settings.lock: a live holder is never taken over, however old its lock, and racing
 * processes on a stale lock never hold it together (release-S7).
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { ensurePrivateDir } from './fs-util.ts'
import { SETTINGS_LOCK_FILE, SettingsLockedError, waitForSettingsLockRelease, withSettingsLock } from './settings-lock.ts'
import { makeTempDir, removeDir } from './test-support.ts'

const dirs: string[] = []
function tmp(): string {
  const d = makeTempDir('otm-settings-lock-')
  dirs.push(d)
  ensurePrivateDir(d)
  return d
}
afterEach(() => {
  while (dirs.length) removeDir(dirs.pop()!)
})

function deadPid(): number {
  const pid = spawnSync(process.execPath, ['-e', '0']).pid
  expect(pid).toBeGreaterThan(0)
  return pid!
}

/** Make a file look as if it was written `ms` ago. */
function age(path: string, ms: number): void {
  const then = new Date(Date.now() - ms)
  utimesSync(path, then, then)
}

describe('release-S7: settings.lock takeover', () => {
  it('a lock whose owner is alive is not taken over, even when it is older than 30 s', async () => {
    const d = tmp()
    const lock = join(d, SETTINGS_LOCK_FILE)
    const lockModule = fileURLToPath(new URL('./lock.ts', import.meta.url))
    // A live process holds the lock with a full owner record, as the protocol writes it,
    // and then stalls. Its file is made a minute old below.
    const script = `
      import { writeFileSync } from 'node:fs'
      const [lockModule, d] = process.argv.slice(1)
      const { describeProcess } = await import(lockModule)
      const info = describeProcess(process.pid)
      const rec = { pid: process.pid, nonce: 'ab'.repeat(16), startedAt: new Date().toISOString(), ...(info ? { proc: info.identity } : {}) }
      writeFileSync(d + '/settings.lock', JSON.stringify(rec) + '\\n')
      process.stdout.write('held\\n')
      setTimeout(() => process.exit(0), 20000)
    `
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, lockModule, d], {
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    try {
      await new Promise<void>((ok) => child.stdout.once('data', () => ok()))
      age(lock, 60_000)
      let ran = false
      expect(() =>
        withSettingsLock(d, () => {
          ran = true
        }, { timeoutMs: 300 }),
      ).toThrow(SettingsLockedError)
      expect(ran).toBe(false)
      expect(JSON.parse(readFileSync(lock, 'utf8')).pid).toBe(child.pid)
      // A reader also keeps waiting for a live holder instead of declaring the lock stale.
      expect(waitForSettingsLockRelease(d, 100)).toBe(false)
    } finally {
      child.kill()
      await new Promise((ok) => child.on('close', ok))
    }
  }, 20_000)

  it('a lock left by a dead process is taken over at once, and nothing is left behind', () => {
    const d = tmp()
    writeFileSync(join(d, SETTINGS_LOCK_FILE), deadPid() + ' deadbeef\n')
    expect(withSettingsLock(d, () => 7)).toBe(7)
    expect(readdirSync(d)).toEqual([])
  })

  it('the lock holds a full owner record while held and is removed on release', () => {
    const d = tmp()
    const seen = withSettingsLock(d, () => JSON.parse(readFileSync(join(d, SETTINGS_LOCK_FILE), 'utf8')) as Record<string, unknown>)
    expect(seen.pid).toBe(process.pid)
    expect(typeof seen.nonce).toBe('string')
    expect(existsSync(join(d, SETTINGS_LOCK_FILE))).toBe(false)
  })

  it('racing processes on a stale lock never hold it together, and every one gets in', async () => {
    const lockModule = fileURLToPath(new URL('./settings-lock.ts', import.meta.url))
    const child = `
      import { appendFileSync, closeSync, openSync, unlinkSync } from 'node:fs'
      const [lockModule, dir, log, start] = process.argv.slice(1)
      const { withSettingsLock } = await import(lockModule)
      while (Date.now() < Number(start)) {}
      try {
        withSettingsLock(dir, () => {
          appendFileSync(log, 'A ' + process.pid + '\\n')
          let fd
          try { fd = openSync(dir + '/inside', 'wx') } catch { appendFileSync(log, 'OVERLAP\\n'); return }
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
          closeSync(fd)
          unlinkSync(dir + '/inside')
          appendFileSync(log, 'R ' + process.pid + '\\n')
        }, { timeoutMs: 20000 })
      } catch (e) {
        process.exit(e && e.name === 'SettingsLockedError' ? 3 : 4)
      }
    `
    const dead = deadPid()
    for (let round = 0; round < 4; round++) {
      const d = tmp()
      const log = join(d, 'holders.log')
      writeFileSync(join(d, SETTINGS_LOCK_FILE), dead + ' deadbeef\n')
      age(join(d, SETTINGS_LOCK_FILE), 60_000)
      writeFileSync(log, '')
      const start = Date.now() + 1500
      const codes = await Promise.all(
        Array.from({ length: 6 }, () =>
          new Promise<number | null>((resolve) => {
            const p = spawn(process.execPath, ['--input-type=module', '-e', child, lockModule, d, log, String(start)], {
              stdio: 'ignore',
            })
            p.on('close', (code) => resolve(code))
          }),
        ),
      )
      expect(codes, 'round ' + round).toEqual([0, 0, 0, 0, 0, 0])
      const events = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
      expect(events, 'round ' + round).not.toContain('OVERLAP')
      let holders = 0
      let maxHolders = 0
      for (const e of events) {
        holders += e.startsWith('A ') ? 1 : -1
        maxHolders = Math.max(maxHolders, holders)
      }
      expect(maxHolders, 'round ' + round + ': ' + events.join(', ')).toBe(1)
      expect(readdirSync(d).filter((n) => n !== 'holders.log')).toEqual([])
    }
  }, 120_000)
})
