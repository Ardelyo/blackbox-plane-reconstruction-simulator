import { useEffect, useRef, useState } from "react";
import type { FDRFrame, FlightRecording } from "./types";
import { isOverWater } from "./physics";

export function contactMode(f: FDRFrame, rec: FlightRecording) {
  if (!f.onGround && !f.crashed) return "air";
  if (f.floatingOnWater || isOverWater(f.x,f.y,rec.terrain)) return "water";
  if (!f.gear || f.scrapedBelly || f.hasSparks || f.crashed ||
      (f.gearIntact && Object.values(f.gearIntact).includes(false))) return "scrape";
  return "wheels";
}

function createMixer() {
  const ctx = new AudioContext();
  const main = ctx.createGain();
  const limiter = ctx.createDynamicsCompressor();
  main.gain.value = 0;
  main.connect(limiter).connect(ctx.destination);
  const noise = ctx.createBuffer(1,ctx.sampleRate*3,ctx.sampleRate);
  const samples = noise.getChannelData(0);
  for (let i=0;i<samples.length;i++) samples[i] = Math.random()*2-1;
  function source(tone: boolean, hz: number, quality = .7) {
    const gain = ctx.createGain();
    gain.gain.value=0;
    gain.connect(main);
    if (tone) {
      const osc = ctx.createOscillator();
      osc.frequency.value=hz;
      osc.connect(gain);
      osc.start();
      return { level:gain.gain, pitch:osc.frequency };
    }
    const filter = ctx.createBiquadFilter();
    filter.type="bandpass";
    filter.Q.value=quality;
    filter.frequency.value=hz;
    const loop=ctx.createBufferSource();
    loop.buffer=noise;
    loop.loop=true;
    loop.connect(filter).connect(gain);
    loop.start();
    return {level:gain.gain,pitch:filter.frequency};
  }
  const fan=source(true,86), turbine=source(true,420), wind=source(false,620);
  const roll=source(false,98), metal=source(false,2300,2), surf=source(false,1100);
  const alarm=source(true,820), hit=source(false,180), snap=source(false,3400);
  let previous: FDRFrame | null=null;
  let recording: FlightRecording["meta"] | undefined;
  function smooth(param: AudioParam, value: number) {
    param.setTargetAtTime(value,ctx.currentTime,.035);
  }
  function pulse(param: AudioParam, value: number, decay: number) {
    const now=ctx.currentTime;
    param.cancelScheduledValues(now);
    param.setValueAtTime(.0001,now);
    param.linearRampToValueAtTime(value,now+.009);
    param.exponentialRampToValueAtTime(.0001,now+decay);
  }
  function update(f: FDRFrame|null, rec: FlightRecording|null, running:boolean) {
    const active = running && f && rec && !document.hidden;
    smooth(main.gain,active ? .47 : 0);
    if (!active || !rec || !f) { previous=null; return; }
    const mode=contactMode(f,rec);
    const speed=Math.min(1,f.gs/120);
    const rpm=f.crashed ? 0 : f.n1.reduce((s,n,i)=>s+(f.engineDetached?.[i]?0:n),0)/Math.max(1,f.n1.length)/100;
    smooth(fan.pitch,43+rpm*93);
    smooth(turbine.pitch,245+rpm*680);
    smooth(fan.level,rpm*.09);
    smooth(turbine.level,rpm*.027);
    smooth(wind.level,Math.min(.17,f.ias*.00047));
    smooth(roll.level,mode==="wheels" ? speed*.58 : mode==="scrape" ? speed*.94 : 0);
    smooth(roll.pitch,58+speed*78);
    smooth(metal.level,mode==="scrape" ? speed*(.29+.09*Math.sin(f.t*41)) : 0);
    smooth(metal.pitch,1160+speed*880+Math.sin(f.t*14)*270);
    smooth(surf.level,mode==="water" ? .05+speed*.49 : 0);
    smooth(surf.pitch,340+speed*930);
    const warning = mode==="air" && (f.gpws || f.stickShaker || f.masterWarning);
    smooth(alarm.level,warning && f.t%1.4<.32 ? .072 : 0);
    smooth(alarm.pitch,f.t%1.4<.16 ? 740 : 555);
    if (previous && recording===rec.meta && f.t>previous.t && f.t-previous.t<.6) {
      const before=contactMode(previous,rec);
      if (before==="air" && mode!=="air") {
        smooth(hit.pitch,mode==="water"?580:155);
        pulse(hit.level,.48+Math.min(1.4,Math.abs(previous.vs)/950),mode==="water"?1.35:.58);
        if(mode==="wheels") pulse(snap.level,.19,.24);
      }
      if ((previous.tailIntact && !f.tailIntact) || (previous.leftWingIntact && !f.leftWingIntact) ||
          (previous.rightWingIntact && !f.rightWingIntact) || f.engineDetached?.some((lost,i)=>lost&&!previous?.engineDetached?.[i])) {
        pulse(snap.level,.46,.39);
      }
    } else {
      for(const burst of [hit,snap]) {
        burst.level.cancelScheduledValues(ctx.currentTime);
        smooth(burst.level,0);
      }
    }
    previous=f;
    recording=rec.meta;
  }
  return {ctx,update};
}

export function useFlightAudio(f: FDRFrame|null, rec: FlightRecording|null, running:boolean) {
  const mixer=useRef<ReturnType<typeof createMixer>|null>(null);
  const [enabled,setEnabled]=useState(false);
  const [error,setError]=useState(false);
  useEffect(()=>{
    const update=()=>mixer.current?.update(f,rec,running && enabled);
    update();
    document.addEventListener("visibilitychange",update);
    return ()=>document.removeEventListener("visibilitychange",update);
  },[f,rec,running,enabled]);
  useEffect(()=>()=>{ void mixer.current?.ctx.close(); mixer.current=null; },[]);
  async function toggle() {
    try {
      if (!enabled) {
        mixer.current ??= createMixer();
        await mixer.current.ctx.resume();
      }
      setEnabled(!enabled);
      setError(false);
    } catch { setError(true); }
  }
  return {enabled,toggle,error};
}
