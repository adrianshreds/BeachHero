import Link from "next/link";
import { getTranslations } from "@/lib/i18n/server";

export default async function ProfileNotFound() {
  const t = await getTranslations();
  return (
    <section className="panel account-sheet" aria-labelledby="profile-not-found">
      <div className="workspace-heading">
        <h1 id="profile-not-found">{t("profileUnavailable")}</h1>
        <p className="muted">{t("profileUnavailableHelp")}</p>
      </div>
      <Link className="button" href="/gallery">{t("findFootage")}</Link>
    </section>
  );
}
