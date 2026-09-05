import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Line } from "@react-three/drei";
import * as THREE from "three";
import { useEffect, useMemo, useRef } from "react";
import type { AircraftModel, FDRFrame, FlightRecording, TerrainType } from "../types";
import { AIRCRAFT, D2R, FT2M } from "../aircraft";
import { sampleAt } from "../physics";

export type ViewMode = "CHASE" | "SIDE" | "TOWER" | "COCKPIT" | "ORBIT";

const FUSELAGE_LEN: Record<string, number> = { A300: 54, B737: 39, A320: 37.5, MD11: 61, B747: 70 };

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------- Aircraft builder (Modular Piece-by-Piece Architecture) ----------------
interface AircraftParts {
  group: THREE.Group;
  noseGroup: THREE.Group;
  cockpit: THREE.Mesh;
  fus: THREE.Mesh;
  windows: THREE.Group;
  tailCone: THREE.Mesh;
  wingL: THREE.Group;
  wingR: THREE.Group;
  ailL: THREE.Mesh;
  ailR: THREE.Mesh;
  flapL: THREE.Mesh;
  flapR: THREE.Mesh;
  spoilers: THREE.Mesh[];
  hStabL: THREE.Group;
  hStabR: THREE.Group;
  elevL: THREE.Mesh;
  elevR: THREE.Mesh;
  fin: THREE.Group;
  rudder: THREE.Mesh;
  gearNose: THREE.Group;
  gearLeft: THREE.Group;
  gearRight: THREE.Group;
  engines: THREE.Group[];
  spinners: THREE.Mesh[];
  flames: THREE.Mesh[];
  L: number;
}

function trapezoid(x0: number, y0Le: number, y0Te: number, x1: number, y1Le: number, y1Te: number) {
  const s = new THREE.Shape();
  s.moveTo(x0, y0Le); s.lineTo(x1, y1Le); s.lineTo(x1, y1Te); s.lineTo(x0, y0Te); s.closePath();
  return s;
}

