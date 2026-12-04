/* eslint-disable @next/next/no-img-element -- bytes come from our authorized media route */
import Link from "next/link";
import { notFound } from "next/navigation";
import { deleteMediaAction, publishFormAction, updateCaptionAction } from "@/app/actions/media";
import { reportMediaAction } from "@/app/actions/reports";
import type { ShakaSummary } from "@/app/actions/shakas";
import { CaptureShaka } from "@/components/capture-shaka";
import { CoastalShell } from "@/components/coastal-shell";
import { HideForm } from "@/components/hide-form";
import { getViewer } from "@/lib/auth";
import { loginPath } from "@/lib/auth-links";
import { formatDate } from "@/lib/beaches";
import { MAX_CAPTION, REPORT_REASONS, isUuid } from "@/lib/media/rules";

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ report?: string; mod?: string; error?: string }>;
};

type Row = {
  id: string;
  owner_id?: string;
  beach_id: string;
  captured_on: string;
  kind: "photo" | "clip";
  caption: string | null;
  status: "draft" | "published" | "hidden";
  hidden_reason?: string | null;
  deleting_at?: string | null;
};

const REPORT_MESSAGES: Record<string, { text: string; error?: boolean }> = {
  sent: { text: "Thanks. A moderator will review it." },
  failed: { text: "Could not send the report. Try again.", error: true },
  invalid: { text: "Choose a reason for the report.", error: true },
};

const MOD_MESSAGES: Record<string, { text: string; error?: boolean }> = {
  hidden: { text: "Media hidden from visitors and the original storage path cleared. Earlier Storage links may still work from cache." },
  revoke_pending: {
    text: "Media hidden from visitors in BeachHero. Earlier Storage links may still work while the file is at its original path. Retry from Reports.",
    error: true,
  },
  reason: { text: "Give a reason of at least 3 characters.", error: true },
  forbidden: { text: "Only moderators can hide media.", error: true },
  failed: { text: "Could not hide it. Try again.", error: true },
};

