import { AIRCRAFT, D2R, FT2M, G, KT2MS, M2FT, MS2KT, R2D } from "./aircraft";
import type {
  AircraftModel,
  FDRFrame,
  FlightJSON,
  FlightRecording,
  LandingType,
  ScriptInitial,
  ScriptSegment,
  TerrainType,
} from "./types";

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const wrap360 = (d: number) => ((d % 360) + 360) % 360;
const angDiff = (a: number, b: number) => {
  let d = a - b;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
};

export const shoreline = (x: number) => -14000 - x + Math.sin(x / 2100) * 900 + Math.sin(x / 610) * 260;

export function isOverWater(x: number, y: number, terrain: TerrainType): boolean {
  if (terrain === "ocean") return true;
  if (terrain === "coastal") {
    if (y < shoreline(x)) return true;
    if (Math.hypot(x - 16000, y - 17000) < 4500) return true;
  }
  return false;
}

export interface SimState {
  // NED position (m)
  n: number; e: number; d: number;
  // NED velocity (m/s)
  vn: number; ve: number; vd: number;
  // attitude (rad)
  phi: number; theta: number; psi: number;
  // body rates (rad/s)
  p: number; q: number; r: number;
  // surfaces (deg)
  elev: number; ail: number; rud: number; flaps: number; spoilers: number;
  gear: boolean;
  gearExtension: number;
  n1: number[];
  failed: boolean[];
  // Piece-by-piece structural infrastructure
  tailIntact: boolean;
  rudderIntact: boolean;
  leftWingIntact: boolean;
  rightWingIntact: boolean;
  leftHStabIntact: boolean;
  rightHStabIntact: boolean;
  noseIntact: boolean;
  cockpitIntact: boolean;
  fuselageIntact: boolean;
  gearIntact: { nose: boolean; left: boolean; right: boolean };
  enginesAttached: boolean;
  engineDetached: boolean[];
  // Real-time damage aftermath & environment states
  scrapedBelly: boolean;
  scrapedEngines: boolean[];
  floatingOnWater: boolean;
  hasWaterSpray: boolean;
  fire: boolean;
  hasFireball: boolean;
  hasSparks: boolean;
  onGround: boolean;
  crashed: boolean;
  landingQuality?: LandingType;
  ap: boolean;
  at: boolean;
  apAlt: number; apHdg: number; apIas: number; apVs: number | null;
  apInt: number; thrInt: number;
  alphaTrim: number;
  thrTrim: number;
  stallShake: number;
  slideDistance?: number;
  groundSpeedAtTouch: number;
}

export interface Command {
  column: number; wheel: number; pedal: number; throttle: number;
  flaps: number; gear: boolean; spoilers: number; ap: boolean;
  pedalOsc?: { amp: number; period: number; t0: number };
  wheelOsc?: { amp: number; period: number; t0: number };
  columnOsc?: { amp: number; period: number; t0: number };
}

export function airDensity(altM: number) {
  const h = clamp(altM, -500, 25000);
  const lower = 1.225 * Math.pow(1 - 2.25577e-5 * Math.min(h, 11000), 4.2559);
  return lower * Math.exp(-Math.max(0, h - 11000) / 6342);
}

function bodyFromNed(vn: number, ve: number, vd: number, phi: number, theta: number, psi: number) {
  const cp = Math.cos(phi), sp = Math.sin(phi);
  const ct = Math.cos(theta), st = Math.sin(theta);
  const cy = Math.cos(psi), sy = Math.sin(psi);
  const u = ct * cy * vn + ct * sy * ve - st * vd;
  const v = (sp * st * cy - cp * sy) * vn + (sp * st * sy + cp * cy) * ve + sp * ct * vd;
  const w = (cp * st * cy + sp * sy) * vn + (cp * st * sy - sp * cy) * ve + cp * ct * vd;
  return { u, v, w };
}

function nedFromBody(x: number, y: number, z: number, phi: number, theta: number, psi: number) {
  const cp = Math.cos(phi), sp = Math.sin(phi);
  const ct = Math.cos(theta), st = Math.sin(theta);
  const cy = Math.cos(psi), sy = Math.sin(psi);
  const n = ct * cy * x + (sp * st * cy - cp * sy) * y + (cp * st * cy + sp * sy) * z;
  const e = ct * sy * x + (sp * st * sy + cp * cy) * y + (cp * st * sy - sp * cy) * z;
  const d = -st * x + sp * ct * y + cp * ct * z;
  return { n, e, d };
}

export function createInitialSimState(ac: AircraftModel, init: ScriptInitial, terrainElevFt = 0): SimState {
  const rho0 = airDensity(init.alt * FT2M);
  // IAS is approximated as equivalent airspeed throughout the dynamics.
  const V0 = Math.max(0, init.ias) * KT2MS * Math.sqrt(1.225 / rho0);
  const parked = init.ias === 0 && init.gear && init.alt - terrainElevFt < 30;
  // Trim at a flying speed even when the actual initial velocity is zero.
  const qbar0 = 0.5 * 1.225 * (Math.max(130, init.ias) * KT2MS) ** 2;
  const flaps0 = init.flaps ?? 0;
  const clNeeded = (ac.mass * G) / (qbar0 * ac.wingArea);
  const FLAP_CL = 0.03;
  const alphaTrim = (clNeeded - ac.cl0 - flaps0 * FLAP_CL) / ac.clAlpha;
  const cdTrim = ac.cd0 + ac.k * clNeeded * clNeeded + flaps0 * 0.0015 + ((init.gear ?? false) ? 0.02 : 0);
  const dragTrim = cdTrim * qbar0 * ac.wingArea;
  const thrTrim = parked ? 0 : clamp(Math.sqrt(dragTrim / (ac.engines * ac.maxThrust * (rho0 / 1.225))), 0.05, 1);

  const psi0 = init.hdg * D2R;
  const theta0 = (init.pitch ?? alphaTrim * R2D) * D2R;
  const gamma0 = theta0 - alphaTrim;

  return {
    n: init.y ?? 0, e: init.x ?? 0, d: parked ? -(terrainElevFt * FT2M + ac.span * 0.104) : -init.alt * FT2M,
    vn: V0 * Math.cos(gamma0) * Math.cos(psi0), ve: V0 * Math.cos(gamma0) * Math.sin(psi0), vd: -V0 * Math.sin(gamma0),
    phi: (init.roll ?? 0) * D2R, theta: theta0, psi: psi0,
    p: 0, q: 0, r: 0,
    elev: 0, ail: 0, rud: 0, flaps: flaps0, spoilers: 0,
    gear: init.gear ?? false, gearExtension: init.gear ? 1 : 0,
    n1: Array(ac.engines).fill(20 + 80 * thrTrim),
    failed: Array(ac.engines).fill(false),
    tailIntact: true,
    rudderIntact: true,
    leftWingIntact: true,
    rightWingIntact: true,
    leftHStabIntact: true,
    rightHStabIntact: true,
    noseIntact: true,
    cockpitIntact: true,
    fuselageIntact: true,
    gearIntact: { nose: true, left: true, right: true },
    enginesAttached: true,
    engineDetached: Array(ac.engines).fill(false),
    scrapedBelly: false,
    scrapedEngines: Array(ac.engines).fill(false),
    floatingOnWater: false,
    hasWaterSpray: false,
    fire: false,
    hasFireball: false,
    hasSparks: false,
    onGround: Boolean(parked),
    crashed: false,
    ap: init.ap ?? true,
    at: init.ap ?? true,
    apAlt: init.alt,
    apHdg: init.hdg,
    apIas: init.ias,
    apVs: null,
    apInt: 0,
    thrInt: 0,
    alphaTrim,
    thrTrim,
    stallShake: 0,
    groundSpeedAtTouch: 0,
  };
}

export function stallAngle(ac: AircraftModel, flaps: number) {
  return ac.alphaStall + (flaps > 5 ? 1.5 : 0);
}

