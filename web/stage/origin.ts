import * as T from 'three'
import { DEPTH_SCALE, SEAT_RISE, type ProfileRing } from './profile.ts'

/** Outlet under the extended inner lip of the seat, shared by every release. */
export function seatPort(rim: ProfileRing, x: number) {
  const radius = rim.r - 1.25
  const z = -DEPTH_SCALE * Math.sqrt(Math.max(0, radius ** 2 - (x - rim.x) ** 2))
  return { x, y: rim.y + SEAT_RISE, z }
}

// Clearance milled into the underside of the rear return. The outer crown
// stays continuous. The soft lump emerges from this recess at full width.
export function outletRecess(dx: number, dz: number, lipWeight = 1) {
  const roof = 1.65 * (1 - T.MathUtils.smoothstep(Math.hypot(dx, dz), 1.55, 3.15))
  // The rear wall shields the trailing face of the largest inclined piece.
  return roof - 1.25 * lipWeight * T.MathUtils.smoothstep(-dz, .55, 1.65)
}

export function createOrigin() {
  const face = new T.Mesh(new T.PlaneGeometry(2, 2), new T.ShaderMaterial({
    side: T.DoubleSide, transparent: true, depthWrite: false,
    vertexShader: `varying vec2 vUv;
      void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `varying vec2 vUv;
      void main(){
        float r=length(2.*vUv-1.);
        float alpha=.15*(1.-smoothstep(0.,1.,r));
        gl_FragColor=vec4(.18,.18,.17,alpha);
        #include <colorspace_fragment>
      }`,
  }))
  face.rotation.x = -Math.PI / 2
  face.name = 'Seat aperture'
  face.renderOrder = 2
  return {
    mesh: face,
    place(origin: ReturnType<typeof seatPort>, radius: number) {
      face.position.set(origin.x, origin.y + .28, origin.z)
      face.scale.set(radius * 1.2, radius * .85, 1)
      face.visible = true
    },
    dispose() { face.geometry.dispose(); face.material.dispose() },
  }
}
