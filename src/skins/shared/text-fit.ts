/**
 * Text fitting shared by every skin. Pure: the caller passes a measure function, so the
 * rules can be tested without a canvas.
 *
 * HONESTY RULE. A label on a replay is never shortened. Nothing here drops characters or
 * appends an ellipsis: text that does not fit is wrapped onto more lines, set smaller
 * (down to a legible floor), or the whole row is left out and counted in an explicit
 * "+N more in the list below" line. That keeps the word "(modeled)", a provenance tag and
 * both ends of a band ("0.9 to 1.3") intact wherever a row is drawn at all.
 */

/** Width in CSS px of `text` set at `fontPx`. */
export type MeasureFn = (text: string, fontPx: number) => number

/**
 * Canvas CSS width below which an in-canvas readout panel is not drawn: at that size
 * its text would fall under a legible size, and the page lists every value under the
 * canvas anyway. Skins then draw only the clocks, the provenance legend and the
 * disclaimer, and give the scene the full width.
 */
export const READOUT_PANEL_MIN_WIDTH = 520

export function readoutsCollapsed(viewWidth: number): boolean {
  return !(Number.isFinite(viewWidth) && viewWidth >= READOUT_PANEL_MIN_WIDTH)
}

/** Joins words that must stay on one line (a value and its unit, both ends of a band). */
export const GLUE = '\uE000'

/** Replace the spaces in `text` with GLUE so wrapWords keeps it on one line when it can. */
export function glue(text: string): string {
  return String(text ?? '').replace(/ /g, GLUE)
}

function unglue(text: string): string {
  return text.split(GLUE).join(' ')
}

/**
 * Greedy word wrap. Words wider than maxWidth are broken between characters (never
 * dropped), so the lines joined with the original spacing always give back every
 * character of the input. Spaces written as GLUE do not break; they come out as spaces.
 */
export function wrapWords(text: string, maxWidth: number, fontPx: number, measureRaw: MeasureFn): string[] {
  const measure: MeasureFn = (t, px) => measureRaw(unglue(t), px)
  const words = String(text ?? '').split(/\s+/).filter((w) => w.length > 0)
  const lines: string[] = []
  let line = ''
  const width = Math.max(1, maxWidth)
  const pushWord = (word: string) => {
    const candidate = line ? `${line} ${word}` : word
    if (measure(candidate, fontPx) <= width) {
      line = candidate
      return
    }
    if (line) {
      lines.push(line)
      line = ''
    }
    if (measure(word, fontPx) <= width) {
      line = word
      return
    }
    // glued text wider than a whole line: fall back to breaking at its spaces
    if (word.includes(GLUE)) {
      for (const part of word.split(GLUE).filter(Boolean)) pushWord(part)
      return
    }
    // a single word wider than the line: break it between characters
    let rest = word
    while (rest.length > 0) {
      let n = 1
      while (n < rest.length && measure(rest.slice(0, n + 1), fontPx) <= width) n++
      const piece = rest.slice(0, n)
      rest = rest.slice(n)
      if (rest.length > 0) lines.push(piece)
      else line = piece
    }
  }
  for (const w of words) pushWord(w)
  if (line) lines.push(line)
  return lines.map(unglue)
}

/**
 * The largest font size in [minPx, maxPx] (in steps of 0.5 px) at which `text` fits
 * maxWidth on one line, or minPx when even that is too wide (the caller then wraps).
 */
export function fitFontSize(text: string, maxWidth: number, maxPx: number, minPx: number, measure: MeasureFn): number {
  const lo = Math.min(minPx, maxPx)
  for (let f = maxPx; f > lo; f -= 0.5) {
    if (measure(text, f) <= maxWidth) return f
  }
  return lo
}

// ------------------------------------------------------------------ readout rows

export interface ReadoutInput {
  label: string
  /** may be empty: the label then carries everything */
  value: string
  /** rows with a lower priority are left out first when the panel is full */
  priority?: number
}

