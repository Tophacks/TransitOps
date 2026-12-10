import type { Metadata } from "next";
import Network from "./Network";

export const metadata: Metadata = {
  title: "RailOps Ottawa – Sarnia — TransitOps",
  description: "Continuous RailOps simulation from Ottawa through Toronto Union to Sarnia.",
  robots: { index: false, follow: false },
};

export default function NetworkPage() {
  return <Network />;
}