export default async function MediaPage({ params, searchParams }: Props) {
  const { id } = await params;
  const query = await searchParams;
  if (!isUuid(id)) notFound();

  const { supabase, user, isModerator } = await getViewer();
  const columns = user
    ? "id, owner_id, beach_id, captured_on, kind, caption, status, hidden_reason, deleting_at"
    : "id, beach_id, captured_on, kind, caption, status, deleting_at";
  const { data } = await supabase.from("media").select(columns).eq("id", id).maybeSingle();
  if (!data) notFound();
  const item = data as unknown as Row;

  const { data: beach } = await supabase.from("beaches").select("name").eq("id", item.beach_id).maybeSingle();
  const isOwner = Boolean(user && item.owner_id === user.id);
  const deleting = Boolean(item.deleting_at);
  let alreadyReported = false;
  if (user && !isOwner && item.status === "published") {
    const { data: mine } = await supabase
      .from("reports")
      .select("id")
      .eq("media_id", id)
      .eq("reporter_id", user.id)
      .maybeSingle();
    alreadyReported = Boolean(mine);
  }

  let shaka = null;
  if (item.status === "published" && !deleting) {
    const { data: summary, error } = await supabase
      .rpc("capture_shakas", { p_media_id: id })
      .maybeSingle<ShakaSummary>();
    if (summary || error) shaka = <CaptureShaka key={id} mediaId={id} guest={!user} summary={summary} />;
  }

  const src = `/api/media/${id}`;
  const title = item.caption ?? (item.kind === "clip" ? "Surf clip" : "Surf photo");
  const reportMsg = query.report ? REPORT_MESSAGES[query.report] : undefined;
  const modMsg = query.mod ? MOD_MESSAGES[query.mod] : undefined;
  const gallery = `/gallery?beach=${encodeURIComponent(item.beach_id)}&date=${item.captured_on}`;
  const beachName = beach?.name ?? item.beach_id;
  const preview = !deleting && (item.status !== "hidden" || isModerator) ? (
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
          <h1>Footage detail</h1>
          <p>{item.kind === "clip" ? "Published clip" : "Published photo"}</p>
        </div>
        <div className="coastal-columns">
          <section className="coastal-detail" aria-labelledby="footage-title">
            {preview}
            <div>
              <h2 id="footage-title">{title}</h2>
              <p>{beachName} · {formatDate(item.captured_on)}</p>
            </div>
            {shaka}
          </section>
          <div className="coastal-side-stack">
            <Link className="button coastal-button" href={loginPath(`/media/${id}`)} prefetch={false}>
              Sign in to download
            </Link>
            <Link className="button secondary coastal-button" href={gallery}>Back to results</Link>
            <section className="panel coastal-help coastal-report" aria-labelledby="guest-report-heading">
              <h2 id="guest-report-heading">Report</h2>
              {reportMsg ? (
                <p className={reportMsg.error ? "error" : "ok"} role="status">{reportMsg.text}</p>
              ) : null}
              <p><Link href={`/login?next=/media/${id}`}>Sign in</Link> to report this.</p>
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
        <p>{item.kind === "clip" ? "Clip" : "Photo"} · {beachName} · {formatDate(item.captured_on)}</p>
      </header>
      <div className="coastal-columns">
        <div className="coastal-detail">
          {query.error ? (
            <p className="error" role="alert">
              {query.error.slice(0, 200)}
            </p>
          ) : null}

          {deleting ? (
            <section className="panel error" role="status" aria-labelledby="deleting-heading">
              <h2 id="deleting-heading">Deletion not finished</h2>
              <p>This item is hidden from everyone while it is being deleted.</p>
              {isOwner ? (
                <form action={deleteMediaAction}>
                  <input type="hidden" name="id" value={id} />
                  <button type="submit" className="danger">
                    Finish deleting
                  </button>
                </form>
              ) : null}
            </section>
          ) : null}

          {item.status === "draft" && !deleting ? (
            <p className="notice">Not published yet. Visible to the owner and BeachHero moderators.</p>
          ) : null}
          {item.status === "hidden" ? (
            <p className="panel error" role="status">
              Hidden by a moderator{item.hidden_reason ? `: ${item.hidden_reason}` : "."}
            </p>
          ) : null}

          {preview}
          {shaka}
          <Link className="button secondary coastal-button" href={gallery}>Back to results</Link>
        </div>
        <div className="coastal-side-stack">
          {item.status === "published" && !deleting ? (
            <a className="button coastal-button" href={`${src}?download=1`}>Download {item.kind}</a>
          ) : null}

          {isOwner && item.status === "draft" && !deleting ? (
            <form action={publishFormAction} className="panel">
              <input type="hidden" name="id" value={id} />
              <button type="submit">Publish</button>
            </form>
          ) : null}

          {isOwner && !deleting ? (
            <section className="panel" aria-labelledby="owner-heading">
              <h2 id="owner-heading">Your upload</h2>
              {item.status !== "hidden" ? (
                <form className="stack" action={updateCaptionAction}>
                  <input type="hidden" name="id" value={id} />
                  <label>
                    Caption
                    <textarea name="caption" defaultValue={item.caption ?? ""} maxLength={MAX_CAPTION} />
                  </label>
                  <button type="submit" className="secondary">
                    Save caption
                  </button>
                </form>
              ) : (
                <p className="muted">Hidden items can&apos;t be edited or republished, but you can delete them.</p>
              )}
              <form action={deleteMediaAction}>
                <input type="hidden" name="id" value={id} />
                <button type="submit" className="danger">
                  Delete permanently
                </button>
              </form>
            </section>
          ) : null}

          {item.status === "published" && !isOwner ? (
            <section className="panel" aria-labelledby="report-heading">
              <h2 id="report-heading">Report</h2>
              {reportMsg ? (
                <p className={reportMsg.error ? "error" : "ok"} role="status">
                  {reportMsg.text}
                </p>
              ) : null}
              {alreadyReported ? (
                <p className="muted">You reported this. A moderator will review it.</p>
              ) : (
                <form className="stack" action={reportMediaAction}>
                  <input type="hidden" name="media_id" value={id} />
                  <label>
                    Reason
                    <select name="reason" defaultValue="" required>
                      <option value="" disabled>
                        Choose a reason
                      </option>
                      {REPORT_REASONS.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Details (optional)
                    <textarea name="details" maxLength={500} />
                  </label>
                  <button type="submit" className="secondary">
                    Send report
                  </button>
                </form>
              )}
            </section>
          ) : null}

          {isModerator ? (
            <section className="panel" aria-labelledby="mod-heading">
              <h2 id="mod-heading">Moderation</h2>
              {modMsg ? (
                <p className={modMsg.error ? "error" : "ok"} role="status">
                  {modMsg.text}
                </p>
              ) : null}
              {item.status === "published" && !deleting ? (
                <HideForm mediaId={id} back="media" />
              ) : (
                <p className="muted">Status: {deleting ? "being deleted by the owner" : item.status}</p>
              )}
            </section>
          ) : null}
        </div>
      </div>
    </CoastalShell>
  );
}
