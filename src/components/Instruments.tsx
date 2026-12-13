import type { FDRFrame } from "../types";

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function Bezel({ title, children, className = "", titleClass = "" }: { title?: string; children: React.ReactNode; className?: string; titleClass?: string }) {
  return (
    <div className={`bezel flex flex-col ${className}`}>
      {title && <div className={`ins-title ${titleClass}`}>{title}</div>}
      <div className="flex-1 min-h-0 flex items-center justify-center">{children}</div>
    </div>
  );
}

// ---------------- Attitude Director Indicator ----------------
export function ADI({ f }: { f: FDRFrame }) {
  const R = 92;
  const pxPerDeg = 3.2;
  const pitch = clamp(f.pitch, -80, 80);
  const roll = f.roll;
  const ladder = [];
  for (let d = -60; d <= 60; d += 10) {
    if (d === 0) continue;
    const w = d % 20 === 0 ? 40 : 24;
    ladder.push(
      <g key={d} transform={`translate(0,${-d * pxPerDeg})`}>
        <line x1={-w} x2={w} y1={0} y2={0} stroke="#fff" strokeWidth={1.6} />
        <text x={w + 6} y={4} fill="#fff" fontSize={10} fontFamily="Courier New, monospace">{Math.abs(d)}</text>
        <text x={-w - 6} y={4} fill="#fff" fontSize={10} textAnchor="end" fontFamily="Courier New, monospace">{Math.abs(d)}</text>
      </g>,
    );
  }
  for (let d = -55; d <= 55; d += 10) {
    ladder.push(<line key={"s" + d} x1={-10} x2={10} y1={-d * pxPerDeg} y2={-d * pxPerDeg} stroke="#fff" strokeWidth={1} />);
  }
  const rollTicks = [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60];
  return (
    <svg viewBox="-110 -110 220 220" className="w-full h-full">
      <defs>
        <clipPath id="adiClip"><circle r={R} /></clipPath>
      </defs>
      <circle r={R + 8} fill="#15161a" stroke="#6b6d72" strokeWidth={3} />
      <g clipPath="url(#adiClip)">
        <g transform={`rotate(${-roll})`}>
          <g transform={`translate(0,${pitch * pxPerDeg})`}>
            <rect x={-400} y={-800} width={800} height={800} fill="#2f7ff0" />
            <rect x={-400} y={0} width={800} height={800} fill="#8a5a24" />
            <line x1={-400} x2={400} y1={0} y2={0} stroke="#fff" strokeWidth={2} />
            {ladder}
          </g>
          {/* roll scale */}
          {rollTicks.map((d) => (
            <line key={d} transform={`rotate(${d})`} x1={0} x2={0} y1={-R} y2={-R + (d % 30 === 0 ? 12 : 7)} stroke="#fff" strokeWidth={d === 0 ? 3 : 1.5} />
          ))}
        </g>
      </g>
      {/* roll pointer (fixed) */}
      <polygon points={`0,${-R + 2} -7,${-R + 16} 7,${-R + 16}`} fill="#ffcc00" />
      {/* aircraft symbol */}
      <g stroke="#ffcc00" strokeWidth={4} fill="none">
        <line x1={-60} x2={-22} y1={0} y2={0} />
        <line x1={22} x2={60} y1={0} y2={0} />
        <polyline points="-22,0 -10,12 0,0 10,12 22,0" />
      </g>
      <circle r={3} fill="#ffcc00" />
      {/* slip indicator */}
      <rect x={-30} y={R - 18} width={60} height={12} fill="#222" stroke="#888" />
      <rect x={clamp(-f.ny * 120, -26, 26) - 6} y={R - 17} width={12} height={10} fill="#fff" />
      {f.stickShaker && <text x={0} y={-R + 40} textAnchor="middle" fill="#ff3030" fontSize={13} fontWeight="bold" fontFamily="Arial">STALL</text>}
      <circle r={R} fill="none" stroke="#9a9ca2" strokeWidth={2.5} />
    </svg>
  );
}

