import "server-only";
import { proofSignature } from "@/lib/better-auth/config";
import { currentAccount } from "@/lib/better-auth/viewer";
import { createClient } from "@/lib/db/server";
import { ownProfile } from "./data";
import { ownAvatarPath } from "./own-avatar";
import { NO_AVATAR, OWN_AVATAR_HEADER, VIEWER_HEADER } from "./own-avatar-signal";

/** An opaque, stable tag for one signed-in account: the header and the write responses name the same viewer. */
export function viewerTag(accountId: string) {
  return proofSignature("account-avatar-viewer", accountId).slice(0, 22);
}

/** The request viewer's own photo address read after a write: null for none or hidden, undefined when unknown. */
export async function readOwnAvatar(): Promise<string | null | undefined> {
  try {
    const { data, error } = await ownProfile(await createClient());
    return error || !data ? undefined : ownAvatarPath(data);
  } catch {
    return undefined;
  }
}

/**
 * Headers for a successful profile write that tell this document's Account button the viewer's current photo
 * address. Nothing is sent when the address is unknown (`undefined`) or there is no signed-in account.
 */
export async function ownAvatarHeaders(avatar: string | null | undefined): Promise<Record<string, string>> {
  if (avatar === undefined) return {};
  try {
    const account = await currentAccount();
    return account ? { [VIEWER_HEADER]: viewerTag(account.id), [OWN_AVATAR_HEADER]: avatar ?? NO_AVATAR } : {};
  } catch {
    return {};
  }
}
