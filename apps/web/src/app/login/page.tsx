import { pageTitle } from "@/lib/i18n/page-title";
import { getTranslations } from "@/lib/i18n/server";
import { redirect } from "next/navigation";
import { getViewer } from "@/lib/auth";
import { authReturnPath } from "@/lib/auth-links";
import { codeProgress } from "@/lib/better-auth/sign-in-code";
import { LoginForms } from "./login-forms";
import styles from "./login.module.css";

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
    <section className={styles.stage} aria-labelledby="login-heading">
      <div className={`panel ${styles.card}`}>
        <div className={`workspace-heading ${styles.heading}`}>
          <div className={styles.mark}>
            {/* eslint-disable-next-line @next/next/no-img-element -- local approved BeachHero artwork at a fixed size */}
            <img src="/coastal/beachhero-wave-b.png" width={44} height={48} alt="" />
          </div>
          <h1 id="login-heading">{t("continueHeading")}</h1>
          <p className="muted">{t("loginHelp")}</p>
        </div>
        <LoginForms next={next} awaitingCode={awaiting} waitSeconds={waitSeconds}
          showGooglePreview={process.env.BEACHHERO_DEPLOYMENT === "local"}
          refused={params.error === "browser" || params.error === "link" ? params.error : undefined} />
      </div>
    </section>
  );
}

export const generateMetadata = () => pageTitle("titleSignIn");
