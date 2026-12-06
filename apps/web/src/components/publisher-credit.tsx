import Link from "next/link";
import { getTranslations } from "@/lib/i18n/server";
import { profilePath, type ProfileCredit } from "@/lib/profile/data";
import { ProfileAvatar } from "./profile-avatar";
import { ProfileLinkStatus } from "./profile-link-status";

export async function PublisherCredit({ credit, captureId }: { credit: ProfileCredit; captureId: string }) {
  const t = await getTranslations();
  return (
    <Link className="publisher-credit" href={profilePath(credit.username, captureId)} prefetch={false}>
      <ProfileAvatar username={credit.username} version={credit.avatar_version} />
      {t("profileCredit", { username: credit.username })} <ProfileLinkStatus />
    </Link>
  );
}
