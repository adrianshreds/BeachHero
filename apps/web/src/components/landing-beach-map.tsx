"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "@/lib/i18n/client";
import { messageParts, plural, type MessageKey } from "@/lib/i18n/messages";
import { nearestLandingBeach, type LandingBeachId } from "@/lib/landing-beach";
import type { LandingBeach } from "@/lib/landing";

const MAP_WIDTH = 640;
const MAP_HEIGHT = 420;
const HOVER_DELAY = 190;

// Fixed label anchors keep the five interactive targets separate at phone widths.
// The gold dots remain on the actual beach positions, joined to the labels.
const LABELS: Record<LandingBeachId, [number, number]> = {
  tamarindo: [144, 94], "santa-teresa": [196, 193], dominical: [475, 179],
  uvita: [509, 272], pavones: [437, 363],
};

function project({ lat, lng }: LandingBeach["position"]) {
  return { x: (lng + 87.5) * 112, y: (11.4 - lat) * 112 };
}

type Selection = { id: string; autoPlay: boolean; center: boolean; loadClip: boolean };
type Playback = "landingClipLoading" | "landingClipPlaying" | "landingClipPaused" | "landingClipManual";

type Props = { beaches: LandingBeach[]; failed: boolean };

export function LandingBeachMap({ beaches, failed }: Props) {
  const locale = useLocale();
  const t = useTranslations();
  const [selection, setSelection] = useState<Selection | null>(null);
  const [brokenClip, setBrokenClip] = useState<string | null>(null);
  const [view, setView] = useState<"map" | "list">("map");
  const [mapLayout, setMapLayout] = useState({ x: 1, y: 1, cardX: 0, cardY: 0, stacked: false });
  const [playback, setPlayback] = useState<Playback>("landingClipManual");
  const [checking, setChecking] = useState(false);
  const [locationMessage, setLocationMessage] = useState<MessageKey | null>(null);
  const selectedId = useRef<string | null>(null);
  const pinnedSelection = useRef(false);
  const locationRequest = useRef(0);
  const locationPending = useRef(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const focusPlayer = useRef(false);
  const attachVideo = useCallback((element: HTMLVideoElement | null) => {
    video.current = element;
    if (element && focusPlayer.current) {
      focusPlayer.current = false;
      element.focus({ preventScroll: true });
    }
  }, []);
  const section = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const previewTitle = useRef<HTMLHeadingElement>(null);
  const originPin = useRef<HTMLButtonElement>(null);
  const returningFocus = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const pinPlane = useRef<HTMLDivElement>(null);
  const selected = beaches.find(({ id }) => id === selection?.id);
  const clip = !failed && selected?.clip ? selected.clip : null;
  const clipFailed = clip !== null && brokenClip === clip.id;
  const loadClip = Boolean(clip && selection?.loadClip && !clipFailed);
  const shouldPlay = loadClip && Boolean(selection?.autoPlay);
  const clipId = clip?.id;

  useEffect(() => {
    const element = video.current;
    if (!clipId || !shouldPlay || !element) return;
    // Set the media property before requesting playback, even on browsers
    // that apply the HTML autoplay attribute before React sets muted.
    element.muted = true;
    void element.play().catch(() => {
      if (video.current === element && element.paused && !element.error) setPlayback("landingClipManual");
    });
  }, [clipId, shouldPlay]);

  useEffect(() => {
    const body = canvas.current;
    const pins = pinPlane.current;
    const card = panel.current;
    if (!body || !pins || !card) return;
    const resize = () => {
      if (!body.clientWidth || !body.clientHeight) return;
      const area = body.getBoundingClientRect();
      const dock = card.getBoundingClientRect();
      const stacked = pins.clientWidth === body.clientWidth;
      const x = pins.clientWidth / area.width;
      const y = pins.clientHeight / area.height;
      const cardX = (dock.left - area.left + (stacked ? dock.width / 2 : 0)) / area.width * MAP_WIDTH;
      const cardY = (dock.top - area.top + (stacked ? 0 : dock.height / 2)) / area.height * MAP_HEIGHT;
      setMapLayout({ x, y, cardX, cardY, stacked });
    };
    const observer = new ResizeObserver(resize);
    observer.observe(body);
    observer.observe(pins);
    observer.observe(card);
    return () => observer.disconnect();
  }, [view]);

  const stopHover = useCallback(() => {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }, []);

  const stopVideo = useCallback(() => {
    const active = video.current;
    if (!active) return;
    active.pause();
    active.removeAttribute("src");
    active.load();
  }, []);

  const invalidateLocation = useCallback(() => {
    locationRequest.current++;
    locationPending.current = false;
  }, []);

  const cancelLocation = useCallback(() => {
    invalidateLocation();
    setChecking(false);
  }, [invalidateLocation]);

  const clearSelection = useCallback(() => {
    selectedId.current = null;
    pinnedSelection.current = false;
    stopHover();
    stopVideo();
    setSelection(null);
    setBrokenClip(null);
  }, [stopHover, stopVideo]);

  const dismissSelection = useCallback((restoreFocus: boolean) => {
    if (restoreFocus) {
      returningFocus.current = true;
      const origin = originPin.current?.isConnected ? originPin.current :
        section.current?.querySelector<HTMLButtonElement>(`button[data-beach="${selectedId.current}"]`);
      (origin ?? title.current)?.focus({ preventScroll: true });
      returningFocus.current = false;
    }
    cancelLocation();
    clearSelection();
    setLocationMessage(null);
  }, [cancelLocation, clearSelection]);

  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || (!selectedId.current && !locationPending.current)) return;
      event.preventDefault();
      dismissSelection(Boolean(panel.current?.contains(document.activeElement)));
    }
    function visibilityChanged() {
      if (document.visibilityState === "hidden") cancelLocation();
    }
    window.addEventListener("keydown", escape);
    window.addEventListener("pagehide", cancelLocation);
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("pagehide", cancelLocation);
      document.removeEventListener("visibilitychange", visibilityChanged);
      stopHover();
      invalidateLocation();
    };
  }, [cancelLocation, dismissSelection, invalidateLocation, stopHover]);

  function activate(id: string, explicitPlay = false) {
    stopHover();
    cancelLocation();
    setLocationMessage(null);
    const sameBeach = selectedId.current === id;
    if (sameBeach && selection?.loadClip) return;
    stopVideo();
    selectedId.current = id;
    setBrokenClip(null);
    focusPlayer.current = explicitPlay;
    const autoPlay = explicitPlay || !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setPlayback(autoPlay ? "landingClipLoading" : "landingClipManual");
    setSelection({ id, center: sameBeach && Boolean(selection?.center), loadClip: true, autoPlay });
  }

  function locate() {
    if (locationPending.current || document.visibilityState === "hidden") return;
    stopHover();
    const requestId = ++locationRequest.current;
    function stillVisible() {
      if (requestId !== locationRequest.current) return false;
      if (document.visibilityState === "visible") return true;
      cancelLocation();
      return false;
    }
    function complete(message: MessageKey) {
      if (!stillVisible()) return;
      cancelLocation();
      clearSelection();
      setLocationMessage(message);
    }
    if (!navigator.geolocation) {
      complete("landingLocationUnavailable");
      return;
    }
    locationPending.current = true;
    setChecking(true);
    setLocationMessage(null);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (!stillVisible()) return;
      const result = nearestLandingBeach(coords, beaches);
      if (result.kind !== "match") {
        complete(result.kind === "imprecise" ? "landingLocationImprecise" : "landingLocationFar");
        return;
      }
      // A location match changes local presentation only. Loading the winner
      // would disclose the matched beach to the server through the clip ID.
      cancelLocation();
      stopVideo();
      selectedId.current = result.beachId;
      pinnedSelection.current = true;
      originPin.current = section.current?.querySelector<HTMLButtonElement>(`button[data-beach="${result.beachId}"]`) ?? null;
      setBrokenClip(null);
      setPlayback("landingClipManual");
      setSelection({ id: result.beachId, center: true, loadClip: false, autoPlay: false });
    }, ({ code }) => complete(code === 1 ? "landingLocationDenied" : code === 3
      ? "landingLocationTimeout" : "landingLocationUnavailable"),
    { enableHighAccuracy: false, maximumAge: 0, timeout: 10_000 });
  }

  const center = selected && selection?.center ? project(selected.position) : null;
  const scale = center ? .78 : 1;
  const offsetX = center ? MAP_WIDTH / 2 - scale * center.x : 0;
  const offsetY = center ? MAP_HEIGHT / 2 - scale * center.y : 0;
  const label = selected ? LABELS[selected.id] : null;
  const anchorX = label ? label[0] * mapLayout.x : 0;
  const anchorY = label ? label[1] * mapLayout.y : 0;
  const dockLine = mapLayout.stacked
    ? `M${anchorX},${anchorY} V${mapLayout.cardY - 12} H${mapLayout.cardX} V${mapLayout.cardY}`
    : `M${anchorX},${anchorY} H${mapLayout.cardX - 14} V${mapLayout.cardY} H${mapLayout.cardX}`;
  const total = (shakas: number) => plural(locale, shakas, "landingWeeklyShakaOne", "landingWeeklyShakaOther");
  const beachStatus = ({ clip }: LandingBeach) =>
    failed ? t("landingPinUnavailable") : clip ? total(clip.shakas) : t("landingPinEmpty");
  const pinName = (beach: LandingBeach) => t("landingBeachPin", { beach: beach.name, state: beachStatus(beach) });
  const selectFromButton = (beach: LandingBeach, button: HTMLButtonElement, keyboard: boolean) => {
    originPin.current = button;
    pinnedSelection.current = true;
    activate(beach.id);
    if (keyboard) {
      previewTitle.current?.focus();
    }
  };
  const focusPin = (beach: LandingBeach, button: HTMLButtonElement) => {
    if (!returningFocus.current && button.matches(":focus-visible")) {
      originPin.current = button;
      pinnedSelection.current = false;
      activate(beach.id);
    }
  };
  const updatePlayback = (element: HTMLVideoElement, next: Playback) => {
    if (video.current === element && selectedId.current === selected?.id) setPlayback(next);
  };

  return (
    <section className="landing-beaches" ref={section} aria-labelledby="landing-beaches-heading">
      <div className="landing-map-heading">
        <h2 id="landing-beaches-heading" ref={title} tabIndex={-1}>{t("landingChooseBeach")}</h2>
        <p>{t("landingWeeklyHelp")}</p>
      </div>
      <div className="landing-map-switcher" role="group" aria-label={t("landingBeachView")}>
        <button className="secondary" type="button" aria-pressed={view === "map"} onClick={() => setView("map")}>{t("landingBeachMap")}</button>
        <button className="secondary" type="button" aria-pressed={view === "list"} onClick={() => setView("list")}>{t("landingBeachList")}</button>
      </div>
      <p className="landing-pin-hint" id="landing-pin-hint">{t("landingPinKeyboard")}</p>
      <div className="landing-map-frame" data-view={view}>
        <div className="landing-map-body" ref={canvas}>
          <svg className="landing-map-art" viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`} preserveAspectRatio="none"
            aria-hidden="true" focusable="false">
            <defs><pattern id="landing-map-grid" width="40" height="30" patternUnits="userSpaceOnUse">
              <path d="M40 0H0V30" className="landing-map-grid-line" vectorEffect="non-scaling-stroke" />
            </pattern></defs>
            <g transform={`scale(${mapLayout.x} ${mapLayout.y})`}>
              <image href="/landing/costa-rica-coast.svg" x={-360} y={-300} width={1600} height={1300}
                transform={`translate(${offsetX} ${offsetY}) scale(${scale})`} />
            </g>
            <rect width={MAP_WIDTH} height={MAP_HEIGHT} fill="url(#landing-map-grid)" />
            {view === "map" && label && mapLayout.cardY > 0 &&
              <path className="landing-map-dock-line" d={dockLine} vectorEffect="non-scaling-stroke" />}
            {view === "map" && <g transform={`scale(${mapLayout.x} ${mapLayout.y})`}>
              {beaches.map(({ id, position }) => {
                const point = project(position);
                const [labelX, labelY] = LABELS[id];
                const x = offsetX + scale * point.x;
                const y = offsetY + scale * point.y;
                return <g key={id} className="landing-map-callout" data-active={selected?.id === id}>
                  <line x1={x} y1={y} x2={labelX} y2={labelY} vectorEffect="non-scaling-stroke" />
                  <circle cx={x} cy={y} r="5" vectorEffect="non-scaling-stroke" />
                </g>;
              })}
            </g>}
          </svg>
          {view === "map" ? <div className="landing-map" ref={pinPlane} data-centered-beach={center ? selected?.id : undefined}>
            {beaches.map((beach) => {
              const [x, y] = LABELS[beach.id];
              return <button key={beach.id} type="button" className="landing-map-pin"
                style={{ left: `${100 * x / MAP_WIDTH}%`, top: `${100 * y / MAP_HEIGHT}%` }}
                aria-label={pinName(beach)} aria-pressed={selected?.id === beach.id} aria-controls="landing-beach-preview" aria-describedby="landing-pin-hint"
                data-beach={beach.id}
                onClick={(event) => selectFromButton(beach, event.currentTarget, event.detail === 0)}
                onFocus={(event) => focusPin(beach, event.currentTarget)}
                onPointerEnter={(event) => {
                  if (event.pointerType !== "mouse" || pinnedSelection.current) return;
                  stopHover();
                  const button = event.currentTarget;
                  hoverTimer.current = setTimeout(() => {
                    if (pinnedSelection.current) return;
                    originPin.current = button;
                    activate(beach.id);
                  }, HOVER_DELAY);
                }} onPointerLeave={stopHover}>{selected?.id === beach.id && <span aria-hidden="true">✓ </span>}{beach.name}</button>;
            })}
          </div> : <ul className="landing-map-list">{beaches.map((beach) => <li key={beach.id}>
            <button className="secondary" type="button" aria-label={pinName(beach)} aria-pressed={selected?.id === beach.id}
              data-beach={beach.id} aria-controls="landing-beach-preview" aria-describedby="landing-pin-hint"
              onFocus={(event) => focusPin(beach, event.currentTarget)}
              onClick={(event) => selectFromButton(beach, event.currentTarget, event.detail === 0)}>
              <span>{selected?.id === beach.id && <span aria-hidden="true">✓ </span>}{beach.name}</span>
              <span>{beachStatus(beach)}</span>
            </button>
          </li>)}</ul>}
          <div className="landing-preview" id="landing-beach-preview" ref={panel} role="region"
            data-selected={Boolean(selected)} data-has-player={loadClip} aria-labelledby="landing-preview-title">
            <h3 id="landing-preview-title" ref={previewTitle} tabIndex={-1}>{selected?.name ?? t("landingChooseBeach")}</h3>
            {failed && <p role="alert">{t("landingWeeklyFailed")}</p>}
            {clip && !clipFailed && <p>{total(clip.shakas)}</p>}
            <p role="status" aria-atomic="true">{failed ? null : clipFailed
              ? t("landingBeachPin", { beach: selected?.name ?? "", state: t("landingClipUnavailable") })
              : clip ? t(playback, { beach: selected?.name ?? "" })
              : selected ? t("landingBeachPin", { beach: selected.name, state: t("landingWeeklyEmpty") }) : t("landingSelectPin")}</p>
            {failed && <button type="button" className="secondary" onClick={() => window.location.reload()}>{t("tryAgain")}</button>}
            {clip && selected && !selection?.loadClip && <button type="button" className="secondary"
              onClick={() => activate(selected.id, true)}>{t("landingPlayNearbyClip")}</button>}
            {clip && loadClip && <video key={clip.id} ref={attachVideo} src={`/api/landing-clip/${clip.id}`}
              aria-label={t("landingClipLabel", { beach: selected?.name ?? "" })} tabIndex={0}
              muted playsInline controls autoPlay={selection?.autoPlay} preload={selection?.autoPlay ? "auto" : "none"}
              onPlaying={(event) => updatePlayback(event.currentTarget, "landingClipPlaying")}
              onPause={(event) => updatePlayback(event.currentTarget, "landingClipPaused")}
              onEnded={(event) => updatePlayback(event.currentTarget, "landingClipManual")}
              onWaiting={(event) => updatePlayback(event.currentTarget, "landingClipLoading")}
              onCanPlay={(event) => {
                if (event.currentTarget.paused) updatePlayback(event.currentTarget, "landingClipManual");
              }}
              onError={(event) => {
                if (video.current !== event.currentTarget || selectedId.current !== selected?.id) return;
                if (document.activeElement === event.currentTarget) previewTitle.current?.focus({ preventScroll: true });
                setBrokenClip(clip.id);
              }} />}
            {selected && <button type="button" className="landing-preview-dismiss" aria-label={t("landingDismissPreview")}
              onClick={() => dismissSelection(true)}><span aria-hidden="true">×</span></button>}
            {selected && <div className="landing-preview-links">
              {clip && loadClip && <Link prefetch={false} href={`/media/${clip.id}`}>{t("landingOpenClip")}</Link>}
              <Link prefetch={false} href={`/gallery?edit=1&beach=${selected.id}`}>{t("landingFindBeachFootage")}</Link>
            </div>}
          </div>
        </div>
        <p className="landing-map-credit">{messageParts(t("landingMapCredit"), {
          land: <a key="land" href="https://www.naturalearthdata.com/about/terms-of-use/">Natural Earth</a>,
          points: <a key="points" href="https://www.openstreetmap.org/copyright">{t("mapCreditLink")}</a>,
        })}</p>
      </div>
      <div className="landing-map-options">
        <div className="landing-location">
          <p id="landing-location-note">{t("landingLocationPrivacy")}</p>
          <button type="button" className="secondary" aria-disabled={checking || undefined}
            aria-describedby="landing-location-note" onClick={locate}>{t("landingUseLocation")}</button>
          <div role="status" aria-atomic="true">{checking ? t("landingLocationChecking") : locationMessage
            ? t(locationMessage) : center && selected ? t("landingNearbyBeach", { beach: selected.name }) : null}</div>
        </div>
      </div>
    </section>
  );
}
