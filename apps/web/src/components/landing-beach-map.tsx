"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { PinSlot, pinClass, SurfMapFrame, useRescueFocus } from "./surf-map";
import { useLocale, useTranslations } from "@/lib/i18n/client";
import { formatList, messageParts, plural, type MessageKey } from "@/lib/i18n/messages";
import { matchesSearch, searchWords } from "@/lib/beach-search";
import { nearbyLandingBeaches, OSA_BEACH_IDS, type LocationOutcome } from "@/lib/landing-beach";
import type { LandingBeach, LandingSpot } from "@/lib/landing";
import { clusterPins } from "@/lib/maps/cluster-pins";
import { isUsable, layoutLabels, markerDotBox, pinLabel } from "@/lib/maps/place-pins";
import { ATTRIBUTION_BAND, zoomBox } from "@/lib/maps/preview-inset";
import { clusterSpots, SPOT_ZOOM, SURF_SPOT_CATALOGUE_URL, SURF_SPOTS, type SpotPrecision, type SurfSpot } from "@/lib/maps/surf-spots";
import { useSurfMap, type MapArea, type Point } from "@/lib/maps/use-surf-map";
import styles from "./landing-beach-map.module.css";

const NAME_ZOOM = 9;
const MAX_ZOOM = 13;
const MARKER_MARGIN = 28;
const MAP_INSET = () => ({ right: 0, bottom: ATTRIBUTION_BAND });
const OSM_CREDIT = "https://www.openstreetmap.org/copyright";

// beaches: the five featured beaches, with their pins. spots: the catalogue surf spots the database lists as
// BeachHero beaches; they take clips like the five. A catalogue spot missing from spots is reference only.
type Props = { beaches: LandingBeach[]; spots: LandingSpot[]; failed: boolean; apiKey: string | null };
type View = "map" | "list";
type Position = LandingBeach["position"];
type Preview = { id: string; isSpot: boolean };
type LocationResult = { outcome: LocationOutcome; ids: string[] };
type CameraRequest = { area: MapArea } | { position: Position; zoom: number };
// One row of the beach list: a featured beach (status only) or a catalogue spot (place line and status).
type Row = { id: string; isSpot: boolean; name: string; place?: string; status: string; position: Position };

const locationMessages: Record<Exclude<LocationOutcome, "match" | "none">, MessageKey> = {
  denied: "landingLocationDenied",
  imprecise: "landingLocationImprecise",
  unavailable: "landingLocationUnavailable",
  timeout: "landingLocationTimeout",
};

const precisionMessages: Record<SpotPrecision, MessageKey> = {
  feature: "spotPrecisionFeature",
  beach: "spotPrecisionBeach",
  approximate: "spotPrecisionApproximate",
};

