/**
 * Share card: a 1200x630 still with the replay frame, the session's headline numbers
 * (each tagged measured, derived or modeled, or made-up input for the what-if playground), the disclaimer and, for demo data, a DEMO
 * stamp. It carries no session id and no date.
 *
 * Layout and text choices are pure functions so they are testable without a canvas;
 * renderShareCard only paints them.
 */
import type { MetricKind } from '../contracts/derived.ts'
import { NON_AFFILIATION_SHORT, RECONSTRUCTION_NOTE } from '../contracts/legal.ts'
import type { FlushScript, HudItem } from '../contracts/script.ts'

export const SHARE_CARD_WIDTH = 1200
export const SHARE_CARD_HEIGHT = 630
/** The footer line: the project name and the short non-affiliation line from legal.ts (HON-06). */
export const ATTRIBUTION = `OpenToiletemetry. ${NON_AFFILIATION_SHORT}`
/** Headline numbers shown on the card. */
export const MAX_HEADLINES = 4

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface ShareCardLayout {
  width: number
  height: number
  /** the area the replay frame is fitted into */
  frameArea: Rect
  /** one tile per headline number, top to bottom */
  tiles: Rect[]
  /** the disclaimer block under the frame */
  disclaimer: Rect
  /** the part of the disclaimer block the text may use (narrower when a DEMO stamp sits beside it) */
  disclaimerText: Rect
  /** the DEMO stamp, beside the disclaimer text; null for real data */
  stamp: Rect | null
  /** the attribution line along the bottom */
  footer: Rect
}

/** Scale a width x height so it fits (contain) inside `box`, centred. */
export function fitContain(srcW: number, srcH: number, box: Rect): Rect {
  if (!(srcW > 0) || !(srcH > 0)) return { ...box }
  const s = Math.min(box.w / srcW, box.h / srcH)
  const w = srcW * s
  const h = srcH * s
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h }
}

export function layoutShareCard(
  width = SHARE_CARD_WIDTH,
  height = SHARE_CARD_HEIGHT,
  tileCount = MAX_HEADLINES,
  demo = false,
): ShareCardLayout {
  const pad = Math.round(width * (36 / 1200))
  const gap = Math.round(width * (16 / 1200))
  const footerH = Math.round(height * (34 / 630))
  const rightW = Math.round(width * (330 / 1200))
  const bodyTop = pad
  const bodyBottom = height - pad - footerH
  const leftW = width - pad * 2 - gap - rightW
  const disclaimerH = Math.round(height * (74 / 630))
  const frameArea: Rect = { x: pad, y: bodyTop, w: leftW, h: bodyBottom - bodyTop - gap - disclaimerH }
  const disclaimer: Rect = { x: pad, y: bodyBottom - disclaimerH, w: leftW, h: disclaimerH }
  const n = Math.max(1, tileCount)
  const tileH = (bodyBottom - bodyTop - gap * (n - 1)) / n
  const tiles: Rect[] = []
  for (let i = 0; i < n; i++) tiles.push({ x: pad + leftW + gap, y: bodyTop + i * (tileH + gap), w: rightW, h: tileH })
  const footer: Rect = { x: pad, y: height - pad - footerH + gap / 2, w: width - pad * 2, h: footerH }
  const stampW = Math.round(width * (130 / 1200))
  const stamp: Rect | null = demo ? { x: disclaimer.x + disclaimer.w - stampW, y: disclaimer.y, w: stampW, h: disclaimer.h } : null
  const disclaimerText: Rect = stamp ? { ...disclaimer, w: disclaimer.w - stampW - gap } : { ...disclaimer }
  return { width, height, frameArea, tiles, disclaimer, disclaimerText, stamp, footer }
}

const KIND_ORDER: Record<string, number> = { measured: 0, derived: 1, modeled: 2 }

/**
 * The provenance a card tile shows. 'input' replaces 'measured' when the script was
 * compiled from made-up inputs (the what-if playground): a value nobody measured is
 * never labelled measured, in the pixels or in the alt text (HON-08).
 */
export type CardTag = MetricKind | 'input'

/** The words each card tag stands for, as the alt text and the tile label say them. */
export const CARD_TAG_TEXT: Readonly<Record<CardTag, string>> = {
  measured: 'measured',
  derived: 'derived',
  modeled: 'modeled',
  input: 'made-up input',
}

