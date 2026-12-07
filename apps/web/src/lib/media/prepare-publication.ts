import "server-only";
import { betterAuthRuntime } from "@/lib/better-auth/config";
import { prepareStoredMedia } from "./publication-worker";

export function preparePublication(owner: string, media: string) {
  return prepareStoredMedia(betterAuthRuntime().pool, owner, media);
}
