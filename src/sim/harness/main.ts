/**
 * Standalone harness for the sim: plays each fixture with play/pause, a scrubber, a skin
 * picker and the render toggles. Run with: npx vite src/sim/harness
 */
import { FluidKind, type Player, type Skin } from '../../contracts/sim.ts'
import { skin as cutaway } from '../../skins/cutaway/index.ts'
import { FIXTURE_SCRIPTS, createKinematicSolver, createPlayer } from '../index.ts'

/** Placeholder skin: raw solver state as dots and lines, handy for debugging a new skin. */
const debugSkin: Skin = {
  id: 'debug',
  name: 'Debug (raw state)',
  draw(ctx, view, snap, geometry) {
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, view.width, view.height)
    const b = geometry.bounds
    const s = Math.min(view.width / (b.maxX - b.minX), view.height / (b.maxY - b.minY))
    const sx = (x: number) => (x - b.minX) * s
    const sy = (y: number) => (b.maxY - y) * s
    ctx.strokeStyle = '#333'
    ctx.beginPath()
    geometry.bowlOutline.forEach((p, i) => (i ? ctx.lineTo(sx(p.x), sy(p.y)) : ctx.moveTo(sx(p.x), sy(p.y))))
    ctx.stroke()
    ctx.strokeStyle = '#2a7ab0'
    ctx.beginPath()
    ctx.moveTo(sx(b.minX), sy(snap.bowl.waterLevel))
    ctx.lineTo(sx(b.maxX), sy(snap.bowl.waterLevel))
    ctx.stroke()
    const f = snap.fluid
    for (let i = 0; i < f.count; i++) {
      ctx.fillStyle = f.kind[i] === FluidKind.urine ? '#c9a800' : f.kind[i] === FluidKind.liquidStool ? '#7a4e2d' : '#6fb3d9'
      ctx.fillRect(sx(f.x[i]!) - 1, sy(f.y[i]!) - 1, 2, 2)
    }
    ctx.fillStyle = '#7a4e2d'
    for (const body of snap.bodies) {
      for (let i = 0; i < body.segments; i++) {
        ctx.beginPath()
        ctx.arc(sx(body.x[i]!), sy(body.y[i]!), Math.max(1, body.r[i]! * s), 0, Math.PI * 2)
        ctx.fill()
      }
    }
    ctx.fillStyle = '#999'
    for (const p of snap.paper) ctx.fillRect(sx(p.x) - 10, sy(p.y) - 2, 20, 4)
    ctx.fillStyle = '#000'
    ctx.font = '12px monospace'
    ctx.fillText(`t=${snap.t.toFixed(2)} tick=${snap.tick} particles=${f.count} bodies=${snap.bodies.length} flush=${snap.bowl.flush.toFixed(2)}`, 8, 16)
  },
}

const SKINS: Skin[] = [cutaway, debugSkin]

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id)
  if (!node) throw new Error(`harness: missing #${id}`)
  return node as T
}

const canvas = el<HTMLCanvasElement>('view')
const scriptSel = el<HTMLSelectElement>('script')
const skinSel = el<HTMLSelectElement>('skin')
const playBtn = el<HTMLButtonElement>('play')
const scrub = el<HTMLInputElement>('scrub')
const timeLabel = el<HTMLSpanElement>('time')
const hudBox = el<HTMLInputElement>('hud')
const burnBox = el<HTMLInputElement>('burn')
const exportBtn = el<HTMLButtonElement>('export')
const log = el<HTMLDivElement>('log')

FIXTURE_SCRIPTS.forEach((s, i) => scriptSel.add(new Option(`${s.sessionId} (${s.durationS.toFixed(0)} s)`, String(i))))
SKINS.forEach((s, i) => skinSel.add(new Option(s.name, String(i))))

let player: Player | null = null
let scrubbing = false
const recentFx: string[] = []

function currentSkin(): Skin {
  return SKINS[Number(skinSel.value)] ?? cutaway
}

function load(index: number): void {
  player?.destroy()
  const script = FIXTURE_SCRIPTS[index] ?? FIXTURE_SCRIPTS[0]!
  player = createPlayer(canvas, script, {
    solver: createKinematicSolver(),
    skin: currentSkin(),
    render: { hud: hudBox.checked, burnLabels: burnBox.checked },
  })
  player.onFrame((snap, fx) => {
    if (!scrubbing && player) scrub.value = String(Math.round((snap.t / player.durationS) * 1000))
    timeLabel.textContent = `${snap.t.toFixed(1)} s`
    playBtn.textContent = player?.playing ? 'Pause' : 'Play'
    for (const f of fx) recentFx.push(`${(f.tick / 120).toFixed(2)}s ${f.type} ${f.strength.toFixed(2)}`)
    if (fx.length) {
      recentFx.splice(0, Math.max(0, recentFx.length - 6))
      log.textContent = recentFx.join('   ')
    }
  })
  recentFx.length = 0
  log.textContent = ''
  player.seek(0)
}

scriptSel.addEventListener('change', () => load(Number(scriptSel.value)))
skinSel.addEventListener('change', () => player?.setSkin(currentSkin()))
playBtn.addEventListener('click', () => {
  if (!player) return
  if (player.playing) player.pause()
  else player.play()
  playBtn.textContent = player.playing ? 'Pause' : 'Play'
})
scrub.addEventListener('input', () => {
  scrubbing = true
  if (player) player.seek((Number(scrub.value) / 1000) * player.durationS)
  scrubbing = false
})
hudBox.addEventListener('change', () => player?.setOptions({ hud: hudBox.checked }))
burnBox.addEventListener('change', () => player?.setOptions({ burnLabels: burnBox.checked }))
exportBtn.addEventListener('click', () => {
  if (!player) return
  const frame = Math.round(player.time * 30)
  const snap = player.renderFrame(frame, 30)
  log.textContent = `rendered export frame ${frame} at 30 fps (tick ${snap.tick}) with burned-in labels`
})
addEventListener('resize', () => player?.setOptions({}))

load(0)