export interface ReadoutRow {
  /** index into the input list */
  index: number
  labelLines: string[]
  valueLines: string[]
  /** true: the value sits right-aligned on the first label line; false: below the label */
  inline: boolean
  /** number of text lines the row occupies */
  lines: number
  /** false when some single word is wider than the panel and had to be broken */
  clean: boolean
}

export interface ReadoutPlan {
  fontPx: number
  /** line advance in px */
  lineH: number
  /** gap between rows in px */
  rowGap: number
  rows: ReadoutRow[]
  /** number of input rows left out */
  hidden: number
  /** wrapped "+N more in the list below" text, empty when nothing is hidden */
  moreLines: string[]
  /** total height of the plan in px */
  height: number
}

export interface ReadoutSpec {
  /** text width available for label and value (after any badge or tag column) */
  width: number
  /** height available for all rows and the "+N more" line */
  height: number
  maxFontPx: number
  /** legibility floor */
  minFontPx: number
  /** line advance as a multiple of the font size */
  lineHeight: number
  /** extra space between rows as a multiple of the font size */
  rowGap: number
  /** minimum gap between label and value as a multiple of the font size */
  valueGap: number
  measureLabel: MeasureFn
  measureValue: MeasureFn
  /** defaults to measureLabel */
  measureMore?: MeasureFn
  /** defaults to `+N more in the list below` */
  moreText?: (n: number) => string
}

export function moreInListText(n: number): string {
  return `+${n} more in the list below`
}

/** True when every single word of `text` (glue ignored) fits `width`. */
function wordsFit(text: string, width: number, fontPx: number, measure: MeasureFn): boolean {
  return unglue(text)
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => measure(w, fontPx) <= width)
}

/** Lay out one row at a font size. Exported for tests. */
export function layoutRow(item: ReadoutInput, index: number, fontPx: number, spec: ReadoutSpec): ReadoutRow {
  const row = layoutRowRaw(item, index, fontPx, spec)
  const W = Math.max(1, spec.width)
  const clean = wordsFit(String(item.label ?? ''), W, fontPx, spec.measureLabel) && wordsFit(String(item.value ?? ''), W, fontPx, spec.measureValue)
  return { ...row, clean }
}

function layoutRowRaw(item: ReadoutInput, index: number, fontPx: number, spec: ReadoutSpec): Omit<ReadoutRow, 'clean'> {
  const W = Math.max(1, spec.width)
  const label = String(item.label ?? '')
  const value = String(item.value ?? '')
  if (!value.trim()) {
    const labelLines = wrapWords(label, W, fontPx, spec.measureLabel)
    return { index, labelLines, valueLines: [], inline: true, lines: Math.max(1, labelLines.length) }
  }
  const gap = spec.valueGap * fontPx
  const vw = spec.measureValue(unglue(value), fontPx)
  const lw = spec.measureLabel(unglue(label), fontPx)
  if (lw + gap + vw <= W) return { index, labelLines: [unglue(label)], valueLines: [unglue(value)], inline: true, lines: 1 }
  // option A: value right-aligned on the first line, label wrapped in what is left
  let a: Omit<ReadoutRow, 'clean'> | null = null
  if (vw + gap <= W * 0.6 && wordsFit(label, W - vw - gap, fontPx, spec.measureLabel)) {
    const labelLines = wrapWords(label, W - vw - gap, fontPx, spec.measureLabel)
    a = { index, labelLines, valueLines: [unglue(value)], inline: true, lines: Math.max(1, labelLines.length) }
  }
  // option B: label over the full width, value on its own line(s) below, right-aligned
  const labelLines = wrapWords(label, W, fontPx, spec.measureLabel)
  const valueLines = wrapWords(value, W, fontPx, spec.measureValue)
  const b: Omit<ReadoutRow, 'clean'> = { index, labelLines, valueLines, inline: false, lines: labelLines.length + valueLines.length }
  return a && a.lines <= b.lines ? a : b
}

