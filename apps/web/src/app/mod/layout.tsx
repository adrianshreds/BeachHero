import { requireRolesOrRedirect } from "@/lib/auth/guards";

export default async function ModLayout({
  children,
}: LayoutProps<"/mod">) {
  await requireRolesOrRedirect(["moderator"], { nextPath: "/mod" });

  return (
    <main className="mx-auto w-full max-w-5xl space-y-8 px-4 py-10 sm:px-6 sm:py-12">
      {children}
    </main>
  );
}
