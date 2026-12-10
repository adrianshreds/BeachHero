// What the home map and /map (Beach activity) say about the surf spot catalogue: a spot's place line, how close
// its point is, where it came from, and the map's credits with the catalogue download. No hooks, so a server page
// and a client component render the same markup from their own translator.
import type { Translator } from "@/lib/i18n/messages";
import { messageParts, type MessageKey } from "@/lib/i18n/messages";
import { SURF_SPOT_CATALOGUE_URL, type SpotPrecision, type SurfSpot } from "@/lib/maps/surf-spots";

export const OSM_CREDIT = "https://www.openstreetmap.org/copyright";

const precisionMessages: Record<SpotPrecision, MessageKey> = {
  feature: "spotPrecisionFeature",
  beach: "spotPrecisionBeach",
  approximate: "spotPrecisionApproximate",
};

// A spot across the border (Punta Burica) names its country; the rest are in Costa Rica.
export const spotPlace = (t: Translator, { area, province, country }: Pick<SurfSpot, "area" | "province" | "country">) =>
  country === "PA" ? t("spotInPanama", { area, province }) : `${area}, ${province}`;

// The precision, source and (for a spot placed from GeoNames) licence lines of a spot's preview.
export function SpotSource({ t, spot, className }: { t: Translator; spot: SurfSpot; className?: string }) {
  return <>
    <p data-precision={spot.precision}>{t(precisionMessages[spot.precision])}</p>
    <p className={className}>{messageParts(t("spotSource"), { source: <a key="source" href={OSM_CREDIT}>{t("mapCreditLink")}</a> })}</p>
    {spot.geonames && <p className={className}>{messageParts(t("spotGeoNames"), {
      source: <a key="geonames" href={spot.geonames}>GeoNames</a>,
      licence: <a key="licence" href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>,
    })}</p>}
  </>;
}

// The map's credits: the base map's and the catalogue's (ODbL), and the catalogue itself to download.
export function MapCredits({ t }: { t: Translator }) {
  return <>
    {messageParts(t("mapCredit"), { source: <a key="source" href={OSM_CREDIT}>{t("mapCreditLink")}</a> })} {messageParts(t("spotCredit"), {
      source: <a key="source" href={OSM_CREDIT}>OpenStreetMap</a>,
      licence: <a key="licence" href="https://opendatacommons.org/licenses/odbl/1-0/">{t("spotLicence")}</a>,
    })} <a href={SURF_SPOT_CATALOGUE_URL} download="cr-pacific.json" type="application/json">{t("spotDownload")}</a>
  </>;
}
