import { surfSpotCatalogueText } from "@/lib/maps/surf-spots";

// The surf beach catalogue the home map draws, offered as the machine-readable copy ODbL 1.0 section 4.6
// asks for: the same file (src/data/surf-spots/cr-pacific.json, with its licence and sources fields), built
// once into a static file. Public reference data only; no database, account or visitor data.
export const dynamic = "force-static";

export function GET() {
  return new Response(surfSpotCatalogueText(), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": 'attachment; filename="cr-pacific.json"',
      "Cache-Control": "public, max-age=3600",
    },
  });
}
