import Link from "next/link";

export default function Home() {
  return (
    <main className="homeShell">
      <header className="homeBrand">
        <div className="brandMark">T</div>
        <div><strong>TransitOps</strong><span>Network Intelligence</span></div>
      </header>
      <section className="homeChoices" aria-label="Choose an environment">
        <Link className="homeCard" href="/transit">
          <small>Waterloo Region</small>
          <h2>Transit network</h2>
          <p>GRT live vehicle tracking and the coordinated transit simulation, on one map.</p>
          <span>Open the map →</span>
        </Link>
        <Link className="homeCard homeCardRail" href="/railops">
          <small>Ottawa → Toronto Union → Sarnia · 3D</small>
          <h2>RailOps</h2>
          <p>One continuous, immersive railway: follow a train from Ottawa through Toronto Union to Sarnia, enter the yards, answer the radio.</p>
          <span>Enter RailOps →</span>
        </Link>
      </section>
    </main>
  );
}
