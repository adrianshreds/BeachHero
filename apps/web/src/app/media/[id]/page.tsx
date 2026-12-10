import { pageTitle } from "@/lib/i18n/page-title";
/* eslint-disable @next/next/no-img-element -- bytes come from our authorized media route */
import { getLocale } from "@/lib/i18n/server";
import { mediaStatuses, messageForCode, messageParts, reportReasons, translations, type MessageKey } from "@/lib/i18n/messages";
import Link from "next/link";
import { notFound } from "next/navigation";
import { deleteMediaAction, publishFormAction, updateCaptionAction } from "@/app/actions/media";
import { reportMediaAction } from "@/app/actions/reports";
import type { ShakaSummary } from "@/app/actions/shakas";
import { CaptureShaka } from "@/components/capture-shaka";
import { PublisherCredit } from "@/components/publisher-credit";
import { captureProfileCredit } from "@/lib/profile/data";
import { CoastalShell } from "@/components/coastal-shell";
import { HideForm } from "@/components/hide-form";
import { UnhideForm } from "@/components/unhide-form";
import { getViewer } from "@/lib/auth";
import { loginPath } from "@/lib/auth-links";
import { formatDate } from "@/lib/beaches";
import { mediaUrlError } from "@/lib/media/errors";
import { expiryDay, formatExpiryDate } from "@/lib/media/expiry";
import { hiddenNotice } from "@/lib/media/moderation-reasons";
import { MAX_CAPTION, REPORT_REASONS, isUuid } from "@/lib/media/rules";
import styles from "./page.module.css";

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ report?: string; mod?: string; error?: string }>;
};

type Row = {
  id: string;
  is_owner?: boolean;
  beach_id: string;
  captured_on: string;
  kind: "photo" | "clip";
  caption: string | null;
  status: "draft" | "published" | "hidden";
  hidden_reason?: string | null;
  deleting_at?: string | null;
  expires_at?: string | null;
  /** By the database clock. Only the owner and moderators can still read an expired row. */
  expired?: boolean;
};

const REPORT_MESSAGES: Record<string, { key: MessageKey; error?: boolean }> = {
  sent: { key: "reportSent" },
  failed: { key: "reportFailed", error: true },
  invalid: { key: "reportInvalid", error: true },
};

const MOD_MESSAGES: Record<string, { key: MessageKey; error?: boolean }> = {
  hidden: { key: "modHiddenDetail" },
  revoke_pending: {
    key: "modPendingDetail",
    error: true,
  },
  reason: { key: "modReason", error: true },
  forbidden: { key: "modForbiddenHide", error: true },
  failed: { key: "modHideFailed", error: true },
  unhidden: { key: "modUnhidden" },
  already_visible: { key: "modAlreadyVisible" },
  unhide_expired: { key: "modUnhideExpired", error: true },
  unhide_deleting: { key: "modUnhideDeleting", error: true },
  unhide_pending: { key: "modUnhidePending", error: true },
  unhide_unavailable: { key: "modUnhideUnavailable", error: true },
  unhide_forbidden: { key: "modForbidden", error: true },
  unhide_failed: { key: "modFailed", error: true },
};

