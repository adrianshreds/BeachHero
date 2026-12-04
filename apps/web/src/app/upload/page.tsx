import { redirect } from "next/navigation";
import { getViewer } from "@/lib/auth";
import { listBeaches } from "@/lib/beaches";
import { MAX_CLIP_SECONDS } from "@/lib/media/rules";
import { UploadForm } from "./upload-form";

export default async function UploadPage() {
  const { supabase, user } = await getViewer();
  if (!user) redirect("/login?next=/upload");
  const beaches = await listBeaches(supabase);
  return (
    <section className="stack" aria-labelledby="publish-heading">
      <div className="workspace-heading">
        <h1 id="publish-heading">Publish a capture</h1>
        <p className="muted">Add the beach and capture date so surfers can find your photo or clip.</p>
      </div>
      <div className="publish-layout">
        <aside className="panel coastal-note" aria-labelledby="upload-guide">
          <h2 id="upload-guide">Before you publish</h2>
          <p>Choose a file up to 50 MB. Clips can be up to {MAX_CLIP_SECONDS} seconds.</p>
          <p>Anyone can view a published capture.</p>
        </aside>
        <UploadForm beaches={beaches} />
      </div>
    </section>
  );
}
