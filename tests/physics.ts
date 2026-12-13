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