// ---------------- Round dial helper ----------------
function Dial({ children, label }: { children: React.ReactNode; label?: string }) {
  return (
    <svg viewBox="-110 -110 220 220" className="w-full h-full">
      <circle r={104} fill="#0d0d10" stroke="#777a80" strokeWidth={5} />
      <circle r={96} fill="#141519" stroke="#3a3b40" strokeWidth={1} />
      {children}
      {label && <text y={-46} textAnchor="middle" fill="#cfd2d8" fontSize={11} fontFamily="Arial" letterSpacing={1}>{label}</text>}
    </svg>
  );
}

export function Airspeed({ f }: { f: FDRFrame }) {
  const max = 450;
  const toAng = (v: number) => -135 + (clamp(v, 0, max) / max) * 300; // wait: 0..max maps -135..165 (300 deg sweep)
  const ticks = [];
  for (let v = 0; v <= max; v += 10) {
    const a = toAng(v);
    const major = v % 50 === 0;
    ticks.push(<line key={v} transform={`rotate(${a})`} x1={0} x2={0} y1={-90} y2={major ? -76 : -83} stroke={v >= 340 ? "#ff3b3b" : "#fff"} strokeWidth={major ? 2.5 : 1} />);
    if (major && v % 100 === 0) {
      const rad = ((a - 90) * Math.PI) / 180;
      ticks.push(<text key={"t" + v} x={Math.cos(rad) * 62} y={Math.sin(rad) * 62 + 5} fill="#fff" fontSize={14} textAnchor="middle" fontFamily="Arial" fontWeight="bold">{v}</text>);
    }
  }
  const a = toAng(f.ias);
  return (
    <Dial label="AIRSPEED">
      {ticks}
      <text y={-30} textAnchor="middle" fill="#8a8d94" fontSize={9} fontFamily="Arial">KNOTS</text>
      <rect x={-30} y={30} width={60} height={22} fill="#000" stroke="#666" />
      <text y={47} textAnchor="middle" fill="#fff" fontSize={17} fontFamily="Courier New, monospace" fontWeight="bold">{Math.round(f.ias).toString().padStart(3, "0")}</text>
      <g transform={`rotate(${a})`}>
        <polygon points="0,-88 -5,-60 -4,14 4,14 5,-60" fill="#fff" />
        <polygon points="0,-88 -5,-60 0,-70 5,-60" fill="#ddd" />
      </g>
      <circle r={7} fill="#333" stroke="#999" />
    </Dial>
  );
}

export function Altimeter({ f }: { f: FDRFrame }) {
  const alt = Math.max(0, f.alt);
  const a100 = ((alt % 1000) / 1000) * 360;
  const a1000 = ((alt % 10000) / 10000) * 360;
  const ticks = [];
  for (let i = 0; i < 50; i++) {
    const a = i * 7.2;
    const major = i % 5 === 0;
    ticks.push(<line key={i} transform={`rotate(${a})`} x1={0} x2={0} y1={-90} y2={major ? -76 : -84} stroke="#fff" strokeWidth={major ? 2.5 : 1} />);
    if (major) {
      const rad = ((a - 90) * Math.PI) / 180;
      ticks.push(<text key={"t" + i} x={Math.cos(rad) * 62} y={Math.sin(rad) * 62 + 5} fill="#fff" fontSize={15} textAnchor="middle" fontFamily="Arial" fontWeight="bold">{i / 5}</text>);
    }
  }
  const altStr = Math.round(alt).toString().padStart(5, "0");
  return (
    <Dial label="ALTITUDE">
      {ticks}
      <rect x={-36} y={28} width={72} height={22} fill="#000" stroke="#666" />
      <text y={45} textAnchor="middle" fill="#fff" fontSize={17} fontFamily="Courier New, monospace" fontWeight="bold">{altStr}</text>
      <text y={-30} textAnchor="middle" fill="#8a8d94" fontSize={9} fontFamily="Arial">FEET x 100</text>
      <g transform={`rotate(${a1000})`}>
        <polygon points="0,-55 -7,-40 -5,10 5,10 7,-40" fill="#fff" />
      </g>
      <g transform={`rotate(${a100})`}>
        <polygon points="0,-88 -4,-70 -3,12 3,12 4,-70" fill="#fff" />
      </g>
      <circle r={7} fill="#333" stroke="#999" />
    </Dial>
  );
}

