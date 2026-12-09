import { getLocale } from "@/lib/i18n/server";
import { translations } from "@/lib/i18n/messages";
import Link from "next/link";
import { LandingBeachMap } from "@/components/landing-beach-map";
import { mapsKey } from "@/lib/maps/key";
import { weeklyBeachClips } from "@/lib/landing";
import { createClient } from "@/lib/db/server";
import "./landing.css";

export default async function Home() {
  const locale = await getLocale();
  const t = translations(locale);
  const db = await createClient();
  const weekly = await weeklyBeachClips(db);

  return (
    <div className="coastal-landing">
      <div className="landing-width landing-content">
        <section className="landing-hero" id="landing-hero" aria-labelledby="landing-title" tabIndex={-1}>
          <div className="landing-hero-copy">
            <p className="landing-coast">{t("landingCoast")}</p>
            <h1 id="landing-title"><span>{t("heroFirst")}</span>{" "}<span>{t("heroSecond")}</span></h1>
            <p className="landing-intro">{t("heroHelp")}</p>
            <div className="landing-actions">
              <Link className="landing-open-app" href="/gallery">
                {t("heroAction")} <span aria-hidden="true">→</span>
              </Link>
              <Link className="landing-share" href="/upload" prefetch={false}>{t("landingShare")}</Link>
            </div>
            <p className="landing-guest-note">{t("guestBrowse")}</p>
          </div>
          <figure className="landing-poster">
            <div className="landing-print">
              {/* eslint-disable-next-line @next/next/no-img-element -- fixed, pre-optimized and responsive local source */}
              <img src="/landing/beachhero-poster-640.webp"
                srcSet="/landing/beachhero-poster-640.webp 640w, /landing/beachhero-poster-1280.webp 1280w"
                sizes="(max-width: 675px) 77vw, (max-width: 1380px) 38vw, 515px"
                width={1280} height={1809} alt={t("landingPosterAlt")} fetchPriority="high" />
            </div>
          </figure>
        </section>

        <LandingBeachMap beaches={weekly.beaches} spots={weekly.spots} failed={weekly.failed} apiKey={mapsKey()} />
      </div>
    </div>
  );
}
