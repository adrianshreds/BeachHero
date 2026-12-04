import Link from "next/link";
import { redirect } from "next/navigation";
import { deleteMediaAction, publishFormAction } from "@/app/actions/media";
import { getViewer } from "@/lib/auth";
import { formatDate } from "@/lib/beaches";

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
};

export default async function MyUploadsPage({ searchParams }: Props) {
  const query = await searchParams;
  const { supabase, user } = await getViewer();
  if (!user) redirect("/login?next=/me");
  const { data, error } = await supabase
    .from("media")
    .select("id, beach_id, captured_on, kind, caption, status, deleting_at, beaches(name)")
    .eq("owner_id", user.id)
    .order("created_at", { ascending: false })
    .limit(200);
  const rows = (data ?? []) as unknown as Row[];

  return (
    <section className="stack" aria-labelledby="uploads-heading">
      <div className="workspace-header">
        <div className="workspace-heading">
          <h1 id="uploads-heading">My uploads</h1>
          <p className="muted">Review your published captures and manage your drafts.</p>
        </div>
        <Link className="button" href="/upload">Publish a capture</Link>
      </div>
      {query.error ? (
        <p className="error" role="alert">
          {query.error.slice(0, 200)}
        </p>
      ) : null}
      {query.deleted ? (
        <p className="ok" role="status">
          Deleted.
        </p>
      ) : null}
      {error ? (
        <p className="error" role="alert">Couldn’t load your uploads. Reload this page to try again.</p>
      ) : rows.length === 0 ? (
        <div className="panel coastal-note"><p>No uploads yet. Publish a photo or clip to see it here.</p></div>
      ) : (
        <ul className="record-list" aria-label="Your captures">
          {rows.map((r) => (
            <li key={r.id} className="panel upload-record">
              <div className="upload-record-description">
                <h2><Link href={`/media/${r.id}`}>{r.caption ?? (r.kind === "clip" ? "Surf clip" : "Surf photo")}</Link></h2>
                <p className="muted">
                  {r.beaches?.name ?? r.beach_id} · <time dateTime={r.captured_on}>{formatDate(r.captured_on)}</time>
                </p>
              </div>
              <div className="action-row">
                {r.deleting_at ? (
                  <>
                    <span className="badge hidden">Deletion not finished</span>
                    <form action={deleteMediaAction}>
                      <input type="hidden" name="id" value={r.id} />
                      <button type="submit" className="danger">Finish deleting</button>
                    </form>
                  </>
                ) : (
                  <span className={`badge ${r.status}`}>{r.status}</span>
                )}
                {r.status === "draft" && !r.deleting_at ? (
                  <form action={publishFormAction}>
                    <input type="hidden" name="id" value={r.id} />
                    <button type="submit" className="secondary">Publish</button>
                  </form>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
