import assert from "node:assert/strict";
import type { BrowserStack } from "./browser-stack.mts";

// Published synthetic clips with Shakas received a chosen number of hours ago, for the homepage's
// weekly ranking. Everything goes through the app's own upload route and publication worker.
export async function weeklyClipFixtures(fx: BrowserStack) {
  const owner = await fx.account("hero9-weekly");
  const renditions = new Map<string, string>();

  return {
    async publish(beach: string, caption: string, hoursAgo: number) {
      const clip = await fx.published(owner, { kind: "clip", beach, caption, capturedOn: "2025-12-04" });
      const reaction = await fx.as(owner).rpc("set_capture_shaka", { p_media_id: clip.id, p_active: true });
      assert.equal(reaction.error, null, reaction.error?.message);
      fx.sql("update beachhero_private.shaka_reactions set reacted_at = clock_timestamp() - make_interval(hours => :'hours'::integer) where media_id = :'id' and account_id = :'user';",
        { id: clip.id, hours: String(hoursAgo), user: owner.id });
      renditions.set(clip.id, fx.sql("select object_id from beachhero_private.media_renditions where media_id = :'id';", { id: clip.id }));
      return clip.id;
    },
    /** The object id of the clip's public copy. */
    renditionPath(id: string) {
      const found = renditions.get(id);
      assert.ok(found, "Expected a published rendition for the synthetic clip");
      return found;
    },
    async beginDeletion(id: string) {
      assert.equal((await fx.as(owner).rpc("begin_media_deletion", { p_media_id: id })).error, null);
    },
    async cleanup() { await fx.cleanup(owner); },
  };
}
