import Link from "next/link";

export type PlatformSection = "home" | "grt" | "railops";

const LINKS: { href: string; label: string; key: string; section: PlatformSection }[] = [
  { href: "/grt?mode=live", label: "GRT Live", key: "grt-live", section: "grt" },
  { href: "/grt?mode=sim", label: "GRT Simulator", key: "grt-sim", section: "grt" },
  { href: "/railops", label: "RailOps", key: "railops", section: "railops" },
];

/** Shared TransitOps header: identical brand and navigation in every environment; each simulator adds its own controls below it. */
export default function PlatformNav({ current, context }: { current: PlatformSection; context?: string }) {
  return (
    <div className="platformNav">
      <Link href="/" className="brand brandLink" aria-label="TransitOps home">
        <div className="brandMark">T</div>
        <div>
          <strong>TransitOps</strong>
          <span>{context ?? "Transportation simulation platform"}</span>
        </div>
      </Link>
      <nav className="platformLinks" aria-label="TransitOps environments">
        {LINKS.map((l) => (
          <Link key={l.key} href={l.href} aria-current={current === l.section ? "page" : undefined}>{l.label}</Link>
        ))}
      </nav>
    </div>
  );
}
