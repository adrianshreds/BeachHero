import { redirect } from "next/navigation";
import { getViewer } from "@/lib/auth";
import { PasswordForm } from "./password-form";

type Props = { searchParams: Promise<{ password?: string }> };

export default async function SettingsPage({ searchParams }: Props) {
  const { supabase, user } = await getViewer();
  if (!user) redirect("/login?next=%2Fsettings");
  const { data: enabled, error } = await supabase.rpc("password_login_enabled");
  const { password } = await searchParams;
  return (
    <>
      <h1>Settings</h1>
      <h2>Password sign-in</h2>
      <p className="muted">Email links always work. You can also set a password for this account.</p>
      {error ? (
        <p className="error" role="alert">Could not load password settings. Reload to try again.</p>
      ) : (
        <>
          {enabled && password === "enabled" ? <p className="ok" role="status">Password sign-in is enabled.</p> : null}
          <PasswordForm enabled={enabled === true} />
        </>
      )}
    </>
  );
}
