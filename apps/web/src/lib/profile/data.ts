import type { Db } from "@/lib/db/types";
import { isUuid } from "@/lib/media/rules";
import type { parseActivityCursor } from "./activity";
import { parseUsername } from "./rules";
import { avatarPath, ownAvatarPath } from "./own-avatar.ts";

export { avatarPath, ownAvatarPath };

export type ProfileCredit = { username: string; avatar_version: string | null };
export type OwnProfile = {
  username: string | null; bio: string | null; avatar_version: string | null; hidden: boolean;
  instagram: string | null;
};
export type ProfileCapture = {
  id: string;
  kind: "photo" | "clip";
  caption: string | null;
  beach: string;
  captured_on: string;
  published_at: string;
};

type PublicProfile = ProfileCredit & {
  bio: string | null;
  captures: ProfileCapture[];
  instagram: string | null;
  /** All-time Shakas: live ones plus the count archived when captures expired. A bigint, so it may arrive as text. */
  lifetime_shakas: number | string | null;
  activity_today: string | null;
  activity: unknown;
  /** Up to 3 publicly playable pins, from the same snapshot as the profile. */
  pins?: unknown;
  /** The signed-in viewer is this profile's account (same snapshot). */
  viewer_owns?: boolean | null;
  /** Every pin id of the profile, stale ones included, only for its owner. */
  owner_pins?: unknown;
};
export type ProfilePin = { id: string; beach: string; caption: string | null; captured_on: string };

const CAPTURE_DAY = /^\d{4}-\d{2}-\d{2}$/;
const PUBLICATION_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
export const PROFILE_PAGE_SIZE = 24;

export function parseCaptureCursor(value: unknown) {
  if (typeof value !== "string" || value.length > 100) return null;
  const [date, time, id, ...extra] = value.split("|");
  if (extra.length || !date || !time || !CAPTURE_DAY.test(date) || !PUBLICATION_TIME.test(time) || !isUuid(id)) return null;
  const day = new Date(date);
  if (!Number.isFinite(+day) || day.toISOString().slice(0, 10) !== date || !Number.isFinite(Date.parse(time))) return null;
  return { p_before_date: date, p_before_time: time, p_before_id: id };
}

export function profilePath(username: string, capture?: string) {
  const path = `/u/${username}`;
  return capture ? `${path}?${new URLSearchParams({ capture })}` : path;
}


export async function ownProfile(client: Db) {
  return client.rpc("own_public_profile").maybeSingle<OwnProfile>();
}

/** The viewer's own photo path for the header; null for no photo, a hidden profile or any failure. */
export async function viewerAvatarPath(client: Db) {
  try {
    const { data, error } = await ownProfile(client);
    return error ? null : ownAvatarPath(data);
  } catch {
    return null;
  }
}

export async function publicProfile(
  client: Db, username: string, cursor: ReturnType<typeof parseCaptureCursor>, capture?: string,
  activity?: ReturnType<typeof parseActivityCursor>,
) {
  return client.rpc("public_profile", {
    p_username: username, ...cursor, p_credit_capture: capture,
    p_activity_day: activity?.before ? activity.day : undefined,
    p_activity_before_time: activity?.before?.time, p_activity_before_id: activity?.before?.id,
  }).maybeSingle<PublicProfile>();
}

export async function captureProfileCredit(client: Db, id: string) {
  try {
    const { data, error } = await client.rpc("capture_profile_credit", { p_media_id: id }).maybeSingle<ProfileCredit>();
    return error || !data || parseUsername(data.username).username !== data.username ? null : data;
  } catch {
    return null;
  }
}

export function lifetimeShakas(value: PublicProfile["lifetime_shakas"]) {
  const count = typeof value === "string" ? Number(value) : value;
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : null;
}

/** Publicly playable pins from the profile snapshot. Anything malformed is left out. */
export function profilePins(value: PublicProfile["pins"]): ProfilePin[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((pin) => {
    if (!pin || typeof pin !== "object") return [];
    const { id, beach, caption, captured_on } = pin as Record<string, unknown>;
    if (!isUuid(id) || typeof beach !== "string" || typeof captured_on !== "string" || !CAPTURE_DAY.test(captured_on)) return [];
    return [{ id, beach, caption: typeof caption === "string" && caption.trim() ? caption : null, captured_on }];
  }).slice(0, 3);
}

/** The owner's pin ids from the same snapshot, so each clip shows Pin or Unpin; null for anyone else. */
export function ownerPinIds(profile: Pick<PublicProfile, "viewer_owns" | "owner_pins">): Set<string> | null {
  if (profile.viewer_owns !== true || !Array.isArray(profile.owner_pins)) return null;
  return new Set(profile.owner_pins.filter((id): id is string => isUuid(id)));
}