function planHeight(rows: readonly ReadoutRow[], moreLines: number, lineH: number, rowGap: number): number {
  const items = rows.length + (moreLines > 0 ? 1 : 0)
  if (items === 0) return 0
  const lines = rows.reduce((n, r) => n + r.lines, 0) + moreLines
  return lines * lineH + (items - 1) * rowGap
}

/**
 * Fit readout rows into a box. Tries every font size from maxFontPx down to minFontPx;
 * at the floor it leaves out rows (lowest priority first, earliest first among equals)
 * and adds a "+N more in the list below" line. Never truncates a string, and never shows
 * a row in which a single word (such as "(modeled)") would have to be broken: such a row
 * is left out and counted instead.
 */
export function planReadouts(items: readonly ReadoutInput[], spec: ReadoutSpec): ReadoutPlan {
  const maxF = Math.max(spec.minFontPx, spec.maxFontPx)
  const minF = Math.min(spec.minFontPx, spec.maxFontPx)
  const measureMore = spec.measureMore ?? spec.measureLabel
  const moreText = spec.moreText ?? moreInListText
  const H = Math.max(0, spec.height)
  const at = (f: number) => ({ lineH: f * spec.lineHeight, rowGap: f * spec.rowGap })

  for (let f = maxF; f >= minF - 1e-9; f -= 0.5) {
    const fp = Math.max(minF, f)
    const rows = items.map((it, i) => layoutRow(it, i, fp, spec))
    const { lineH, rowGap } = at(fp)
    const h = planHeight(rows, 0, lineH, rowGap)
    if (h <= H && rows.every((r) => r.clean)) return { fontPx: fp, lineH, rowGap, rows, hidden: 0, moreLines: [], height: h }
    if (fp === minF) break
  }

  // at the floor: drop rows until the rest and the "+N more" line fit
  const f = minF
  const { lineH, rowGap } = at(f)
  const all = items.map((it, i) => layoutRow(it, i, f, spec))
  const dropOrder = all
    .map((r) => ({ r, p: Number.isFinite(items[r.index]!.priority) ? items[r.index]!.priority! : 0 }))
    .sort((x, y) => x.p - y.p || x.r.index - y.r.index)
    .map((x) => x.r.index)
  const kept = new Set(all.filter((r) => r.clean).map((r) => r.index))
  const forced = all.length - kept.size
  if (forced > 0) {
    // rows that cannot be shown whole are out; see whether the rest fits as is
    const rows = all.filter((r) => kept.has(r.index))
    const moreLines = wrapWords(moreText(forced), spec.width, f, measureMore)
    const h = planHeight(rows, moreLines.length, lineH, rowGap)
    if (h <= H) return { fontPx: f, lineH, rowGap, rows, hidden: forced, moreLines, height: h }
  }
  for (const idx of dropOrder) {
    if (!kept.has(idx)) continue
    kept.delete(idx)
    const rows = all.filter((r) => kept.has(r.index))
    const hidden = all.length - rows.length
    const moreLines = wrapWords(moreText(hidden), spec.width, f, measureMore)
    const h = planHeight(rows, moreLines.length, lineH, rowGap)
    if (h <= H || rows.length === 0) {
      const fits = h <= H
      return {
        fontPx: f,
        lineH,
        rowGap,
        rows,
        hidden,
        moreLines: fits ? moreLines : [],
        height: fits ? h : 0,
      }
    }
  }
  return { fontPx: f, lineH, rowGap, rows: [], hidden: all.length, moreLines: [], height: 0 }
}

/** Priority for a HUD item: rows tied to the event on screen are kept longest. */
export function hudPriority(item: { t0?: number; t1?: number }): number {
  return Number.isFinite(item.t0) || Number.isFinite(item.t1) ? 1 : 0
}
