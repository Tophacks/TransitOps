import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async redirects() {
    // Legacy GRT replay links and browser verification tools start at the root.
    return ["fixed", "e2e"].map((key) => ({
      source: "/",
      has: [{ type: "query" as const, key }],
      destination: "/grt/live",
      permanent: false,
    }));
  },
  async rewrites() {
    if (process.env.NODE_ENV === "development") {
      return [
        {
          source: "/api/:path*",
          destination: "http://localhost:8000/api/:path*",
        },
      ];
    }

    return [];
  },
};

export default nextConfig;
