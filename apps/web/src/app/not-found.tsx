import { pageTitle } from "@/lib/i18n/page-title";
import { getTranslations } from "@/lib/i18n/server";
import Link from "next/link";

export default async function NotFound() {
  const t = await getTranslations();
  return (
    <section className="panel account-sheet" aria-labelledby="missing-heading">
      <div className="workspace-heading">
        <h1 id="missing-heading">{t("pageNotFound")}</h1>
        <p className="muted">{t("pageNotFoundHelp")}</p>
      </div>
      <Link className="button" href="/">{t("backHome")}</Link>
    </section>
  );
}

export const generateMetadata = () => pageTitle("titleNotFound");
