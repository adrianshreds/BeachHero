import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  outputFileTracingExcludes: { "/*": ["./scripts/local-token-bridge.mts"] },
  logging: { incomingRequests: { ignore: [/^\/auth\/(?:callback|link-existing\/callback)(?:\?|$)/] } },
};

export default nextConfig;
