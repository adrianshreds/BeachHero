import { EmptyState } from "@/components/empty-state";

type MediaGalleryPlaceholderProps = {
  beachName: string;
};

/**
 * Public gallery shell only. No private media candidates or unpublished uploads.
 */
export function MediaGalleryPlaceholder({
  beachName,
}: MediaGalleryPlaceholderProps) {
  return (
    <section aria-labelledby="gallery-heading" className="space-y-4">
      <div>
        <h2
          id="gallery-heading"
          className="text-xl font-semibold tracking-tight text-zinc-900"
        >
          Public gallery
        </h2>
        <p className="mt-1 text-sm text-zinc-500">
          Photos and videos for {beachName} will appear here after photographers
          publish Surf Drops. Private match candidates stay off this page.
        </p>
      </div>
      <EmptyState
        title="No public media yet"
        description="Gallery placeholders are intentional for this MVP shell. Upload and publish flows arrive in later issues."
      />
    </section>
  );
}
