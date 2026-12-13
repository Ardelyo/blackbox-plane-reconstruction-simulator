import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Line } from "@react-three/drei";
import * as THREE from "three";
import { useEffect, useMemo, useRef } from "react";
import type { AircraftModel, FDRFrame, FlightRecording, TerrainType } from "../types";
import { AIRCRAFT, D2R, FT2M } from "../aircraft";
import { Atmosphere, Districts } from "./World";
import { sampleAt, shoreline } from "../physics";

export type ViewMode = "CHASE" | "COCKPIT" | "TAIL_CAM" | "WING_CAM" | "SIDE" | "TOWER" | "CINEMATIC" | "FREE";

const FUSELAGE_LEN: Record<string, number> = { A300: 54, B737: 39, A320: 37.5, MD11: 61, B747: 70 };

// Atmospheric Wind Vector for dynamic realistic non-vertical fire & smoke drift
const WIND_DIR = new THREE.Vector3(13.5, 0, -8.5); // ~16 m/s atmospheric wind downwind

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

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

// =========================================================================
// ---------- PROCEDURAL REAL 3D VOLUMETRIC CRATER & TRENCH GEOMETRY -------
// (REAL 3D MESHES: Sunken Basins, Raised Rim Lips, 3D Gouged Canyon Walls)
// =========================================================================
function createVolumetricCraterGeo(
  radiusX: number,
  radiusZ: number,
  depth: number,
  rimHeight: number,
  pitchBias: number = 0,
  rollBias: number = 0,
  segments = 36
) {
  const geo = new THREE.BufferGeometry();
  const positions: number[] = [];
  const indices: number[] = [];

  const rings = [
    { rFrac: 0.0, yFrac: -1.0 },
    { rFrac: 0.32, yFrac: -0.85 },
    { rFrac: 0.62, yFrac: -0.38 },
    { rFrac: 0.82, yFrac: 0.0 },
    { rFrac: 1.0, yFrac: 1.0 },
    { rFrac: 1.35, yFrac: 0.06 },
  ];

  const numRings = rings.length;

  for (let rIdx = 0; rIdx < numRings; rIdx++) {
    const p = rings[rIdx];
    const baseRx = p.rFrac * radiusX;
    const baseRz = p.rFrac * radiusZ;
    const baseY = p.yFrac < 0 ? p.yFrac * depth : p.yFrac * rimHeight;

    for (let s = 0; s < segments; s++) {
      const theta = (s / segments) * Math.PI * 2;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);

      const frontScoop = p.yFrac > 0 ? Math.max(0.4, 1.0 + pitchBias * (-cosT)) : 1.0;
      const bankScoop = p.yFrac > 0 ? Math.max(0.4, 1.0 + rollBias * sinT) : 1.0;

      const rNoise = 1 + 0.12 * Math.sin(theta * 3.5 + rIdx * 1.2) + 0.06 * Math.cos(theta * 6.0);
      const yNoise = 1 + 0.15 * Math.sin(theta * 4.0 + rIdx * 2.0);

      const curX = cosT * baseRx * (rIdx === 0 ? 0 : rNoise);
      const curZ = sinT * baseRz * (rIdx === 0 ? 0 : rNoise);
      const curY = baseY * (p.yFrac === 0 ? 1 : yNoise * frontScoop * bankScoop);

      positions.push(curX, curY, curZ);
    }
  }

  for (let rIdx = 0; rIdx < numRings - 1; rIdx++) {
    const rowA = rIdx * segments;
    const rowB = (rIdx + 1) * segments;

    for (let s = 0; s < segments; s++) {
      const nextS = (s + 1) % segments;
      const p0 = rowA + s;
      const p1 = rowA + nextS;
      const p2 = rowB + s;
      const p3 = rowB + nextS;

      indices.push(p0, p2, p1);
      indices.push(p1, p2, p3);
    }
  }

  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createVolumetricTrenchGeo(pathPts: { x: number; y: number; z: number }[], width: number, depth: number, bermHeight: number) {
  if (pathPts.length < 2) return new THREE.BufferGeometry();
  const geo = new THREE.BufferGeometry();
  const positions: number[] = [];
  const indices: number[] = [];

  const prof = [
    { n: -1.0, y: 0.04 },
    { n: -0.72, y: bermHeight },
    { n: -0.38, y: -depth * 0.4 },
    { n: 0.0, y: -depth },
    { n: 0.38, y: -depth * 0.4 },
    { n: 0.72, y: bermHeight },
    { n: 1.0, y: 0.04 },
  ];
  const numP = prof.length;

  for (let i = 0; i < pathPts.length; i++) {
    const cur = pathPts[i];
    const prev = pathPts[Math.max(0, i - 1)];
    const next = pathPts[Math.min(pathPts.length - 1, i + 1)];
    const fwd = new THREE.Vector3(next.x - prev.x, 0, next.z - prev.z).normalize();
    if (fwd.lengthSq() < 0.001) fwd.set(0, 0, -1);
    const normal = new THREE.Vector3(-fwd.z, 0, fwd.x);

    for (let p = 0; p < numP; p++) {
      const item = prof[p];
      const lat = item.n * (width * 0.5);
      const px = cur.x + normal.x * lat;
      const py = cur.y + item.y;
      const pz = cur.z + normal.z * lat;
      positions.push(px, py, pz);
    }
  }

  for (let i = 0; i < pathPts.length - 1; i++) {
    const rowA = i * numP;
    const rowB = (i + 1) * numP;

    for (let p = 0; p < numP - 1; p++) {
      const a = rowA + p;
      const b = rowA + p + 1;
      const c = rowB + p;
      const d = rowB + p + 1;

      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// ---------------- Aircraft builder (Piece-by-Piece Modular Infrastructure) ----------------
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
  const matFus = new THREE.MeshPhongMaterial({ color: model.livery.fuselage, specular: "#505861", shininess: 38 });
  const matTail = new THREE.MeshLambertMaterial({ color: model.livery.tail, side: THREE.DoubleSide });
  const matStripe = new THREE.MeshLambertMaterial({ color: model.livery.stripe });
  const matDark = new THREE.MeshLambertMaterial({ color: "#1a1f2a" });
  const matEng = new THREE.MeshLambertMaterial({ color: "#c9c9cf" });
  const matWing = new THREE.MeshLambertMaterial({ color: "#c2c4c9", side: THREE.DoubleSide });
  const matCtrl = new THREE.MeshLambertMaterial({ color: "#a9abb0", side: THREE.DoubleSide });

  // 1. Nose & Radome Section
  const noseGroup = new THREE.Group();
  const profile = [[1,0],[.99,.027],[.95,.052],[.86,.079],[.71,.107],[.52,.133],[.31,.15],[.12,.158],[0,.16]];
  const nose = new THREE.Mesh(new THREE.LatheGeometry(
    profile.map(([radius, station]) => new THREE.Vector2(radius*r,station*L)),32),matFus);
  nose.rotation.x = -Math.PI / 2;
  nose.position.z = -L * .31;
  noseGroup.add(nose);
  const cockpit = new THREE.Mesh(new THREE.SphereGeometry(1,32,16),matDark);
  cockpit.scale.set(.81*r,.22*r,.055*L);
  cockpit.position.set(0,.42*r,-.389*L);
  noseGroup.add(cockpit);
  group.add(noseGroup);
  if(model.key === "B747"){
    const upper = new THREE.Mesh(new THREE.SphereGeometry(1,28,16),matFus);
    upper.scale.set(.81*r,.64*r,.192*L);
    upper.position.set(0,.73*r,-.224*L);
    group.add(upper);
  }

  // 3. Center Fuselage
  // Wrap the markings around the barrel, with upright text on each side.
  const paint = document.createElement("canvas");
  paint.width = 1024;
  paint.height = 2048;
  const ink = paint.getContext("2d")!;
  ink.fillStyle = model.livery.fuselage;
  ink.fillRect(0,0,1024,2048);
  for(const side of [-1,1]){
    ink.save();
    ink.translate(side > 0 ? 256 : 768,1024);
    ink.rotate(-side*Math.PI/2);
    ink.fillStyle = model.livery.stripe;
    ink.fillRect(-1024,0,2048,32);
    ink.fillStyle = "#213654";
    ink.fillRect(-1024,37,2048,6);
    ink.font = "bold italic 48px Arial";
    ink.fillText("BLACKBOX",side>0 ? 480 : -765,-89);
    ink.font = "bold 31px monospace";
    ink.fillText(model.key,side>0 ? -756 : 660,-91);
    for(const pos of [-864,864]){
      ink.fillStyle = model.livery.fuselage;
      ink.strokeStyle = "#516071";
      ink.lineWidth = 5;
      ink.beginPath();
      ink.roundRect(pos-35,-102,70,180,13);
      ink.fill();
      ink.stroke();
      ink.fillStyle = "#233348";
      ink.fillRect(pos-12,-30,24,6);
    }
    ink.restore();
  }
  const skin = matFus.clone();
  skin.color.set("#ffffff");
  skin.map = new THREE.CanvasTexture(paint);
  skin.map.colorSpace = THREE.SRGBColorSpace;
  skin.map.anisotropy = 4;
  const fus = new THREE.Mesh(new THREE.CylinderGeometry(r, r, L * 0.62, 32), skin);
  fus.rotation.x = -Math.PI / 2;
  group.add(fus);

  // 4. Windows & Cheatline
  const windows = new THREE.Group();
  for (const sgn of [-1, 1]) {
    const count = Math.round(L * 0.58 / 0.78);
    const win = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 8, 8), matDark, count);
    for (let i = 0; i < count; i++) {
      const z = L * 0.58 * (i / (count - 1) - 0.5);
      win.setMatrixAt(i, new THREE.Matrix4().makeScale(0.11, 0.23, 0.16)
        .setPosition(sgn * r * 0.94, r * 0.32, z));
    }
    windows.add(win);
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
  for (const side of [-1, 1]) {
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 6),
      new THREE.MeshBasicMaterial({ color: side < 0 ? 0xff3828 : 0x35ff87 }));
    lamp.position.copy(side < 0 ? wletL.position : wletR.position);
    lamp.position.z -= cr * 0.15;
    (side < 0 ? wingL : wingR).add(lamp);
  }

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

  for (const side of [-1,1]) {
    for(let j=0;j<3;j++){
      const bar = new THREE.Mesh(new THREE.BoxGeometry(.025*r,fh*.077,fcr*(.45-.075*j)),
        model.livery.tail === model.livery.stripe ? matFus : matStripe);
      bar.position.set(side*.09*r, r*.8 + fh*(.36+.13*j), fRootZ+fcr*(.59+.064*j));
      fin.add(bar);
    }
  }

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
    // Fan disk and raised metallic intake lip.
    const rim = new THREE.Mesh(new THREE.TorusGeometry(er*.86,er*.073,8,32),matWing);
    rim.position.z = -el/2-.17;
    g.add(rim);
    const rotor = new THREE.Mesh(new THREE.CircleGeometry(er*.79,32),matDark);
    rotor.rotation.y = Math.PI;
    rotor.position.z = -el/2-.26;
    const blades = new THREE.InstancedMesh(new THREE.BoxGeometry(er*.082,er*.54,.035),matCtrl,18);
    for(let j=0;j<18;j++){
      blades.setMatrixAt(j,new THREE.Matrix4().makeRotationZ(j*Math.PI/9)
        .multiply(new THREE.Matrix4().makeTranslation(0,er*.47,.035))
        .multiply(new THREE.Matrix4().makeRotationZ(.26)));
    }
    rotor.add(blades);
    g.add(rotor);
    spinners.push(rotor);
    const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(er*.74,er*.58,el*.27,24),matDark);
    exhaust.rotation.x = -Math.PI/2;
    exhaust.position.z = el*.57;
    g.add(exhaust);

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
  const tire = new THREE.CylinderGeometry(r*.24,r*.24,r*.16,20);
  const hub = new THREE.CylinderGeometry(r*.125,r*.125,r*.18,14);
  const createGearAssembly = (x: number, z: number) => {
    const g = new THREE.Group();
    g.position.set(x,-r*.72,z);
    const reach = model.span*.104-r*.96;
    const strut = new THREE.Mesh(new THREE.CylinderGeometry(r*.052,r*.067,reach,10),matWing);
    strut.position.y = -reach/2;
    g.add(strut);
    for(const side of [-1,1]){
      for(const wheel of [new THREE.Mesh(tire,matDark),new THREE.Mesh(hub,matCtrl)]){
        wheel.rotation.z = Math.PI/2;
        wheel.position.set(side*r*.13,-reach,0);
        g.add(wheel);
      }
    }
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
    ctx.fillStyle = "#687854"; ctx.fillRect(0, 0, N, N);
    const greens = ["#687e50", "#526848", "#718655", "#82915e", "#909952", "#aaa15f", "#788246", "#617954", "#bcad77"];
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
      const wy = shoreline(wx);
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
    ctx.ellipse(bx, by, 4500 / mPerPx, 4500 / mPerPx, 0.6, 0, Math.PI * 2); ctx.fill();
  } else if (type === "ocean") {
    drawWater(0, 0, N, N);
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
  const detail = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 1024;
    const ctx = c.getContext("2d")!;
    const rand = mulberry32(317);
    ctx.fillStyle = "#e4e4e4";
    ctx.fillRect(0,0,1024,1024);
    for(let y=0; y<1024; y+=128){
      for(let x=0; x<1024; x+=128){
        ctx.save();
        ctx.translate(x+64,y+64);
        if(rand()>.5) ctx.rotate(Math.PI/2);
        const shade = Math.floor(205+rand()*50);
        ctx.fillStyle = "rgb("+shade+","+shade+","+shade+")";
        ctx.fillRect(-64,-64,128,128);
        ctx.fillStyle = "#17291520";
        for(let i=-64;i<64;i+=4) ctx.fillRect(i,-64,1,128);
        ctx.fillStyle = "#25302155";
        ctx.fillRect(-64,-64,2,128);
        ctx.fillRect(-64,-64,128,1);
        ctx.restore();
      }
    }
    for(let i=0;i<64000;i++){
      ctx.fillStyle = rand()<.5 ? "#ffffff30" : "#22332230";
      ctx.fillRect(rand()*1024,rand()*1024,2,2);
    }
    const map = new THREE.CanvasTexture(c);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.anisotropy = 4;
    return map;
  },[]);
  useEffect(()=>()=>detail.dispose(),[detail]);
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
        <meshLambertMaterial map={tex} onBeforeCompile={shader => {
          shader.uniforms.surface = { value:detail };
          shader.fragmentShader = "uniform sampler2D surface;\n"+shader.fragmentShader.replace(
            "#include <map_fragment>",
            `#include <map_fragment>
            float land = smoothstep(-0.02,0.04,diffuseColor.g-diffuseColor.b);
            float rows = texture2D(surface,vMapUv*35.).r;
            diffuseColor.rgb *= mix(1., .28 + rows*.84,land);`
          );
        }} />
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

