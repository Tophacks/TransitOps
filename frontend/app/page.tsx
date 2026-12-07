import RailCredit from "./railops/RailCredit";

export default function Environments() {
  return (
    <main className="envShell">
      <header className="envHeader"><strong>TransitOps</strong><span>Operations simulator</span></header>
      <h1>Choose an environment</h1>
      <div className="envGrid">
        <article className="envCard">
          <img src="/environments/grt.webp" alt="Waterloo simulation at the ION terminal" />
          <div><h2>Grand River Transit</h2>
            <p>Follow buses and ION trains in Waterloo Region, or run a dispatch scenario.</p>
            <nav><a href="/grt/live">Live GPS map</a><a href="/grt/simulation">GRT simulation</a></nav>
          </div>
        </article>
        <article className="envCard">
          <img src="/environments/venture.webp" alt="Six-car VIA Venture trainset rendered by Tophacks" />
          <div><h2>RailOps</h2>
            <p>Drive a VIA Venture consist and practise braking for a distance marker on level track.</p>
            <nav><a href="/railops">Open driving desk</a></nav>
          </div>
        </article>
      </div>
      <RailCredit />
    </main>
  );
}
