/**
 * Test helper: a recording stand-in for CanvasRenderingContext2D.
 *
 * It records every method call and every property assignment, and mimics the few places
 * where a real canvas THROWS (negative radii, colour-stop offsets outside [0, 1]) so a
 * frame that would crash in a browser also fails here. It does not rasterise anything.
 */

export interface RecordedCall {
  op: string
  args: unknown[]
}

export interface RecordingContext {
  ctx: CanvasRenderingContext2D
  calls: RecordedCall[]
  /** every string passed to fillText / strokeText, in order */
  texts(): string[]
  /** every number passed anywhere (method args, numeric property sets, dash arrays, font px) */
  numbers(): { op: string; value: number }[]
  /** current save() depth; 0 when balanced */
  depth(): number
}

class IndexSizeError extends Error {
  override name = 'IndexSizeError'
}

function requireNonNegative(op: string, ...radii: number[]): void {
  for (const r of radii) {
    if (Number.isFinite(r) && r < 0) throw new IndexSizeError(`${op}: negative radius ${r}`)
  }
}

function makeGradient(calls: RecordedCall[], kind: string) {
  return {
    addColorStop(offset: number, color: string) {
      calls.push({ op: `${kind}.addColorStop`, args: [offset, color] })
      if (!Number.isFinite(offset) || offset < 0 || offset > 1) {
        throw new IndexSizeError(`addColorStop: offset ${offset} outside [0, 1]`)
      }
      if (typeof color !== 'string' || color.length === 0) throw new SyntaxError('addColorStop: bad colour')
    },
  }
}

/** Approximate text width: 0.55 em per character, using the px size in the current font. */
function fontPx(font: string): number {
  const m = /(\S+)px/.exec(font)
  return m ? Number(m[1]) : NaN
}

export function createRecordingContext(): RecordingContext {
  const calls: RecordedCall[] = []
  let depth = 0
  const state: Record<string, unknown> = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
  }
  const rec =
    (op: string) =>
    (...args: unknown[]) => {
      calls.push({ op, args })
    }

  const methods: Record<string, (...args: never[]) => unknown> = {
    save: () => {
      calls.push({ op: 'save', args: [] })
      depth++
    },
    restore: () => {
      calls.push({ op: 'restore', args: [] })
      depth--
    },
    setTransform: rec('setTransform'),
    translate: rec('translate'),
    rotate: rec('rotate'),
    scale: rec('scale'),
    clearRect: rec('clearRect'),
    fillRect: rec('fillRect'),
    strokeRect: rec('strokeRect'),
    beginPath: rec('beginPath'),
    closePath: rec('closePath'),
    moveTo: rec('moveTo'),
    lineTo: rec('lineTo'),
    rect: rec('rect'),
    quadraticCurveTo: rec('quadraticCurveTo'),
    bezierCurveTo: rec('bezierCurveTo'),
    fill: rec('fill'),
    stroke: rec('stroke'),
    clip: rec('clip'),
    arc: (x: number, y: number, r: number, a0: number, a1: number) => {
      calls.push({ op: 'arc', args: [x, y, r, a0, a1] })
      requireNonNegative('arc', r)
    },
    arcTo: (x1: number, y1: number, x2: number, y2: number, r: number) => {
      calls.push({ op: 'arcTo', args: [x1, y1, x2, y2, r] })
      requireNonNegative('arcTo', r)
    },
    ellipse: (x: number, y: number, rx: number, ry: number, rot: number, a0: number, a1: number) => {
      calls.push({ op: 'ellipse', args: [x, y, rx, ry, rot, a0, a1] })
      requireNonNegative('ellipse', rx, ry)
    },
    setLineDash: (segments: number[]) => {
      calls.push({ op: 'setLineDash', args: [...segments] })
    },
    fillText: (text: string, x: number, y: number) => {
      calls.push({ op: 'fillText', args: [text, x, y] })
    },
    strokeText: (text: string, x: number, y: number) => {
      calls.push({ op: 'strokeText', args: [text, x, y] })
    },
    measureText: (text: string) => {
      calls.push({ op: 'measureText', args: [text] })
      const px = fontPx(String(state.font))
      return { width: String(text).length * (Number.isFinite(px) ? px : 10) * 0.55 }
    },
    createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => {
      calls.push({ op: 'createLinearGradient', args: [x0, y0, x1, y1] })
      return makeGradient(calls, 'linear')
    },
    createRadialGradient: (x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) => {
      calls.push({ op: 'createRadialGradient', args: [x0, y0, r0, x1, y1, r1] })
      requireNonNegative('createRadialGradient', r0, r1)
      return makeGradient(calls, 'radial')
    },
  }

  const ctx = new Proxy(state, {
    get(target, prop) {
      if (typeof prop === 'string' && prop in methods) return methods[prop]
      return Reflect.get(target, prop)
    },
    set(target, prop, value) {
      calls.push({ op: `set:${String(prop)}`, args: [value] })
      return Reflect.set(target, prop, value)
    },
  }) as unknown as CanvasRenderingContext2D

  return {
    ctx,
    calls,
    texts: () =>
      calls.filter((c) => c.op === 'fillText' || c.op === 'strokeText').map((c) => String(c.args[0])),
    numbers: () => {
      const out: { op: string; value: number }[] = []
      for (const c of calls) {
        for (const a of c.args) {
          if (typeof a === 'number') out.push({ op: c.op, value: a })
        }
        if (c.op === 'set:font') out.push({ op: c.op, value: fontPx(String(c.args[0])) })
      }
      return out
    },
    depth: () => depth,
  }
}
