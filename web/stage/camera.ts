import { Box3, Ray, Vector3, type Group, type Mesh, type PerspectiveCamera } from 'three'
import type { SceneGeometry } from '../../src/contracts/sim.ts'
import type { CameraPose, CameraPreset } from '../../src/contracts/stage3d.ts'
import { bowlProfile, DEPTH_SCALE, fixtureDimensions, ringAt, SEAT_RISE, type ProfileRing } from './profile.ts'

import { trapPassage } from './passage.ts'

function pose(x: number, y: number, distance: number, azimuth: number, elevation: number, fovDeg = 34): CameraPose {
  return { target: { x, y, z: 0 }, distance, azimuth, elevation, fovDeg }
}

export const cameraPresets: Record<CameraPreset, CameraPose> = {
  hero: pose(2, 4, 108, -.39, .88, 22),
  section: pose(2, 3, 101, 0, .13),
  top: pose(1, 1, 100, -Math.PI / 2, Math.PI / 2),
  low: pose(-4, 9.5, 30, .60, .22, 52),
  trap: pose(8, -10, 82, 0, 0, 17),
}

export function copyPose(p: CameraPose): CameraPose {
  return { ...p, target: { ...p.target } }
}

function ceramicVertices(group: Group, include: (point: Vector3) => void) {
  const point = new Vector3()
  for (const part of group.children) {
    if (!part.visible) continue
    const xyz = (part as Mesh).geometry.getAttribute('position')
    for (let i = 0; i < xyz.count; i++) {
      include(point.fromBufferAttribute(xyz, i).applyMatrix4(part.matrixWorld))
    }
  }
}

/** Closest camera distance that keeps the projected fixture inside a 5% border
 * around a fixed orbit pivot. Refit on input or resize, never on simulation ticks. */
export function orbitDistance(p: CameraPose, ceramics: Group, aspect: number, bottomInset = 0): number {
  const center = new Vector3().copy(p.target)
  const out = new Vector3(Math.sin(p.azimuth) * Math.cos(p.elevation), Math.sin(p.elevation),
    Math.cos(p.azimuth) * Math.cos(p.elevation))
  const right = new Vector3(Math.cos(p.azimuth), 0, -Math.sin(p.azimuth))
  const up = new Vector3().crossVectors(out, right)
  const halfHeight = .9 * Math.tan(p.fovDeg * Math.PI / 360)
  const halfWidth = halfHeight * Math.max(.01, aspect)
  const lower = halfHeight * Math.max(.1, 1 - 2 * bottomInset / .9)
  let distance = 1
  ceramicVertices(ceramics, point => {
    point.sub(center)
    const height = point.dot(up)
    const clearance = Math.max(Math.abs(point.dot(right)) / halfWidth, height / halfHeight, -height / lower)
    distance = Math.max(distance, point.dot(out) + clearance)
  })
  return distance
}