export function stepSim(
  st: SimState,
  cmd: Command,
  ac: AircraftModel,
  groundM: number,
  terrain: TerrainType,
  dt: number,
  t: number,
  addEvent: (t: number, text: string, severity?: "info" | "caution" | "warning") => void,
): { frame: FDRFrame; stopped: boolean } {
  const altM = -st.d;
  const rho = airDensity(altM);
  const isWater = isOverWater(st.e, st.n, terrain);
  if (!st.crashed && !st.onGround) {
    const target = cmd.gear ? 1 : 0;
    st.gearExtension += clamp(target - st.gearExtension, -dt / 6, dt / 7);
    st.gear = st.gearExtension >= 0.99999;
  }
  const gearH = ac.span * 0.104;
  const bellyH = ac.span * 0.035;
  const hasWorkingGear = st.gear && (st.gearIntact.left || st.gearIntact.right);
  const contactAlt = groundM + (isWater ? (hasWorkingGear ? gearH * 0.4 : bellyH * 0.3) : (hasWorkingGear ? gearH : bellyH));

  let stopped = false;

  // =========================================================================
  // ---------- POST-CRASH DYNAMIC GROUND KINETIC FRICTION & SLIDE -----------
  // =========================================================================
  if (st.crashed) {
    st.onGround = true;
    st.d = -contactAlt;
    st.vd = 0;

    const speed = Math.hypot(st.vn, st.ve);
    const crashFriction = isWater ? 13.0 : 8.5; // ground/terrain friction deceleration
    const ns = Math.max(0, speed - crashFriction * dt);

    if (speed > 0) {
      st.vn = (st.vn * ns) / speed;
      st.ve = (st.ve * ns) / speed;
    }
    st.n += st.vn * dt;
    st.e += st.ve * dt;

    // Angular dynamics during crash slide (ground tumbling / rotation)
    st.psi += st.r * dt;
    st.r *= 0.94;
    st.phi *= 0.90;
    st.theta *= 0.90;

    // The low side contacts first. Secondary failures follow the distance
    // travelled under load, rather than stripping every surface at once.
    const slide = st.slideDistance = (st.slideDistance ?? 0) + ns * dt;
    if (speed > 25) {
      const leftFirst = st.phi < 0;
      st.gearIntact = { nose: false, left: false, right: false };
      st.scrapedBelly = true;
      if (slide >= (st.theta < 0 ? 0 : 7)) st.noseIntact = false;
      if (slide >= (leftFirst ? 4 : 18)) st.leftWingIntact = false;
      if (slide >= (leftFirst ? 18 : 4)) st.rightWingIntact = false;
      if (slide >= 26) st.tailIntact = st.rudderIntact = false;
      if (slide >= 34) st.leftHStabIntact = st.rightHStabIntact = false;
      if (slide >= 43 && speed > 55) st.fuselageIntact = false;
      st.engineDetached = st.engineDetached.map((lost, i) => {
        const station = 2 * i - (ac.engines - 1);
        return lost || (station === 0 ? !st.fuselageIntact :
          station < 0 ? !st.leftWingIntact : !st.rightWingIntact);
      });
    }

    st.hasSparks = speed > 2.0 && !isWater;
    st.hasWaterSpray = speed > 2.0 && isWater;

    if (ns < 0.5) {
      st.vn = 0; st.ve = 0;
      st.hasSparks = false;
      st.hasWaterSpray = false;
      stopped = true;
    }

    const f: FDRFrame = {
      t: +t.toFixed(2),
      x: st.e, y: st.n, alt: -st.d * M2FT,
      ias: Math.hypot(st.vn, st.ve) * MS2KT, gs: Math.hypot(st.vn, st.ve) * MS2KT, vs: 0,
      pitch: st.theta * R2D, roll: st.phi * R2D, hdg: wrap360(st.psi * R2D),
      aoa: 0, beta: 0,
      column: 0, wheel: 0, pedal: 0,
      elev: 0, ail: 0, rudder: 0, flaps: 0, gear: false, spoilers: 1,
      n1: st.n1.map(() => 0), ff: st.n1.map(() => 0), tla: st.n1.map(() => 0),
      nz: 1, ny: 0, nx: -crashFriction / G,
      ap: false, at: false, apMode: "CRASH IMPACT",
      stickShaker: false, gpws: "",
      masterWarning: true,
      tailIntact: st.tailIntact,
      rudderIntact: st.rudderIntact,
      leftWingIntact: st.leftWingIntact,
      rightWingIntact: st.rightWingIntact,
      leftHStabIntact: st.leftHStabIntact,
      rightHStabIntact: st.rightHStabIntact,
      noseIntact: st.noseIntact,
      cockpitIntact: st.cockpitIntact,
      fuselageIntact: st.fuselageIntact,
      gearIntact: { ...st.gearIntact },
      engineFail: Array(ac.engines).fill(true),
      engineDetached: [...st.engineDetached],
      scrapedBelly: st.scrapedBelly,
      scrapedEngines: Array(ac.engines).fill(true),
      floatingOnWater: isWater,
      hasWaterSpray: st.hasWaterSpray,
      fire: st.fire,
      hasFireball: st.hasFireball,
      hasSparks: st.hasSparks,
      onGround: true,
      crashed: true,
      landingQuality: st.landingQuality,
    };
    return { frame: f, stopped };
  }

  // =========================================================================
  // ---------- NORMAL / CONTROLLED IN-FLIGHT AERODYNAMICS -------------------
  // =========================================================================
  const { u, v, w } = bodyFromNed(st.vn, st.ve, st.vd, st.phi, st.theta, st.psi);
  const V = Math.hypot(u, v, w);
  const alpha = Math.atan2(w, Math.max(1, u));
  const beta = Math.asin(clamp(v / Math.max(V, 0.01), -1, 1));
  const qbar = 0.5 * rho * V * V;
  const iasKt = V * Math.sqrt(rho / 1.225) * MS2KT;
  const qratio = clamp(qbar / 10000, 0.02, 3);

  // ---------- Pilot / Control inputs ----------
  let column = cmd.column, wheel = cmd.wheel, pedal = cmd.pedal;
  if (cmd.pedalOsc) pedal += cmd.pedalOsc.amp * Math.tanh(3 * Math.sin((2 * Math.PI * (t - cmd.pedalOsc.t0)) / cmd.pedalOsc.period));
  if (cmd.wheelOsc) wheel += cmd.wheelOsc.amp * Math.sin((2 * Math.PI * (t - cmd.wheelOsc.t0)) / cmd.wheelOsc.period);
  if (cmd.columnOsc) column += cmd.columnOsc.amp * Math.sin((2 * Math.PI * (t - cmd.columnOsc.t0)) / cmd.columnOsc.period);
  column = clamp(column, -1, 1); wheel = clamp(wheel, -1, 1); pedal = clamp(pedal, -1, 1);

  let elevCmd = 0, ailCmd = 0, rudCmd = 0, thrCmd = cmd.throttle;
  const pitchDeg = st.theta * R2D, rollDeg = st.phi * R2D, hdgDeg = wrap360(st.psi * R2D);
  const vzUp = -st.vd;

  let vzCmdAT = 0;
  if (st.ap && !st.onGround) {
    const altErr = st.apAlt - altM * M2FT;
    let vzCmd = clamp(altErr * 0.08, -8, 8);
    if (st.apVs !== null) vzCmd = clamp((st.apVs * FT2M) / 60, -20, 20);
    vzCmdAT = vzCmd;
    const vzErr = vzCmd - vzUp;
    st.apInt = clamp(st.apInt + 0.25 * vzErr * dt, -10, 10);
    const pitchCmd = clamp(st.alphaTrim * R2D + 0.8 * vzErr + st.apInt, -12, 15);
    elevCmd = clamp(2.5 * (pitchCmd - pitchDeg) - 1.2 * st.q * R2D, -25, 25);
    const hdgErr = angDiff(st.apHdg, hdgDeg);
    const bankCmd = clamp(1.5 * hdgErr, -25, 25);
    ailCmd = clamp(1.2 * (bankCmd - rollDeg) - 0.6 * st.p * R2D, -20, 20);
  } else {
    st.apInt = 0;
    elevCmd = column * 25;
    ailCmd = wheel * 20;
    rudCmd = pedal * 30;
  }

  if (st.at && !st.onGround) {
    const spdErr = st.apIas - iasKt;
    st.thrInt = clamp(st.thrInt + 0.003 * spdErr * dt, -0.5, 0.5);
    thrCmd = clamp(st.thrTrim + 0.012 * spdErr + st.thrInt + 0.03 * vzCmdAT, 0, 1);
  } else {
    st.thrInt = 0;
  }

  if (st.tailIntact && st.rudderIntact) rudCmd += clamp(0.35 * beta * R2D - 0.25 * st.r * R2D, -4, 4);

  const rudLimit = clamp(30 * Math.pow(135 / Math.max(iasKt, 60), 2), 4, 30);
  rudCmd = clamp(rudCmd, -rudLimit, rudLimit);

  const move = (cur: number, tgt: number, rate: number) => cur + clamp(tgt - cur, -rate * dt, rate * dt);
  st.elev = (st.leftHStabIntact || st.rightHStabIntact) ? move(st.elev, elevCmd, 40) : 0;
  st.ail = (st.leftWingIntact && st.rightWingIntact) ? move(st.ail, ailCmd, 60) : 0;
  st.rud = (st.tailIntact && st.rudderIntact) ? move(st.rud, rudCmd, 60) : 0;
  st.flaps = move(st.flaps, cmd.flaps, 2.5);
  st.spoilers = move(st.spoilers, cmd.spoilers, 1.8);

  // ---------- Engines ----------
  let thrust = 0;
  for (let i = 0; i < ac.engines; i++) {
    const isDetached = st.engineDetached?.[i] || !st.enginesAttached;
    if (st.failed[i] || isDetached) {
      st.n1[i] = move(st.n1[i], isDetached ? 0 : 12, 12);
    } else {
      const n1Cmd = 20 + 80 * clamp(thrCmd, 0, 1);
      const rate = n1Cmd > st.n1[i] ? 8 + 10 * ((st.n1[i] - 20) / 80) : 15;
      st.n1[i] = move(st.n1[i], n1Cmd, rate);
      const frac = Math.pow(clamp((st.n1[i] - 20) / 80, 0, 1), 2);
      thrust += frac * ac.maxThrust * (rho / 1.225);
    }
  }

  let thrustYaw = 0;
  if (ac.engines >= 2) {
    const arm = ac.span * 0.22;
    for (let i = 0; i < ac.engines; i++) {
      const side = ac.engines === 3 ? [-1, 0, 1][i] : (i < ac.engines / 2 ? -1 : 1);
      const isDetached = st.engineDetached?.[i] || !st.enginesAttached;
      const frac = st.failed[i] || isDetached ? 0 : Math.pow(clamp((st.n1[i] - 20) / 80, 0, 1), 2);
      thrustYaw += side * frac * ac.maxThrust * (rho / 1.225) * arm * (ac.engines === 4 && (i === 0 || i === 3) ? 1.8 : 1);
    }
  }

  // ---------- Aerodynamics + Ground Effect ----------
  const alphaDeg = alpha * R2D;
  const alphaStall = stallAngle(ac, st.flaps);
  const FLAP_CL = 0.03;
  let cl = ac.cl0 + ac.clAlpha * alpha + st.flaps * FLAP_CL - st.spoilers * 0.25;
  let stalled = false;
  if (alphaDeg > alphaStall) {
    stalled = true;
    const clMax = ac.cl0 + ac.clAlpha * alphaStall * D2R + st.flaps * FLAP_CL - st.spoilers * 0.25;
    cl = Math.max(clMax * 0.55, clMax - 0.06 * (alphaDeg - alphaStall));
  }
  if (alphaDeg < -10) cl = Math.max(cl, -0.8);

  const hAGL = Math.max(0.1, altM - groundM);
  const h_span = clamp(hAGL / ac.span, 0.02, 1.0);
  if (h_span < 1.0) {
    cl *= (1 + 0.32 * Math.pow(1 - h_span, 1.2));
  }
  const aSound = 340.3 * Math.sqrt(Math.max(0.65, 1 - 2.25577e-5 * Math.max(0, altM)));
  const mach = V / aSound;
  const cdWave = mach > 0.80 ? Math.max(0, 32 * Math.pow(mach - 0.80, 4)) : 0;
  const machTuck = mach > 0.82 ? -0.85 * (mach - 0.82) * qratio : 0;
  const geInduced = h_span < 1.0 ? Math.max(0.42, (16 * h_span * h_span) / (1 + 16 * h_span * h_span)) : 1.0;
  const noseDrag = st.noseIntact ? 0 : 0.04;
  const cd = ac.cd0 + noseDrag + cdWave + ac.k * cl * cl * geInduced + st.flaps * 0.0015 + 0.02 * st.gearExtension + st.spoilers * 0.06 + 0.05 * clamp((alphaDeg - alphaStall) / 3, 0, 1) + (st.tailIntact ? 0 : 0.015) + Math.abs(beta) * 0.1;

  let wingLiftFactor = 1.0;
  if (!st.leftWingIntact) wingLiftFactor -= 0.48;
  if (!st.rightWingIntact) wingLiftFactor -= 0.48;

  const L = qbar * ac.wingArea * cl * Math.max(0.04, wingLiftFactor);
  const Dg = qbar * ac.wingArea * cd;
  const cyb = st.tailIntact ? -1.3 : -0.3;
  const Y = qbar * ac.wingArea * (cyb * beta + (st.rudderIntact ? 0.25 * st.rud * D2R : 0));

  const ca = Math.cos(alpha), sa = Math.sin(alpha);
  const fx = thrust - Dg * ca + L * sa;
  const fy = Y;
  const fz = -Dg * sa - L * ca;
  const ax = fx / ac.mass, ay = fy / ac.mass, az = fz / ac.mass;

  const nz = -az / G;
  const ny = ay / G;
  const nx = ax / G;

  const stabFactor = (st.leftHStabIntact ? 0.5 : 0) + (st.rightHStabIntact ? 0.5 : 0);
  const a0 = st.alphaTrim;
  const pitchStab = -3.0 * stabFactor * (alpha - a0) * (stalled ? 0.4 : 1) - 1.6 * st.q;
  const qdot = qratio * (ac.pitchAuthority * stabFactor * st.elev * D2R + pitchStab) + (stalled ? -0.3 : 0) * qratio + (stabFactor < 0.5 ? -1.2 * qratio : 0) + machTuck;
  const wingDrop = stalled ? 0.6 * Math.sin(t * 2.3) * qratio : 0;

  let wingAsymmetryRoll = 0;
  if (!st.leftWingIntact && st.rightWingIntact) wingAsymmetryRoll = -4.5 * qratio;
  if (!st.rightWingIntact && st.leftWingIntact) wingAsymmetryRoll = 4.5 * qratio;

  const pdot = qratio * (ac.rollAuthority * st.ail * D2R - 2.5 * st.p + (st.tailIntact ? -1.2 : -0.4) * beta + 0.25 * st.r) + wingDrop + wingAsymmetryRoll;
  const nBeta = st.tailIntact ? 2.4 : -0.35;
  const nR = st.tailIntact ? -0.9 : -0.08;
  const rdot = qratio * (ac.yawAuthority * (st.rudderIntact ? st.rud : 0) * D2R + nBeta * beta + nR * st.r - 0.15 * st.ail * D2R) - thrustYaw / (ac.mass * ac.span * ac.span * 0.08);

  const gyroYaw = (st.n1[0] / 100) * st.q * 0.08;
  const gyroPitch = -(st.n1[0] / 100) * st.r * 0.08;
  st.p += pdot * dt;
  st.q += (qdot + gyroPitch) * dt;
  st.r += (rdot + gyroYaw) * dt;

  // =========================================================================
  // ---------- PROGRESSIVE PIECE-BY-PIECE STRUCTURAL FRACTURES -------------
  // =========================================================================
  const vmo = ac.vmo;
  if (iasKt > vmo * 1.15 && st.flaps > 0) {
    st.flaps = 0;
    addEvent(t, "FLAPS STRUCTURAL FAILURE - OVERSPEED", "warning");
  }
  if (iasKt > vmo * 1.25 && st.noseIntact) {
    st.noseIntact = false;
    addEvent(t, "RADOME SHEARED OFF - HIGH DYNAMIC PRESSURE", "warning");
  }
  if (iasKt > vmo * 1.28 && (st.leftHStabIntact || st.rightHStabIntact)) {
    st.leftHStabIntact = false;
    st.rightHStabIntact = false;
    addEvent(t, "HORIZONTAL STABILIZER SEPARATION - OVERSPEED FLUTTER", "warning");
    st.ap = false; st.at = false;
  }
  if (iasKt > vmo * 1.32 && st.tailIntact) {
    st.tailIntact = false;
    st.rudderIntact = false;
    addEvent(t, "VERTICAL STABILIZER SEPARATION - OVERSPEED", "warning");
    st.ap = false; st.at = false;
  }
  if (iasKt > vmo * 1.36 && (st.leftWingIntact || st.rightWingIntact)) {
    if ((st.p <= 0 || !st.rightWingIntact) && st.leftWingIntact) {
      st.leftWingIntact = false;
      addEvent(t, "LEFT WING SPAR RUPTURE - AEROELASTIC DIVERGENCE", "warning");
    } else if (st.rightWingIntact) {
      st.rightWingIntact = false;
      addEvent(t, "RIGHT WING SPAR RUPTURE - AEROELASTIC DIVERGENCE", "warning");
    }
    st.ap = false; st.at = false;
  }
  if (iasKt > vmo * 1.45 && st.fuselageIntact) {
    st.fuselageIntact = false;
    st.cockpitIntact = false;
    // Keep integrating the centre section until actual ground contact.
    st.leftWingIntact = st.rightWingIntact = false;
    st.leftHStabIntact = st.rightHStabIntact = false;
    st.tailIntact = st.rudderIntact = st.noseIntact = false;
    st.enginesAttached = false;
    st.engineDetached.fill(true);
    addEvent(t, "IN-FLIGHT BREAKUP - AIRFRAME SEPARATION", "warning");
    st.ap = false; st.at = false;
  }

  // G-load fractures
  if ((nz > 4.2 || nz < -2.0) && iasKt > 200 && (st.leftWingIntact || st.rightWingIntact)) {
    if ((st.p < 0 || wheel < 0 || !st.rightWingIntact) && st.leftWingIntact) {
      st.leftWingIntact = false;
      addEvent(t, "LEFT WING SEPARATION - POSITIVE G STRUCTURAL OVERLOAD", "warning");
    } else if (st.rightWingIntact) {
      st.rightWingIntact = false;
      addEvent(t, "RIGHT WING SEPARATION - STRUCTURAL G OVERLOAD", "warning");
    }
    st.ap = false; st.at = false;
  }

  if (st.tailIntact) {
    const finLoad = (Math.abs(2.4 * beta + 1.3 * st.rud * D2R) + 0.6 * Math.abs(beta)) * Math.pow(V / 128, 2);
    if (finLoad > ac.vsLimit && iasKt > 140) {
      st.tailIntact = false;
      st.rudderIntact = false;
      addEvent(t, "VERTICAL STABILIZER SEPARATION - DESIGN LOAD EXCEEDED", "warning");
      st.ap = false; st.at = false;
    }
  }

  if (st.enginesAttached && Math.abs(beta * R2D) > 22 && iasKt > 140) {
    st.enginesAttached = false;
    st.engineDetached = st.engineDetached.map(() => true);
    addEvent(t, "ENGINE SEPARATION - PYLON SHEAR PIN FAILURE", "warning");
  }

  const cp = Math.cos(st.phi), sp = Math.sin(st.phi), tt = Math.tan(st.theta), ct = Math.cos(st.theta);
  st.phi += (st.p + (st.q * sp + st.r * cp) * tt) * dt;
  st.theta += (st.q * cp - st.r * sp) * dt;
  st.psi += ((st.q * sp + st.r * cp) / Math.max(0.1, Math.abs(ct)) * Math.sign(ct || 1)) * dt;
  st.theta = clamp(st.theta, -89 * D2R, 89 * D2R);
  if (st.phi > Math.PI) st.phi -= 2 * Math.PI;
  if (st.phi < -Math.PI) st.phi += 2 * Math.PI;

  const acc = nedFromBody(ax, ay, az, st.phi, st.theta, st.psi);
  st.vn += acc.n * dt; st.ve += acc.e * dt; st.vd += (acc.d + G) * dt;
  st.n += st.vn * dt; st.e += st.ve * dt; st.d += st.vd * dt;

  const stallWarn = alphaDeg > alphaStall - 2.5 && iasKt > 40;
  const stickShaker = stallWarn;
  if (stallWarn && st.ap) { st.ap = false; st.at = false; addEvent(t, "AUTOPILOT DISCONNECT", "caution"); }

  const ra = (-st.d - groundM) * M2FT;
  const vsFpm = -st.vd * M2FT * 60;
  const tti = vsFpm < 0 ? ra / (-vsFpm / 60) : 999;
  let gpws = "";
  if (ra < 2500 && vsFpm < -1800) gpws = "SINK RATE";
  if (ra < 1000 && !st.gear && vsFpm < -300) gpws = "TERRAIN";
  if ((ra < 2000 && vsFpm < -3500) || (tti < 8 && ra < 2500) || (ra < 300 && !st.gear && vsFpm < -200)) gpws = "PULL UP";

  // =========================================================================
  // ---------- GROUND/WATER CONTACT, DITCHING & CRASH LANDING PHYSICS -------
  // =========================================================================
  const sinkRateFpm = st.vd * M2FT * 60;
  const gs = Math.hypot(st.vn, st.ve) * MS2KT;

  if (st.onGround && !isWater && hasWorkingGear && acc.d + G < 0 && st.vd < 0) {
    st.onGround = false;
    st.floatingOnWater = false;
    st.hasWaterSpray = false;
  }

  if (-st.d <= contactAlt || st.onGround) {
    if (!st.onGround && !st.crashed) {
      if (isWater) {
        // Water Ditching Physics
        if (st.gear) {
          st.gearIntact = { nose: false, left: false, right: false };
          st.hasWaterSpray = true;
          if (sinkRateFpm <= 800 && gs < 180) {
            st.onGround = true; st.floatingOnWater = true; st.landingQuality = "WATER_DITCHING";
            st.scrapedBelly = true;
            addEvent(t, `WATER DITCHING ${Math.round(sinkRateFpm)} FPM - GEAR DUG IN & TRIPPED`, "warning");
          } else {
            st.crashed = true; st.landingQuality = "CATASTROPHIC_IMPACT";
            st.leftWingIntact = false; st.rightWingIntact = false;
            addEvent(t, `WATER IMPACT - EXTENDED GEAR TRIPPED AIRFRAME`, "warning");
          }
        } else {
          // Gear UP: Proper Emergency Water Ditching (Hudson River style!)
          if (sinkRateFpm <= 750 && Math.abs(rollDeg) < 14 && pitchDeg >= 1 && pitchDeg <= 14 && gs < 205) {
            st.onGround = true; st.floatingOnWater = true; st.landingQuality = "WATER_DITCHING";
            st.hasWaterSpray = true; st.hasFireball = false; st.hasSparks = false;
            st.scrapedBelly = true;
            addEvent(t, `EMERGENCY WATER DITCHING ${Math.round(sinkRateFpm)} FPM - CONTROLLED SKID (FLOATING)`, "info");
          } else if (sinkRateFpm <= 1400 && Math.abs(rollDeg) < 25) {
            st.onGround = true; st.floatingOnWater = true; st.landingQuality = "CRASH_LANDING";
            st.hasWaterSpray = true; st.hasFireball = false;
            st.engineDetached = st.engineDetached.map(() => true);
            addEvent(t, `HARD WATER DITCHING ${Math.round(sinkRateFpm)} FPM - ENGINES TORN OFF IN WATER`, "warning");
          } else {
            st.crashed = true; st.landingQuality = "CATASTROPHIC_IMPACT";
            st.leftWingIntact = false; st.rightWingIntact = false;
            addEvent(t, `CATASTROPHIC WATER IMPACT - ${Math.round(gs)} KTS, ${Math.round(sinkRateFpm)} FPM`, "warning");
          }
        }
      } else {
        // Runway / Ground Landings
        if (terrain === "mountain" && gs > 180) {
          st.crashed = true; st.fire = true; st.hasFireball = true;
          st.landingQuality = "MOUNTAIN_COLLISION";
          st.leftWingIntact = false;
          st.d = -groundM;
          addEvent(t, `MOUNTAIN RIDGE IMPACT - ${Math.round(gs)} KTS, PEAK ELEVATION ${Math.round(groundM * M2FT)} FT`, "warning");
        } else if (st.gear) {
          if (sinkRateFpm <= 450 && Math.abs(rollDeg) < 8 && pitchDeg >= -1 && pitchDeg <= 12 && gs < 200 && st.tailIntact && st.leftWingIntact && st.rightWingIntact) {
            st.onGround = true; st.groundSpeedAtTouch = gs;
            st.landingQuality = "SMOOTH";
            st.hasFireball = false; st.hasSparks = false;
            addEvent(t, `TOUCHDOWN ${Math.round(sinkRateFpm)} FPM - SMOOTH LANDING`, "info");
          } else if (sinkRateFpm <= 750 && Math.abs(rollDeg) < 12 && pitchDeg >= -2 && pitchDeg <= 14 && gs < 215 && st.tailIntact) {
            st.onGround = true; st.groundSpeedAtTouch = gs;
            st.landingQuality = "NORMAL";
            st.hasFireball = false; st.hasSparks = false;
            addEvent(t, `TOUCHDOWN ${Math.round(sinkRateFpm)} FPM - NORMAL`, "info");
          } else if (sinkRateFpm <= 1050 && Math.abs(rollDeg) < 14 && pitchDeg >= -3 && pitchDeg <= 16 && gs < 225) {
            st.onGround = true; st.groundSpeedAtTouch = gs;
            st.landingQuality = "FIRM";
            st.hasFireball = false; st.hasSparks = false;
            addEvent(t, `TOUCHDOWN ${Math.round(sinkRateFpm)} FPM - FIRM LANDING`, "caution");
          } else if (sinkRateFpm <= 1450 && Math.abs(rollDeg) < 18 && pitchDeg >= -5 && pitchDeg <= 18) {
            // HARD LANDING - GEAR DAMAGE (NO EXPLOSION!)
            st.onGround = true; st.groundSpeedAtTouch = gs;
            st.landingQuality = "HARD";
            st.hasFireball = false; st.hasSparks = true;
            if (rollDeg < -4) {
              st.gearIntact.left = false;
              st.scrapedEngines[0] = true;
              addEvent(t, `HARD LANDING ${Math.round(sinkRateFpm)} FPM - LEFT MAIN GEAR COLLAPSED`, "warning");
            } else if (rollDeg > 4) {
              st.gearIntact.right = false;
              st.scrapedEngines[Math.min(1, ac.engines - 1)] = true;
              addEvent(t, `HARD LANDING ${Math.round(sinkRateFpm)} FPM - RIGHT MAIN GEAR COLLAPSED`, "warning");
            } else {
              st.gearIntact.nose = false;
              addEvent(t, `HARD LANDING ${Math.round(sinkRateFpm)} FPM - NOSE GEAR COLLAPSED`, "warning");
            }
          } else if (sinkRateFpm <= 1850 && Math.abs(rollDeg) < 30 && pitchDeg > -12) {
            // CRASH LANDING / RUNWAY EXCURSION (SURVIVABLE, NO EXPLOSION)
            st.onGround = true; st.groundSpeedAtTouch = gs;
            st.landingQuality = "CRASH_LANDING";
            st.gearIntact.nose = false;
            st.gearIntact.left = false;
            st.gearIntact.right = false;
            st.scrapedBelly = true;
            st.scrapedEngines = Array(ac.engines).fill(true);
            st.hasFireball = false; st.hasSparks = true;
            if (Math.abs(rollDeg) > 12) {
              if (rollDeg < 0) st.leftWingIntact = false;
              else st.rightWingIntact = false;
              addEvent(t, "CRASH LANDING - WING GROUND STRIKE SEPARATION", "warning");
            }
            addEvent(t, `CRASH LANDING ${Math.round(sinkRateFpm)} FPM - RUNWAY EXCURSION (SURVIVABLE)`, "warning");
          } else {
            // CATASTROPHIC IMPACT (EXPLOSIVE DESTRUCTION)
            st.crashed = true; st.fire = true; st.hasFireball = true;
            st.landingQuality = "CATASTROPHIC_IMPACT";
            st.d = -groundM;
            addEvent(t, `CATASTROPHIC IMPACT - ${Math.round(gs)} KTS, ${Math.round(sinkRateFpm)} FPM, ROLL ${Math.round(rollDeg)}°`, "warning");
          }
        } else {
          // Gear Up Landing Case
          if (sinkRateFpm <= 850 && Math.abs(rollDeg) < 12 && pitchDeg >= -1 && pitchDeg <= 12 && gs < 195) {
            st.onGround = true; st.groundSpeedAtTouch = gs;
            st.landingQuality = "BELLY_SLIDE";
            st.scrapedBelly = true;
            st.scrapedEngines = Array(ac.engines).fill(true);
            st.hasFireball = false; st.hasSparks = true;
            addEvent(t, `CONTROLLED BELLY TOUCHDOWN ${Math.round(sinkRateFpm)} FPM - SAFE SLIDE`, "info");
          } else if (sinkRateFpm <= 1650 && Math.abs(rollDeg) < 25 && pitchDeg > -10 && gs < 210) {
            st.onGround = true; st.groundSpeedAtTouch = gs;
            st.landingQuality = "CRASH_LANDING";
            st.scrapedBelly = true;
            st.scrapedEngines = Array(ac.engines).fill(true);
            st.hasFireball = false; st.hasSparks = true;
            if (Math.abs(rollDeg) > 12) {
              if (rollDeg < 0) st.leftWingIntact = false;
              else st.rightWingIntact = false;
            }
            addEvent(t, `CRASH BELLY LANDING ${Math.round(sinkRateFpm)} FPM - METAL SCRAPING SLIDE`, "warning");
          } else {
            st.crashed = true; st.fire = true; st.hasFireball = true;
            st.landingQuality = "CATASTROPHIC_IMPACT";
            st.d = -groundM;
            addEvent(t, `IMPACT - ${Math.round(gs)} KTS, ${Math.round(sinkRateFpm)} FPM, ROLL ${Math.round(rollDeg)}°`, "warning");
          }
        }
      }
    }

    if (st.onGround && !st.crashed) {
      // Ground / Water Rollout & Deceleration Dynamics
      st.d = -contactAlt;
      st.vd = 0;

      const rollRest = (!st.gearIntact.left && st.gearIntact.right) ? -8 * D2R :
                       (st.gearIntact.left && !st.gearIntact.right) ? 8 * D2R : 0;
      st.phi = (st.phi - rollRest) * 0.85 + rollRest;
      st.p = 0;

      const pitchRest = !st.gearIntact.nose ? -3 * D2R : 0;
      if (hasWorkingGear && !isWater && column > 0 && iasKt > 65) {
        st.q = clamp(st.q, 0, 4 * D2R);
        st.theta = clamp(st.theta, pitchRest, 12 * D2R);
      } else {
        st.theta = pitchRest + Math.max(0, st.theta - pitchRest) * Math.exp(-3 * dt);
        st.q = 0;
      }

      const speed = Math.hypot(st.vn, st.ve);
      // Rolling resistance scales with the load remaining on the wheels.
      const normal = Math.max(0, G + acc.d);
      let decel = 0.022 * normal;

      if (isWater) {
        decel = 8.5 + speed * 0.06;
        st.hasWaterSpray = speed > 2.5;
        st.hasSparks = false;
      } else {
        decel += 0.36 * normal * st.spoilers;
        if (!hasWorkingGear || st.landingQuality === "BELLY_SLIDE" || st.landingQuality === "CRASH_LANDING" || st.landingQuality === "HARD") {
          decel += 3.8;
          st.hasSparks = speed > 1.5;
        }
      }

      const ns = Math.max(0, speed - decel * dt);
      if (speed > 0) { st.vn *= ns / speed; st.ve *= ns / speed; }
      st.r *= 0.88;
      if (ns > 1) st.psi = Math.atan2(st.ve, st.vn);

      if (ns < 0.5 && thrust / ac.mass <= decel) {
        st.vn = 0; st.ve = 0;
        st.hasSparks = false;
        st.hasWaterSpray = false;
        if (st.groundSpeedAtTouch > 0) {
          const stopMsg = isWater
            ? "AIRCRAFT SAFELY FLOATING ON WATER — EVACUATION SLIDES DEPLOYED"
            : st.landingQuality === "BELLY_SLIDE"
            ? "AIRCRAFT SLID TO SAFE STOP ON RUNWAY (BELLY)"
            : st.landingQuality === "HARD"
            ? "AIRCRAFT STOPPED — GEAR DAMAGE INSPECTION REQUIRED"
            : st.landingQuality === "CRASH_LANDING"
            ? "AIRCRAFT GROUND SLIDE ARRESTED — EVACUATION ORDERED"
            : "AIRCRAFT SAFELY STOPPED ON RUNWAY";
          addEvent(t, stopMsg, "info");
          st.groundSpeedAtTouch = 0;
        }
        stopped = true;
      }
    }
  }

  // Engine numbering runs from port to starboard, including a centre engine.
  for (let i = 0; i < ac.engines; i++) {
    const station = 2 * i - (ac.engines - 1);
    const offWing = station < 0 ? !st.leftWingIntact : station > 0 && !st.rightWingIntact;
    if (offWing && !st.engineDetached[i]) {
      st.engineDetached[i] = true;
      addEvent(t, "ENGINE " + (i + 1) + " SEPARATION WITH WING", "warning");
    }
  }
  if (st.engineDetached.every(Boolean)) st.enginesAttached = false;
  const vsOut = st.onGround ? 0 : -st.vd * M2FT * 60;
  const f: FDRFrame = {
    t: +t.toFixed(2),
    x: st.e, y: st.n, alt: -st.d * M2FT,
    ias: iasKt, gs: Math.hypot(st.vn, st.ve) * MS2KT, vs: vsOut,
    pitch: st.theta * R2D, roll: st.phi * R2D, hdg: wrap360(st.psi * R2D),
    aoa: alphaDeg, beta: beta * R2D,
    column: st.ap ? st.elev / 25 : column, wheel: st.ap ? st.ail / 20 : wheel, pedal: st.ap ? 0 : pedal,
    elev: st.elev, ail: st.ail, rudder: st.rud, flaps: st.flaps, gear: st.gear, gearExtension: st.gearExtension, spoilers: st.spoilers,
    n1: st.n1.map((n) => +n.toFixed(1)),
    ff: st.n1.map((n, i) => (st.failed[i] || st.engineDetached?.[i] || !st.enginesAttached ? 0 : Math.round(300 + Math.pow((n - 20) / 80, 2) * (ac.maxThrust / 25)))),
    tla: st.n1.map((n) => clamp((n - 20) / 80, 0, 1)),
    nz: st.onGround ? 1 : nz, ny, nx,
    ap: st.ap, at: st.at,
    apMode: st.ap ? "ALT HLD / HDG SEL" : "MANUAL",
    stickShaker: !st.onGround && stickShaker, gpws: st.onGround || st.crashed ? "" : gpws,
    masterWarning: st.fire || !st.tailIntact || !st.leftWingIntact || !st.rightWingIntact || !st.noseIntact || st.failed.some(Boolean) || st.crashed,
    tailIntact: st.tailIntact,
    rudderIntact: st.rudderIntact,
    leftWingIntact: st.leftWingIntact,
    rightWingIntact: st.rightWingIntact,
    leftHStabIntact: st.leftHStabIntact,
    rightHStabIntact: st.rightHStabIntact,
    noseIntact: st.noseIntact,
    cockpitIntact: st.cockpitIntact,
    fuselageIntact: st.fuselageIntact,
    gearIntact: { ...st.gearIntact },
    engineFail: st.failed.map((fail, i) => fail || st.engineDetached?.[i] || !st.enginesAttached || (st.crashed && i >= 0)),
    engineDetached: [...st.engineDetached],
    scrapedBelly: st.scrapedBelly,
    scrapedEngines: [...st.scrapedEngines],
    floatingOnWater: st.floatingOnWater,
    hasWaterSpray: st.hasWaterSpray,
    fire: st.fire,
    hasFireball: st.hasFireball,
    hasSparks: st.hasSparks,
    onGround: st.onGround,
    crashed: st.crashed,
    landingQuality: st.landingQuality,
  };

  return { frame: f, stopped };
}

