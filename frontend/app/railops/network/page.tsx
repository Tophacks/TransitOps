import { redirect } from "next/navigation";

// The Ottawa – Toronto Union – Sarnia network is the one RailOps environment: /railops. This old address only forwards there.
export default function NetworkPage() {
  redirect("/railops");
}
