/**
 * Private file writes for the context connectors. Everything a connector writes lives in
 * <dataDir>/context/<source>/ and is health or location data, so:
 *
 *  - directories end 0700 and files end 0600, whatever the umask and whatever mode a file
 *    or directory had before (an explicit chmod after creation, not only a create mode);
 *  - a write is atomic: a temp file with a random name in the same directory, opened with
 *    O_EXCL (flag 'wx', so a pre-existing file or a symlink at that path is never reused or
 *    followed), written, fsynced, then renamed over the target. The directory is fsynced
 *    afterwards where the platform allows it;
 *  - the connector directory is never reached through a symbolic link (release-S6):
 *    ensureConnectorDir resolves the data directory once, then creates or checks
 *    context/ and context/<source>/ one component at a time with lstat, before any chmod,
 *    read or write. A symbolic link or non-directory there is refused, so health data can
 *    never be sent into a checkout or any other place outside the data directory.
 *    assertConnectorDir repeats the check right before the final rename.
 */
import { randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const PRIVATE_DIR_MODE = 0o700
export const PRIVATE_FILE_MODE = 0o600

/**
 * mkdir -p, then force 0700 on `dir` and on each of `alsoChmod`. Follows symbolic links:
 * connectors use ensureConnectorDir instead, which refuses them.
 */
export async function ensurePrivateDir(dir: string, alsoChmod: readonly string[] = []): Promise<void> {
  await mkdir(dir, { recursive: true, mode: PRIVATE_DIR_MODE })
  for (const d of [...alsoChmod, dir]) await chmod(d, PRIVATE_DIR_MODE)
}

/** Thrown when a connector directory is a symbolic link or not a directory. Value-free message. */
export class ConnectorDirError extends Error {}

const SOURCE_RE = /^[a-z0-9][a-z0-9_-]*$/

function checkSource(source: string): void {
  if (!SOURCE_RE.test(source)) throw new ConnectorDirError('A connector name must be a single lowercase path component.')
}

function refusal(rel: string): ConnectorDirError {
  return new ConnectorDirError(
    `Refusing to use "${rel}" inside the data directory: it is a symbolic link or not a directory, so files ` +
      'written there could land outside the data directory. Nothing was written. Replace it with a real directory.',
  )
}

function errnoCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null)?.code
}

/**
 * Create (0700) or check <dataDir>/context/<source>/ and return its path below the real path
 * of `dataDir`. `dataDir` itself is created when missing and resolved once (a symbolic link
 * there is the user's choice of location, as in the sync write gate); below it, `context`
 * and `<source>` are created without following anything and checked with lstat before
 * any chmod. Throws ConnectorDirError when either is a symbolic link or not a directory.
 */
export async function ensureConnectorDir(dataDir: string, source: string): Promise<string> {
  checkSource(source)
  await mkdir(dataDir, { recursive: true, mode: PRIVATE_DIR_MODE })
  const root = await realpath(dataDir)
  let cur = root
  for (const part of ['context', source]) {
    cur = join(cur, part)
    try {
      await mkdir(cur, { mode: PRIVATE_DIR_MODE })
    } catch (err) {
      if (errnoCode(err) !== 'EEXIST') throw err
    }
    const st = await lstat(cur)
    if (st.isSymbolicLink() || !st.isDirectory()) throw refusal(part === 'context' ? 'context' : `context/${source}`)
    await chmod(cur, PRIVATE_DIR_MODE)
  }
  return cur
}

/**
 * The re-check before a write lands: `dataDir` still resolves to the parent of the
 * directory ensureConnectorDir returned, and context/ and context/<source>/ are still real
 * directories. Throws ConnectorDirError otherwise. Does not create anything.
 */
export async function assertConnectorDir(dataDir: string, source: string, expected: string): Promise<void> {
  checkSource(source)
  let root: string
  try {
    root = await realpath(dataDir)
  } catch {
    throw new ConnectorDirError('The data directory changed while a connector was writing. Nothing was written.')
  }
  if (join(root, 'context', source) !== expected) {
    throw new ConnectorDirError('The data directory changed while a connector was writing. Nothing was written.')
  }
  for (const rel of ['context', join('context', source)]) {
    let st
    try {
      st = await lstat(join(root, rel))
    } catch {
      throw refusal(rel)
    }
    if (st.isSymbolicLink() || !st.isDirectory()) throw refusal(rel)
  }
}

export interface PrivateWriteOptions {
  /** Runs after the temp file is written and synced, right before the rename; throw to abort. */
  beforeRename?: () => Promise<void>
}

/** Atomic write of `content` to `path`; the file ends 0600. */
export async function writePrivateFileAtomic(path: string, content: string, opts: PrivateWriteOptions = {}): Promise<void> {
  const tmp = `${path}.${randomBytes(8).toString('hex')}.tmp`
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(tmp, 'wx', PRIVATE_FILE_MODE)
    // The create mode is filtered by the umask; set the final mode explicitly.
    await handle.chmod(PRIVATE_FILE_MODE)
    await handle.writeFile(content, 'utf8')
    await handle.sync()
    await handle.close()
    handle = undefined
    if (opts.beforeRename) await opts.beforeRename()
    await rename(tmp, path)
  } catch (err) {
    await handle?.close().catch(() => {})
    await rm(tmp, { force: true })
    throw err
  }
  await syncDir(dirname(path))
}

async function syncDir(dir: string): Promise<void> {
  // Makes the rename durable. Not every platform can open a directory for fsync; that is
  // not an error for the caller, the data file itself is already synced.
  try {
    const d = await open(dir, 'r')
    try {
      await d.sync()
    } finally {
      await d.close()
    }
  } catch {
    // best effort
  }
}
