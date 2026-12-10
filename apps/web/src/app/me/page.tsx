import { pageTitle } from "@/lib/i18n/page-title";
import { getLocale } from "@/lib/i18n/server";
import { mediaStatuses, messageParts, translations } from "@/lib/i18n/messages";
import Link from "next/link";
import { redirect } from "next/navigation";
import { deleteMediaAction, publishFormAction } from "@/app/actions/media";
import { getViewer } from "@/lib/auth";
import { formatDate } from "@/lib/beaches";
import { mediaUrlError } from "@/lib/media/errors";
import { expiresSoon, expiryDay, formatExpiryDate } from "@/lib/media/expiry";
import { hiddenNotice } from "@/lib/media/moderation-reasons";
import { DRAFT_RETENTION_DAYS, PUBLISHED_RETENTION_DAYS } from "@/lib/media/rules";

type Props = { searchParams: Promise<{ error?: string; deleted?: string }> };

type Row = {
  id: string;
  beach_id: string;
  beaches: { name: string } | null;
  captured_on: string;
  kind: "photo" | "clip";
  caption: string | null;
  status: "draft" | "published" | "hidden";
  deleting_at: string | null;
  /** Set once published; `expired` is the database's answer to "has it passed". */
  expires_at: string | null;
  expired: boolean;
  /** Only for the owner's own hidden captures. */
  hidden_reason: string | null;
};

export default async function MyUploadsPage({ searchParams }: Props) {
  const locale = await getLocale();
  const t = translations(locale);
  const query = await searchParams;
  const { db, user } = await getViewer();
  if (!user) redirect("/login?next=/me");
  // The owner's own rows come from a function: owner_id and the storage path
  // are not readable columns for signed-in visitors.
  const { data, error } = await db.rpc("own_media", { p_limit: 200 });
  const rows = ((data ?? []) as (Omit<Row, "beaches"> & { beach_name: string })[])
    .map((r) => ({ ...r, beaches: { name: r.beach_name } })) as Row[];
  const ready = rows.some((r) => r.status === "published" && !r.deleting_at)
    ? await db.rpc("my_ready_media_renditions")
    : null;
  const readyIds = new Set(((ready?.data ?? []) as { media_id: string }[]).map((row) => row.media_id));

  return (
    <section className="stack" aria-labelledby="uploads-heading">
      <div className="workspace-header">
        <div className="workspace-heading">
          <h1 id="uploads-heading">{t("myUploads")}</h1>
          <p className="muted">{t("myUploadsHelp")}</p>
        </div>
        <Link className="button" href="/upload">{t("publishCapture")}</Link>
      </div>
      {query.error ? (
        <p className="error" role="alert">
          {mediaUrlError(t, query.error)}
        </p>
      ) : null}
      {query.deleted ? (
        <p className="ok" role="status">
          {t("deleted")}
        </p>
      ) : null}
      <p className="muted" role="note">{t("publishedExpiryNotice", { days: PUBLISHED_RETENTION_DAYS })}</p>
      {rows.some((r) => r.status === "draft") ? (
        <p className="muted" role="note">
          {t("draftExpiryNotice", { days: DRAFT_RETENTION_DAYS })} <Link href="/privacy">{t("privacy")}</Link>
        </p>
      ) : null}
      {error ? (
        <p className="error" role="alert">{t("uploadsFailed")}</p>
      ) : rows.length === 0 ? (
        <div className="panel coastal-note"><p>{t("uploadsEmpty")}</p></div>
      ) : (
        <ul className="record-list" aria-label={t("yourCaptures")}>
          {rows.map((r) => {
            const needsCopy = r.status === "published" && !r.expired && ready !== null && !ready.error && !readyIds.has(r.id);
            const removing = r.expired && !r.deleting_at;
            const until = r.status !== "draft" && !r.deleting_at && !r.expired ? formatExpiryDate(r.expires_at, locale) : null;
            return (
            <li key={r.id} className="panel upload-record">
              <div className="upload-record-description">
                <h2><Link href={`/media/${r.id}`}>{r.caption ?? (r.kind === "clip" ? t("surfClip") : t("surfPhoto"))}</Link></h2>
                <p className="muted">
                  {r.beaches?.name ?? r.beach_id} · <time dateTime={r.captured_on}>{formatDate(r.captured_on, locale)}</time>
                </p>
                {until ? (
                  <p className="muted">
                    {(() => {
                      const text = messageParts(t("removedOn"), { date: <time key="date" dateTime={expiryDay(r.expires_at) ?? undefined}>{until}</time> });
                      return expiresSoon(r.expires_at) ? <strong>{text}</strong> : text;
                    })()}
                  </p>
                ) : null}
                {r.status === "hidden" ? (
                  <div>
                    <p>{hiddenNotice(t, r.hidden_reason)}</p>
                    {!r.deleting_at && !r.expired ? <p>{t("hiddenReviewPromise")}</p> : null}
                  </div>
                ) : null}
              </div>
              <div className="action-row">
                {r.deleting_at ? (
                  <>
                    <span className="badge hidden">{t("deletionPending")}</span>
                    <form action={deleteMediaAction}>
                      <input type="hidden" name="id" value={r.id} />
                      <button type="submit" className="danger">{t("finishDeleting")}</button>
                    </form>
                  </>
                ) : removing ? (
                  <span className="badge hidden">{t("beingRemoved")}</span>
                ) : (
                  <span className={`badge ${r.status}`}>{t(mediaStatuses[r.status])}</span>
                )}
                {(r.status === "draft" || needsCopy) && !r.deleting_at ? (
                  <form action={publishFormAction}>
                    <input type="hidden" name="id" value={r.id} />
                    <button type="submit" className="secondary">{t(needsCopy ? "preparePublicCopy" : "publish")}</button>
                  </form>
                ) : null}
              </div>
            </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export const generateMetadata = () => pageTitle("titleMine");