export default async function MediaPage({ params, searchParams }: Props) {
  const locale = await getLocale();
  const t = translations(locale);
  const { id } = await params;
  const query = await searchParams;
  if (!isUuid(id)) notFound();

  const { db, user, isModerator } = await getViewer();
  const { data } = await db.query<Record<string, unknown> & { id: string; beach_id: string; captured_on: string; kind: string; caption: string | null; status: string; deleting_at: string | null; expires_at: string | null; expired: boolean }>(
    "select id, beach_id, captured_on, kind, caption, status, deleting_at, expires_at, coalesce(expires_at <= now(), false) as expired from public.media where id = $1", [id],
  ).then((r) => ({ data: r.data?.[0] ?? null }));
  // A published capture without a validated public rendition is not readable as a
  // row by visitors. Its id still answers with the same "being prepared" notice
  // for everyone, while hidden, deleted and unknown ids stay a plain 404.
  const awaitingCopy = async () => {
    const { data: target } = await db.rpc("media_delivery_target", { p_media_id: id })
      .maybeSingle<{ state: string; audience: string }>();
    return target?.state === "preparing" && target.audience === "public";
  };
  if (!data) {
    if (await awaitingCopy()) {
      return (
        <CoastalShell active="detail" guest={!user} returnTo={`/media/${id}`}>
          <header className="coastal-heading">
            <h1>{t("publicCopyPreparingTitle")}</h1>
          </header>
          <div className="coastal-detail">
            <p className="panel" role="status">{t("publicCopyPreparingHelp")}</p>
            <Link className="button secondary coastal-button" href="/gallery">{t("backToFootage")}</Link>
          </div>
        </CoastalShell>
      );
    }
    notFound();
  }
  const item = data as unknown as Row;
  // Ownership and the moderation reason come from a function: owner_id is not a
  // readable column for signed-in visitors.
  if (user) {
    const { data: state } = await db.rpc("media_viewer_state", { p_media_id: id })
      .maybeSingle<{ is_owner: boolean; hidden_reason: string | null }>();
    item.is_owner = Boolean(state?.is_owner);
    item.hidden_reason = state?.hidden_reason ?? null;
  }

  const isOwner = Boolean(user && item.is_owner);
  const deleting = Boolean(item.deleting_at);
  // Past its expiry date and not yet deleted by the daily job: only the owner and moderators
  // still read the row, and they get no player, download, credit, reactions or reports.
  const expired = Boolean(item.expired) && item.status !== "draft";
  const removing = deleting || expired;
  // Only owners and moderators can read such a row; they see the notice too, and
  // keep their own controls, but no player, image, download, credit or reactions.
  const preparing = Boolean(user && item.status === "published" && !removing && await awaitingCopy());
  // The last day it is available, in Costa Rica.
  const untilText = item.status !== "draft" && !removing ? formatExpiryDate(item.expires_at, locale) : null;
  const until = untilText ? <time key="date" dateTime={expiryDay(item.expires_at) ?? undefined}>{untilText}</time> : null;
  const [{ data: beach }, credit] = await Promise.all([
    db.query<{ name: string }>("select name from public.beaches where id = $1", [item.beach_id])
      .then((r) => ({ data: r.data?.[0] ?? null })),
    item.status === "published" && !removing && !preparing ? captureProfileCredit(db, id) : null,
  ]);
  let alreadyReported = false;
  if (user && !isOwner && item.status === "published") {
    const mine = await db.query("select id from public.reports where media_id = $1 and reporter_id = $2 limit 1", [id, user.id]);
    alreadyReported = Boolean(mine.data?.length);
  }

  let shaka = null;
  if (item.status === "published" && !removing && !preparing) {
    const { data: summary, error } = await db
      .rpc("capture_shakas", { p_media_id: id })
      .maybeSingle<ShakaSummary>();
    if (summary || error) shaka = <CaptureShaka key={id} mediaId={id} guest={!user} summary={summary} />;
  }

  const src = `/api/media/${id}`;
  const title = item.caption ?? (item.kind === "clip" ? t("surfClip") : t("surfPhoto"));
  const reportMsg = messageForCode(REPORT_MESSAGES, query.report);
  const modMsg = messageForCode(MOD_MESSAGES, query.mod);
  const gallery = `/gallery?beach=${encodeURIComponent(item.beach_id)}&date=${item.captured_on}`;
  const beachName = beach?.name ?? item.beach_id;
  const preview = !removing && !preparing && (item.status !== "hidden" || isModerator) ? (
    <div className="viewer">
      {item.kind === "photo" ? (
        <img src={src} alt={title} />
      ) : (
        <video src={src} controls playsInline preload="metadata" aria-label={title} />
      )}
    </div>
  ) : null;

  if (!user) {
    return (
      <CoastalShell active="detail" guest returnTo={`/media/${id}`}>
        <div className="coastal-heading">
          <h1>{t("footageDetail")}</h1>
          <p>{item.kind === "clip" ? t("publishedClip") : t("publishedPhoto")}</p>
        </div>
        <div className="coastal-columns">
          <section className="coastal-detail" aria-labelledby="footage-title">
            <Link className={styles.phoneBack} href={gallery}><span aria-hidden="true">←</span>{t("backToResults")}</Link>
            {preview}
            <div>
              <h2 id="footage-title">{title}</h2>
              <p>{beachName} · {formatDate(item.captured_on, locale)}</p>
              {until && item.status === "published" ? <p className="muted">{messageParts(t("availableUntil"), { date: until })}</p> : null}
            </div>
            {credit ? <PublisherCredit credit={credit} captureId={id} /> : null}
            {shaka}
          </section>
          <div className="coastal-side-stack">
            <Link className="button coastal-button" href={loginPath(`/media/${id}`)} prefetch={false}>
              {t("downloadSignIn")}
            </Link>
            {until && item.status === "published" ? <p className="muted">{messageParts(t("keepGuest"), { date: until })}</p> : null}
            <Link className={`button secondary coastal-button ${styles.wideBack}`} href={gallery}>{t("backToResults")}</Link>
            <section className="panel coastal-help coastal-report" aria-labelledby="guest-report-heading">
              <h2 id="guest-report-heading">{t("report")}</h2>
              {reportMsg ? (
                <p className={reportMsg.error ? "error" : "ok"} role="status">{t(reportMsg.key)}</p>
              ) : null}
              <p>{messageParts(t("reportSignIn"), {
                signIn: <Link key="signIn" href={loginPath(`/media/${id}`)}>{t("signIn")}</Link>,
              })}</p>
            </section>
          </div>
        </div>
      </CoastalShell>
    );
  }

  return (
    <CoastalShell active="detail" guest={false} returnTo={`/media/${id}`}>
      <header className="coastal-heading">
        <h1>{title}</h1>
        <p>{item.kind === "clip" ? t("clip") : t("photo")} · {beachName} · {formatDate(item.captured_on, locale)}</p>
        {until && !isOwner && item.status === "published" ? <p className="muted">{messageParts(t("availableUntil"), { date: until })}</p> : null}
      </header>
      <div className="coastal-columns">
        <div className="coastal-detail">
          {query.error ? (
            <p className="error" role="alert">
              {mediaUrlError(t, query.error)}
            </p>
          ) : null}

          {deleting ? (
            <section className="panel error" role="status" aria-labelledby="deleting-heading">
              <h2 id="deleting-heading">{t("deletionPending")}</h2>
              <p>{t("deletingHelp")}</p>
              {isOwner ? (
                <form action={deleteMediaAction}>
                  <input type="hidden" name="id" value={id} />
                  <button type="submit" className="danger">
                    {t("finishDeleting")}
                  </button>
                </form>
              ) : null}
            </section>
          ) : null}

          {expired && !deleting ? (
            <section className="panel error" role="status" aria-labelledby="removing-heading">
              <h2 id="removing-heading">{t("beingRemoved")}</h2>
              <p>{t("deletingHelp")}</p>
            </section>
          ) : null}

          {item.status === "draft" && !deleting ? (
            <p className="notice">{t("draftVisibility")}</p>
          ) : null}
          {item.status === "hidden" ? (
            <div className="panel error" role="status">
              <p>{hiddenNotice(t, item.hidden_reason)}</p>
              {isOwner && !removing ? <p>{t("hiddenReviewPromise")}</p> : null}
            </div>
          ) : null}

          {preparing ? (
            <section className="panel" role="status" aria-labelledby="preparing-heading">
              <h2 id="preparing-heading">{t("publicCopyPreparingTitle")}</h2>
              <p>{t("publicCopyPreparingHelp")}</p>
            </section>
          ) : null}
          {preview}
          {credit ? <PublisherCredit credit={credit} captureId={id} /> : null}
          {shaka}
          <Link className="button secondary coastal-button" href={gallery}>{t("backToResults")}</Link>
        </div>
        <div className="coastal-side-stack">
          {item.status === "published" && !removing && !preparing ? (
            <a className="button coastal-button" href={`${src}?download=1`}>{t(item.kind === "photo" ? "downloadPhoto" : "downloadClip")}</a>
          ) : null}
          {until && !isOwner && item.status === "published" && !preparing ? (
            <p className="muted">{messageParts(t("keepSignedIn"), { date: until })}</p>
          ) : null}

          {isOwner && item.status === "draft" && !deleting ? (
            <form action={publishFormAction} className="panel">
              <input type="hidden" name="id" value={id} />
              <button type="submit">{t("publish")}</button>
            </form>
          ) : null}

          {isOwner && !deleting ? (
            <section className="panel" aria-labelledby="owner-heading">
              <h2 id="owner-heading">{t("yourUpload")}</h2>
              {until ? <p className="muted">{messageParts(t("removedOn"), { date: until })}</p> : null}
              {expired ? null : item.status !== "hidden" ? (
                <form className="stack" action={updateCaptionAction}>
                  <input type="hidden" name="id" value={id} />
                  <label>
                    {t("caption")}
                    <textarea name="caption" defaultValue={item.caption ?? ""} maxLength={MAX_CAPTION} />
                  </label>
                  <button type="submit" className="secondary">
                    {t("saveCaption")}
                  </button>
                </form>
              ) : (
                <p className="muted">{t("hiddenOwnerHelp")}</p>
              )}
              <form action={deleteMediaAction}>
                <input type="hidden" name="id" value={id} />
                <button type="submit" className="danger">
                  {t("deletePermanently")}
                </button>
              </form>
            </section>
          ) : null}

          {item.status === "published" && !isOwner && !preparing && !removing ? (
            <section className="panel" aria-labelledby="report-heading">
              <h2 id="report-heading">{t("report")}</h2>
              {reportMsg ? (
                <p className={reportMsg.error ? "error" : "ok"} role="status">
                  {t(reportMsg.key)}
                </p>
              ) : null}
              {alreadyReported ? (
                <p className="muted">{t("alreadyReported")}</p>
              ) : (
                <form className="stack" action={reportMediaAction}>
                  <input type="hidden" name="media_id" value={id} />
                  <label>
                    {t("reason")}
                    <select name="reason" defaultValue="" required>
                      <option value="" disabled>
                        {t("chooseReason")}
                      </option>
                      {REPORT_REASONS.map((r) => (
                        <option key={r} value={r}>
                          {t(reportReasons[r])}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {t("optionalDetails")}
                    <textarea name="details" maxLength={500} />
                  </label>
                  <button type="submit" className="secondary">
                    {t("sendReport")}
                  </button>
                </form>
              )}
            </section>
          ) : null}

          {isModerator ? (
            <section className="panel" aria-labelledby="mod-heading">
              <h2 id="mod-heading">{t("moderation")}</h2>
              {modMsg ? (
                <p className={modMsg.error ? "error" : "ok"} role="status">
                  {t(modMsg.key)}
                </p>
              ) : null}
              {item.status === "published" && !removing ? (
                <HideForm mediaId={id} back="media" />
              ) : item.status === "hidden" && deleting ? (
                <p>{t("modUnhideDeleting")}</p>
              ) : item.status === "hidden" && expired ? (
                <p>{t("modUnhideExpired")}</p>
              ) : item.status === "hidden" ? (
                <UnhideForm mediaId={id} label={title} />
              ) : (
                <p className="muted">{t("moderationStatus", { status: t(removing ? "statusBeingDeleted" : mediaStatuses[item.status]) })}</p>
              )}
            </section>
          ) : null}
        </div>
      </div>
    </CoastalShell>
  );
}

export const generateMetadata = () => pageTitle("titleDetail");