// ---------------- Independent Particle Planes Explosion System ----------------
// Explosions are attached to independent billboard particle planes in world space with Wind Advection
interface ParticlePlaneItem {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: number;
  rotSpeed: number;
  scale: number;
  baseScale: number;
  maxScale: number;
  age: number;
  life: number;
  color: THREE.Color;
}

const EP = 70;
function ParticlePlanesExplosion({ rec, timeRef }: { rec: FlightRecording; timeRef: React.MutableRefObject<number> }) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const { camera } = useThree();
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const particles = useRef<ParticlePlaneItem[]>([]);
  const lastEmitTime = useRef(-1);
  const hasInitialBurst = useRef(false);

  useEffect(() => {
    particles.current = Array.from({ length: EP }, () => ({
      active: false,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      rot: 0,
      rotSpeed: 0,
      scale: 1,
      baseScale: 2,
      maxScale: 24,
      age: 0,
      life: 4.5,
      color: new THREE.Color(),
    }));
    hasInitialBurst.current = false;
    lastEmitTime.current = -1;
  }, [rec]);

  useFrame((_, delta) => {
    const t = timeRef.current;
    const mesh = meshRef.current;
    if (!mesh || particles.current.length !== EP) return;

    const crashT = rec.crashTime;
    const isCatastrophic = crashT !== undefined && (sampleAt(rec, crashT).hasFireball ?? true);

    if (isCatastrophic && t >= crashT && !hasInitialBurst.current) {
      hasInitialBurst.current = true;
      const f = sampleAt(rec, crashT);
      const groundY = rec.terrainElevation * FT2M;

      for (let i = 0; i < 40; i++) {
        const p = particles.current[i];
        p.active = true;
        p.age = 0;
        p.life = 3.8 + Math.random() * 3.2;
        p.baseScale = 3 + Math.random() * 4;
        p.maxScale = 22 + Math.random() * 26;
        p.rot = Math.random() * Math.PI * 2;
        p.rotSpeed = (Math.random() - 0.5) * 1.5;

        p.pos.set(
          f.x + (Math.random() - 0.5) * 14,
          groundY + 1.5 + Math.random() * 4,
          -f.y + (Math.random() - 0.5) * 14
        );

        const hdg = f.hdg * D2R;
        const forwardSpeed = f.gs * 0.5144 * 0.35;
        p.vel.set(
          Math.sin(hdg) * forwardSpeed + (Math.random() - 0.5) * 14 + WIND_DIR.x * 0.45,
          3.5 + Math.random() * 7,
          -Math.cos(hdg) * forwardSpeed + (Math.random() - 0.5) * 14 + WIND_DIR.z * 0.45
        );
      }
    }

    if (isCatastrophic && t >= (crashT ?? 0) && t - (crashT ?? 0) < 10.0) {
      if (t - lastEmitTime.current > 0.14) {
        lastEmitTime.current = t;
        const f = sampleAt(rec, t);
        const groundY = rec.terrainElevation * FT2M;

        if (f.gs > 6) {
          for (let k = 40; k < EP; k++) {
            const p = particles.current[k];
            if (!p.active || p.age >= p.life) {
              p.active = true;
              p.age = 0;
              p.life = 3.0 + Math.random() * 2.5;
              p.baseScale = 2.5 + Math.random() * 3;
              p.maxScale = 16 + Math.random() * 18;
              p.rot = Math.random() * Math.PI * 2;
              p.rotSpeed = (Math.random() - 0.5) * 2;
              p.pos.set(f.x + (Math.random() - 0.5) * 8, groundY + 1.5 + Math.random() * 2, -f.y + (Math.random() - 0.5) * 8);
              p.vel.set(
                (Math.random() - 0.5) * 6 + WIND_DIR.x * 0.35,
                3.0 + Math.random() * 5,
                (Math.random() - 0.5) * 6 + WIND_DIR.z * 0.35
              );
              break;
            }
          }
        }
      }
    }

    const dt = Math.min(0.08, delta);
    for (let i = 0; i < EP; i++) {
      const p = particles.current[i];
      if (!p.active) {
        dummy.position.set(0, -2000, 0);
        dummy.scale.setScalar(0.0001);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        continue;
      }

      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        continue;
      }

      p.vel.x += (WIND_DIR.x * 0.4 - p.vel.x * 0.15) * dt;
      p.vel.z += (WIND_DIR.z * 0.4 - p.vel.z * 0.15) * dt;
      p.vel.y += (2.2 - p.vel.y * 0.18) * dt;

      p.pos.addScaledVector(p.vel, dt);
      p.rot += p.rotSpeed * dt;

      const prog = p.age / p.life;
      p.scale = p.baseScale + (p.maxScale - p.baseScale) * Math.pow(prog, 0.45);

      if (prog < 0.25) {
        p.color.setHSL(0.12 - 0.05 * (prog / 0.25), 1.0, 0.85 - 0.3 * (prog / 0.25));
      } else if (prog < 0.65) {
        const k = (prog - 0.25) / 0.4;
        p.color.setHSL(0.07 - 0.04 * k, 1.0, 0.55 - 0.35 * k);
      } else {
        const k = (prog - 0.65) / 0.35;
        p.color.setHSL(0.03, 0.3 * (1 - k), 0.2 * (1 - k));
      }

      dummy.position.copy(p.pos);
      dummy.scale.setScalar(p.scale);
      dummy.quaternion.copy(camera.quaternion);
      dummy.rotateZ(p.rot);
      dummy.updateMatrix();

      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, p.color);
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  });

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, EP]}>
      <circleGeometry args={[1, 10]} />
      <meshBasicMaterial transparent opacity={0.88} depthWrite={false} blending={THREE.AdditiveBlending} />
    </instancedMesh>
  );
}

