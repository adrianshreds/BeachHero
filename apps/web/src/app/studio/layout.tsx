import { PrivateAreaNotice } from "@/components/private-area-notice";
import { StudioNav } from "@/components/studio-nav";

export default function StudioLayout({ children }: LayoutProps<"/studio">) {
  return (
    <>
      <StudioNav />
      <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 sm:py-12 space-y-8">
        <PrivateAreaNotice area="photographer studio" />
        {children}
      </main>
    </>
  );
}
