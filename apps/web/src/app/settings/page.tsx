import { pageTitle } from "@/lib/i18n/page-title";
import { getTranslations } from "@/lib/i18n/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { betterAuthRuntime } from "@/lib/better-auth/config";
import { checkSettingsProof } from "@/lib/better-auth/settings-proof";
import { codeProgress } from "@/lib/better-auth/sign-in-code";
import { authSession, currentAccount } from "@/lib/better-auth/viewer";
import { ownProfile } from "@/lib/profile/data";
import { createClient } from "@/lib/db/server";
import { ProfileEditor } from "./profile-editor";
import { PasswordForm } from "./password-form";

type Props = { searchParams: Promise<{ password?: string; email?: string }> };

export default async function SettingsPage({ searchParams }: Props) {
  const t = await getTranslations();
  const session = await authSession();
  if (!session?.user.emailVerified || !await currentAccount()) redirect("/login?next=%2Fsettings");
  const { auth } = betterAuthRuntime();
  const [accounts, verified, { password, email: confirmation }, profile] = await Promise.all([
    auth.api.listUserAccounts({ headers: await headers() }),
    checkSettingsProof(session.user.id, session.session.token, false),
    searchParams,
    createClient().then(ownProfile),
  ]);
  const { awaiting, waitSeconds } = verified ? { awaiting: false, waitSeconds: 0 } : await codeProgress("settings");
  const enabled = accounts.some((account) => account.providerId === "credential");

  return (
    <section className="stack" aria-labelledby="settings-heading">
      <div className="settings-heading">
        <p className="eyebrow">{t("account")}</p>
        <h1 id="settings-heading">{t("settings")}</h1>
      </div>
      {profile.data && !profile.error ? <ProfileEditor initial={profile.data} />
        : <section className="panel settings-panel"><p className="error" role="alert">{t("profileLoadOwnFailed")}</p></section>}
      <section className="panel settings-panel" aria-labelledby="password-heading">
        <h2 id="password-heading">{t("settingsPassword")}</h2>
        <p className="muted">{t("settingsHelp")}</p>
        {enabled ? <p className="ok" role="status">{password === "enabled" ? t("passwordEnabled") : t("passwordEnabledAccount")}</p> : null}
        <PasswordForm enabled={enabled} verified={verified} awaitingCode={awaiting} waitSeconds={waitSeconds}
          confirmed={verified && confirmation === "confirmed"} />
      </section>
    </section>
  );
}

export const generateMetadata = () => pageTitle("titleSettings");
