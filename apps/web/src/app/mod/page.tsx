import { pageTitle } from "@/lib/i18n/page-title";
import { getLocale } from "@/lib/i18n/server";
import { mediaStatuses, messageForCode, messageParts, reportReasons, translations, type MessageKey } from "@/lib/i18n/messages";
import Link from "next/link";
import { redirect } from "next/navigation";
import { dismissReportAction, retryRevokeLinksAction, unhideMediaAction } from "@/app/actions/moderation";
import { displayHiddenReason, UNHIDE_REASON_DEFAULT } from "@/lib/media/moderation-reasons";
import { HideForm } from "@/components/hide-form";
import { getViewer } from "@/lib/auth";
import { intlLocale } from "@/lib/i18n/locale";

type Props = { searchParams: Promise<{ mod?: string | string[]; before?: string | string[]; hiddenBefore?: string | string[] }> };

type ReportRow = {
  id: string;
  media_id: string;
  reason: string;
  details: string | null;
  created_at: string;
  media: { status: string; kind: string; caption: string | null } | null;
};

type HiddenRow = { id: string; kind: string; caption: string | null; hidden_at: string };

type RecentHiddenRow = HiddenRow & { hidden_reason: string; expired: boolean; deleting: boolean; relocation_pending: boolean };

type ActionRow = { id: number; media_id: string | null; action: string; reason: string | null; created_at: string };

const PAGE_SIZE = 50;
const MOD_ACTIONS: Record<string, MessageKey> = {
  hide_media: "actionHideMedia", dismiss_report: "actionDismissReport", unhide_media: "actionUnhideMedia",
};
const HIDE_CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const MESSAGES: Record<string, { key: MessageKey; error?: boolean }> = {
  hidden: { key: "modHiddenQueue" },
  revoked: { key: "modRevoked" },
  revoke_pending: {
    key: "modPendingQueue",
    error: true,
  },
  dismissed: { key: "modDismissed" },
  reason: { key: "modReason", error: true },
  forbidden: { key: "modForbidden", error: true },
  failed: { key: "modFailed", error: true },
  unhidden: { key: "modUnhidden" },
  already_visible: { key: "modAlreadyVisible" },
  unhide_expired: { key: "modUnhideExpired", error: true },
  unhide_deleting: { key: "modUnhideDeleting", error: true },
  unhide_pending: { key: "modUnhidePending", error: true },
  unhide_unavailable: { key: "modUnhideUnavailable", error: true },
  unhide_forbidden: { key: "modForbidden", error: true },
  unhide_failed: { key: "modFailed", error: true },
};

// Keep Postgres's fractional seconds intact for the next comparison.
function hideCursor(value: string | string[] | undefined) {
  const raw = typeof value === "string" ? value : "";
  const match = raw.match(HIDE_CURSOR);
  return match && Number.isFinite(Date.parse(match[1])) ? { raw, at: match[1], id: match[2] } : null;
}

