import * as THREE from "three";
import { solid } from "./contact";
import { D2R, FT2M, G, KT2MS } from "./aircraft";
import { airDensity, isOverWater } from "./physics";
import type { FDRFrame, TerrainType } from "./types";

const dt = 1 / 60;
const attitude = (f: FDRFrame) => new THREE.Quaternion().setFromEuler(
  new THREE.Euler(f.pitch * D2R, -f.hdg * D2R, -f.roll * D2R, "YXZ"));
const origin = (f: FDRFrame) => new THREE.Vector3(f.x, f.alt * FT2M, -f.y);

export interface Pose {
  position: THREE.Vector3;
  rotation: THREE.Quaternion;
}

// Independent rigid bodies. Size is an aircraft-local bounding box, mass is in kg.
// Cache only the last integration step. A backward seek repeats the same fixed steps.
export function trajectory(frame: FDRFrame, previous: FDRFrame | undefined,
  center: THREE.Vector3, size: THREE.Vector3, mass: number, ground: number,
  terrain: TerrainType, index: number, onContact?: (time: number, at: THREE.Vector3, speed: number) => void) {
  const q0 = attitude(frame);
  const arm = center.clone().applyQuaternion(q0);
  const p0 = origin(frame).add(arm);
  const yaw = frame.hdg * D2R;
  const v0 = new THREE.Vector3(Math.sin(yaw) * frame.gs * KT2MS,
    frame.vs * FT2M / 60, -Math.cos(yaw) * frame.gs * KT2MS);
  const w0 = new THREE.Vector3();
  if (previous && frame.t > previous.t) {
    const elapsed = frame.t - previous.t;
    const track = origin(frame).sub(origin(previous)).divideScalar(elapsed);
    // Avoid interpreting positional discontinuities in imported data as impulses.
    if (track.distanceTo(v0) < 40) v0.copy(track);
    const delta = q0.clone().multiply(attitude(previous).invert());
    const sign = delta.w < 0 ? -1 : 1;
    w0.set(delta.x, delta.y, delta.z).multiplyScalar(2 * sign / elapsed).clampLength(0, 4);
    v0.add(w0.clone().cross(arm));
  }
  // Small deterministic initial tumble from asymmetric separation.
  const spin = Math.min(2, 6 / Math.sqrt(size.length()));
  w0.addScaledVector(new THREE.Vector3(Math.sin(index * 7 + 1), .4 * Math.cos(index),
    Math.cos(index * 3 + 1)).normalize(), spin);
  const p = p0.clone(), q = q0.clone(), v = v0.clone(), w = w0.clone();
  const local = new THREE.Vector3(), axes = new THREE.Vector3(), rot = new THREE.Quaternion();
  const area = new THREE.Vector3(size.y * size.z, size.x * size.z, size.x * size.y);
  let tick = 0, settled = false, submerged = false, touched = false;
  function advance() {
    const speed = v.length();
    local.copy(v).applyQuaternion(rot.copy(q).invert());
    // Projected area changes with attitude. Implicit drag prevents velocity reversal.
    const projected = (Math.abs(local.x)*area.x + Math.abs(local.y)*area.y +
      Math.abs(local.z)*area.z) / Math.max(.01, speed);
    const drag = .5 * airDensity(p.y) * .85 * projected * speed / mass;
    v.multiplyScalar(1 / (1 + dt * drag));
    v.y -= G * dt;
    p.addScaledVector(v, dt);
    w.multiplyScalar(Math.exp(-dt * (.018 + .15 * drag)));
    const rate = w.length();
    if (rate > 1e-6) q.premultiply(rot.setFromAxisAngle(axes.copy(w).normalize(), rate * dt)).normalize();
    local.set(0, 1, 0).applyQuaternion(rot.copy(q).invert());
    const support = .5 * (Math.abs(local.x)*size.x + Math.abs(local.y)*size.y + Math.abs(local.z)*size.z);
    if (p.y - support <= ground) {
      const water = isOverWater(p.x, -p.z, terrain);
      if (water) {
        submerged = true;
        v.multiplyScalar(Math.exp(-dt * 4));
        w.multiplyScalar(Math.exp(-dt * 3));
        if (p.y < ground - size.length()) settled = true;
        return;
      }
      p.y = ground + support;
      const impact = Math.max(0, -v.y);
      if (!touched) {
        touched = true;
        onContact?.(frame.t + (tick + 1) * dt, p, impact);
      }
      v.y = impact > 2 ? impact * .16 : 0;
      const horizontal = Math.hypot(v.x,v.z);
      const friction = Math.max(0, 1 - .52 * (impact + v.y) / Math.max(horizontal,.001));
      v.x *= friction;
      v.z *= friction;
      w.multiplyScalar(Math.exp(-.045 * impact - dt * 3));
      // Roll onto the broad face instead of stopping on an edge.
      const axis = size.x < Math.min(size.y,size.z) ? "x" : size.y < size.z ? "y" : "z";
      axes.set(0,0,0);
      axes[axis] = local[axis] < 0 ? -1 : 1;
      const correction = rot.setFromUnitVectors(axes, local);
      q.multiply(correction.slerp(identity, Math.exp(-dt * 5))).normalize();
      if (v.length() < .05 && w.length() < .01 && Math.abs(local[axis]) > .99999) settled = true;
    }
  }
  const identity = new THREE.Quaternion();
  function reset() {
    p.copy(p0); q.copy(q0); v.copy(v0); w.copy(w0);
    tick = 0; settled = submerged = touched = false;
  }
  const state = solid(p, q, v, size, mass);
  const sample = (seconds: number, pose: Pose) => {
    const target = Math.max(0, seconds / dt + 1e-8);
    if (Math.floor(target) < tick) reset();
    while (!settled && tick < Math.floor(target)) { advance(); tick++; }
    pose.position.copy(p);
    pose.rotation.copy(q);
    if (!settled) pose.position.addScaledVector(v, (target - tick) * dt);
    return !(submerged && settled);
  };
  return Object.assign(sample, { state, reset, wake() { if (!submerged) settled = false; } });
}
