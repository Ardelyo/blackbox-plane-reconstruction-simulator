import { useFlightAudio } from "./flightAudio";
import { stallAngle } from "./physics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Scene3D, { type ViewMode } from "./components/Scene3D";
import JsonLoader from "./components/JsonLoader";
import {
  ADI,
  Airspeed,
  Altimeter,
  Bezel,
  EnginePanel,
  HSI,
  RudderPanel,
  StatusLight,
  TailSection,
  VBar,
  YokePanel,
} from "./components/Instruments";
import {
  buildRecording,
  createInitialSimState,
  sampleAt,
  stepSim,
  type Command,
  type SimState,
} from "./physics";
import { SCENARIOS } from "./scenarios";
import { AIRCRAFT, FT2M } from "./aircraft";
import type { AircraftModelKey, FDRFrame, FlightJSON, FlightRecording, TerrainType } from "./types";

const SPEEDS = [0.25, 0.5, 1, 2, 4];
const VIEWS: ViewMode[] = ["CHASE", "COCKPIT", "TAIL_CAM", "WING_CAM", "SIDE", "TOWER", "CINEMATIC", "FREE"];

function fmtClock(start: string | undefined, t: number) {
  const [h, m, s] = (start ?? "00:00:00").split(":").map((v) => parseInt(v, 10) || 0);
  let total = h * 3600 + m * 60 + s + t;
  total = ((total % 86400) + 86400) % 86400;
  const hh = Math.floor(total / 3600), mm = Math.floor((total % 3600) / 60), ss = Math.floor(total % 60);
  return `${String(hh).padStart(2, "0")} : ${String(mm).padStart(2, "0")} : ${String(ss).padStart(2, "0")}`;
}

const fmtT = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;

interface SimPreset {
  id: string;
  name: string;
  aircraft: AircraftModelKey;
  terrain: TerrainType;
  terrainElevation: number;
  initial: {
    alt: number;
    ias: number;
    hdg: number;
    x: number;
    y: number;
    flaps: number;
    gear: boolean;
    ap: boolean;
    throttle: number;
    pitch?: number;
    failedEngines?: number[];
  };
  description: string;
}

const SIM_PRESETS: SimPreset[] = [
  {
    id: "approach",
    name: "FINAL APPROACH — RWY 36 (A320, 1,500 FT)",
    aircraft: "A320",
    terrain: "airport",
    terrainElevation: 0,
    initial: { alt: 1500, ias: 142, hdg: 0, x: 0, y: -7200, flaps: 20, gear: true, ap: false, throttle: 0.48, pitch: 3.5 },
    description: "Configured on 3° glideslope for runway 36. Maintain 140 kts, flare at 30 ft and deploy spoilers on touchdown for a smooth landing.",
  },
  {
    id: "belly-landing",
    name: "EMERGENCY BELLY LANDING (A320, 800 FT)",
    aircraft: "A320",
    terrain: "airport",
    terrainElevation: 0,
    initial: { alt: 800, ias: 135, hdg: 0, x: 0, y: -4500, flaps: 30, gear: false, ap: false, throttle: 0.40, pitch: 3.0 },
    description: "Gear stuck up. Fly stabilized approach, flare smoothly at 20 ft, and slide to a controlled halt with friction sparks (no explosion!).",
  },
  {
    id: "belly-short",
    name: "BELLY LANDING — SHORT FINAL (A320, 65 FT)",
    aircraft: "A320",
    terrain: "airport",
    terrainElevation: 0,
    initial: { alt: 65, ias: 135, hdg: 0, x: 0, y: -100, flaps: 30, gear: false, ap: false, throttle: .40, pitch: 0 },
    description: "Short final with retracted gear. Observe the slide and surface effects.",
  },
  {
    id: "ditching",
    name: "EMERGENCY WATER LANDING (A320, 65 FT)",
    aircraft: "A320",
    terrain: "ocean",
    terrainElevation: 0,
    initial: { alt: 65, ias: 132, hdg: 15, x: 0, y: -100, flaps: 30, gear: false, ap: false, throttle: .18, pitch: 1 },
    description: "Low approach over water. Observe the spray, wake and speed decay at contact.",
  },
  {
    id: "hard-landing",
    name: "HARD LANDING & GEAR COLLAPSE (B737, 155 FT)",
    aircraft: "B737",
    terrain: "airport",
    terrainElevation: 0,
    initial: { alt: 155, ias: 155, hdg: 0, x: 0, y: -280, flaps: 15, gear: true, ap: false, throttle: 0.18, pitch: 0 },
    description: "Short final at a high descent rate. Observe gear compression, collapse and rollout.",
  },
  {
    id: "overspeed-dive",
    name: "OVERSPEED DIVE & STRUCTURAL BREAKUP (B737, FL180)",
    aircraft: "B737",
    terrain: "ocean",
    terrainElevation: 0,
    initial: { alt: 18000, ias: 330, hdg: 180, x: 0, y: 0, flaps: 0, gear: false, ap: false, throttle: 1.0, pitch: -20 },
    description: "Steep full-thrust dive. As airspeed exceeds VMO (340 kts) past 420+ kts, observe progressive piece-by-piece fracture: radome, stabilizers, tail fin, wings, and engines ripping off.",
  },
  {
    id: "cruise",
    name: "FREE FLIGHT CRUISE (B737, 5,000 FT)",
    aircraft: "B737",
    terrain: "coastal",
    terrainElevation: 0,
    initial: { alt: 5000, ias: 250, hdg: 90, x: 0, y: 0, flaps: 0, gear: false, ap: false, throttle: 0.65, pitch: 2.5 },
    description: "Level cruising flight along coastline. Full manual aerobatic freedom.",
  },
  {
    id: "takeoff",
    name: "TAKEOFF ROLL — RWY 36 (A300, 0 FT)",
    aircraft: "A300",
    terrain: "airport",
    terrainElevation: 0,
    initial: { alt: 10, ias: 0, hdg: 0, x: 0, y: 80, flaps: 15, gear: true, ap: false, throttle: 0.0, pitch: 0.0 },
    description: "Holding on runway 36. Advance throttles to 100%, rotate at 145 kts, retract landing gear once positive rate established.",
  },
  {
    id: "mountain",
    name: "MOUNTAIN PASS TRANSIT (B747, 8,500 FT)",
    aircraft: "B747",
    terrain: "mountain",
    terrainElevation: 4100,
    initial: { alt: 8500, ias: 275, hdg: 350, x: 0, y: -2000, flaps: 0, gear: false, ap: false, throttle: 0.68, pitch: 2.0 },
    description: "High terrain mountain valley transit. Watch MSA clearance above 4,100 ft peaks.",
  },
  {
    id: "stress-test",
    name: "TAIL STRESS & SIDESLIP TEST (A300, 2,500 FT)",
    aircraft: "A300",
    terrain: "coastal",
    terrainElevation: 0,
    initial: { alt: 2500, ias: 250, hdg: 220, x: 0, y: 0, flaps: 0, gear: false, ap: false, throttle: 0.70, pitch: 3.0 },
    description: "High dynamic pressure regime. Rapid alternating rudder inputs test vertical stabilizer structural limits.",
  },
  {
    id: "engine-out",
    name: "EMERGENCY APPROACH — ENG 1 OUT (MD11, 2,000 FT)",
    aircraft: "MD11",
    terrain: "airport",
    terrainElevation: 0,
    initial: { alt: 2000, ias: 165, hdg: 0, x: 0, y: -9000, flaps: 15, gear: true, ap: false, throttle: 0.58, pitch: 4.0, failedEngines: [0] },
    description: "Asymmetric thrust emergency approach with Engine 1 failed. Counter yaw with rudder trim and execute safe landing.",
  },
];

