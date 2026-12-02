import Link from "next/link";
import { redirect } from "next/navigation";
import { dismissReportAction } from "@/app/actions/moderation";
import { HideForm } from "@/components/hide-form";
import { getViewer } from "@/lib/auth";

type Props = { searchParams: Promise<{ mod?: string }> };

type ReportRow = {
  id: string;
  media_id: string;
  reason: string;
  details: string | null;
  created_at: string;
  media: { status: string; kind: string; caption: string | null } | null;
};

type ActionRow = { id: number; media_id: string | null; action: string; reason: string | null; created_at: string };

const MESSAGES: Record<string, { text: string; error?: boolean }> = {
  hidden: { text: "Media hidden and its open reports closed." },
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
      <>
        <h1>Reports</h1>
        <p className="error" role="alert">
          Only moderators can review reports.
        </p>
      </>
    );
  }

  const [{ data: reports }, { data: actions }] = await Promise.all([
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
  ]);
  const open = (reports ?? []) as unknown as ReportRow[];
  const log = (actions ?? []) as ActionRow[];
  const msg = query.mod ? MESSAGES[query.mod] : undefined;

  return (
    <>
      <h1>Open reports</h1>
      {msg ? (
        <p className={msg.error ? "error" : "ok"} role="status">
          {msg.text}
        </p>
      ) : null}
      {open.length === 0 ? (
        <p className="muted">No open reports.</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0 }}>
          {open.map((r) => (
            <li key={r.id} className="panel">
              <p>
                <Link href={`/media/${r.media_id}`}>
                  {r.media?.caption ?? (r.media?.kind === "clip" ? "Clip" : "Photo")}
                </Link>{" "}
                <span className="badge">{r.media?.status ?? "unknown"}</span>
              </p>
              <p>
                <strong>{r.reason}</strong>
                {r.details ? `: ${r.details}` : ""}{" "}
                <span className="muted">({new Date(r.created_at).toLocaleString("en-US")})</span>
              </p>
              {r.media?.status === "published" ? <HideForm mediaId={r.media_id} back="mod" /> : null}
              <form action={dismissReportAction} style={{ marginTop: 8 }}>
                <input type="hidden" name="report_id" value={r.id} />
                <button type="submit" className="secondary">
                  Dismiss report
                </button>
              </form>
            </li>
          ))}
        </ul>
      )}

      <h2>Recent moderation log</h2>
      {log.length === 0 ? (
        <p className="muted">No actions yet.</p>
      ) : (
        <table>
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
    </>
  );
}
