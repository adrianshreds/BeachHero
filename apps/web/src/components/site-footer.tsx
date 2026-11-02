import Link from "next/link";

export function SiteFooter() {
  return (
    <footer className="mt-auto border-t border-zinc-200 bg-zinc-50">
      <div className="mx-auto flex max-w-5xl flex-col gap-3 px-4 py-6 text-sm text-zinc-500 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <p>
          BeachHero · provisional web MVP · sessions are self-reported, not GPS-verified
        </p>
        <p className="flex flex-wrap gap-x-4 gap-y-2">
          <Link href="/beaches" className="hover:text-zinc-800">
            Beaches
          </Link>
          <Link href="/rankings/surfhero" className="hover:text-zinc-800">
            SurfHero rankings
          </Link>
          <Link href="/rankings/beachhero" className="hover:text-zinc-800">
            BeachHero rankings
          </Link>
          <Link href="/photographers" className="hover:text-zinc-800">
            Photographers
          </Link>
          <Link href="/privacy" className="hover:text-zinc-800">
            Privacy
          </Link>
          <Link href="/sign-in" className="hover:text-zinc-800">
            Sign in
          </Link>
        </p>
      </div>
    </footer>
  );
}
