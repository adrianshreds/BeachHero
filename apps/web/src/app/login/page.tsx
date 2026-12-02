import { redirect } from "next/navigation";
import { getViewer } from "@/lib/auth";
import { safeNextPath } from "@/lib/media/rules";
import { LoginForms } from "./login-forms";

type Props = { searchParams: Promise<{ next?: string; error?: string }> };

export default async function LoginPage({ searchParams }: Props) {
  const params = await searchParams;
  const next = safeNextPath(params.next);
  const { user } = await getViewer();
  if (user) redirect(next === "/" ? "/upload" : next);
  return (
    <>
      <h1>Photographer sign in</h1>
      <p className="muted">Sign in to upload and publish. Looking for your photos? You don&apos;t need an account.</p>
      {params.error === "link" ? (
        <p className="error" role="alert">
          That sign-in link did not work. Try signing in again.
        </p>
      ) : null}
      <LoginForms next={next} />
    </>
  );
}