export function HSI({ f }: { f: FDRFrame }) {
  const ticks = [];
  for (let d = 0; d < 360; d += 5) {
    const major = d % 30 === 0;
    ticks.push(<line key={d} transform={`rotate(${d})`} x1={0} x2={0} y1={-88} y2={major ? -74 : d % 10 === 0 ? -80 : -84} stroke="#fff" strokeWidth={major ? 2 : 1} />);
    if (major) {
      const lbl = d === 0 ? "N" : d === 90 ? "E" : d === 180 ? "S" : d === 270 ? "W" : String(d / 10);
      ticks.push(<text key={"t" + d} transform={`rotate(${d}) translate(0,-58)`} textAnchor="middle" fill={/[NESW]/.test(lbl) ? "#ffcc00" : "#fff"} fontSize={13} fontFamily="Arial" fontWeight="bold">{lbl}</text>);
    }
  }
  return (
    <Dial>
      <g transform={`rotate(${-f.hdg})`}>{ticks}</g>
      {/* lubber */}
      <polygon points="0,-102 -7,-90 7,-90" fill="#ffcc00" />
      {/* aircraft symbol */}
      <g stroke="#ffcc00" strokeWidth={3} fill="none">
        <line x1={0} y1={-26} x2={0} y2={22} />
        <line x1={-22} y1={-4} x2={22} y2={-4} />
        <line x1={-9} y1={18} x2={9} y2={18} />
      </g>
      <rect x={-28} y={40} width={56} height={22} fill="#000" stroke="#666" />
      <text y={57} textAnchor="middle" fill="#fff" fontSize={17} fontFamily="Courier New, monospace" fontWeight="bold">{Math.round(f.hdg).toString().padStart(3, "0")}</text>
      <text y={-40} textAnchor="middle" fill="#8a8d94" fontSize={9} fontFamily="Arial">HDG</text>
    </Dial>
  );
}

// ---------------- Vertical bar gauge ----------------
export function VBar({ value, min, max, label, unit, color = "#33ff55", center = false, ticks = 5, danger }: {
  value: number; min: number; max: number; label: string; unit?: string; color?: string; center?: boolean; ticks?: number; danger?: [number, number];
}) {
  const H = 150, W = 26;
  const frac = (v: number) => clamp((v - min) / (max - min), 0, 1);
  const y = (v: number) => 20 + (1 - frac(v)) * H;
  const zero = center ? y(0) : y(min);
  const cur = y(value);
  const tickEls = [];
  for (let i = 0; i <= ticks; i++) {
    const v = min + ((max - min) * i) / ticks;
    tickEls.push(
      <g key={i}>
        <line x1={W + 2} x2={W + 7} y1={y(v)} y2={y(v)} stroke="#bbb" strokeWidth={1} />
        <text x={W + 10} y={y(v) + 3} fill="#ddd" fontSize={9} fontFamily="Courier New, monospace">{Number.isInteger(v) ? v : v.toFixed(1)}</text>
      </g>,
    );
  }
  const inDanger = danger && (value < danger[0] || value > danger[1]);
  return (
    <svg viewBox="0 0 64 200" className="h-full" preserveAspectRatio="xMidYMid meet">
      <text x={32} y={12} textAnchor="middle" fill="#fff" fontSize={9} fontFamily="Arial" fontWeight="bold">{label}</text>
      <rect x={0} y={20} width={W} height={H} fill="#0a0a0a" stroke="#8a8a8a" />
      <rect x={1} y={Math.min(zero, cur)} width={W - 2} height={Math.abs(zero - cur)} fill={inDanger ? "#ff3030" : color} />
      <line x1={0} x2={W} y1={zero} y2={zero} stroke="#fff" strokeWidth={1} />
      {tickEls}
      <text x={30} y={188} textAnchor="middle" fill="#ffcc00" fontSize={11} fontFamily="Courier New, monospace" fontWeight="bold">{Math.abs(value) >= 100 ? Math.round(value) : value.toFixed(1)}</text>
      {unit && <text x={30} y={198} textAnchor="middle" fill="#888" fontSize={7} fontFamily="Arial">{unit}</text>}
    </svg>
  );
}

