/* eslint-disable @next/next/no-img-element -- approved logo served at a fixed size */
import Link from "next/link";
import { LandingHeroPhoto } from "@/components/landing-hero-photo";
import { LandingPhoto } from "@/components/landing-photo";
import { loginPath } from "@/lib/auth-links";
import { formatDate } from "@/lib/beaches";
import { currentAccount } from "@/lib/better-auth/viewer";
import { latestCaptures } from "@/lib/landing";
import { createClient } from "@/lib/supabase/server";
import "./landing.css";

export default async function Home() {
  const [user, { captures, failed, heroPhoto }] = await Promise.all([
    currentAccount(),
    createClient().then(latestCaptures),
  ]);

  return (
    <div className="coastal-landing">
      <a className="coastal-skip" href="#landing-hero">Skip to content</a>
      <header className="landing-masthead">
        <div className="landing-width">
          <Link href="/" className="landing-brand">
            <img src="/coastal/beachhero-logo.png" width="512" height="84" alt="BeachHero" />
          </Link>
          <nav className="landing-actions" aria-label="Account">
            <Link href="/upload" className="landing-account-action" prefetch={false}>Publish a capture</Link>
            {user ? (
              <form action="/auth/signout" method="post">
                <button type="submit" className="landing-account-action">Sign out</button>
              </form>
            ) : (
              <Link href={loginPath("/gallery")} className="landing-account-action">Sign in</Link>
            )}
          </nav>
        </div>
      </header>

      <div className="landing-width landing-content">
        <section className="landing-hero" id="landing-hero" aria-labelledby="landing-title" tabIndex={-1}>
          <div className="landing-hero-copy">
            <h1 id="landing-title"><span>See your wave</span> <span>again.</span></h1>
            <p>Find surf photos and clips by beach and date.</p>
            <Link className="landing-open-app" href="/gallery">
              Open app <span aria-hidden="true">→</span>
            </Link>
            <p className="landing-guest-note">Browse without signing in.</p>
          </div>
          <LandingHeroPhoto
            key={heroPhoto?.id ?? "editorial"}
            capture={heroPhoto ? {
              src: `/api/media/${heroPhoto.id}?preview=lead`,
              beach: heroPhoto.beaches.name,
              date: formatDate(heroPhoto.captured_on),
              capturedOn: heroPhoto.captured_on,
              caption: heroPhoto.caption,
            } : undefined}
          />
        </section>

        <section className="landing-latest" aria-labelledby="latest-heading">
          <h2 id="latest-heading">Latest captures</h2>
          {failed ? (
            <div className="landing-message">
              <p role="alert">Could not load the latest footage.</p>
              {/* A full document request, so the retry always queries again. */}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a href="/">Try again</a>
            </div>
          ) : captures.length === 0 ? (
            <div className="landing-message">
              <p>No footage published yet. Check back after your next surf.</p>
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
                        <span className="coastal-capture-status">Watch clip</span>
                      </span>
                    )}
                    <div className="coastal-capture-text">
                      <span className="coastal-capture-kind">{capture.kind === "clip" ? "Clip" : "Photo"}</span>
                      <h3>{capture.beaches.name}</h3>
                      <time dateTime={capture.captured_on}>{formatDate(capture.captured_on)}</time>
                      {capture.caption ? <span className="coastal-capture-caption">{capture.caption}</span> : null}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