export function runSimulation(json: FlightJSON): FlightRecording {
  const ac: AircraftModel = AIRCRAFT[json.aircraftModel ?? "A300"];
  const init = json.initial!;
  const script = [...(json.script ?? [])].sort((a, b) => a.t - b.t);
  const duration = json.duration ?? (script.length ? script[script.length - 1].t + 60 : 120);
  const terrain: TerrainType = json.terrain ?? "coastal";
  const terrainElevFt = json.terrainElevation ?? 0;
  const groundM = terrainElevFt * FT2M;

  const hz = 10;
  const dt = 0.02;
  const sub = Math.round(1 / hz / dt);

  const st = createInitialSimState(ac, init, terrainElevFt);

  const cmd: Command = {
    column: 0, wheel: 0, pedal: 0, throttle: init.throttle ?? st.thrTrim,
    flaps: init.flaps ?? 0, gear: init.gear ?? false, spoilers: 0, ap: init.ap ?? true,
  };

  const frames: FDRFrame[] = [];
  const events: FlightRecording["events"] = [];
  const addEvent = (t: number, text: string, severity: "info" | "caution" | "warning" = "info") => {
    if (!events.some((e) => e.text === text && Math.abs(e.t - t) < 1)) events.push({ t, text, severity });
  };

  let segIdx = 0;
  let crashTime: number | undefined;
  let lastEvent: string | undefined;

  const applySegment = (seg: ScriptSegment, t: number) => {
    if (seg.column !== undefined) cmd.column = seg.column;
    if (seg.wheel !== undefined) cmd.wheel = seg.wheel;
    if (seg.pedal !== undefined) cmd.pedal = seg.pedal;
    if (seg.throttle !== undefined) cmd.throttle = seg.throttle;
    if (seg.flaps !== undefined) cmd.flaps = seg.flaps;
    if (seg.gear !== undefined) cmd.gear = seg.gear;
    if (seg.spoilers !== undefined) cmd.spoilers = seg.spoilers;
    if (seg.ap !== undefined) {
      if (st.ap && !seg.ap) addEvent(t, "AUTOPILOT DISCONNECT", "caution");
      if (!st.ap && seg.ap) addEvent(t, "AUTOPILOT ENGAGED");
      cmd.ap = seg.ap; st.ap = seg.ap; st.at = seg.ap;
      if (seg.ap) { st.apAlt = -st.d * M2FT; st.apHdg = wrap360(st.psi * R2D); st.apVs = null; }
    }
    if (seg.at !== undefined) {
      if (st.at && !seg.at) addEvent(t, "AUTOTHROTTLE DISCONNECT", "caution");
      st.at = seg.at;
    }
    if (seg.apAlt !== undefined) { st.apAlt = seg.apAlt; st.apVs = null; addEvent(t, `MCP ALT SET ${seg.apAlt} FT`); }
    if (seg.apVs !== undefined) { st.apVs = seg.apVs; addEvent(t, `V/S MODE ${seg.apVs > 0 ? "+" : ""}${seg.apVs} FPM`); }
    if (seg.apHdg !== undefined) { st.apHdg = seg.apHdg; addEvent(t, `HDG SEL ${seg.apHdg}°`); }
    if (seg.apIas !== undefined) { st.apIas = seg.apIas; addEvent(t, `SPD SEL ${seg.apIas} KTS`); }
    cmd.pedalOsc = seg.pedalOsc ? { ...seg.pedalOsc, t0: seg.t } : undefined;
    cmd.wheelOsc = seg.wheelOsc ? { ...seg.wheelOsc, t0: seg.t } : undefined;
    cmd.columnOsc = seg.columnOsc ? { ...seg.columnOsc, t0: seg.t } : undefined;
    if (seg.engineFail) {
      for (const i of seg.engineFail) if (i < ac.engines) { st.failed[i] = true; addEvent(t, `ENGINE ${i + 1} FAILURE`, "warning"); }
    }
    if (seg.fire !== undefined) { st.fire = seg.fire; if (seg.fire) addEvent(t, "ENGINE FIRE WARNING", "warning"); }
    if (seg.note) { addEvent(t, seg.note.toUpperCase()); lastEvent = seg.note; }
  };

  const totalSteps = Math.ceil(duration / dt);
  let postCrashSteps = 0;

  for (let step = 0; step <= totalSteps; step++) {
    const t = step * dt;

    while (segIdx < script.length && script[segIdx].t <= t + 1e-9) {
      applySegment(script[segIdx], t);
      segIdx++;
    }

    if (st.crashed) {
      if (crashTime === undefined) crashTime = t;
      postCrashSteps++;
      // Continuous dynamic crash momentum slide across terrain!
      const { frame, stopped } = stepSim(st, cmd, ac, groundM, terrain, dt, t, addEvent);
      if (step % sub === 0) {
        frames.push(frame);
      }
      if (stopped && postCrashSteps > 4 / dt) {
        // Record 5 seconds of resting wreckage with smoke dissipating
        for (let i = 1; i <= 50; i++) {
          frames.push({ ...frame, t: +(t + i / hz).toFixed(2), vs: 0, gs: 0, ias: 0, hasSparks: false, hasWaterSpray: false });
        }
        break;
      }
      if (postCrashSteps > 18 / dt) break;
      continue;
    } else {
      const { frame, stopped } = stepSim(st, cmd, ac, groundM, terrain, dt, t, addEvent);
      if (lastEvent) { frame.event = lastEvent; lastEvent = undefined; }

      if (step % sub === 0) {
        frames.push(frame);
      }

      if (stopped && frames.length > 20) {
        for (let i = 1; i <= 20; i++) {
          frames.push({ ...frame, t: +(t + i / hz).toFixed(2), vs: 0, gs: 0, ias: 0 });
        }
        break;
      }
      continue;
    }
  }

  const meta = {
    title: json.meta?.title ?? "Untitled Reconstruction",
    aircraft: json.meta?.aircraft ?? ac.name,
    registration: json.meta?.registration ?? "N000XX",
    operator: json.meta?.operator ?? "Unknown Operator",
    date: json.meta?.date ?? "",
    flight: json.meta?.flight ?? "",
    description: json.meta?.description,
    startTimeUTC: json.meta?.startTimeUTC ?? "09:15:00",
    engines: ac.engines,
  };

  events.sort((a, b) => a.t - b.t);
  return {
    meta,
    model: ac.key,
    terrain,
    terrainElevation: terrainElevFt,
    frames,
    duration: frames.length ? frames[frames.length - 1].t : 0,
    events,
    crashTime,
    hz,
  };
}