// ---------------- Ground Smoke & Dissipating Clouds (Realistic Non-Vertical Wind & Vorticity) ----------------
function CrashEffects({ rec, timeRef, model }: { rec: FlightRecording; timeRef: React.MutableRefObject<number>; model: AircraftModel }) {
  const crashT = rec.crashTime;
  const crashFrame = useMemo(() => (crashT !== undefined ? sampleAt(rec, crashT) : null), [rec, crashT]);
  const groupRef = useRef<THREE.Group>(null);
  const smokeRef = useRef<THREE.InstancedMesh>(null);
  const debrisRef = useRef<THREE.InstancedMesh>(null);
  const scorchRef = useRef<THREE.Mesh>(null);
  const SM = 75, DB = 80;

  const rnd = useMemo(() => {
    const r = mulberry32(99);
    const smoke = Array.from({ length: SM }, () => ({
      dx: (r() - 0.5) * 60,
      dz: (r() - 0.5) * 60,
      vy: 4 + r() * 9,
      ph: r() * 10,
      sz: 10 + r() * 22,
      swirlSpeed: 1.2 + r() * 1.8,
      swirlRadius: 1.8 + r() * 2.5,
    }));
    const debris = Array.from({ length: DB }, () => ({
      vx: (r() - 0.5) * 95,
      vy: 14 + r() * 55,
      vz: (r() - 0.5) * 95,
      rx: r() * 6,
      ry: r() * 6,
      sz: 0.8 + r() * 3.5,
      spin: (r() - 0.5) * 10,
    }));
    return { smoke, debris };
  }, []);

  const dummy = useMemo(() => new THREE.Object3D(), []);
  const groundY = rec.terrainElevation * FT2M;

  useFrame(() => {
    if (!groupRef.current || !crashFrame || crashT === undefined) return;
    const t = timeRef.current;
    const dtc = t - crashT;
    const g = groupRef.current;
    if (dtc < 0) { g.visible = false; return; }
    g.visible = true;

    const curFrame = sampleAt(rec, t);
    const px = curFrame.x, pz = -curFrame.y;
    g.position.set(px, groundY, pz);

    const sm = smokeRef.current!;
    const smokeDisperseTime = 24.0;
    const smokeFade = Math.max(0, 1 - dtc / smokeDisperseTime);

    for (let i = 0; i < SM; i++) {
      const p = rnd.smoke[i];
      const cycle = 9.5;
      const age = ((dtc + p.ph) % cycle);
      const startedYet = dtc + p.ph >= 0;
      const k = age / cycle;

      const y = 1.5 + (p.vy * 1.4) * Math.pow(age, 0.72);
      const windFactor = Math.min(3.2, 0.5 + y * 0.04);
      const driftX = (WIND_DIR.x * windFactor) * age;
      const driftZ = (WIND_DIR.z * windFactor) * age;

      const swirlAng = age * p.swirlSpeed + p.ph;
      const swirlR = Math.pow(age, 1.15) * p.swirlRadius;
      const vortexX = Math.cos(swirlAng) * swirlR;
      const vortexZ = Math.sin(swirlAng) * swirlR;

      const sc = startedYet ? p.sz * (0.45 + 3.0 * k) * smokeFade : 0.001;
      dummy.position.set(p.dx + driftX + vortexX, y, p.dz + driftZ + vortexZ);
      dummy.scale.setScalar(sc);
      dummy.updateMatrix();
      sm.setMatrixAt(i, dummy.matrix);
    }
    sm.instanceMatrix.needsUpdate = true;
    (sm.material as THREE.MeshLambertMaterial).opacity = Math.min(0.78, 0.2 + dtc * 0.2) * smokeFade;

    const db = debrisRef.current!;
    for (let i = 0; i < DB; i++) {
      const p = rnd.debris[i];
      const tt = Math.min(dtc, 12);
      let x = p.vx * tt * 0.4, z = p.vz * tt * 0.4;
      let y = p.vy * tt - 0.5 * 9.81 * tt * tt;
      if (y < 0) {
        y = p.sz * 0.4;
      }
      dummy.position.set(x, y + 0.3, z);
      dummy.rotation.set(p.rx + p.spin * tt, p.ry + p.spin * tt * 0.7, 0);
      dummy.scale.setScalar(p.sz);
      dummy.updateMatrix();
      db.setMatrixAt(i, dummy.matrix);
    }
    db.instanceMatrix.needsUpdate = true;

    const sc = scorchRef.current!;
    const scs = Math.min(1, dtc / 1.5);
    sc.scale.set(1 + scs * 2.8, 1 + scs * 1.6, 1);
    sc.position.set(0, 0.4, 0);
  });

  if (!crashFrame) return null;
  const L = FUSELAGE_LEN[model.key] ?? 45;
  return (
    <group ref={groupRef} visible={false}>
      <instancedMesh ref={smokeRef} args={[undefined, undefined, SM]}>
        <sphereGeometry args={[1, 8, 6]} />
        <meshLambertMaterial color="#2a2a2c" transparent opacity={0.7} depthWrite={false} />
      </instancedMesh>
      <instancedMesh ref={debrisRef} args={[undefined, undefined, DB]}>
        <boxGeometry args={[1, 0.4, 1.6]} />
        <meshLambertMaterial color="#9a9a9e" />
      </instancedMesh>
      <mesh ref={scorchRef} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[L * 1.4, 24]} />
        <meshBasicMaterial color="#141210" transparent opacity={0.88} />
      </mesh>
    </group>
  );
}

