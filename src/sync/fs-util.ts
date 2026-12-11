/**
 * Small filesystem helpers with the permissions and durability the raw store needs:
 * directories 0700, files 0600, atomic replace via temp file + fsync + rename, and a
 * directory fsync after every rename or mkdir so the new name survives a power loss.
 *
 * DURABILITY (invariant I8 in store.ts). An fsync that fails is never swallowed: the step
 * it belongs to throws. A directory that was created but whose parent could not be
 * fsynced is removed again, so the retry repeats the whole step.
 *
 * HOUSEKEEPING (invariant I7). Temp files are removed only when their name is exactly one
 * this module produces for the directory at hand (OWN_TEMP_NAMES), never by a loose
 * pattern, so a file somebody else put in the data directory is left alone.
 *
 * Every call goes through the `fs` module object at call time (never a captured
 * function), so a test can inject an I/O failure with vi.spyOn(fs, 'fsyncSync').
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { RawStoreError } from './errors.ts'

export const DIR_MODE = 0o700
export const FILE_MODE = 0o600

function errnoCode(err: unknown): string | undefined {
  const code = (err as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' ? code : undefined
}

/**
 * errno values that mean "this platform or filesystem cannot fsync a directory". Only
 * these are ignored; EIO, ENOSPC and everything else is a real durability failure.
 * Windows cannot open a directory for fsync at all and reports EPERM or EACCES.
 */
function isDirFsyncUnsupported(err: unknown): boolean {
  const code = errnoCode(err)
  if (code === undefined) return false
  if (code === 'EINVAL' || code === 'ENOTSUP' || code === 'EOPNOTSUPP' || code === 'EISDIR' || code === 'ENOSYS') {
    return true
  }
  return process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')
}

/**
 * fsync a directory so a rename, link or mkdir inside it is durable. Throws on a real
 * I/O error; returns silently only where directory fsync is not supported.
 */
export function fsyncDir(dir: string): void {
  let fd: number
  try {
    fd = fs.openSync(dir, 'r')
  } catch (err) {
    if (isDirFsyncUnsupported(err)) return
    throw err
  }
  try {
    fs.fsyncSync(fd)
  } catch (err) {
    if (!isDirFsyncUnsupported(err)) throw err
  } finally {
    fs.closeSync(fd)
  }
}

/** Do not follow a symbolic link in the final path component (0 where the platform has no such flag). */
const O_NOFOLLOW: number = fs.constants.O_NOFOLLOW ?? 0

/**
 * fsync a regular file by path, so content that is already there is durable before it is
 * relied on. A symbolic link at the path is refused. Throws on any failure.
 */
