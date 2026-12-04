import type { Metadata } from "next";
import Link from "next/link";
import { CoastalShell } from "@/components/coastal-shell";
import { getViewer } from "@/lib/auth";
import { loginPath } from "@/lib/auth-links";
import { BEACH_PLACES } from "@/lib/beach-geography";
import { listBeaches } from "@/lib/beaches";
import { isBeachId } from "@/lib/media/rules";
import { BeachMap, type MapPin } from "./beach-map";
import { BeachSuggestion } from "./beach-suggestion";
import { CheckInPanel, type Activity, type CheckIn } from "./check-in-panel";
import { LiveRefresh } from "./live-refresh";
import { ShakaHighlight } from "./shaka-highlight";
import styles from "./map.module.css";

export const metadata: Metadata = { title: "Beach activity · BeachHero" };

type Props = { searchParams: Promise<{ beach?: string | string[] }> };
type Totals = { beach_id: string; surfing: number; filming: number; lifetime_minutes: number };

function duration(minutes: number) {
  const hours = minutes / 60;
  return Number.isInteger(hours) ? `${hours} ${hours === 1 ? "hour" : "hours"}` : `${minutes} minutes`;
}

// Read at request time, so a launcher can inject the browser key without a
// rebuild. A dynamic name keeps Next from inlining it at build time.
function mapsKey() {
  const name = "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY";
  return process.env[name] || null;
}

export default async function MapPage({ searchParams }: Props) {
  const params = await searchParams;
  const { supabase, user } = await getViewer();
  const [beaches, activity] = await Promise.all([listBeaches(supabase), supabase.rpc("beach_activity")]);
  const beach = (isBeachId(params.beach) ? beaches.find((b) => b.id === params.beach) : undefined)
    ?? beaches.find((b) => b.id === "pavones") ?? beaches[0];
  const returnTo = beach ? `/map?beach=${beach.id}` : "/map";

  if (!beach) {
    return (
      <CoastalShell active="map" guest={!user} returnTo={returnTo}>
        <div className="coastal-heading"><h1>Beach activity</h1><p>No beaches are listed yet.</p></div>
      </CoastalShell>
    );
  }

  // A failed read is "unknown", never zero.
  const totals = activity.error ? null : new Map((activity.data as Totals[]).map((row) => [row.beach_id, row]));
  const selected = totals?.get(beach.id);
  const mine = user ? await supabase.rpc("my_beach_check_in") : null;
  const row = (mine?.data as { beach_id: string; activity: Activity; expires_at: string }[] | null)?.[0];
  const checkIn: CheckIn | null = row ? {
    beachId: row.beach_id, beachName: beaches.find((b) => b.id === row.beach_id)?.name ?? row.beach_id,
    activity: row.activity, expiresAt: row.expires_at,
  } : null;
  const lifetime = selected ? duration(selected.lifetime_minutes) : "a limited time";
  const pins: MapPin[] = beaches.flatMap(({ id, name }) =>
    BEACH_PLACES[id] ? [{ id, name, position: BEACH_PLACES[id].position }] : []);

  return (
    <CoastalShell active="map" guest={!user} returnTo={returnTo}>
      <LiveRefresh />
      <div className="coastal-heading">
        <h1>Beach activity</h1>
        <p>Recent check-ins on Costa Rica’s Pacific coast</p>
      </div>
      <div className={styles.layout}>
        <div className={styles.column}>
          <BeachMap apiKey={mapsKey()} pins={pins} selected={beach.id} />
          <nav aria-label="Beaches">
            <ul className={styles.beaches}>
              {beaches.map(({ id, name }) => {
                const counts = totals?.get(id);
                return (
                  <li key={id}>
                    <Link href={`/map?beach=${id}`} replace scroll={false} aria-current={id === beach.id ? "true" : undefined}>
                      <strong>{name}</strong>
                      <span>{counts ? `${counts.surfing} surfing · ${counts.filming} behind a camera` : "Counts unavailable"}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          <p className={`muted ${styles.credit}`}>
            Beach positions are estimates from <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>.
          </p>
        </div>
        <div className={styles.column} id="beach-quick-view">
          <div aria-live="polite">
            <h2 id="beach-heading" tabIndex={-1}>{beach.name}</h2>
            <p className="muted">
              {selected ? `People who checked in during the last ${lifetime}` : "Recent check-ins"}
            </p>
          </div>
          {selected ? (
            <dl className={styles.counts}>
              <div><dt>Surfing</dt><dd>{selected.surfing}</dd></div>
              <div><dt>Behind a camera</dt><dd>{selected.filming}</dd></div>
            </dl>
          ) : (
            <>
              <p className="error" role="alert">Could not load recent check-ins.</p>
              <a href={returnTo}>Try again</a>
            </>
          )}
          <ShakaHighlight supabase={supabase} beachId={beach.id} />
          {!user ? (
            <section className="panel" aria-labelledby="join-heading">
              <h3 id="join-heading">Surfing or filming here?</h3>
              <p>Sign in to be counted. You can browse without an account.</p>
              <Link href={loginPath(returnTo)} className="button coastal-button">Sign in to check in</Link>
            </section>
          ) : mine?.error ? (
            <p className="error" role="alert">Could not load your check-in. <a href={returnTo}>Try again</a></p>
          ) : (
            <>
              <BeachSuggestion names={Object.fromEntries(beaches.map(({ id, name }) => [id, name]))} selected={beach.id} />
              <CheckInPanel beachId={beach.id} beachName={beach.name} checkIn={checkIn} lifetime={lifetime} />
            </>
          )}
        </div>
      </div>
    </CoastalShell>
  );
}
