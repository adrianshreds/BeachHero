import { MarketingHome } from "@/components/marketing-home";
import { getActiveBeaches } from "@/data/beaches";

export default function HomePage() {
  return <MarketingHome sampleBeaches={getActiveBeaches().slice(0, 3)} />;
}
