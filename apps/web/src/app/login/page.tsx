import { pageTitle } from "@/lib/i18n/page-title";
import { getTranslations } from "@/lib/i18n/server";
import { redirect } from "next/navigation";
import { getViewer } from "@/lib/auth";
import { authReturnPath } from "@/lib/auth-links";
import { codeProgress } from "@/lib/better-auth/sign-in-code";
import { LoadAlert } from "./load-alert";
import { LoginForms } from "./login-forms";

type Props = { searchParams: Promise<{ next?: string; error?: string }> };

export default async function LoginPage({ searchParams }: Props) {
  const t = await getTranslations();
  const params = await searchParams;
  const next = authReturnPath(params.next);
  const { user } = await getViewer();
  if (user) redirect(next);
  // Whether to show the code step comes from this browser's own cookie, never from a code row or an address.
  const { awaiting, waitSeconds } = await codeProgress("sign-in");
  return (
    <section className="panel account-sheet" aria-labelledby="login-heading">
      <div className="workspace-heading">
        <h1 id="login-heading">{t("continueHeading")}</h1>
        <p className="muted">{t("loginHelp")}</p>
      </div>
      {params.error === "link" || params.error === "browser" ? (
        <LoadAlert>{t(params.error === "browser" ? "linkOtherBrowser" : "expiredLink")}</LoadAlert>
      ) : null}
      <LoginForms next={next} awaitingCode={awaiting} waitSeconds={waitSeconds} />
    </section>
  );
}

export const generateMetadata = () => pageTitle("titleSignIn");
