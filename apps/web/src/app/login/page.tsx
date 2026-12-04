import { redirect } from "next/navigation";
import { getViewer } from "@/lib/auth";
import { authReturnPath } from "@/lib/auth-links";
import { LoginForms } from "./login-forms";

type Props = { searchParams: Promise<{ next?: string; error?: string }> };

export default async function LoginPage({ searchParams }: Props) {
  const params = await searchParams;
  const next = authReturnPath(params.next);
  const { user } = await getViewer();
  if (user) redirect(next);
  return (
    <>
      <h1>Continue with BeachHero</h1>
      <p className="muted">Use one account to download or publish captures. A sign-in link also creates an account if you&apos;re new.</p>
      {params.error === "link" ? (
        <p className="error" role="alert">
          This sign-in link is expired or invalid. Request a new link and open it in this browser.
        </p>
      ) : null}
      <LoginForms next={next} />
    </>
  );
}
