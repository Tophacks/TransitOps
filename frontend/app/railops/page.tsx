import type { Metadata } from "next";
import RailOps from "./RailOps";

export const metadata: Metadata = {
  title: "RailOps — TransitOps",
  description: "Immersive interactive railway environment (private preview).",
  robots: { index: false, follow: false },
};

export default function RailOpsPage() {
  return <RailOps />;
}