// ---------------- Rudder pedal / surface (image-1 style) ----------------
export function RudderPanel({ f, onPedalMove }: { f: FDRFrame; onPedalMove?: (pedal: number) => void }) {
  const handlePointer = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!onPedalMove || !e.currentTarget.hasPointerCapture(e.pointerId) || e.buttons !== 1) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const size = Math.min(rect.width, rect.height);
    const nx = 0.5 + (e.clientX - rect.left - rect.width / 2) / size;
    const pedal = clamp((nx * 200 - 100) / 80, -1, 1);
    onPedalMove(pedal);
  };

  const HBar = ({ v, max, y, label }: { v: number; max: number; y: number; label: string }) => {
    const W = 160;
    const x = 20 + ((clamp(v, -max, max) + max) / (2 * max)) * W;
    return (
      <g>
        <text x={100} y={y - 12} textAnchor="middle" fill="#fff" fontSize={16} fontFamily="Arial" fontWeight="bold">{label}</text>
        <line x1={20} x2={20 + W} y1={y} y2={y} stroke="#d0d0d0" strokeWidth={2} />
        {[-1, -0.5, 0, 0.5, 1].map((k) => (
          <line key={k} x1={20 + ((k + 1) / 2) * W} x2={20 + ((k + 1) / 2) * W} y1={y - 6} y2={y + 6} stroke="#d0d0d0" strokeWidth={k === 0 ? 3 : 1.5} />
        ))}
        <line x1={20} x2={20} y1={y - 10} y2={y + 10} stroke="#ff4040" strokeWidth={3} />
        <line x1={20 + W} x2={20 + W} y1={y - 10} y2={y + 10} stroke="#ff4040" strokeWidth={3} />
        <polygon points={`${x},${y - 4} ${x - 8},${y + 12} ${x + 8},${y + 12}`} fill="#fff" />
        <text x={x} y={y + 24} textAnchor="middle" fill="#ffcc00" fontSize={10} fontFamily="Courier New, monospace">{v > 0 ? "R" : v < 0 ? "L" : ""}{Math.abs(v).toFixed(max === 1 ? 2 : 1)}</text>
      </g>
    );
  };
  return (
    <svg
      viewBox="0 0 200 200"
      className="w-full h-full cursor-pointer"
      style={{ touchAction: onPedalMove ? "none" : "auto" }}
      onPointerDown={e => {
        if (!onPedalMove) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        handlePointer(e);
      }}
      onLostPointerCapture={() => onPedalMove?.(0)}
      onPointerMove={handlePointer}
    >
      <text x={100} y={20} textAnchor="middle" fill="#fff" fontSize={18} fontFamily="Arial" fontWeight="bold" letterSpacing={2}>RUDDER:</text>
      <HBar v={f.pedal} max={1} y={58} label="PEDAL" />
      <line x1={10} x2={190} y1={96} y2={96} stroke="#666" />
      <HBar v={f.rudder} max={30} y={128} label="SURFACE" />
      <text x={100} y={172} textAnchor="middle" fill="#bbb" fontSize={10} fontFamily="Courier New, monospace">SURFACE {f.rudder.toFixed(1)}°</text>
      <text x={100} y={190} textAnchor="middle" fill={Math.abs(f.beta) > 10 ? "#ff4040" : "#bbb"} fontSize={10} fontFamily="Courier New, monospace">SIDESLIP {f.beta.toFixed(1)}°</text>
    </svg>
  );
}