export function buildAircraft(model: AircraftModel): AircraftParts {
  const L = FUSELAGE_LEN[model.key] ?? 45;
  const r = L * 0.052;
  const span = model.span;
  const group = new THREE.Group();
  const matFus = new THREE.MeshLambertMaterial({ color: model.livery.fuselage });
  const matTail = new THREE.MeshLambertMaterial({ color: model.livery.tail, side: THREE.DoubleSide });
  const matStripe = new THREE.MeshLambertMaterial({ color: model.livery.stripe });
  const matDark = new THREE.MeshLambertMaterial({ color: "#1a1f2a" });
  const matEng = new THREE.MeshLambertMaterial({ color: "#c9c9cf" });
  const matWing = new THREE.MeshLambertMaterial({ color: "#c2c4c9", side: THREE.DoubleSide });
  const matCtrl = new THREE.MeshLambertMaterial({ color: "#a9abb0", side: THREE.DoubleSide });

  // 1. Nose & Radome Section
  const noseGroup = new THREE.Group();
  const nose = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.18, r, L * 0.15, 20), matFus);
  nose.rotation.x = -Math.PI / 2;
  nose.position.z = -(L * 0.31 + L * 0.075);
  noseGroup.add(nose);

  const noseCap = new THREE.Mesh(new THREE.SphereGeometry(r * 0.2, 10, 10), matDark);
  noseCap.position.z = -(L * 0.31 + L * 0.15);
  noseGroup.add(noseCap);
  group.add(noseGroup);

  // 2. Cockpit Windows
  const cockpit = new THREE.Mesh(new THREE.BoxGeometry(r * 1.7, r * 0.32, r * 0.9), matDark);
  cockpit.position.set(0, r * 0.42, -(L * 0.31 + L * 0.07));
  group.add(cockpit);

  // 3. Center Fuselage
  const fus = new THREE.Mesh(new THREE.CylinderGeometry(r, r, L * 0.62, 20), matFus);
  fus.rotation.x = -Math.PI / 2;
  group.add(fus);

  // 4. Windows & Cheatline
  const windows = new THREE.Group();
  for (const sgn of [-1, 1]) {
    const win = new THREE.Mesh(new THREE.BoxGeometry(0.12, r * 0.22, L * 0.58), matDark);
    win.position.set(sgn * r * 0.98, r * 0.35, 0);
    windows.add(win);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.12, r * 0.28, L * 0.62), matStripe);
    stripe.position.set(sgn * r * 0.995, -r * 0.05, 0);
    windows.add(stripe);
  }
  group.add(windows);

  // 5. Tail Cone
  const tailCone = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.22, L * 0.26, 20), matFus);
  tailCone.rotation.x = -Math.PI / 2 - 0.1;
  tailCone.position.set(0, r * 0.28, L * 0.31 + L * 0.125);
  group.add(tailCone);

  // 6. Wings (Piece-by-piece Left and Right groups)
  const cr = L * 0.17, ct = cr * 0.3, half = span / 2;
  const sweep = Math.tan(27 * D2R) * (half - r);
  const wingFwd = -L * 0.02;
  const wingShape = trapezoid(r * 0.6, wingFwd + cr / 2, wingFwd - cr / 2, half, wingFwd + cr / 2 - sweep, wingFwd + cr / 2 - sweep - ct);
  const wingGeo = new THREE.ExtrudeGeometry(wingShape, { depth: r * 0.28, bevelEnabled: false });

  const chordAt = (x: number) => cr - ((cr - ct) * (x - r * 0.6)) / (half - r * 0.6);
  const teAt = (x: number) => -(wingFwd + cr / 2 - (sweep * (x - r * 0.6)) / (half - r * 0.6) - chordAt(x));

  const mkSurface = (x0: number, x1: number, chord: number, mat: THREE.Material) => {
    const len = x1 - x0;
    const g = new THREE.BoxGeometry(len, r * 0.12, chord);
    g.translate(0, 0, chord / 2);
    const m = new THREE.Mesh(g, mat);
    m.userData.chord = chord;
    return m;
  };

  const wingL = new THREE.Group();
  const wingR = new THREE.Group();

  // Wing panels
  const wLMesh = new THREE.Mesh(wingGeo, matWing);
  wLMesh.rotation.order = "ZYX";
  wLMesh.rotation.x = -Math.PI / 2;
  wLMesh.scale.x = -1;
  wLMesh.rotation.z = -5 * D2R;
  wLMesh.position.y = -r * 0.45;
  wingL.add(wLMesh);

  const wRMesh = new THREE.Mesh(wingGeo, matWing);
  wRMesh.rotation.order = "ZYX";
  wRMesh.rotation.x = -Math.PI / 2;
  wRMesh.scale.x = 1;
  wRMesh.rotation.z = 5 * D2R;
  wRMesh.position.y = -r * 0.45;
  wingR.add(wRMesh);

  // Winglets
  const wletL = new THREE.Mesh(new THREE.BoxGeometry(0.12, r * 0.65, cr * 0.3), matStripe);
  wletL.position.set(-half, -r * 0.45 + Math.tan(5 * D2R) * half + r * 0.3, teAt(half) - cr * 0.14);
  wingL.add(wletL);

  const wletR = new THREE.Mesh(new THREE.BoxGeometry(0.12, r * 0.65, cr * 0.3), matStripe);
  wletR.position.set(half, -r * 0.45 + Math.tan(5 * D2R) * half + r * 0.3, teAt(half) - cr * 0.14);
  wingR.add(wletR);

  // Ailerons, Flaps, Spoilers
  const ailL = mkSurface(half * 0.7, half * 0.95, cr * 0.22, matCtrl);
  const ailR = mkSurface(half * 0.7, half * 0.95, cr * 0.22, matCtrl);
  const flapL = mkSurface(r * 0.7, half * 0.62, cr * 0.28, matCtrl);
  const flapR = mkSurface(r * 0.7, half * 0.62, cr * 0.28, matCtrl);

  const placeSurfToGroup = (targetGroup: THREE.Group, m: THREE.Mesh, x0: number, x1: number, sgn: number) => {
    const xm = (x0 + x1) / 2;
    const chord = m.userData.chord as number;
    m.position.set(sgn * xm, -r * 0.45 + Math.tan(5 * D2R) * xm + r * 0.14, teAt(xm) - chord * 0.7);
    targetGroup.add(m);
  };
  placeSurfToGroup(wingR, ailR, half * 0.7, half * 0.95, 1);
  placeSurfToGroup(wingL, ailL, half * 0.7, half * 0.95, -1);
  placeSurfToGroup(wingR, flapR, r * 0.7, half * 0.62, 1);
  placeSurfToGroup(wingL, flapL, r * 0.7, half * 0.62, -1);

  const spoilers: THREE.Mesh[] = [];
  for (const sgn of [1, -1]) {
    const spW = half * 0.26;
    const spChord = cr * 0.22;
    const spX = half * 0.44;
    const spGeo = new THREE.BoxGeometry(spW, r * 0.08, spChord);
    spGeo.translate(0, 0, -spChord / 2);
    const spMesh = new THREE.Mesh(spGeo, matCtrl);
    spMesh.position.set(sgn * spX, -r * 0.45 + Math.tan(5 * D2R) * spX + r * 0.18, teAt(spX) - cr * 0.32);
    if (sgn === -1) wingL.add(spMesh);
    else wingR.add(spMesh);
    spoilers.push(spMesh);
  }

  group.add(wingL);
  group.add(wingR);

  // 7. Horizontal Stabilizers & Elevators (Left & Right separate groups)
  const hs = span * 0.19, hcr = L * 0.09, hct = hcr * 0.4, hsweep = Math.tan(30 * D2R) * hs;
  const hFwd = -(L * 0.31 + L * 0.17);
  const hShape = trapezoid(r * 0.3, hFwd + hcr / 2, hFwd - hcr / 2, hs, hFwd + hcr / 2 - hsweep, hFwd + hcr / 2 - hsweep - hct);
  const hGeo = new THREE.ExtrudeGeometry(hShape, { depth: r * 0.14, bevelEnabled: false });

  const hStabL = new THREE.Group();
  const hStabR = new THREE.Group();

  const hMeshL = new THREE.Mesh(hGeo, matWing);
  hMeshL.rotation.x = -Math.PI / 2; hMeshL.scale.x = -1; hMeshL.position.y = r * 0.45;
  hStabL.add(hMeshL);

  const hMeshR = new THREE.Mesh(hGeo, matWing);
  hMeshR.rotation.x = -Math.PI / 2; hMeshR.scale.x = 1; hMeshR.position.y = r * 0.45;
  hStabR.add(hMeshR);

  const elevL = mkSurface(r * 0.4, hs * 0.95, hcr * 0.35, matCtrl);
  const elevR = mkSurface(r * 0.4, hs * 0.95, hcr * 0.35, matCtrl);
  const xmH = (r * 0.4 + hs * 0.95) / 2;
  const fracH = (xmH - r * 0.3) / (hs - r * 0.3);
  const teZH = -(hFwd + hcr / 2 - hsweep * fracH - (hcr - (hcr - hct) * fracH));

  elevL.position.set(-xmH, r * 0.45 + r * 0.07, teZH - hcr * 0.35 * 0.7);
  hStabL.add(elevL);

  elevR.position.set(xmH, r * 0.45 + r * 0.07, teZH - hcr * 0.35 * 0.7);
  hStabR.add(elevR);

  group.add(hStabL);
  group.add(hStabR);

  // 8. Vertical Fin & Rudder (Aft tail cone placement)
  const fin = new THREE.Group();
  const fh = L * (model.key === "A300" ? 0.155 : 0.135), fcr = L * 0.16, fct = fcr * 0.45, fsweep = Math.tan(38 * D2R) * fh;
  const fRootZ = L * 0.31 + L * 0.02;
  const finShape = trapezoid(0, fRootZ, fRootZ + fcr, fh, fRootZ + fsweep, fRootZ + fsweep + fct);
  const finGeo = new THREE.ExtrudeGeometry(finShape, { depth: r * 0.16, bevelEnabled: false });
  finGeo.translate(0, 0, -r * 0.08);

  const finMesh = new THREE.Mesh(finGeo, matTail);
  finMesh.rotation.set(0, Math.PI / 2, Math.PI / 2);
  finMesh.position.set(0, r * 0.8, 0);
  fin.add(finMesh);

  const band = new THREE.Mesh(new THREE.BoxGeometry(r * 0.2, fh * 0.5, fcr * 0.25), matStripe);
  band.position.set(0, r * 0.8 + fh * 0.5, fRootZ + fsweep * 0.5 + fcr * 0.4);
  fin.add(band);

  const rudGeo = new THREE.BoxGeometry(r * 0.12, fh * 0.85, fcr * 0.3);
  rudGeo.translate(0, fh * 0.45, fcr * 0.15);
  const rudder = new THREE.Mesh(rudGeo, matCtrl);
  rudder.position.set(0, r * 0.8, fRootZ + fcr * 0.72 + fsweep * 0.35);
  fin.add(rudder);
  group.add(fin);

  // 9. Engines (Modular per-engine groups with spinners)
  const engines: THREE.Group[] = [];
  const spinners: THREE.Mesh[] = [];
  const flames: THREE.Mesh[] = [];
  const matFlame = new THREE.MeshBasicMaterial({ color: "#ff7a00", transparent: true, opacity: 0.85 });
  const er = r * 0.55, el = L * 0.11;

  const makeEngine = (x: number, y: number, z: number) => {
    const g = new THREE.Group();
    const nac = new THREE.Mesh(new THREE.CylinderGeometry(er * 0.92, er, el, 16), matEng);
    nac.rotation.x = -Math.PI / 2; g.add(nac);

    const inlet = new THREE.Mesh(new THREE.CylinderGeometry(er * 0.8, er * 0.8, 0.3, 16), matDark);
    inlet.rotation.x = -Math.PI / 2; inlet.position.z = -el / 2 - 0.1; g.add(inlet);

    const spinner = new THREE.Mesh(new THREE.ConeGeometry(er * 0.28, er * 0.5, 12), matDark);
    spinner.rotation.x = -Math.PI / 2; spinner.position.z = -el / 2 + 0.1; g.add(spinner);
    spinners.push(spinner);

    const pylon = new THREE.Mesh(new THREE.BoxGeometry(er * 0.3, er * 1.1, el * 0.6), matFus);
    pylon.position.set(0, er * 0.9, el * 0.05); g.add(pylon);

    const flame = new THREE.Mesh(new THREE.ConeGeometry(er * 0.9, el * 1.6, 10), matFlame);
    flame.rotation.x = Math.PI / 2; flame.position.z = el / 2 + el * 0.8; flame.visible = false;
    g.add(flame); flames.push(flame);

    g.position.set(x, y, z);
    group.add(g);
    engines.push(g);
  };

  const wingZAt = (x: number) => -(wingFwd + cr / 2 - (sweep * (x - r * 0.6)) / (half - r * 0.6)) - cr * 0.1;
  if (model.engineMount === "tail-tri") {
    makeEngine(half * 0.34, -r * 1.05, wingZAt(half * 0.34) - el * 0.3);
    makeEngine(-half * 0.34, -r * 1.05, wingZAt(half * 0.34) - el * 0.3);
    makeEngine(0, r * 1.6, L * 0.34);
  } else if (model.engines === 4) {
    for (const s of [-1, 1]) {
      makeEngine(s * half * 0.36, -r * 1.05, wingZAt(half * 0.36) - el * 0.3);
      makeEngine(s * half * 0.64, -r * 0.95, wingZAt(half * 0.64) - el * 0.3);
    }
  } else {
    for (const s of [-1, 1]) makeEngine(s * half * 0.36, -r * 1.05, wingZAt(half * 0.36) - el * 0.3);
  }

  // 10. Landing Gears (Nose, Left Main, Right Main independent groups)
  const wheelGeo = new THREE.CylinderGeometry(r * 0.28, r * 0.28, r * 0.3, 10);
  const strut = new THREE.CylinderGeometry(r * 0.08, r * 0.08, r * 1.3, 6);

  const createGearAssembly = (x: number, z: number) => {
    const g = new THREE.Group();
    const s = new THREE.Mesh(strut, matDark); s.position.set(x, -r * 1.4, z); g.add(s);
    const w = new THREE.Mesh(wheelGeo, matDark); w.rotation.z = Math.PI / 2; w.position.set(x, -r * 2.0, z); g.add(w);
    return g;
  };

  const gearNose = createGearAssembly(0, -(L * 0.31 + L * 0.02));
  const gearLeft = createGearAssembly(-r * 1.1, wingFwd * -1 + cr * 0.15);
  const gearRight = createGearAssembly(r * 1.1, wingFwd * -1 + cr * 0.15);

  group.add(gearNose);
  group.add(gearLeft);
  group.add(gearRight);

  return {
    group,
    noseGroup,
    cockpit,
    fus,
    windows,
    tailCone,
    wingL,
    wingR,
    ailL,
    ailR,
    flapL,
    flapR,
    spoilers,
    hStabL,
    hStabR,
    elevL,
    elevR,
    fin,
    rudder,
    gearNose,
    gearLeft,
    gearRight,
    engines,
    spinners,
    flames,
    L,
  };
}

