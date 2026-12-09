import Link from "next/link";
import PlatformNav from "./components/PlatformNav";

export const metadata = {
  title: "TransitOps — Transportation Simulation Platform",
  description: "Real-time GRT tracking, a transit operations simulator and an experimental intercity railway operations simulator.",
};

const ENVIRONMENTS = [
  {
    key: "live", href: "/grt?mode=live", tag: "Live data", title: "GRT Live",
    body: "Real-time Grand River Transit buses and ION light rail on a geographic map, driven by the public GTFS-realtime feed.",
    points: ["Live vehicle positions", "ION and bus routes", "Fleet panel and map inspection"], cta: "Open live tracking",
  },
  {
    key: "sim", href: "/grt?mode=sim", tag: "Simulator", title: "GRT Simulator",
    body: "A deterministic transit operations simulator that compares fixed operations with intelligent dispatch and signal priority.",
    points: ["Scenario playground and presets", "Incidents, holds, garages, ION yard", "Baseline vs controller KPIs"], cta: "Open simulator",
  },
  {
    key: "rail", href: "/railops", tag: "Experimental", title: "RailOps",
    body: "Intercity railway operations on Toronto–Kitchener and Brockville–Ottawa: dispatching, block reservations, passenger dwell and delay propagation with physics-driven trains.",
    points: ["Upstream RailwayAssets physics and 3D rolling stock", "Whole-corridor 3D view with every train", "Operational analytics and event log"], cta: "Open RailOps",
  },
  {
    key: "pax", href: "/demos/railwayassets-passengers/viewer/passengers.html", tag: "Demo · RailwayAssets", title: "Passengers at stations", external: true,
    body: "RailwayAssets' station passenger demo: people walk in, find their track, wait, queue and board trains, with live departure boards. Generic layouts with assumed access and demand.",
    points: ["Opens at a generic Bramalea GO layout", "Follow one passenger, change demand and seed", "Pinned upstream copy; switching station is broken upstream (UR-14)"], cta: "Open the demo",
  },
];

export default function Landing() {
  return (
    <main className="shell landing">
      <header className="topbar"><PlatformNav current="home" /></header>

      <section className="landingHero">
        <p className="eyebrow">TRANSPORTATION SIMULATION PLATFORM</p>
        <h1>Model, operate and stress-test transit networks.</h1>
        <p className="lede">
          TransitOps brings live tracking and simulation for buses, light rail and intercity rail into one platform with a
          shared clock model, one visual language and deterministic, reproducible runs.
        </p>
      </section>

      <section className="envGrid" aria-label="Environments">
        {ENVIRONMENTS.map((e) => {
          const inner = (<>
            <span className="envTag">{e.tag}</span>
            <h2>{e.title}</h2>
            <p>{e.body}</p>
            <ul>{e.points.map((p) => <li key={p}>{p}</li>)}</ul>
            <span className="envCta">{e.cta} →</span>
          </>);
          // the upstream demo is a static page, not a Next route: a plain link loads it directly
          return "external" in e
            ? <a key={e.key} href={e.href} className={`envCard env-${e.key}`}>{inner}</a>
            : <Link key={e.key} href={e.href} className={`envCard env-${e.key}`}>{inner}</Link>;
        })}
      </section>

      <section className="landingNotes">
        <div>
          <h3>Honest about its data</h3>
          <p>
            GRT Live uses published feeds. The GRT simulator, RailOps and the passengers demo are <strong>simulations with assumed operating
            parameters</strong>; they do not reproduce actual GRT or VIA Rail operations, timetables or ridership.
          </p>
        </div>
        <div>
          <h3>Built on RailwayAssets</h3>
          <p>
            RailOps consumes a version-pinned import of the RailwayAssets project (physics, rolling stock, geometry) through an
            adapter. <Link href="/railops?panel=upstream">See the pinned version and open requirements</Link>.
          </p>
        </div>
        <div>
          <h3>Reproducible</h3>
          <p>Fixed-step, seedless simulation: the same scenario and commands always produce the same run.</p>
        </div>
      </section>

      <footer className="landingFoot">
        <span>TransitOps</span>
        <span>RailwayAssets © 2026 Tophacks, CC BY-NC-SA 4.0; vendored files carry their upstream notice.</span>
      </footer>
    </main>
  );
}
