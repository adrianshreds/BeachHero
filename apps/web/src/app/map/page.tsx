import { getLocale } from "@/lib/i18n/server";
import { formatDuration, formatNumber, messageParts, plural, translations } from "@/lib/i18n/messages";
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

export async function generateMetadata(): Promise<Metadata> {
  return { title: translations(await getLocale())("mapTitle") };
}

type Props = { searchParams: Promise<{ beach?: string | string[] }> };
type Totals = { beach_id: string; surfing: number; filming: number; lifetime_minutes: number };

// Read at request time, so a launcher can inject the browser key without a
// rebuild. A dynamic name keeps Next from inlining it at build time.
function mapsKey() {
  const name = "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY";
  return process.env[name] || null;
}

export default async function MapPage({ searchParams }: Props) {
  const locale = await getLocale();
  const t = translations(locale);
  const params = await searchParams;
  const { supabase, user } = await getViewer();
  const [beaches, activity] = await Promise.all([listBeaches(supabase), supabase.rpc("beach_activity")]);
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
  const mine = user ? await supabase.rpc("my_beach_check_in") : null;
  const row = (mine?.data as { beach_id: string; activity: Activity; expires_at: string }[] | null)?.[0];
  const checkIn: CheckIn | null = row ? {
    beachId: row.beach_id, beachName: beaches.find((b) => b.id === row.beach_id)?.name ?? row.beach_id,
    activity: row.activity, expiresAt: row.expires_at,
  } : null;

  const pins: MapPin[] = beaches.flatMap(({ id, name }) =>
    BEACH_PLACES[id] ? [{ id, name, position: BEACH_PLACES[id].position }] : []);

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
            <p className="muted">
              {selected ? t("recentCheckInsSince", { duration: formatDuration(locale, selected.lifetime_minutes) }) : t("recentCheckIns")}
            </p>
          </div>
          {selected ? (
            <dl className={styles.counts}>
              <div><dt>{t("surfing")}</dt><dd>{formatNumber(locale, selected.surfing)}</dd></div>
              <div><dt>{t("filming")}</dt><dd>{formatNumber(locale, selected.filming)}</dd></div>
            </dl>
          ) : (
            <>
              <p className="error" role="alert">{t("recentCheckInsFailed")}</p>
              <a href={returnTo}>{t("tryAgain")}</a>
            </>
          )}
          <ShakaHighlight supabase={supabase} beachId={beach.id} />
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
              <CheckInPanel beachId={beach.id} beachName={beach.name} checkIn={checkIn} lifetimeMinutes={selected?.lifetime_minutes} />
            </>
          )}
        </div>
      </div>
    </CoastalShell>
  );
}
