import { getTranslations } from "@/lib/i18n/server";
import { hideMediaAction } from "@/app/actions/moderation";

export async function HideForm({ mediaId, back }: { mediaId: string; back: "media" | "mod" }) {
  const t = await getTranslations();
  return (
    <form className="inline" action={hideMediaAction}>
      <input type="hidden" name="media_id" value={mediaId} />
      <input type="hidden" name="back" value={back} />
      <label>
        {t("reasonForHiding")}
        <input name="reason" minLength={3} maxLength={500} required placeholder={t("hideReasonPlaceholder")} />
      </label>
      <button type="submit" className="danger">
        {t("hideMedia")}
      </button>
    </form>
  );
}