export function cameraForScene(name: CameraPreset, geometry?: SceneGeometry, aspect = 1.45, ceramics?: Group, bottomInset = 0, cut = 1): CameraPose {
  const p = copyPose(cameraPresets[name])
  if (!geometry) return p
  const rings = bowlProfile(geometry)
  const { rim, baseY, deckY, tankH, tankX, rearX } = fixtureDimensions(rings)
  if (name === 'trap') {
    // Fit both the seal and its inlet reservoir. Cropping at the resting water
    // plane bisects the load waiting to enter the passage, especially when the
    // export readout rail takes width away from the scene.
    const reservoir = ringAt(rings, 4.5, { x: 0, y: 0, r: 0 })
    let left = reservoir.x - reservoir.r, right = reservoir.x + reservoir.r
    for (const ring of trapPassage(rings[0]!).rings) {
      const radiusX = Math.abs(ring.nx) * (ring.r + .92)
      left = Math.min(left, ring.x - radiusX)
      right = Math.max(right, ring.x + radiusX)
    }
    const top = reservoir.y + 2
    const height = Math.max((top - baseY) / Math.max(.25, .945 - bottomInset),
      (right - left) / (.88 * Math.max(.01, aspect)))
    p.target = { x: (left + right) / 2, y: Math.max(top, reservoir.y + .025*height) - height / 2, z: 0 }
    p.distance = height / (2 * Math.tan(p.fovDeg * Math.PI / 360))
    return p
  }
  if (name === 'low') {
    // A sightline just below the opening, across the section towards the far wall.
    // The near-side tank is to the right of the frame, clear of the impact film.
    // The longer sightline leaves the foot below the sump while keeping the
    // water mirror visible. Only wide frames need to turn away from the tank.
    p.azimuth = .24 + .29 * Math.min(1.2, Math.max(0, aspect - 1.1))
    const eye = new Vector3(rim.x + .5 * rim.r, rim.y - .43 * rim.r, 2.4 * rim.r)
    const along = (x: number, z: number) => (eye.x - x) * Math.sin(p.azimuth) + (eye.z - z) * Math.cos(p.azimuth)
    const drain = rings[0]!
    const floor = Math.atan2(eye.y - drain.y, along(drain.x, 0))
    const seat = Math.atan2(eye.y - rim.y - SEAT_RISE - .88, along(rim.x, -DEPTH_SCALE * rim.r))
    // Project the rear seat and the section through the sump onto the vertical
    // field of view. Equal angular margins leave eight percent above and below.
    p.elevation = (floor + seat) / 2
    p.fovDeg = Math.atan(Math.tan((floor - seat) / 2) / .84) * 360 / Math.PI
    p.distance = 1.67 * rim.r
    const horizontal = p.distance * Math.cos(p.elevation)
    p.target = { x: eye.x - horizontal * Math.sin(p.azimuth), y: eye.y - p.distance * Math.sin(p.elevation),
      z: eye.z - horizontal * Math.cos(p.azimuth) }
    return p
  }
  if (name === 'hero') {
    // Look towards the cistern from the front corner. On a narrow panel this
    // puts the tank behind the far rim instead of between the lens and sump.
    const narrow = Math.max(0, Math.min(1, (1.6 - aspect) / .6))
    p.azimuth -= .24 * narrow
    p.elevation += .13 * narrow + .22 * (1 - cut)
  }
  const out = new Vector3(Math.sin(p.azimuth) * Math.cos(p.elevation), Math.sin(p.elevation),
    Math.cos(p.azimuth) * Math.cos(p.elevation))
  const right = new Vector3(Math.cos(p.azimuth), 0, -Math.sin(p.azimuth))
  const up = new Vector3().crossVectors(out, right)
  // At eye depth D a point at depth z fits when |x - centreX| <= (D - z) * kx.
  // The scene for an export ends above the space reserved for its burned captions.
  const tan = Math.tan(p.fovDeg * Math.PI / 360)
  const kTop = .9 * tan
  const kBottom = ((name === 'hero' ? .9 : .86) - 2 * Math.max(0, Math.min(.8, bottomInset))) * tan
  const kx = .9 * tan * Math.max(.01, aspect)
  let l = Infinity, r = -Infinity, b = Infinity, t = -Infinity, near = -Infinity, far = Infinity
  const v = new Vector3()
  function include(x: number, y: number, z: number) {
    v.set(x, y, z)
    const depth = v.dot(out)
    const u = v.dot(right), h = v.dot(up)
    l = Math.min(l, u - kx * depth); r = Math.max(r, u + kx * depth)
    b = Math.min(b, h - kBottom * depth); t = Math.max(t, h + kTop * depth)
    near = Math.max(near, depth); far = Math.min(far, depth)
  }
  function box(x0: number, x1: number, y0: number, y1: number, zRadius: number) {
    for (const x of [x0, x1]) for (const y of [y0, y1]) {
      include(x, y, -zRadius); include(x, y, zRadius)
    }
  }
  if (ceramics?.children.length) {
    // Use the visible fixture vertices for the tightest projected bounds. This
    // avoids framing empty corners of the cut bowl and the cistern's airspace.
    ceramicVertices(ceramics, point => include(point.x, point.y, point.z))
  } else {
    // A conservative envelope is also available before the fixture is built.
    const flange = trapPassage(rings[0]!).rings.at(-1)!
    box(-11, Math.max(rearX, flange.x + flange.r + 1.77), baseY, rim.y - 4, 10.2)
    box(rim.x - rim.r - 3.45, rearX, rim.y - 4, rim.y + 2.4, Math.max(15.2, (rim.r + 3.4) * .8))
    box(tankX - 4.83, tankX + 4.83, deckY, deckY + tankH + 1.15, 11.2)
  }
  const eyeDepth = Math.max((r - l) / (2 * kx), (t - b) / (kTop + kBottom), near + 1)
  const centreDepth = (near + far) / 2
  const sump = new Vector3(rings[0]!.x, 0, -rim.r * .24 * cut)
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
  const centreX = name === 'hero' ? clamp(sump.dot(right), r - kx * eyeDepth, l + kx * eyeDepth) : (l + r) / 2
  const centreHeight = name === 'hero'
    ? clamp(sump.dot(up), t - kTop * eyeDepth, b + kBottom * eyeDepth)
    : (b + t + (kBottom - kTop) * eyeDepth) / 2
  const target = right.multiplyScalar(centreX).addScaledVector(up, centreHeight).addScaledVector(out, centreDepth)
  p.target = { x: target.x, y: target.y, z: target.z }
  p.distance = (eyeDepth - centreDepth) * (name === 'top' ? 1.09 : 1)
  return p
}