// ---------------- Control column / wheel ----------------
export function YokePanel({ f, onInteractiveMove }: { f: FDRFrame; onInteractiveMove?: (wheel: number, column: number) => void }) {
  const cx = 100 + f.wheel * 60;
  const cy = 100 - f.column * 55;

  const handlePointer = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!onInteractiveMove || !e.currentTarget.hasPointerCapture(e.pointerId) || e.buttons !== 1) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const size = Math.min(rect.width, rect.height);
    const nx = 0.5 + (e.clientX - rect.left - rect.width / 2) / size;
    const ny = 0.5 + (e.clientY - rect.top - rect.height / 2) / size;
    const wheel = clamp((nx * 200 - 100) / 60, -1, 1);
    const column = clamp(-((ny * 200 - 100) / 55), -1, 1);
    onInteractiveMove(wheel, column);
  };

  return (
    <svg
      viewBox="0 0 200 200"
      className="w-full h-full cursor-crosshair"
      style={{ touchAction: onInteractiveMove ? "none" : "auto" }}
      onPointerDown={e => {
        if (!onInteractiveMove) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        handlePointer(e);
      }}
      onLostPointerCapture={() => onInteractiveMove?.(0, 0)}
      onPointerMove={handlePointer}
    >
      <text x={100} y={16} textAnchor="middle" fill="#fff" fontSize={11} fontFamily="Arial" fontWeight="bold">CONTROL WHEEL / COLUMN</text>
      <rect x={38} y={38} width={124} height={124} fill="#0a0a0a" stroke="#9a9a9a" />
      <line x1={100} x2={100} y1={38} y2={162} stroke="#444" />
      <line x1={38} x2={162} y1={100} y2={100} stroke="#444" />
      {[-0.5, 0.5].map((k) => (
        <g key={k}>
          <line x1={100 + k * 120} x2={100 + k * 120} y1={96} y2={104} stroke="#777" />
          <line x1={96} x2={104} y1={100 - k * 110} y2={100 - k * 110} stroke="#777" />
        </g>
      ))}
      {/* trace crosshair */}
      <line x1={cx} x2={cx} y1={38} y2={162} stroke="#22aa33" strokeDasharray="3 3" />
      <line x1={38} x2={162} y1={cy} y2={cy} stroke="#22aa33" strokeDasharray="3 3" />
      {/* yoke symbol */}
      <g transform={`translate(${cx},${cy}) rotate(${f.wheel * 70})`}>
        <path d="M -22 -6 Q -30 8 -18 12 L -8 6 L 8 6 L 18 12 Q 30 8 22 -6 Q 12 -14 0 -12 Q -12 -14 -22 -6 Z" fill="#dcdcdc" stroke="#333" />
        <circle r={4} fill="#333" />
      </g>
      <text x={100} y={178} textAnchor="middle" fill="#ffcc00" fontSize={10} fontFamily="Courier New, monospace">
        WHL {f.wheel > 0 ? "R" : "L"}{Math.abs(f.wheel * 100).toFixed(0)}%  COL {f.column > 0 ? "AFT" : "FWD"} {Math.abs(f.column * 100).toFixed(0)}%
      </text>
      <text x={100} y={192} textAnchor="middle" fill="#bbb" fontSize={9} fontFamily="Courier New, monospace">AIL {f.ail.toFixed(1)}°  ELEV {f.elev.toFixed(1)}°</text>
    </svg>
  );
}

