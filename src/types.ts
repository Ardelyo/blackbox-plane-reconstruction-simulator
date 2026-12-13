export type LandingType =
  | "SMOOTH"
  | "NORMAL"
  | "FIRM"
  | "HARD"
  | "BELLY_SLIDE"
  | "WATER_DITCHING"
  | "CRASH_LANDING"
  | "MOUNTAIN_COLLISION"
  | "CATASTROPHIC_IMPACT";

// ---- Flight Data Recorder frame (one sample) ----
export interface FDRFrame {
  t: number;        // seconds from start
  x: number;        // east position (m)
  y: number;        // north position (m)
  alt: number;      // altitude MSL (ft)
  ias: number;      // indicated airspeed (kts)
  gs: number;       // ground speed (kts)
  vs: number;       // vertical speed (ft/min)
  pitch: number;    // deg, nose up +
  roll: number;     // deg, right wing down +
  hdg: number;      // deg magnetic 0-360
  aoa: number;      // angle of attack deg
  beta: number;     // sideslip deg
  // pilot inputs
  column: number;   // -1..1 (aft +)
  wheel: number;    // -1..1 (right +)
  pedal: number;    // -1..1 (right +)
  // surfaces
  elev: number;     // deg
  ail: number;      // deg
  rudder: number;   // deg
  flaps: number;    // deg
  gear: boolean;
  gearExtension?: number; // normalized strut travel, 1 = locked down
  spoilers: number; // 0..1
  // engines
  n1: number[];     // % per engine
  ff: number[];     // fuel flow lb/hr per engine
  tla: number[];    // throttle lever 0..1
  // accelerations
  nz: number;       // vertical g
  ny: number;       // lateral g
  nx: number;       // longitudinal g
  // systems
  ap: boolean;
  at: boolean;
  apMode: string;
  stickShaker: boolean;
  gpws: string;     // "", "PULL UP", "SINK RATE", "TERRAIN"
  masterWarning: boolean;
  // structural - multi-element piece-by-piece fracture
  tailIntact: boolean;
  rudderIntact?: boolean;
  leftWingIntact?: boolean;
  rightWingIntact?: boolean;
  leftHStabIntact?: boolean;
  rightHStabIntact?: boolean;
  noseIntact?: boolean;
  cockpitIntact?: boolean;
  fuselageIntact?: boolean;
  gearIntact?: { nose: boolean; left: boolean; right: boolean };
  engineFail: boolean[];
  engineDetached?: boolean[];
  // visual damage aftermath & environment
  scrapedBelly?: boolean;
  scrapedEngines?: boolean[];
  floatingOnWater?: boolean;
  hasWaterSpray?: boolean;
  fire: boolean;
  hasFireball?: boolean;
  hasSparks?: boolean;
  onGround: boolean;
  crashed: boolean;
  landingQuality?: LandingType;
  event?: string;
}

export type TerrainType = "coastal" | "plains" | "mountain" | "airport" | "ocean";

export interface FlightMeta {
  title: string;
  aircraft: string;
  registration: string;
  operator: string;
  date: string;
  flight: string;
  description?: string;
  startTimeUTC?: string; // "HH:MM:SS"
  engines?: number;
}

export interface FlightRecording {
  meta: FlightMeta;
  model: AircraftModelKey;
  terrain: TerrainType;
  terrainElevation: number; // ft
  frames: FDRFrame[];
  duration: number;
  events: { t: number; text: string; severity: "info" | "caution" | "warning" }[];
  crashTime?: number;
  hz: number;
}

// ---- JSON "script" mode: initial state + control schedule (physics generates the frames) ----
export interface ScriptSegment {
  t: number;           // time (s) at which this segment starts
  column?: number;     // -1..1
  wheel?: number;      // -1..1
  pedal?: number;      // -1..1
  throttle?: number;   // 0..1
  flaps?: number;      // deg
  gear?: boolean;
  spoilers?: number;
  ap?: boolean;        // autopilot on/off
  at?: boolean;        // autothrottle on/off
  apAlt?: number;      // autopilot altitude target (ft)
  apVs?: number;       // autopilot vertical speed target (ft/min) - overrides alt hold
  apHdg?: number;      // autopilot heading target (deg)
  apIas?: number;      // autothrottle speed target (kts)
  // events / failures
  engineFail?: number[];   // indices of engines to fail
  fire?: boolean;
  note?: string;
  // oscillation helpers
  pedalOsc?: { amp: number; period: number };
  wheelOsc?: { amp: number; period: number };
  columnOsc?: { amp: number; period: number };
}

export interface ScriptInitial {
  alt: number;      // ft
  ias: number;      // kts
  hdg: number;      // deg
  pitch?: number;
  roll?: number;
  x?: number;
  y?: number;
  flaps?: number;
  gear?: boolean;
  throttle?: number;
  ap?: boolean;
}

export interface FlightJSON {
  meta: Partial<FlightMeta>;
  terrain?: TerrainType;
  terrainElevation?: number;
  aircraftModel?: AircraftModelKey;
  // Mode A: raw recorder frames (any subset of FDRFrame fields, "t" and "alt" required)
  frames?: Partial<FDRFrame>[];
  // Mode B: physics script
  initial?: ScriptInitial;
  script?: ScriptSegment[];
  duration?: number;
}

export type AircraftModelKey = "A300" | "B737" | "MD11" | "B747" | "A320";

export interface AircraftModel {
  key: AircraftModelKey;
  name: string;
  engines: number;
  mass: number;        // kg
  wingArea: number;    // m^2
  span: number;
  maxThrust: number;   // N per engine
  clAlpha: number;     // per rad
  cl0: number;
  alphaStall: number;  // deg
  cd0: number;
  k: number;
  vsLimit: number;     // lateral load limit for vertical stabilizer (g)
  pitchAuthority: number;
  rollAuthority: number;
  yawAuthority: number;
  vmo: number;         // kts
  livery: { fuselage: string; stripe: string; tail: string };
  engineMount: "wing" | "tail-tri";
}