// The complete fixture envelope also protects a panned target and a rear-facing
// camera. Back-project from outside to find the exit on the viewer's side.
export function fixtureBounds(rings: readonly ProfileRing[]): Box3 {
  const { rim, baseY, rearX, tankH, deckY } = fixtureDimensions(rings)
  const depth = Math.max(15.2, .8 * (rim.r + 3.45))
  const flange = trapPassage(rings[0]!).rings.at(-1)!
  return new Box3(new Vector3(Math.min(-11, rim.x - rim.r - 3.45), baseY, -depth),
    new Vector3(Math.max(rearX, flange.x + flange.r + 1.77), deckY + tankH + 1.15, depth)).expandByScalar(2)
}

export function guardOrbit(p: CameraPose, cut: number): CameraPose {
  if (cut <= 0) return p
  const angle = Math.atan2(Math.sin(p.azimuth), Math.cos(p.azimuth))
  const limit = 75 * Math.PI / 180
  return { ...p, azimuth: Math.max(-limit, Math.min(limit, angle)) }
}

export function guardZoom(p: CameraPose, bounds: Box3): CameraPose {
  const target = new Vector3().copy(p.target)
  const out = new Vector3(Math.sin(p.azimuth) * Math.cos(p.elevation), Math.sin(p.elevation),
    Math.cos(p.azimuth) * Math.cos(p.elevation))
  const beyond = target.distanceTo(bounds.getCenter(new Vector3())) + bounds.getSize(new Vector3()).length() + 1
  const ray = new Ray(target.clone().addScaledVector(out, beyond), out.clone().negate())
  const hit = ray.intersectBox(bounds, new Vector3())
  const clearance = Math.max(1, hit ? hit.sub(target).dot(out) + .5 : 0)
  return p.distance < clearance ? { ...p, distance: clearance } : p
}

export function placeCamera(camera: PerspectiveCamera, p: CameraPose, aspect: number): void {
  camera.aspect = aspect
  camera.fov = p.fovDeg
  const horizontal = p.distance * Math.cos(p.elevation)
  camera.position.set(
    p.target.x + horizontal * Math.sin(p.azimuth),
    p.target.y + p.distance * Math.sin(p.elevation),
    p.target.z + horizontal * Math.cos(p.azimuth),
  )
  camera.up.set(-Math.sin(p.azimuth) * Math.sin(p.elevation), Math.cos(p.elevation),
    -Math.cos(p.azimuth) * Math.sin(p.elevation))
  camera.lookAt(p.target.x, p.target.y, p.target.z)
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld()
}