/**
 * True when the script's inputs are made up rather than reported by the device. The
 * contract field FlushScript.inputSource decides; the playground's session id is the
 * fallback for scripts built before that field existed (src/skins/shared/scene-info.ts).
 */
export function cardInputsMadeUp(script: { inputSource?: unknown; sessionId?: unknown }): boolean {
  if (script.inputSource === 'made-up') return true
  if (script.inputSource === 'device') return false
  return script.sessionId === 'playground-what-if'
}

/** The tag a headline is drawn with on a card for a script whose inputs are (or are not) made up. */
export function cardTag(tag: MetricKind, madeUp: boolean): CardTag {
  return madeUp && tag === 'measured' ? 'input' : tag
}

export interface Headline {
  id: string
  label: string
  /** value with its unit, e.g. "312 mL" */
  text: string
  /** the tag drawn next to it; unknown kinds read as modeled, the cautious label */
  tag: MetricKind
}

/** Normalise a kind from a script; anything unexpected is shown as modeled. */
export function tagFor(kind: string): MetricKind {
  return kind === 'measured' || kind === 'derived' ? kind : 'modeled'
}

/**
 * A HUD value that stands in for a missing number (src/script hud.ts): "not measured",
 * "not available" or "unavailable", alone or followed by a note ("not measured (stream
 * modeled)", "not measured (default shape)"). Not a headline.
 */
const PLACEHOLDER = /^(not measured|not available|unavailable)\b/i

/**
 * The replay's reconstruction-timeline span (REPLAY_INTERVAL_ID in web/lib/narrative.ts). It is
 * modeled with no band and the card does not print its interval note, so it is never a headline.
 */
export const REPLAY_INTERVAL_HUD_ID = 'hud.replay.interval'

/**
 * Pick up to `max` headline numbers from the script HUD: measured first, then derived,
 * then modeled. Inside each kind, values with a number come before words (a class such
 * as "medium"); inside that, one value per HUD group (urine, stool, session) in turn,
 * then script order. Empty values, "not measured" placeholders, the replay interval row
 * (REPLAY_INTERVAL_HUD_ID) and duplicate ids are skipped. Modeled values arrive from the HUD already as their band.
 */
export function selectHeadlines(hud: readonly HudItem[], max = MAX_HEADLINES): Headline[] {
  const seen = new Set<string>()
  const usable: { item: HudItem; at: number; numeric: number }[] = []
  hud.forEach((item, at) => {
    if (!item || typeof item.value !== 'string' || seen.has(item.id) || item.id === REPLAY_INTERVAL_HUD_ID) return
    const value = item.value.trim()
    if (value === '' || PLACEHOLDER.test(value)) return
    seen.add(item.id)
    usable.push({ item, at, numeric: /\d/.test(value) ? 0 : 1 })
  })
  usable.sort(
    (a, b) =>
      (KIND_ORDER[tagFor(a.item.kind)] ?? 2) - (KIND_ORDER[tagFor(b.item.kind)] ?? 2) || a.numeric - b.numeric || a.at - b.at,
  )
  // Inside each tier (same kind, same numeric-ness), take one value per group in turn, so a
  // session with urine and stool shows both on the card instead of four urine numbers.
  const ordered: typeof usable = []
  for (let i = 0; i < usable.length; ) {
    const tier = (u: (typeof usable)[number]) => `${KIND_ORDER[tagFor(u.item.kind)] ?? 2}:${u.numeric}`
    let j = i
    while (j < usable.length && tier(usable[j]!) === tier(usable[i]!)) j++
    ordered.push(...roundRobin(usable.slice(i, j), (u) => headlineGroup(u.item.id)))
    i = j
  }
  return ordered.slice(0, Math.max(0, max)).map(({ item }) => ({
    id: item.id,
    label: item.label,
    text: item.unit ? `${item.value} ${item.unit}` : item.value,
    tag: tagFor(item.kind),
  }))
}

/** The group of a HUD id: its first dotted part ("urine.flow.avg" is "urine"). */
export function headlineGroup(id: string): string {
  const dot = id.indexOf('.')
  return dot > 0 ? id.slice(0, dot) : id
}

