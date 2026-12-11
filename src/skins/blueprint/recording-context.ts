/**
 * Test double for CanvasRenderingContext2D. Records every call and every text drawn,
 * and flags anything a real canvas would silently ignore or reject: non-finite numbers,
 * negative radii, gradient stops outside [0, 1], invalid colours, bad line dashes,
 * unbalanced save/restore. Text width is approximated as 0.6 em per character.
 *
 * Used only by tests; kept out of *.test.ts so several test files can share it.
 */

export interface RecordedCall {
  op: string
  args: unknown[]
}

export interface DrawnText {
  text: string
  x: number
  y: number
  fillStyle: string
  font: string
}

interface State {
  fillStyle: string | RecordingGradient
  strokeStyle: string | RecordingGradient
  lineWidth: number
  globalAlpha: number
  font: string
  textAlign: string
  textBaseline: string
  lineCap: string
  lineJoin: string
  miterLimit: number
  lineDashOffset: number
  globalCompositeOperation: string
  lineDash: number[]
  transform: [number, number, number, number, number, number]
}

const COLOUR = /^(#[0-9a-f]{3}|#[0-9a-f]{4}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*(,\s*[\d.]+\s*)?\)|transparent)$/i

export function isValidColour(s: string): boolean {
  if (!COLOUR.test(s.trim())) return false
  const m = /^rgba?\(([^)]*)\)$/i.exec(s.trim())
  if (!m) return true
  const parts = m[1]!.split(',').map((p) => Number(p.trim()))
  if (parts.slice(0, 3).some((v) => !(v >= 0 && v <= 255))) return false
  return parts.length < 4 || (parts[3]! >= 0 && parts[3]! <= 1)
}

export class RecordingGradient {
  readonly stops: { offset: number; colour: string }[] = []
  private readonly owner: RecordingContext
  constructor(owner: RecordingContext) {
    this.owner = owner
  }
  addColorStop(offset: number, colour: string): void {
    if (!Number.isFinite(offset) || offset < 0 || offset > 1) {
      throw new RangeError(`addColorStop offset out of range: ${offset}`)
    }
    if (!isValidColour(colour)) throw new SyntaxError(`addColorStop invalid colour: ${colour}`)
    this.owner.calls.push({ op: 'addColorStop', args: [offset, colour] })
    this.stops.push({ offset, colour })
  }
}

function initialState(): State {
  return {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    lineDashOffset: 0,
    globalCompositeOperation: 'source-over',
    lineDash: [],
    transform: [1, 0, 0, 1, 0, 0],
  }
}

export class RecordingContext {
  readonly calls: RecordedCall[] = []
  readonly texts: DrawnText[] = []
  /** colours used by every fill() / fillRect() / fillText() */
  readonly fillColours: string[] = []
  readonly violations: string[] = []
  depth = 0
  private state: State = initialState()
  private readonly stack: State[] = []

