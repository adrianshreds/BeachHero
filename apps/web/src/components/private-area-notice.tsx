import Link from "next/link";

type PrivateAreaNoticeProps = {
  area: string;
};

/**
 * Banner for provisional shells. Screens stay empty of private data until
 * later waves wire account-backed feeds.
 */
export function PrivateAreaNotice({ area }: PrivateAreaNoticeProps) {
  return (
    <aside
      aria-label="Provisional shell notice"
      className="border border-amber-300 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900"
    >
      <p>
        <strong className="font-semibold">Provisional shell.</strong> The{" "}
        {area} area is signed-in and role-gated, but these screens do not load
        private account data yet.{" "}
        <Link
          href="/settings/security"
          className="font-medium underline underline-offset-2 hover:text-amber-950"
        >
          Account &amp; security
        </Link>
      </p>
    </aside>
  );
}
