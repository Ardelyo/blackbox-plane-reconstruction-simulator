import { useRef, useState } from "react";
import { TEMPLATE_FRAMES_JSON, TEMPLATE_SCRIPT_JSON } from "../scenarios";
import type { FlightJSON } from "../types";

export default function JsonLoader({ onLoad, onClose, initial }: { onLoad: (j: FlightJSON) => void; onClose: () => void; initial?: string }) {
  const [text, setText] = useState(initial ?? TEMPLATE_SCRIPT_JSON);
  const [err, setErr] = useState<string | null>(null);
  const [showDoc, setShowDoc] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const tryLoad = () => {
    try {
      const j = JSON.parse(text) as FlightJSON;
      if (!j || typeof j !== "object") throw new Error("Root must be an object");
      if (!j.meta) j.meta = {};
      if (!j.frames && !j.initial) throw new Error("Provide either 'frames' (recorded data) or 'initial' + 'script' (physics simulation)");
      onLoad(j);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const onFile = (file: File) => {
    const r = new FileReader();
    r.onload = () => setText(String(r.result));
    r.readAsText(file);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-[#c0c0c0] border-2 w-full max-w-5xl h-[88vh] flex flex-col" style={{ borderColor: "#fff #404040 #404040 #fff" }} onClick={(e) => e.stopPropagation()}>
        <div className="win-title">
          <span className="w-3 h-3 bg-[#c0c0c0] inline-block border border-black" />
          FDR_Import.exe — Flight Data JSON
          <span className="ml-auto flex gap-1">
            <button className="btn95 !px-2 !py-0" onClick={onClose}>×</button>
          </span>
        </div>
        <div className="flex gap-1 p-2 flex-wrap items-center text-black">
          <button className="btn95" onClick={() => setText(TEMPLATE_SCRIPT_JSON)}>TEMPLATE: PHYSICS SCRIPT</button>
          <button className="btn95" onClick={() => setText(TEMPLATE_FRAMES_JSON)}>TEMPLATE: RAW FDR FRAMES</button>
          <button className="btn95" onClick={() => fileRef.current?.click()}>OPEN .JSON FILE…</button>
          <input ref={fileRef} type="file" accept=".json,application/json" className="hidden" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
          <button className={`btn95 ${showDoc ? "active" : ""}`} onClick={() => setShowDoc((s) => !s)}>FORMAT REFERENCE</button>
          <span className="ml-auto text-[11px] font-sans">Paste your JSON below, then press LOAD &amp; RECONSTRUCT</span>
        </div>
        <div className="flex-1 min-h-0 flex gap-2 px-2 text-black">
          <textarea
            className="code flex-1 h-full p-2"
            value={text}
            onChange={(e) => setText(e.target.value)}
            spellCheck={false}
            onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) onFile(f); }}
            onDragOver={(e) => e.preventDefault()}
          />
          {showDoc && (
            <div className="w-[380px] bg-white border-2 p-2 overflow-auto text-[11px] font-sans leading-snug" style={{ borderColor: "#404040 #fff #fff #404040" }}>
              <h3 className="font-bold text-sm mb-1">JSON FORMAT</h3>
              <p className="mb-1"><b>meta</b>: title, aircraft, registration, operator, flight, date, startTimeUTC ("HH:MM:SS"), description.</p>
              <p className="mb-1"><b>aircraftModel</b>: <code>A300 | B737 | A320 | MD11 | B747</code></p>
              <p className="mb-1"><b>terrain</b>: <code>coastal | plains | mountain | airport | ocean</code>; <b>terrainElevation</b> (ft MSL of the ground)</p>
              <h4 className="font-bold mt-2">MODE A — Recorded frames</h4>
              <p className="mb-1"><b>frames[]</b>: samples with at least <code>t</code> (s) and <code>alt</code> (ft). Optional: ias, gs, vs, pitch, roll, hdg, aoa, beta, column, wheel, pedal (-1..1), elev, ail, rudder (deg), flaps, gear, spoilers, n1[], ff[], tla[], nz, ny, nx, ap, at, apMode, stickShaker, gpws, masterWarning, tailIntact, engineFail[], fire, crashed, event, x, y (m east/north).
                Missing values are interpolated or derived (position from ground speed &amp; heading).</p>
              <h4 className="font-bold mt-2">MODE B — Physics script</h4>
              <p className="mb-1"><b>initial</b>: alt, ias, hdg, pitch, roll, x, y, flaps, gear, throttle, ap.</p>
              <p className="mb-1"><b>script[]</b>: time-ordered segments. Each segment sets values that persist until changed:</p>
              <ul className="list-disc pl-4 mb-1">
                <li><code>column, wheel, pedal</code> −1..1 pilot inputs (only when ap=false)</li>
                <li><code>throttle</code> 0..1 (only when at=false)</li>
                <li><code>flaps</code> deg, <code>gear</code> bool, <code>spoilers</code> 0..1</li>
                <li><code>ap, at</code> autopilot / autothrottle</li>
                <li><code>apAlt, apVs, apHdg, apIas</code> autoflight targets</li>
                <li><code>engineFail: [0]</code> fail engine(s) by index; <code>fire</code> bool</li>
                <li><code>pedalOsc / wheelOsc / columnOsc: {"{amp, period}"}</code> oscillating input (cleared by the next segment)</li>
                <li><code>note</code> text shown in the event log</li>
              </ul>
              <p className="mb-1"><b>duration</b>: seconds to simulate (stops early on impact / full stop).</p>
              <p className="mt-2 text-[10px] text-gray-700">The physics model includes lift/drag/stall, rudder limiter, yaw damper, dutch roll, asymmetric thrust, fin structural limits (vertical stabilizer separation), overspeed breakup, GPWS logic, touchdown/crash detection and crash effects.</p>
            </div>
          )}
        </div>
        {err && <div className="mx-2 mt-2 bg-[#ffdddd] border border-red-700 text-red-800 text-[11px] font-sans px-2 py-1">ERROR: {err}</div>}
        <div className="flex gap-2 p-2 justify-end">
          <button className="btn95" onClick={onClose}>CANCEL</button>
          <button className="btn95 !bg-[#ffe680]" onClick={tryLoad}>LOAD &amp; RECONSTRUCT ▶</button>
        </div>
      </div>
    </div>
  );
}
