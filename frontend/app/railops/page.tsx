import DrivingDesk from "./DrivingDesk";
import RailCredit from "./RailCredit";

export const metadata = { title: "RailOps | Venture driving desk" };

export default function RailOps() {
  return <main className="envShell">
    <header className="envHeader"><a href="/">← Environments</a><strong>RailOps</strong></header>
    <h1>Venture driving desk</h1>
    <p>Drive the six-car train to the 1,000 m marker. This exercise uses level, straight track and dry rail.</p>
    <DrivingDesk />
    <RailCredit />
  </main>;
}
