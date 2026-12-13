import { strict as assert } from "node:assert";
import { AIRCRAFT } from "../src/aircraft";
import { SCENARIOS } from "../src/scenarios";
import { buildRecording, createInitialSimState, stepSim } from "../src/physics";

for (const scenario of SCENARIOS) {
  const rec = buildRecording(scenario.json);
  assert(rec.frames.length > 1, scenario.id);
  for (const frame of rec.frames) {
    for (const [key, value] of Object.entries(frame)) {
      if (typeof value === "number") assert(Number.isFinite(value), scenario.id + " " + key);
    }
  }
}

const aircraft = AIRCRAFT.A300;
const initial = { alt: 10, ias: 0, hdg: 0, pitch: 0, y: 80, gear: true, flaps: 15, ap: false };
const state = createInitialSimState(aircraft, initial);
const command = { column: 0, wheel: 0, pedal: 0, throttle: 0, flaps: 15, gear: true, spoilers: 0, ap: false };
let airborne = 0;
let transit = false;
for (let tick = 1; tick <= 4000; tick++) {
  const { frame } = stepSim(state, command, aircraft, 0, "airport", .02, tick / 50, () => {});
  if (tick === 1) {
    assert(frame.onGround && frame.ias === 0);
    command.throttle = 1;
  }
  if (frame.ias > 145) command.column = Math.max(0, Math.min(.75, (10 - frame.pitch) * .1));
  if (!frame.onGround && !airborne) {
    assert(frame.y > 80 && frame.y < 3200);
    airborne = tick;
    command.gear = false;
  }
  if (airborne && tick === airborne + 150) {
    assert(Math.abs((frame.gearExtension ?? 0) - .5) < .001);
    transit = true;
  }
  if (airborne && tick === airborne + 350) {
    assert(frame.alt > 30 && !frame.crashed && frame.gearExtension === 0);
    break;
  }
}
assert(airborne && transit, "Expected liftoff followed by gear retraction");
console.log("Passed all built-in recordings and A300 takeoff");

import { Quaternion, Vector3 } from "three";
import { trajectory } from "../src/separation";
import { sampleAt } from "../src/physics";

const breakup = buildRecording(SCENARIOS.find(s => s.id === "aileron-hardover")!.json);
const first = breakup.frames.find(f => f.leftWingIntact === false)!;
assert(first && sampleAt(breakup, first.t - .001).leftWingIntact);
assert.equal(sampleAt(breakup, first.t).leftWingIntact, false);
assert(first.engineDetached?.[0]);
assert(breakup.frames.some(f => f.leftWingIntact !== f.rightWingIntact &&
  f.engineDetached?.some(Boolean) && !f.engineDetached.every(Boolean)));
const normal = buildRecording(SCENARIOS.find(s => s.id === "normal-landing")!.json);
assert(normal.frames.every(f => f.leftWingIntact && f.rightWingIntact && f.tailIntact &&
  !f.engineDetached?.some(Boolean)));

const start = { ...first, alt: 300, x: 0, y: 0, gs: 80, hdg: 90, pitch: 0, roll: 0, vs: 0 };
const offset = new Vector3(5, 0, 0);
const dimensions = new Vector3(6, .5, 2);
const pose = { position: new Vector3(), rotation: new Quaternion() };
let impacts = 0;
const land = trajectory(start, undefined, offset, dimensions, 220, 0, "plains", 4, () => impacts++);
land(0, pose);
assert(pose.position.distanceTo(new Vector3(0, 91.44, 5)) < 1e-6);
land(1.125, pose);
const before = pose.position.clone();
const attitude = pose.rotation.clone();
assert(before.x > 0 && before.y < 91.44);
land(40, pose);
const rest = pose.position.clone();
assert.equal(impacts, 1);
assert(Math.abs(rest.y - .25) < .02);
land(80, pose);
assert(pose.position.distanceTo(rest) < 1e-6);
land(1.125, pose);
assert(before.distanceTo(pose.position) < 1e-6 && attitude.angleTo(pose.rotation) < 1e-6);
const sea = trajectory(start, undefined, offset, dimensions, 220, 0, "ocean", 4);
assert(!sea(40, pose) && sea(1, pose));
console.log("Passed release timing, engine side, ground contact, rewind and water tests");

import { aboveGround, orient, resolve, solid } from "../src/contact";
const fuselage = solid(new Vector3(),new Quaternion(),new Vector3(),new Vector3(4,4,20),0);
const fragment = solid(new Vector3(2.1,0,0),new Quaternion().setFromAxisAngle(new Vector3(0,0,1),.6),
  new Vector3(-12,0,0),new Vector3(2,1,4),80);
orient(fuselage);
orient(fragment);
assert(resolve(fuselage,fragment));
assert(fragment.v.x>0 && fuselage.p.length()===0);
assert(!resolve(fuselage,fragment));
aboveGround(fragment,0);
assert(fragment.p.y>.5);
const other = solid(fragment.p.clone().add(new Vector3(.3,0,0)),new Quaternion(),new Vector3(),new Vector3(1,1,1),20);
orient(other);
const momentum=fragment.v.clone().multiplyScalar(80);
assert(resolve(fragment,other));
assert(!resolve(fragment,other));
assert(momentum.distanceTo(fragment.v.clone().multiplyScalar(80).addScaledVector(other.v,20))<1e-6);
console.log("Passed rotated contact, floor, mass and momentum checks");

const wall=solid(new Vector3(),new Quaternion(),new Vector3(),new Vector3(.1,5,5),0);
const panel=solid(new Vector3(-3,0,0),new Quaternion(),new Vector3(360,0,0),new Vector3(.15,1,1),50);
orient(wall);
orient(panel);
panel.p.x=3;
assert(resolve(panel,wall,true));
assert(panel.p.x<-.125 && panel.v.x<0);
panel.previous.set(-3,6,0);
panel.p.set(3,6,0);
assert(!resolve(panel,wall,true));
console.log("Passed high-speed crossing and near-miss checks");
