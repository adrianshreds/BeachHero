import { pageTitle } from "@/lib/i18n/page-title";
import { getTranslations } from "@/lib/i18n/server";
import Link from "next/link";

export default async function CaptureNotFound() {
  const t = await getTranslations();
  return (
    <section className="panel account-sheet" aria-labelledby="missing-capture-heading">
      <div className="workspace-heading">
        <h1 id="missing-capture-heading">{t("captureUnavailable")}</h1>
        <p className="muted">{t("captureUnavailableHelp")}</p>
      </div>
      <Link className="button" href="/gallery">{t("findFootage")}</Link>
    </section>
  );
}

export const generateMetadata = () => pageTitle("titleNotFound");
