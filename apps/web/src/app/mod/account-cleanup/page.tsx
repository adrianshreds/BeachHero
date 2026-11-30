import type { Metadata } from "next";
import { AccountCleanupForm } from "@/components/mod/account-cleanup-form";
import { PageHeader } from "@/components/page-header";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { dueAccountCleanups } from "@/lib/media/owner-deletion-storage";

export const metadata: Metadata = { title: "Deleted account cleanup" };

export default async function AccountCleanupPage() {
  // The page reads with the service role, so it does not rely on the layout's gate.
  await requireRolesOrRedirect(["moderator"], { nextPath: "/mod/account-cleanup" });
  const due = await dueAccountCleanups();
  return (
    <>
      <PageHeader
        eyebrow="Moderators"
        title="Deleted accounts"
        description="Finish removing the stored files of accounts that were deleted."
      />
      <p className="text-sm leading-6 text-zinc-700">
        {!due
          ? "We could not check whether deleted accounts still have files to remove."
          : due.length > 0
            ? "Some deleted accounts have stored files to remove, or a final check that is due. Running it again is safe."
            : "Nothing is due right now."}
      </p>
      {due?.length === 0 ? null : <AccountCleanupForm />}
    </>
  );
}