/** Interleave items by group (groups in order of first appearance), keeping order inside each group. */
function roundRobin<T>(items: readonly T[], group: (t: T) => string): T[] {
  const groups = new Map<string, T[]>()
  for (const t of items) {
    const g = group(t)
    const list = groups.get(g)
    if (list) list.push(t)
    else groups.set(g, [t])
  }
  const lists = [...groups.values()]
  const out: T[] = []
  for (let round = 0; out.length < items.length; round++) for (const l of lists) if (round < l.length) out.push(l[round]!)
  return out
}

/** Greedy word wrap. `measure` returns the rendered width of a string. Over-long words are kept whole. */
export function wrapText(text: string, maxWidth: number, measure: (s: string) => number, maxLines = Infinity): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word
    if (line && measure(candidate) > maxWidth) {
      lines.push(line)
      line = word
    } else line = candidate
  }
  if (line) lines.push(line)
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines)
    kept[maxLines - 1] = `${kept[maxLines - 1]}...`
    return kept
  }
  return lines
}

/**
 * Font size and lines for text that must be shown in full (the disclaimer is never cut).
 * Tries each size from largest to smallest and keeps the first whose lines fit `maxHeight`
 * at lineHeight = size * lineFactor. At the smallest size every line is kept, even if
 * that overflows, because dropping words of the disclaimer would be worse.
 */
export function fitText(
  text: string,
  maxWidth: number,
  maxHeight: number,
  measureAt: (s: string, px: number) => number,
  sizes: readonly number[],
  lineFactor = 1.35,
): { px: number; lines: string[]; lineHeight: number } {
  const list = sizes.length > 0 ? sizes : [16]
  for (const px of list) {
    const lines = wrapText(text, maxWidth, (s) => measureAt(s, px))
    if (lines.length * px * lineFactor <= maxHeight) return { px, lines, lineHeight: px * lineFactor }
  }
  const px = list[list.length - 1]!
  return { px, lines: wrapText(text, maxWidth, (s) => measureAt(s, px)), lineHeight: px * lineFactor }
}

/**
 * The disclaimer block of the card: the script's disclaimer without the non-affiliation
 * line, which the footer (ATTRIBUTION) already carries, so the card does not say it twice.
 * Never empty: a script without a disclaimer still gets the reconstruction note.
 */
export function shareCardDisclaimer(disclaimer: string): string {
  const text = String(disclaimer ?? '').split(NON_AFFILIATION_SHORT).join(' ').replace(/\s+/g, ' ').trim()
  return text.length > 0 ? text : RECONSTRUCTION_NOTE
}

/** Text alternative for the card, for aria-label and alt text. */
export function shareCardAltText(
  script: Pick<FlushScript, 'hud' | 'disclaimer' | 'demo'> & Partial<Pick<FlushScript, 'inputSource' | 'sessionId'>>,
): string {
  const parts = ['Replay share card.']
  if (script.demo) parts.push('Demo data.')
  const madeUp = cardInputsMadeUp(script)
  if (madeUp) parts.push('Made-up inputs, not measured data.')
  for (const h of selectHeadlines(script.hud)) parts.push(`${h.label}: ${h.text} (${CARD_TAG_TEXT[cardTag(h.tag, madeUp)]}).`)
  parts.push(shareCardDisclaimer(script.disclaimer), ATTRIBUTION)
  return parts.filter(Boolean).join(' ')
}

export interface ShareCardOptions {
  script: FlushScript
  frame: HTMLCanvasElement | ImageBitmap
  width?: number
  height?: number
}

const KIND_COLOR: Record<CardTag, string> = { measured: '#3fa66b', derived: '#4b8fd6', modeled: '#d28a2e', input: '#8a93a0' }

