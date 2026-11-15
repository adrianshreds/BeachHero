import { isValidCaptureLocalDate } from "@/lib/media/gallery";

/** Fixed local destinations only. Capture date is navigation context, never access control. */
export function publicMediaNavigation(
  beachSlug: string,
  mediaId: string,
  captureDate: unknown,
): { beachHref: string; detailHref: string; reportHref: string } {
  const beachPath = `/beaches/${encodeURIComponent(beachSlug)}`;
  const detailPath = `${beachPath}/media/${encodeURIComponent(mediaId)}`;
  const query = new URLSearchParams();
  if (isValidCaptureLocalDate(captureDate)) query.set("captureDate", captureDate);
  const suffix = query.size ? `?${query.toString()}` : "";
  const beachHref = `${beachPath}${suffix}`;
  const detailHref = `${detailPath}${suffix}`;
  query.set("report", "1");
  return { beachHref, detailHref, reportHref: `${detailPath}?${query.toString()}` };
}
