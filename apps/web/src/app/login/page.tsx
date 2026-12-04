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
    <section className="panel account-sheet" aria-labelledby="login-heading">
      <div className="workspace-heading">
        <h1 id="login-heading">Continue with BeachHero</h1>
        <p className="muted">Use an email link to sign in or create an account. One account lets you download and publish captures.</p>
      </div>
      {params.error === "link" ? (
        <p className="error" role="alert">
          This sign-in link is expired or invalid. Request a new link and open it in this browser.
        </p>
      ) : null}
      <LoginForms next={next} />
    </section>
  );
}