  // --- state properties -------------------------------------------------------
  get fillStyle(): string | RecordingGradient {
    return this.state.fillStyle
  }
  set fillStyle(v: string | RecordingGradient) {
    this.setStyle('fillStyle', v)
  }
  get strokeStyle(): string | RecordingGradient {
    return this.state.strokeStyle
  }
  set strokeStyle(v: string | RecordingGradient) {
    this.setStyle('strokeStyle', v)
  }
  get lineWidth(): number {
    return this.state.lineWidth
  }
  set lineWidth(v: number) {
    this.checkNumber('lineWidth', v)
    if (Number.isFinite(v) && v > 0) this.state.lineWidth = v
    else this.violations.push(`lineWidth ignored: ${v}`)
  }
  get globalAlpha(): number {
    return this.state.globalAlpha
  }
  set globalAlpha(v: number) {
    if (Number.isFinite(v) && v >= 0 && v <= 1) this.state.globalAlpha = v
    else this.violations.push(`globalAlpha ignored: ${v}`)
  }
  get font(): string {
    return this.state.font
  }
  set font(v: string) {
    if (!/\d+(\.\d+)?px/.test(v)) this.violations.push(`font without px size: ${v}`)
    this.state.font = v
  }
  get textAlign(): string {
    return this.state.textAlign
  }
  set textAlign(v: string) {
    this.state.textAlign = v
  }
  get textBaseline(): string {
    return this.state.textBaseline
  }
  set textBaseline(v: string) {
    this.state.textBaseline = v
  }
  get lineCap(): string {
    return this.state.lineCap
  }
  set lineCap(v: string) {
    this.state.lineCap = v
  }
  get lineJoin(): string {
    return this.state.lineJoin
  }
  set lineJoin(v: string) {
    this.state.lineJoin = v
  }
  get miterLimit(): number {
    return this.state.miterLimit
  }
  set miterLimit(v: number) {
    this.checkNumber('miterLimit', v)
    this.state.miterLimit = v
  }
  get lineDashOffset(): number {
    return this.state.lineDashOffset
  }
  set lineDashOffset(v: number) {
    this.checkNumber('lineDashOffset', v)
    this.state.lineDashOffset = v
  }
  get globalCompositeOperation(): string {
    return this.state.globalCompositeOperation
  }
  set globalCompositeOperation(v: string) {
    this.state.globalCompositeOperation = v
  }

  /** Current transform, for assertions. */
  getTransformArray(): readonly number[] {
    return this.state.transform
  }

  // --- state stack ----------------------------------------------------------
  save(): void {
    this.rec('save', [])
    this.stack.push({ ...this.state, lineDash: [...this.state.lineDash], transform: [...this.state.transform] })
    this.depth++
  }
  restore(): void {
    this.rec('restore', [])
    const s = this.stack.pop()
    if (!s) {
      this.violations.push('restore without save')
      return
    }
    this.state = s
    this.depth--
  }

