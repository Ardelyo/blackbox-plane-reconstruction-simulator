import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { D2R, FT2M } from "../aircraft";
import { sampleAt } from "../physics";
import { contactMode } from "../flightAudio";
import type { FlightRecording } from "../types";

const count=144;
const seed=(i:number)=>{const n=Math.sin(i*172.37+1.56)*15813.4;return n-Math.floor(n);};
const wrap=(x:number)=>x-Math.floor(x);

export function SurfaceEffects({rec,timeRef,span}:{
  rec:FlightRecording; timeRef:React.MutableRefObject<number>; span:number
}) {
  const mist=useRef<THREE.InstancedMesh>(null);
  const sparks=useRef<THREE.InstancedMesh>(null);
  const beads=useRef<THREE.InstancedMesh>(null);
  const foam=useRef<THREE.InstancedMesh>(null);
  const trail=useRef<THREE.InstancedMesh>(null);
  const dummy=useMemo(()=>new THREE.Object3D(),[]);
  const tint=useMemo(()=>new THREE.Color(),[]);
  const foamMap=useMemo(()=>{
    const c=document.createElement("canvas");
    c.width=c.height=128;
    const ctx=c.getContext("2d")!;
    for(let i=0;i<850;i++){
      const a=seed(i)*Math.PI*2,r=Math.sqrt(seed(i+200))*58;
      ctx.fillStyle="rgba(227,250,255,"+(.88-r/75)+")";
      ctx.beginPath();
      ctx.arc(64+Math.cos(a)*r,64+Math.sin(a)*r,1+seed(i+777)*3,0,Math.PI*2);
      ctx.fill();
    }
    return new THREE.CanvasTexture(c);
  },[]);
  useEffect(()=>()=>foamMap.dispose(),[foamMap]);
  const texture=useMemo(()=>{
    const c=document.createElement("canvas");
    c.width=c.height=128;
    const ctx=c.getContext("2d")!;
    const radial=ctx.createRadialGradient(64,64,0,64,64,64);
    radial.addColorStop(0,"#ffffffff");
    radial.addColorStop(.42,"#ffffff81");
    radial.addColorStop(1,"#ffffff00");
    ctx.fillStyle=radial;
    ctx.fillRect(0,0,128,128);
    return new THREE.CanvasTexture(c);
  },[]);
  useEffect(()=>()=>texture.dispose(),[texture]);

  useFrame(({camera})=>{
    const cloud=mist.current, hot=sparks.current, track=trail.current;
    const spray=beads.current;
    if(!spray)return;
    spray.count=0;
    const froth=foam.current;
    if (!cloud || !hot || !track || !froth) return;
    froth.count=0;
    cloud.count=hot.count=track.count=0;
    const t=timeRef.current;
    const first=rec.frames[0]?.t;
    if(first===undefined) return;
    const f=sampleAt(rec,t);
    if (!f.onGround && !f.crashed) return;
    const ground=rec.terrainElevation*FT2M;
    const surface=(x:number,y:number)=>ground+(rec.terrain==="airport" && Math.abs(x)<30 && y>=0 && y<=3200 ? .53 : .04);
    // Puffs are anchored to the sampled path so they remain behind the aircraft
    // while it yaws, slides, slows or the recording is scrubbed.
    for(let i=0;i<count;i++){
      const phase=wrap(t/1.8+seed(i));
      const age=phase*1.8;
      if(t-age<first)continue;
      const past=sampleAt(rec,t-age);
      const mode=contactMode(past,rec);
      if(mode==="air" || past.gs<4)continue;
      const water=mode==="water", tire=mode==="wheels";
      if(tire && (past.t-first<.15 || contactMode(sampleAt(rec,past.t-.42),rec)!=="air"))continue;
      const speed=Math.min(1.3,past.gs/125);
      const yaw=past.hdg*D2R;
      const side=i%2 ? -1 : 1;
      const cross=side*(span*(water ? .049 : .061)+age*(water?3+seed(i+30)*9:1.8)*speed+seed(i+41));
      const aft=span*.06+seed(i+81)*3;
      const y=water ? Math.max(0,age*(3+seed(i+12)*8)*speed-4.905*age*age) : age*(1.2+seed(i+90)*1.6);
      dummy.position.set(past.x+cross*Math.cos(yaw)-aft*Math.sin(yaw)+age*1.8,
        surface(past.x,past.y)+y+.4,-past.y+cross*Math.sin(yaw)+aft*Math.cos(yaw));
      if (water && y>.08) {
        dummy.rotation.set(phase-.5,-yaw,side*-.7);
        dummy.scale.set(.075,.2+seed(i+71)*.43,.075);
        dummy.updateMatrix();
        spray.setMatrixAt(spray.count++,dummy.matrix);
      }
      dummy.quaternion.copy(camera.quaternion);
      const size=(water?2.1:tire?2.9:2.2)*(.34+speed)*(.3+Math.sin(phase*Math.PI))*(1-phase*phase);
      dummy.scale.set(size*1.5,size,1);
      dummy.updateMatrix();
      cloud.setMatrixAt(cloud.count,dummy.matrix);
      cloud.setColorAt(cloud.count++,tint.set(water?"#d2f2ff":tire?"#e1e6ed":rec.terrain==="airport"?"#968e82":"#c09a68"));
    }
    const state=contactMode(f,rec);
    if(state==="scrape" && f.gs>4){
      const yaw=f.hdg*D2R, speed=Math.min(1.4,f.gs/110);
      for(let i=0;i<100;i++){
        const life=.18+seed(i)*.42, p=wrap(t/life+seed(i+30)), age=p*life;
        const lateral=(i%2?1:-1)*(span*.058+age*seed(i+7)*10);
        const aft=span*.07+age*speed*(23+seed(i+72)*41);
        dummy.position.set(f.x+Math.cos(yaw)*lateral-Math.sin(yaw)*aft,
          surface(f.x,f.y)+.12+4.905*age*(life-age)*speed*3,-f.y+Math.sin(yaw)*lateral+Math.cos(yaw)*aft);
        dummy.rotation.set((p-.5)*.39,-yaw+(seed(i+50)-.5)*.27,0,"YXZ");
        dummy.scale.set(.045,.046,(.24+seed(i+30)*1.7)*speed*(1-p));
        dummy.updateMatrix();
        hot.setMatrixAt(hot.count,dummy.matrix);
        hot.setColorAt(hot.count++,tint.setRGB(1,.85-.71*p,.24*(1-p)));
      }
    }
    for(let i=0;i<96;i++){
      const age=i*.065;
      if(t-age-.065<first)break;
      const a=sampleAt(rec,t-age), b=sampleAt(rec,t-age-.065);
      const mode=contactMode(a,rec);
      if(mode==="air" || a.gs<2)continue;
      const water=mode==="water";
      const dx=a.x-b.x, dy=a.y-b.y, yaw=Math.atan2(dx,dy);
      for(const sign of [-1,1]){
        const offset=sign*(span*.055+(water?age*3.3:0));
        dummy.position.set((a.x+b.x)*.5+offset*Math.cos(yaw),surface(a.x,a.y),
          -(a.y+b.y)*.5+offset*Math.sin(yaw));
        if (water) {
          for(let j=0;j<4;j++){
            const k=i*4+j;
            const spread=(1+age*.8)*seed(k+44);
            dummy.position.set(a.x+Math.cos(yaw)*(offset+sign*spread)-dx*j*.25,
              surface(a.x,a.y)+.045+seed(k)*.09,-a.y+Math.sin(yaw)*(offset+sign*spread)+dy*j*.25);
            dummy.rotation.set(-Math.PI/2,-yaw,0,"YXZ");
            const factor=(1-i/96)*(.63+seed(k+80));
            dummy.scale.set((2.8+age*2.6)*factor,5.8*factor,1);
            dummy.updateMatrix();
            froth.setMatrixAt(froth.count++,dummy.matrix);
          }
          continue;
        }
        dummy.rotation.set(0,-yaw,0);
        dummy.scale.set((mode==="wheels" ? .34 : .74)*(1-i/96),.022,Math.hypot(dx,dy)+.22);
        dummy.updateMatrix();
        track.setMatrixAt(track.count,dummy.matrix);
        track.setColorAt(track.count++,tint.set("#191719"));
      }
    }
    for(const mesh of [cloud,hot,track,froth,spray]){
      mesh.instanceMatrix.needsUpdate=true;
      if(mesh.instanceColor)mesh.instanceColor.needsUpdate=true;
    }
  });
  return <>
    <instancedMesh ref={mist} args={[undefined,undefined,count]} frustumCulled={false}>
      <planeGeometry/><meshBasicMaterial map={texture} transparent depthWrite={false} opacity={.48}/>
    </instancedMesh>
    <instancedMesh ref={beads} args={[undefined,undefined,count]} frustumCulled={false}>
      <sphereGeometry args={[1,4,3]}/><meshBasicMaterial color="#e3faff" transparent opacity={.74} depthWrite={false}/>
    </instancedMesh>
    <instancedMesh ref={foam} args={[undefined,undefined,384]} frustumCulled={false}>
      <planeGeometry/><meshBasicMaterial map={foamMap} transparent depthWrite={false} opacity={.63} color="#e0fbff"/>
    </instancedMesh>
    <instancedMesh ref={sparks} args={[undefined,undefined,100]} frustumCulled={false}>
      <boxGeometry/><meshBasicMaterial transparent depthWrite={false} blending={THREE.AdditiveBlending}/>
    </instancedMesh>
    <instancedMesh ref={trail} args={[undefined,undefined,192]} frustumCulled={false}>
      <boxGeometry/><meshBasicMaterial transparent depthWrite={false} opacity={.56}/>
    </instancedMesh>
  </>;
}