/** Paint the share card. Browser only (needs a canvas). */
export function renderShareCard(opts: ShareCardOptions): HTMLCanvasElement {
  const width = opts.width ?? SHARE_CARD_WIDTH
  const height = opts.height ?? SHARE_CARD_HEIGHT
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('A 2D canvas is not available, so the share card cannot be drawn.')

  const headlines = selectHeadlines(opts.script.hud)
  const madeUp = cardInputsMadeUp(opts.script)
  const layout = layoutShareCard(width, height, Math.max(1, headlines.length), opts.script.demo)
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', shareCardAltText(opts.script))
  const u = width / SHARE_CARD_WIDTH
  const font = (px: number, weight = 400) => `${weight} ${Math.round(px * u)}px system-ui, -apple-system, "Segoe UI", sans-serif`

  ctx.fillStyle = '#10161d'
  ctx.fillRect(0, 0, width, height)

  // Frame, letterboxed on a darker panel.
  const fa = layout.frameArea
  ctx.fillStyle = '#0a0e13'
  ctx.fillRect(fa.x, fa.y, fa.w, fa.h)
  const fitted = fitContain(opts.frame.width, opts.frame.height, fa)
  ctx.drawImage(opts.frame, fitted.x, fitted.y, fitted.w, fitted.h)

  if (layout.stamp) {
    const st = layout.stamp
    ctx.save()
    ctx.translate(st.x + st.w / 2, st.y + st.h / 2)
    ctx.rotate(-Math.PI / 12)
    ctx.font = font(26, 800)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const label = 'DEMO'
    const w = ctx.measureText(label).width + 28 * u
    ctx.strokeStyle = '#e0584f'
    ctx.lineWidth = 3 * u
    ctx.strokeRect(-w / 2, -20 * u, w, 40 * u)
    ctx.fillStyle = '#e0584f'
    ctx.fillText(label, 0, 1 * u)
    ctx.restore()
  }

  // Headline tiles.
  headlines.forEach((h, i) => {
    const r = layout.tiles[i]
    if (!r) return
    const tag = cardTag(h.tag, madeUp)
    const tagText = CARD_TAG_TEXT[tag].toUpperCase()
    ctx.fillStyle = '#18212b'
    ctx.fillRect(r.x, r.y, r.w, r.h)
    ctx.fillStyle = KIND_COLOR[tag]
    ctx.fillRect(r.x, r.y, 5 * u, r.h)
    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = '#9fb0c2'
    ctx.font = font(18)
    ctx.fillText(h.label, r.x + 20 * u, r.y + 32 * u, r.w - 40 * u)
    ctx.font = font(15, 700)
    // the value gives way to the tag, so a longer tag ("MADE-UP INPUT") is never overdrawn
    const tagW = Math.max(90 * u, ctx.measureText(tagText).width + 24 * u)
    ctx.fillStyle = '#f2f5f8'
    ctx.font = font(38, 700)
    ctx.fillText(h.text, r.x + 20 * u, r.y + r.h - 22 * u, Math.max(40 * u, r.w - 40 * u - tagW))
    ctx.fillStyle = KIND_COLOR[tag]
    ctx.font = font(15, 700)
    ctx.textAlign = 'right'
    ctx.fillText(tagText, r.x + r.w - 16 * u, r.y + r.h - 24 * u)
  })

  // Disclaimer, wrapped and shrunk to fit; never truncated.
  const d = layout.disclaimerText
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillStyle = '#c3cfdb'
  const measureAt = (s: string, px: number): number => {
    ctx.font = font(px / u)
    return ctx.measureText(s).width
  }
  const fit = fitText(shareCardDisclaimer(opts.script.disclaimer), d.w, d.h, measureAt, [16, 15, 14, 13, 12, 11, 10].map((px) => px * u))
  ctx.font = font(fit.px / u)
  fit.lines.forEach((line, i) => ctx.fillText(line, d.x, d.y + i * fit.lineHeight))

  // Attribution: wrapped and shrunk to fit like the disclaimer, never squeezed or cut.
  const f = layout.footer
  ctx.fillStyle = '#7f90a2'
  const measureFooter = (s: string, px: number): number => {
    ctx.font = font(px / u, 600)
    return ctx.measureText(s).width
  }
  const foot = fitText(ATTRIBUTION, f.w, f.h, measureFooter, [16, 15, 14, 13, 12, 11, 10].map((px) => px * u), 1.25)
  ctx.font = font(foot.px / u, 600)
  ctx.textBaseline = 'top'
  const footTop = f.y + Math.max(0, (f.h - foot.lines.length * foot.lineHeight) / 2)
  foot.lines.forEach((line, i) => ctx.fillText(line, f.x, footTop + i * foot.lineHeight))
  return canvas
}
