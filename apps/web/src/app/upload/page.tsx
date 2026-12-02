import { redirect } from "next/navigation";
import { getViewer } from "@/lib/auth";
import { listBeaches } from "@/lib/beaches";
import { UploadForm } from "./upload-form";

export default async function UploadPage() {
  const { supabase, user } = await getViewer();
  if (!user) redirect("/login?next=/upload");
  const beaches = await listBeaches(supabase);
  return (
    <>
      <h1>Upload a photo or clip</h1>
      <p className="muted">Tag the beach and the day so surfers can find it.</p>
      <UploadForm beaches={beaches} />
    </>
  );
}