// ---------------- Terrain textures ----------------
const WORLD = 60000;
function makeTerrainTexture(type: TerrainType, seed = 7): THREE.CanvasTexture {
  const N = 2048;
  const c = document.createElement("canvas");
  c.width = N; c.height = N;
  const ctx = c.getContext("2d")!;
  const rnd = mulberry32(seed);
  const toC = (wx: number, wy: number) => [((wx + WORLD / 2) / WORLD) * N, ((WORLD / 2 - wy) / WORLD) * N] as const;
  const mPerPx = WORLD / N;

  const drawLand = () => {
    ctx.fillStyle = "#3f8a3a"; ctx.fillRect(0, 0, N, N);
    const greens = ["#4a9a44", "#3b7f36", "#5aa04e", "#6aa356", "#8fa84a", "#a9a34c", "#7c9440", "#5f8f3c", "#c2b25a"];
    for (let i = 0; i < 2600; i++) {
      ctx.fillStyle = greens[Math.floor(rnd() * greens.length)];
      const w = 6 + rnd() * 40, h = 6 + rnd() * 40;
      ctx.fillRect(rnd() * N, rnd() * N, w, h);
    }
    ctx.strokeStyle = "#8a8a80"; ctx.lineWidth = 1.2;
    for (let i = 0; i < 40; i++) {
      ctx.beginPath();
      const v = rnd() < 0.5;
      const p = rnd() * N;
      if (v) { ctx.moveTo(p, 0); ctx.lineTo(p + (rnd() - 0.5) * 200, N); } else { ctx.moveTo(0, p); ctx.lineTo(N, p + (rnd() - 0.5) * 200); }
      ctx.stroke();
    }
    ctx.strokeStyle = "#2f5fd0"; ctx.lineWidth = 5; ctx.lineCap = "round";
    for (let i = 0; i < 5; i++) {
      ctx.beginPath();
      let x = rnd() * N, y = 0;
      ctx.moveTo(x, y);
      while (y < N) { x += (rnd() - 0.5) * 120; y += 60 + rnd() * 80; ctx.lineTo(x, y); }
      ctx.stroke();
    }
    for (let i = 0; i < 25; i++) {
      const cx = rnd() * N, cy = rnd() * N;
      for (let k = 0; k < 60; k++) {
        ctx.fillStyle = rnd() < 0.5 ? "#9a948a" : "#b8b0a2";
        ctx.fillRect(cx + (rnd() - 0.5) * 60, cy + (rnd() - 0.5) * 60, 2 + rnd() * 3, 2 + rnd() * 3);
      }
    }
  };
  const drawWater = (x: number, y: number, w: number, h: number) => {
    const g = ctx.createLinearGradient(0, 0, N, N);
    g.addColorStop(0, "#1f7d84"); g.addColorStop(0.5, "#2a8f8f"); g.addColorStop(1, "#1a6f7c");
    ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "rgba(255,255,255,0.05)";
    for (let i = 0; i < 6000; i++) ctx.fillRect(x + rnd() * w, y + rnd() * h, 1 + rnd() * 3, 1);
  };

  if (type === "coastal") {
    drawLand();
    ctx.save();
    ctx.beginPath();
    const pts: [number, number][] = [];
    for (let i = 0; i <= 80; i++) {
      const wx = -WORLD / 2 + (i / 80) * WORLD;
      const wy = -14000 - wx + Math.sin(wx / 2100) * 900 + Math.sin(wx / 610) * 260;
      pts.push([wx, wy]);
    }
    const [sx, sy] = toC(pts[0][0], pts[0][1]);
    ctx.moveTo(sx, sy);
    for (const [wx, wy] of pts) { const [cx, cy] = toC(wx, wy); ctx.lineTo(cx, cy); }
    ctx.lineTo(N, N); ctx.lineTo(0, N); ctx.closePath();
    ctx.clip();
    drawWater(0, 0, N, N);
    ctx.restore();
    ctx.strokeStyle = "#e5d9a4"; ctx.lineWidth = 3;
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) { const [cx, cy] = toC(pts[i][0], pts[i][1]); i ? ctx.lineTo(cx, cy) : ctx.moveTo(cx, cy); }
    ctx.stroke();
    ctx.fillStyle = "#237f86";
    ctx.beginPath();
    const [bx, by] = toC(16000, 17000);
    ctx.ellipse(bx, by, 4500 / mPerPx, 2600 / mPerPx, 0.6, 0, Math.PI * 2); ctx.fill();
  } else if (type === "ocean") {
    drawWater(0, 0, N, N);
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = "#6f9b4a";
      const [cx, cy] = toC((rnd() - 0.5) * 40000, (rnd() - 0.5) * 40000);
      ctx.beginPath(); ctx.ellipse(cx, cy, 20 + rnd() * 60, 10 + rnd() * 40, rnd() * 3, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#e8dfae"; ctx.lineWidth = 2; ctx.stroke();
    }
  } else if (type === "mountain") {
    ctx.fillStyle = "#6f7358"; ctx.fillRect(0, 0, N, N);
    const cols = ["#7a7b5c", "#6b6d4f", "#8b8768", "#5e6a48", "#95917a", "#4f5d3f"];
    for (let i = 0; i < 4000; i++) {
      ctx.fillStyle = cols[Math.floor(rnd() * cols.length)];
      const w = 4 + rnd() * 50, h = 4 + rnd() * 50;
      ctx.fillRect(rnd() * N, rnd() * N, w, h);
    }
    ctx.strokeStyle = "#3a4a7a"; ctx.lineWidth = 3;
    for (let i = 0; i < 3; i++) {
      ctx.beginPath(); let x = rnd() * N, y = 0; ctx.moveTo(x, y);
      while (y < N) { x += (rnd() - 0.5) * 140; y += 60 + rnd() * 90; ctx.lineTo(x, y); }
      ctx.stroke();
    }
  } else {
    drawLand();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ---------------- Scene pieces ----------------
function Terrain({ type, elevM, rec }: { type: TerrainType; elevM: number; rec: FlightRecording }) {
  const tex = useMemo(() => makeTerrainTexture(type), [type]);
  useEffect(() => () => tex.dispose(), [tex]);

  const peaks = useMemo(() => {
    if (type !== "mountain") return [];
    const rnd = mulberry32(42);
    const path = rec.frames.filter((_, i) => i % 20 === 0);
    const out: { x: number; z: number; h: number; r: number; snow: boolean }[] = [];
    let tries = 0;
    while (out.length < 90 && tries < 2000) {
      tries++;
      const ang = rnd() * Math.PI * 2, dist = 1500 + rnd() * 22000;
      const x = Math.cos(ang) * dist, y = Math.sin(ang) * dist;
      const r = 700 + rnd() * 2600, h = 250 + rnd() * 1600 * (dist > 8000 ? 1.3 : 0.7);
      const tooClose = path.some((f) => Math.hypot(f.x - x, f.y - y) < r * 0.9 + 400 && f.alt * FT2M < elevM + h + 300);
      if (tooClose) continue;
      out.push({ x, z: -y, h, r, snow: h > 900 });
    }
    return out;
  }, [type, rec, elevM]);

  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, elevM, 0]} receiveShadow>
        <planeGeometry args={[WORLD, WORLD]} />
        <meshLambertMaterial map={tex} />
      </mesh>
      {peaks.map((p, i) => (
        <group key={i} position={[p.x, elevM, p.z]}>
          <mesh position={[0, p.h / 2, 0]}>
            <coneGeometry args={[p.r, p.h, 7]} />
            <meshLambertMaterial color={i % 2 ? "#6e6a58" : "#7c7462"} flatShading />
          </mesh>
          {p.snow && (
            <mesh position={[0, p.h * 0.78 + p.h * 0.11, 0]}>
              <coneGeometry args={[p.r * 0.23, p.h * 0.23, 7]} />
              <meshLambertMaterial color="#e8ecef" flatShading />
            </mesh>
          )}
        </group>
      ))}
      {type === "airport" && <Airport elevM={elevM} />}
    </group>
  );
}

