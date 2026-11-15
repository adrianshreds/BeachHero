import "server-only";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { createClient } from "@/lib/supabase/server";

export type ReportRow = {
  id: string; target_table: string; target_id: string; reason: string;
  details: string | null; status: string; created_at: string; updated_at: string;
};
const fields = "id,target_table,target_id,reason,details,status,created_at,updated_at";
const unavailable = { ok: false as const, message: "The complete report set could not be loaded. No partial counts are shown." };
type ReportGroupResult = {
  target_table: string; target_table_truncated: boolean; target_id: string; report_id: string;
  report_count: number; active_count: number; distinct_reason_count: number;
  reasons: { reason: string; truncated: boolean }[];
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Must match moderation_report_groups caps. target_table is arbitrary stored
// reporter text: it is displayed (escaped by React, capped by SQL) but never
// parsed, validated as an identifier, or placed in the cursor.
const MAX_REASONS = 10, MAX_TEXT_CHARS = 200;
const chars = (value: string) => [...value].length;
function validGroup(row: unknown): row is ReportGroupResult {
  const g = row as ReportGroupResult | null;
  if (!g || typeof g.target_table !== "string" || chars(g.target_table) > MAX_TEXT_CHARS ||
      typeof g.target_table_truncated !== "boolean" ||
      typeof g.target_id !== "string" || !uuid.test(g.target_id) ||
      typeof g.report_id !== "string" || !uuid.test(g.report_id) ||
      !Number.isSafeInteger(g.report_count) || g.report_count < 1 ||
      !Number.isSafeInteger(g.active_count) || g.active_count < 0 || g.active_count > g.report_count ||
      !Array.isArray(g.reasons) || g.reasons.length < 1 || g.reasons.length > MAX_REASONS ||
      !Number.isSafeInteger(g.distinct_reason_count) || g.distinct_reason_count > g.report_count) return false;
  // Fewer than the cap means every distinct reason was returned.
  if (g.reasons.length < MAX_REASONS ? g.distinct_reason_count !== g.reasons.length
      : g.distinct_reason_count < MAX_REASONS) return false;
  return g.reasons.every(r => !!r && typeof r.reason === "string" && typeof r.truncated === "boolean" &&
    chars(r.reason) <= MAX_TEXT_CHARS);
}
export async function loadReportQueue(after = "") {
  await requireRolesOrRedirect(["moderator"],{nextPath:"/mod/reports"});
  // Opaque bounded cursor: a report UUID from the last displayed group. The
  // server resolves its immutable target; an unknown report fails closed.
  if (after && !(after.length === 36 && uuid.test(after))) return unavailable;
  try {
    const client = await createClient();
    // One JSON result avoids PostgREST row caps truncating the 21-group sentinel.
    const { data, error } = await client.rpc("moderation_report_groups", {
      p_after_report_id: after || null,
    });
    if (error || !Array.isArray(data) || data.length > 21 || !data.every(validGroup) ||
        new Set(data.map(g => g.report_id)).size !== data.length) return unavailable;
    const groups = (data as ReportGroupResult[]).slice(0,20).map(row => {
      const hidden = row.distinct_reason_count - row.reasons.length;
      // Display strings stay truthful: cut text ends with an ellipsis and
      // hidden distinct reasons are counted rather than silently dropped.
      const reasons = row.reasons.map(r => r.truncated ? `${r.reason}…` : r.reason);
      if (hidden > 0) reasons.push(`${hidden} more reason${hidden === 1 ? "" : "s"} not shown`);
      return {
        // A report belongs to exactly one target, so its anchor UUID is a
        // unique bounded key even when long table names share a 200-char prefix.
        key: row.report_id,
        targetTable: row.target_table_truncated ? `${row.target_table}…` : row.target_table,
        targetTableTruncated: row.target_table_truncated,
        targetId: row.target_id, reportId: row.report_id,
        count: row.report_count, activeCount: row.active_count,
        distinctReasonCount: row.distinct_reason_count,
        reasonsTruncated: hidden > 0 || row.reasons.some(r => r.truncated), reasons,
      };
    });
    return {ok:true as const,groups,nextCursor:data.length>20?groups[19]!.reportId:null};
  } catch { return unavailable; }
}
type DetailReport = Omit<ReportRow,"target_table"|"target_id">;
// Must match moderation_report_detail_page: 20 rows plus sentinel, exact total,
// strictly increasing complete report UUIDs after the cursor. Every field the
// page renders is shape-checked; malformed rows fail closed, never normalized.
function validDetailPage(value: unknown, after: string): value is { total_reports: number; reports: DetailReport[] } {
  const p = value as { total_reports?: unknown; reports?: unknown } | null;
  if (!p || !Number.isSafeInteger(p.total_reports) || !Array.isArray(p.reports) || p.reports.length > 21 ||
      (p.total_reports as number) < p.reports.length) return false;
  let previous = after;
  return p.reports.every((r: DetailReport | null) => {
    if (!r || typeof r.id !== "string" || !uuid.test(r.id) || r.id <= previous ||
        typeof r.reason !== "string" || typeof r.status !== "string" ||
        !(r.details === null || typeof r.details === "string") ||
        typeof r.created_at !== "string" || typeof r.updated_at !== "string") return false;
    previous = r.id; return true;
  });
}
export async function loadReportDetail(reportId:string, after = "") {
  // Only a complete UUID may become a login return path; never interpolate
  // arbitrary route input containing query, fragment or path syntax.
  const validId = reportId.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reportId);
  await requireRolesOrRedirect(["moderator"],{
    nextPath: validId ? `/mod/reports/${reportId}` : "/mod/reports",
  });
  if (after && !(after.length === 36 && uuid.test(after))) return unavailable;
  const client = await createClient();
  const {data:anchor,error} = await client.from("moderation_reports").select(fields).eq("id",reportId).maybeSingle();
  if (error || !anchor) return unavailable;
  // Stored target_table is arbitrary reporter text (may exceed 5 KB): never
  // send it back in a query. The RPC resolves the anchor's target from its UUID.
  let page: Awaited<ReturnType<typeof client.rpc>>;
  try {
    page = await client.rpc("moderation_report_detail_page",{
      p_report_id: reportId, p_after_report_id: after || null,
    });
  } catch { return unavailable; }
  if (page.error || !validDetailPage(page.data,after)) return unavailable;
  const reports = page.data.reports.slice(0,20);
  const audit = reports.length ? await client.from("moderation_actions")
    .select("id,target_id,action_type,notes,created_at,moderator_id")
    .eq("target_table","moderation_reports").in("target_id",reports.map(r=>r.id))
    .order("created_at",{ascending:false}).order("id",{ascending:false}).limit(101)
    : {data:[],error:null};
  const media = anchor.target_table === "media_assets" ? await client.from("media_assets")
    .select("id,photographer_id,beach_id,surf_drop_id,media_type,status,moderation_status,visibility,capture_taken_at,capture_local_date,uploaded_at,declared_byte_size,content_type")
    .eq("id",anchor.target_id).maybeSingle() : {data:null,error:null};
  // Only existing public delivery; no new private moderator byte authority.
  let previewState: "public" | "not_public" | "check_failed" = "check_failed";
  if (!media.error && media.data) {
    try {
      const eligible = await client.rpc("public_media_eligible",{p_media_id:anchor.target_id});
      if (!eligible.error) {
        if (eligible.data === true) previewState = "public";
        else if (eligible.data === false) previewState = "not_public";
      }
    } catch {
      // A failed check is not evidence that footage is private or removed.
      // Keep the preview withheld and let the moderator explicitly retry.
    }
  }
  return {ok:true as const,targetTable:anchor.target_table as string,targetId:anchor.target_id as string,
    reports,totalReports:page.data.total_reports,nextCursor:page.data.reports.length>20?reports[reports.length-1]!.id:null,
    actions:audit.error?null:(audit.data??[]).slice(0,100),auditTruncated:(audit.data?.length??0)>100,
    media:media.error?null:media.data,previewState};
}
