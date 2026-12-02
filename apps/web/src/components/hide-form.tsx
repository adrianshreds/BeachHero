import { hideMediaAction } from "@/app/actions/moderation";

export function HideForm({ mediaId, back }: { mediaId: string; back: "media" | "mod" }) {
  return (
    <form className="inline" action={hideMediaAction}>
      <input type="hidden" name="media_id" value={mediaId} />
      <input type="hidden" name="back" value={back} />
      <label>
        Reason for hiding
        <input name="reason" minLength={3} maxLength={500} required placeholder="Visible to the moderation log" />
      </label>
      <button type="submit" className="danger">
        Hide media
      </button>
    </form>
  );
}
