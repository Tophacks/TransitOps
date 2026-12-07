"use client";
import dynamic from "next/dynamic";
import RailCredit from "../RailCredit";
const OttawaScene = dynamic(() => import("./OttawaScene"), {ssr:false});
export default function OttawaPage(){
 return <main className="envShell"><header className="envHeader"><a href="/">← Environments</a><a href="/railops">Driving desk</a></header>
 <h1>Ottawa operations demo</h1><p>Illustrative five-track station reconstruction. Separate parallel tracks only; not an as-built or dispatch-validated model.</p>
 <OttawaScene/><RailCredit/><p><a href="https://github.com/Tophacks/RailwayAssets/blob/claude/stations-ottawa/docs/STATIONS_OTTAWA.md">Ottawa asset provenance and limitations</a> · RailwayAssets station model by Tophacks, CC BY-NC-SA 4.0. Reused unchanged; scene placement and controls added.</p></main>;
}