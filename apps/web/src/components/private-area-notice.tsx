import Link from "next/link";

type PrivateAreaNoticeProps = {
  area: string;
};

/**
 * Banner for provisional shells. Real private data requires sign-in (HERO-6);
 * these screens never fetch or render private data.
 */
export function PrivateAreaNotice({ area }: PrivateAreaNoticeProps) {
  return (
    <aside
      aria-label="Provisional shell notice"
      className="border border-amber-300 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900"
    >
      <p>
        <strong className="font-semibold">Provisional shell.</strong> The{" "}
        {area} area will show private data only after sign-in ships (HERO-6).
        Nothing here is loaded from your account.{" "}
        <Link
          href="/sign-in"
          className="font-medium underline underline-offset-2 hover:text-amber-950"
        >
          Sign in
        </Link>{" "}
        <span className="text-amber-800">
          (route becomes available once HERO-6 merges)
        </span>
      </p>
    </aside>
  );
}
