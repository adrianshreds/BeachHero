"use client";

import { useLinkStatus } from "next/link";
import { useTranslations } from "@/lib/i18n/client";

export function ProfileLinkStatus() {
  const { pending } = useLinkStatus();
  const t = useTranslations();
  return pending ? <span role="status" className="muted">{t("profileLoading")}</span> : null;
}
