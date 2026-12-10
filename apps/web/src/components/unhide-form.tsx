import { getTranslations } from "@/lib/i18n/server";
import { unhideMediaAction } from "@/app/actions/moderation";

/** One tap, no confirmation: an unhide is reversible. `label` names the capture for screen readers. */
export async function UnhideForm({ mediaId, label }: { mediaId: string; label: string }) {
  const t = await getTranslations();
  return (
    <form className="inline" action={unhideMediaAction}>
      <input type="hidden" name="media_id" value={mediaId} />
      <input type="hidden" name="back" value="media" />
      <button type="submit" aria-label={t("unhideItem", { item: label })}>
        {t("unhide")}
      </button>
    </form>
  );
}