function Airport({ elevM }: { elevM: number }) {
  const y = elevM + 0.3;
  const dashes = useMemo(() => Array.from({ length: 40 }, (_, i) => i * 80 + 40), []);
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, y, -1600]}>
        <planeGeometry args={[60, 3200]} />
        <meshLambertMaterial color="#3c3c40" />
      </mesh>
      {dashes.map((d) => (
        <mesh key={d} rotation={[-Math.PI / 2, 0, 0]} position={[0, y + 0.2, -d]}>
          <planeGeometry args={[1.5, 30]} />
          <meshBasicMaterial color="#ffffff" />
        </mesh>
      ))}
      {[-18, -12, -6, 6, 12, 18].map((x) => (
        <mesh key={x} rotation={[-Math.PI / 2, 0, 0]} position={[x, y + 0.2, -60]}>
          <planeGeometry args={[2, 40]} />
          <meshBasicMaterial color="#ffffff" />
        </mesh>
      ))}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[-200, y, -1400]}>
        <planeGeometry args={[220, 1200]} />
        <meshLambertMaterial color="#8d8d86" />
      </mesh>
      {[0, 1, 2, 3].map((i) => (
        <mesh key={i} position={[-260, elevM + 8, -900 - i * 220]}>
          <boxGeometry args={[60, 16, 120]} />
          <meshLambertMaterial color="#c9c4b4" />
        </mesh>
      ))}
      <mesh position={[-140, elevM + 25, -1500]}>
        <cylinderGeometry args={[4, 6, 50, 8]} />
        <meshLambertMaterial color="#d9d3c0" />
      </mesh>
      <mesh position={[-140, elevM + 53, -1500]}>
        <boxGeometry args={[16, 8, 16]} />
        <meshLambertMaterial color="#2b3d55" />
      </mesh>
      {Array.from({ length: 10 }, (_, i) => (
        <mesh key={"al" + i} position={[0, elevM + 1, 60 + i * 60]}>
          <boxGeometry args={[40, 1, 1.5]} />
          <meshBasicMaterial color="#ffffff" />
        </mesh>
      ))}
    </group>
  );
}

// ---------------- Crash & Ground Impact Effects ----------------
function CrashEffects({ rec, timeRef, model }: { rec: FlightRecording; timeRef: React.MutableRefObject<number>; model: AircraftModel }) {
  const crashT = rec.crashTime;
  const crashFrame = useMemo(() => (crashT !== undefined ? sampleAt(rec, crashT) : null), [rec, crashT]);
  const groupRef = useRef<THREE.Group>(null);
  const fireRef = useRef<THREE.Mesh>(null);
  const fire2Ref = useRef<THREE.Mesh>(null);
  const smokeRef = useRef<THREE.InstancedMesh>(null);
  const debrisRef = useRef<THREE.InstancedMesh>(null);
  const scorchRef = useRef<THREE.Mesh>(null);
  const wreckRef = useRef<THREE.Group>(null);
  const SM = 60, DB = 70;

  const rnd = useMemo(() => {
    const r = mulberry32(99);
    const smoke = Array.from({ length: SM }, () => ({ dx: (r() - 0.5) * 60, dz: (r() - 0.5) * 60, vy: 6 + r() * 12, ph: r() * 8, sz: 8 + r() * 18, drift: (r() - 0.5) * 6 }));
    const debris = Array.from({ length: DB }, () => ({ vx: (r() - 0.5) * 90, vy: 15 + r() * 55, vz: (r() - 0.5) * 90, rx: r() * 6, ry: r() * 6, sz: 0.8 + r() * 3.5, spin: (r() - 0.5) * 10 }));
    return { smoke, debris };
  }, []);

  const dummy = useMemo(() => new THREE.Object3D(), []);
  const groundY = rec.terrainElevation * FT2M;

  useFrame(() => {
    if (!groupRef.current || !crashFrame || crashT === undefined) return;
    const dtc = timeRef.current - crashT;
    const g = groupRef.current;
    if (dtc < 0) { g.visible = false; return; }
    g.visible = true;
    const px = crashFrame.x, pz = -crashFrame.y;
    const hdg = crashFrame.hdg * D2R;
    const vx = Math.sin(hdg) * crashFrame.gs * 0.5144, vz = -Math.cos(hdg) * crashFrame.gs * 0.5144;
    g.position.set(px, groundY, pz);

    // EXPLOSION FIREBALL - Only spawned if hasFireball is TRUE (catastrophic high-energy impact)
    const f = fireRef.current!, f2 = fire2Ref.current!;
    const shouldFireball = crashFrame.hasFireball ?? (crashFrame.vs < -1800);
    const life = 4.5;
    if (shouldFireball && dtc < life) {
      const k = dtc / life;
      const s = 6 + 90 * Math.pow(k, 0.45);
      f.visible = true; f.scale.setScalar(s); f.position.set(vx * k * 1.2, s * 0.55, vz * k * 1.2);
      (f.material as THREE.MeshBasicMaterial).opacity = 0.95 * (1 - k * k);
      (f.material as THREE.MeshBasicMaterial).color.setHSL(0.07 - 0.06 * k, 1, 0.55 - 0.3 * k);
      f2.visible = true; f2.scale.setScalar(s * 0.6); f2.position.set(vx * k * 0.6 + 10, s * 0.4, vz * k * 0.6 - 8);
      (f2.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - k);
    } else {
      f.visible = false; f2.visible = false;
    }

    // Ground Smoke & Dust
    const sm = smokeRef.current!;
    for (let i = 0; i < SM; i++) {
      const p = rnd.smoke[i];
      const cycle = 9;
      const age = ((dtc + p.ph) % cycle);
      const startedYet = dtc + p.ph >= 0;
      const k = age / cycle;
      const y = 4 + p.vy * age;
      const sc = startedYet ? p.sz * (0.4 + 2 * k) : 0.001;
      dummy.position.set(p.dx + p.drift * age + vx * 0.4, y, p.dz + p.drift * age * 0.5 + vz * 0.4);
      dummy.scale.setScalar(sc);
      dummy.updateMatrix();
      sm.setMatrixAt(i, dummy.matrix);
    }
    sm.instanceMatrix.needsUpdate = true;
    (sm.material as THREE.MeshLambertMaterial).opacity = Math.min(0.75, 0.2 + dtc * 0.3);

    // Ballistic Debris Field
    const db = debrisRef.current!;
    for (let i = 0; i < DB; i++) {
      const p = rnd.debris[i];
      const tt = Math.min(dtc, 12);
      let x = (vx * 0.55 + p.vx) * tt, z = (vz * 0.55 + p.vz) * tt;
      let y = p.vy * tt - 0.5 * 9.81 * tt * tt;
      if (y < 0) {
        const tLand = (p.vy + Math.sqrt(p.vy * p.vy)) / 9.81;
        x = (vx * 0.55 + p.vx) * tLand + (vx * 0.2 + p.vx * 0.3) * Math.min(3, tt - tLand);
        z = (vz * 0.55 + p.vz) * tLand + (vz * 0.2 + p.vz * 0.3) * Math.min(3, tt - tLand);
        y = p.sz * 0.4;
      }
      dummy.position.set(x, y + 0.5, z);
      dummy.rotation.set(p.rx + p.spin * tt, p.ry + p.spin * tt * 0.7, 0);
      dummy.scale.setScalar(p.sz);
      dummy.updateMatrix();
      db.setMatrixAt(i, dummy.matrix);
    }
    db.instanceMatrix.needsUpdate = true;

    // Ground Scorch Mark
    const sc = scorchRef.current!;
    const scs = Math.min(1, dtc / 1.5);
    sc.scale.set(1 + scs * 2.5, 1 + scs * 1.4, 1);
    sc.rotation.z = -hdg;
    sc.position.set(vx * 0.8, 0.4, vz * 0.8);

    // Wreckage Structure
    const w = wreckRef.current!;
    w.visible = dtc > 0.4 && shouldFireball;
    w.rotation.y = -hdg + 0.3;
    w.position.set(vx * 1.1, 0, vz * 1.1);
  });

  if (!crashFrame) return null;
  const L = FUSELAGE_LEN[model.key] ?? 45;
  return (
    <group ref={groupRef} visible={false}>
      <mesh ref={fireRef}>
        <sphereGeometry args={[1, 14, 12]} />
        <meshBasicMaterial color="#ff8a00" transparent opacity={0.9} depthWrite={false} />
      </mesh>
      <mesh ref={fire2Ref}>
        <sphereGeometry args={[1, 12, 10]} />
        <meshBasicMaterial color="#ffd23a" transparent opacity={0.9} depthWrite={false} />
      </mesh>
      <instancedMesh ref={smokeRef} args={[undefined, undefined, SM]}>
        <sphereGeometry args={[1, 8, 6]} />
        <meshLambertMaterial color="#2a2a2c" transparent opacity={0.7} depthWrite={false} />
      </instancedMesh>
      <instancedMesh ref={debrisRef} args={[undefined, undefined, DB]}>
        <boxGeometry args={[1, 0.4, 1.6]} />
        <meshLambertMaterial color="#9a9a9e" />
      </instancedMesh>
      <mesh ref={scorchRef} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[L * 1.2, 24]} />
        <meshBasicMaterial color="#141210" transparent opacity={0.85} />
      </mesh>
      <group ref={wreckRef} visible={false}>
        <mesh position={[0, 2.5, 0]} rotation={[0.1, 0, 0.35]}>
          <cylinderGeometry args={[L * 0.05, L * 0.05, L * 0.35, 12]} />
          <meshLambertMaterial color="#5a5250" />
        </mesh>
        <mesh position={[L * 0.25, 1.5, L * 0.3]} rotation={[0.4, 1.1, 0.2]}>
          <boxGeometry args={[L * 0.35, 1.2, L * 0.09]} />
          <meshLambertMaterial color="#6a6462" />
        </mesh>
        <mesh position={[-L * 0.3, 1.5, -L * 0.15]} rotation={[-0.3, 0.6, 0.5]}>
          <boxGeometry args={[L * 0.28, 1.2, L * 0.09]} />
          <meshLambertMaterial color="#6a6462" />
        </mesh>
        <mesh position={[L * 0.1, 2, -L * 0.35]} rotation={[0.2, 0.3, 1.2]}>
          <cylinderGeometry args={[L * 0.03, L * 0.045, L * 0.2, 12]} />
          <meshLambertMaterial color="#4a4644" />
        </mesh>
      </group>
    </group>
  );
}

