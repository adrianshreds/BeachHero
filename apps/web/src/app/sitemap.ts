import type { MetadataRoute } from "next";
import { getPublicSiteOrigin } from "@/lib/public-site";

export default function sitemap(): MetadataRoute.Sitemap {
  const origin = getPublicSiteOrigin();
  // Do not enumerate sample beaches, media, user identifiers or private routes.
  return origin ? [{ url: `${origin}/` }] : [];
}
