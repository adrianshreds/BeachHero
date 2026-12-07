import { pageTitle } from "@/lib/i18n/page-title";
import { getLocale } from "@/lib/i18n/server";
import { mediaStatuses, messageForCode, reportReasons, translations, type MessageKey } from "@/lib/i18n/messages";
import Link from "next/link";
import { redirect } from "next/navigation";
import { dismissReportAction, retryRevokeLinksAction } from "@/app/actions/moderation";
import { HideForm } from "@/components/hide-form";
import { getViewer } from "@/lib/auth";
import { intlLocale } from "@/lib/i18n/locale";

type Props = { searchParams: Promise<{ mod?: string | string[]; before?: string | string[] }> };

type ReportRow = {
  id: string;
  media_id: string;
  reason: string;
  details: string | null;
  created_at: string;
  media: { status: string; kind: string; caption: string | null } | null;
};

type HiddenRow = { id: string; kind: string; caption: string | null; hidden_at: string };

type ActionRow = { id: number; media_id: string | null; action: string; reason: string | null; created_at: string };

const PAGE_SIZE = 50;
const MOD_ACTIONS: Record<string, MessageKey> = {
  hide_media: "actionHideMedia", dismiss_report: "actionDismissReport",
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
};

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
  // Keep Postgres's fractional seconds intact for the next comparison.
  const cursor = before.match(HIDE_CURSOR);
  const validCursor = cursor && Number.isFinite(Date.parse(cursor[1])) ? cursor : null;
  const [{ data: reports, error: reportsError }, { data: actions, error: actionsError }, { data: pendingHides, error: pendingError }] = await Promise.all([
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
        p_before_hidden_at: validCursor?.[1] ?? null,
        p_before_id: validCursor?.[2] ?? null,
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
          <p className="muted">{validCursor ? t("olderHidesEmpty") : t("unfinishedHidesEmpty")}</p>
        ) : (
          <>
            <p className="muted">{t("unfinishedHidesHelp")}</p>
            <ul className="record-list">
              {unrevoked.map((m) => (
                <li key={m.id} className="panel">
                  <Link href={`/media/${m.id}`}>{m.caption ?? (m.kind === "clip" ? t("clip") : t("photo"))}</Link>
                  <form action={retryRevokeLinksAction}>
                    <input type="hidden" name="media_id" value={m.id} />
                    {validCursor ? <input type="hidden" name="before" value={before} /> : null}
                    <button type="submit">{t("finishFileMove")}</button>
                  </form>
                </li>
              ))}
            </ul>
          </>
        )}
        {validCursor || older ? (
          <nav aria-label={t("unfinishedHidesPages")} className="action-row">
            {validCursor ? <Link href="/mod#unfinished-hides">{t("newestHides")}</Link> : null}
            {older ? <Link href={older}>{t("olderHides")}</Link> : null}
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
                  <td>{a.reason ?? ""}</td>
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
