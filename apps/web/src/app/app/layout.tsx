import { AppNav } from "@/components/app-nav";
import { PrivateAreaNotice } from "@/components/private-area-notice";
import { requireRolesOrRedirect } from "@/lib/auth/guards";

export default async function SurferAppLayout({
  children,
}: LayoutProps<"/app">) {
  await requireRolesOrRedirect(["surfer", "moderator"], {
    nextPath: "/app",
  });

  return (
    <>
      <AppNav />
      <main className="mx-auto w-full max-w-5xl space-y-8 px-4 py-10 sm:px-6 sm:py-12">
        <PrivateAreaNotice area="surfer" />
        {children}
      </main>
    </>
  );
}
