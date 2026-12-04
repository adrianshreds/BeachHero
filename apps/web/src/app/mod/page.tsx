import Link from "next/link";
import { redirect } from "next/navigation";
import { dismissReportAction, retryRevokeLinksAction } from "@/app/actions/moderation";
import { HideForm } from "@/components/hide-form";
import { getViewer } from "@/lib/auth";
import { REPORT_REASONS } from "@/lib/media/rules";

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
const HIDE_CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const MESSAGES: Record<string, { text: string; error?: boolean }> = {
  hidden: { text: "Media hidden from visitors, open reports closed, and the original storage path cleared. Earlier Storage links may still work from cache." },
  revoked: { text: "Original storage path cleared. Earlier Storage links may still work from cache." },
  revoke_pending: {
    text: "Media hidden from visitors in BeachHero. Earlier Storage links may still work while the file is at its original path. Use Finish file move below to retry.",
    error: true,
  },
  dismissed: { text: "Report dismissed. The media stays public." },
  reason: { text: "Give a reason of at least 3 characters.", error: true },
  forbidden: { text: "Only moderators can do that.", error: true },
  failed: { text: "That didn't work. Try again.", error: true },
};

export default async function ModerationPage({ searchParams }: Props) {
  const query = await searchParams;
  const { supabase, user, isModerator } = await getViewer();
  if (!user) redirect("/login?next=/mod");
  if (!isModerator) {
    return (
      <section className="stack" aria-labelledby="reports-heading">
        <h1 id="reports-heading">Reports</h1>
        <p className="error" role="alert">
          Only moderators can review reports.
        </p>
      </section>
    );
  }

  const before = typeof query.before === "string" ? query.before : "";
  // Keep Postgres's fractional seconds intact for the next comparison.
  const cursor = before.match(HIDE_CURSOR);
  const validCursor = cursor && Number.isFinite(Date.parse(cursor[1])) ? cursor : null;
  const [{ data: reports, error: reportsError }, { data: actions, error: actionsError }, { data: pendingHides, error: pendingError }] = await Promise.all([
    supabase
      .from("reports")
      .select("id, media_id, reason, details, created_at, media(status, kind, caption)")
      .eq("status", "open")
      .order("created_at", { ascending: true })
      .limit(100),
    supabase
      .from("moderation_actions")
      .select("id, media_id, action, reason, created_at")
      .order("created_at", { ascending: false })
      .limit(20),
    supabase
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
  const msg = typeof query.mod === "string" ? MESSAGES[query.mod] : undefined;

  return (
    <div className="stack">
      <section className="workspace-section" aria-labelledby="open-reports">
        <h1 id="open-reports">Open reports</h1>
        {msg ? (
          <p className={msg.error ? "error" : "ok"} role="status">
            {msg.text}
          </p>
        ) : null}
        {reportsError ? (
          <p className="error" role="alert">Couldn’t load open reports. Reload this page to try again.</p>
        ) : open.length === 0 ? (
          <p className="panel coastal-note">No open reports.</p>
        ) : (
          <ul className="record-list">
            {open.map((r) => (
              <li key={r.id} className="panel">
                <p>
                  <Link href={`/media/${r.media_id}`}>
                    {r.media?.caption ?? (r.media?.kind === "clip" ? "Clip" : "Photo")}
                  </Link>{" "}
                  <span className="badge">{r.media?.status ?? "unknown"}</span>
                </p>
                <p>
                  <strong>{REPORT_REASONS.find(({ value }) => value === r.reason)?.label ?? r.reason}</strong>
                  {r.details ? `: ${r.details}` : ""}{" "}
                  <span className="muted">({new Date(r.created_at).toLocaleString("en-US")})</span>
                </p>
                {r.media?.status === "published" ? <HideForm mediaId={r.media_id} back="mod" /> : null}
                <form action={dismissReportAction}>
                  <input type="hidden" name="report_id" value={r.id} />
                  <button type="submit" className="secondary">
                    Dismiss report
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="workspace-section" aria-labelledby="unfinished-hides">
        <h2 id="unfinished-hides">Hides not finished</h2>
        {pendingError ? (
          <p className="error" role="alert">Couldn’t load unfinished hides. Reload this page to try again.</p>
        ) : unrevoked.length === 0 ? (
          <p className="muted">{validCursor ? "No older unfinished hides." : "No unfinished hides."}</p>
        ) : (
          <>
            <p className="muted">Visitors can no longer view these items in BeachHero. Earlier Storage links may still work, including from cache after the file moves.</p>
            <ul className="record-list">
              {unrevoked.map((m) => (
                <li key={m.id} className="panel">
                  <Link href={`/media/${m.id}`}>{m.caption ?? (m.kind === "clip" ? "Clip" : "Photo")}</Link>
                  <form action={retryRevokeLinksAction}>
                    <input type="hidden" name="media_id" value={m.id} />
                    {validCursor ? <input type="hidden" name="before" value={before} /> : null}
                    <button type="submit">Finish file move</button>
                  </form>
                </li>
              ))}
            </ul>
          </>
        )}
        {validCursor || older ? (
          <nav aria-label="Unfinished hides pages" className="action-row">
            {validCursor ? <Link href="/mod#unfinished-hides">Newest unfinished hides</Link> : null}
            {older ? <Link href={older}>Older unfinished hides</Link> : null}
          </nav>
        ) : null}
      </section>

      <section className="workspace-section" aria-labelledby="moderation-log">
        <h2 id="moderation-log">Recent moderation log</h2>
        {actionsError ? (
          <p className="error" role="alert">Couldn’t load the moderation log. Reload this page to try again.</p>
        ) : log.length === 0 ? (
          <p className="panel">No actions yet.</p>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Action</th>
                <th scope="col">Reason</th>
              </tr>
            </thead>
            <tbody>
              {log.map((a) => (
                <tr key={a.id}>
                  <td>{new Date(a.created_at).toLocaleString("en-US")}</td>
                  <td>
                    {a.action}
                    {a.media_id ? (
                      <>
                        {" "}
                        <Link href={`/media/${a.media_id}`}>item</Link>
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
