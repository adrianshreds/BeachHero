import type { Metadata } from "next";
import { MarketingHome } from "@/components/marketing-home";
import { getActiveBeaches } from "@/data/beaches";

export const metadata: Metadata = { title: { absolute: "BeachHero" } };

export default function HomePage() {
  return <MarketingHome sampleBeaches={getActiveBeaches().slice(0, 3)} />;
}
