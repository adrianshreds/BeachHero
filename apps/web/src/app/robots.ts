import type { MetadataRoute } from "next";
import { getPublicSiteOrigin } from "@/lib/public-site";

export default function robots(): MetadataRoute.Robots {
  const origin = getPublicSiteOrigin();
  if (!origin) return { rules: { userAgent: "*", disallow: "/" } };

  // Robots is crawler guidance, never access control. Only the homepage is
  // admitted for now: the beach catalog is development sample data. The exact
  // allow rule excludes query URLs and keeps auth, Studio, account, moderation,
  // API, private links and future routes out of this discovery surface.
  return {
    rules: { userAgent: "*", allow: "/$", disallow: "/" },
    sitemap: `${origin}/sitemap.xml`,
  };
}