// ---------------- Water Landing Effects: Particles of Waves & White Foam Plumes ----------------
const W_RINGS = 35;
const W_FOAM = 45;
interface WaveRingItem {
  active: boolean;
  x: number;
  z: number;
  radius: number;
  maxRadius: number;
  age: number;
  life: number;
}

function WaterLandingEffects({ rec, timeRef }: { rec: FlightRecording; timeRef: React.MutableRefObject<number> }) {
  const ringsRef = useRef<THREE.InstancedMesh>(null);
  const foamRef = useRef<THREE.InstancedMesh>(null);
  const waveItems = useRef<WaveRingItem[]>([]);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const lastEmitT = useRef(-1);
  const groundY = rec.terrainElevation * FT2M;
  const isOceanOrWater = rec.terrain === "ocean" || rec.terrain === "coastal";

  useEffect(() => {
    waveItems.current = Array.from({ length: W_RINGS }, () => ({
      active: false,
      x: 0,
      z: 0,
      radius: 2,
      maxRadius: 45,
      age: 0,
      life: 5.5,
    }));
    lastEmitT.current = -1;
  }, [rec]);

  useFrame(({ clock }, delta) => {
    if (!isOceanOrWater || waveItems.current.length !== W_RINGS) return;
    const t = timeRef.current;
    const f = sampleAt(rec, t);
    const onWater = f.floatingOnWater || (rec.terrain === "ocean" && (f.onGround || f.crashed));

    if (onWater && (f.gs > 1 || t < (rec.crashTime ?? 0) + 15)) {
      if (t - lastEmitT.current > 0.18) {
        lastEmitT.current = t;
        for (let i = 0; i < W_RINGS; i++) {
          const w = waveItems.current[i];
          if (!w.active || w.age >= w.life) {
            w.active = true;
            w.age = 0;
            w.life = 4.5 + Math.random() * 2.5;
            w.x = f.x + (Math.random() - 0.5) * 6;
            w.z = -f.y + (Math.random() - 0.5) * 6;
            w.radius = 3 + Math.random() * 3;
            w.maxRadius = 35 + Math.random() * 30;
            break;
          }
        }
      }
    }

    const dt = Math.min(0.08, delta);
    const rMesh = ringsRef.current;
    if (rMesh) {
      for (let i = 0; i < W_RINGS; i++) {
        const w = waveItems.current[i];
        if (!w.active) {
          dummy.position.set(0, -2000, 0);
          dummy.scale.setScalar(0.0001);
          dummy.updateMatrix();
          rMesh.setMatrixAt(i, dummy.matrix);
          continue;
        }

        w.age += dt;
        if (w.age >= w.life) {
          w.active = false;
          continue;
        }

        const prog = w.age / w.life;
        const curR = w.radius + (w.maxRadius - w.radius) * Math.pow(prog, 0.7);

        dummy.position.set(w.x, groundY + 0.12, w.z);
        dummy.rotation.set(-Math.PI / 2, 0, 0);
        dummy.scale.set(curR, curR, 1);
        dummy.updateMatrix();
        rMesh.setMatrixAt(i, dummy.matrix);
      }
      rMesh.instanceMatrix.needsUpdate = true;
    }

    const fMesh = foamRef.current;
    if (fMesh) {
      for (let i = 0; i < W_FOAM; i++) {
        if (!onWater) {
          dummy.position.set(0, -2000, 0);
          dummy.scale.setScalar(0.0001);
          dummy.updateMatrix();
          fMesh.setMatrixAt(i, dummy.matrix);
        } else {
          const hdg = f.hdg * D2R;
          const sgn = i % 2 === 0 ? 1 : -1;
          const lateral = sgn * (2 + (i / W_FOAM) * 12 + (Math.random() - 0.5) * 2);
          const aft = -(i / W_FOAM) * 38;
          const fx = f.x + Math.cos(hdg) * lateral - Math.sin(hdg) * aft;
          const fz = -f.y + Math.sin(hdg) * lateral + Math.cos(hdg) * aft;
          const bob = Math.sin(clock.elapsedTime * 2.4 + i) * 0.12;

          dummy.position.set(fx, groundY + 0.15 + bob, fz);
          dummy.rotation.set(-Math.PI / 2, 0, (i * 1.3) % (Math.PI * 2));
          dummy.scale.set(2.5 + (i / W_FOAM) * 3.5, 2.5 + (i / W_FOAM) * 3.5, 1);
          dummy.updateMatrix();
          fMesh.setMatrixAt(i, dummy.matrix);
        }
      }
      fMesh.instanceMatrix.needsUpdate = true;
    }
  });

  if (!isOceanOrWater) return null;
  return (
    <group>
      <instancedMesh ref={ringsRef} args={[undefined, undefined, W_RINGS]}>
        <ringGeometry args={[0.93, 1.0, 36]} />
        <meshBasicMaterial color="#e2f6ff" transparent opacity={0.65} depthWrite={false} blending={THREE.AdditiveBlending} side={THREE.DoubleSide} />
      </instancedMesh>
      <instancedMesh ref={foamRef} args={[undefined, undefined, W_FOAM]}>
        <circleGeometry args={[1, 12]} />
        <meshBasicMaterial color="#f8fcff" transparent opacity={0.75} depthWrite={false} side={THREE.DoubleSide} />
      </instancedMesh>
    </group>
  );
}

// ---------------- Real 3D Volumetric Dirt Damage: Physically Timed & Attitude Oriented ----------------
const DIRT_CHUNKS = 110;
const DIRT_SLABS = 60;
interface DirtChunkItem {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  spin: number;
  scale: number;
  age: number;
  life: number;
}

interface ElementImpactSite {
  name: string;
  x: number;
  z: number;
  radius: number;
  depth: number;
  rimHeight: number;
  landT: number;
}

