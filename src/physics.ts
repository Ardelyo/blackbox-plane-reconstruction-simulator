import { AIRCRAFT, D2R, FT2M, G, KT2MS, M2FT, MS2KT, R2D } from "./aircraft";
import type {
  AircraftModel,
  FDRFrame,
  FlightJSON,
  FlightRecording,
  ScriptSegment,
} from "./types";

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const wrap360 = (d: number) => ((d % 360) + 360) % 360;
const angDiff = (a: number, b: number) => {
  let d = a - b;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
};

interface SimState {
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
  n1: number[];
  failed: boolean[];
  tailIntact: boolean;
  enginesAttached: boolean;
  fire: boolean;
  onGround: boolean;
  crashed: boolean;
  ap: boolean;
  at: boolean;
  apAlt: number; apHdg: number; apIas: number; apVs: number | null;
  apInt: number; thrInt: number;
  alphaTrim: number;
  thrTrim: number;
  stallShake: number;
}

interface Command {
  column: number; wheel: number; pedal: number; throttle: number;
  flaps: number; gear: boolean; spoilers: number; ap: boolean;
  pedalOsc?: { amp: number; period: number; t0: number };
  wheelOsc?: { amp: number; period: number; t0: number };
  columnOsc?: { amp: number; period: number; t0: number };
}

function airDensity(altM: number) {
  return 1.225 * Math.pow(1 - 2.25577e-5 * Math.max(0, altM), 4.2559);
}

