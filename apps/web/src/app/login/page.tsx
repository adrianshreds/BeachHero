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
      <h1>Photographer sign in</h1>
      <p className="muted">Sign in to upload and publish. Looking for your photos? You don&apos;t need an account.</p>
      {params.error === "link" ? (
        <p className="error" role="alert">
          This sign-in link is expired or invalid. Request a new link and open it in this browser.
        </p>
      ) : null}
      <LoginForms next={next} />
    </>
  );
}