function DirtCrashDamageEffects({ rec, timeRef, model }: { rec: FlightRecording; timeRef: React.MutableRefObject<number>; model: AircraftModel }) {
  const damageGroupRef = useRef<THREE.Group>(null);
  const mainCraterRef = useRef<THREE.Mesh>(null);
  const trenchMeshRef = useRef<THREE.Mesh>(null);
  const secCraterRefs = useRef<(THREE.Mesh | null)[]>([]);
  const chunksMesh = useRef<THREE.InstancedMesh>(null);
  const slabsMesh = useRef<THREE.InstancedMesh>(null);

  const chunks = useRef<DirtChunkItem[]>([]);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const hasErupted = useRef(false);
  const lastChunkEmit = useRef(-1);
  const lastTrenchTime = useRef(-1);

  const groundY = rec.terrainElevation * FT2M;
  const isLand = rec.terrain !== "ocean";

  const crashT = rec.crashTime;
  const crashFrame = useMemo(() => (crashT !== undefined ? sampleAt(rec, crashT) : null), [rec, crashT]);

  // Compute ballistic touchdown sites of separated pieces (wings, engines, tail)
  const elemImpacts = useMemo<ElementImpactSite[]>(() => {
    const list: ElementImpactSite[] = [];
    const dragK = 0.08;
    const calcImpact = (name: string, startF: FDRFrame, startT: number, ox: number, oz: number, radius: number, depth: number, rimHeight: number) => {
      const hdg = startF.hdg * D2R;
      const v = startF.gs * 0.5144;
      const vx = Math.sin(hdg) * v, vz = -Math.cos(hdg) * v, vy = (startF.vs * FT2M) / 60;
      let tt = 0.1;
      while (tt < 40) {
        const decay = (1 - Math.exp(-dragK * tt)) / dragK;
        const y = startF.alt * FT2M + vy * decay - 0.5 * 9.81 * tt * tt * 0.55;
        if (y <= groundY + 1.2) {
          list.push({
            name,
            x: startF.x + vx * decay + ox,
            z: -startF.y + vz * decay + oz,
            radius,
            depth,
            rimHeight,
            landT: startT + tt,
          });
          break;
        }
        tt += 0.2;
      }
    };

    const wL = rec.events.find((e) => e.text.includes("LEFT WING") || e.text.includes("BREAKUP"));
    if (wL) calcImpact("LEFT WING", sampleAt(rec, wL.t), wL.t, -18, 0, 30, 2.8, 1.8);

    const wR = rec.events.find((e) => e.text.includes("RIGHT WING") || e.text.includes("BREAKUP"));
    if (wR) calcImpact("RIGHT WING", sampleAt(rec, wR.t), wR.t, 18, 0, 30, 2.8, 1.8);

    const fFin = rec.events.find((e) => e.text.includes("VERTICAL STABILIZER") || e.text.includes("BREAKUP"));
    if (fFin) calcImpact("TAIL FIN", sampleAt(rec, fFin.t), fFin.t, 0, 15, 24, 2.2, 1.5);

    for (let i = 0; i < model.engines; i++) {
      const engEv = rec.events.find((e) => e.text.includes(`ENGINE ${i + 1} SEPARATION`) || e.text.includes("ENGINES SHEARED") || e.text.includes("BREAKUP"));
      if (engEv) calcImpact(`ENGINE ${i + 1}`, sampleAt(rec, engEv.t), engEv.t, (i % 2 ? 1 : -1) * (14 + i * 6), (i - 1) * 8, 20, 3.2, 2.2);
    }

    return list;
  }, [rec, groundY, model.engines]);

  // =========================================================================
  // ---------- FLIGHT DYNAMICS INFLUENCE ON CRATER SHAPE & DEPTH ------------
  // =========================================================================
  const L = FUSELAGE_LEN[model.key] ?? 45;
  const pitchDeg = crashFrame?.pitch ?? 0;
  const rollDeg = crashFrame?.roll ?? 0;
  const hdgRad = (crashFrame?.hdg ?? 0) * D2R;
  const vs = crashFrame?.vs ?? -1200;
  const gs = crashFrame?.gs ?? 140;

  const sinkRateMs = Math.abs(vs * 0.00508);
  const fwdSpeedMs = gs * 0.5144;

  const mainCraterDepth = clamp(sinkRateMs * 0.35 + 2.2, 2.5, 9.5);
  const elongationZ = clamp(1.0 + fwdSpeedMs / 55, 1.0, 2.6);
  const bankAsym = Math.abs(rollDeg) > 6 ? 1.0 + Math.abs(rollDeg) / 45 : 1.0;

  const mainCraterRadiusX = Math.max(28, (model.span * 0.36) * bankAsym);
  const mainCraterRadiusZ = Math.max(34, L * 0.52 * elongationZ);
  const mainCraterRimH = clamp(mainCraterDepth * 0.55, 1.8, 4.2);

  // Pitch bias: front lip pushed higher on nose dive scoop (pitch < 0)
  const pitchBias = clamp(-pitchDeg / 25, -0.4, 0.8);
  // Roll bias: banked side pushed higher
  const rollBias = clamp(rollDeg / 25, -0.6, 0.6);

  const mainCraterGeo = useMemo(() => {
    return createVolumetricCraterGeo(mainCraterRadiusX, mainCraterRadiusZ, mainCraterDepth, mainCraterRimH, pitchBias, rollBias, 36);
  }, [mainCraterRadiusX, mainCraterRadiusZ, mainCraterDepth, mainCraterRimH, pitchBias, rollBias]);

  const secCraterGeos = useMemo(() => {
    return elemImpacts.map((site) => createVolumetricCraterGeo(site.radius, site.radius * 1.1, site.depth, site.rimHeight, 0, 0, 24));
  }, [elemImpacts]);

  const trenchWidth = Math.max(22, model.span * 0.52);

  useEffect(() => {
    chunks.current = Array.from({ length: DIRT_CHUNKS }, () => ({
      active: false,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      rx: 0,
      ry: 0,
      spin: 0,
      scale: 1,
      age: 0,
      life: 6.5,
    }));
    hasErupted.current = false;
    lastChunkEmit.current = -1;
    lastTrenchTime.current = -1;
  }, [rec]);

  useFrame((_, delta) => {
    if (!isLand || !crashFrame || crashT === undefined || chunks.current.length !== DIRT_CHUNKS) return;
    const t = timeRef.current;

    // =========================================================================
    // ---------- STRICT TIMING RULE: CRATERS NEVER EXIST BEFORE IMPACT --------
    // =========================================================================
    if (t < crashT) {
      if (damageGroupRef.current) damageGroupRef.current.visible = false;
      return;
    }
    if (damageGroupRef.current) damageGroupRef.current.visible = true;

    const dtc = t - crashT;

    // 1. Dynamic Main Crater Explosive Excavation
    if (mainCraterRef.current) {
      mainCraterRef.current.visible = true;
      const blastProg = clamp(dtc / 0.45, 0.05, 1.0);
      mainCraterRef.current.position.set(crashFrame.x, groundY, -crashFrame.y);
      mainCraterRef.current.rotation.set(
        clamp(-pitchDeg * D2R * 0.4, -0.35, 0.35),
        -hdgRad,
        clamp(-rollDeg * D2R * 0.4, -0.4, 0.4),
        "YXZ"
      );
      mainCraterRef.current.scale.set(blastProg, blastProg, blastProg);
    }

    // 2. Dynamic Real-Time 3D Trench Plowing
    // Carves along the terrain in real-time as the aircraft slides!
    if (trenchMeshRef.current && (Math.abs(t - lastTrenchTime.current) > 0.14 || lastTrenchTime.current < 0)) {
      lastTrenchTime.current = t;
      const pts: { x: number; y: number; z: number }[] = [];
      const step = Math.max(1, Math.floor(rec.frames.length / 800));

      for (let i = 0; i < rec.frames.length; i += step) {
        const f = rec.frames[i];
        if (f.t >= crashT && f.t <= t) {
          pts.push({ x: f.x, y: groundY, z: -f.y });
        }
        if (f.t > t) break;
      }

      if (pts.length >= 2) {
        const newGeo = createVolumetricTrenchGeo(pts, trenchWidth, mainCraterDepth * 0.42, mainCraterRimH * 0.65);
        if (trenchMeshRef.current.geometry) {
          trenchMeshRef.current.geometry.dispose();
        }
        trenchMeshRef.current.geometry = newGeo;
        trenchMeshRef.current.visible = true;
      } else {
        trenchMeshRef.current.visible = false;
      }
    }

    // 3. Dynamic Secondary Craters for Detached Wings, Engines, and Tail
    elemImpacts.forEach((site, i) => {
      const mesh = secCraterRefs.current[i];
      if (!mesh) return;
      if (t < site.landT) {
        mesh.visible = false;
      } else {
        mesh.visible = true;
        const dtLand = t - site.landT;
        const kBlast = clamp(dtLand / 0.35, 0.08, 1.0);
        mesh.position.set(site.x, groundY, site.z);
        mesh.scale.set(kBlast, kBlast, kBlast);
      }
    });

    // 4. Ballistic Rough Chocolate Dirt Chunks Eruption
    const cMesh = chunksMesh.current;
    if (cMesh && t >= crashT && !hasErupted.current) {
      hasErupted.current = true;
      const fwdSpeed = crashFrame.gs * 0.5144 * 0.45;

      for (let i = 0; i < 65; i++) {
        const c = chunks.current[i];
        c.active = true;
        c.age = 0;
        c.life = 4.5 + Math.random() * 4.5;
        c.x = crashFrame.x + (Math.random() - 0.5) * 24;
        c.y = groundY + 0.6 + Math.random() * 2.5;
        c.z = -crashFrame.y + (Math.random() - 0.5) * 24;
        c.vx = Math.sin(hdgRad) * fwdSpeed + (Math.random() - 0.5) * 28 + WIND_DIR.x * 0.25;
        c.vy = 9 + Math.random() * 32;
        c.vz = -Math.cos(hdgRad) * fwdSpeed + (Math.random() - 0.5) * 28 + WIND_DIR.z * 0.25;
        c.rx = Math.random() * Math.PI * 2;
        c.ry = Math.random() * Math.PI * 2;
        c.spin = (Math.random() - 0.5) * 12;
        c.scale = 1.0 + Math.random() * 2.8;
      }
    }

    // Continuous plowing up of chocolate dirt as wreckage skids
    if (t >= crashT && dtc < 14.0) {
      if (t - lastChunkEmit.current > 0.14) {
        lastChunkEmit.current = t;
        const curF = sampleAt(rec, t);
        if (curF.gs > 5) {
          for (let k = 65; k < DIRT_CHUNKS; k++) {
            const c = chunks.current[k];
            if (!c.active || c.age >= c.life) {
              c.active = true;
              c.age = 0;
              c.life = 3.8 + Math.random() * 3.2;
              c.x = curF.x + (Math.random() - 0.5) * 14;
              c.y = groundY + 0.5;
              c.z = -curF.y + (Math.random() - 0.5) * 14;
              c.vx = (Math.random() - 0.5) * 12;
              c.vy = 6 + Math.random() * 16;
              c.vz = (Math.random() - 0.5) * 12;
              c.rx = Math.random() * Math.PI;
              c.ry = Math.random() * Math.PI;
              c.spin = (Math.random() - 0.5) * 9;
              c.scale = 0.8 + Math.random() * 2.2;
              break;
            }
          }
        }
      }
    }

    const dt = Math.min(0.08, delta);
    if (cMesh) {
      for (let i = 0; i < DIRT_CHUNKS; i++) {
        const c = chunks.current[i];
        if (!c.active) {
          dummy.position.set(0, -2000, 0);
          dummy.scale.setScalar(0.0001);
          dummy.updateMatrix();
          cMesh.setMatrixAt(i, dummy.matrix);
          continue;
        }

        c.age += dt;
        if (c.age >= c.life) {
          c.active = false;
          continue;
        }

        c.vy -= 9.81 * dt;
        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.z += c.vz * dt;

        if (c.y < groundY + c.scale * 0.4) {
          c.y = groundY + c.scale * 0.4;
          c.vx *= 0.6;
          c.vz *= 0.6;
          c.vy = 0;
        }

        dummy.position.set(c.x, c.y, c.z);
        dummy.rotation.set(c.rx + c.spin * c.age, c.ry + c.spin * c.age * 0.7, 0);
        dummy.scale.setScalar(c.scale);
        dummy.updateMatrix();
        cMesh.setMatrixAt(i, dummy.matrix);
      }
      cMesh.instanceMatrix.needsUpdate = true;
    }

    // 5. Displaced 3D Shattered Earth Slabs around Crater Rim
    const sMesh = slabsMesh.current;
    if (sMesh && t >= crashT) {
      for (let i = 0; i < DIRT_SLABS; i++) {
        const theta = (i / DIRT_SLABS) * Math.PI * 2;
        const rad = mainCraterRadiusX * (0.85 + (i % 3) * 0.16);
        const px = crashFrame.x + Math.cos(theta) * rad;
        const pz = -crashFrame.y + Math.sin(theta) * rad;
        const tiltX = (Math.sin(theta) * 0.35);
        const tiltZ = (-Math.cos(theta) * 0.35);

        dummy.position.set(px, groundY + 0.6 + (i % 2) * 0.4, pz);
        dummy.rotation.set(tiltX, theta, tiltZ);
        dummy.scale.set(3.5 + (i % 3) * 1.5, 1.2 + (i % 2) * 0.6, 4.2 + (i % 3) * 1.8);
        dummy.updateMatrix();
        sMesh.setMatrixAt(i, dummy.matrix);
      }
      sMesh.instanceMatrix.needsUpdate = true;
    }
  });

  if (!isLand || !crashFrame || crashT === undefined) return null;

  return (
    <group ref={damageGroupRef} visible={false}>
      {/* 1. REAL 3D VOLUMETRIC MAIN IMPACT CRATER (Attitude & Physics Oriented) */}
      <mesh
        ref={mainCraterRef}
        geometry={mainCraterGeo}
        visible={false}
      >
        <meshLambertMaterial color="#321a0d" flatShading side={THREE.DoubleSide} />
      </mesh>

      {/* 2. REAL 3D VOLUMETRIC GOUGED CANYON TRENCH (Dynamically Extruded in Real Time) */}
      <mesh
        ref={trenchMeshRef}
        visible={false}
      >
        <meshLambertMaterial color="#382012" flatShading side={THREE.DoubleSide} />
      </mesh>

      {/* 3. REAL 3D SECONDARY IMPACT CRATERS (Wings, Engines & Tail Touchdown Sites) */}
      {elemImpacts.map((_site, i) => (
        <mesh
          key={i}
          ref={(el) => { secCraterRefs.current[i] = el; }}
          geometry={secCraterGeos[i]}
          visible={false}
        >
          <meshLambertMaterial color="#2d170a" flatShading side={THREE.DoubleSide} />
        </mesh>
      ))}

      {/* 4. REAL 3D VOLUMETRIC SHATTERED EARTH SLABS */}
      <instancedMesh ref={slabsMesh} args={[undefined, undefined, DIRT_SLABS]}>
        <boxGeometry args={[1, 1, 1]} />
        <meshLambertMaterial color="#422513" flatShading />
      </instancedMesh>

      {/* 5. 3D ROUGH CHOCOLATE DIRT CLODS & BOULDERS */}
      <instancedMesh ref={chunksMesh} args={[undefined, undefined, DIRT_CHUNKS]}>
        <dodecahedronGeometry args={[1, 0]} />
        <meshLambertMaterial color="#381f10" flatShading />
      </instancedMesh>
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

// ---------------- Aircraft + Draggable Interactive Orbit Camera + Vibrations ----------------
function AircraftAndCamera({ rec, timeRef, model, view, onCamInfo }: {
  rec: FlightRecording; timeRef: React.MutableRefObject<number>; model: AircraftModel; view: ViewMode;
  onCamInfo?: (dist: number) => void;
}) {
  const parts = useMemo(() => buildAircraft(model), [model]);
  useEffect(() => () => {
    const material = parts.fus.material;
    if(material instanceof THREE.MeshPhongMaterial) material.map?.dispose();
  }, [parts]);
  const { camera, gl } = useThree();
  const camPos = useRef(new THREE.Vector3());
  const camTarget = useRef(new THREE.Vector3());
  const init = useRef(false);

  const orbitYaw = useRef(0);
  const orbitPitch = useRef(0.2);
  const orbitDist = useRef(1.0);
  const isDragging = useRef(false);
  const lastMousePos = useRef({ x: 0, y: 0 });

  const smokeTrail = useRef<THREE.InstancedMesh>(null);
  const sparksTrail = useRef<THREE.InstancedMesh>(null);
  const waterSprayTrail = useRef<THREE.InstancedMesh>(null);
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
    const el = gl.domElement;
    const onDown = (e: PointerEvent) => {
      isDragging.current = true;
      lastMousePos.current = { x: e.clientX, y: e.clientY };
    };
    const onMove = (e: PointerEvent) => {
      if (!isDragging.current) return;
      const dx = e.clientX - lastMousePos.current.x;
      const dy = e.clientY - lastMousePos.current.y;
      lastMousePos.current = { x: e.clientX, y: e.clientY };
      orbitYaw.current -= dx * 0.007;
      orbitPitch.current = clamp(orbitPitch.current + dy * 0.007, -1.35, 1.35);
    };
    const onUp = () => {
      isDragging.current = false;
    };
    const onWheel = (e: WheelEvent) => {
      orbitDist.current = clamp(orbitDist.current * (1 + e.deltaY * 0.0012), 0.35, 4.0);
    };

    el.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    el.addEventListener("wheel", onWheel, { passive: true });

    return () => {
      el.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      el.removeEventListener("wheel", onWheel);
    };
  }, [gl]);

  useEffect(() => {
    init.current = false;
    trailPts.current = [];
    if (view === "CHASE") {
      orbitYaw.current = 0;
      orbitPitch.current = 0.085;
      orbitDist.current = 1.0;
    } else if (view === "FREE") {
      orbitDist.current = 1.2;
    }
  }, [rec.meta, view]);

  const shadow = useRef<THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>>(null);
  const silhouette = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const ctx = c.getContext("2d")!;
    ctx.filter = "blur(3px)";
    ctx.fillStyle = "#101922";
    ctx.beginPath();
    ctx.ellipse(128,128,12,119,0,0,2*Math.PI);
    ctx.fill();
    for (const sign of [-1,1]) {
      ctx.save();
      ctx.translate(128,0);
      ctx.scale(sign,1);
      ctx.beginPath();
      ctx.moveTo(0,87); ctx.lineTo(124,145); ctx.lineTo(124,158); ctx.lineTo(0,133);
      ctx.moveTo(0,200); ctx.lineTo(54,233); ctx.lineTo(54,241); ctx.lineTo(0,228);
      ctx.fill();
      ctx.restore();
    }
    return new THREE.CanvasTexture(c);
  },[]);
  useEffect(()=>()=>silhouette.dispose(),[silhouette]);
  const cameraTime = useRef(-1);
  useFrame(({ clock }, delta) => {
    const t = timeRef.current;
    const f = sampleAt(rec, t);
    const g = parts.group;
    const y = f.alt * FT2M;
    const groundY = rec.terrainElevation * FT2M;
    const r = parts.L * 0.052;

    const hasWorkingGear = f.gear && ((f.gearIntact?.left ?? true) || (f.gearIntact?.right ?? true));
    const gearH = model.span * 0.104;
    const bellyH = r * 0.95;
    const onGroundY = groundY + (hasWorkingGear ? gearH : bellyH);

    let posY = Math.max(y, (f.onGround || f.crashed) ? onGroundY : groundY + bellyH);

    if (f.floatingOnWater && f.onGround) {
      posY += Math.sin(clock.elapsedTime * 2.2) * 0.22;
    }
    g.position.set(f.x, posY, -f.y);
    if(shadow.current){
      const h = posY-groundY;
      const shade = shadow.current;
      shade.visible = h < 300 && !f.crashed;
      shade.material.opacity = .52 * Math.exp(-h/95);
      shade.position.set(f.x-h*1.29, groundY+(rec.terrain === "airport" ? .62 : .15), -f.y+h*2.05);
      shade.rotation.set(-Math.PI/2,-f.hdg*D2R,0,"YXZ");
      shade.scale.set(model.span*Math.max(.16,Math.abs(Math.cos(f.roll*D2R))),parts.L,1);
    }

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

    g.visible = true;

    parts.noseGroup.visible = view !== "COCKPIT" && f.noseIntact !== false;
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

    const travel = f.gearExtension ?? Number(f.gear);
    const fold = (1 - travel * travel * (3 - 2 * travel)) * Math.PI / 2;
    parts.gearNose.visible = parts.gearLeft.visible = parts.gearRight.visible = travel > .005;
    parts.gearNose.rotation.x = f.gearIntact?.nose === false ? -1.3 : -fold;
    parts.gearLeft.rotation.z = f.gearIntact?.left === false ? 1.25 : fold;
    parts.gearRight.rotation.z = f.gearIntact?.right === false ? -1.25 : -fold;

    parts.rudder.rotation.y = f.rudder * D2R;
    parts.elevL.rotation.x = -f.elev * D2R * 0.8; parts.elevR.rotation.x = -f.elev * D2R * 0.8;
    parts.ailR.rotation.x = -f.ail * D2R; parts.ailL.rotation.x = f.ail * D2R;
    parts.flapL.rotation.x = f.flaps * D2R * 0.9; parts.flapR.rotation.x = f.flaps * D2R * 0.9;

    parts.spoilers.forEach((sp) => {
      sp.rotation.x = -f.spoilers * 48 * D2R;
    });

    parts.spinners.forEach((sp, i) => {
      sp.rotation.z = t * (f.n1[i] ?? 20) * .32;
    });

    const engLost = f.engineFail.every(Boolean) && !f.tailIntact;
    const burnIdx = Math.max(0, f.engineFail.findIndex(Boolean));
    parts.engines.forEach((e, i) => {
      const isDetached = f.engineDetached?.[i] || engLost;
      e.visible = !isDetached;
      const fl = parts.flames[i];
      const burning = f.fire && !f.crashed && i === burnIdx;
      fl.visible = burning;
      if (burning) {
        const s = 0.7 + 0.5 * Math.abs(Math.sin(clock.elapsedTime * 23 + i));
        fl.scale.set(s, 1 + s * 0.6, s);
        fl.rotation.z = (WIND_DIR.x * 0.03);
      }
    });

    const spMesh = sparksTrail.current;
    if (spMesh) {
      const isWater = f.floatingOnWater || rec.terrain === "ocean";
      const sparking = (!isWater && (f.hasSparks || (f.onGround && !hasWorkingGear && f.gs > 5)));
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

    const wsMesh = waterSprayTrail.current;
    if (wsMesh) {
      const spraying = (f.hasWaterSpray || (f.onGround && (f.floatingOnWater || rec.terrain === "ocean") && f.gs > 4));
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
          const sprayY = groundY + 0.5 + Math.random() * 4.5 * Math.min(1, f.gs / 60);
          dummy.position.set(sprayX, sprayY, sprayZ);
          dummy.scale.setScalar(1.5 + (i / WS) * 4.0);
        }
        dummy.updateMatrix();
        wsMesh.setMatrixAt(i, dummy.matrix);
      }
      wsMesh.instanceMatrix.needsUpdate = true;
    }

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
          const dx = WIND_DIR.x * 0.4 * age;
          const dz = WIND_DIR.z * 0.4 * age;
          const dy = (2.2 * Math.pow(age, 0.75));
          dummy.position.set(p.x + dx, p.y + dy, p.z + dz);
          dummy.scale.setScalar(2 + age * 3.5);
        }
        dummy.updateMatrix(); sm.setMatrixAt(i, dummy.matrix);
      }
      sm.instanceMatrix.needsUpdate = true;
    }

    // =========================================================================
    // ---------- ADVANCED CAMERA SYSTEM (CHASE ORBIT, COCKPIT, TAIL, CINEMATIC)
    // =========================================================================
    const hdg = f.hdg * D2R;
    const fwd = new THREE.Vector3(Math.sin(hdg), 0, -Math.cos(hdg));
    const right = new THREE.Vector3(Math.cos(hdg), 0, Math.sin(hdg));
    const acPos = g.position.clone();
    let desired = new THREE.Vector3(), target = acPos.clone();
    const Ls = parts.L;
    const half = model.span / 2;
    const q = new THREE.Quaternion().setFromEuler(g.rotation);

    if (view === "CHASE") {
      const d = Ls * (gl.domElement.clientWidth > gl.domElement.clientHeight ? 1.38 : 1.85) * orbitDist.current;
      const cy = Math.cos(orbitPitch.current);
      const sy = Math.sin(orbitPitch.current);
      const totalHdg = hdg + orbitYaw.current;
      desired = acPos.clone().add(new THREE.Vector3(
        -Math.sin(totalHdg) * d * cy,
        sy * d + Ls * 0.18,
        Math.cos(totalHdg) * d * cy
      ));
      target = acPos.clone().add(new THREE.Vector3(0, Ls * 0.15, 0));
    } else if (view === "FREE") {
      const d = Ls * 2.8 * orbitDist.current;
      const cy = Math.cos(orbitPitch.current);
      const sy = Math.sin(orbitPitch.current);
      desired = acPos.clone().add(new THREE.Vector3(
        Math.sin(orbitYaw.current) * d * cy,
        sy * d + Ls * 0.35,
        Math.cos(orbitYaw.current) * d * cy
      ));
      target = acPos.clone();
    } else if (view === "COCKPIT") {
      const eye = new THREE.Vector3(-r * 0.35, r * 0.52, -(Ls * 0.31 + Ls * 0.05)).applyQuaternion(q);
      desired = acPos.clone().add(eye);
      const look = new THREE.Vector3(0, -0.04, -1000).applyQuaternion(q);
      target = desired.clone().add(look);
    } else if (view === "TAIL_CAM") {
      const fRootZ = Ls * 0.31 + Ls * 0.02;
      const tailTip = new THREE.Vector3(0, r * 0.8 + (Ls * 0.15) * 1.05, fRootZ + (Ls * 0.16) * 0.4).applyQuaternion(q);
      desired = acPos.clone().add(tailTip);
      const look = new THREE.Vector3(0, -r * 0.25, -Ls * 0.5).applyQuaternion(q);
      target = acPos.clone().add(look);
    } else if (view === "WING_CAM") {
      const winPos = new THREE.Vector3(-r * 1.02, r * 0.32, -Ls * 0.05).applyQuaternion(q);
      desired = acPos.clone().add(winPos);
      const look = new THREE.Vector3(-half * 0.7, -r * 0.25, -Ls * 0.02).applyQuaternion(q);
      target = desired.clone().add(look);
    } else if (view === "SIDE") {
      desired = acPos.clone().addScaledVector(right, Ls * (gl.domElement.clientWidth > gl.domElement.clientHeight ? 1.22 : 1.95)).addScaledVector(fwd, Ls * 0.48).add(new THREE.Vector3(0, Ls * 0.35, 0));
      target = acPos.clone();
    } else if (view === "TOWER") {
      desired = towerPos.clone();
      target = acPos.clone();
    } else if (view === "CINEMATIC") {
      const cineCycle = Math.floor(t / 8.5) % 4;
      if (cineCycle === 0) {
        desired = acPos.clone().addScaledVector(fwd, Ls * 3.5).addScaledVector(right, Ls * 1.2).add(new THREE.Vector3(0, 3.5, 0));
        target = acPos.clone();
      } else if (cineCycle === 1) {
        desired = acPos.clone().addScaledVector(fwd, -Ls * 2.0).addScaledVector(right, Ls * 2.2).add(new THREE.Vector3(0, Ls * 0.8, 0));
        target = acPos.clone();
      } else if (cineCycle === 2) {
        desired = acPos.clone().addScaledVector(fwd, -Ls * 3.0).add(new THREE.Vector3(0, Ls * 1.6, 0));
        target = acPos.clone();
      } else {
        desired = acPos.clone().addScaledVector(fwd, Ls * 2.2).addScaledVector(right, -Ls * 0.8).add(new THREE.Vector3(0, Ls * 0.3, 0));
        target = acPos.clone();
      }
    }
    desired.y = Math.max(desired.y, groundY + (view === "COCKPIT" || view === "TAIL_CAM" ? 1 : 3));

    if (t < cameraTime.current || Math.abs(t-cameraTime.current) > .65) init.current = false;
    cameraTime.current = t;
    if (!init.current) { camPos.current.copy(desired); camTarget.current.copy(target); init.current = true; }
    const k = (view === "COCKPIT" || view === "TAIL_CAM" || view === "WING_CAM") ? 1 : view === "TOWER" ? 1 : 1 - Math.exp(-8 * delta);
    camPos.current.lerp(desired, k);
    camTarget.current.lerp(target, (view === "COCKPIT" || view === "TAIL_CAM" || view === "WING_CAM") ? 1 : 1 - Math.exp(-16 * delta));

    // =========================================================================
    // ---------- REALISTIC CAMERA VIBRATIONS (COCKPIT, TAIL, WING) ------------
    // =========================================================================
    const vib = new THREE.Vector3();
    if (view === "COCKPIT" || view === "TAIL_CAM" || view === "WING_CAM") {
      const n1Avg = f.n1.reduce((a, b) => a + b, 0) / Math.max(1, f.n1.length);
      const engVib = (n1Avg / 100) * 0.012;
      const vibHz = clock.elapsedTime * 48;
      vib.x += Math.sin(vibHz) * engVib;
      vib.y += Math.cos(vibHz * 1.3) * engVib;

      const overspeedShake = Math.max(0, (f.ias - 320) / 100);
      const aeroVib = (f.ias / 450) * 0.02 + overspeedShake * 0.07;
      vib.x += (Math.random() - 0.5) * aeroVib;
      vib.y += (Math.random() - 0.5) * aeroVib;
      vib.z += (Math.random() - 0.5) * aeroVib * 0.5;

      if (f.stickShaker || f.aoa > 12.5) {
        const shk = 0.08;
        vib.x += Math.sin(clock.elapsedTime * 65) * shk;
        vib.y += Math.cos(clock.elapsedTime * 55) * shk;
      }

      if (f.onGround) {
        const rumble = Math.min(0.06, (f.gs / 120) * 0.04);
        vib.y += (Math.random() - 0.5) * rumble;
        vib.x += (Math.random() - 0.5) * rumble * 0.5;
      }
    }

    if (rec.crashTime !== undefined) {
      const dtc = t - rec.crashTime;
      if (dtc > 0 && dtc < 2.5 && view !== "TOWER") {
        const a = (2.5 - dtc) * 0.45;
        vib.add(new THREE.Vector3((Math.random() - 0.5) * a, (Math.random() - 0.5) * a, (Math.random() - 0.5) * a));
      }
    }

    camera.position.copy(camPos.current).add(vib);
    if (view === "COCKPIT") {
      camera.quaternion.setFromEuler(g.rotation);
    } else {
      camera.up.set(0, 1, 0);
      camera.lookAt(camTarget.current);
    }

    const pc = camera as THREE.PerspectiveCamera;
    const dist = camera.position.distanceTo(acPos);
    const fovT = view === "TOWER" ? THREE.MathUtils.clamp((2 * Math.atan((Ls * 2.2) / dist) * 180) / Math.PI, 2.5, 50) :
                 view === "COCKPIT" ? 70 :
                 view === "CINEMATIC" ? 40 : 45;
    if (Math.abs(pc.fov - fovT) > 0.05) { pc.fov += (fovT - pc.fov) * (1-Math.exp(-14*delta)); pc.updateProjectionMatrix(); }
    onCamInfo?.(dist);
  });

  return (
    <>
      <primitive object={parts.group} />
      <mesh ref={shadow}>
        <planeGeometry />
        <meshBasicMaterial map={silhouette} transparent depthWrite={false} polygonOffset polygonOffsetFactor={-2} />
      </mesh>
      <instancedMesh ref={smokeTrail} args={[undefined, undefined, TR]}>
        <sphereGeometry args={[1, 6, 5]} />
        <meshLambertMaterial color="#333" transparent opacity={0.55} depthWrite={false} />
      </instancedMesh>
      <instancedMesh ref={sparksTrail} args={[undefined, undefined, SP]}>
        <sphereGeometry args={[0.3, 6, 6]} />
        <meshBasicMaterial color="#ffea55" transparent opacity={0.9} depthWrite={false} />
      </instancedMesh>
      <instancedMesh ref={waterSprayTrail} args={[undefined, undefined, WS]}>
        <sphereGeometry args={[1.5, 6, 6]} />
        <meshLambertMaterial color="#d8efff" transparent opacity={0.65} depthWrite={false} />
      </instancedMesh>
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
    scene.fog = new THREE.Fog(isNight ? "#263652" : "#d4e4ef", 1200, 18500);
    return () => { scene.fog = null; };
  }, [scene, rec.terrain, rec.meta.startTimeUTC]);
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
      style={{ background: "#000", cursor: "grab" }}
    >
      <SceneSetup rec={rec} />
      <Atmosphere night={isNight} time={timeRef} />
      <Districts terrain={rec.terrain} elevation={rec.terrainElevation * FT2M} />
      <ambientLight intensity={isNight ? 0.35 : 0.4} />
      <directionalLight position={[4900, 3800, -7800]} color="#fff1d7" intensity={isNight ? 0.5 : 2.25} />
      <hemisphereLight args={["#bcd9ff", "#817a69", isNight ? 0.2 : 0.95]} />
      <Terrain type={rec.terrain} elevM={rec.terrainElevation * FT2M} rec={rec} />
      <FlightPath rec={rec} />
      <AircraftAndCamera rec={rec} timeRef={timeRef} model={model} view={view} />
      <SeparatedParts rec={rec} timeRef={timeRef} model={model} />
      <ParticlePlanesExplosion rec={rec} timeRef={timeRef} />
      <CrashEffects rec={rec} timeRef={timeRef} model={model} />
      <WaterLandingEffects rec={rec} timeRef={timeRef} />
      <DirtCrashDamageEffects rec={rec} timeRef={timeRef} model={model} />
    </Canvas>
  );
}