// ---------------- Piece-by-Piece Separated Parts ----------------
function SeparatedParts({ rec, timeRef, model }: { rec: FlightRecording; timeRef: React.MutableRefObject<number>; model: AircraftModel }) {
  const finRef = useRef<THREE.Group>(null);
  const engRefs = useRef<THREE.Group[]>([]);
  const wingLRef = useRef<THREE.Group>(null);
  const wingRRef = useRef<THREE.Group>(null);
  const hStabLRef = useRef<THREE.Group>(null);
  const hStabRRef = useRef<THREE.Group>(null);
  const noseRef = useRef<THREE.Group>(null);

  // Dynamic piece-by-piece detachment detection
  const finStart = useMemo(() => {
    const ev = rec.events.find((e) => e.text.includes("VERTICAL STABILIZER") || e.text.includes("BREAKUP"));
    if (ev) return { t: ev.t, frame: sampleAt(rec, ev.t) };
    const first = rec.frames.find((f) => !f.tailIntact);
    return first ? { t: first.t, frame: first } : null;
  }, [rec]);

  const engStarts = useMemo(() => {
    return Array.from({ length: model.engines }, (_, i) => {
      const ev = rec.events.find((e) => e.text.includes(`ENGINE ${i + 1} SEPARATION`) || e.text.includes("ENGINES SHEARED") || e.text.includes("BREAKUP"));
      if (ev) return { t: ev.t, frame: sampleAt(rec, ev.t) };
      const first = rec.frames.find((f) => f.engineDetached?.[i]);
      return first ? { t: first.t, frame: first } : null;
    });
  }, [rec, model.engines]);

  const wingLStart = useMemo(() => {
    const ev = rec.events.find((e) => e.text.includes("LEFT WING") || e.text.includes("BREAKUP"));
    if (ev) return { t: ev.t, frame: sampleAt(rec, ev.t) };
    const first = rec.frames.find((f) => f.leftWingIntact === false);
    return first ? { t: first.t, frame: first } : null;
  }, [rec]);

  const wingRStart = useMemo(() => {
    const ev = rec.events.find((e) => e.text.includes("RIGHT WING") || e.text.includes("BREAKUP"));
    if (ev) return { t: ev.t, frame: sampleAt(rec, ev.t) };
    const first = rec.frames.find((f) => f.rightWingIntact === false);
    return first ? { t: first.t, frame: first } : null;
  }, [rec]);

  const hStabLStart = useMemo(() => {
    const ev = rec.events.find((e) => e.text.includes("HORIZONTAL STABILIZER") || e.text.includes("BREAKUP"));
    if (ev) return { t: ev.t, frame: sampleAt(rec, ev.t) };
    const first = rec.frames.find((f) => f.leftHStabIntact === false);
    return first ? { t: first.t, frame: first } : null;
  }, [rec]);

  const hStabRStart = useMemo(() => {
    const ev = rec.events.find((e) => e.text.includes("HORIZONTAL STABILIZER") || e.text.includes("BREAKUP"));
    if (ev) return { t: ev.t, frame: sampleAt(rec, ev.t) };
    const first = rec.frames.find((f) => f.rightHStabIntact === false);
    return first ? { t: first.t, frame: first } : null;
  }, [rec]);

  const noseStart = useMemo(() => {
    const ev = rec.events.find((e) => e.text.includes("RADOME") || e.text.includes("BREAKUP"));
    if (ev) return { t: ev.t, frame: sampleAt(rec, ev.t) };
    const first = rec.frames.find((f) => f.noseIntact === false);
    return first ? { t: first.t, frame: first } : null;
  }, [rec]);

  const parts = useMemo(() => buildAircraft(model), [model]);
  const groundY = rec.terrainElevation * FT2M;

  const ballistic = (start: FDRFrame, dtc: number, ox: number, oz: number, dragK: number) => {
    const hdg = start.hdg * D2R;
    const v = start.gs * 0.5144;
    const vx = Math.sin(hdg) * v, vz = -Math.cos(hdg) * v, vy = (start.vs * FT2M) / 60;
    const tt = dtc;
    const decay = (1 - Math.exp(-dragK * tt)) / dragK;
    let y = start.alt * FT2M + vy * decay - 0.5 * 9.81 * tt * tt * 0.55 + 0;
    let x = start.x + vx * decay + ox, z = -start.y + vz * decay + oz;
    let landed = false;
    if (y < groundY + 1) { y = groundY + 1; landed = true; }
    return { x, y, z, landed };
  };

  useFrame(() => {
    const t = timeRef.current;

    // 1. Fin Ballistics
    if (finRef.current && finStart) {
      const dtc = t - finStart.t;
      finRef.current.visible = dtc > 0;
      if (dtc > 0) {
        const b = ballistic(finStart.frame, dtc, 0, 0, 0.12);
        finRef.current.position.set(b.x, b.y, b.z);
        const spin = b.landed ? 0 : dtc;
        finRef.current.rotation.set(spin * 2.1, -finStart.frame.hdg * D2R + spin * 0.8, b.landed ? 1.4 : spin * 1.5);
      }
    }

    // 2. Engines Ballistics
    engRefs.current.forEach((g, i) => {
      const eStart = engStarts[i];
      if (!g || !eStart) return;
      const dtc = t - eStart.t;
      g.visible = dtc > 0;
      if (dtc > 0) {
        const b = ballistic(eStart.frame, dtc, (i % 2 ? 1 : -1) * (14 + i * 5), (i - 1) * 8, 0.06);
        g.position.set(b.x, b.y, b.z);
        g.rotation.set(dtc * 1.4 + i, -eStart.frame.hdg * D2R, dtc * 1.1);
      }
    });

    // 3. Left Wing Ballistics
    if (wingLRef.current && wingLStart) {
      const dtc = t - wingLStart.t;
      wingLRef.current.visible = dtc > 0;
      if (dtc > 0) {
        const b = ballistic(wingLStart.frame, dtc, -16, 0, 0.08);
        wingLRef.current.position.set(b.x, b.y, b.z);
        const spin = b.landed ? 0 : dtc * 3.2;
        wingLRef.current.rotation.set(spin * 1.5, -wingLStart.frame.hdg * D2R, spin);
      }
    }

    // 4. Right Wing Ballistics
    if (wingRRef.current && wingRStart) {
      const dtc = t - wingRStart.t;
      wingRRef.current.visible = dtc > 0;
      if (dtc > 0) {
        const b = ballistic(wingRStart.frame, dtc, 16, 0, 0.08);
        wingRRef.current.position.set(b.x, b.y, b.z);
        const spin = b.landed ? 0 : dtc * 3.2;
        wingRRef.current.rotation.set(spin * 1.5, -wingRStart.frame.hdg * D2R, -spin);
      }
    }

    // 5. Left Horizontal Stabilizer
    if (hStabLRef.current && hStabLStart) {
      const dtc = t - hStabLStart.t;
      hStabLRef.current.visible = dtc > 0;
      if (dtc > 0) {
        const b = ballistic(hStabLStart.frame, dtc, -8, 6, 0.15);
        hStabLRef.current.position.set(b.x, b.y, b.z);
        hStabLRef.current.rotation.set(dtc * 3.0, -hStabLStart.frame.hdg * D2R, dtc * 2.5);
      }
    }

    // 6. Right Horizontal Stabilizer
    if (hStabRRef.current && hStabRStart) {
      const dtc = t - hStabRStart.t;
      hStabRRef.current.visible = dtc > 0;
      if (dtc > 0) {
        const b = ballistic(hStabRStart.frame, dtc, 8, 6, 0.15);
        hStabRRef.current.position.set(b.x, b.y, b.z);
        hStabRRef.current.rotation.set(dtc * 3.0, -hStabRStart.frame.hdg * D2R, -dtc * 2.5);
      }
    }

    // 7. Nose Radome Ballistics
    if (noseRef.current && noseStart) {
      const dtc = t - noseStart.t;
      noseRef.current.visible = dtc > 0;
      if (dtc > 0) {
        const b = ballistic(noseStart.frame, dtc, 0, -10, 0.18);
        noseRef.current.position.set(b.x, b.y, b.z);
        noseRef.current.rotation.set(dtc * 2.5, -noseStart.frame.hdg * D2R, dtc * 2.0);
      }
    }
  });

  const finClone = useMemo(() => parts.fin.clone(), [parts]);
  const engClones = useMemo(() => parts.engines.map((e) => { const c = e.clone(); c.position.set(0, 0, 0); return c; }), [parts]);
  const wingLClone = useMemo(() => parts.wingL.clone(), [parts]);
  const wingRClone = useMemo(() => parts.wingR.clone(), [parts]);
  const hStabLClone = useMemo(() => parts.hStabL.clone(), [parts]);
  const hStabRClone = useMemo(() => parts.hStabR.clone(), [parts]);
  const noseClone = useMemo(() => parts.noseGroup.clone(), [parts]);

  return (
    <group>
      {finStart && (
        <group ref={finRef} visible={false}>
          <primitive object={finClone} position={[0, 0, 0]} />
        </group>
      )}
      {engClones.map((e, i) => (
        <group key={i} ref={(el) => { if (el) engRefs.current[i] = el; }} visible={false}>
          <primitive object={e} />
        </group>
      ))}
      {wingLStart && (
        <group ref={wingLRef} visible={false}>
          <primitive object={wingLClone} />
        </group>
      )}
      {wingRStart && (
        <group ref={wingRRef} visible={false}>
          <primitive object={wingRClone} />
        </group>
      )}
      {hStabLStart && (
        <group ref={hStabLRef} visible={false}>
          <primitive object={hStabLClone} />
        </group>
      )}
      {hStabRStart && (
        <group ref={hStabRRef} visible={false}>
          <primitive object={hStabRClone} />
        </group>
      )}
      {noseStart && (
        <group ref={noseRef} visible={false}>
          <primitive object={noseClone} />
        </group>
      )}
    </group>
  );
}

