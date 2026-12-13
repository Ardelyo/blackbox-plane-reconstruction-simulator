import { Quaternion, Vector3 } from "three";

export interface Solid {
  p: Vector3;
  q: Quaternion;
  v: Vector3;
  half: Vector3;
  inverseMass: number;
  axes: Vector3[];
  radius: number;
  previous: Vector3;
}

export function solid(p: Vector3, q: Quaternion, v: Vector3, size: Vector3, mass: number): Solid {
  const half = size.clone().multiplyScalar(.5);
  return { p, q, v, half, previous:p.clone(), inverseMass: mass > 0 ? 1 / mass : 0,
    axes: [new Vector3(), new Vector3(), new Vector3()], radius: half.length() };
}

export function orient(b: Solid) {
  b.axes[0].set(1,0,0).applyQuaternion(b.q);
  b.axes[1].set(0,1,0).applyQuaternion(b.q);
  b.axes[2].set(0,0,1).applyQuaternion(b.q);
}

function projection(b: Solid, axis: Vector3) {
  return Math.abs(axis.dot(b.axes[0])) * b.half.x +
    Math.abs(axis.dot(b.axes[1])) * b.half.y + Math.abs(axis.dot(b.axes[2])) * b.half.z;
}

const delta = new Vector3(), axis = new Vector3(), normal = new Vector3(), relative = new Vector3();
const up = new Vector3(0,1,0);
const shift = new Vector3(), entryNormal = new Vector3();
export function aboveGround(body: Solid, ground: number) {
  body.p.y = Math.max(body.p.y, ground + projection(body, up));
}

// Separating axis test for two oriented boxes. Test the six face normals
// and nine edge cross products, then resolve along the shallowest overlap.
export function resolve(a: Solid, b: Solid, sweep=false) {
  const inv = a.inverseMass + b.inverseMass;
  if (!inv) return false;
  const reach = a.radius+b.radius+(sweep ? a.previous.distanceTo(a.p)+b.previous.distanceTo(b.p) : 0);
  if (a.p.distanceToSquared(b.p) >= reach*reach) return false;
  // Sweep relative translation along all axes, holding rotation at the end
  // of this substep. Crossing intervals must overlap on every axis.
  if (sweep) shift.subVectors(b.p,b.previous).sub(a.p).add(a.previous);
  let enter=0, exit=1, correction=0;
  delta.subVectors(b.p,a.p);
  let depth = Infinity;
  for (let i=0; i<15; i++) {
    if (i<3) axis.copy(a.axes[i]);
    else if (i<6) axis.copy(b.axes[i-3]);
    else {
      axis.crossVectors(a.axes[Math.floor((i-6)/3)], b.axes[i%3]);
      if (axis.lengthSq()<1e-10) continue;
      axis.normalize();
    }
    const d = delta.dot(axis);
    const extent = projection(a,axis)+projection(b,axis);
    const overlap = extent-Math.abs(d);
    if (sweep) {
      const change = shift.dot(axis);
      if (Math.abs(change)<1e-8) {
        if (overlap<=0) return false;
      } else {
        const from=d-change;
        const begin=(-Math.sign(change)*extent-from)/change;
        const finish=(Math.sign(change)*extent-from)/change;
        if (begin>enter) {
          enter=begin;
          entryNormal.copy(axis).multiplyScalar(-Math.sign(change));
          correction=Math.abs(change)*(1-begin);
        }
        exit=Math.min(exit,finish);
        if(enter>exit) return false;
      }
    } else if (overlap<=0) return false;
    if (overlap<depth) {
      depth = overlap;
      normal.copy(axis).multiplyScalar(d<0 ? -1 : 1);
    }
  }
  if (sweep && enter>0) {
    normal.copy(entryNormal);
    depth=correction;
  } else if (depth<=0) return false;
  a.p.addScaledVector(normal,-(depth+.001)*a.inverseMass/inv);
  b.p.addScaledVector(normal,(depth+.001)*b.inverseMass/inv);
  const closing = relative.subVectors(b.v,a.v).dot(normal);
  if (closing<0) {
    const impulse = -1.12 * closing / inv;
    a.v.addScaledVector(normal,-impulse*a.inverseMass);
    b.v.addScaledVector(normal,impulse*b.inverseMass);
  }
  return true;
}
