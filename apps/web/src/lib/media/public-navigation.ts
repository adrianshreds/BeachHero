import { isValidCaptureLocalDate } from "@/lib/media/gallery";

/** Public gallery page size. The beach page asks for one extra row to know whether a next page exists. */
export const PUBLIC_GALLERY_PAGE_SIZE = 24;
/** Keeps offsets well inside the gallery's bounded range query. */
export const PUBLIC_GALLERY_MAX_PAGE = 500;

/** 1-based gallery page from a URL value. Anything else (missing, repeated, malformed, out of range) is page 1. */
export function parseGalleryPage(value: unknown): number {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,2}$/.test(value)) return 1;
  const page = Number(value);
  return page <= PUBLIC_GALLERY_MAX_PAGE ? page : 1;
}

/** Search context carried between the beach gallery and the viewer: capture date and page only. */
export function gallerySearchQuery(captureDate: unknown, page: unknown): URLSearchParams {
  const query = new URLSearchParams();
  if (isValidCaptureLocalDate(captureDate)) query.set("captureDate", captureDate);
  const pageNumber = typeof page === "number" ? (Number.isInteger(page) && page >= 1 && page <= PUBLIC_GALLERY_MAX_PAGE ? page : 1) : parseGalleryPage(page);
  if (pageNumber > 1) query.set("page", String(pageNumber));
  return query;
}

function withQuery(path: string, query: URLSearchParams): string {
  return query.size ? `${path}?${query.toString()}` : path;
}

/** Beach gallery link for a given date and page. */
export function publicGalleryHref(beachSlug: string, captureDate: unknown, page: unknown): string {
  return withQuery(`/beaches/${encodeURIComponent(beachSlug)}`, gallerySearchQuery(captureDate, page));
}

/** Fixed local destinations only. Capture date and page are navigation context, never access control. */
export function publicMediaNavigation(
  beachSlug: string,
  mediaId: string,
  captureDate: unknown,
  page?: unknown,
): { beachHref: string; detailHref: string; reportHref: string } {
  const beachPath = `/beaches/${encodeURIComponent(beachSlug)}`;
  const detailPath = `${beachPath}/media/${encodeURIComponent(mediaId)}`;
  const query = gallerySearchQuery(captureDate, page);
  const beachHref = withQuery(beachPath, query);
  const detailHref = withQuery(detailPath, query);
  query.set("report", "1");
  return { beachHref, detailHref, reportHref: `${detailPath}?${query.toString()}` };
}