// ---------------- Aircraft + camera + Live Ground Friction Sparks & Water Spray ----------------
function AircraftAndCamera({ rec, timeRef, model, view, onCamInfo }: {
  rec: FlightRecording; timeRef: React.MutableRefObject<number>; model: AircraftModel; view: ViewMode;
  onCamInfo?: (dist: number) => void;
}) {
  const parts = useMemo(() => buildAircraft(model), [model]);
  const { camera } = useThree();
  const camPos = useRef(new THREE.Vector3());
  const camTarget = useRef(new THREE.Vector3());
  const init = useRef(false);
  const smokeTrail = useRef<THREE.InstancedMesh>(null);
  const sparksTrail = useRef<THREE.InstancedMesh>(null);
  const waterSprayTrail = useRef<THREE.InstancedMesh>(null);
  const scrapeTrail = useRef<{ x: number; y: number; z: number }[]>([]);
  const trailPts = useRef<{ x: number; y: number; z: number; t: number }[]>([]);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const TR = 80;
  const SP = 50;
  const WS = 60;
  const lastT = useRef(-1);

  const towerPos = useMemo(() => {
    const f = rec.crashTime !== undefined ? sampleAt(rec, rec.crashTime) : rec.frames[Math.floor(rec.frames.length * 0.8)];
    const hdg = f.hdg * D2R;
    return new THREE.Vector3(f.x + Math.cos(hdg) * 900 + 300, rec.terrainElevation * FT2M + 45, -f.y + Math.sin(hdg) * 900 - 200);
  }, [rec]);

  useEffect(() => {
    init.current = false;
    trailPts.current = [];
    scrapeTrail.current = [];
  }, [rec, view]);

  useFrame(({ clock }) => {
    const t = timeRef.current;
    const f = sampleAt(rec, t);
    const g = parts.group;
    const y = f.alt * FT2M;
    const groundY = rec.terrainElevation * FT2M;
    const r = parts.L * 0.052;

    // Accurate ground height and gear collapse tilt
    const hasWorkingGear = f.gear && ((f.gearIntact?.left ?? true) || (f.gearIntact?.right ?? true));
    const gearH = r * 2.0;
    const bellyH = r * 0.95;
    const onGroundY = groundY + (hasWorkingGear ? gearH : bellyH);

    let posY = Math.max(y, (f.onGround || f.crashed) ? onGroundY : groundY + bellyH);

    // Realistic Water Bobbing when ditched on ocean
    if (f.floatingOnWater && f.onGround) {
      posY += Math.sin(clock.elapsedTime * 2.2) * 0.22;
    }
    g.position.set(f.x, posY, -f.y);

    // Roll tilt if a gear collapsed during hard landing
    let rollTilt = 0;
    if (f.onGround) {
      if (f.gearIntact?.left === false && (f.gearIntact?.right ?? true)) rollTilt = -7 * D2R;
      else if (f.gearIntact?.right === false && (f.gearIntact?.left ?? true)) rollTilt = 7 * D2R;
    }

    let pitchRest = 0;
    if (f.onGround && f.gearIntact?.nose === false) {
      pitchRest = -3 * D2R;
    }

    g.rotation.set(f.pitch * D2R + pitchRest, -f.hdg * D2R, -f.roll * D2R + rollTilt, "YXZ");
    if (f.floatingOnWater && f.onGround) {
      g.rotation.z += Math.sin(clock.elapsedTime * 1.8) * 0.02;
      g.rotation.x += Math.cos(clock.elapsedTime * 1.4) * 0.015;
    }

    g.visible = !(f.crashed && t - (rec.crashTime ?? 0) > 0.15 && (f.hasFireball ?? true));

    // Piece-by-piece structural visibility
    parts.noseGroup.visible = f.noseIntact !== false;
    parts.fin.visible = f.tailIntact !== false;
    parts.rudder.visible = f.tailIntact !== false && (f.rudderIntact !== false);
    parts.wingL.visible = f.leftWingIntact !== false;
    parts.wingR.visible = f.rightWingIntact !== false;
    parts.ailL.visible = f.leftWingIntact !== false;
    parts.ailR.visible = f.rightWingIntact !== false;
    parts.flapL.visible = f.leftWingIntact !== false;
    parts.flapR.visible = f.rightWingIntact !== false;
    parts.hStabL.visible = f.leftHStabIntact !== false;
    parts.hStabR.visible = f.rightHStabIntact !== false;
    parts.elevL.visible = f.leftHStabIntact !== false;
    parts.elevR.visible = f.rightHStabIntact !== false;

    // Visual Aftermath: Scraped belly discoloration
    if (f.scrapedBelly) {
      (parts.fus.material as THREE.MeshLambertMaterial).color.set("#2c2c30");
    }

    // Individual landing gears with realistic collapse posture
    parts.gearNose.visible = f.gear && (f.gearIntact?.nose !== false);
    parts.gearLeft.visible = f.gear && (f.gearIntact?.left !== false);
    parts.gearRight.visible = f.gear && (f.gearIntact?.right !== false);

    if (f.gearIntact?.left === false) {
      parts.gearLeft.visible = true;
      parts.gearLeft.rotation.z = -0.6;
      parts.gearLeft.position.y = -r * 0.7;
    }
    if (f.gearIntact?.right === false) {
      parts.gearRight.visible = true;
      parts.gearRight.rotation.z = 0.6;
      parts.gearRight.position.y = -r * 0.7;
    }
    if (f.gearIntact?.nose === false) {
      parts.gearNose.visible = true;
      parts.gearNose.rotation.x = -0.7;
      parts.gearNose.position.y = -r * 0.7;
    }

    // Control surfaces deflection
    parts.rudder.rotation.y = f.rudder * D2R;
    parts.elevL.rotation.x = -f.elev * D2R * 0.8; parts.elevR.rotation.x = -f.elev * D2R * 0.8;
    parts.ailR.rotation.x = -f.ail * D2R; parts.ailL.rotation.x = f.ail * D2R;
    parts.flapL.rotation.x = f.flaps * D2R * 0.9; parts.flapR.rotation.x = f.flaps * D2R * 0.9;

    // Spoilers deployment
    parts.spoilers.forEach((sp) => {
      sp.rotation.x = -f.spoilers * 48 * D2R;
    });

    // Spinners rotation
    parts.spinners.forEach((sp, i) => {
      sp.rotation.z += ((f.n1[i] ?? 20) * 0.08);
    });

    // Individual engines visibility & flame
    const engLost = f.engineFail.every(Boolean) && !f.tailIntact;
    const burnIdx = Math.max(0, f.engineFail.findIndex(Boolean));
    parts.engines.forEach((e, i) => {
      const isDetached = f.engineDetached?.[i] || engLost;
      e.visible = !isDetached;
      const fl = parts.flames[i];
      const burning = f.fire && !f.crashed && i === burnIdx;
      fl.visible = burning;
      if (burning) { const s = 0.7 + 0.5 * Math.abs(Math.sin(clock.elapsedTime * 23 + i)); fl.scale.set(s, 1 + s * 0.6, s); }
    });

    // Ground Friction Sparks (Belly slide / gear collapse - NO explosion!)
    const spMesh = sparksTrail.current;
    if (spMesh) {
      const sparking = (f.hasSparks || (f.onGround && !hasWorkingGear && f.gs > 5));
      for (let i = 0; i < SP; i++) {
        if (!sparking) {
          dummy.scale.setScalar(0.0001);
          dummy.position.set(0, -1000, 0);
        } else {
          const hdg = f.hdg * D2R;
          const aftX = -Math.sin(hdg) * (i * 0.4 + (Math.random() - 0.5) * 4);
          const aftZ = Math.cos(hdg) * (i * 0.4 + (Math.random() - 0.5) * 4);
          const lateral = (Math.random() - 0.5) * 3.5;
          dummy.position.set(f.x + aftX + lateral, groundY + 0.2 + Math.random() * 0.8, -f.y + aftZ);
          dummy.scale.setScalar(0.2 + Math.random() * 0.6);
        }
        dummy.updateMatrix();
        spMesh.setMatrixAt(i, dummy.matrix);
      }
      spMesh.instanceMatrix.needsUpdate = true;
    }

    // Water Spray Plumes for Emergency Water Ditching
    const wsMesh = waterSprayTrail.current;
    if (wsMesh) {
      const spraying = (f.hasWaterSpray || (f.onGround && f.floatingOnWater && f.gs > 4));
      for (let i = 0; i < WS; i++) {
        if (!spraying) {
          dummy.scale.setScalar(0.0001);
          dummy.position.set(0, -1000, 0);
        } else {
          const hdg = f.hdg * D2R;
          const sgn = i % 2 === 0 ? 1 : -1;
          const lateral = sgn * (4 + (i / WS) * 16 + (Math.random() - 0.5) * 3);
          const aft = -(i / WS) * 22;
          const sprayX = f.x + Math.cos(hdg) * lateral - Math.sin(hdg) * aft;
          const sprayZ = -f.y + Math.sin(hdg) * lateral + Math.cos(hdg) * aft;
          const sprayY = groundY + 0.5 + Math.random() * 3.5 * Math.min(1, f.gs / 60);
          dummy.position.set(sprayX, sprayY, sprayZ);
          dummy.scale.setScalar(1.2 + (i / WS) * 3.5);
        }
        dummy.updateMatrix();
        wsMesh.setMatrixAt(i, dummy.matrix);
      }
      wsMesh.instanceMatrix.needsUpdate = true;
    }

    // Record runway scrape aftermath points
    if (f.onGround && (f.hasSparks || f.scrapedBelly || !hasWorkingGear) && f.gs > 2) {
      if (scrapeTrail.current.length === 0 || Math.hypot(scrapeTrail.current[scrapeTrail.current.length - 1].x - f.x, scrapeTrail.current[scrapeTrail.current.length - 1].z - (-f.y)) > 4) {
        scrapeTrail.current.push({ x: f.x, y: groundY + 0.05, z: -f.y });
        if (scrapeTrail.current.length > 250) scrapeTrail.current.shift();
      }
    }

    // Engine Fire Smoke Trail
    const sm = smokeTrail.current;
    if (sm) {
      const burning = f.fire && !f.crashed;
      if (burning && Math.abs(t - lastT.current) > 0.12) {
        lastT.current = t;
        const eIdx = Math.max(0, f.engineFail.findIndex(Boolean));
        const wp = new THREE.Vector3();
        parts.engines[Math.min(eIdx, parts.engines.length - 1)].getWorldPosition(wp);
        trailPts.current.push({ x: wp.x, y: wp.y, z: wp.z, t });
        if (trailPts.current.length > TR) trailPts.current.shift();
      }
      if (!burning || t < (trailPts.current[0]?.t ?? 0)) trailPts.current = trailPts.current.filter((p) => p.t <= t);
      for (let i = 0; i < TR; i++) {
        const p = trailPts.current[i];
        if (!p || p.t > t) { dummy.scale.setScalar(0.0001); dummy.position.set(0, -1000, 0); }
        else {
          const age = t - p.t;
          dummy.position.set(p.x, p.y + age * 2, p.z);
          dummy.scale.setScalar(2 + age * 3);
        }
        dummy.updateMatrix(); sm.setMatrixAt(i, dummy.matrix);
      }
      sm.instanceMatrix.needsUpdate = true;
    }

    // Camera view setup
    const hdg = f.hdg * D2R;
    const fwd = new THREE.Vector3(Math.sin(hdg), 0, -Math.cos(hdg));
    const right = new THREE.Vector3(Math.cos(hdg), 0, Math.sin(hdg));
    const acPos = g.position.clone();
    let desired = new THREE.Vector3(), target = acPos.clone();
    const Ls = parts.L;
    if (view === "CHASE") {
      desired = acPos.clone().addScaledVector(fwd, -Ls * 2.6).addScaledVector(right, -Ls * 0.9).add(new THREE.Vector3(0, Ls * 0.55, 0));
    } else if (view === "SIDE") {
      desired = acPos.clone().addScaledVector(right, Ls * 3.2).addScaledVector(fwd, -Ls * 0.6).add(new THREE.Vector3(0, Ls * 0.35, 0));
    } else if (view === "ORBIT") {
      const a = t * 0.15;
      desired = acPos.clone().add(new THREE.Vector3(Math.cos(a) * Ls * 3, Ls * 0.8, Math.sin(a) * Ls * 3));
    } else if (view === "TOWER") {
      desired = towerPos.clone();
    } else {
      // Cockpit
      const q = new THREE.Quaternion().setFromEuler(g.rotation);
      const nosePos = new THREE.Vector3(0, Ls * 0.052 * 0.6, -Ls * 0.42).applyQuaternion(q);
      desired = acPos.clone().add(nosePos);
      const look = new THREE.Vector3(0, 0, -1000).applyQuaternion(q);
      target = desired.clone().add(look);
    }
    desired.y = Math.max(desired.y, groundY + 3);

    if (!init.current) { camPos.current.copy(desired); camTarget.current.copy(target); init.current = true; }
    const k = view === "COCKPIT" ? 1 : view === "TOWER" ? 1 : 0.08;
    camPos.current.lerp(desired, k);
    camTarget.current.lerp(target, view === "COCKPIT" ? 1 : 0.25);

    // Dynamic Camera Shake
    if (rec.crashTime !== undefined) {
      const dtc = t - rec.crashTime;
      if (dtc > 0 && dtc < 1.6 && view !== "TOWER") {
        const a = (1.6 - dtc) * 3;
        camPos.current.add(new THREE.Vector3((Math.random() - 0.5) * a, (Math.random() - 0.5) * a, (Math.random() - 0.5) * a));
      }
    }
    camera.position.copy(camPos.current);
    if (view === "COCKPIT") {
      camera.quaternion.setFromEuler(g.rotation);
    } else {
      camera.up.set(0, 1, 0);
      camera.lookAt(camTarget.current);
    }
    const pc = camera as THREE.PerspectiveCamera;
    const dist = camera.position.distanceTo(acPos);
    const fovT = view === "TOWER" ? THREE.MathUtils.clamp((2 * Math.atan((Ls * 2.2) / dist) * 180) / Math.PI, 2.5, 50) : view === "COCKPIT" ? 70 : 45;
    if (Math.abs(pc.fov - fovT) > 0.05) { pc.fov += (fovT - pc.fov) * 0.2; pc.updateProjectionMatrix(); }
    onCamInfo?.(dist);
  });

  const scrapePoints = scrapeTrail.current.map((p) => [p.x, p.y, p.z] as [number, number, number]);

  return (
    <>
      <primitive object={parts.group} />
      {/* Engine Fire Smoke Trail */}
      <instancedMesh ref={smokeTrail} args={[undefined, undefined, TR]}>
        <sphereGeometry args={[1, 6, 5]} />
        <meshLambertMaterial color="#333" transparent opacity={0.55} depthWrite={false} />
      </instancedMesh>
      {/* Ground Friction Sparks for Belly Slide / Gear Collapse */}
      <instancedMesh ref={sparksTrail} args={[undefined, undefined, SP]}>
        <sphereGeometry args={[0.3, 6, 6]} />
        <meshBasicMaterial color="#ffea55" transparent opacity={0.9} depthWrite={false} />
      </instancedMesh>
      {/* Water Spray Plumes for Water Ditching */}
      <instancedMesh ref={waterSprayTrail} args={[undefined, undefined, WS]}>
        <sphereGeometry args={[1.5, 6, 6]} />
        <meshLambertMaterial color="#d8efff" transparent opacity={0.65} depthWrite={false} />
      </instancedMesh>
      {/* Persistent Runway Scrape / Skid Marks */}
      {scrapePoints.length > 1 && (
        <Line points={scrapePoints} color="#18191c" lineWidth={3.5} />
      )}
    </>
  );
}

