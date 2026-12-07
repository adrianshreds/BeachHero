import { pageTitle } from "@/lib/i18n/page-title";
import { getTranslations } from "@/lib/i18n/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getViewer } from "@/lib/auth";
import { listBeaches } from "@/lib/beaches";
import { DRAFT_RETENTION_DAYS, MAX_CLIP_SECONDS, PUBLISHED_RETENTION_DAYS } from "@/lib/media/rules";
import { UploadForm } from "./upload-form";

export default async function UploadPage() {
  const t = await getTranslations();
  const { db, user } = await getViewer();
  if (!user) redirect("/login?next=/upload");
  const beaches = await listBeaches(db);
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
          <p>{t("draftExpiryNotice", { days: DRAFT_RETENTION_DAYS })} <Link href="/privacy">{t("privacy")}</Link></p>
          <p>{t("publishedExpiryNotice", { days: PUBLISHED_RETENTION_DAYS })}</p>
        </aside>
        <UploadForm beaches={beaches} />
      </div>
    </section>
  );
}

export const generateMetadata = () => pageTitle("titleUpload");
