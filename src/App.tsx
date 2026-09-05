import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Scene3D, { type ViewMode } from "./components/Scene3D";
import JsonLoader from "./components/JsonLoader";
import { ADI, Airspeed, Altimeter, Bezel, EnginePanel, HSI, RudderPanel, StatusLight, TailSection, VBar, YokePanel } from "./components/Instruments";
import { buildRecording, sampleAt } from "./physics";
import { SCENARIOS } from "./scenarios";
import type { FDRFrame, FlightJSON, FlightRecording } from "./types";

const SPEEDS = [0.25, 0.5, 1, 2, 4];
const VIEWS: ViewMode[] = ["CHASE", "SIDE", "TOWER", "COCKPIT", "ORBIT"];

function fmtClock(start: string | undefined, t: number) {
  const [h, m, s] = (start ?? "00:00:00").split(":").map((v) => parseInt(v, 10) || 0);
  let total = h * 3600 + m * 60 + s + t;
  total = ((total % 86400) + 86400) % 86400;
  const hh = Math.floor(total / 3600), mm = Math.floor((total % 3600) / 60), ss = Math.floor(total % 60);
  return `${String(hh).padStart(2, "0")} : ${String(mm).padStart(2, "0")} : ${String(ss).padStart(2, "0")}`;
}
const fmtT = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;

