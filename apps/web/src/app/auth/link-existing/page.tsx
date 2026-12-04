import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { proofSignature } from "@/lib/better-auth/config";
import { LEGACY_INTENT_COOKIE } from "@/lib/better-auth/legacy-link";
import { authSession } from "@/lib/better-auth/viewer";
import { VerifyLegacyForm } from "./verify-form";

export default async function LinkExistingPage({ searchParams }: {
  searchParams: Promise<{ error?: string }>;
}) {
  const session = await authSession();
  const store = await cookies();
  if (!session?.user.emailVerified || store.get(LEGACY_INTENT_COOKIE)?.value !==
      proofSignature("legacy-intent", session.user.id, session.session.token)) redirect("/");

  const { error } = await searchParams;
  return (
    <section className="panel account-sheet" aria-labelledby="link-account-heading">
      <div className="workspace-heading">
        <h1 id="link-account-heading">Link your existing BeachHero account</h1>
        <p className="muted">Confirm your existing account by email to keep your uploads and permissions.</p>
      </div>
      {error ? <p className="error" role="alert">We couldn’t link those accounts. Request a new link or contact BeachHero if you already have two accounts.</p> : null}
      <VerifyLegacyForm />
    </section>
  );
}