function FlightPath({ rec }: { rec: FlightRecording }) {
  const pts = useMemo(() => {
    const out: [number, number, number][] = [];
    const step = Math.max(1, Math.floor(rec.frames.length / 900));
    for (let i = 0; i < rec.frames.length; i += step) {
      const f = rec.frames[i];
      if (f.crashed && i > 0 && rec.frames[i - 1].crashed) break;
      out.push([f.x, f.alt * FT2M + 0.5, -f.y]);
    }
    return out;
  }, [rec]);
  const ground = useMemo(() => pts.map(([x, , z]) => [x, rec.terrainElevation * FT2M + 0.8, z] as [number, number, number]), [pts, rec]);
  if (pts.length < 2) return null;
  return (
    <>
      <Line points={pts} color="#22ff44" lineWidth={1.5} />
      <Line points={ground} color="#1a1a1a" lineWidth={1} transparent opacity={0.35} />
    </>
  );
}

function SceneSetup({ rec }: { rec: FlightRecording }) {
  const { scene } = useThree();
  useEffect(() => {
    const isNight = rec.meta.startTimeUTC ? parseInt(rec.meta.startTimeUTC.slice(0, 2), 10) >= 21 || parseInt(rec.meta.startTimeUTC.slice(0, 2), 10) < 5 : false;
    scene.background = new THREE.Color(isNight ? "#0d1830" : rec.terrain === "ocean" ? "#5fa0e0" : "#7fb2e6");
    scene.fog = new THREE.Fog(isNight ? "#0d1830" : "#9fc3e8", 3000, 30000);
    return () => { scene.fog = null; };
  }, [scene, rec]);
  return null;
}

