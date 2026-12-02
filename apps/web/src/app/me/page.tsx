import Link from "next/link";
import { redirect } from "next/navigation";
import { deleteMediaAction, publishFormAction } from "@/app/actions/media";
import { getViewer } from "@/lib/auth";
import { formatDate } from "@/lib/beaches";

type Props = { searchParams: Promise<{ error?: string; deleted?: string }> };

type Row = {
  id: string;
  beach_id: string;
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
  const { data } = await supabase
    .from("media")
    .select("id, beach_id, captured_on, kind, caption, status, deleting_at")
    .eq("owner_id", user.id)
    .order("created_at", { ascending: false })
    .limit(200);
  const rows = (data ?? []) as Row[];

  return (
    <>
      <h1>My uploads</h1>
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
      {rows.length === 0 ? (
        <p className="muted">
          Nothing yet. <Link href="/upload">Upload your first photo or clip</Link>.
        </p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col">Beach and date</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link href={`/media/${r.id}`}>{r.caption ?? (r.kind === "clip" ? "Clip" : "Photo")}</Link>
                </td>
                <td>
                  {r.beach_id}, {formatDate(r.captured_on)}
                </td>
                <td>
                  {r.deleting_at ? (
                    <>
                      <span className="badge hidden">deletion not finished</span>
                      <form action={deleteMediaAction} style={{ display: "inline", marginLeft: 8 }}>
                        <input type="hidden" name="id" value={r.id} />
                        <button type="submit" className="danger">
                          Finish deleting
                        </button>
                      </form>
                    </>
                  ) : (
                    <span className={`badge ${r.status}`}>{r.status}</span>
                  )}
                  {r.status === "draft" && !r.deleting_at ? (
                    <form action={publishFormAction} style={{ display: "inline", marginLeft: 8 }}>
                      <input type="hidden" name="id" value={r.id} />
                      <button type="submit" className="secondary">
                        Publish
                      </button>
                    </form>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