  // --- transforms -----------------------------------------------------------
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.rec('setTransform', [a, b, c, d, e, f])
    this.state.transform = [a, b, c, d, e, f]
  }
  resetTransform(): void {
    this.rec('resetTransform', [])
    this.state.transform = [1, 0, 0, 1, 0, 0]
  }
  translate(x: number, y: number): void {
    this.rec('translate', [x, y])
    const [a, b, c, d, e, f] = this.state.transform
    this.state.transform = [a, b, c, d, e + a * x + c * y, f + b * x + d * y]
  }
  rotate(angle: number): void {
    this.rec('rotate', [angle])
    const [a, b, c, d, e, f] = this.state.transform
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    this.state.transform = [a * cos + c * sin, b * cos + d * sin, c * cos - a * sin, d * cos - b * sin, e, f]
  }
  scale(x: number, y: number): void {
    this.rec('scale', [x, y])
    const [a, b, c, d, e, f] = this.state.transform
    this.state.transform = [a * x, b * x, c * y, d * y, e, f]
  }

  // --- paths ----------------------------------------------------------------
  beginPath(): void {
    this.rec('beginPath', [])
  }
  closePath(): void {
    this.rec('closePath', [])
  }
  moveTo(x: number, y: number): void {
    this.rec('moveTo', [x, y])
  }
  lineTo(x: number, y: number): void {
    this.rec('lineTo', [x, y])
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.rec('rect', [x, y, w, h])
  }
  arc(x: number, y: number, r: number, a0: number, a1: number, ccw?: boolean): void {
    this.rec('arc', [x, y, r, a0, a1, ccw])
    if (r < 0) throw new RangeError(`arc negative radius ${r}`)
  }
  arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void {
    this.rec('arcTo', [x1, y1, x2, y2, r])
    if (r < 0) throw new RangeError(`arcTo negative radius ${r}`)
  }
  ellipse(x: number, y: number, rx: number, ry: number, rot: number, a0: number, a1: number, ccw?: boolean): void {
    this.rec('ellipse', [x, y, rx, ry, rot, a0, a1, ccw])
    if (rx < 0 || ry < 0) throw new RangeError(`ellipse negative radius ${rx}, ${ry}`)
  }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void {
    this.rec('quadraticCurveTo', [cx, cy, x, y])
  }
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void {
    this.rec('bezierCurveTo', [c1x, c1y, c2x, c2y, x, y])
  }

  // --- drawing --------------------------------------------------------------
  fill(): void {
    this.rec('fill', [])
    this.useFill()
  }
  stroke(): void {
    this.rec('stroke', [])
    this.useStroke()
  }
  clip(): void {
    this.rec('clip', [])
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.rec('fillRect', [x, y, w, h])
    this.useFill()
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    this.rec('strokeRect', [x, y, w, h])
    this.useStroke()
  }
  clearRect(x: number, y: number, w: number, h: number): void {
    this.rec('clearRect', [x, y, w, h])
  }
  fillText(text: string, x: number, y: number, maxWidth?: number): void {
    this.rec('fillText', [text, x, y, maxWidth])
    if (typeof text !== 'string') this.violations.push(`fillText non-string: ${String(text)}`)
    this.useFill()
    const fill = this.state.fillStyle
    this.texts.push({ text, x, y, fillStyle: typeof fill === 'string' ? fill : 'gradient', font: this.state.font })
  }
  strokeText(text: string, x: number, y: number, maxWidth?: number): void {
    this.rec('strokeText', [text, x, y, maxWidth])
    this.useStroke()
    this.texts.push({ text, x, y, fillStyle: 'stroke', font: this.state.font })
  }
  measureText(text: string): TextMetrics {
    this.rec('measureText', [text])
    const m = /(\d+(?:\.\d+)?)px/.exec(this.state.font)
    const size = m ? Number(m[1]) : 10
    return { width: text.length * size * 0.6 } as TextMetrics
  }
  setLineDash(segments: number[]): void {
    this.rec('setLineDash', [segments])
    if (!segments.every((s) => Number.isFinite(s) && s >= 0)) {
      this.violations.push(`setLineDash ignored: ${JSON.stringify(segments)}`)
      return
    }
    this.state.lineDash = segments.length % 2 === 1 ? [...segments, ...segments] : [...segments]
  }
  getLineDash(): number[] {
    return [...this.state.lineDash]
  }
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): RecordingGradient {
    this.rec('createLinearGradient', [x0, y0, x1, y1])
    return new RecordingGradient(this)
  }
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): RecordingGradient {
    this.rec('createRadialGradient', [x0, y0, r0, x1, y1, r1])
    if (r0 < 0 || r1 < 0) throw new RangeError('createRadialGradient negative radius')
    return new RecordingGradient(this)
  }

  /** The same object, typed as the DOM interface the skin expects. */
  asContext(): CanvasRenderingContext2D {
    return this as unknown as CanvasRenderingContext2D
  }

  // --- internals ------------------------------------------------------------
  private rec(op: string, args: unknown[]): void {
    this.calls.push({ op, args })
    args.forEach((a, i) => {
      if (typeof a === 'number' && !Number.isFinite(a)) this.violations.push(`${op} arg ${i} not finite: ${a}`)
      if (Array.isArray(a)) {
        a.forEach((v) => {
          if (typeof v === 'number' && !Number.isFinite(v)) this.violations.push(`${op} array arg not finite: ${v}`)
        })
      }
    })
  }

  private checkNumber(name: string, v: number): void {
    if (!Number.isFinite(v)) this.violations.push(`${name} not finite: ${v}`)
  }

  private setStyle(key: 'fillStyle' | 'strokeStyle', v: string | RecordingGradient): void {
    if (typeof v === 'string' && !isValidColour(v)) {
      this.violations.push(`${key} invalid colour ignored: ${v}`)
      return
    }
    this.state[key] = v
  }

  private useFill(): void {
    const f = this.state.fillStyle
    this.fillColours.push(typeof f === 'string' ? f : 'gradient')
  }

  private useStroke(): void {
    if (!(this.state.lineWidth > 0)) this.violations.push('stroke with non-positive lineWidth')
  }
}