export default function Scene3D({ rec, timeRef, view }: { rec: FlightRecording; timeRef: React.MutableRefObject<number>; view: ViewMode }) {
  const model = useMemo(() => AIRCRAFT[rec.model] ?? AIRCRAFT.A300, [rec]);
  const isNight = rec.meta.startTimeUTC ? parseInt(rec.meta.startTimeUTC.slice(0, 2), 10) >= 21 || parseInt(rec.meta.startTimeUTC.slice(0, 2), 10) < 5 : false;
  return (
    <Canvas
      camera={{ fov: 45, near: 1, far: 60000, position: [0, 500, 500] }}
      gl={{ antialias: true, powerPreference: "high-performance" }}
      dpr={[1, 1.5]}
      style={{ background: "#000" }}
    >
      <SceneSetup rec={rec} />
      <ambientLight intensity={isNight ? 0.35 : 0.75} />
      <directionalLight position={[3000, 6000, 2000]} intensity={isNight ? 0.5 : 1.4} />
      <hemisphereLight args={["#bcd9ff", "#3d5a2a", isNight ? 0.2 : 0.45]} />
      <Terrain type={rec.terrain} elevM={rec.terrainElevation * FT2M} rec={rec} />
      <FlightPath rec={rec} />
      <AircraftAndCamera rec={rec} timeRef={timeRef} model={model} view={view} />
      <SeparatedParts rec={rec} timeRef={timeRef} model={model} />
      <CrashEffects rec={rec} timeRef={timeRef} model={model} />
    </Canvas>
  );
}
