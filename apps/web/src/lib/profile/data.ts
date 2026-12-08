import type { Db } from "@/lib/db/types";
import { isUuid } from "@/lib/media/rules";
import { parseUsername } from "./rules";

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

export function avatarPath(username: string, version: string) {
  return `/api/profile/avatar/${username}?v=${version}`;
}

export async function ownProfile(client: Db) {
  return client.rpc("own_public_profile").maybeSingle<OwnProfile>();
}

export async function publicProfile(
  client: Db, username: string, cursor: ReturnType<typeof parseCaptureCursor>, capture?: string,
) {
  return client.rpc("public_profile", { p_username: username, ...cursor, p_credit_capture: capture }).maybeSingle<PublicProfile>();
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

/** Publicly playable pins. A failed read shows no pins rather than an error on the whole profile. */
export async function profilePins(client: Db, username: string): Promise<ProfilePin[]> {
  try {
    const { data, error } = await client.rpc<ProfilePin[]>("profile_pins", { p_username: username });
    return !error && Array.isArray(data) ? data.filter((pin) => isUuid(pin.id)).slice(0, 3) : [];
  } catch {
    return [];
  }
}

/** The signed-in owner's pinned ids, so each clip shows Pin or Unpin. */
export async function ownPinIds(client: Db): Promise<Set<string> | null> {
  try {
    const { data, error } = await client.rpc<{ media_id: string }[]>("own_clip_pins");
    return !error && Array.isArray(data) ? new Set(data.map((row) => row.media_id)) : null;
  } catch {
    return null;
  }
}
