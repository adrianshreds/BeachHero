import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: "/", headers: [{ key: "Permissions-Policy", value: "geolocation=(self)" }] }];
  },
  outputFileTracingIncludes: { "/*": [
    "./scripts/measure-clip-worker.mts", "./src/lib/media/clip-duration-probe.ts",
    "./src/lib/media/clip-container.ts", "./src/lib/media/rules.ts",
  ] },
  outputFileTracingExcludes: { "/*": ["./scripts/local-token-bridge.mts"] },
  logging: { incomingRequests: { ignore: [/^\/auth\/(?:callback|link-existing\/callback)(?:\?|$)/] } },
};

export default nextConfig;
