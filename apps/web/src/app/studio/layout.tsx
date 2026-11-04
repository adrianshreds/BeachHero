import { StudioNav } from "@/components/studio-nav";
import { requireRolesOrRedirect } from "@/lib/auth/guards";

export default async function StudioLayout({
  children,
}: LayoutProps<"/studio">) {
  await requireRolesOrRedirect(["photographer", "moderator"], {
    nextPath: "/studio",
  });

  return (
    <>
      <StudioNav />
      <main className="mx-auto w-full max-w-5xl space-y-8 px-4 py-10 sm:px-6 sm:py-12">
        {children}
      </main>
    </>
  );
}