export function fsyncFile(path: string): void {
  const fd = fs.openSync(path, fs.constants.O_RDONLY | O_NOFOLLOW)
  try {
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * Create a directory (and parents) and force it to 0700. The directory itself must be a
 * real directory: a symbolic link at that path is refused (RawStoreError), so a planted
 * link cannot redirect what is written below it. When anything was created, the parent of
 * every new directory is fsynced, so the new hierarchy is durable before files inside it
 * are relied on; if that fails, the directories created here are removed again and the
 * error is thrown, so a retry repeats the whole step instead of skipping the fsync.
 */
export function ensurePrivateDir(dir: string): void {
  const target = resolve(dir)
  const firstCreated = fs.mkdirSync(target, { recursive: true, mode: DIR_MODE })
  const st = fs.lstatSync(target)
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new RawStoreError(
      'A directory this program manages is a symbolic link or not a directory. Nothing was written. ' +
        'Replace it with a real directory.',
    )
  }
  if ((st.mode & 0o777) !== DIR_MODE) fs.chmodSync(target, DIR_MODE)
  if (firstCreated === undefined) return
  const top = resolve(firstCreated)
  const created: string[] = []
  if (target === top || target.startsWith(top + sep)) {
    let cur = target
    for (;;) {
      created.push(cur)
      if (cur === top) break
      const parent = dirname(cur)
      if (parent === cur) break
      cur = parent
    }
  } else {
    // The runtime reported an unexpected path: treat only the target as new.
    created.push(target)
  }
  try {
    for (const d of created) fsyncDir(dirname(d))
  } catch (err) {
    // Undo, deepest first, so the next attempt creates and syncs the hierarchy again.
    for (const d of created) {
      try {
        fs.rmdirSync(d)
      } catch {
        break
      }
    }
    throw err
  }
}

/**
 * Write `data` to `path` atomically: a temp file in the same directory is created
 * exclusively (never through a symbolic link), written, fsynced and renamed over the
 * target, then the directory is fsynced. Readers see either the old or the new file, and
 * a symbolic link at `path` is replaced, not followed. A string is written as UTF-8;
 * bytes are written as they are. Any failure, including the directory fsync, is thrown.
 */
export function writeFileAtomic(path: string, data: string | Uint8Array): void {
  const dir = dirname(path)
  const tmp = join(dir, '.' + basename(path) + '.' + randomBytes(6).toString('hex') + '.tmp')
  const fd = fs.openSync(tmp, 'wx', FILE_MODE)
  try {
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
    let offset = 0
    while (offset < buf.length) offset += fs.writeSync(fd, buf, offset, buf.length - offset)
    fs.fsyncSync(fd)
  } catch (err) {
    fs.closeSync(fd)
    fs.rmSync(tmp, { force: true })
    throw err
  }
  fs.closeSync(fd)
  try {
    fs.chmodSync(tmp, FILE_MODE)
    fs.renameSync(tmp, path)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  }
  fsyncDir(dir)
}

const TEMP_SUFFIX = '\\.[0-9a-f]{12}\\.tmp$'

/**
 * The exact temp file names writeFileAtomic produces for the files this module writes,
 * per directory. Housekeeping removes nothing else.
 */
export const OWN_TEMP_NAMES = {
  /** <dataDir>: settings.json and its exclusion sidecar */
  root: new RegExp('^\\.settings(?:\\.exclusions)?\\.json' + TEMP_SUFFIX),
  /** <dataDir>/raw: index.json */
  raw: new RegExp('^\\.index\\.json' + TEMP_SUFFIX),
  /** <dataDir>/raw/blobs: <sha256>.json */
  blobs: new RegExp('^\\.[0-9a-f]{64}\\.json' + TEMP_SUFFIX),
} as const

/**
 * Remove temp files left in `dir` by writers of this module that died. `own` names the
 * files that are ours (one of OWN_TEMP_NAMES); anything else is never touched. Only call
 * this for a directory where no live writer can exist (under the sync lock), or pass
 * `minAgeMs` so a file that a live writer is about to rename is left alone. Best effort:
 * returns the number of files removed and never throws.
 */
export function removeStaleTempFiles(dir: string, own: RegExp, minAgeMs = 0, nowMs: number = Date.now()): number {
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return 0
  }
  let removed = 0
  for (const name of names) {
    if (!own.test(name)) continue
    const path = join(dir, name)
    try {
      const st = fs.lstatSync(path)
      if (!st.isFile()) continue
      if (minAgeMs > 0 && nowMs - st.mtimeMs < minAgeMs) continue
      fs.unlinkSync(path)
      removed++
    } catch {
      // Gone already, or not ours to remove.
    }
  }
  return removed
}

/**
 * chmod a regular file to 0600 when it has any other permission bits. Symlinks and
 * directories are left alone. Best effort: returns true when the mode was changed.
 */
export function tightenFileMode(path: string): boolean {
  try {
    const st = fs.lstatSync(path)
    if (!st.isFile() || (st.mode & 0o777) === FILE_MODE) return false
    fs.chmodSync(path, FILE_MODE)
    return true
  } catch {
    return false
  }
}

/** tightenFileMode for every regular file directly inside `dir`. Returns the count changed. */
export function tightenFileModes(dir: string): number {
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return 0
  }
  let changed = 0
  for (const name of names) if (tightenFileMode(join(dir, name))) changed++
  return changed
}
