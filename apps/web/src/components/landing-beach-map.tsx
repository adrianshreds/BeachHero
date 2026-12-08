"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "@/lib/i18n/client";
import { messageParts, plural, type MessageKey } from "@/lib/i18n/messages";
import { nearestLandingBeach } from "@/lib/landing-beach";
import type { LandingBeach } from "@/lib/landing";
import { useSurfMap } from "@/lib/maps/use-surf-map";
import { previewInset } from "@/lib/maps/preview-inset";
import { PinSlot, layoutPins, SurfMapFrame, pinClass, useRescueFocus } from "./surf-map";

const HOVER_DELAY = 190;

type Selection = { id: string; autoPlay: boolean; center: boolean; loadClip: boolean };
type Playback = "landingClipLoading" | "landingClipPlaying" | "landingClipPaused" | "landingClipManual";

type Props = { beaches: LandingBeach[]; failed: boolean; apiKey: string | null };

export function LandingBeachMap({ beaches, failed, apiKey }: Props) {
  const locale = useLocale();
  const t = useTranslations();
  const [selection, setSelection] = useState<Selection | null>(null);
  const [brokenClip, setBrokenClip] = useState<string | null>(null);
  const [view, setView] = useState<"map" | "list">(apiKey ? "map" : "list");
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
  // The beach a keyboard close gave focus back to: brought into view once the preview has closed.
  const reveal = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const selected = beaches.find(({ id }) => id === selection?.id);
  const clip = !failed && selected?.clip ? selected.clip : null;
  const clipFailed = clip !== null && brokenClip === clip.id;
  const loadClip = Boolean(clip && selection?.loadClip && !clipFailed);
  const shouldPlay = loadClip && Boolean(selection?.autoPlay);
  const clipId = clip?.id;
  // Google shows only the surf beaches. Without a key, or when Google fails or refuses
  // the key, the plain list below is the whole picker and says so.
  const map = useSurfMap({ apiKey, pins: beaches, inset: previewInset });
  const placements = layoutPins(beaches, map.positions, map.size);
  const unavailable = map.status === "off" || map.status === "failed";
  const shownView = unavailable ? "list" : view;

  useRescueFocus(map.status === "failed", title);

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

  const centeredId = selection?.center ? selection.id : null;
  const centered = useRef<string | null>(null);
  const { status: mapStatus, zoomTo, reset } = map;
  useEffect(() => {
    if (mapStatus !== "ready" || centered.current === centeredId) return;
    const previous = centered.current;
    centered.current = centeredId;
    if (centeredId) zoomTo(centeredId);
    else if (previous) reset();
  }, [centeredId, mapStatus, zoomTo, reset]);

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

  const dismissSelection = useCallback((restoreFocus: boolean, keyboard = false) => {
    if (restoreFocus) {
      returningFocus.current = true;
      const origin = originPin.current?.isConnected ? originPin.current :
        section.current?.querySelector<HTMLButtonElement>(`button[data-beach="${selectedId.current}"]`);
      const back = origin ?? title.current;
      // No scrolling while the open preview is still in the layout: on a phone it can leave the beach above
      // the screen once it closes. From the keyboard, the beach is brought into view after that (below).
      back?.focus({ preventScroll: true });
      if (keyboard) reveal.current = back;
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
      dismissSelection(Boolean(panel.current?.contains(document.activeElement)), true);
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

  // Once the closed preview has left the layout, the focused beach is scrolled into view (only if it is off
  // screen, at once, and only while it still has focus: it never takes focus back or reopens).
  useEffect(() => {
    const element = reveal.current;
    if (!element || selection) return;
    reveal.current = null;
    requestAnimationFrame(() => {
      if (document.activeElement === element) element.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  });

  function activate(id: string, explicitPlay = false) {
    reveal.current = null;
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

  const center = selected && selection?.center ? selected : null;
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
    } else if (window.matchMedia("(max-width: 760px)").matches) {
      // On a phone the sheet is at the bottom of a tall map, so a tap near the top would leave it below the
      // screen. Bring it into view (without moving when it already is), unless the visitor wants less motion.
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      requestAnimationFrame(() => panel.current?.scrollIntoView({ block: "nearest", behavior: calm ? "auto" : "smooth" }));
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
      {unavailable ? <p className="landing-map-unavailable panel" role="status">{t("mapUnavailable")}</p> : (
        <div className="landing-map-switcher" role="group" aria-label={t("landingBeachView")}>
          <button className="secondary" type="button" aria-pressed={view === "map"} onClick={() => setView("map")}>{t("landingBeachMap")}</button>
          <button className="secondary" type="button" aria-pressed={view === "list"} onClick={() => setView("list")}>{t("landingBeachList")}</button>
        </div>
      )}
      <p className="landing-pin-hint" id="landing-pin-hint">{t("landingPinKeyboard")}</p>
      <div className="landing-map-frame" data-view={shownView}>
        <div className="landing-map-body">
          {apiKey && !unavailable ? (
            <SurfMapFrame container={map.container} loading={map.status === "loading"} label={t("mapRegion")}
              className="landing-map" hidden={shownView !== "map"} data-centered-beach={center ? center.id : undefined}>
              {map.status === "loading" ? <p className="landing-map-note" role="status">{t("mapLoading")}</p> : null}
              {beaches.map((beach) => (
                <PinSlot key={beach.id} point={map.positions[beach.id]} placement={placements[beach.id]} selected={selected?.id === beach.id}>
                  <button type="button" className={`${pinClass} landing-map-pin`}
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
                    }} onPointerLeave={stopHover}>{selected?.id === beach.id && <span aria-hidden="true">✓ </span>}{beach.name}</button>
                </PinSlot>
              ))}
            </SurfMapFrame>
          ) : null}
          {shownView === "list" ? <ul className="landing-map-list">{beaches.map((beach) => <li key={beach.id}>
            <button className="secondary" type="button" aria-label={pinName(beach)} aria-pressed={selected?.id === beach.id}
              data-beach={beach.id} aria-controls="landing-beach-preview" aria-describedby="landing-pin-hint"
              onFocus={(event) => focusPin(beach, event.currentTarget)}
              onClick={(event) => selectFromButton(beach, event.currentTarget, event.detail === 0)}>
              <span>{selected?.id === beach.id && <span aria-hidden="true">✓ </span>}{beach.name}</span>
              <span>{beachStatus(beach)}</span>
            </button>
          </li>)}</ul> : null}
          <div className="landing-preview" id="landing-beach-preview" ref={panel} role="region"
            data-selected={Boolean(selected)} data-has-player={loadClip} aria-labelledby="landing-preview-title">
            <h3 id="landing-preview-title" ref={previewTitle} tabIndex={-1}>{selected?.name ?? t("landingBeachPreview")}</h3>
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
              onClick={(event) => dismissSelection(true, event.detail === 0)}><span aria-hidden="true">×</span></button>}
            {selected && <div className="landing-preview-links">
              {clip && loadClip && <Link prefetch={false} href={`/media/${clip.id}`}>{t("landingOpenClip")}</Link>}
              <Link prefetch={false} href={`/gallery?edit=1&beach=${selected.id}`}>{t("landingFindBeachFootage")}</Link>
            </div>}
          </div>
        </div>
        <p className="landing-map-credit">{messageParts(t("mapCredit"), {
          source: <a key="source" href="https://www.openstreetmap.org/copyright">{t("mapCreditLink")}</a>,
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
