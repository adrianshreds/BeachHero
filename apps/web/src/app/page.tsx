import Link from "next/link";
import { CoastalShell } from "@/components/coastal-shell";
import { LandingPhoto } from "@/components/landing-photo";
import { getViewer } from "@/lib/auth";
import { formatDate } from "@/lib/beaches";
import { latestCaptures } from "@/lib/landing";

export default async function Home() {
  const { supabase, user } = await getViewer();
  const { captures, failed } = await latestCaptures(supabase);

  return (
    <CoastalShell active="home" guest={!user}>
      <div className="coastal-landing">
        <div className="coastal-landing-intro">
          <div className="coastal-heading">
            <h1>Find your surf</h1>
            <p>Photos and clips by beach and date. No account needed.</p>
          </div>
          <Link className="coastal-button coastal-open-app" href="/gallery">Open app</Link>
        </div>
        {failed ? (
          <section className="coastal-landing-message">
            <p className="coastal-alert" role="alert">Could not load the latest footage.</p>
            {/* A full document request, so the retry always queries again. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a className="coastal-button coastal-button-secondary" href="/">Try again</a>
          </section>
        ) : captures.length === 0 ? (
          <section className="coastal-landing-message coastal-note">
            <h2>No footage published yet.</h2>
            <p>Check back after your next surf.</p>
          </section>
        ) : (
          <section aria-labelledby="latest-heading">
            <h2 id="latest-heading">Latest captures</h2>
            <ul className="coastal-captures">
              {captures.map((capture, index) => (
                <li key={capture.id}>
                  <Link className="coastal-capture" href={`/media/${capture.id}`}>
                    {capture.kind === "photo" ? (
                      <LandingPhoto src={`/api/media/${capture.id}?preview=${index === 0 ? "lead" : "card"}`} lead={index === 0} />
                    ) : (
                      // No stored still exists, and any video frame would make the server fetch the
                      // whole clip. Request nothing until the visitor opens it.
                      <span className="coastal-capture-media coastal-capture-clip">
                        <span className="coastal-play" aria-hidden="true" />
                        <span className="coastal-capture-status">Tap to watch clip</span>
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
          </section>
        )}
      </div>
    </CoastalShell>
  );
}
