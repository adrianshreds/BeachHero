import { ShellNav } from "@/components/shell-nav";

const RANKINGS_NAV = [
  { href: "/rankings/surfhero", label: "SurfHero (surfers)" },
  { href: "/rankings/beachhero", label: "BeachHero (photographers)" },
] as const;

export default function RankingsLayout({ children }: LayoutProps<"/rankings">) {
  return (
    <>
      <ShellNav label="Rankings" items={RANKINGS_NAV} />
      <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 sm:py-12">{children}</main>
    </>
  );
}