// ---------- Mode A: raw frames -> interpolated recording ----------
export function buildFromFrames(json: FlightJSON): FlightRecording {
  const ac: AircraftModel = AIRCRAFT[json.aircraftModel ?? "A300"];
  const raw = [...(json.frames ?? [])].filter((f) => typeof f.t === "number").sort((a, b) => a.t! - b.t!);
  if (raw.length < 2) throw new Error("frames[] needs at least 2 samples with numeric 't'");
  const hz = 10;
  const terrainElevFt = json.terrainElevation ?? 0;
  const engines = ac.engines;
  const events: FlightRecording["events"] = [];
  const out: FDRFrame[] = [];

  let px = raw[0].x ?? 0, py = raw[0].y ?? 0;
  const positions: { x: number; y: number }[] = [];
  for (let i = 0; i < raw.length; i++) {
    const f = raw[i];
    if (f.x !== undefined && f.y !== undefined) { px = f.x; py = f.y; }
    else if (i > 0) {
      const prev = raw[i - 1];
      const dtS = f.t! - prev.t!;
      const gs = (f.gs ?? f.ias ?? 200) * KT2MS;
      const hdg = (f.hdg ?? 0) * D2R;
      px += gs * Math.sin(hdg) * dtS; py += gs * Math.cos(hdg) * dtS;
    }
    positions.push({ x: px, y: py });
  }

  const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
  const lerpAng = (a: number, b: number, k: number) => wrap360(a + angDiff(b, a) * k);
  const num = (f: Partial<FDRFrame>, key: keyof FDRFrame, def: number) => (typeof f[key] === "number" ? (f[key] as number) : def);

  let crashTime: number | undefined;
  const t0 = raw[0].t!, t1 = raw[raw.length - 1].t!;
  let j = 0;
  for (let t = t0; t <= t1 + 1e-6; t += 1 / hz) {
    while (j < raw.length - 2 && raw[j + 1].t! <= t) j++;
    const a = raw[j], b = raw[j + 1];
    const k = clamp((t - a.t!) / Math.max(1e-6, b.t! - a.t!), 0, 1);
    const altA = num(a, "alt", 0), altB = num(b, "alt", 0);
    const alt = lerp(altA, altB, k);
    const vsDefault = ((altB - altA) / Math.max(1e-6, b.t! - a.t!)) * 60;
    const arrN = (key: "n1" | "ff" | "tla", def: number) => {
      const aa = (a[key] as number[] | undefined) ?? Array(engines).fill(def);
      const bb = (b[key] as number[] | undefined) ?? aa;
      return Array.from({ length: engines }, (_, i) => lerp(aa[i] ?? def, bb[i] ?? aa[i] ?? def, k));
    };
    const ias = lerp(num(a, "ias", 200), num(b, "ias", 200), k);
    const crashedFlag = (k >= 1 ? b.crashed : a.crashed) ?? false;
    const onGround = alt - terrainElevFt < 4;
    const crashed = crashedFlag || (onGround && Math.abs(lerp(num(a, "roll", 0), num(b, "roll", 0), k)) > 25) || (onGround && vsDefault < -1600);
    if (crashed && crashTime === undefined) { crashTime = t; events.push({ t, text: "IMPACT", severity: "warning" }); }
    const f: FDRFrame = {
      t: +t.toFixed(2),
      x: lerp(positions[j].x, positions[j + 1].x, k), y: lerp(positions[j].y, positions[j + 1].y, k),
      alt, ias, gs: lerp(num(a, "gs", ias), num(b, "gs", ias), k),
      vs: lerp(num(a, "vs", vsDefault), num(b, "vs", vsDefault), k),
      pitch: lerp(num(a, "pitch", 0), num(b, "pitch", 0), k),
      roll: lerp(num(a, "roll", 0), num(b, "roll", 0), k),
      hdg: lerpAng(num(a, "hdg", 0), num(b, "hdg", 0), k),
      aoa: lerp(num(a, "aoa", 3), num(b, "aoa", 3), k), beta: lerp(num(a, "beta", 0), num(b, "beta", 0), k),
      column: lerp(num(a, "column", 0), num(b, "column", 0), k), wheel: lerp(num(a, "wheel", 0), num(b, "wheel", 0), k), pedal: lerp(num(a, "pedal", 0), num(b, "pedal", 0), k),
      elev: lerp(num(a, "elev", num(a, "column", 0) * 25), num(b, "elev", num(b, "column", 0) * 25), k),
      ail: lerp(num(a, "ail", num(a, "wheel", 0) * 20), num(b, "ail", num(b, "wheel", 0) * 20), k),
      rudder: lerp(num(a, "rudder", num(a, "pedal", 0) * 30), num(b, "rudder", num(b, "pedal", 0) * 30), k),
      flaps: lerp(num(a, "flaps", 0), num(b, "flaps", 0), k), gear: (k < 0.5 ? a.gear : b.gear) ?? false,
      spoilers: lerp(num(a, "spoilers", 0), num(b, "spoilers", 0), k),
      n1: arrN("n1", 80), ff: arrN("ff", 3000), tla: arrN("tla", 0.7),
      nz: lerp(num(a, "nz", 1), num(b, "nz", 1), k), ny: lerp(num(a, "ny", 0), num(b, "ny", 0), k), nx: lerp(num(a, "nx", 0), num(b, "nx", 0), k),
      ap: (k < 0.5 ? a.ap : b.ap) ?? false, at: (k < 0.5 ? a.at : b.at) ?? false,
      apMode: (k < 0.5 ? a.apMode : b.apMode) ?? "",
      stickShaker: (k < 0.5 ? a.stickShaker : b.stickShaker) ?? false,
      gpws: (k < 0.5 ? a.gpws : b.gpws) ?? "",
      masterWarning: (k < 0.5 ? a.masterWarning : b.masterWarning) ?? false,
      tailIntact: (k < 0.5 ? a.tailIntact : b.tailIntact) ?? true,
      rudderIntact: (k < 0.5 ? a.rudderIntact : b.rudderIntact) ?? true,
      leftWingIntact: (k < 0.5 ? a.leftWingIntact : b.leftWingIntact) ?? true,
      rightWingIntact: (k < 0.5 ? a.rightWingIntact : b.rightWingIntact) ?? true,
      leftHStabIntact: (k < 0.5 ? a.leftHStabIntact : b.leftHStabIntact) ?? true,
      rightHStabIntact: (k < 0.5 ? a.rightHStabIntact : b.rightHStabIntact) ?? true,
      noseIntact: (k < 0.5 ? a.noseIntact : b.noseIntact) ?? true,
      cockpitIntact: (k < 0.5 ? a : b).cockpitIntact ?? true,
      fuselageIntact: (k < 0.5 ? a : b).fuselageIntact ?? true,
      engineDetached: Array.from({length: engines}, (_, j) => (k < 0.5 ? a : b).engineDetached?.[j] === true),
      gearIntact: { nose: true, left: true, right: true, ...(k < 0.5 ? a : b).gearIntact },
      engineFail: (k < 0.5 ? a.engineFail : b.engineFail) ?? Array(engines).fill(false),
      fire: ((k < 0.5 ? a.fire : b.fire) ?? false) || !!crashed,
      hasFireball: !!crashed && vsDefault < -1600,
      hasSparks: onGround && !crashed,
      onGround: onGround && !crashed,
      crashed: !!crashed,
      event: k === 0 || (j === 0 && t === t0) ? a.event : undefined,
    };
    if (a.event && Math.abs(t - a.t!) < 1 / hz / 2) events.push({ t: a.t!, text: a.event.toUpperCase(), severity: "info" });
    out.push(f);
    if (crashed) {
      for (let e = 1; e <= 6 * hz; e++) out.push({ ...f, t: +(t + e / hz).toFixed(2), ias: 0, gs: 0, vs: 0, n1: f.n1.map(() => 0), event: undefined });
      break;
    }
  }
  const lastRaw = raw[raw.length - 1];
  if (lastRaw.event && !events.some((e) => e.t === lastRaw.t)) events.push({ t: lastRaw.t!, text: lastRaw.event.toUpperCase(), severity: "info" });

  return {
    meta: {
      title: json.meta?.title ?? "Imported FDR Data",
      aircraft: json.meta?.aircraft ?? ac.name,
      registration: json.meta?.registration ?? "N000XX",
      operator: json.meta?.operator ?? "Unknown Operator",
      date: json.meta?.date ?? "",
      flight: json.meta?.flight ?? "",
      description: json.meta?.description,
      startTimeUTC: json.meta?.startTimeUTC ?? "00:00:00",
      engines,
    },
    model: ac.key,
    terrain: json.terrain ?? "plains",
    terrainElevation: terrainElevFt,
    frames: out,
    duration: out.length ? out[out.length - 1].t : 0,
    events: events.sort((a, b) => a.t - b.t),
    crashTime,
    hz,
  };
}