function bodyFromNed(vn: number, ve: number, vd: number, phi: number, theta: number, psi: number) {
  const cp = Math.cos(phi), sp = Math.sin(phi);
  const ct = Math.cos(theta), st = Math.sin(theta);
  const cy = Math.cos(psi), sy = Math.sin(psi);
  // R^T * v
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

export function runSimulation(json: FlightJSON): FlightRecording {
  const ac: AircraftModel = AIRCRAFT[json.aircraftModel ?? "A300"];
  const init = json.initial!;
  const script = [...(json.script ?? [])].sort((a, b) => a.t - b.t);
  const duration = json.duration ?? (script.length ? script[script.length - 1].t + 60 : 120);
  const terrainElevFt = json.terrainElevation ?? 0;
  const groundM = terrainElevFt * FT2M;

  const hz = 10;
  const dt = 0.02;
  const sub = Math.round(1 / hz / dt);

  const V0 = init.ias * KT2MS;
  const rho0 = airDensity(init.alt * FT2M);
  const qbar0 = 0.5 * rho0 * V0 * V0;
  const flaps0 = init.flaps ?? 0;
  const clNeeded = (ac.mass * G) / (qbar0 * ac.wingArea);
  const FLAP_CL = 0.03; // CL per degree of flap
  const alphaTrim = (clNeeded - ac.cl0 - flaps0 * FLAP_CL) / ac.clAlpha; // rad
  const cdTrim = ac.cd0 + ac.k * clNeeded * clNeeded + flaps0 * 0.0015 + ((init.gear ?? false) ? 0.02 : 0);
  const dragTrim = cdTrim * qbar0 * ac.wingArea;
  const thrTrim = clamp(Math.sqrt(dragTrim / (ac.engines * ac.maxThrust * (rho0 / 1.225))), 0.05, 1);

  const psi0 = init.hdg * D2R;
  const theta0 = (init.pitch ?? alphaTrim * R2D) * D2R;
  // velocity along flight path with alpha => pitch - alpha = gamma
  const gamma0 = theta0 - alphaTrim;
  const st: SimState = {
    n: init.y ?? 0, e: init.x ?? 0, d: -init.alt * FT2M,
    vn: V0 * Math.cos(gamma0) * Math.cos(psi0), ve: V0 * Math.cos(gamma0) * Math.sin(psi0), vd: -V0 * Math.sin(gamma0),
    phi: (init.roll ?? 0) * D2R, theta: theta0, psi: psi0,
    p: 0, q: 0, r: 0,
    elev: 0, ail: 0, rud: 0, flaps: flaps0, spoilers: 0,
    gear: init.gear ?? false,
    n1: Array(ac.engines).fill(20 + 80 * thrTrim),
    failed: Array(ac.engines).fill(false),
    tailIntact: true, enginesAttached: true, fire: false,
    onGround: false, crashed: false,
    ap: init.ap ?? true, at: init.ap ?? true,
    apAlt: init.alt, apHdg: init.hdg, apIas: init.ias, apVs: null,
    apInt: 0, thrInt: 0,
    alphaTrim, thrTrim, stallShake: 0,
  };

  const cmd: Command = {
    column: 0, wheel: 0, pedal: 0, throttle: init.throttle ?? thrTrim,
    flaps: flaps0, gear: init.gear ?? false, spoilers: 0, ap: init.ap ?? true,
  };

  const frames: FDRFrame[] = [];
  const events: FlightRecording["events"] = [];
  const addEvent = (t: number, text: string, severity: "info" | "caution" | "warning" = "info") => {
    if (!events.some((e) => e.text === text && Math.abs(e.t - t) < 1)) events.push({ t, text, severity });
  };

  let segIdx = 0;
  let crashTime: number | undefined;
  let stickShaker = false;
  let gpws = "";
  let lastEvent: string | undefined;
  let prevStallWarn = false;
  let prevGpws = "";
  let groundSpeedAtTouch = 0;
  let engineFailEvent: boolean[] = Array(ac.engines).fill(false);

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
      for (const i of seg.engineFail) if (i < ac.engines) { st.failed[i] = true; }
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
      postCrashSteps++;
      if (postCrashSteps > 6 / dt) break;
    } else {
      // ---------- Air data ----------
      const altM = -st.d;
      const rho = airDensity(altM);
      const { u, v, w } = bodyFromNed(st.vn, st.ve, st.vd, st.phi, st.theta, st.psi);
      const V = Math.max(1, Math.hypot(u, v, w));
      const alpha = Math.atan2(w, Math.max(1, u));
      const beta = Math.asin(clamp(v / V, -1, 1));
      const qbar = 0.5 * rho * V * V;
      const iasKt = V * Math.sqrt(rho / 1.225) * MS2KT;
      const qratio = clamp(qbar / 10000, 0.02, 3);

      // ---------- Inputs ----------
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
        let vzCmd = clamp(altErr * 0.08, -8, 8); // m/s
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
      // yaw damper / turn coordination
      if (st.tailIntact) rudCmd += clamp(0.35 * beta * R2D - 0.25 * st.r * R2D, -4, 4);

      // rudder limiter (function of speed)
      const rudLimit = clamp(30 * Math.pow(135 / Math.max(iasKt, 60), 2), 4, 30);
      rudCmd = clamp(rudCmd, -rudLimit, rudLimit);

      // actuator rate limits
      const move = (cur: number, tgt: number, rate: number) => cur + clamp(tgt - cur, -rate * dt, rate * dt);
      st.elev = move(st.elev, elevCmd, 40);
      st.ail = move(st.ail, ailCmd, 60);
      st.rud = st.tailIntact ? move(st.rud, rudCmd, 60) : 0;
      st.flaps = move(st.flaps, cmd.flaps, 2.0);
      st.spoilers = move(st.spoilers, cmd.spoilers, 1.0);
      st.gear = cmd.gear;

      // engines
      let thrust = 0;
      for (let i = 0; i < ac.engines; i++) {
        if (st.failed[i] || !st.enginesAttached) {
          st.n1[i] = move(st.n1[i], 12, 12);
          if (!engineFailEvent[i] && st.failed[i]) { engineFailEvent[i] = true; addEvent(t, `ENGINE ${i + 1} FAILURE`, "warning"); }
        } else {
          const n1Cmd = 20 + 80 * clamp(thrCmd, 0, 1);
          const rate = n1Cmd > st.n1[i] ? 8 + 10 * ((st.n1[i] - 20) / 80) : 15;
          st.n1[i] = move(st.n1[i], n1Cmd, rate);
          const frac = Math.pow(clamp((st.n1[i] - 20) / 80, 0, 1), 2);
          thrust += frac * ac.maxThrust * (rho / 1.225);
        }
      }
      // asymmetric thrust yaw
      let thrustYaw = 0;
      if (ac.engines >= 2) {
        const arm = ac.span * 0.22;
        for (let i = 0; i < ac.engines; i++) {
          const side = ac.engines === 3 ? [-1, 0, 1][i] : (i < ac.engines / 2 ? -1 : 1);
          const frac = st.failed[i] || !st.enginesAttached ? 0 : Math.pow(clamp((st.n1[i] - 20) / 80, 0, 1), 2);
          thrustYaw += side * frac * ac.maxThrust * (rho / 1.225) * arm * (ac.engines === 4 && (i === 0 || i === 3) ? 1.8 : 1);
        }
      }

      // ---------- Aero ----------
      const alphaDeg = alpha * R2D;
      const alphaStall = ac.alphaStall - st.flaps * 0.08;
      let cl = ac.cl0 + ac.clAlpha * alpha + st.flaps * FLAP_CL - st.spoilers * 0.25;
      let stalled = false;
      if (alphaDeg > alphaStall) {
        stalled = true;
        const clMax = ac.cl0 + ac.clAlpha * alphaStall * D2R + st.flaps * FLAP_CL;
        cl = Math.max(clMax * 0.55, clMax - 0.06 * (alphaDeg - alphaStall));
      }
      if (alphaDeg < -10) cl = Math.max(cl, -0.8);
      const cd = ac.cd0 + ac.k * cl * cl + st.flaps * 0.0015 + (st.gear ? 0.02 : 0) + st.spoilers * 0.06 + (stalled ? 0.05 : 0) + (st.tailIntact ? 0 : 0.01) + Math.abs(beta) * 0.1;
      const L = qbar * ac.wingArea * cl;
      const Dg = qbar * ac.wingArea * cd;
      const cyb = st.tailIntact ? -1.3 : -0.5;
      const Y = qbar * ac.wingArea * (cyb * beta + 0.25 * st.rud * D2R);

      // forces body frame
      const ca = Math.cos(alpha), sa = Math.sin(alpha);
      const fx = thrust - Dg * ca + L * sa;
      const fy = Y;
      const fz = -Dg * sa - L * ca;
      const ax = fx / ac.mass, ay = fy / ac.mass, az = fz / ac.mass;

      const nz = -az / G;
      const ny = ay / G;
      const nx = ax / G;

      // moments (angular accelerations)
      const a0 = st.alphaTrim;
      const pitchStab = -3.0 * (alpha - a0) * (stalled ? 0.4 : 1) - 1.6 * st.q;
      const qdot = qratio * (ac.pitchAuthority * st.elev * D2R + pitchStab) + (stalled ? -0.3 : 0) * qratio;
      const wingDrop = stalled ? 0.6 * Math.sin(t * 2.3) * qratio : 0;
      const pdot = qratio * (ac.rollAuthority * st.ail * D2R - 2.5 * st.p + (st.tailIntact ? -1.2 : -0.4) * beta + 0.25 * st.r) + wingDrop;
      const nBeta = st.tailIntact ? 2.4 : -0.35;
      const nR = st.tailIntact ? -0.9 : -0.08;
      // right-side thrust yaws the nose LEFT (negative r)
      const rdot = qratio * (ac.yawAuthority * st.rud * D2R + nBeta * beta + nR * st.r - 0.15 * st.ail * D2R) - thrustYaw / (ac.mass * ac.span * ac.span * 0.08);

      st.p += pdot * dt; st.q += qdot * dt; st.r += rdot * dt;

      // structural: vertical stabilizer load
      if (st.tailIntact) {
        const finLoad = (Math.abs(2.4 * beta + 1.3 * st.rud * D2R) + 0.6 * Math.abs(beta)) * Math.pow(V / 128, 2);
        if (finLoad > ac.vsLimit && iasKt > 150) {
          st.tailIntact = false;
          addEvent(t, "VERTICAL STABILIZER SEPARATION", "warning");
          st.ap = false; st.at = false;
        }
      }
      if (!st.tailIntact && st.enginesAttached && Math.abs(beta * R2D) > 24 && iasKt > 150) {
        st.enginesAttached = false;
        addEvent(t, "ENGINE SEPARATION", "warning");
      }
      // overspeed structural
      if (iasKt > ac.vmo * 1.3 && st.tailIntact) {
        st.tailIntact = false; st.enginesAttached = false;
        addEvent(t, "IN-FLIGHT BREAKUP - OVERSPEED", "warning");
        st.ap = false; st.at = false;
      }

      // attitude integration
      const cp = Math.cos(st.phi), sp = Math.sin(st.phi), tt = Math.tan(st.theta), ct = Math.cos(st.theta);
      st.phi += (st.p + (st.q * sp + st.r * cp) * tt) * dt;
      st.theta += (st.q * cp - st.r * sp) * dt;
      st.psi += ((st.q * sp + st.r * cp) / Math.max(0.1, Math.abs(ct)) * Math.sign(ct || 1)) * dt;
      st.theta = clamp(st.theta, -89 * D2R, 89 * D2R);
      if (st.phi > Math.PI) st.phi -= 2 * Math.PI;
      if (st.phi < -Math.PI) st.phi += 2 * Math.PI;

      // velocity integration (NED)
      const acc = nedFromBody(ax, ay, az, st.phi, st.theta, st.psi);
      st.vn += acc.n * dt; st.ve += acc.e * dt; st.vd += (acc.d + G) * dt;
      st.n += st.vn * dt; st.e += st.ve * dt; st.d += st.vd * dt;

      // stall warning
      const stallWarn = alphaDeg > alphaStall - 3 && iasKt > 40;
      stickShaker = stallWarn;
      if (stallWarn && !prevStallWarn) addEvent(t, "STICK SHAKER / STALL WARNING", "warning");
      prevStallWarn = stallWarn;
      if (stallWarn && st.ap) { st.ap = false; st.at = false; addEvent(t, "AUTOPILOT DISCONNECT", "caution"); }

      // GPWS
      const ra = (-st.d - groundM) * M2FT;
      const vsFpm = -st.vd * M2FT * 60;
      const tti = vsFpm < 0 ? ra / (-vsFpm / 60) : 999;
      gpws = "";
      if (ra < 2500 && vsFpm < -1800) gpws = "SINK RATE";
      if (ra < 1000 && !st.gear && vsFpm < -300) gpws = "TERRAIN";
      if ((ra < 2000 && vsFpm < -3500) || (tti < 8 && ra < 2500) || (ra < 300 && !st.gear && vsFpm < -200)) gpws = "PULL UP";
      if (ra < 50) gpws = prevGpws;
      if (gpws && gpws !== prevGpws) addEvent(t, `GPWS: ${gpws}`, "warning");
      prevGpws = gpws;

      // ---------- Ground contact ----------
      if (st.onGround && -st.d > groundM + 0.5 && -st.vd > 1.5) st.onGround = false; // genuine lift-off / bounce
      if (-st.d <= groundM || st.onGround) {
        const gs = Math.hypot(st.vn, st.ve) * MS2KT;
        const softTouch = st.gear && vsFpm > -700 && Math.abs(rollDeg) < 8 && pitchDeg > -2 && pitchDeg < 13 && gs < 190 && st.tailIntact;
        if (!st.onGround) {
          if (softTouch) {
            st.onGround = true; groundSpeedAtTouch = gs;
            addEvent(t, `TOUCHDOWN ${Math.round(-vsFpm)} FPM`, "info");
          } else {
            st.crashed = true; crashTime = t;
            st.d = -groundM;
            addEvent(t, `IMPACT - ${Math.round(gs)} KTS, ${Math.round(-vsFpm)} FPM, ROLL ${Math.round(rollDeg)}°`, "warning");
            st.fire = true;
          }
        }
        if (st.onGround && !st.crashed) {
          // rollout
          st.d = -groundM; st.vd = 0;
          st.phi *= 0.9; st.p = 0;
          st.theta = Math.max(0, st.theta * 0.97); st.q = 0;
          const speed = Math.hypot(st.vn, st.ve);
          const decel = speed > 1 ? 2.2 + (st.spoilers > 0.5 ? 1.0 : 0) : 0;
          const ns = Math.max(0, speed - decel * dt);
          if (speed > 0) { st.vn *= ns / speed; st.ve *= ns / speed; }
          st.r *= 0.9; if (ns > 1) st.psi = Math.atan2(st.ve, st.vn);
          if (ns < 0.5) { st.vn = 0; st.ve = 0; }
        }
      }

      // record
      if (step % sub === 0) {
        const vsOut = st.onGround ? 0 : -st.vd * M2FT * 60;
        const f: FDRFrame = {
          t: +t.toFixed(2),
          x: st.e, y: st.n, alt: -st.d * M2FT,
          ias: iasKt, gs: Math.hypot(st.vn, st.ve) * MS2KT, vs: vsOut,
          pitch: st.theta * R2D, roll: st.phi * R2D, hdg: wrap360(st.psi * R2D),
          aoa: alphaDeg, beta: beta * R2D,
          column: st.ap ? st.elev / 25 : column, wheel: st.ap ? st.ail / 20 : wheel, pedal: st.ap ? 0 : pedal,
          elev: st.elev, ail: st.ail, rudder: st.rud, flaps: st.flaps, gear: st.gear, spoilers: st.spoilers,
          n1: st.n1.map((n) => +n.toFixed(1)),
          ff: st.n1.map((n, i) => (st.failed[i] || !st.enginesAttached ? 0 : Math.round(300 + Math.pow((n - 20) / 80, 2) * (ac.maxThrust / 25)))),
          tla: st.n1.map((n) => clamp((n - 20) / 80, 0, 1)),
          nz: st.onGround ? 1 : nz, ny, nx,
          ap: st.ap, at: st.at,
          apMode: st.ap ? "ALT HLD / HDG SEL" : "MANUAL",
          stickShaker, gpws, masterWarning: st.fire || !st.tailIntact || st.failed.some(Boolean) || st.crashed,
          tailIntact: st.tailIntact, engineFail: st.failed.map((f, i) => f || !st.enginesAttached || (st.crashed && i >= 0)),
          fire: st.fire, onGround: st.onGround, crashed: st.crashed,
          event: lastEvent,
        };
        lastEvent = undefined;
        frames.push(f);
        if (st.crashed) {
          // freeze subsequent frames
        }
        if (st.onGround && !st.crashed && Math.hypot(st.vn, st.ve) < 0.5 && groundSpeedAtTouch > 0) {
          addEvent(t, "AIRCRAFT STOPPED", "info");
          break;
        }
      }
      continue;
    }

    // post-crash frozen frames
    if (step % sub === 0 && frames.length) {
      const last = frames[frames.length - 1];
      frames.push({ ...last, t: +t.toFixed(2), ias: 0, gs: 0, vs: 0, n1: last.n1.map(() => 0), ff: last.n1.map(() => 0), nz: 0, ny: 0, nx: 0, crashed: true, fire: true, event: undefined, gpws: "" });
    }
  }

  const meta = {
    title: json.meta.title ?? "Untitled Reconstruction",
    aircraft: json.meta.aircraft ?? ac.name,
    registration: json.meta.registration ?? "N000XX",
    operator: json.meta.operator ?? "Unknown Operator",
    date: json.meta.date ?? "",
    flight: json.meta.flight ?? "",
    description: json.meta.description,
    startTimeUTC: json.meta.startTimeUTC ?? "09:15:00",
    engines: ac.engines,
  };

  events.sort((a, b) => a.t - b.t);
  return {
    meta,
    model: ac.key,
    terrain: json.terrain ?? "coastal",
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

  // pre-fill derived positions if missing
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
    const onGround = alt - terrainElevFt < 3;
    const crashed = crashedFlag || (onGround && Math.abs(lerp(num(a, "roll", 0), num(b, "roll", 0), k)) > 10) || (onGround && vsDefault < -1200);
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
      engineFail: (k < 0.5 ? a.engineFail : b.engineFail) ?? Array(engines).fill(false),
      fire: ((k < 0.5 ? a.fire : b.fire) ?? false) || !!crashed,
      onGround: onGround && !crashed,
      crashed: !!crashed,
      event: k === 0 || (j === 0 && t === t0) ? a.event : undefined,
    };
    if (a.event && Math.abs(t - a.t!) < 1 / hz / 2) events.push({ t: a.t!, text: a.event.toUpperCase(), severity: "info" });
    out.push(f);
    if (crashed) {
      // add 6s frozen
      for (let e = 1; e <= 6 * hz; e++) out.push({ ...f, t: +(t + e / hz).toFixed(2), ias: 0, gs: 0, vs: 0, n1: f.n1.map(() => 0), event: undefined });
      break;
    }
  }
  const lastRaw = raw[raw.length - 1];
  if (lastRaw.event && !events.some((e) => e.t === lastRaw.t)) events.push({ t: lastRaw.t!, text: lastRaw.event.toUpperCase(), severity: "info" });

  return {
    meta: {
      title: json.meta.title ?? "Imported FDR Data",
      aircraft: json.meta.aircraft ?? ac.name,
      registration: json.meta.registration ?? "N000XX",
      operator: json.meta.operator ?? "Unknown Operator",
      date: json.meta.date ?? "",
      flight: json.meta.flight ?? "",
      description: json.meta.description,
      startTimeUTC: json.meta.startTimeUTC ?? "00:00:00",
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
    t,
    x: l(a.x, b.x), y: l(a.y, b.y), alt: l(a.alt, b.alt), ias: l(a.ias, b.ias), gs: l(a.gs, b.gs), vs: l(a.vs, b.vs),
    pitch: l(a.pitch, b.pitch), roll: a.roll + angDiff(b.roll, a.roll) * k, hdg: wrap360(a.hdg + angDiff(b.hdg, a.hdg) * k),
    aoa: l(a.aoa, b.aoa), beta: l(a.beta, b.beta),
    column: l(a.column, b.column), wheel: l(a.wheel, b.wheel), pedal: l(a.pedal, b.pedal),
    elev: l(a.elev, b.elev), ail: l(a.ail, b.ail), rudder: l(a.rudder, b.rudder), flaps: l(a.flaps, b.flaps), spoilers: l(a.spoilers, b.spoilers),
    n1: a.n1.map((v, i) => l(v, b.n1[i] ?? v)), nz: l(a.nz, b.nz), ny: l(a.ny, b.ny), nx: l(a.nx, b.nx),
  };
}
