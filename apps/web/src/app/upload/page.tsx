import { getTranslations } from "@/lib/i18n/server";
import { redirect } from "next/navigation";
import { getViewer } from "@/lib/auth";
import { listBeaches } from "@/lib/beaches";
import { MAX_CLIP_SECONDS } from "@/lib/media/rules";
import { UploadForm } from "./upload-form";

export default async function UploadPage() {
  const t = await getTranslations();
  const { supabase, user } = await getViewer();
  if (!user) redirect("/login?next=/upload");
  const beaches = await listBeaches(supabase);
  return (
    <section className="stack" aria-labelledby="publish-heading">
      <div className="workspace-heading">
        <h1 id="publish-heading">{t("publishCapture")}</h1>
        <p className="muted">{t("publishingHelp")}</p>
      </div>
      <div className="publish-layout">
        <aside className="panel coastal-note" aria-labelledby="upload-guide">
          <h2 id="upload-guide">{t("uploadGuide")}</h2>
          <p>{t("uploadLimits", { seconds: MAX_CLIP_SECONDS })}</p>
          <p>{t("publishedVisibility")}</p>
        </aside>
        <UploadForm beaches={beaches} />
      </div>
    </section>
  );
}
