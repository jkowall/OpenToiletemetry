/**
 * Sheet layout. Like a real drawing sheet: a bordered frame with zone markers, the
 * drawing area, and an information column (readouts, general notes, title block) on the
 * right in landscape or along the bottom in portrait. An optional footer strip carries
 * the burned-in disclaimer.
 */
import type { Rect } from './viewport.ts'

export interface Frame {
  w: number
  h: number
  /** type unit in CSS px; every size on the sheet derives from it */
  u: number
  /** outer border of the sheet */
  outer: Rect
  /** inside the zone-marker band */
  inner: Rect
}

export interface Layout extends Frame {
  orientation: 'landscape' | 'portrait'
  /** true when the information column is not drawn (narrow canvas): see `strip` */
  collapsed: boolean
  drawing: Rect
  hud: Rect
  /** zero-height when there is no room for the general notes */
  notes: Rect
  title: Rect
  /** zero-height when nothing is burned in */
  footer: Rect
  /** collapsed only: one strip with the clocks and the provenance legend; zero-size otherwise */
  strip: Rect
}

export interface LayoutOptions {
  /** drop the information column and keep a clock and legend strip (narrow canvases) */
  collapsed?: boolean
  /** strip lines when collapsed (clock line, plus the legend line when the HUD is on) */
  stripLines?: number
}

/** Height of the collapsed strip for a number of lines. */
export function stripHeight(u: number, lines: number): number {
  return lines > 0 ? u * (0.5 + 1.35 * lines) : 0
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function rect(x: number, y: number, w: number, h: number): Rect {
  return { x, y, w: Math.max(0, w), h: Math.max(0, h) }
}

/** Type unit: scales with the short side, readable on a phone, not shouting on 4K. */
export function typeUnit(w: number, h: number): number {
  return clamp(Math.min(w, h) / 56, 7, 22)
}

export function computeFrame(w: number, h: number): Frame {
  const u = typeUnit(w, h)
  const margin = Math.max(3, u * 0.7)
  const band = u * 1.1
  const outer = rect(margin, margin, w - 2 * margin, h - 2 * margin)
  const inner = rect(outer.x + band, outer.y + band, outer.w - 2 * band, outer.h - 2 * band)
  return { w, h, u, outer, inner }
}

/** Height a general-notes block needs (header plus three lines). */
export function notesHeight(u: number): number {
  return u * 6.4
}

/** Height a full title block needs. */
export function titleHeight(u: number): number {
  return u * 12.8
}

export function computeLayout(frame: Frame, footerHeight: number, opts: LayoutOptions = {}): Layout {
  const { u, inner } = frame
  const footerH = clamp(footerHeight, 0, inner.h * 0.4)
  const footer = rect(inner.x, inner.y + inner.h - footerH, inner.w, footerH)
  const content = rect(inner.x, inner.y, inner.w, inner.h - footerH)
  const gap = u * 0.6
  const none = rect(content.x, content.y, 0, 0)

  if (opts.collapsed) {
    const sh = Math.min(stripHeight(u, Math.max(1, opts.stripLines ?? 2)), content.h * 0.35)
    const strip = rect(content.x, content.y + content.h - sh, content.w, sh)
    const drawing = rect(content.x, content.y, content.w, content.h - sh)
    const orientation = content.w >= content.h * 1.15 ? 'landscape' : 'portrait'
    return { ...frame, orientation, collapsed: true, drawing, hud: none, notes: none, title: none, footer, strip }
  }

  if (content.w >= content.h * 1.15) {
    const pw = Math.min(Math.max(u * 22, content.w * 0.3), content.w * 0.42)
    const drawing = rect(content.x, content.y, content.w - pw - gap, content.h)
    const px = content.x + content.w - pw
    const th = Math.min(titleHeight(u), content.h * 0.6)
    const title = rect(px, content.y + content.h - th, pw, th)
    const rest = content.h - th - gap
    const nh = rest - notesHeight(u) - gap >= u * 6 ? notesHeight(u) : 0
    const notes = rect(px, title.y - gap - nh, pw, nh)
    const hud = rect(px, content.y, pw, rest - (nh > 0 ? nh + gap : 0))
    return { ...frame, orientation: 'landscape', collapsed: false, drawing, hud, notes, title, footer, strip: none }
  }

  const ph = Math.min(Math.max(u * 13.4, content.h * 0.36), content.h * 0.45)
  const drawing = rect(content.x, content.y, content.w, content.h - ph - gap)
  const py = content.y + content.h - ph
  const tw = Math.min(content.w * 0.46, u * 24)
  const title = rect(content.x + content.w - tw, py, tw, ph)
  const lw = content.w - tw - gap
  const nh = ph - notesHeight(u) - gap >= u * 5 ? notesHeight(u) : 0
  const notes = rect(content.x, py + ph - nh, lw, nh)
  const hud = rect(content.x, py, lw, ph - (nh > 0 ? nh + gap : 0))
  return { ...frame, orientation: 'portrait', collapsed: false, drawing, hud, notes, title, footer, strip: none }
}
