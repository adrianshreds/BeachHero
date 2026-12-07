import { getLocale } from "@/lib/i18n/server";
import { translations } from "@/lib/i18n/messages";
import Link from "next/link";
import { LandingBeachMap } from "@/components/landing-beach-map";
import { mapsKey } from "@/lib/maps/key";
import { LandingPhoto } from "@/components/landing-photo";
import { formatDate } from "@/lib/beaches";
import { latestCaptures, weeklyBeachClips } from "@/lib/landing";
import { createClient } from "@/lib/supabase/server";
import "./landing.css";

export default async function Home() {
  const locale = await getLocale();
  const t = translations(locale);
  const supabase = await createClient();
  const [{ captures, failed }, weekly] = await Promise.all([latestCaptures(supabase), weeklyBeachClips(supabase)]);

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

        <LandingBeachMap beaches={weekly.beaches} failed={weekly.failed} apiKey={mapsKey()} />

        <section className="landing-latest" aria-labelledby="latest-heading">
          <h2 id="latest-heading">{t("latestCaptures")}</h2>
          {failed ? (
            <div className="landing-message">
              <p role="alert">{t("latestFailed")}</p>
              {/* A full document request, so the retry always queries again. */}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a href="/">{t("tryAgain")}</a>
            </div>
          ) : captures.length === 0 ? (
            <div className="landing-message">
              <p>{t("latestEmpty")}</p>
            </div>
          ) : (
            <ul className="coastal-captures">
              {captures.map((capture) => (
                <li key={capture.id}>
                  <Link className="coastal-capture" href={`/media/${capture.id}`} prefetch={false}>
                    {capture.kind === "photo" ? (
                      <LandingPhoto src={`/api/media/${capture.id}?preview=card`} />
                    ) : (
                      // Wait until the visitor opens the clip before requesting any video bytes.
                      <span className="coastal-capture-media coastal-capture-clip">
                        <span className="coastal-play" aria-hidden="true" />
                        <span className="coastal-capture-status">{t("watchClip")}</span>
                      </span>
                    )}
                    <div className="coastal-capture-text">
                      <span className="coastal-media-kind">{capture.kind === "clip" ? t("clip") : t("photo")}</span>
                      <h3>{capture.beaches.name}</h3>
                      <time dateTime={capture.captured_on}>{formatDate(capture.captured_on, locale)}</time>
                      {capture.caption ? <span className="coastal-capture-caption">{capture.caption}</span> : null}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel landing-publish" aria-labelledby="landing-publish-title">
          <div className="workspace-heading">
            <h2 id="landing-publish-title">{t("shotSession")}</h2>
            <p>{t("shotSessionHelp")}</p>
          </div>
          <Link className="button secondary" href="/upload" prefetch={false}>{t("publishCapture")}</Link>
        </section>
      </div>
    </div>
  );
}
