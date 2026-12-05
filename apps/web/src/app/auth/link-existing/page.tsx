import { getTranslations } from "@/lib/i18n/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { proofSignature } from "@/lib/better-auth/config";
import { LEGACY_INTENT_COOKIE } from "@/lib/better-auth/legacy-link";
import { authSession } from "@/lib/better-auth/viewer";
import { VerifyLegacyForm } from "./verify-form";

export default async function LinkExistingPage({ searchParams }: {
  searchParams: Promise<{ error?: string }>;
}) {
  const t = await getTranslations();
  const session = await authSession();
  const store = await cookies();
  if (!session?.user.emailVerified || store.get(LEGACY_INTENT_COOKIE)?.value !==
      proofSignature("legacy-intent", session.user.id, session.session.token)) redirect("/");

  const { error } = await searchParams;
  return (
    <section className="panel account-sheet" aria-labelledby="link-account-heading">
      <div className="workspace-heading">
        <h1 id="link-account-heading">{t("linkAccountHeading")}</h1>
        <p className="muted">{t("linkAccountHelp")}</p>
      </div>
      {error ? <p className="error" role="alert">{t("linkAccountFailed")}</p> : null}
      <VerifyLegacyForm />
    </section>
  );
}
