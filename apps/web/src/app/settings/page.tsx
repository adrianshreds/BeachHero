import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { betterAuthRuntime } from "@/lib/better-auth/config";
import { checkSettingsProof } from "@/lib/better-auth/settings-proof";
import { authSession, currentAccount } from "@/lib/better-auth/viewer";
import { PasswordForm } from "./password-form";

type Props = { searchParams: Promise<{ password?: string }> };

export default async function SettingsPage({ searchParams }: Props) {
  const session = await authSession();
  if (!session?.user.emailVerified || !await currentAccount()) redirect("/login?next=%2Fsettings");
  const { auth } = betterAuthRuntime();
  const [accounts, verified, { password }] = await Promise.all([
    auth.api.listUserAccounts({ headers: await headers() }),
    checkSettingsProof(session.user.id, session.session.token, false),
    searchParams,
  ]);
  const enabled = accounts.some((account) => account.providerId === "credential");

  return (
    <section className="stack" aria-labelledby="settings-heading">
      <h1 id="settings-heading">Settings</h1>
      <section className="panel settings-panel" aria-labelledby="password-heading">
        <h2 id="password-heading">Password sign-in</h2>
        <p className="muted">You can keep using email links, or set a password for this account.</p>
        {enabled ? <p className="ok" role="status">{password === "enabled" ? "Password sign-in is enabled." : "Password sign-in is enabled for this account."}</p> : null}
        <PasswordForm enabled={enabled} verified={verified} />
      </section>
    </section>
  );
}
