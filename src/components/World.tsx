import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import type { TerrainType } from "../types";
import { isOverWater } from "../physics";

function randomSource(seed: number) {
  return () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
}

// A camera-centred sky with wind advection evaluated at recorder time.
export function Atmosphere({ night, time }: { night: boolean; time: React.MutableRefObject<number> }) {
  const sky = useRef<THREE.Mesh>(null);
  const uniforms = useMemo(() => {
    const rand = randomSource(313);
    const bytes = Uint8Array.from({ length: 256 * 256 }, () => rand() * 256);
    const map = new THREE.DataTexture(bytes, 256, 256, THREE.RedFormat);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.minFilter = map.magFilter = THREE.LinearFilter;
    map.needsUpdate = true;
    return { field: { value: map }, drift: { value: new THREE.Vector2() }, dark: { value: Number(night) } };
  }, [night]);
  useEffect(() => () => uniforms.field.value.dispose(), [uniforms]);
  useFrame(({ camera }) => {
    sky.current?.position.copy(camera.position);
    uniforms.drift.value.set(camera.position.x - 12 * time.current, camera.position.z + 6 * time.current);
  });
  return <mesh ref={sky} renderOrder={-10} frustumCulled={false}>
    <sphereGeometry args={[45000, 32, 20]} />
    <shaderMaterial side={THREE.BackSide} depthWrite={false} uniforms={uniforms}
      vertexShader={`
        varying vec3 ray;
        void main(){
          ray = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
        }`}
      fragmentShader={`
        varying vec3 ray;
        uniform sampler2D field;
        uniform vec2 drift;
        uniform float dark;
        float n(vec2 p){return texture2D(field,p).r;}
        void main(){
          vec3 d=normalize(ray);
          float h=max(d.y,0.);
          vec3 horizon=mix(vec3(.66,.78,.86),vec3(.019,.037,.086),dark);
          vec3 top=mix(vec3(.055,.23,.53),vec3(.002,.004,.02),dark);
          vec3 sky=mix(horizon,top,1.-exp(-4.6*h));
          vec3 sun=normalize(vec3(.49,.38,-.78));
          float light=max(0.,dot(d,sun));
          sky+=vec3(1.,.83,.52)*(pow(light,16.)*.24+pow(light,1700.)*2.)*(1.-dark);
          vec2 p=(d.xz*2400./max(h,.025)+drift)/165000.;
          float f=.53*n(p)+.26*n(p*2.21)+.14*n(p*5.32)+.07*n(p*12.7);
          float opacity=smoothstep(.51,.67,f)*smoothstep(.018,.14,h);
          vec3 cloud=mix(vec3(.55,.63,.73),vec3(1.,.98,.92),smoothstep(.51,.78,f));
          sky=mix(sky,cloud*(1.-.94*dark),opacity*.93);
          gl_FragColor=vec4(sky,1.);
          #include <colorspace_fragment>
        }`} />
  </mesh>;
}

type Item = [number,number,number,number,number,number,string];
function batch(items: Item[], geometry: THREE.BufferGeometry, luminous = false) {
  const mat = luminous ? new THREE.MeshBasicMaterial() : new THREE.MeshLambertMaterial();
  const mesh = new THREE.InstancedMesh(geometry, mat, items.length);
  const matrix = new THREE.Matrix4();
  items.forEach(([x,y,z,w,h,d,c],i) => {
    mesh.setMatrixAt(i,matrix.makeScale(w,h,d).setPosition(x,y,z));
    mesh.setColorAt(i,new THREE.Color(c));
  });
  return mesh;
}

export function Districts({ terrain, elevation }: { terrain: TerrainType; elevation: number }) {
  const batches = useMemo(() => {
    if (terrain === "ocean" || terrain === "mountain") return [];
    const rand = randomSource(713);
    const blocks: Item[] = [], trees: Item[] = [], lights: Item[] = [];
    for (let i=0;i<46;i++) {
      const x = (i%2 ? -1 : 1)*(750+rand()*8000);
      const z = (rand()-.5)*16000;
      if (isOverWater(x,-z,terrain)) continue;
      const tall = i%7===0;
      blocks.push([x,.08,z,550,.15,490,"#807e76"]);
      for(let row=-3;row<=3;row++){
        blocks.push([x,.2,z+row*68,546,.2,11,"#50565b"]);
        for(let col=-4;col<=4;col++){
          const bx=x+col*59, bz=z+row*68+27;
          const h=6+rand()**3*(tall?93:14), w=24+rand()*21;
          blocks.push([bx,h/2,bz,w,h,32,rand()>.5?"#bdafa2":"#9ba4a8"]);
          blocks.push([bx,h,bz,w+1,1,33,rand()>.6?"#9a6351":"#686c73"]);
          if(h>30) blocks.push([bx,h*.52,bz,w+.4,h*.7,32.4,"#537182"]);
        }
      }
    }
    for(let i=0;i<230;i++) {
      const x=(rand()-.5)*16000,z=(rand()-.5)*16000;
      if(Math.abs(x)<450 || isOverWater(x,-z,terrain)) continue;
      for(let j=0;j<28;j++){
        const h=8+rand()*19;
        trees.push([x+rand()*140,h/2,z+rand()*260,6+rand()*7,h,9,rand()>.5?"#315847":"#465d38"]);
      }
    }
    if(terrain==="airport"){
      blocks.push([-85,.21,-1600,23,.32,3180,"#606367"],[-85,.42,-1600,.65,.1,3170,"#e8bd56"]);
      for(const z of [-40,-700,-1450,-2300,-3150]){
        blocks.push([-52,.22,z,46,.3,24,"#666769"],[-52,.43,z,46,.1,.7,"#fabf3d"]);
      }
      for(const side of [-1,1]){
        blocks.push([29*side,.45,-1600,1,.1,3190,"#ffffff"]);
        for(let i=0;i<54;i++)lights.push([side*32,.85,-i*60,1.3,1.1,1.3,i>44?"#ffd351":"#e2faff"]);
        for(const z of [-310,-2890])blocks.push([side*14,.45,z,6,.1,45,"#ffffff"]);
        for(let i=0;i<12;i++)lights.push([side*(2+i*2.3),.72,-4,1,.8,1,"#55ff96"]);
      }
      for(let i=0;i<4;i++){
        const z=-900-i*220;
        blocks.push([-229,7,z,3,13,99,"#424d55"],[-260,16.3,z,64,1.3,124,"#667784"]);
        for(let j=-2;j<=2;j++)blocks.push([-227,7,z+j*19,2,14,1.6,"#cac5ba"]);
      }
      blocks.push([-140,58,-1500,19,2,19,"#ece2d4"],[-140,63,-1500,1,10,1,"#bab7b1"]);
      lights.push([-140,69,-1500,1.5,1.5,1.5,"#ff3838"]);
    }
    return [batch(blocks,new THREE.BoxGeometry()),batch(trees,new THREE.ConeGeometry(1,1,6)),batch(lights,new THREE.BoxGeometry(),true)];
  },[terrain]);
  useEffect(()=>()=>batches.forEach(mesh=>{
    mesh.dispose();
    mesh.geometry.dispose();
    mesh.material.dispose();
  }),[batches]);
  return <group position-y={elevation}>{batches.map(m=><primitive key={m.uuid} object={m}/>)}</group>;
}
