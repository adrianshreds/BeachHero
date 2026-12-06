import { getTranslations } from "@/lib/i18n/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { betterAuthRuntime } from "@/lib/better-auth/config";
import { checkSettingsProof } from "@/lib/better-auth/settings-proof";
import { authSession, currentAccount } from "@/lib/better-auth/viewer";
import { ownProfile } from "@/lib/profile/data";
import { createClient } from "@/lib/supabase/server";
import { ProfileEditor } from "./profile-editor";
import { PasswordForm } from "./password-form";

type Props = { searchParams: Promise<{ password?: string }> };

export default async function SettingsPage({ searchParams }: Props) {
  const t = await getTranslations();
  const session = await authSession();
  if (!session?.user.emailVerified || !await currentAccount()) redirect("/login?next=%2Fsettings");
  const { auth } = betterAuthRuntime();
  const [accounts, verified, { password }, profile] = await Promise.all([
    auth.api.listUserAccounts({ headers: await headers() }),
    checkSettingsProof(session.user.id, session.session.token, false),
    searchParams,
    createClient().then(ownProfile),
  ]);
  const enabled = accounts.some((account) => account.providerId === "credential");

  return (
    <section className="stack" aria-labelledby="settings-heading">
      <h1 id="settings-heading">{t("settings")}</h1>
      <section className="panel settings-panel" aria-labelledby="public-profile-heading">
        <h2 id="public-profile-heading">{t("publicProfile")}</h2>
        {profile.data && !profile.error ? <ProfileEditor initial={profile.data} />
          : <p className="error" role="alert">{t("profileLoadOwnFailed")}</p>}
      </section>
      <section className="panel settings-panel" aria-labelledby="password-heading">
        <h2 id="password-heading">{t("settingsPassword")}</h2>
        <p className="muted">{t("settingsHelp")}</p>
        {enabled ? <p className="ok" role="status">{password === "enabled" ? t("passwordEnabled") : t("passwordEnabledAccount")}</p> : null}
        <PasswordForm enabled={enabled} verified={verified} />
      </section>
    </section>
  );
}
