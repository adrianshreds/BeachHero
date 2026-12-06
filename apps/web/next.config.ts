import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: "/", headers: [{ key: "Permissions-Policy", value: "geolocation=(self)" }] }];
  },
  // The app renders every image with a plain <img>, so nothing needs the image optimizer.
  // It would fetch and keep a resized copy of whatever local URL it is given, including
  // profile photos, which hide and change on the owner's say-so. Leave only the static
  // brand files in /coastal open to it (the sole local images it could be asked for).
  images: { localPatterns: [{ pathname: "/coastal/**", search: "" }], remotePatterns: [], qualities: [75] },
  outputFileTracingIncludes: { "/*": [
    "./scripts/measure-clip-worker.mts", "./src/lib/media/clip-duration-probe.ts",
    "./src/lib/media/clip-container.ts", "./src/lib/media/rules.ts",
  ] },
  outputFileTracingExcludes: { "/*": ["./scripts/local-token-bridge.mts"] },
  logging: { incomingRequests: { ignore: [/^\/auth\/(?:callback|link-existing\/callback)(?:\?|$)/] } },
};

export default nextConfig;
