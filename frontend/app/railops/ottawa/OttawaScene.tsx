"use client";
import {useEffect,useRef,useState} from "react";
import * as T from "three";
import {GLTFLoader} from "three/addons/loaders/GLTFLoader.js";
import {OrbitControls} from "three/addons/controls/OrbitControls.js";
import {TrainL1JS} from "../../../lib/railops/upstream/physics_l1";
import consist from "../../../lib/railops/upstream/via-rail.venture-standard-6.json";
import pin from "../../../lib/railops/upstream/pin.json";
import tile from "../../../lib/railops/upstream/ballasted-track.json";

const tracks=[-14.02,-9.52,0,9.52,19.04];
const dt=0.1;
const jobs=[
 {track:0,start:-100,delay:0,target:76,kind:"Arrival"},
 {track:1,start:76,delay:7,target:365,kind:"Departure"},
 {track:2,start:76,delay:Infinity,target:76,kind:"Layover"},
 {track:3,start:-145,delay:22,target:76,kind:"Arrival"},
 {track:4,start:76,delay:Infinity,target:76,kind:"Staged"},
];
function makeFleet(){return jobs.map(j=>({...j,model:new TrainL1JS(consist,{dt}),power:0,brake:0,stopped:false}));}
type Fleet=ReturnType<typeof makeFleet>;
type Snapshot={track:number,x:number,speed:number,phase:string}[];
const initial=jobs.map(j=>({track:j.track,x:j.start,speed:0,phase:Number.isFinite(j.delay)?"Waiting":j.kind}));
function advance(fleet:Fleet,clock:number){
 for(const u of fleet){
 if(clock<u.delay||u.stopped)continue;
 const x=u.start+u.model.position,v=Math.max(0,u.model.velocity),remaining=u.target-x;
 const stopping= v*v/(2*0.55)+v*4+2;
 // Conservative illustrative automatic approach, not a validated train controller.
 const braking=remaining<=stopping;
 const power=braking?0: v<5.5?0.50:v>7?0:0.18;
 const brake=braking?(remaining<3?1:0.65):0;
 u.model.setThrottle(power);u.model.setBrake(brake);u.model.step();
 if(braking&&u.model.velocity<0.05&&remaining<12){u.stopped=true;u.model.setThrottle(0);u.model.setBrake(1);}
 }
}
function snapshot(fleet:Fleet,clock:number):Snapshot{return fleet.map(u=>({track:u.track,x:u.start+u.model.position,speed:u.model.velocity*3.6,phase:!Number.isFinite(u.delay)?u.kind:clock<u.delay?"Waiting":u.stopped?u.kind==="Arrival"?"Berthed":"Stopped":u.kind}));}
export default function OttawaScene(){
 const host=useRef<HTMLDivElement>(null);
 const fleet=useRef<Fleet|null>(null);
 const clock=useRef(0);
 const [state,setState]=useState<Snapshot>(initial);
 const [elapsed,setElapsed]=useState(0);
 const [status,setStatus]=useState("Loading 3D assets…");
 const [available,setAvailable]=useState(false);
 const [mode,setMode]=useState<"overview"|"top"|"trackside">("overview");
 const modeRef=useRef(mode);
 const resetRef=useRef(()=>{});
 useEffect(()=>{modeRef.current=mode},[mode]);
 useEffect(()=>{
 fleet.current=makeFleet();clock.current=0;
 let prev=performance.now(),acc=0,frame=0,last=0;
 function tick(now:number){
 acc+=Math.min((now-prev)/1000,0.25)*3;prev=now;
 while(acc>=dt){clock.current+=dt;advance(fleet.current!,clock.current);acc-=dt;}
 if(clock.current-last>=0.5){last=clock.current;setElapsed(clock.current);setState(snapshot(fleet.current!,clock.current));}
 frame=requestAnimationFrame(tick);
 }
 resetRef.current=()=>{fleet.current=makeFleet();clock.current=0;last=0;setElapsed(0);setState(initial);};
 frame=requestAnimationFrame(tick);
 return()=>cancelAnimationFrame(frame);
 },[]);
 useEffect(()=>{
 const container=host.current!;
 let renderer:T.WebGLRenderer;
 try{renderer=new T.WebGLRenderer({antialias:true,powerPreference:"high-performance"});}catch(e){setStatus("3D unavailable: "+String(e));return;}
 let disposed=false,failed=false,frame=0,loaded=false;
 renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,1.5));
 renderer.domElement.style.cssText="display:block;width:100%;height:100%;";
 container.appendChild(renderer.domElement);
 const scene=new T.Scene();scene.background=new T.Color(0xb7ced7);
 const camera=new T.PerspectiveCamera(45,1,0.5,1800);
 camera.position.set(210,165,180);
 const controls=new OrbitControls(camera,renderer.domElement);controls.target.set(0,0,30);controls.maxDistance=900;controls.minDistance=12;controls.enableDamping=true;controls.update();
 scene.add(new T.HemisphereLight(0xffffff,0x78806f,2.5));const sun=new T.DirectionalLight(0xffefdb,2.5);sun.position.set(80,100,40);scene.add(sun);
 // Ground below the exposed lower station structures, leaving the original mesh unchanged.
 const ground=new T.Mesh(new T.PlaneGeometry(1200,550),new T.MeshStandardMaterial({color:0x829079}));ground.rotation.x=-Math.PI/2;ground.position.set(0,-5.5,0);scene.add(ground);
 const templates=new Map<string,T.Group>();const groups:T.Group[]=[];
 function resize(){if(disposed)return;const w=container.clientWidth,h=container.clientHeight;if(w>0&&h>0){renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();}}
 resize();const observer=new ResizeObserver(resize);observer.observe(container);
 const fail=(message:string)=>{if(disposed||failed)return;failed=true;setAvailable(false);setStatus(message);cancelAnimationFrame(frame);};
 const lost=(e:Event)=>{e.preventDefault();fail("WebGL context lost. Live schematic remains available; reload to retry 3D.");};
 renderer.domElement.addEventListener("webglcontextlost",lost);
 let previous="";
 function render(){
 if(disposed||failed)return;
 try{
 const view=modeRef.current;
 if(view!==previous){if(view==="top"){camera.position.set(0,320,30.01);controls.target.set(0,0,30);}
 else if(view==="trackside"){camera.position.set(95,12,48);controls.target.set(0,2,0);}
 else{camera.position.set(210,165,180);controls.target.set(0,0,30);}previous=view;controls.update();}
 if(loaded&&fleet.current){for(let i=0;i<groups.length;i++){const u=fleet.current[i];groups[i].position.set(u.start+u.model.position,0,-tracks[u.track]);}}
 controls.update();renderer.render(scene,camera);
 if(loaded){setAvailable(true);}
 frame=requestAnimationFrame(render);
 }catch(e){fail("3D render error: "+String(e));}
 }
 render();
 const loader=new GLTFLoader();
 const files=[...Object.entries(pin.models).map(([id,m])=>[id,m.file]),["track",tile.glb.file.split("/").pop()!],["station","via-rail.ottawa-station-generic.lod0.glb"]];
 Promise.all(files.map(async ([id,file])=>{try{const gltf=await loader.loadAsync("/railops/"+file);if(!disposed)templates.set(id,gltf.scene);}catch(e){throw new Error(file+": "+String(e));}})).then(()=>{
 if(disposed||failed)return;
 scene.add(templates.get("station")!);
 const track=templates.get("track")!;
 for(const y of tracks)for(let i=-8;i<9;i++){const copy=track.clone(true);copy.position.set(i*tile.length,0,-y);scene.add(copy);}
 for(const j of jobs){const group=new T.Group();for(const car of consist.vehicles){const body=templates.get(car.spec)!.clone(true);body.position.x=car.centre;body.rotation.y=car.reversed?Math.PI:0;group.add(body);}group.position.set(j.start,0,-tracks[j.track]);scene.add(group);groups.push(group);}
 loaded=true;setStatus("");
 }).catch(e=>fail("Asset load failed: "+String(e)));
 return()=>{disposed=true;cancelAnimationFrame(frame);observer.disconnect();controls.dispose();renderer.domElement.removeEventListener("webglcontextlost",lost);const geo=new Set<T.BufferGeometry>(),mat=new Set<T.Material>();for(const root of [scene,...templates.values()])root.traverse(n=>{if(n instanceof T.Mesh){geo.add(n.geometry);for(const m of [n.material].flat())mat.add(m)}});geo.forEach(g=>g.dispose());mat.forEach(m=>m.dispose());renderer.dispose();renderer.domElement.remove();};
 },[]);
 return <section className="railDesk" style={{display:"block",padding:12}}>
 <div className="railActions" style={{marginBottom:10}}>{(["overview","top","trackside"] as const).map(v=><button key={v} onClick={()=>setMode(v)} aria-pressed={v===mode}>{v==="top"?"Top-down":v==="trackside"?"Trackside":"Overview"}</button>)}<button onClick={()=>resetRef.current()}>Replay scene</button></div>
 <div style={{position:"relative",width:"100%",height:"clamp(350px,60vh,680px)",background:"#b7ced7",overflow:"hidden"}}>
 <div ref={host} className="railCanvas" style={{position:"absolute",inset:0,visibility:available?"visible":"hidden"}}/>
 {!available&&<div style={{position:"absolute",inset:0,display:"grid",placeItems:"center",background:"#23343e",padding:16}}>
 <div style={{width:"100%",color:"white"}}><p style={{color:"white"}}>{status||"Preparing 3D scene…"}</p><svg viewBox="0 0 680 220" style={{width:"100%",display:"block"}} aria-label="Live schematic fallback">
 <rect x="240" y="12" width="160" height="32" rx="4" fill="#718391"/><text x="320" y="32" textAnchor="middle" fill="white" fontSize="12">Ottawa station</text>
 {tracks.map((_,i)=><g key={i}><line x1="12" x2="668" y1={64+i*31} y2={64+i*31} stroke="#8c9ca6" strokeWidth="3"/><text x="15" y={59+i*31} fill="white" fontSize="11">T{i+1}</text></g>)}
 {state.map(s=><g key={s.track}>{consist.vehicles.map(car=><rect key={car.label} x={340+s.x*0.9+car.centre*0.9-car.length*0.45} y={56+s.track*31} width={car.length*0.9-1} height="15" rx="2" fill={car.spec.includes("scv42")?"#e9b338":"#aebdcc"}/>)}</g>)}
 </svg><small>Live schematic — 3D asset rendering not yet available.</small></div></div>}
 </div>
 <p>Automatic illustrative arrivals, departure and layovers · 3× simulated time · {elapsed.toFixed(0)} s. Drag to orbit; scroll to zoom; right-drag to pan.</p>
 <div style={{display:"flex",flexWrap:"wrap",gap:10}}>{state.map(s=><div key={s.track} style={{flex:"1 1 125px",border:"1px solid #53616b",borderRadius:6,padding:8}}><strong>Track {s.track+1}</strong><p style={{margin:"4px 0"}}>{s.phase} · {Math.abs(s.speed).toFixed(1)} km/h</p></div>)}</div>
 <p>Five independent tracks; no switch routing or real timetable. Automatic motion uses the existing longitudinal physics model; geometry and operating scenario are illustrative.</p></section>;
}