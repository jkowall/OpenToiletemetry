import { Euler, Quaternion, Vector3 } from 'three'
import { noise01 } from './visual-pieces.ts'

/** A single radial shell. Four broad clods surround the centre like the
 * vertices of a tetrahedron. Their smooth overlap has neither internal faces
 * nor a preferred stacking direction. */
export function createClumpRadius(type: number, key: number) {
  const random = (i: number) => noise01(i, key)
  const rotate = new Quaternion().setFromEuler(new Euler(
    2 * Math.PI * random(300), 2 * Math.PI * random(301), 2 * Math.PI * random(302)))
  const lobes = [[1, 1, 1], [-1, -1, 1], [-1, 1, -1], [1, -1, -1]].map(([x,y,z], i) => {
    const direction = new Vector3(x, y, z).normalize().applyQuaternion(rotate)
    return { direction, height: (type === 5 ? .37 : .23) + .09 * random(317+i), broadness: 2.9 + .65 * random(327+i) }
  })
  const grain = new Vector3(.36, -.81, .46).applyQuaternion(rotate)
  const phase = 2 * Math.PI * random(360)
  function radius(x: number, y: number, z: number) {
    let sum = type === 5 ? .66 : .78
    for (const { direction, height, broadness } of lobes) {
      const cosine = x*direction.x + y*direction.y + z*direction.z
      sum += height * Math.exp(broadness * (cosine-1))
    }
    const along = x*grain.x + y*grain.y + z*grain.z
    return sum + (type === 5 ? .086 : .031) * Math.sin(4.1*along+phase) *
      Math.cos(3.7*(x*grain.z-y*grain.x)+1.2*phase)
  }
  // An affine rescale preserves the volume's smooth outline and makes its
  // two axial supports span the requested length at every seed.
  const axialScale = 2 / (radius(0,0,1) + radius(0,0,-1))
  return (x: number, y: number, z: number) => radius(x,y,z) * axialScale
}
