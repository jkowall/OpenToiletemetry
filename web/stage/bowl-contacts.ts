import { Vector2, Vector3, type MeshPhysicalMaterial } from 'three'
import type { BodyArc } from './spine.ts'

const capacity = 48

/** Soft shadows from short chords of the visible, settled spines. Evaluate
 * at existing inner-glaze vertices, so the section face receives no shadow. */
export class BowlContacts {
  readonly starts = { value: new Float32Array(capacity * 4) }
  readonly ends = { value: new Float32Array(capacity * 4) }
  readonly count = { value: 0 }
  readonly level = { value: 0 }
  readonly inner = { value: new Vector2() }
  private point = new Vector3()

  add(arc: BodyArc, radius: number, strength: number): void {
    const chords = Math.min(4, Math.max(1, Math.ceil(Math.abs(arc.turn) / .48)))
    arc.point(0, this.point)
    for (let i = 1; i <= chords && this.count.value < capacity; i++) {
      const k = this.count.value++ * 4
      this.point.toArray(this.starts.value, k)
      this.starts.value[k + 3] = radius
      arc.point(i / chords, this.point).toArray(this.ends.value, k)
      this.ends.value[k + 3] = strength
    }
  }

  shade(glaze: MeshPhysicalMaterial): void {
    glaze.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, { uContactA: this.starts, uContactB: this.ends,
        uContactCount: this.count, uGlazeInner: this.inner, uContactLevel: this.level })
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
          uniform vec4 uContactA[${capacity}],uContactB[${capacity}];
          uniform int uContactCount; uniform vec2 uGlazeInner; uniform float uContactLevel;
          varying float vContact;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vContact=0.;
          if(float(gl_VertexID)>=uGlazeInner.x && float(gl_VertexID)<uGlazeInner.y
              && position.y<uContactLevel+.2) {
            // Project both chord and receiver across the studio key light.
            const vec3 key=vec3(-.48494,.70876,.51294);
            for(int i=0; i<uContactCount; i++){
              vec3 q=position-uContactA[i].xyz, axis=uContactB[i].xyz-uContactA[i].xyz;
              vec3 across=axis-key*dot(axis,key);
              float u=clamp(dot(q,across)/max(dot(across,across),.0001),0.,1.);
              vec3 gap=axis*u-q;
              float distance2=dot(gap,gap), r=uContactA[i].w;
              float reach=3.8*r+2.;
              if(distance2>=reach*reach) continue;
              float along=max(0.,dot(gap,key));
              float lateral=max(0.,distance2-along*along);
              float penumbra=r+.65+.20*along;
              float shade=1.-smoothstep(.10*r*r,penumbra*penumbra,lateral);
              shade*=1.-smoothstep(r*r,reach*reach,distance2);
              vContact=max(vContact,shade*uContactB[i].w);
            }
            vContact*=smoothstep(-.2,.35,uContactLevel-position.y);
          }`)
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vContact;')
        .replace('#include <opaque_fragment>', 'outgoingLight*=1.-.62*vContact;\n#include <opaque_fragment>')
    }
  }
}
