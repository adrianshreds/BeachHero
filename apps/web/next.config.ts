import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  webpack(config) {
    // The installed Tailwind loader uses the Webpack loader API too.
    // Process only the global entry; keep Next's CSS-module pipeline intact.
    config.module.rules.push({
      test: /[\\/]src[\\/]app[\\/]globals\.css$/,
      enforce: "pre",
      use: [{ loader: "@tailwindcss/turbopack", options: { base: process.cwd() } }],
    });
    return config;
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