export default function App() {
  const [deck, setDeck] = useState("Flight");
  const simClock = useRef({ remainder: 0, ticks: 0 });
  const stick = useRef({ wheel: 0, column: 0, pedal: 0 });
  const [appMode, setAppMode] = useState<"REPLAY" | "SIMULATOR">("REPLAY");

  // ---------- Replay state ----------
  const [scenarioId, setScenarioId] = useState(SCENARIOS[0].id);
  const [customJson, setCustomJson] = useState<FlightJSON | null>(null);
  const [customText, setCustomText] = useState<string | undefined>(undefined);
  const [showLoader, setShowLoader] = useState(false);
  const [view, setView] = useState<ViewMode>("CHASE");
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [uiTime, setUiTime] = useState(0);
  const timeRef = useRef(0);
  const playingRef = useRef(true);
  const speedRef = useRef(1);
  playingRef.current = playing;
  speedRef.current = speed;

  // ---------- Simulator state ----------
  const [presetId, setPresetId] = useState(SIM_PRESETS[0].id);
  const [simModelKey, setSimModelKey] = useState<AircraftModelKey>(SIM_PRESETS[0].aircraft);
  const [simTerrain, setSimTerrain] = useState<TerrainType>(SIM_PRESETS[0].terrain);
  const [simThrottle, setSimThrottle] = useState(SIM_PRESETS[0].initial.throttle);
  const [simFlaps, setSimFlaps] = useState(SIM_PRESETS[0].initial.flaps);
  const [simGear, setSimGear] = useState(SIM_PRESETS[0].initial.gear);
  const [simSpoilers, setSimSpoilers] = useState(0);
  const [simAp, setSimAp] = useState(false);
  const [showHelp, setShowHelp] = useState(false);

  // Live simulation refs
  const simStateRef = useRef<SimState | null>(null);
  const simCmdRef = useRef<Command>({
    column: 0,
    wheel: 0,
    pedal: 0,
    throttle: 0.48,
    flaps: 20,
    gear: true,
    spoilers: 0,
    ap: false,
  });
  const simTimeRef = useRef(0);
  const simFramesRef = useRef<FDRFrame[]>([]);
  const simEventsRef = useRef<FlightRecording["events"]>([]);
  const keysDownRef = useRef<Record<string, boolean>>({});

  // Active recording for Replay mode
  const { rec: replayRec, error: replayError } = useMemo<{ rec: FlightRecording | null; error: string | null }>(() => {
    try {
      const json = customJson ?? SCENARIOS.find((s) => s.id === scenarioId)!.json;
      const r = buildRecording(json);
      if (!r.frames.length) throw new Error("No frames were produced");
      return { rec: r, error: null };
    } catch (e) {
      return { rec: null, error: (e as Error).message };
    }
  }, [scenarioId, customJson]);

  // Simulator live recording container for 3D view and telemetry
  const [simRec, setSimRec] = useState<FlightRecording | null>(null);

  // Initialize Simulator flight from preset
  const initSimulator = useCallback((preset: SimPreset, overrideModel?: AircraftModelKey, overrideTerrain?: TerrainType) => {
    const modelKey = overrideModel ?? preset.aircraft;
    const ac = AIRCRAFT[modelKey] ?? AIRCRAFT.A320;
    const terrain = overrideTerrain ?? preset.terrain;
    const terrainElevFt = preset.terrainElevation;

    const st = createInitialSimState(ac, preset.initial, terrainElevFt);
    if (preset.initial.failedEngines) {
      preset.initial.failedEngines.forEach((idx) => {
        if (idx < ac.engines) st.failed[idx] = true;
      });
    }

    simStateRef.current = st;
    simClock.current = { remainder: 0, ticks: 0 };
    simTimeRef.current = 0;
    stick.current = { wheel: 0, column: 0, pedal: 0 };
    simCmdRef.current = {
      column: 0,
      wheel: 0,
      pedal: 0,
      throttle: preset.initial.throttle,
      flaps: preset.initial.flaps,
      gear: preset.initial.gear,
      spoilers: 0,
      ap: preset.initial.ap,
    };
    setSimThrottle(preset.initial.throttle);
    setSimFlaps(preset.initial.flaps);
    setSimGear(preset.initial.gear);
    setSimSpoilers(0);
    setSimAp(preset.initial.ap);

    simEventsRef.current = [
      { t: 0, text: `FLIGHT SIMULATOR READY — ${preset.name}`, severity: "info" },
    ];
    if (preset.initial.gear) {
      simEventsRef.current.push({ t: 0, text: "LANDING GEAR DOWN AND LOCKED", severity: "info" });
    }
    if (preset.initial.flaps > 0) {
      simEventsRef.current.push({ t: 0, text: `FLAPS EXTENDED TO ${preset.initial.flaps}°`, severity: "info" });
    }

    const initialRec: FlightRecording = {
      meta: {
        title: preset.name,
        aircraft: ac.name,
        registration: "N" + Math.floor(1000 + Math.random() * 9000),
        operator: "Manual Flight Simulator",
        date: new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }).toUpperCase(),
        flight: "SIM-PILOT",
        description: preset.description,
        startTimeUTC: "12:00:00",
        engines: ac.engines,
      },
      model: modelKey,
      terrain,
      terrainElevation: terrainElevFt,
      frames: [],
      duration: 1,
      events: simEventsRef.current,
      hz: 10,
    };

    simFramesRef.current = [];
    setSimRec(initialRec);
    timeRef.current = 0;
    setUiTime(0);
  }, []);

  // When switching to simulator mode or changing preset/model
  useEffect(() => {
    if (appMode === "SIMULATOR") {
      const p = SIM_PRESETS.find((pr) => pr.id === presetId) ?? SIM_PRESETS[0];
      initSimulator(p, simModelKey, simTerrain);
    }
  }, [appMode, presetId, simModelKey, simTerrain, initSimulator]);

  // Reset on new replay recording
  useEffect(() => {
    if (appMode === "REPLAY" && replayRec) {
      timeRef.current = replayRec.frames[0]?.t ?? 0;
      setUiTime(timeRef.current);
      setPlaying(true);
    }
  }, [appMode, replayRec]);

  // Keyboard controls listener for Simulator
  useEffect(() => {
    if (appMode !== "SIMULATOR") return;

    const onKeyDown = (e: KeyboardEvent) => {
      // Ignore typing in inputs or textareas
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;

      keysDownRef.current[e.code] = true;

      // Single-shot toggles
      if (e.code === "KeyG") {
        setSimGear((g) => {
          const next = !g;
          simCmdRef.current.gear = next;
          simEventsRef.current.push({
            t: simTimeRef.current,
            text: next ? "GEAR DOWN SELECTED" : "GEAR UP SELECTED",
            severity: "info",
          });
          return next;
        });
      } else if (e.code === "KeyF") {
        // Flaps extend
        setSimFlaps((f) => {
          const notches = [0, 5, 15, 25, 30, 40];
          const currIdx = notches.findIndex((n) => n >= f);
          const next = currIdx < notches.length - 1 ? notches[currIdx + 1] : notches[notches.length - 1];
          simCmdRef.current.flaps = next;
          simEventsRef.current.push({ t: simTimeRef.current, text: `FLAPS ${next}° EXTENDED`, severity: "info" });
          return next;
        });
      } else if (e.code === "KeyV") {
        // Flaps retract
        setSimFlaps((f) => {
          const notches = [0, 5, 15, 25, 30, 40];
          const currIdx = notches.findIndex((n) => n >= f);
          const next = currIdx > 0 ? notches[currIdx - 1] : 0;
          simCmdRef.current.flaps = next;
          simEventsRef.current.push({ t: simTimeRef.current, text: `FLAPS ${next}° RETRACTED`, severity: "info" });
          return next;
        });
      } else if (e.code === "KeyB" || e.code === "Space") {
        // Spoilers / speedbrake toggle
        e.preventDefault();
        setSimSpoilers((s) => {
          const next = s > 0.5 ? 0 : 1;
          simCmdRef.current.spoilers = next;
          simEventsRef.current.push({
            t: simTimeRef.current,
            text: next ? "SPEEDBRAKES / SPOILERS EXTENDED" : "SPEEDBRAKES RETRACTED",
            severity: "info",
          });
          return next;
        });
      } else if (e.code === "KeyP") {
        setSimAp((ap) => {
          const next = !ap;
          simCmdRef.current.ap = next;
          simEventsRef.current.push({
            t: simTimeRef.current,
            text: next ? "AUTOPILOT CMD ENGAGED" : "AUTOPILOT DISCONNECTED",
            severity: next ? "info" : "caution",
          });
          return next;
        });
      } else if (e.code === "KeyR") {
        const p = SIM_PRESETS.find((pr) => pr.id === presetId) ?? SIM_PRESETS[0];
        initSimulator(p, simModelKey, simTerrain);
      } else if (e.code === "Digit1") setView("CHASE");
      else if (e.code === "Digit2") setView("COCKPIT");
      else if (e.code === "Digit3") setView("TAIL_CAM");
      else if (e.code === "Digit4") setView("WING_CAM");
      else if (e.code === "Digit5") setView("SIDE");
      else if (e.code === "Digit6") setView("TOWER");
      else if (e.code === "Digit7") setView("CINEMATIC");
      else if (e.code === "Digit8") setView("FREE");
    };

    const onKeyUp = (e: KeyboardEvent) => {
      keysDownRef.current[e.code] = false;
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      keysDownRef.current = {};
    };
  }, [appMode, presetId, simModelKey, simTerrain, initSimulator]);

  // Main simulation & playback loop
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let lastUi = 0;


    const loop = (now: number) => {
      const realDt = Math.min(0.08, (now - last) / 1000);
      last = now;

      if (appMode === "REPLAY") {
        if (replayRec && playingRef.current) {
          timeRef.current += realDt * speedRef.current;
          if (timeRef.current >= replayRec.duration) {
            timeRef.current = replayRec.duration;
            setPlaying(false);
          }
        }
        if (now - lastUi > 66) {
          lastUi = now;
          setUiTime(timeRef.current);
        }
      } else if (appMode === "SIMULATOR" && simStateRef.current) {
        // Continuous keyboard flight controls sampling
        const keys = keysDownRef.current;
        let col = 0;
        let whl = 0;
        let ped = 0;

        if (keys["ArrowUp"] || keys["KeyW"]) col -= 0.85; // pitch down
        if (keys["ArrowDown"] || keys["KeyS"]) col += 0.85; // pitch up
        if (keys["ArrowLeft"] || keys["KeyA"]) whl -= 0.85; // roll left
        if (keys["ArrowRight"] || keys["KeyD"]) whl += 0.85; // roll right
        if (keys["KeyQ"] || keys["KeyZ"]) ped -= 0.85; // rudder left
        if (keys["KeyE"] || keys["KeyC"]) ped += 0.85; // rudder right

        // Throttle hold
        if (keys["ShiftLeft"] || keys["ShiftRight"] || keys["BracketRight"]) {
          setSimThrottle((thr) => {
            const next = Math.min(1.0, thr + 0.35 * realDt);
            simCmdRef.current.throttle = next;
            return next;
          });
        }
        if (keys["ControlLeft"] || keys["ControlRight"] || keys["BracketLeft"]) {
          setSimThrottle((thr) => {
            const next = Math.max(0.0, thr - 0.35 * realDt);
            simCmdRef.current.throttle = next;
            return next;
          });
        }

        // Apply joystick/keyboard inputs
        simCmdRef.current.column = col || stick.current.column;
        simCmdRef.current.wheel = whl || stick.current.wheel;
        simCmdRef.current.pedal = ped || stick.current.pedal;

        // Step physics at fixed dt slices
        const ac = AIRCRAFT[simModelKey] ?? AIRCRAFT.A320;
        const groundM = (simRec?.terrainElevation ?? 0) * FT2M;
        const stepDt = 0.02;
        const clock = simClock.current;
        clock.remainder += realDt;

        let latestFrame: FDRFrame | null = null;
        while (clock.remainder + 1e-9 >= stepDt) {
          const dt = stepDt;
          clock.remainder -= dt;
          simTimeRef.current = ++clock.ticks * dt;

          const { frame } = stepSim(
            simStateRef.current,
            simCmdRef.current,
            ac,
            groundM,
            simTerrain,
            dt,
            simTimeRef.current,
            (t, text, severity) => {
              simEventsRef.current.push({ t, text, severity: severity ?? "info" });
            },
          );
          latestFrame = frame;

          if (clock.ticks % 5 === 0) {
            simFramesRef.current.push(frame);
            if (simFramesRef.current.length > 3600) simFramesRef.current.shift();
          }
        }

        if (latestFrame) {
          timeRef.current = simTimeRef.current;
          if (now - lastUi > 50) {
            lastUi = now;
            setUiTime(simTimeRef.current);
            setSimRec((prev) => {
              if (!prev) return null;
              return {
                ...prev,
                frames: simFramesRef.current.length ? simFramesRef.current : [latestFrame!],
                duration: Math.max(1, simTimeRef.current),
                events: [...simEventsRef.current],
                crashTime: prev.crashTime ?? (simStateRef.current?.crashed ? simTimeRef.current : undefined),
              };
            });
          }
        }
      }

      raf = requestAnimationFrame(loop);
    };

    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [appMode, replayRec, simModelKey, simTerrain, simRec?.terrainElevation]);

  const seek = useCallback((t: number) => {
    if (appMode === "REPLAY" && replayRec) {
      timeRef.current = Math.max(replayRec.frames[0].t, Math.min(replayRec.duration, t));
      setUiTime(timeRef.current);
    }
  }, [appMode, replayRec]);

  // Current active recording and frame
  const rec = appMode === "SIMULATOR" ? simRec : replayRec;
  const frame: FDRFrame | null = useMemo(() => {
    if (!rec || !rec.frames.length) return null;
    return sampleAt(rec, uiTime);
  }, [rec, uiTime]);

  const sound = useFlightAudio(frame,rec,appMode === "SIMULATOR" || playing);
  const gearStatus = frame?.gear ? "DOWN" : (frame?.gearExtension ?? 0) > 0.001 ? "TRANSIT" : "UP";
  const engines = rec?.meta.engines ?? frame?.n1.length ?? 2;
  const crashDt = rec?.crashTime !== undefined ? uiTime - rec.crashTime : -1;
  const pastEvents = rec ? rec.events.filter((e) => e.t <= uiTime + 1e-6) : [];
  const recentEvents = pastEvents.slice(-7);
  const activeWarning = frame?.gpws || (frame?.stickShaker ? "STALL" : "") || (frame?.masterWarning && !frame.crashed ? "MASTER WARNING" : "");

  const onLoadJson = (j: FlightJSON) => {
    setCustomJson(j);
    setCustomText(JSON.stringify(j, null, 2));
    setShowLoader(false);
    setAppMode("REPLAY");
  };

  // Export current simulator flight into Replay mode
  const exportSimToReplay = () => {
    if (!simRec || !simFramesRef.current.length) return;
    const json: FlightJSON = {
      meta: {
        ...simRec.meta,
        title: `Manual Flight — ${simRec.meta.aircraft} (${fmtClock("12:00:00", simTimeRef.current)} UTC)`,
      },
      aircraftModel: simModelKey,
      terrain: simTerrain,
      terrainElevation: simRec.terrainElevation,
      frames: simFramesRef.current,
    };
    setCustomJson(json);
    setCustomText(JSON.stringify(json, null, 2));
    setAppMode("REPLAY");
  };

  return (
    <div className="station h-full w-full flex flex-col bg-[#3b3d42] select-none text-white">
      {/* ---------- Window Title ---------- */}
      <div className="win-title shrink-0">
        <span className="w-3 h-3 bg-[#c0c0c0] inline-block border border-black" />
        <span className="truncate">BLACKBOX  /  Flight Analysis Workstation — {rec?.meta.title ?? "..."}</span>
        <button type="button" className="btn95 shrink-0 !min-h-[25px] !px-2 ml-auto"
          aria-pressed={sound.enabled} onClick={sound.toggle} title="Toggle engine, warning and surface sounds">
          SOUND {sound.error ? "ERROR" : sound.enabled ? "ON" : "OFF"}
        </button>
        <span className="text-[10px] font-normal opacity-80 hidden md:inline">
          {appMode === "SIMULATOR" ? "REAL-TIME FLIGHT SIMULATOR MODE v3.0" : "FLIGHT DATA RECORDER ANIMATION SYSTEM v2.1"}
        </span>
      </div>

      {/* ---------- Mode Switcher & Toolbars ---------- */}
      <div className="toolbar flex items-center gap-2 px-2 py-1 bg-[#c0c0c0] border-b-2 border-[#404040] shrink-0 flex-wrap">
        {/* Mode Buttons */}
        <div className="flex border border-[#555] rounded-none bg-[#999] p-0.5 gap-0.5">
          <button
            className={`btn95 text-[11px] ${appMode === "REPLAY" ? "active !bg-[#08246b] !text-white" : ""}`}
            onClick={() => setAppMode("REPLAY")}
          >
            📼 REPLAY BLACKBOX
          </button>
          <button
            className={`btn95 text-[11px] ${appMode === "SIMULATOR" ? "active !bg-[#0b5c19] !text-white font-bold" : "!bg-[#d4edd8]"}`}
            onClick={() => { setDeck("Controls"); setAppMode("SIMULATOR"); }}
          >
            ✈ PLAYABLE SIMULATOR
          </button>
        </div>

        <span className="mx-1 w-px h-5 bg-[#808080]" />

        {appMode === "REPLAY" ? (
          <>
            <span className="text-[11px] font-sans font-bold text-black">SCENARIO:</span>
            <select
              className="select95 max-w-[280px]"
              value={customJson ? "__custom" : scenarioId}
              onChange={(e) => {
                if (e.target.value === "__custom") return;
                setCustomJson(null);
                setScenarioId(e.target.value);
              }}
            >
              {SCENARIOS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
              {customJson && <option value="__custom">CUSTOM JSON — {customJson.meta.title ?? "Untitled"}</option>}
            </select>
            <button className="btn95 !bg-[#ffe680]" onClick={() => setShowLoader(true)}>
              INSERT JSON TEMPLATE…
            </button>
            {customJson && (
              <button className="btn95" onClick={() => setCustomJson(null)}>
                CLEAR CUSTOM
              </button>
            )}
          </>
        ) : (
          <>
            <span className="text-[11px] font-sans font-bold text-black">PRESET:</span>
            <select
              className="select95 max-w-[280px]"
              value={presetId}
              onChange={(e) => {
                setPresetId(e.target.value);
                const p = SIM_PRESETS.find((pr) => pr.id === e.target.value);
                if (p) {
                  setSimModelKey(p.aircraft);
                  setSimTerrain(p.terrain);
                }
              }}
            >
              {SIM_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>

            <span className="text-[11px] font-sans font-bold text-black ml-1">PLANE:</span>
            <select
              className="select95"
              value={simModelKey}
              onChange={(e) => setSimModelKey(e.target.value as AircraftModelKey)}
            >
              {Object.keys(AIRCRAFT).map((k) => (
                <option key={k} value={k}>
                  {AIRCRAFT[k as AircraftModelKey].name}
                </option>
              ))}
            </select>

            <span className="text-[11px] font-sans font-bold text-black ml-1">TERRAIN:</span>
            <select
              className="select95"
              value={simTerrain}
              onChange={(e) => setSimTerrain(e.target.value as TerrainType)}
            >
              <option value="airport">AIRPORT RUNWAY</option>
              <option value="coastal">COASTAL</option>
              <option value="plains">PLAINS</option>
              <option value="mountain">MOUNTAIN</option>
              <option value="ocean">OCEAN</option>
            </select>

            <button
              className="btn95 !bg-[#b8d8ff] font-bold"
              onClick={() => {
                const p = SIM_PRESETS.find((pr) => pr.id === presetId) ?? SIM_PRESETS[0];
                initSimulator(p, simModelKey, simTerrain);
              }}
            >
              ↺ RESET FLIGHT
            </button>

            <button className="btn95 !bg-[#fff1a8]" onClick={() => setShowHelp(true)}>
              ⌨ CONTROLS GUIDE
            </button>

            <button className="btn95 !bg-[#e3d7ff]" onClick={exportSimToReplay}>
              📼 EXPORT TO REPLAY
            </button>
          </>
        )}

        <span className="mx-1 w-px h-5 bg-[#808080]" />
        <span className="text-[11px] font-sans font-bold text-black">VIEW:</span>
        {VIEWS.map((v) => (
          <button key={v} className={`btn95 ${view === v ? "active" : ""}`} onClick={() => setView(v)}>
            {v === "TAIL_CAM" ? "TAIL" : v === "WING_CAM" ? "WING" : v}
          </button>
        ))}

        <span className="ml-auto text-[11px] font-sans text-black hidden lg:inline">
          {rec ? `${rec.meta.operator} · ${rec.meta.aircraft} · ${rec.meta.registration}` : ""}
        </span>
      </div>

      {replayError && appMode === "REPLAY" && (
        <div className="bg-red-800 text-white text-xs font-sans px-2 py-1">SIMULATION ERROR: {replayError}</div>
      )}

      {rec && frame && (
        <>
          {/* ---------- Main Viewport Area ---------- */}
          <div className="workspace flex-1 min-h-0 flex gap-1 p-1">
            {/* Left column: 3D viewport + bottom strip */}
            <div className="flex-1 min-w-0 flex flex-col gap-1">
              {/* Viewport */}
              <div className="flex-1 min-h-0 bezel relative overflow-hidden scanlines">
                <div className="win-title !py-0 text-[10px]">
                  <span>
                    {appMode === "SIMULATOR" ? "MANUAL FLIGHT" : `REPLAY / ${rec.meta.flight || "FDR"}`} — {view} VIEW
                  </span>
                  <span className="ml-auto font-normal">
                    {rec.terrain.toUpperCase()} · GND {rec.terrainElevation} FT · {appMode === "SIMULATOR" ? "REAL-TIME MANUAL FLIGHT" : "FDR PLAYBACK"}
                  </span>
                </div>
                <div className="absolute inset-0 top-[18px]">
                  <Scene3D rec={rec} timeRef={timeRef} view={view} showPath={appMode === "REPLAY"} />
                </div>

                <Envelope aoa={frame.aoa} limit={stallAngle(AIRCRAFT[rec.model] ?? AIRCRAFT.A300, frame.flaps)}
                  nz={frame.nz} ias={frame.ias} />
                {/* HUD overlays */}
                <div className="telemetry absolute top-6 left-2 text-[11px] font-mono text-[#33ff55] leading-tight drop-shadow-[0_0_2px_#000]">
                  <div>T+{fmtT(uiTime)}</div>
                  <div>
                    PITCH {frame.pitch >= 0 ? "+" : ""}{frame.pitch.toFixed(1)}°  ROLL {frame.roll >= 0 ? "R" : "L"}
                    {Math.abs(frame.roll).toFixed(1)}°
                  </div>
                  <div>
                    AOA {frame.aoa.toFixed(1)}°  V/S {Math.round(frame.vs)} FPM  IAS {Math.round(frame.ias)} KTS
                  </div>
                  <div>
                    FLAPS {Math.round(frame.flaps)}°  GEAR {gearStatus}  {frame.ap ? "A/P CMD" : "MANUAL"}
                  </div>
                  {frame.landingQuality && (
                    <div
                      className={`font-bold mt-1 tracking-wider ${
                        frame.landingQuality === "SMOOTH" || frame.landingQuality === "NORMAL"
                          ? "text-[#33ff55]"
                          : frame.landingQuality === "FIRM"
                          ? "text-[#ffcc00]"
                          : frame.landingQuality === "BELLY_SLIDE" || frame.landingQuality === "HARD"
                          ? "text-[#ffaa33]"
                          : "text-red-500"
                      }`}
                    >
                      TOUCHDOWN: {frame.landingQuality.replace(/_/g, " ")}
                    </div>
                  )}
                  {/* Real-time Piece-by-Piece Damage Readout */}
                  {(frame.leftWingIntact === false ||
                    frame.rightWingIntact === false ||
                    frame.tailIntact === false ||
                    frame.leftHStabIntact === false ||
                    frame.noseIntact === false ||
                    frame.engineDetached?.some(Boolean) ||
                    frame.gearIntact?.left === false ||
                    frame.gearIntact?.right === false ||
                    frame.gearIntact?.nose === false) && (
                    <div className="mt-1 text-[10px] text-red-400 font-bold space-y-0.5">
                      {frame.noseIntact === false && <div>• RADOME / NOSE CONE SEPARATED</div>}
                      {frame.tailIntact === false && <div>• VERTICAL STABILIZER SEPARATED</div>}
                      {frame.leftHStabIntact === false && <div>• HORIZONTAL STABILIZERS SEPARATED</div>}
                      {frame.leftWingIntact === false && <div>• LEFT WING STRUCTURAL FRACTURE</div>}
                      {frame.rightWingIntact === false && <div>• RIGHT WING STRUCTURAL FRACTURE</div>}
                      {frame.gearIntact?.left === false && <div>• LEFT MAIN GEAR COLLAPSED</div>}
                      {frame.gearIntact?.right === false && <div>• RIGHT MAIN GEAR COLLAPSED</div>}
                      {frame.gearIntact?.nose === false && <div>• NOSE GEAR COLLAPSED</div>}
                      {frame.engineDetached?.some(Boolean) && <div>• ENGINES SEPARATED FROM PYLONS</div>}
                    </div>
                  )}
                </div>

                {/* Active Warnings */}
                {activeWarning && crashDt < 0 && (
                  <div
                    className={`absolute top-6 right-3 px-3 py-1 text-lg font-black font-sans tracking-widest bg-red-600 text-white ${activeWarning !== "MASTER WARNING" ? "blink" : ""}`}
                  >
                    {activeWarning}
                  </div>
                )}

                {/* Crash / Touchdown screen flashes */}
                {crashDt >= 0 && crashDt < 0.35 && <div className="absolute inset-0 bg-white/80 pointer-events-none" />}
                {crashDt >= 0.35 && crashDt < 1.2 && <div className="absolute inset-0 bg-red-600/40 pointer-events-none" />}
                {crashDt >= 0 && (
                  <div className="absolute bottom-3 left-0 right-0 text-center pointer-events-none">
                    <span className="inline-block bg-black/80 text-red-500 border-2 border-red-600 px-4 py-1 text-xl font-black font-sans tracking-[0.3em]">
                      IMPACT — {fmtClock(rec.meta.startTimeUTC, rec.crashTime ?? 0)} UTC — CRASH DETECTED
                    </span>
                  </div>
                )}
                {!rec.crashTime && uiTime >= rec.duration && appMode === "REPLAY" && (
                  <div className="absolute bottom-3 left-0 right-0 text-center pointer-events-none">
                    <span className="inline-block bg-black/80 text-[#33ff55] border-2 border-[#33ff55] px-4 py-1 text-lg font-black font-sans tracking-[0.3em]">
                      END OF RECORDING
                    </span>
                  </div>
                )}
              </div>

              {/* Bottom strip */}
              <nav className="deck-tabs" aria-label="Instrument panels">
                {["Flight", "Controls", "Systems", "Events"].map(name => (
                  <button key={name} aria-pressed={deck === name} onClick={() => {
                    stick.current = { wheel: 0, column: 0, pedal: 0 };
                    setDeck(name);
                  }}>{name}</button>
                ))}
                <span>{rec.model} / {Math.round(frame.ias)} KT / {Math.round(frame.alt)} FT</span>
              </nav>
              <div data-deck={deck} className="rack h-[230px] shrink-0 flex gap-1">
                {/* Clock / NTSB / status */}
                <div className="w-[230px] flex flex-col gap-1 shrink-0">
                  <div className="bezel px-2 py-1 flex flex-col justify-center">
                    <div className="digital text-[22px] leading-none">{fmtClock(rec.meta.startTimeUTC, uiTime)}</div>
                    <div className="flex justify-between mt-1">
                      <span className="digital text-[15px] text-[#ffcc00]">{Math.round(Math.max(0, frame.alt))} FT</span>
                      <span className="digital text-[15px] text-[#ffcc00]">{Math.round(frame.ias)} KTS</span>
                    </div>
                  </div>
                  <div className="bezel flex-1 flex flex-col p-1 gap-1">
                    <div className="text-[#ffcc00] font-sans font-black text-[30px] leading-none text-center tracking-tight">
                      {appMode === "SIMULATOR" ? "AVIONICS" : "NTSB"}
                    </div>
                    <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 mt-1">
                      <StatusLight label="GEAR" on={frame.gear} text={gearStatus} offColor="#555" />
                      <StatusLight label="A/P" on={frame.ap} text={frame.ap ? "CMD" : "OFF"} />
                      <StatusLight label="FLAP" on={frame.flaps > 0.5} text={String(Math.round(frame.flaps))} color="#33ff55" />
                      <StatusLight label="A/T" on={frame.at} text={frame.at ? "SPD" : "OFF"} />
                      <StatusLight label="SPLR" on={frame.spoilers > 0.3} text={frame.spoilers > 0.3 ? "EXT" : "RET"} />
                      <StatusLight label="WARN" on={frame.masterWarning} color="#ff3030" text={frame.masterWarning ? "MSTR" : "—"} />
                      <StatusLight label="FIRE" on={frame.fire} color="#ff3030" text={frame.fire ? "FIRE" : "—"} />
                      <StatusLight label="SHKR" on={frame.stickShaker} color="#ff8800" text={frame.stickShaker ? "STALL" : "—"} />
                    </div>
                    <div className="text-[9px] text-[#aaa] font-mono mt-auto truncate">MODE: {frame.apMode || "MANUAL"}</div>
                  </div>
                </div>

                {/* Interactive Yoke Panel */}
                <div className="bezel w-[200px] shrink-0">
                  <YokePanel
                    f={frame}
                    onInteractiveMove={
                      appMode === "SIMULATOR"
                        ? (wheel, column) => {
                            stick.current.wheel = wheel;
                            stick.current.column = column;
                          }
                        : undefined
                    }
                  />
                </div>

                {/* Accels */}
                <div className="bezel w-[150px] shrink-0 flex justify-around py-1">
                  <VBar value={frame.nz} min={-1} max={3} label="VERT ACCEL" unit="g" center={false} ticks={4} danger={[-0.5, 2.5]} />
                  <VBar value={frame.ny} min={-0.5} max={0.5} label="LAT ACCEL" unit="g" center ticks={4} danger={[-0.3, 0.3]} color="#ffcc00" />
                </div>

                {/* Interactive Rudder Panel */}
                <div className="bezel w-[200px] shrink-0">
                  <RudderPanel
                    f={frame}
                    onPedalMove={
                      appMode === "SIMULATOR"
                        ? (pedal) => {
                            stick.current.pedal = pedal;
                          }
                        : undefined
                    }
                  />
                </div>

                {/* Tail section */}
                <div className="bezel w-[130px] shrink-0">
                  <TailSection f={frame} />
                </div>

                {/* Engines */}
                <Bezel title="ENGINES" className="w-[180px] shrink-0">
                  <EnginePanel f={frame} engines={engines} />
                </Bezel>

                {/* Event log */}
                {deck === "Flight" ? (
                  <Bezel title="ALTITUDE  /  FT MSL">
                    <AltitudeTrace frames={rec.frames} time={uiTime} />
                  </Bezel>
                ) : <Bezel title="EVENT LOG" className="flex-1 min-w-[160px]">
                  <div className="w-full h-full overflow-hidden p-1 text-[10px] font-mono leading-tight flex flex-col justify-end">
                    {recentEvents.length === 0 && <div className="text-[#777]">— no events —</div>}
                    {recentEvents.map((e, i) => (
                      <div key={e.t + e.text} className={`truncate ${i === recentEvents.length - 1 ? "text-white" : "text-[#9a9a9a]"}`}>
                        <span
                          className={`${e.severity === "warning" ? "text-red-400" : e.severity === "caution" ? "text-[#ffcc00]" : "text-[#33ff55]"}`}
                        >
                          [{fmtClock(rec.meta.startTimeUTC, e.t).replace(/ /g, "")}]
                        </span>{" "}
                        {e.text}
                      </div>
                    ))}
                  </div>
                </Bezel>}
              </div>
            </div>

            {/* Right column: dials */}
            <div className="gauges w-[320px] shrink-0 flex flex-col gap-1">
              <div className="grid grid-cols-2 gap-1 h-[160px] shrink-0">
                <div className="bezel">
                  <Airspeed f={frame} />
                </div>
                <div className="bezel">
                  <Altimeter f={frame} />
                </div>
              </div>
              <div className="bezel flex-1 min-h-0 flex flex-col">
                <div className="flex-1 min-h-0">
                  <ADI f={frame} />
                </div>
                <div className="grid grid-cols-3 text-[9px] font-mono text-center border-t border-[#45464b] py-0.5">
                  <div className="text-[#aaa]">
                    PITCH <span className="text-white">{frame.pitch.toFixed(1)}°</span>
                  </div>
                  <div className="text-[#aaa]">
                    ROLL <span className="text-white">{frame.roll.toFixed(1)}°</span>
                  </div>
                  <div className="text-[#aaa]">
                    HDG <span className="text-white">{Math.round(frame.hdg)}°</span>
                  </div>
                </div>
              </div>
              <div className="h-[170px] shrink-0 flex gap-1">
                <div className="bezel flex-1">
                  <HSI f={frame} />
                </div>
                <div className="bezel w-[130px] flex justify-around py-1">
                  <VBar value={frame.vs / 1000} min={-6} max={6} label="V/S" unit="x1000 FPM" center ticks={6} danger={[-3, 6]} />
                  <VBar value={frame.aoa} min={-5} max={25} label="AOA" unit="deg" ticks={6} danger={[-5, 13]} color="#33ff55" />
                </div>
              </div>
            </div>
          </div>

          {/* ---------- Bottom Deck: Replay Timeline OR Simulator Flight Deck ---------- */}
          {appMode === "REPLAY" ? (
            <div className="shrink-0 bg-[#c0c0c0] border-t-2 border-white px-2 py-1 flex items-center gap-2">
              <button className="btn95 w-10" onClick={() => seek(rec.frames[0]?.t ?? 0)} title="Rewind">
                |◀
              </button>
              <button className="btn95 w-10" onClick={() => seek(timeRef.current - 1)} title="-1s">
                ◀◀
              </button>
              <button
                className="btn95 w-16"
                onClick={() => {
                  if (timeRef.current >= rec.duration) seek(rec.frames[0]?.t ?? 0);
                  setPlaying((p) => !p);
                }}
              >
                {playing ? "❚❚ PAUSE" : "▶ PLAY"}
              </button>
              <button className="btn95 w-10" onClick={() => seek(timeRef.current + 1)} title="+1s">
                ▶▶
              </button>
              <button className="btn95 w-10" onClick={() => seek(rec.duration)} title="End">
                ▶|
              </button>
              <span className="text-[11px] font-sans font-bold text-black ml-2">SPEED:</span>
              {SPEEDS.map((s) => (
                <button
                  key={s}
                  className={`btn95 !px-1.5 ${speed === s ? "active" : ""}`}
                  onClick={() => setSpeed(s)}
                >
                  {s}x
                </button>
              ))}
              <div className="flex-1 relative mx-2 h-6 flex items-center">
                <input
                  type="range"
                  aria-label="Replay time" className="scrub"
                  min={rec.frames[0]?.t ?? 0}
                  max={Math.max(1, rec.duration)}
                  step={0.05}
                  value={uiTime}
                  onChange={(e) => seek(parseFloat(e.target.value))}
                />
                {/* Event markers */}
                <div className="absolute left-0 right-0 -top-1 h-2 pointer-events-none">
                  {rec.events.map((e, i) => (
                    <div
                      key={i}
                      title={e.text}
                      className="absolute w-[3px] h-2"
                      style={{
                        left: `${((e.t - (rec.frames[0]?.t ?? 0)) / Math.max(1e-6, rec.duration - (rec.frames[0]?.t ?? 0))) * 100}%`,
                        background: e.severity === "warning" ? "#e01010" : e.severity === "caution" ? "#e0a000" : "#20a020",
                      }}
                    />
                  ))}
                </div>
              </div>
              <span className="digital text-black text-[13px] w-[150px] text-right">
                {fmtT(uiTime)} / {fmtT(rec.duration)}
              </span>
            </div>
          ) : (
            /* Simulator Flight Deck */
            <div className="shrink-0 bg-[#c0c0c0] border-t-2 border-white px-2 py-1 flex items-center gap-2 flex-wrap">
              {/* Throttle Controls */}
              <div className="flex items-center gap-1 bg-[#b0b0b0] px-2 py-0.5 border border-[#666]">
                <span className="text-[11px] font-sans font-bold text-black">THROTTLE:</span>
                <button
                  className="btn95 !px-2 font-bold"
                  onClick={() => {
                    setSimThrottle((t) => {
                      const next = Math.max(0, t - 0.05);
                      simCmdRef.current.throttle = next;
                      return next;
                    });
                  }}
                  title="Ctrl or Num -"
                >
                  −
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={simThrottle}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value);
                    setSimThrottle(v);
                    simCmdRef.current.throttle = v;
                  }}
                  className="w-24 h-4 accent-[#08246b] cursor-pointer"
                />
                <button
                  className="btn95 !px-2 font-bold"
                  onClick={() => {
                    setSimThrottle((t) => {
                      const next = Math.min(1, t + 0.05);
                      simCmdRef.current.throttle = next;
                      return next;
                    });
                  }}
                  title="Shift or Num +"
                >
                  +
                </button>
                <span className="text-[11px] font-mono font-bold text-black w-9 text-right">
                  {Math.round(simThrottle * 100)}%
                </span>
              </div>

              {/* Flaps Controls */}
              <div className="flex items-center gap-1 bg-[#b0b0b0] px-2 py-0.5 border border-[#666]">
                <span className="text-[11px] font-sans font-bold text-black">FLAPS:</span>
                <button
                  className="btn95 !px-1.5 font-bold"
                  onClick={() => {
                    const notches = [0, 5, 15, 25, 30, 40];
                    const curr = notches.findIndex((n) => n >= simFlaps);
                    const next = curr > 0 ? notches[curr - 1] : 0;
                    setSimFlaps(next);
                    simCmdRef.current.flaps = next;
                    simEventsRef.current.push({ t: simTimeRef.current, text: `FLAPS ${next}° RETRACTED`, severity: "info" });
                  }}
                  title="Key V"
                >
                  ◀
                </button>
                <span className="text-[11px] font-mono font-bold text-black px-1 min-w-[28px] text-center">
                  {Math.round(simFlaps)}°
                </span>
                <button
                  className="btn95 !px-1.5 font-bold"
                  onClick={() => {
                    const notches = [0, 5, 15, 25, 30, 40];
                    const curr = notches.findIndex((n) => n >= simFlaps);
                    const next = curr < notches.length - 1 ? notches[curr + 1] : 40;
                    setSimFlaps(next);
                    simCmdRef.current.flaps = next;
                    simEventsRef.current.push({ t: simTimeRef.current, text: `FLAPS ${next}° EXTENDED`, severity: "info" });
                  }}
                  title="Key F"
                >
                  ▶
                </button>
              </div>

              {/* Gear Toggle Button */}
              <button
                className={`btn95 font-bold ${simGear ? "!bg-[#4aff68] !text-black" : "!bg-[#e0e0e0] !text-[#555]"}`}
                onClick={() => {
                  setSimGear((g) => {
                    const next = !g;
                    simCmdRef.current.gear = next;
                    simEventsRef.current.push({
                      t: simTimeRef.current,
                      text: next ? "GEAR DOWN SELECTED" : "GEAR UP SELECTED",
                      severity: "info",
                    });
                    return next;
                  });
                }}
                title="Key G"
              >
                GEAR CMD: {simGear ? "DOWN" : "UP"}
              </button>

              {/* Speedbrakes / Spoilers Toggle */}
              <button
                className={`btn95 font-bold ${simSpoilers > 0.3 ? "!bg-[#ffcc00] !text-black" : ""}`}
                onClick={() => {
                  setSimSpoilers((s) => {
                    const next = s > 0.5 ? 0 : 1;
                    simCmdRef.current.spoilers = next;
                    simEventsRef.current.push({
                      t: simTimeRef.current,
                      text: next ? "SPEEDBRAKES / SPOILERS EXTENDED" : "SPEEDBRAKES RETRACTED",
                      severity: "info",
                    });
                    return next;
                  });
                }}
                title="Space or Key B"
              >
                SPOILERS: {simSpoilers > 0.3 ? "EXT" : "RET"}
              </button>

              {/* Autopilot Button */}
              <button
                className={`btn95 font-bold ${simAp ? "!bg-[#33ff55] !text-black" : ""}`}
                onClick={() => {
                  setSimAp((ap) => {
                    const next = !ap;
                    simCmdRef.current.ap = next;
                    simEventsRef.current.push({
                      t: simTimeRef.current,
                      text: next ? "AUTOPILOT CMD ENGAGED" : "AUTOPILOT DISCONNECTED",
                      severity: next ? "info" : "caution",
                    });
                    return next;
                  });
                }}
                title="Key P"
              >
                A/P: {simAp ? "CMD" : "OFF"}
              </button>

              {/* Quick Status / Hints */}
              <span className="text-[11px] font-sans font-bold text-[#333] ml-auto hidden xl:inline">
                HOLD [W/S] PITCH · [A/D] ROLL · [Q/E] RUDDER · [SHIFT/CTRL] THR · [G] GEAR · [F/V] FLAPS
              </span>

              <span className="digital text-black text-[13px] w-[90px] text-right">
                T+{fmtT(uiTime)}
              </span>
            </div>
          )}
        </>
      )}

      {/* ---------- JSON Loader Modal ---------- */}
      {showLoader && (
        <JsonLoader onLoad={onLoadJson} onClose={() => setShowLoader(false)} initial={customText} />
      )}

      {/* ---------- Controls Guide Modal ---------- */}
      {showHelp && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="w-[520px] max-w-full bezel p-1 bg-[#c0c0c0] text-black">
            <div className="win-title flex justify-between items-center">
              <span>FLIGHT CONTROLS & KEYBOARD SHORTCUTS</span>
              <button
                className="btn95 !px-1.5 !py-0 text-[10px]"
                onClick={() => setShowHelp(false)}
              >
                ✕
              </button>
            </div>
            <div className="p-3 bg-white text-xs font-mono space-y-2 border border-[#808080] m-1">
              <div className="font-sans font-bold text-sm text-[#08246b] border-b pb-1">
                AIRCRAFT PILOT MANUAL
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                <div><span className="font-bold bg-[#eee] px-1 border">W / ↑</span> : Elevator Nose Down</div>
                <div><span className="font-bold bg-[#eee] px-1 border">S / ↓</span> : Elevator Nose Up</div>
                <div><span className="font-bold bg-[#eee] px-1 border">A / ←</span> : Ailerons Bank Left</div>
                <div><span className="font-bold bg-[#eee] px-1 border">D / →</span> : Ailerons Bank Right</div>
                <div><span className="font-bold bg-[#eee] px-1 border">Q / Z</span> : Rudder Left</div>
                <div><span className="font-bold bg-[#eee] px-1 border">E / C</span> : Rudder Right</div>
                <div><span className="font-bold bg-[#eee] px-1 border">SHIFT</span> : Throttle Up (+5%)</div>
                <div><span className="font-bold bg-[#eee] px-1 border">CTRL</span> : Throttle Down (-5%)</div>
                <div><span className="font-bold bg-[#eee] px-1 border">F</span> : Flaps Extend (+notch)</div>
                <div><span className="font-bold bg-[#eee] px-1 border">V</span> : Flaps Retract (-notch)</div>
                <div><span className="font-bold bg-[#eee] px-1 border">G</span> : Toggle Landing Gear</div>
                <div><span className="font-bold bg-[#eee] px-1 border">SPACE / B</span> : Spoilers / Wheel Brakes</div>
                <div><span className="font-bold bg-[#eee] px-1 border">P</span> : Toggle Autopilot</div>
                <div><span className="font-bold bg-[#eee] px-1 border">R</span> : Quick Reset Flight</div>
                <div><span className="font-bold bg-[#eee] px-1 border">1 – 8</span> : Views (Chase, Cockpit, Tail, Wing, Side, Tower, Cine, Free)</div>
                <div><span className="font-bold bg-[#eee] px-1 border">DRAG MOUSE</span> : 360° Orbit Camera Grab (Chase, Free)</div>
                <div><span className="font-bold bg-[#eee] px-1 border">SCROLL WHEEL</span> : Camera Zoom In / Out</div>
              </div>
              <div className="bg-[#f0f4f8] p-2 border border-[#c0d0e0] font-sans text-[11px] leading-relaxed text-[#1a3a6b]">
                <strong>FLIGHT TIPS:</strong> On final approach, keep indicated airspeed around 135–145 kts with flaps 20–30°. At 30 ft above the runway, pull stick gently aft to flare and bring throttles to idle. Touch down on main gear, then deploy spoilers for maximum wheel braking!
              </div>
            </div>
            <div className="flex justify-end p-1">
              <button className="btn95 !px-4" onClick={() => setShowHelp(false)}>
                OK / CLOSE
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Envelope({ aoa, limit, nz, ias }: { aoa: number; limit: number; nz: number; ias: number }) {
  const margin = limit - aoa;
  const active = ias > 40;
  const color = margin <= 0 ? "#ff7970" : margin < 2.5 ? "#ffc658" : "#72f4b9";
  return (
    <div className="envelope" title="Angle remaining to modeled stall. Dynamic pressure estimated from IAS.">
      <header>AOA MARGIN</header>
      <strong style={{ color: active ? color : "#abb" }}>{active ? margin.toFixed(1) + "°" : "—"}</strong>
      <div className="scale">
        <i style={{ width: active ? Math.max(0, Math.min(100, margin / 15 * 100)) + "%" : 0, backgroundColor: color }} />
      </div>
      <div>LOAD <b>{nz.toFixed(2)} G</b></div>
      <div>Q <b>{(0.5 * 1.225 * (ias * 1852 / 3600) ** 2 / 1000).toFixed(1)} kPa</b></div>
    </div>
  );
}

function AltitudeTrace({ frames, time }: { frames: FDRFrame[]; time: number }) {
  const start = frames[0].t;
  const end = frames[frames.length - 1].t;
  const span = Math.max(1, end - start);
  const trace = useMemo(() => {
    const points = Math.min(500, frames.length);
    const samples = Array.from({ length: points }, (_, i) =>
      frames[Math.round(i * (frames.length - 1) / Math.max(1, points - 1))]);
    const heights = samples.map(f => f.alt);
    const low = Math.floor(Math.min(...heights) / 100) * 100;
    const high = Math.max(low + 100, Math.ceil(Math.max(...heights) / 100) * 100);
    const path = samples.map(f => [
      100 * (f.t - start) / span, 95 - 90 * (f.alt - low) / (high - low),
    ].join(",")).join(" ");
    return { low, high, path };
  }, [frames, start, end, span]);
  return (
    <div className="trace">
      <span>{trace.high}</span><span>{trace.low}</span>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-label="Altitude history in feet">
        <polyline points={trace.path} fill="none" stroke="#74ffc1" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
      <i style={{ left: Math.min(100, Math.max(0, 100 * (time - start) / span)) + "%" }} />
      <footer><b>{fmtT(start)}</b><b>{fmtT(end)}</b></footer>
    </div>
  );
}