export function buildRecording(json: FlightJSON): FlightRecording {
  if (json.frames && json.frames.length) return buildFromFrames(json);
  if (json.initial) return runSimulation(json);
  throw new Error("JSON must contain either 'frames' (recorded data) or 'initial' + 'script' (physics simulation).");
}

export function sampleAt(rec: FlightRecording, t: number): FDRFrame {
  const fr = rec.frames;
  if (!fr.length) throw new Error("empty");
  if (t <= fr[0].t) return fr[0];
  if (t >= fr[fr.length - 1].t) return fr[fr.length - 1];
  const idx = Math.min(fr.length - 2, Math.max(0, Math.floor((t - fr[0].t) * rec.hz)));
  let i = idx;
  while (i < fr.length - 2 && fr[i + 1].t <= t) i++;
  while (i > 0 && fr[i].t > t) i--;
  const a = fr[i], b = fr[i + 1];
  const k = clamp((t - a.t) / Math.max(1e-6, b.t - a.t), 0, 1);
  const l = (x: number, y: number) => x + (y - x) * k;
  return {
    ...(k < 0.5 ? a : b),
    // Structural state changes on the recorded sample, never halfway to it.
    tailIntact: a.tailIntact, rudderIntact: a.rudderIntact,
    leftWingIntact: a.leftWingIntact, rightWingIntact: a.rightWingIntact,
    leftHStabIntact: a.leftHStabIntact, rightHStabIntact: a.rightHStabIntact,
    noseIntact: a.noseIntact, cockpitIntact: a.cockpitIntact, fuselageIntact: a.fuselageIntact,
    gearIntact: a.gearIntact, engineDetached: a.engineDetached, engineFail: a.engineFail,
    t,
    x: l(a.x, b.x), y: l(a.y, b.y), alt: l(a.alt, b.alt), ias: l(a.ias, b.ias), gs: l(a.gs, b.gs), vs: l(a.vs, b.vs),
    pitch: l(a.pitch, b.pitch), roll: a.roll + angDiff(b.roll, a.roll) * k, hdg: wrap360(a.hdg + angDiff(b.hdg, a.hdg) * k),
    aoa: l(a.aoa, b.aoa), beta: l(a.beta, b.beta),
    column: l(a.column, b.column), wheel: l(a.wheel, b.wheel), pedal: l(a.pedal, b.pedal),
    elev: l(a.elev, b.elev), ail: l(a.ail, b.ail), rudder: l(a.rudder, b.rudder), flaps: l(a.flaps, b.flaps), spoilers: l(a.spoilers, b.spoilers),
    gearExtension: l(a.gearExtension ?? Number(a.gear), b.gearExtension ?? Number(b.gear)),
    n1: a.n1.map((v, i) => l(v, b.n1[i] ?? v)), nz: l(a.nz, b.nz), ny: l(a.ny, b.ny), nx: l(a.nx, b.nx),
  };
}