export default function App() {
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

  const { rec, error } = useMemo<{ rec: FlightRecording | null; error: string | null }>(() => {
    try {
      const json = customJson ?? SCENARIOS.find((s) => s.id === scenarioId)!.json;
      const r = buildRecording(json);
      if (!r.frames.length) throw new Error("No frames were produced");
      return { rec: r, error: null };
    } catch (e) {
      return { rec: null, error: (e as Error).message };
    }
  }, [scenarioId, customJson]);

  // reset on new recording
  useEffect(() => {
    timeRef.current = rec?.frames[0]?.t ?? 0;
    setUiTime(timeRef.current);
    setPlaying(true);
  }, [rec]);

  // playback loop
  useEffect(() => {
    if (!rec) return;
    let raf = 0;
    let last = performance.now();
    let lastUi = 0;
    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (playingRef.current) {
        timeRef.current += dt * speedRef.current;
        if (timeRef.current >= rec.duration) { timeRef.current = rec.duration; setPlaying(false); }
      }
      if (now - lastUi > 66) { lastUi = now; setUiTime(timeRef.current); }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [rec]);

  const seek = useCallback((t: number) => {
    if (!rec) return;
    timeRef.current = Math.max(rec.frames[0].t, Math.min(rec.duration, t));
    setUiTime(timeRef.current);
  }, [rec]);

  const frame: FDRFrame | null = rec ? sampleAt(rec, uiTime) : null;
  const engines = rec?.meta.engines ?? frame?.n1.length ?? 2;
  const crashDt = rec?.crashTime !== undefined ? uiTime - rec.crashTime : -1;
  const pastEvents = rec ? rec.events.filter((e) => e.t <= uiTime + 1e-6) : [];
  const recentEvents = pastEvents.slice(-7);
  const activeWarning = frame?.gpws || (frame?.stickShaker ? "STALL" : "") || (frame?.masterWarning && !frame.crashed ? "MASTER WARNING" : "");

  const onLoadJson = (j: FlightJSON) => {
    setCustomJson(j);
    setCustomText(JSON.stringify(j, null, 2));
    setShowLoader(false);
  };

  return (
    <div className="h-full w-full flex flex-col bg-[#3b3d42] select-none">
      {/* ---------- Toolbar ---------- */}
      <div className="win-title shrink-0">
        <span className="w-3 h-3 bg-[#c0c0c0] inline-block border border-black" />
        <span className="truncate">NTSB_Reconstruction.exe — {rec?.meta.title ?? "..."}</span>
        <span className="ml-auto text-[10px] font-normal opacity-80 hidden md:inline">FLIGHT DATA RECORDER ANIMATION SYSTEM v2.1</span>
      </div>
      <div className="flex items-center gap-2 px-2 py-1 bg-[#c0c0c0] border-b-2 border-[#404040] shrink-0 flex-wrap">
        <span className="text-[11px] font-sans font-bold text-black">SCENARIO:</span>
        <select
          className="select95 max-w-[300px]"
          value={customJson ? "__custom" : scenarioId}
          onChange={(e) => { if (e.target.value === "__custom") return; setCustomJson(null); setScenarioId(e.target.value); }}
        >
          {SCENARIOS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          {customJson && <option value="__custom">CUSTOM JSON — {customJson.meta.title ?? "Untitled"}</option>}
        </select>
        <button className="btn95 !bg-[#ffe680]" onClick={() => setShowLoader(true)}>INSERT JSON TEMPLATE…</button>
        {customJson && <button className="btn95" onClick={() => setCustomJson(null)}>CLEAR CUSTOM</button>}
        <span className="mx-2 w-px h-5 bg-[#808080]" />
        <span className="text-[11px] font-sans font-bold text-black">VIEW:</span>
        {VIEWS.map((v) => (
          <button key={v} className={`btn95 ${view === v ? "active" : ""}`} onClick={() => setView(v)}>{v}</button>
        ))}
        <span className="ml-auto text-[11px] font-sans text-black hidden lg:inline">
          {rec ? `${rec.meta.operator} ${rec.meta.flight} · ${rec.meta.aircraft} · ${rec.meta.registration} · ${rec.meta.date}` : ""}
        </span>
      </div>

      {error && <div className="bg-red-800 text-white text-xs font-sans px-2 py-1">SIMULATION ERROR: {error}</div>}

      {rec && frame && (
        <>
          {/* ---------- Main area ---------- */}
          <div className="flex-1 min-h-0 flex gap-1 p-1">
            {/* Left column: viewport + bottom strip */}
            <div className="flex-1 min-w-0 flex flex-col gap-1">
              {/* Viewport */}
              <div className="flex-1 min-h-0 bezel relative overflow-hidden scanlines">
                <div className="win-title !py-0 text-[10px]">
                  <span>NTSB_{(rec.meta.flight || "FDR").replace(/\s/g, "")}_Animation — {view} VIEW</span>
                  <span className="ml-auto font-normal">{rec.terrain.toUpperCase()} · GND {rec.terrainElevation} FT</span>
                </div>
                <div className="absolute inset-0 top-[18px]">
                  <Scene3D rec={rec} timeRef={timeRef} view={view} />
                </div>
                {/* HUD overlays */}
                <div className="absolute top-6 left-2 text-[11px] font-mono text-[#33ff55] leading-tight drop-shadow-[0_0_2px_#000]">
                  <div>T+{fmtT(uiTime)}</div>
                  <div>PITCH {frame.pitch >= 0 ? "+" : ""}{frame.pitch.toFixed(1)}°  ROLL {frame.roll >= 0 ? "R" : "L"}{Math.abs(frame.roll).toFixed(1)}°</div>
                  <div>AOA {frame.aoa.toFixed(1)}°  V/S {Math.round(frame.vs)} FPM</div>
                  <div>FLAPS {Math.round(frame.flaps)}  GEAR {frame.gear ? "DN" : "UP"}  {frame.ap ? "A/P" : "MANUAL"}</div>
                </div>
                {activeWarning && crashDt < 0 && (
                  <div className={`absolute top-6 right-3 px-3 py-1 text-lg font-black font-sans tracking-widest bg-red-600 text-white ${activeWarning !== "MASTER WARNING" ? "blink" : ""}`}>
                    {activeWarning}
                  </div>
                )}
                {crashDt >= 0 && crashDt < 0.35 && <div className="absolute inset-0 bg-white/80 pointer-events-none" />}
                {crashDt >= 0.35 && crashDt < 1.2 && <div className="absolute inset-0 bg-red-600/40 pointer-events-none" />}
                {crashDt >= 0 && (
                  <div className="absolute bottom-3 left-0 right-0 text-center pointer-events-none">
                    <span className="inline-block bg-black/80 text-red-500 border-2 border-red-600 px-4 py-1 text-xl font-black font-sans tracking-[0.3em]">
                      IMPACT — {fmtClock(rec.meta.startTimeUTC, rec.crashTime ?? 0)} UTC — END OF RECORDING
                    </span>
                  </div>
                )}
                {!rec.crashTime && uiTime >= rec.duration && (
                  <div className="absolute bottom-3 left-0 right-0 text-center pointer-events-none">
                    <span className="inline-block bg-black/80 text-[#33ff55] border-2 border-[#33ff55] px-4 py-1 text-lg font-black font-sans tracking-[0.3em]">END OF RECORDING</span>
                  </div>
                )}
              </div>

              {/* Bottom strip */}
              <div className="h-[230px] shrink-0 flex gap-1">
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
                    <div className="text-[#ffcc00] font-sans font-black text-[30px] leading-none text-center tracking-tight">NTSB</div>
                    <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 mt-1">
                      <StatusLight label="GEAR" on={frame.gear} text={frame.gear ? "DOWN" : "UP"} offColor="#555" />
                      <StatusLight label="A/P" on={frame.ap} text={frame.ap ? "CMD" : "OFF"} />
                      <StatusLight label="FLAP" on={frame.flaps > 0.5} text={String(Math.round(frame.flaps))} color="#33ff55" />
                      <StatusLight label="A/T" on={frame.at} text={frame.at ? "SPD" : "OFF"} />
                      <StatusLight label="SPLR" on={frame.spoilers > 0.3} text={frame.spoilers > 0.3 ? "EXT" : "RET"} />
                      <StatusLight label="WARN" on={frame.masterWarning} color="#ff3030" text={frame.masterWarning ? "MSTR" : "—"} />
                      <StatusLight label="FIRE" on={frame.fire} color="#ff3030" text={frame.fire ? "FIRE" : "—"} />
                      <StatusLight label="SHKR" on={frame.stickShaker} color="#ff8800" text={frame.stickShaker ? "STALL" : "—"} />
                    </div>
                    <div className="text-[9px] text-[#aaa] font-mono mt-auto truncate">MODE: {frame.apMode || "—"}</div>
                  </div>
                </div>

                {/* Yoke */}
                <div className="bezel w-[200px] shrink-0"><YokePanel f={frame} /></div>

                {/* Accels */}
                <div className="bezel w-[150px] shrink-0 flex justify-around py-1">
                  <VBar value={frame.nz} min={-1} max={3} label="VERT ACCEL" unit="g" center={false} ticks={4} danger={[-0.5, 2.5]} />
                  <VBar value={frame.ny} min={-0.5} max={0.5} label="LAT ACCEL" unit="g" center ticks={4} danger={[-0.3, 0.3]} color="#ffcc00" />
                </div>

                {/* Rudder */}
                <div className="bezel w-[200px] shrink-0"><RudderPanel f={frame} /></div>

                {/* Tail section */}
                <div className="bezel w-[130px] shrink-0"><TailSection f={frame} /></div>

                {/* Engines */}
                <Bezel title="ENGINES" className="w-[180px] shrink-0"><EnginePanel f={frame} engines={engines} /></Bezel>

                {/* Event log */}
                <Bezel title="EVENT LOG" className="flex-1 min-w-[160px]">
                  <div className="w-full h-full overflow-hidden p-1 text-[10px] font-mono leading-tight flex flex-col justify-end">
                    {recentEvents.length === 0 && <div className="text-[#777]">— no events —</div>}
                    {recentEvents.map((e, i) => (
                      <div key={e.t + e.text} className={`truncate ${i === recentEvents.length - 1 ? "text-white" : "text-[#9a9a9a]"}`}>
                        <span className={`${e.severity === "warning" ? "text-red-400" : e.severity === "caution" ? "text-[#ffcc00]" : "text-[#33ff55]"}`}>[{fmtClock(rec.meta.startTimeUTC, e.t).replace(/ /g, "")}]</span> {e.text}
                      </div>
                    ))}
                  </div>
                </Bezel>
              </div>
            </div>

            {/* Right column: dials */}
            <div className="w-[320px] shrink-0 flex flex-col gap-1">
              <div className="grid grid-cols-2 gap-1 h-[160px] shrink-0">
                <div className="bezel"><Airspeed f={frame} /></div>
                <div className="bezel"><Altimeter f={frame} /></div>
              </div>
              <div className="bezel flex-1 min-h-0 flex flex-col">
                <div className="flex-1 min-h-0"><ADI f={frame} /></div>
                <div className="grid grid-cols-3 text-[9px] font-mono text-center border-t border-[#45464b] py-0.5">
                  <div className="text-[#aaa]">PITCH <span className="text-white">{frame.pitch.toFixed(1)}</span></div>
                  <div className="text-[#aaa]">ROLL <span className="text-white">{frame.roll.toFixed(1)}</span></div>
                  <div className="text-[#aaa]">HDG <span className="text-white">{Math.round(frame.hdg)}</span></div>
                </div>
              </div>
              <div className="h-[170px] shrink-0 flex gap-1">
                <div className="bezel flex-1"><HSI f={frame} /></div>
                <div className="bezel w-[130px] flex justify-around py-1">
                  <VBar value={frame.vs / 1000} min={-6} max={6} label="V/S" unit="x1000 FPM" center ticks={6} danger={[-3, 6]} />
                  <VBar value={frame.aoa} min={-5} max={25} label="AOA" unit="deg" ticks={6} danger={[-5, 13]} color="#33ff55" />
                </div>
              </div>
            </div>
          </div>

          {/* ---------- Timeline ---------- */}
          <div className="shrink-0 bg-[#c0c0c0] border-t-2 border-white px-2 py-1 flex items-center gap-2">
            <button className="btn95 w-10" onClick={() => seek(rec.frames[0].t)} title="Rewind">|◀</button>
            <button className="btn95 w-10" onClick={() => seek(timeRef.current - 1)} title="-1s">◀◀</button>
            <button className="btn95 w-16" onClick={() => { if (timeRef.current >= rec.duration) seek(rec.frames[0].t); setPlaying((p) => !p); }}>
              {playing ? "❚❚ PAUSE" : "▶ PLAY"}
            </button>
            <button className="btn95 w-10" onClick={() => seek(timeRef.current + 1)} title="+1s">▶▶</button>
            <button className="btn95 w-10" onClick={() => seek(rec.duration)} title="End">▶|</button>
            <span className="text-[11px] font-sans font-bold text-black ml-2">SPEED:</span>
            {SPEEDS.map((s) => (
              <button key={s} className={`btn95 !px-1.5 ${speed === s ? "active" : ""}`} onClick={() => setSpeed(s)}>{s}x</button>
            ))}
            <div className="flex-1 relative mx-2 h-6 flex items-center">
              <input
                type="range"
                className="scrub"
                min={rec.frames[0].t}
                max={rec.duration}
                step={0.05}
                value={uiTime}
                onChange={(e) => seek(parseFloat(e.target.value))}
              />
              {/* event markers */}
              <div className="absolute left-0 right-0 -top-1 h-2 pointer-events-none">
                {rec.events.map((e, i) => (
                  <div
                    key={i}
                    title={e.text}
                    className="absolute w-[3px] h-2"
                    style={{ left: `${((e.t - rec.frames[0].t) / Math.max(1e-6, rec.duration - rec.frames[0].t)) * 100}%`, background: e.severity === "warning" ? "#e01010" : e.severity === "caution" ? "#e0a000" : "#20a020" }}
                  />
                ))}
              </div>
            </div>
            <span className="digital text-black text-[13px] w-[150px] text-right">{fmtT(uiTime)} / {fmtT(rec.duration)}</span>
          </div>
        </>
      )}

      {showLoader && <JsonLoader onLoad={onLoadJson} onClose={() => setShowLoader(false)} initial={customText} />}
    </div>
  );
}
