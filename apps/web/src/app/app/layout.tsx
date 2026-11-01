import { AppNav } from "@/components/app-nav";
import { PrivateAreaNotice } from "@/components/private-area-notice";

export default function SurferAppLayout({ children }: LayoutProps<"/app">) {
  return (
    <>
      <AppNav />
      <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 sm:py-12 space-y-8">
        <PrivateAreaNotice area="surfer" />
        {children}
      </main>
    </>
  );
}