// ---------------- Tail section (rear view of fin) ----------------
export function TailSection({ f }: { f: FDRFrame }) {
  const stress = clamp((Math.abs(f.beta) * 0.6 + Math.abs(f.rudder) * 0.5) / 18, 0, 1);
  const col = !f.tailIntact ? "#ff2020" : `rgb(${Math.round(200 + 55 * stress)},${Math.round(200 - 170 * stress)},${Math.round(200 - 190 * stress)})`;
  const rud = f.rudder;
  return (
    <svg viewBox="0 0 160 200" className="w-full h-full">
      <text x={80} y={16} textAnchor="middle" fill="#fff" fontSize={14} fontFamily="Arial" fontWeight="bold">TAIL</text>
      <text x={80} y={32} textAnchor="middle" fill="#fff" fontSize={14} fontFamily="Arial" fontWeight="bold">SECTION</text>
      <g transform={`translate(80,180) rotate(${f.roll})`}>
        {/* fuselage circle */}
        <ellipse cx={0} cy={-14} rx={26} ry={16} fill="#d8d8d8" stroke="#555" />
        {/* horizontal stab */}
        <polygon points="-70,-24 -20,-20 20,-20 70,-24 70,-18 -70,-18" fill="#cfcfcf" stroke="#444" />
        {/* fin */}
        {f.tailIntact ? (
          <g>
            <polygon points={`-9,-28 9,-28 5,-118 -5,-118`} fill={col} stroke="#333" />
            {/* rudder as seen from behind, deflected */}
            <polygon points={`${-5 + rud * 0.6},-32 ${5 + rud * 0.6},-32 ${3 + rud * 1.2},-110 ${-3 + rud * 1.2},-110`} fill={col} stroke="#222" />
            {/* red stress arrows when high */}
            {stress > 0.55 && (
              <g fill="#ff3030">
                <polygon points="-40,-70 -18,-78 -18,-62" />
                <polygon points="40,-70 18,-78 18,-62" />
              </g>
            )}
          </g>
        ) : (
          <g>
            <polygon points="-9,-28 9,-28 7,-40 -7,-40" fill="#ff2020" stroke="#333" />
            <text y={-80} textAnchor="middle" fill="#ff3030" fontSize={12} fontFamily="Arial" fontWeight="bold">SEPARATED</text>
          </g>
        )}
      </g>
      <text x={80} y={196} textAnchor="middle" fill="#bbb" fontSize={9} fontFamily="Courier New, monospace">FIN LOAD {Math.round(stress * 100)}%</text>
    </svg>
  );
}

// ---------------- Engines ----------------
export function EnginePanel({ f, engines }: { f: FDRFrame; engines: number }) {
  const n = Math.max(engines, f.n1.length);
  return (
    <div className="flex flex-col h-full w-full text-[11px] font-mono text-white px-1">
      <div className="grid gap-1" style={{ gridTemplateColumns: `52px repeat(${n}, 1fr)` }}>
        <div />
        {Array.from({ length: n }, (_, i) => (
          <div key={i} className="text-center font-bold text-[#e8e8e8]">ENG{i + 1}</div>
        ))}
        <div className="text-[#bbb]">N1 %</div>
        {Array.from({ length: n }, (_, i) => (
          <div key={i} className={`text-center ${f.engineFail[i] ? "text-red-500" : "text-[#33ff55]"}`}>{(f.n1[i] ?? 0).toFixed(1)}</div>
        ))}
        <div className="text-[#bbb]">FF pph</div>
        {Array.from({ length: n }, (_, i) => (
          <div key={i} className="text-center">{Math.round(f.ff?.[i] ?? 0)}</div>
        ))}
        <div className="text-[#bbb]">TLA</div>
        {Array.from({ length: n }, (_, i) => (
          <div key={i} className="text-center">{Math.round((f.tla?.[i] ?? 0) * 100)}%</div>
        ))}
      </div>
      <div className="flex-1 flex items-end justify-around mt-1 min-h-0 pb-1">
        {Array.from({ length: n }, (_, i) => {
          const v = clamp((f.n1[i] ?? 0) / 110, 0, 1);
          const fail = f.engineFail[i];
          return (
            <div key={i} className="flex flex-col items-center h-full justify-end w-8">
              <div className="w-5 flex-1 bg-black border border-[#8a8a8a] relative">
                <div className="absolute bottom-0 left-0 right-0" style={{ height: `${v * 100}%`, background: fail ? "#ff3030" : "#33ff55" }} />
                <div className="absolute left-0 right-0 border-t border-red-500" style={{ bottom: `${(100 / 110) * 100}%` }} />
              </div>
              {fail && <div className="text-red-500 text-[9px] font-bold">FAIL</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------- Status lights ----------------
export function StatusLight({ label, on, color = "#33ff55", offColor = "#333", text }: { label: string; on: boolean; color?: string; offColor?: string; text?: string }) {
  return (
    <div className="flex items-center gap-1">
      <span className="text-[10px] font-bold text-[#cfd2d8] font-mono w-10">{label}</span>
      <span className="px-1.5 py-0.5 text-[10px] font-bold font-mono min-w-[48px] text-center border border-[#555]" style={{ background: on ? color : offColor, color: on ? "#000" : "#777" }}>
        {text ?? (on ? "ON" : "OFF")}
      </span>
    </div>
  );
}
