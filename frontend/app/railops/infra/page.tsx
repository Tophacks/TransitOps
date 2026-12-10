import type { Metadata } from "next";
import Infra from "./Infra";

export const metadata: Metadata = {
  title: "RailOps infrastructure — TransitOps",
  description: "RailwayAssets infrastructure gallery for RailOps.",
  robots: { index: false, follow: false },
};

export default function InfraPage() {
  return <Infra />;
}
