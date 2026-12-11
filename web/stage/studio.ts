import * as T from 'three'

/** A studio light tent encoded directly into an equirectangular environment. */
function studioMap(): T.DataTexture {
  const w = 256
  const h = 128
  const data = new Uint16Array(w * h * 4)
  const soft = (x: number, y: number) => Math.exp(-(x ** 8) - y ** 8)
  const half = T.DataUtils.toHalfFloat
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = (x + 0.5) / w
    const v = (y + 0.5) / h
    // Warm key, cold rim strip and a long ceiling reflection. Linear HDR
    // preserves the distinction between the emitter and a white surface.
    const key = soft((u - .21) / .105, (v - .70) / .15)
    const edge = soft((u - .76) / .14, (v - .65) / .12) * .32
    const bounce = soft((u - .53) / .19, (v - .82) / .055)
    const fill = .035 + .09 * v * v
    const i = (y * w + x) * 4
    data[i] = half(fill + 2.9 * key + 1.0 * edge + 1.3 * bounce)
    data[i + 1] = half(fill + 2.6 * key + 2.5 * edge + 1.5 * bounce)
    data[i + 2] = half(fill + 2.25 * key + 2.9 * edge + 1.4 * bounce)
    data[i + 3] = half(1)
  }
  const map = new T.DataTexture(data, w, h, T.RGBAFormat, T.HalfFloatType)
  map.mapping = T.EquirectangularReflectionMapping
  map.colorSpace = T.LinearSRGBColorSpace
  map.magFilter = T.LinearFilter
  map.minFilter = T.LinearFilter
  map.needsUpdate = true
  return map
}

export function installStudio(scene: T.Scene) {
  const env = studioMap()
  scene.environment = env
  scene.environmentIntensity = .96
  scene.background = new T.Color(0x14282c)
  const key = new T.DirectionalLight(0xffedda, 2.55)
  key.position.set(-52, 76, 55)
  const edge = new T.DirectionalLight(0x9cddd5, 1.62)
  edge.position.set(55, 40, -45)
  const fill = new T.HemisphereLight(0xd7e6e9, 0x3c3933, .64)
  scene.add(key, edge, fill)

  // A broad pool of reflected light falls off into the backdrop. The foot and
  // the raised bowl cast separate analytic shadows in the same pass.
  const section = new T.Vector2()
  function setCut(amount: number) {
    const phi = amount * Math.PI / 2
    section.set(Math.sin(phi), .8 * Math.cos(phi))
  }
  setCut(1)
  const material = new T.ShaderMaterial({
    uniforms: { uSection: { value: section } },
    vertexShader: `
      varying vec2 vFloor;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.);
        vFloor = world.xz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: `
      varying vec2 vFloor;
      uniform vec2 uSection;
      void main() {
        vec2 p = vFloor - vec2(3.,0.);
        vec2 wash = (p - vec2(13., -30.)) / vec2(67., 47.);
        vec3 dye = mix(vec3(.007,.021,.025), vec3(.045,.106,.096), exp(-dot(wash,wash)));
        vec2 bounce = (p - vec2(-28.,12.)) / vec2(28.,38.);
        dye += vec3(.025,.020,.015) * exp(-dot(bounce,bounce));
        vec2 q = (p - vec2(5.4,-1.6))/vec2(24.,11.2);
        float softShadow = exp(-dot(q,q)*1.35);
        vec2 foot = (p - vec2(4.2,0.))/vec2(17.4,8.8);
        vec2 penumbra = (p - vec2(12.,-9.))/vec2(21.,12.);
        // Wide matte studio tiles give a plan view a floor datum.
        vec2 lines=abs(fract((vFloor+vec2(12.,5.))/36.+.5)-.5)*36.;
        vec2 aa=max(fwidth(vFloor),vec2(.06));
        vec2 grout=1.-smoothstep(vec2(.035),vec2(.10)+aa,lines);
        dye*=1.-.15*max(grout.x,grout.y)*smoothstep(.02,.12,min(aa.x,aa.y)/max(aa.x,aa.y));
        dye *= 1. - .32 * exp(-dot(penumbra,penumbra));
        dye *= 1. - .63 * softShadow;
        float cutDistance = p.y * uSection.x - abs(p.x-4.2) * uSection.y;
        float contact = 1.-smoothstep(-.3, 2.8, cutDistance);
        dye *= 1. - .78 * contact * exp(-pow(dot(foot,foot),2.4));
        gl_FragColor=vec4(dye,1.);
        #include <colorspace_fragment>
      }`,
  })
  const floor = new T.Mesh(new T.PlaneGeometry(2000, 2000), material)
  floor.rotation.x = -Math.PI / 2
  floor.position.y = -21.005
  scene.add(floor)
  return { floor, setCut, dispose() {
    env.dispose(); floor.geometry.dispose(); material.dispose()
  } }
}
