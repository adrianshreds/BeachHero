import type { NextConfig } from "next";

const pagePolicy = "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/", headers: [{ key: "Permissions-Policy", value: "geolocation=(self)" }] },
      // Nothing frames this site, and nothing it serves may be sniffed into another type. A full
      // script policy needs per-request nonces and is not set here; HSTS belongs to the TLS proxy
      // and is switched on once the domain serves only HTTPS (deploy/media/README.md).
      { source: "/:path*", headers: [
        { key: "Content-Security-Policy", value: pagePolicy },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      ] },
      // Browsers also apply form-action to the redirect after the sign-in form is submitted.
      { source: "/login", headers: [{ key: "Content-Security-Policy", value: pagePolicy + " https://accounts.google.com" }] },
      { source: "/auth/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
    ];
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
  logging: { incomingRequests: { ignore: [/^\/auth\/callback(?:\/|\?|$)/] } },
};

export default nextConfig;
