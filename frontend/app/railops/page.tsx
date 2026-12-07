import DrivingDesk from "./DrivingDesk";
import RailCredit from "./RailCredit";

export const metadata = { title: "RailOps | Venture driving desk" };

export default function RailOps() {
  return <main className="envShell">
    <header className="envHeader"><a href="/">← Environments</a><strong>RailOps</strong></header>
    <h1>Venture driving desk</h1>
    <p>Follow approach A into platform track T1 of the generic six-track terminal. Aim to stop at the 1,000 m marker on route R1.</p>
    <DrivingDesk />
    <RailCredit />
  </main>;
}