// Brings the map, which the camera request centres on the chosen beach, into view together with the focused
// preview heading: the heading sits under the map on a phone and beside it on a wide screen. When both do not
// fit (a short screen), the heading stays in view with as much of the map above it as there is room for. Room
// the sticky header or the phone's bar takes (the page's scroll padding) is left out.
function showMapAndPreview(frame: HTMLElement | null | undefined, heading: HTMLElement | null | undefined, pane: HTMLElement | null) {
  if (!frame || !heading) return;
  // The preview is the first thing in the results pane, which scrolls beside a wide map.
  if (pane) pane.scrollTop = 0;
  const root = getComputedStyle(document.documentElement);
  const top = parseFloat(root.scrollPaddingTop) || 0;
  const bottom = window.innerHeight - (parseFloat(root.scrollPaddingBottom) || 0);
  const map = frame.getBoundingClientRect();
  const title = heading.getBoundingClientRect();
  const end = Math.max(map.bottom, title.bottom);
  if (map.top >= top && end <= bottom) return;
  const delta = end - map.top <= bottom - top ? map.top - top : title.bottom - bottom;
  window.scrollBy({ top: delta, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
}

export function LandingBeachMap({ beaches, spots, failed, apiKey }: Props) {
  const t = useTranslations();
  const locale = useLocale();
  // A spot across the border (Punta Burica) names its country; the rest are in Costa Rica.
  const spotPlace = ({ area, province, country }: SurfSpot) =>
    country === "PA" ? t("spotInPanama", { area, province }) : `${area}, ${province}`;
  const map = useSurfMap({ apiKey: beaches.length > 0 ? apiKey : null, pins: beaches, inset: MAP_INSET, world: true, spots: SURF_SPOTS });
  const unavailable = map.status === "off" || map.status === "failed";
  const [view, setView] = useState<View>("map");
  const mapVisible = view === "map" && !unavailable;
  const [preview, setPreview] = useState<Preview | null>(null);
  const [playingClip, setPlayingClip] = useState<string | null>(null);
  const [brokenClip, setBrokenClip] = useState<string | null>(null);
  const [consentOpen, setConsentOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [location, setLocation] = useState<LocationResult | null>(null);
  const [group, setGroup] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [camera, setCamera] = useState<CameraRequest | null>(() => beaches.length
    ? { area: { kind: "beaches", ids: beaches.map(({ id }) => id), maxZoom: 8 } } : null);

  const title = useRef<HTMLHeadingElement>(null);
  const previewTitle = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const mapSwitch = useRef<HTMLButtonElement>(null);
  const locateButton = useRef<HTMLButtonElement>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const groupTitle = useRef<HTMLHeadingElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const playButton = useRef<HTMLButtonElement>(null);
  const focusPreview = useRef(false);
  // A List row was chosen: the preview opens with the map in view, centred on that beach.
  const revealMap = useRef(false);
  const focusVideo = useRef(false);
  const restorePreviewFocus = useRef<Preview | null>(null);
  const applied = useRef<CameraRequest | null>(null);
  const locationRequest = useRef(0);
  const locationTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useRescueFocus(map.status === "failed", title, false);

  const { show, zoomAt } = map;
  useEffect(() => {
    if (map.status !== "ready" || !mapVisible || !camera || camera === applied.current) return;
    const frame = requestAnimationFrame(() => {
      applied.current = camera;
      if ("area" in camera) show(camera.area, "jump");
      else zoomAt(camera.position, camera.zoom);
    });
    return () => cancelAnimationFrame(frame);
  }, [camera, map.status, mapVisible, show, zoomAt]);

  const invalidateLocation = useCallback(() => {
    locationRequest.current++;
    if (locationTimer.current !== null) clearTimeout(locationTimer.current);
    locationTimer.current = null;
  }, []);

  const cancelLocation = useCallback(() => {
    invalidateLocation();
    setChecking(false);
  }, [invalidateLocation]);

  useEffect(() => {
    function cancelPendingLocation() {
      if (locationTimer.current !== null) cancelLocation();
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") cancelPendingLocation();
    }
    function visibilityChanged() {
      if (document.visibilityState !== "hidden") return;
      cancelPendingLocation();
      video.current?.pause();
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("pagehide", cancelPendingLocation);
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("pagehide", cancelPendingLocation);
      document.removeEventListener("visibilitychange", visibilityChanged);
      invalidateLocation();
    };
  }, [cancelLocation, invalidateLocation]);

  const listedSpots = new Map(spots.map((item) => [item.id, item]));
  const beach = preview?.isSpot === false ? beaches.find(({ id }) => id === preview.id) : undefined;
  const spot = preview?.isSpot ? SURF_SPOTS.find(({ id }) => id === preview.id) : undefined;
  // The beach whose weekly clip and footage the preview offers: a featured beach or a listed spot.
  const clipBeach = beach ?? (spot ? listedSpots.get(spot.id) : undefined);
  const clip = !failed ? clipBeach?.clip : null;
  const hasVideo = Boolean(clip && playingClip === clip.id && brokenClip !== clip.id);
  const total = (count: number) => plural(locale, count, "landingWeeklyShakaOne", "landingWeeklyShakaOther");
  const beachStatus = (item: Pick<LandingBeach, "clip">) => failed ? t("landingPinUnavailable")
    : item.clip ? total(item.clip.shakas) : t("landingPinEmpty");
  const spotStatus = (id: string) => {
    const listed = listedSpots.get(id);
    return listed ? beachStatus(listed) : t("spotNoClips");
  };

  useLayoutEffect(() => {
    if (preview && focusPreview.current) {
      focusPreview.current = false;
      const reveal = revealMap.current && mapVisible;
      revealMap.current = false;
      previewTitle.current?.focus({ preventScroll: reveal });
      if (reveal) showMapAndPreview(workspace.current?.querySelector("[data-surf-map]"), previewTitle.current?.parentElement, results.current);
    }
    if (preview || !restorePreviewFocus.current) return;
    const closing = restorePreviewFocus.current;
    const id = CSS.escape(closing.id);
    restorePreviewFocus.current = null;
    // Closing the preview can replace a named map button with its dot.
    const replacements = workspace.current?.querySelectorAll<HTMLButtonElement>(`button[data-beach="${id}"]`) ?? [];
    const fallback = mapVisible ? mapSwitch.current : title.current;
    for (const target of [opener.current, ...replacements, fallback]) {
      if (!target?.isConnected || !target.getClientRects().length) continue;
      target.focus();
      if (document.activeElement === target) break;
    }
  }, [preview, mapVisible]);

  useLayoutEffect(() => {
    if (hasVideo && focusVideo.current) {
      focusVideo.current = false;
      video.current?.focus();
    }
  }, [hasVideo]);

  useLayoutEffect(() => {
    if (brokenClip && playingClip === brokenClip && focusVideo.current) {
      focusVideo.current = false;
      playButton.current?.focus();
    }
  }, [brokenClip, playingClip]);

  useLayoutEffect(() => {
    if (group.length) groupTitle.current?.focus();
  }, [group]);

  function chooseFromList({ id, isSpot, position }: Row, origin: HTMLButtonElement) {
    // With the map available, a row shows its beach there; without it the list and preview carry on alone.
    revealMap.current = !unavailable;
    if (!unavailable) setView("map");
    choose(id, isSpot, origin, position);
  }

  function fitBeaches(ids: string[]) {
    if (ids.length) setCamera({ area: { kind: "beaches", ids, maxZoom: 8 } });
  }

  function stopClip() {
    if (video.current) {
      video.current.pause();
      video.current.removeAttribute("src");
      video.current.load();
    }
    setPlayingClip(null);
    setBrokenClip(null);
  }

  function choose(id: string, isSpot: boolean, origin: HTMLButtonElement, recenter?: Position) {
    cancelLocation();
    if (preview?.id !== id) stopClip();
    opener.current = origin;
    focusPreview.current = true;
    setPreview({ id, isSpot });
    // A spot opens at the map's closest zoom: the closest catalogue spots (the two Playa Hermosa breaks,
    // 1.6 km apart) would still merge into one marker at 12.
    if (recenter) setCamera({ position: recenter, zoom: Math.max(map.zoom ?? 0, isSpot ? MAX_ZOOM : NAME_ZOOM) });
  }

  function closePreview() {
    restorePreviewFocus.current = preview;
    stopClip();
    setPreview(null);
  }

  function locate() {
    setConsentOpen(false);
    locateButton.current?.focus();
    if (checking) return;
    stopClip();
    setPreview(null);
    const request = ++locationRequest.current;
    setChecking(true);
    setLocation(null);
    setGroup([]);
    const finish = (result: LocationResult) => {
      if (request !== locationRequest.current) return;
      cancelLocation();
      setLocation(result);
      if (result.outcome === "match") fitBeaches(result.ids);
      else if (result.outcome === "none") {
        const osa = OSA_BEACH_IDS.filter((id) => beaches.some((item) => item.id === id));
        fitBeaches(osa.length ? osa : beaches.map(({ id }) => id));
      } else if (result.outcome === "imprecise") fitBeaches(beaches.map(({ id }) => id));
    };
    if (!navigator.geolocation) { finish({ outcome: "unavailable", ids: [] }); return; }
    locationTimer.current = setTimeout(() => finish({ outcome: "timeout", ids: [] }), 60_000);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      const result = nearbyLandingBeaches(coords, beaches);
      finish({ outcome: result.kind, ids: result.kind === "match" ? result.beachIds : [] });
    }, ({ code }) => finish({ outcome: code === 1 ? "denied" : code === 3 ? "timeout" : "unavailable", ids: [] }),
    { enableHighAccuracy: true, timeout: 12_000, maximumAge: 0 });
  }

  const nearby = location?.ids ?? [];
  const browseBeaches = nearby.length
    ? nearby.flatMap((id) => beaches.find((item) => item.id === id) ?? []) : beaches;
  // One list of every beach: the five featured ones, then the catalogue spots north to south. A location match
  // lists only the matched featured beaches, as the status line says; Show all brings back all. A search looks
  // through all 59, whatever the location found, and clearing it brings back the list as it was.
  const words = searchWords(query);
  const searching = words.length > 0;
  const rows: Row[] = [
    ...(searching ? beaches : browseBeaches).map(({ id, name, position, ...item }): Row => ({ id, isSpot: false, name, position, status: beachStatus(item) })),
    ...(searching || !nearby.length ? SURF_SPOTS.map((item): Row => ({ id: item.id, isSpot: true, name: listedSpots.get(item.id)?.name ?? item.name,
      place: spotPlace(item), status: spotStatus(item.id), position: item.position })) : []),
  ].filter(({ name, place }) => !searching || matchesSearch(words, place ? [name, place] : [name]));
  let locationText = checking ? t("landingLocationChecking") : "";
  if (location?.outcome === "match") {
    const [first, second] = browseBeaches.map(({ name }) => name);
    locationText = nearby.length === 1 ? t("landingLocFound1", { beach: first })
      : nearby.length === 2 ? t("landingLocFound2", { first, second }) : t("landingLocFoundMany", { count: nearby.length });
  } else if (location?.outcome === "none") locationText = t(mapVisible ? "landingLocFar" : "landingLocFarList");
  else if (location) locationText = t(locationMessages[location.outcome]);

  const blocked = [zoomBox(map.size)];
  const pointsInView = (points: Record<string, Point>) => Object.entries(points).flatMap(([id, point]) =>
    point.x >= MARKER_MARGIN && point.y >= MARKER_MARGIN && point.x <= map.size.w - MARKER_MARGIN
    && point.y <= map.size.h - ATTRIBUTION_BAND - MARKER_MARGIN && isUsable(point, { ...map.size, blocked }) ? [{ id, ...point }] : []);
  const points = map.zoom === null ? [] : pointsInView(map.positions);
  const featured = clusterPins(points, map.zoom ?? 0, { labelZoom: Infinity });
  const featuredSingles = points.filter(({ id }) => featured.singles.includes(id));
  const featuredMarkers = [...featuredSingles, ...featured.clusters];
  // Catalogue dots must not cover the beaches people can browse for footage.
  const spotPoints = map.zoom !== null && map.zoom >= SPOT_ZOOM
    ? pointsInView(map.spotPositions).filter((point) => featuredMarkers.every((marker) =>
      Math.hypot(point.x - marker.x, point.y - marker.y) >= 56)) : [];
  // At the closest zoom a count can no longer split, so only spots whose 44 px tap targets would overlap
  // merge there (Punta Barigona and Mal Pais, about 1 km apart, stay two markers).
  const secondary = clusterSpots(spotPoints, (map.zoom ?? 0) >= MAX_ZOOM ? 44 : 56);
  const clusters = [...featured.clusters, ...secondary.filter((marker) => marker.kind === "cluster")];
  const primary = new Map(beaches.map((item) => [String(item.id), item]));
  const otherSpots = new Map(SURF_SPOTS.map((item) => [item.id, item]));
  const singlePoints = [...featuredSingles, ...secondary.filter((marker) => marker.kind === "spot")];
  const labelCandidates = singlePoints.flatMap((point) => {
    const item = primary.get(point.id) ?? otherSpots.get(point.id);
    return item && (primary.has(point.id) || preview?.id === point.id) ? [{ ...point, name: item.name }] : [];
  });
  // QA of 539eed9: a label must not cover a neighbouring marker, or a tap on that marker opens the label's
  // beach instead. Every unlabelled single marker's dot is room no label may take. When the chosen spot's
  // label cannot fit clear of its neighbours, it stays a (selected) marker and the beach labels still show.
  const labelArea = (candidates: typeof labelCandidates) => ({ ...map.size, blocked: [...blocked,
    ...clusters.map(({ x, y }) => ({ left: x - MARKER_MARGIN, right: x + MARKER_MARGIN, top: y - MARKER_MARGIN, bottom: y + MARKER_MARGIN })),
    ...singlePoints.filter(({ id }) => !candidates.some((candidate) => candidate.id === id)).map(markerDotBox)], margin: 8, center: true });
  const layoutNames = (candidates: typeof labelCandidates) => layoutLabels(candidates, labelArea(candidates), "left");
  const fullNames = map.zoom !== null && map.zoom >= NAME_ZOOM ? layoutNames(labelCandidates) : null;
  const named = fullNames && !fullNames.clean && preview?.isSpot && labelCandidates.some(({ id }) => id === preview.id)
    ? layoutNames(labelCandidates.filter(({ id }) => id !== preview.id)) : fullNames;

  const credit = <a key="source" href={OSM_CREDIT}>{t("mapCreditLink")}</a>;
  const reset = () => {
    cancelLocation();
    setLocation(null);
    setGroup([]);
    fitBeaches(beaches.map(({ id }) => id));
  };
  const switchView = (next: View) => setView(next);

  return (
    <section className={styles.discovery} aria-labelledby="landing-beaches-heading">
      <div className={styles.heading}>
        <div>
          <h2 id="landing-beaches-heading" ref={title} tabIndex={-1}>{t("landingChooseBeach")}</h2>
          <p>{t("landingExploreHelp")}</p>
        </div>
        <div className={styles.controls}>
          {!unavailable && <div className={styles.views} role="group" aria-label={t("landingBeachView")}>
            <button className="secondary" type="button" ref={mapSwitch} aria-pressed={view === "map"}
              onClick={() => switchView("map")}>{t("landingBeachMap")}</button>
            <button className="secondary" type="button" aria-pressed={view === "list"}
              onClick={() => switchView("list")}>{t("landingBeachList")}</button>
          </div>}
          <button className="secondary" ref={locateButton} type="button" aria-expanded={consentOpen} aria-controls="map-location-consent"
            aria-disabled={checking || undefined} onClick={() => { if (!checking) setConsentOpen(!consentOpen); }}>{t("landingUseLocation")}</button>
          {mapVisible && <button className="secondary" type="button" onClick={reset}>{t("landingFitMap")}</button>}
        </div>
      </div>
      <div className={styles.location} id="map-location-consent" hidden={!consentOpen}>
        <p id="landing-ask-note">{t("landingLocQBody")}</p>
        <button type="button" className="secondary" aria-label={t("landingLocQAllowName")} aria-describedby="landing-ask-note"
          onClick={locate}>{t("landingLocQAllow")}</button>
        <button type="button" className="secondary" onClick={() => {
          setConsentOpen(false);
          locateButton.current?.focus();
        }}>{t("landingLocQLater")}</button>
      </div>
      <div className={styles.status}>
        <p role="status">{locationText}</p>
        {(checking || location) && <button className="secondary" type="button" onClick={() => {
          reset();
          locateButton.current?.focus();
        }}>{t(checking ? "landingCancelLocation" : "landingShowAll")}</button>}
      </div>
      {unavailable && <p className={styles.mapNotice} role="status">{t("mapUnavailable")}</p>}
      <div className={styles.workspace} data-map-visible={mapVisible} ref={workspace}>
        {!unavailable && <SurfMapFrame container={map.container} loading={map.status === "loading"} label={t("mapRegion")}
          className={styles.map} hidden={!mapVisible} tabIndex={-1} data-map-zoom={map.zoom ?? undefined}
          onPointerDown={() => { if (checking) cancelLocation(); }}
          onWheel={() => { if (checking) cancelLocation(); }}>
          {map.status === "loading" && <p className={styles.loading} role="status">{t("mapLoading")}</p>}
          {clusters.map(({ ids, x, y }) => {
            const items = ids.flatMap((id) => primary.get(id) ?? otherSpots.get(id) ?? []);
            const names = formatList(locale, items.map(({ name }) => name));
            const atLimit = (map.zoom ?? 0) >= MAX_ZOOM;
            return <button key={ids.join(" ")} type="button" className={styles.marker} style={{ left: x, top: y }}
              data-spot={ids.every((id) => !primary.has(id)) || undefined} data-cluster={ids.join(" ")} aria-label={t(atLimit ? "landingOpenBeachGroup" : "landingClusterNameN", { count: ids.length, names })}
              onClick={(event) => {
                cancelLocation();
                if (atLimit) { setGroup(ids); return; }
                if (event.detail === 0) event.currentTarget.closest<HTMLElement>("[data-surf-map]")?.focus({ preventScroll: true });
                const center = items.reduce((sum, { position }) => ({
                  lat: sum.lat + position.lat / items.length,
                  lng: sum.lng + position.lng / items.length,
                }), { lat: 0, lng: 0 });
                setCamera({ position: center, zoom: (map.zoom ?? 0) + 2 });
              }}><span>{ids.length}</span></button>;
          })}
          {singlePoints.map(({ id, x, y }) => {
            const item = primary.get(id) ?? otherSpots.get(id);
            if (!item) return null;
            const isSpot = !primary.has(id);
            const selected = preview?.id === id;
            const listed = listedSpots.get(id);
            const label = !isSpot ? t("landingBeachPin", { beach: item.name, state: beachStatus(primary.get(id)!) })
              : listed ? t("landingBeachPin", { beach: listed.name, state: beachStatus(listed) }) : t("spotName", { name: item.name });
            const placement = named?.clean ? named.placed[id] : undefined;
            const select = (origin: HTMLButtonElement) => choose(id, isSpot, origin);
            return placement ? <PinSlot key={id} point={{ x, y }} placement={placement} selected={selected}>
              <button className={pinClass} type="button" aria-label={label} data-beach={id} aria-pressed={selected}
                aria-controls="landing-beach-preview" onClick={(event) => select(event.currentTarget)}>{pinLabel(item.name)}</button>
            </PinSlot> : <button key={id} className={styles.marker} type="button" style={{ left: x, top: y }}
              aria-label={label} data-beach={id} data-spot={isSpot || undefined} aria-pressed={selected}
              aria-controls="landing-beach-preview" onClick={(event) => select(event.currentTarget)}><span /></button>;
          })}
        </SurfMapFrame>}
        <div className={styles.listColumn}>
          <div className={styles.search} role="search" aria-label={t("landingSearchBeaches")}>
            <label htmlFor="landing-beach-search">{t("landingSearchBeaches")}</label>
            <input id="landing-beach-search" type="search" value={query} placeholder={t("landingSearchHint")}
              autoComplete="off" spellCheck={false} enterKeyHint="search" aria-controls="landing-beach-list"
              onChange={(event) => setQuery(event.target.value)} />
            <p className="visually-hidden" role="status">{searching
              ? plural(locale, rows.length, "landingSearchCountOne", "landingSearchCountOther") : ""}</p>
          </div>
          <div className={styles.results} ref={results}>
            <div className={styles.preview} id="landing-beach-preview" role="region" hidden={!beach && !spot} aria-labelledby="landing-preview-title"
              data-preview-kind={beach ? "featured" : clipBeach ? "spot" : spot ? "reference" : undefined}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.stopPropagation();
                closePreview();
              }}>
              <div className={styles.previewHeading}>
                <h3 id="landing-preview-title" tabIndex={-1} ref={previewTitle}>{clipBeach?.name ?? spot?.name}</h3>
                <button type="button" className="secondary" aria-label={t("landingDismissPreview")} onClick={closePreview}>×</button>
              </div>
              {spot && <p>{spotPlace(spot)}</p>}
              {clipBeach && <>
                {failed ? <p role="alert">{t("landingWeeklyFailed")}</p>
                  : clip ? <p>{total(clip.shakas)}</p> : <p>{t("landingWeeklyEmpty")}</p>}
                {clip && brokenClip === clip.id && <p role="alert">{t("landingClipUnavailable")}</p>}
                {hasVideo && clip && <video key={clip.id} ref={video} aria-label={t("landingClipLabel", { beach: clipBeach.name })} tabIndex={0}
                  src={`/api/landing-clip/${clip.id}`} controls autoPlay muted playsInline preload="none"
                  onError={(event) => {
                    focusVideo.current = document.activeElement === event.currentTarget;
                    setBrokenClip(clip.id);
                  }} />}
                <div className={styles.actions}>
                  {clip && !hasVideo && <button type="button" ref={playButton} onClick={() => {
                    focusVideo.current = true;
                    setBrokenClip(null);
                    setPlayingClip(clip.id);
                  }}>{t(brokenClip === clip.id ? "tryAgain" : "landingPlayNearbyClip")}</button>}
                  {failed && <button className="secondary" type="button" onClick={() => window.location.reload()}>{t("tryAgain")}</button>}
                  {clip && <Link prefetch={false} href={`/media/${clip.id}`}>{t("landingOpenClip")}</Link>}
                  <Link prefetch={false} href={`/gallery?edit=1&beach=${encodeURIComponent(clipBeach.id)}`}>{t("landingFindBeachFootage")}</Link>
                </div>
              </>}
              {spot && <>
                {!clipBeach && <p>{t("spotNoClips")}</p>}
                <p data-precision={spot.precision}>{t(precisionMessages[spot.precision])}</p>
                <p className={styles.source}>{messageParts(t("spotSource"), { source: credit })}</p>
                {spot.geonames && <p className={styles.source}>{messageParts(t("spotGeoNames"), {
                  source: <a key="geonames" href={spot.geonames}>GeoNames</a>,
                  licence: <a key="licence" href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>,
                })}</p>}
              </>}
            </div>
            {group.length > 0 && <div className={styles.group}>
              <div className={styles.previewHeading}>
                <h3 ref={groupTitle} tabIndex={-1}>{t("landingClusterLabelN", { count: group.length })}</h3>
                <button className="secondary" type="button" aria-label={t("landingCloseBeachGroup")} onClick={() => {
                  setGroup([]);
                  mapSwitch.current?.focus();
                }}>×</button>
              </div>
              <ul className={styles.beaches}>
                {group.map((id) => {
                  const item = primary.get(id) ?? otherSpots.get(id);
                  return item && <li key={id}>
                    <button type="button" data-beach={id} aria-pressed={preview?.id === id}
                      aria-controls="landing-beach-preview" onClick={(event) => choose(id, !primary.has(id), event.currentTarget)}>
                      <strong>{item.name}</strong>
                      <span>{primary.has(id) ? beachStatus(primary.get(id)!) : spotStatus(id)}</span>
                    </button>
                  </li>;
                })}
              </ul>
            </div>}
            <nav id="landing-beach-list" aria-label={t("beaches")}>
              {rows.length > 0 ? <ul className={styles.beaches}>
                {rows.map((row) => <li key={row.id}>
                  <button type="button" data-beach={row.id} data-spot={row.isSpot || undefined}
                    aria-pressed={preview?.id === row.id} aria-controls="landing-beach-preview"
                    onClick={(event) => chooseFromList(row, event.currentTarget)}>
                    <strong>{row.name}</strong>{row.place && <span>{row.place}</span>}<span>{row.status}</span>
                  </button>
                </li>)}
              </ul> : <p className={styles.empty}>{t("landingSearchEmpty", { query: query.trim() })}</p>}
            </nav>
          </div>
        </div>
      </div>
      <p className={styles.credit}>{messageParts(t("mapCredit"), { source: credit })} {messageParts(t("spotCredit"), {
        source: <a key="source" href={OSM_CREDIT}>OpenStreetMap</a>,
        licence: <a key="licence" href="https://opendatacommons.org/licenses/odbl/1-0/">{t("spotLicence")}</a>,
      })} <a href={SURF_SPOT_CATALOGUE_URL} download="cr-pacific.json" type="application/json">{t("spotDownload")}</a></p>
    </section>
  );
}
