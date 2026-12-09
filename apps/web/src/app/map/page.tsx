import { getLocale } from "@/lib/i18n/server";
import { formatNumber, messageParts, plural, translations } from "@/lib/i18n/messages";
import type { Metadata } from "next";
import Link from "next/link";
import { CoastalShell } from "@/components/coastal-shell";
import { getViewer } from "@/lib/auth";
import { loginPath } from "@/lib/auth-links";
import { BEACH_PLACES, isCheckInBeach } from "@/lib/beach-geography";
import { listBeaches } from "@/lib/beaches";
import { mapsKey } from "@/lib/maps/key";
import { LANDING_BEACH_IDS } from "@/lib/landing-beach";
import { isBeachId } from "@/lib/media/rules";
import { BeachMap, type MapPin } from "./beach-map";
import { BeachSuggestion } from "./beach-suggestion";
import { CheckInPanel, type Activity, type CheckIn } from "./check-in-panel";
import { LiveRefresh } from "./live-refresh";
import { ShakaHighlight } from "./shaka-highlight";
import styles from "./map.module.css";

export async function generateMetadata(): Promise<Metadata> {
  return { title: translations(await getLocale())("mapTitle") };
}

// A placed beach missing from the coast order (none today) goes last, in the alphabetical order it came in.
const coastOrder = (id: string) => {
  const index = (LANDING_BEACH_IDS as readonly string[]).indexOf(id);
  return index < 0 ? LANDING_BEACH_IDS.length : index;
};

type Props = { searchParams: Promise<{ beach?: string | string[] }> };
// lifetime_minutes is the legacy default for the old two-argument check-in; durations are now chosen per check-in.
type Totals = { beach_id: string; surfing: number; filming: number; lifetime_minutes: number };

// The time left as the server sees it when the page is made. The browser counts it down on its own monotonic
// clock, so a device whose date or time is wrong neither ends the countdown early nor keeps asking again.
function timeLeftFrom(expiresAt: string) {
  return { remainingMs: Math.max(0, Date.parse(expiresAt) - Date.now()), checkedAt: Date.now() };
}

export default async function MapPage({ searchParams }: Props) {
  const locale = await getLocale();
  const t = translations(locale);
  const params = await searchParams;
  const { db, user } = await getViewer();
  const [listed, activity] = await Promise.all([listBeaches(db), db.rpc("beach_activity")]);
  // Check-ins stay at the six placed beaches; the catalogue beaches take captures only (see isCheckInBeach). They
  // are listed north to south, as on the home map, so Playa Hermosa - Osa Peninsula sits between Dominical and
  // Playa Chaman.
  const beaches = listed.filter(({ id }) => isCheckInBeach(id))
    .sort((a, b) => coastOrder(a.id) - coastOrder(b.id));
  const beach = (isBeachId(params.beach) ? beaches.find((b) => b.id === params.beach) : undefined)
    ?? beaches.find((b) => b.id === "pavones") ?? beaches[0];
  const returnTo = beach ? `/map?beach=${beach.id}` : "/map";

  if (!beach) {
    return (
      <CoastalShell active="map" guest={!user} returnTo={returnTo}>
        <div className="coastal-heading"><h1>{t("beachActivity")}</h1><p>{t("noBeaches")}</p></div>
      </CoastalShell>
    );
  }

  // A failed read is "unknown", never zero.
  const totals = activity.error ? null : new Map((activity.data as Totals[]).map((row) => [row.beach_id, row]));
  const selected = totals?.get(beach.id);
  const mine = user ? await db.rpc("my_beach_check_in") : null;
  const row = (mine?.data as { beach_id: string; activity: Activity; expires_at: string }[] | null)?.[0];
  const checkIn: CheckIn | null = row ? {
    beachId: row.beach_id, beachName: beaches.find((b) => b.id === row.beach_id)?.name ?? row.beach_id,
    activity: row.activity, expiresAt: row.expires_at, ...timeLeftFrom(row.expires_at),
  } : null;

  const pins: MapPin[] = beaches.flatMap(({ id, name }) =>
    BEACH_PLACES[id] ? [{ id, name, label: BEACH_PLACES[id].mapLabel, position: BEACH_PLACES[id].position }] : []);

  return (
    <CoastalShell active="map" guest={!user} returnTo={returnTo}>
      <LiveRefresh />
      <div className="coastal-heading">
        <h1>{t("beachActivity")}</h1>
        <p>{t("mapHelp")}</p>
      </div>
      <div className={styles.layout}>
        <div className={styles.column}>
          <BeachMap apiKey={mapsKey()} pins={pins} selected={beach.id} />
          <nav aria-label={t("beaches")}>
            <ul className={styles.beaches}>
              {beaches.map(({ id, name }) => {
                const counts = totals?.get(id);
                return (
                  <li key={id}>
                    <Link href={`/map?beach=${id}`} replace scroll={false} aria-current={id === beach.id ? "true" : undefined}>
                      <strong>{name}</strong>
                      <span>{counts ? <>{plural(locale, counts.surfing, "surfingOne", "surfingOther")} · {plural(locale, counts.filming, "filmingOne", "filmingOther")}</> : t("countsUnavailable")}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          <p className={`muted ${styles.credit}`}>
            {messageParts(t("mapCredit"), {
              source: <a key="source" href="https://www.openstreetmap.org/copyright">{t("mapCreditLink")}</a>,
            })}
          </p>
        </div>
        <div className={styles.column} id="beach-quick-view">
          <div aria-live="polite">
            <h2 id="beach-heading" tabIndex={-1}>{beach.name}</h2>
            <p className="muted">{t("activeCheckIns")}</p>
          </div>
          {selected ? (
            <>
              <dl className={styles.counts}>
                <div><dt>{t("surfing")}</dt><dd>{formatNumber(locale, selected.surfing)}</dd></div>
                <div><dt>{t("filming")}</dt><dd>{formatNumber(locale, selected.filming)}</dd></div>
              </dl>
              <p className="muted">{t("activeCheckInsHelp")}</p>
            </>
          ) : (
            <>
              <p className="error" role="alert">{t("recentCheckInsFailed")}</p>
              <a href={returnTo}>{t("tryAgain")}</a>
            </>
          )}
          <ShakaHighlight db={db} beachId={beach.id} />
          {!user ? (
            <section className="panel" aria-labelledby="join-heading">
              <h3 id="join-heading">{t("joinHeading")}</h3>
              <p>{t("joinHelp")}</p>
              <Link href={loginPath(returnTo)} className="button coastal-button">{t("checkInSignIn")}</Link>
            </section>
          ) : mine?.error ? (
            <p className="error" role="alert">{t("myCheckInFailed")} <a href={returnTo}>{t("tryAgain")}</a></p>
          ) : (
            <>
              <BeachSuggestion names={Object.fromEntries(beaches.map(({ id, name }) => [id, name]))} selected={beach.id} />
              <CheckInPanel beachId={beach.id} beachName={beach.name} checkIn={checkIn} />
            </>
          )}
        </div>
      </div>
    </CoastalShell>
  );
}