export default async function ModerationPage({ searchParams }: Props) {
  const locale = await getLocale();
  const t = translations(locale);
  const query = await searchParams;
  const { db, user, isModerator } = await getViewer();
  if (!user) redirect("/login?next=/mod");
  if (!isModerator) {
    return (
      <section className="stack" aria-labelledby="reports-heading">
        <h1 id="reports-heading">{t("reports")}</h1>
        <p className="error" role="alert">
          {t("modGate")}
        </p>
      </section>
    );
  }

  const before = typeof query.before === "string" ? query.before : "";
  const pendingCursor = hideCursor(query.before);
  const hiddenCursor = hideCursor(query.hiddenBefore);
  const [
    { data: reports, error: reportsError },
    { data: actions, error: actionsError },
    { data: pendingHides, error: pendingError },
    { data: recentHides, error: recentError },
  ] = await Promise.all([
    db.query(
      `select r.id, r.media_id, r.reason, r.details, r.created_at,
              case when m.id is null then null
                   else jsonb_build_object('status', m.status, 'kind', m.kind, 'caption', m.caption) end as media
         from public.reports r left join public.media m on m.id = r.media_id
        where r.status = 'open' order by r.created_at asc limit 100`),
    db.query(
      `select id, media_id, action, reason, created_at from public.moderation_actions
        order by created_at desc limit 20`),
    db
      .rpc("pending_hidden_media", {
        p_before_hidden_at: pendingCursor?.at ?? null,
        p_before_id: pendingCursor?.id ?? null,
        p_limit: PAGE_SIZE + 1,
      })
      .order("hidden_at", { ascending: false })
      .order("id", { ascending: false }),
    db
      .rpc("recent_hidden_media", {
        p_before_hidden_at: hiddenCursor?.at ?? null,
        p_before_id: hiddenCursor?.id ?? null,
        p_limit: PAGE_SIZE + 1,
      })
      .order("hidden_at", { ascending: false })
      .order("id", { ascending: false }),
  ]);
  const pending = (pendingHides ?? []) as HiddenRow[];
  const unrevoked = pending.slice(0, PAGE_SIZE);
  const last = unrevoked.at(-1);
  const older = pending.length > PAGE_SIZE && last
    ? `/mod?before=${encodeURIComponent(`${last.hidden_at}|${last.id}`)}#unfinished-hides`
    : null;
  const recentAll = (recentHides ?? []) as RecentHiddenRow[];
  const recent = recentAll.slice(0, PAGE_SIZE);
  const lastHidden = recent.at(-1);
  const olderHidden = recentAll.length > PAGE_SIZE && lastHidden
    ? `/mod?hiddenBefore=${encodeURIComponent(`${lastHidden.hidden_at}|${lastHidden.id}`)}#recent-hidden`
    : null;
  const dateTime = (value: string) => new Date(value).toLocaleString(intlLocale(locale));
  const open = (reports ?? []) as unknown as ReportRow[];
  const log = (actions ?? []) as ActionRow[];
  const msg = messageForCode(MESSAGES, query.mod);

  return (
    <div className="stack">
      <section className="workspace-section" aria-labelledby="open-reports">
        <h1 id="open-reports">{t("openReports")}</h1>
        {msg ? (
          <p className={msg.error ? "error" : "ok"} role="status">
            {t(msg.key)}
          </p>
        ) : null}
        {reportsError ? (
          <p className="error" role="alert">{t("openReportsFailed")}</p>
        ) : open.length === 0 ? (
          <p className="panel coastal-note">{t("openReportsEmpty")}</p>
        ) : (
          <ul className="record-list">
            {open.map((r) => (
              <li key={r.id} className="panel">
                <p>
                  <Link href={`/media/${r.media_id}`}>
                    {r.media?.caption ?? (r.media?.kind === "clip" ? t("clip") : t("photo"))}
                  </Link>{" "}
                  <span className="badge">{t(messageForCode(mediaStatuses, r.media?.status) ?? "unknown")}</span>
                </p>
                <p>
                  <strong>{t(messageForCode(reportReasons, r.reason) ?? "unknown")}</strong>
                  {r.details ? `: ${r.details}` : ""}{" "}
                  <span className="muted">({new Date(r.created_at).toLocaleString(intlLocale(locale))})</span>
                </p>
                {r.media?.status === "published" ? <HideForm mediaId={r.media_id} back="mod" /> : null}
                <form action={dismissReportAction}>
                  <input type="hidden" name="report_id" value={r.id} />
                  <button type="submit" className="secondary">
                    {t("dismissReport")}
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="workspace-section" aria-labelledby="unfinished-hides">
        <h2 id="unfinished-hides">{t("unfinishedHides")}</h2>
        {pendingError ? (
          <p className="error" role="alert">{t("unfinishedHidesFailed")}</p>
        ) : unrevoked.length === 0 ? (
          <p className="muted">{pendingCursor ? t("olderHidesEmpty") : t("unfinishedHidesEmpty")}</p>
        ) : (
          <>
            <p className="muted">{t("unfinishedHidesHelp")}</p>
            <ul className="record-list">
              {unrevoked.map((m) => (
                <li key={m.id} className="panel">
                  <Link href={`/media/${m.id}`}>{m.caption ?? (m.kind === "clip" ? t("clip") : t("photo"))}</Link>
                  <form action={retryRevokeLinksAction}>
                    <input type="hidden" name="media_id" value={m.id} />
                    {pendingCursor ? <input type="hidden" name="before" value={before} /> : null}
                    <button type="submit">{t("finishFileMove")}</button>
                  </form>
                </li>
              ))}
            </ul>
          </>
        )}
        {pendingCursor || older ? (
          <nav aria-label={t("unfinishedHidesPages")} className="action-row">
            {pendingCursor ? <Link href="/mod#unfinished-hides">{t("newestHides")}</Link> : null}
            {older ? <Link href={older}>{t("olderHides")}</Link> : null}
          </nav>
        ) : null}
      </section>

      <section className="workspace-section" aria-labelledby="recent-hidden">
        <h2 id="recent-hidden">{t("recentHidden")}</h2>
        {recentError ? (
          <p className="error" role="alert">{t("recentHiddenFailed")}</p>
        ) : recent.length === 0 ? (
          <p className="muted">{hiddenCursor ? t("olderHiddenEmpty") : t("recentHiddenEmpty")}</p>
        ) : (
          <ul className="record-list">
            {recent.map((m) => {
              const kind = m.kind === "clip" ? t("clip") : t("photo");
              const when = dateTime(m.hidden_at);
              return (
                <li key={m.id} className="panel">
                  <p>
                    <Link href={`/media/${m.id}`}>{m.caption ?? kind}</Link>{" "}
                    <span className="badge">{kind}</span>
                  </p>
                  <p className="muted">
                    {messageParts(t("hiddenOn"), { date: <time key="date" dateTime={m.hidden_at}>{when}</time> })}
                  </p>
                  <p>
                    <strong>{t("reason")}:</strong> {displayHiddenReason(t, m.hidden_reason)}
                  </p>
                  {m.deleting ? (
                    <p>{t("modUnhideDeleting")}</p>
                  ) : m.expired ? (
                    <p>{t("modUnhideExpired")}</p>
                  ) : (
                    <form action={unhideMediaAction}>
                      <input type="hidden" name="media_id" value={m.id} />
                      <input type="hidden" name="back" value="mod" />
                      {hiddenCursor ? <input type="hidden" name="hiddenBefore" value={hiddenCursor.raw} /> : null}
                      <button type="submit" aria-label={t("unhideItem", { item: `${m.caption ?? kind}, ${when}` })}>
                        {t("unhide")}
                      </button>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {hiddenCursor || olderHidden ? (
          <nav aria-label={t("recentHiddenPages")} className="action-row">
            {hiddenCursor ? <Link href="/mod#recent-hidden">{t("newestHidden")}</Link> : null}
            {olderHidden ? <Link href={olderHidden}>{t("olderHidden")}</Link> : null}
          </nav>
        ) : null}
      </section>

      <section className="workspace-section" aria-labelledby="moderation-log">
        <h2 id="moderation-log">{t("recentModLog")}</h2>
        {actionsError ? (
          <p className="error" role="alert">{t("modLogFailed")}</p>
        ) : log.length === 0 ? (
          <p className="panel">{t("noModActions")}</p>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">{t("when")}</th>
                <th scope="col">{t("action")}</th>
                <th scope="col">{t("reason")}</th>
              </tr>
            </thead>
            <tbody>
              {log.map((a) => (
                <tr key={a.id}>
                  <td>{new Date(a.created_at).toLocaleString(intlLocale(locale))}</td>
                  <td>
                    {t(messageForCode(MOD_ACTIONS, a.action) ?? "unknown")}
                    {a.media_id ? (
                      <>
                        {" "}
                        <Link href={`/media/${a.media_id}`}>{t("modItem")}</Link>
                      </>
                    ) : null}
                  </td>
                  <td>
                    {!a.reason ? "" : locale !== "en" && a.reason.trim() === UNHIDE_REASON_DEFAULT ? (
                      // The stored default unhide reason has no translation (SCOPE 7.2): marked as English for screen readers.
                      <span lang="en">{a.reason}</span>
                    ) : displayHiddenReason(t, a.reason)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

export const generateMetadata = () => pageTitle("titleReports");
