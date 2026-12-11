/**
 * The CLI's only window on the outside world. Commands receive a CliIo instead of
 * touching process.* so integration tests can run them in-process with a private
 * environment, captured output and a fixed clock.
 */
import { randomBytes } from 'node:crypto'
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { redactThroneTokens } from '../contracts/throne.ts'

export type Env = Record<string, string | undefined>

export interface TextSink {
  write(chunk: string): unknown
}

export interface CliIo {
  env: Env
  stdout: TextSink
  stderr: TextSink
  now: () => Date
}

export function processIo(): CliIo {
  return { env: process.env, stdout: process.stdout, stderr: process.stderr, now: () => new Date() }
}

/**
 * An error whose message is safe and complete for the user, with the exit code to use.
 * `hint` is optional fixed wording printed after the (redacted) message without
 * redaction; it must never carry an interpolated value.
 */
export class CliError extends Error {
  readonly exitCode: number
  readonly hint: string | undefined
  constructor(message: string, exitCode = 1, hint?: string) {
    super(message)
    this.name = 'CliError'
    this.exitCode = exitCode
    this.hint = hint
  }
}

/**
 * ANSI escape sequences: CSI (ESC [ ... final byte, or the 8-bit CSI U+009B), OSC, DCS,
 * SOS, PM and APC strings (terminated by BEL or ST, or unterminated), and two-byte ESC
 * sequences. Removed whole so no parameter bytes are left behind as visible junk.
 */
const ANSI_SEQUENCE_RE =
  /(?:\u001b\[|\u009b)[\u0030-\u003f]*[\u0020-\u002f]*[\u0040-\u007e]?|(?:\u001b[\]PX^_]|[\u0090\u0098\u009d\u009e\u009f])[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)?|\u001b[\u0020-\u002f]*[\u0030-\u007e]?/g

/**
 * Characters that can rewrite what a terminal shows: C0 controls except tab and newline
 * (carriage return included, it overwrites a line), DEL, C1 controls, and the Unicode
 * bidirectional overrides, embeddings and isolates (which reorder text on screen).
 */
const UNSAFE_CHAR_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

/**
 * Make text safe to print on a terminal: strip ANSI escape sequences, then every
 * remaining control or bidi character. Tabs and newlines are kept. Applied by
 * createOutput to every line, so text from a file, a collector, a connector or the API
 * can never retitle the terminal, clear it or forge a line.
 */
export function sanitizeTerminalText(text: string): string {
  return text.replace(ANSI_SEQUENCE_RE, '').replace(UNSAFE_CHAR_RE, '')
}

/** Shortest secret worth scrubbing literally; shorter strings would mangle ordinary text. */
const MIN_SECRET_LENGTH = 6

/**
 * Line-oriented output with redaction. Every line first passes through a literal scrub of
 * every secret registered with addSecret (the token as loaded, OTLP header values,
 * connector credentials), then through redactThroneTokens, so even a token that does not
 * look like thr_pat_... can never reach a terminal or a log.
 */
export interface Output {
  out(line?: string): void
  /**
   * Print a line on stderr. `staticSuffix` is this program's own fixed wording (a hint
   * that may name a documented token prefix): it is appended after redaction, so the
   * redactor cannot mangle it, but it is still sanitised. Never pass interpolated values
   * in it.
   */
  err(line: string, staticSuffix?: string): void
  /** Register a value that must never be printed. */
  addSecret(value: string | undefined): void
  /** Apply the same redaction to arbitrary text (used before persisting anything). */
  redact(text: string): string
}

export function createOutput(io: CliIo): Output {
  const secrets = new Set<string>()
  const redact = (text: string): string => {
    // Literal secrets first, longest first: pattern redaction would rewrite the front of
    // a thr_pat_ secret and leave a tail the literal no longer matches, and a shorter
    // secret inside a longer one must not break the longer match.
    let clean = text
    for (const s of [...secrets].sort((a, b) => b.length - a.length)) clean = clean.split(s).join('[redacted]')
    return redactThroneTokens(clean)
  }
  return {
    out: (line = '') => void io.stdout.write(sanitizeTerminalText(redact(line)) + '\n'),
    err: (line, staticSuffix) =>
      void io.stderr.write(
        sanitizeTerminalText(redact(line) + (staticSuffix ? ` ${staticSuffix}` : '')) + '\n',
      ),
    addSecret: (value) => {
      const v = value?.trim()
      if (v && v.length >= MIN_SECRET_LENGTH) secrets.add(v)
    },
    redact,
  }
}

/**
 * Write a file atomically with mode 0600: temp file in the same directory, fsync,
 * rename. The parent directory is created 0700 when missing.
 */
export function writeFileAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    const fd = openSync(tmp, 'wx', 0o600)
    try {
      writeSync(fd, text)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(tmp, path)
    chmodSync(path, 0o600)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
}
