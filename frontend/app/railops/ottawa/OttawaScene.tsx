"use client";
import {useEffect,useRef,useState} from "react";
import * as T from "three";
import {GLTFLoader} from "three/addons/loaders/GLTFLoader.js";
import {OrbitControls} from "three/addons/controls/OrbitControls.js";
import {TrainL1JS} from "../../../lib/railops/upstream/physics_l1";
import consist from "../../../lib/railops/upstream/via-rail.venture-standard-6.json";
import pin from "../../../lib/railops/upstream/pin.json";
import tile from "../../../lib/railops/upstream/ballasted-track.json";

const trackY=[-14.02,-9.52,0,9.52,19.04];
const DT=0.1;
type Unit={track:number; origin:number; model:TrainL1JS; power:number; brake:number; ended:boolean};
function unit(track:number,arriving=false):Unit{
 return {track,origin:arriving?-90:75.5,model:new TrainL1JS(consist,{dt:DT}),power:0,brake:0,ended:false};
}
export default function OttawaScene(){
 const host=useRef<HTMLDivElement>(null);
 const units=useRef<Unit[]>([]);
 if(!units.current.length)units.current=[unit(0,true),unit(2)];
 const [selected,setSelected]=useState(0);
 const [running,setRunning]=useState(false);
 const [version,refresh]=useState(0);
 const [status,setStatus]=useState("Loading station and rolling stock…");
 const [camera,setCamera]=useState<"overview"|"top"|"follow">("overview");
 const cameraRef=useRef(camera); const selectedRef=useRef(selected);
 useEffect(()=>{cameraRef.current=camera;selectedRef.current=selected},[camera,selected]);
 useEffect(()=>{
 if(!running)return;
 const interval=window.setInterval(()=>{
 for(const u of units.current){
 if(u.ended || (u.power===0&&u.model.velocity===0))continue;
 u.model.step();
 if(u.origin+u.model.position>=220){u.ended=true;u.model.setThrottle(0);u.power=0;}
 }
 refresh(n=>n+1);
 },DT*1000);
 return ()=>window.clearInterval(interval);
 },[running]);
 useEffect(()=>{
 const container=host.current!;
 let renderer:T.WebGLRenderer;
 try{renderer=new T.WebGLRenderer({antialias:true})}catch{setStatus("WebGL unavailable.");return;}
 let disposed=false;let frame=0;
 renderer.setPixelRatio(Math.min(devicePixelRatio,1.6));container.appendChild(renderer.domElement);
 const scene=new T.Scene();scene.background=new T.Color(0xb7ced7);
 const cam=new T.PerspectiveCamera(48,1,0.2,1500);
 cam.position.set(170,150,150);
 const controls=new OrbitControls(cam,renderer.domElement);
 controls.target.set(0,0,30);controls.enableDamping=true;controls.maxDistance=650;controls.minDistance=8;controls.update();
 scene.add(new T.HemisphereLight(0xffffff,0x7c867a,2.3));
 const sun=new T.DirectionalLight(0xffedcf,2.5);sun.position.set(50,90,40);scene.add(sun);
 const loader=new GLTFLoader();
 const templates=new Map<string,T.Group>();
 const groups=new Map<Unit,T.Group>();
 const resize=new ResizeObserver(()=>{if(disposed)return;const w=container.clientWidth,h=container.clientHeight;if(w&&h){renderer.setSize(w,h,false);cam.aspect=w/h;cam.updateProjectionMatrix()}});
 resize.observe(container);
 let previous="";
 function draw(){
 if(disposed)return;
 frame=requestAnimationFrame(draw);
 const mode=cameraRef.current;
 const u=units.current[selectedRef.current];
 if(mode!==previous){
 if(mode==="top"){cam.position.set(0,270,30.01);controls.target.set(0,0,30);}
 if(mode==="overview"){cam.position.set(170,150,150);controls.target.set(0,0,30);}
 if(mode==="follow"&&u){const x=u.origin+u.model.position;cam.position.set(x+25,12,-trackY[u.track]+30);controls.target.set(x-35,2,-trackY[u.track]);}
 previous=mode;
 }
 if(mode==="follow"&&u){const x=u.origin+u.model.position;const desired=new T.Vector3(x-35,2,-trackY[u.track]);cam.position.add(desired.clone().sub(controls.target));controls.target.copy(desired);}
 if(templates.size===Object.keys(pin.models).length+2){
 for(const [old,group] of groups){if(!units.current.includes(old)){scene.remove(group);groups.delete(old);}}
 for(const train of units.current){
 let group=groups.get(train);
 if(!group){
 group=new T.Group();
 for(const car of consist.vehicles){const body=templates.get(car.spec)!.clone(true);body.position.x=car.centre;body.rotation.y=car.reversed?Math.PI:0;group.add(body);}
 scene.add(group);groups.set(train,group);
 }
 group.position.set(Math.min(220,train.origin+train.model.position),0,-trackY[train.track]);
 }
 }
 controls.update();renderer.render(scene,cam);
 }
 draw();
 const files=[...Object.entries(pin.models).map(([id,m])=>[id,m.file]),["track",tile.glb.file.split("/").pop()!],["station","via-rail.ottawa-station-generic.lod0.glb"]];
 Promise.all(files.map(async ([id,file])=>{const gltf=await loader.loadAsync("/railops/"+file);if(!disposed)templates.set(id,gltf.scene)})).then(()=>{
 if(disposed)return;
 scene.add(templates.get("station")!);
 const track=templates.get("track")!;
 for(const y of trackY)for(let i=-5;i<5;i++){const copy=track.clone(true);copy.position.set(i*tile.length,0,-y);scene.add(copy);}
 setStatus("");
 }).catch(()=>{if(!disposed)setStatus("One or more models could not load. Reload to retry.")});
 return ()=>{disposed=true;cancelAnimationFrame(frame);resize.disconnect();controls.dispose();const geo=new Set<T.BufferGeometry>(),mat=new Set<T.Material>();for(const root of [scene,...templates.values()])root.traverse(node=>{if(node instanceof T.Mesh){geo.add(node.geometry);for(const m of [node.material].flat())mat.add(m)}});geo.forEach(g=>g.dispose());mat.forEach(m=>m.dispose());renderer.dispose();renderer.domElement.remove()};
 },[]);
 const u=units.current[selected] || units.current[0];
 const free=trackY.findIndex((_,i)=>!units.current.some(t=>t.track===i));
 const reset=()=>{setRunning(false);units.current=[unit(0,true),unit(2)];setSelected(0);refresh(n=>n+1)};
 return <section className="railDesk">
 <div style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:8}}>{(["overview","top","follow"] as const).map(mode=><button key={mode} aria-pressed={camera===mode} onClick={()=>setCamera(mode)}>{mode==="top"?"Top-down":mode==="follow"?"Follow train":"Overview"}</button>)}</div>
 <div style={{height:"min(68vh,640px)",minHeight:320,position:"relative"}}><div ref={host} style={{width:"100%",height:"100%"}}/>{status&&<p role="status" style={{position:"absolute",top:0,left:10}}>{status}</p>}</div>
 <p>Drag to orbit, scroll to zoom, right-drag to pan. The station includes an exposed underground walkway; tracks are separate and no switches are connected.</p>
 <div className="railInstruments"><div className="railActions"><button onClick={()=>setRunning(v=>!v)}>{running?"Pause":"Start simulation"}</button><button disabled={free<0} onClick={()=>{units.current.push(unit(free));setSelected(units.current.length-1);refresh(n=>n+1)}}>Spawn Venture on free track</button><button onClick={reset}>Reset</button></div>
 <label>Selected train <select value={selected} onChange={e=>setSelected(Number(e.target.value))}>{units.current.map((t,i)=><option value={i} key={t.track}>Venture {i+1} · Track {t.track+1}</option>)}</select></label>
 <dl>{[["Trainsets",units.current.length],["Speed",u.ended?"Stopped at demo boundary":(u.model.velocity*3.6).toFixed(1)+" km/h"],["Front position",Math.min(220,u.origin+u.model.position).toFixed(1)+" m"],["Elapsed",u.model.t.toFixed(1)+" s"]].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
 <label>Throttle · {u.power}%<input type="range" min="0" max="100" disabled={u.ended} value={u.power} onChange={e=>{u.power=Number(e.target.value);u.model.setThrottle(u.power/100);refresh(n=>n+1)}}/></label>
 <label>Service brake · {u.brake}%<input type="range" min="0" max="100" disabled={u.ended} value={u.brake} onChange={e=>{u.brake=Number(e.target.value);u.model.setBrake(u.brake/100);refresh(n=>n+1)}}/></label>
 {u.ended&&<p>Train reached the end of the exercise. Reset to continue; this is a simulation boundary, not an automatic braking system.</p>}
 <p>One train per track, maximum five. Independent upstream L1 physics; no interlocking, passenger simulation or real timetable yet.</p><span hidden>{version}</span></div></section>;
}