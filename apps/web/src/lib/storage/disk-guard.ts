import { statfs } from "node:fs/promises";

/** Share of the media filesystem that must stay free after an upload (default 20%, clamped 5-90). */
export function reservePercent(env: Record<string, string | undefined> = process.env) {
  const value = Number(env.BEACHHERO_MEDIA_RESERVE_PERCENT ?? 20);
  return Number.isFinite(value) ? Math.min(90, Math.max(5, value)) : 20;
}

export type DiskRoom = { ok: true; free: number; total: number } | { ok: false; free: number; total: number };

/**
 * Whether `incoming` more bytes still leave the reserve free on the filesystem that holds `root`.
 * It fails closed: a filesystem that cannot be measured has no room.
 */
export async function diskRoom(root: string, incoming: number, percent = reservePercent()): Promise<DiskRoom> {
  try {
    const info = await statfs(root);
    const free = Number(info.bavail) * Number(info.bsize);
    const total = Number(info.blocks) * Number(info.bsize);
    return { ok: total > 0 && free - incoming >= (total * percent) / 100, free, total };
  } catch {
    return { ok: false, free: 0, total: 0 };
  }
}
