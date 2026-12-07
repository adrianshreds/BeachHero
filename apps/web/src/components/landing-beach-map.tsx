"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { useLocale, useTranslations } from "@/lib/i18n/client";
import { formatList, messageParts, plural, type MessageKey } from "@/lib/i18n/messages";
import { locationView, nearbyLandingBeaches, OSA_BEACH_IDS, type LocationOutcome, type MapView } from "@/lib/landing-beach";
import type { LandingBeach } from "@/lib/landing";
import { clusterPins, inCostaRica, LABEL_ZOOM, mergeClosest, type Group } from "@/lib/maps/cluster-pins";
import { isUsable, labelWidth, layoutLabels, type PinArea, type PinPlacement } from "@/lib/maps/place-pins";
import { placePopover, type Box, type PopoverPlacement } from "@/lib/maps/popover-place";
import { ATTRIBUTION_BAND, columnWidth, homeInset, zoomBox } from "@/lib/maps/preview-inset";
import { useSurfMap, type MapArea, type Motion } from "@/lib/maps/use-surf-map";
import { PinSlot, SurfMapFrame, pinClass, useRescueFocus } from "./surf-map";

// Hover intent (HERO-9); how long the pointer may be off both pin and player before a hovered player
// closes; how long keyboard focus rests on a pin before its player opens; the longest a location check
// may say "Locating…" (some browsers never answer when the prompt is dismissed).
const HOVER_DELAY = 190;
const LEAVE_GRACE = 300;
const FOCUS_DELAY = 300;
const WATCHDOG = 60_000;
// The only thing kept about the location question: that it was answered, for this tab only.
const ASKED_KEY = "beachhero.location-question";
const EDGE = 8;
const MINI_MAX = 320;
const COMPACT_MAP = 480;

// hover / focus: the mini player opened by resting on a pin. pinned: opened or kept by a click, tap,
// Enter or a player control. location: the nearest beach of a location result (no clip until a tap).
// list: chosen in the List view, which keeps the preview panel and its player.
type Source = "hover" | "focus" | "pinned" | "location" | "list";
type Selection = { id: string; source: Source; autoPlay: boolean; loadClip: boolean };
type Playback = "landingClipLoading" | "landingClipPlaying" | "landingClipPaused" | "landingClipManual" | "landingClipEnded";
type Located = { outcome: LocationOutcome; ids: string[] };
// How wide a beach label is drawn (the pill's 13px/650 text, the selection tick, padding and border),
// measured once per name, so a phone's narrow map is not filled by over-estimated labels.
let measureContext: CanvasRenderingContext2D | null | undefined;
const labelWidths = new Map<string, number>();
function measureLabel(name: string) {
  const known = labelWidths.get(name);
  if (known !== undefined) return known;
  if (measureContext === undefined) {
    measureContext = document.createElement("canvas").getContext("2d");
    if (measureContext) measureContext.font = "650 13px Geist, system-ui, sans-serif";
  }
  const width = measureContext ? Math.min(240, Math.ceil(measureContext.measureText(`✓ ${name}`).width) + 28 + 3 + 6) : labelWidth(name);
  labelWidths.set(name, width);
  return width;
}

// The room a group marker takes: its 48 px disc and the label pill under it.
const markerBox = ({ x, y }: { x: number; y: number }) => ({ left: x - 48, top: y - 30, right: x + 48, bottom: y + 66 });

type Shrink = { video: number; meta: boolean };
type Target = { view: MapView; ids: string[]; motion: Motion; expanded: string[] | null; key: number };

const MINI_SOURCES: readonly Source[] = ["hover", "focus", "pinned"];
const isMini = (selection: Selection | null) => Boolean(selection && MINI_SOURCES.includes(selection.source));
const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function readAsked() {
  try { return window.sessionStorage.getItem(ASKED_KEY) === "1"; } catch { return false; }
}
const noSubscription = () => () => undefined;
function writeAsked() {
  // Blocked storage only means the question comes back on the next load.
  try { window.sessionStorage.setItem(ASKED_KEY, "1"); } catch { /* nothing to keep */ }
}

type Props = { beaches: LandingBeach[]; failed: boolean; apiKey: string | null };

export function LandingBeachMap({ beaches, failed, apiKey }: Props) {
  const locale = useLocale();
  const t = useTranslations();
  const [selection, setSelection] = useState<Selection | null>(null);
  const [brokenClip, setBrokenClip] = useState<string | null>(null);
  const [view, setView] = useState<"map" | "list">(apiKey ? "map" : "list");
  const [playback, setPlayback] = useState<Playback>("landingClipManual");
  const [muted, setMuted] = useState(true);
  const [checking, setChecking] = useState(false);
  const [located, setLocated] = useState<Located | null>(null);
  // Unknown (null) while the server renders and hydrates: no question before the page can read sessionStorage.
  const storedAnswer = useSyncExternalStore(noSubscription, readAsked, () => null);
  const [answered, setAnswered] = useState(false);
  const asked = answered || storedAnswer;
  const [target, setTarget] = useState<Target>({ view: "world", ids: [], motion: "jump", expanded: null, key: 0 });
  const [announcement, setAnnouncement] = useState("");
  const [miniPlace, setMiniPlace] = useState<(PopoverPlacement & { shrink: Shrink | null; cut: number }) | null>(null);
  const [miniHeight, setMiniHeight] = useState(0);
  // UI-SPEC 7.1 shrink order when neither side has room: the video down to 96 px high, then (desktop) the meta line.
  const fullHeight = useRef(0);
  const sizedFor = useRef<string | null>(null);
  const [cardMakesRoom, setCardMakesRoom] = useState(false);
  const [asideFor, setAsideFor] = useState<number | null>(null);
  const [topHeight, setTopHeight] = useState(0);
  const [tick, setTick] = useState(0);

  const selectedId = useRef<string | null>(null);
  // The selection as event handlers and timers see it (they run after the render that set it).
  const current = useRef<Selection | null>(null);
  useLayoutEffect(() => { current.current = selection; }, [selection]);
  const locationRequest = useRef(0);
  const locationPending = useRef(false);
  const watchdog = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The pin the mouse entered but has not moved over yet. A pin that slides under a still pointer
  // (after a cluster expand or a flight) is not a choice; the first real move over it is.
  const entered = useRef<string | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const focusPlayer = useRef(false);
  const focusMini = useRef(false);
  // After a keyboard expand, the first beach; after "Show all beaches", the Costa Rica marker.
  const focusAfterMove = useRef<"pin" | "cluster" | null>(null);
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
  const miniTitle = useRef<HTMLHeadingElement>(null);
  const mini = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const side = useRef<HTMLDivElement>(null);
  const locateButton = useRef<HTMLButtonElement>(null);
  const originPin = useRef<HTMLButtonElement>(null);
  const returningFocus = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  // Room the phone's top card takes from the map. It does not change while a player is open, so
  // opening or closing a player never moves the map.
  const reservedTop = useRef(0);

  const selected = beaches.find(({ id }) => id === selection?.id);
  const clip = !failed && selected?.clip ? selected.clip : null;
  const clipFailed = clip !== null && brokenClip === clip.id;
  const loadClip = Boolean(clip && selection?.loadClip && !clipFailed);
  const shouldPlay = loadClip && Boolean(selection?.autoPlay);
  const clipId = clip?.id;

  // Google shows only the surf beaches, starting from the whole world. Without a key, or when Google
  // fails or refuses the key, the plain list is the whole picker and says so.
  const inset = useCallback((width: number) => homeInset(width, reservedTop.current), []);
  const map = useSurfMap({ apiKey, pins: beaches, inset, world: true });
  const unavailable = map.status === "off" || map.status === "failed";
  const shownView = unavailable ? "list" : view;
  const onMap = shownView === "map";
  const { status: mapStatus, show, refresh } = map;

  const matched = located?.outcome === "match" ? located.ids : [];
  // At world and regional zooms the beaches merge into one marker; from the coast on, each has a label.
  const visible = beaches.flatMap(({ id }) => {
    const point = map.positions[id];
    return point && isUsable(point, map.size) ? [{ id, x: point.x, y: point.y }] : [];
  });
  // Once the visitor opens a marker, its beaches stay apart near the zoom it reached (UI-SPEC 3.3, held
  // expanded); only crowding (below) merges them again, as it does when the visitor zooms far out.
  const held = Boolean(target.expanded) && map.zoom !== null && map.zoom >= LABEL_ZOOM - 1.5;
  const first = map.zoom === null ? { singles: [] as string[], clusters: [] as Group[] }
    : held ? { singles: visible.map(({ id }) => id), clusters: [] as Group[] } : clusterPins(visible, map.zoom);
  // Labels for the beaches on their own; while they cannot all be laid out cleanly, the closest merge.
  const points = Object.fromEntries(visible.map((point) => [point.id, point]));
  const labelArea = (groups: Group[]): PinArea => ({ ...map.size, margin: EDGE, width: measureLabel, center: true,
    blocked: map.size.w > 0 ? [zoomBox(map.size), ...groups.map(markerBox)] : [] });
  // A "Near you" tag makes a label wider: the layout reserves room for it.
  const labelled = (ids: string[]) => beaches.flatMap((beach) => ids.includes(beach.id) && points[beach.id]
    ? [{ ...points[beach.id], name: matched.includes(beach.id) ? `${beach.name} ${t("landingNearYou")}…` : beach.name }] : []);
  let grouping = { singles: first.singles, groups: first.clusters as Group[] };
  let labels = map.size.w > 0 && grouping.singles.length ? layoutLabels(labelled(grouping.singles), labelArea(grouping.groups), "left") : { placed: {}, clean: true };
  const firstClean = labels.clean;
  while (!labels.clean && grouping.singles.length > 0) {
    grouping = mergeClosest(grouping.singles, grouping.groups, points);
    labels = layoutLabels(labelled(grouping.singles), labelArea(grouping.groups), "left");
  }
  const singles = beaches.filter(({ id }) => grouping.singles.includes(id));
  const placements: Record<string, PinPlacement> = labels.placed;
  const miniId = onMap && selection && isMini(selection) && placements[selection.id] && !map.moving ? selection.id : null;
  const showCard = asked === false && mapStatus === "ready" && onMap && !checking && !located;
  const nearbyCards = matched.flatMap((id) => beaches.find((beach) => beach.id === id) ?? []);
  const framed = target.view === "area" || target.view === "osa";
  const compact = map.size.w > 0 && map.size.w <= COMPACT_MAP;
  // A narrow map whose opened beaches do not all fit beside the idle question card: the card steps aside
  // (hidden, not answered) until the map is sent somewhere else, as it does for a player (AC-46).
  if (compact && showCard && target.expanded && !firstClean && asideFor !== target.key) setAsideFor(target.key);
  const cardAside = asideFor === target.key && Boolean(target.expanded);

  useRescueFocus(map.status === "failed", title);

  // When the map fails after it was on the page (Google refuses the key or never draws), the list takes its
  // place. The section never gets shorter, and when the list needs more room while the gallery below is on
  // screen the page scrolls by that much, so a tap on its way to the gallery keeps its target. The browser's
  // own scroll anchoring may already have done it: only what is still off is made up.
  const lastHeight = useRef(0);
  const lastScroll = useRef(0);
  useEffect(() => {
    const read = () => { lastScroll.current = window.scrollY; };
    read();
    window.addEventListener("scroll", read, { passive: true });
    return () => window.removeEventListener("scroll", read);
  }, []);
  useLayoutEffect(() => {
    if (!unavailable && section.current) lastHeight.current = section.current.getBoundingClientRect().height;
  });
  useLayoutEffect(() => {
    const element = section.current;
    if (!element) return;
    if (!unavailable || lastHeight.current === 0) {
      element.style.minHeight = "";
      return;
    }
    element.style.minHeight = `${lastHeight.current}px`;
    const anchored = window.scrollY - lastScroll.current;
    const box = element.getBoundingClientRect();
    const moved = box.height - lastHeight.current - anchored;
    const bottomBefore = box.top + anchored + lastHeight.current;
    if (Math.abs(moved) >= 0.5 && bottomBefore < window.innerHeight) window.scrollBy({ top: moved, behavior: "instant" });
  }, [unavailable]);

  useEffect(() => {
    const element = video.current;
    if (!clipId || !shouldPlay || !element) return;
    // Set the media property before requesting playback, even on browsers
    // that apply the HTML autoplay attribute before React sets muted.
    element.muted = true;
    void element.play().catch(() => {
      if (video.current === element && element.paused && !element.error) setPlayback("landingClipManual");
    });
  }, [clipId, shouldPlay, miniId]);

  // The top card's height: on a phone it is room the map keeps free for it.
  useEffect(() => {
    const element = top.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setTopHeight(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (miniId || reservedTop.current === topHeight) return;
    reservedTop.current = topHeight;
    refresh();
  }, [topHeight, miniId, refresh]);

  // The map goes where the page last asked, once it can (a location answer may come before the map is drawn).
  const applied = useRef(-1);
  useEffect(() => {
    if (mapStatus !== "ready" || applied.current === target.key) return;
    applied.current = target.key;
    const present = (ids: readonly string[]) => ids.filter((id) => beaches.some((beach) => beach.id === id));
    let area: MapArea = { kind: "world" };
    if (target.expanded) area = { kind: "beaches", ids: present(target.expanded), maxZoom: 12 };
    else if (target.view === "osa") {
      // The Osa coast by ID; whatever Costa Rica beaches exist if both are missing.
      const osa = present(OSA_BEACH_IDS);
      area = { kind: "beaches", ids: osa.length ? osa : beaches.filter(({ position }) => inCostaRica(position)).map(({ id }) => id), maxZoom: 11 };
    } else if (target.view === "area") {
      const ids = present(target.ids);
      if (ids.length) area = { kind: "beaches", ids, maxZoom: 11 };
    }
    show(area, target.motion);
  }, [mapStatus, target, beaches, show]);

  const frameTo = useCallback((next: MapView, ids: string[], motion: Motion, expanded: string[] | null = null) => {
    setTarget((previous) => ({ view: next, ids, motion, expanded, key: previous.key + 1 }));
  }, []);

  const stopHover = useCallback(() => {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }, []);
  const stopLeave = useCallback(() => {
    if (leaveTimer.current !== null) clearTimeout(leaveTimer.current);
    leaveTimer.current = null;
  }, []);
  const stopFocusTimer = useCallback(() => {
    if (focusTimer.current !== null) clearTimeout(focusTimer.current);
    focusTimer.current = null;
  }, []);

  // Stopping also ends the download: without a source the element drops its request.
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
    if (watchdog.current !== null) clearTimeout(watchdog.current);
    watchdog.current = null;
  }, []);

  const cancelLocation = useCallback(() => {
    invalidateLocation();
    setChecking(false);
  }, [invalidateLocation]);

  const clearSelection = useCallback(() => {
    selectedId.current = null;
    stopHover();
    stopLeave();
    stopFocusTimer();
    stopVideo();
    setSelection(null);
    setBrokenClip(null);
    setAnnouncement("");
  }, [stopHover, stopLeave, stopFocusTimer, stopVideo]);

  // Closes the player or preview. Focus goes back to the beach it came from when it was inside.
  const dismissSelection = useCallback((restoreFocus: boolean) => {
    if (restoreFocus) {
      returningFocus.current = true;
      const origin = originPin.current?.isConnected ? originPin.current :
        section.current?.querySelector<HTMLButtonElement>(`button[data-beach="${selectedId.current}"]`);
      (origin ?? title.current)?.focus({ preventScroll: true });
      returningFocus.current = false;
    }
    clearSelection();
  }, [clearSelection]);

  // A location result is closed: the message goes and the map returns to the whole world. ×, Escape
  // and "Show all beaches" do this; only the focus target differs.
  const dismissLocation = useCallback((focus: "button" | "cluster" | null) => {
    cancelLocation();
    setLocated(null);
    if (current.current?.source === "location") clearSelection();
    frameTo("world", [], "jump");
    if (focus === "button") locateButton.current?.focus({ preventScroll: true });
    if (focus === "cluster") focusAfterMove.current = "cluster";
  }, [cancelLocation, clearSelection, frameTo]);

  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const open = current.current;
      if (open && open.source !== "location") {
        event.preventDefault();
        const active = document.activeElement;
        const inside = Boolean(mini.current?.contains(active) || panel.current?.contains(active)
          || (active instanceof HTMLElement && active.dataset.beach === open.id));
        dismissSelection(inside);
        if (locationPending.current) cancelLocation();
        return;
      }
      if (locationPending.current) { event.preventDefault(); cancelLocation(); return; }
      if (located || open) {
        event.preventDefault();
        const inPanel = panel.current?.contains(document.activeElement) || side.current?.contains(document.activeElement)
          || top.current?.contains(document.activeElement);
        dismissLocation(inPanel ? "button" : null);
      }
    }
    function visibilityChanged() {
      if (document.visibilityState !== "hidden") return;
      cancelLocation();
      video.current?.pause();
    }
    window.addEventListener("keydown", escape);
    window.addEventListener("pagehide", cancelLocation);
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("pagehide", cancelLocation);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [cancelLocation, dismissLocation, dismissSelection, located]);

  useEffect(() => () => { stopHover(); stopLeave(); stopFocusTimer(); invalidateLocation(); }, [stopHover, stopLeave, stopFocusTimer, invalidateLocation]);

  // A tap or click anywhere but the open player and the beach buttons closes the player.
  useEffect(() => {
    if (!miniId) return;
    function outside(event: PointerEvent) {
      const target = event.target as Element | null;
      if (!target || mini.current?.contains(target) || target.closest(".landing-map-pin, .landing-cluster")) return;
      dismissSelection(false);
    }
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [miniId, dismissSelection]);

  // A player whose beach left the visible map (panned away, merged into a marker) closes with it.
  const placed = Boolean(selection && placements[selection.id]);
  useEffect(() => {
    if (!isMini(current.current) || !onMap || mapStatus !== "ready" || map.moving || placed) return;
    clearSelection();
  }, [placed, onMap, mapStatus, map.moving, clearSelection]);

  // The player follows the page: scrolling or resizing places it again so it stays on screen.
  useEffect(() => {
    if (!miniId) return;
    let frame = 0;
    const again = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => setTick((value) => value + 1)); };
    window.addEventListener("scroll", again, { passive: true, capture: true });
    window.addEventListener("resize", again);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("scroll", again, true); window.removeEventListener("resize", again); };
  }, [miniId]);

  useEffect(() => {
    const element = mini.current;
    if (!miniId || !element) return;
    // The full height is learnt only from an unshrunk player; a shrunk one is measured for drawing.
    const observer = new ResizeObserver(() => {
      // A shrunk player adds back what it gave up.
      fullHeight.current = element.offsetHeight + Number(element.dataset.cut ?? 0);
      setMiniHeight(element.offsetHeight);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [miniId]);

  const anchor = miniId ? map.positions[miniId] : undefined;
  const shrink = miniPlace?.shrink ?? null;
  const miniWidth = Math.round(Math.min(MINI_MAX, Math.max(200, map.size.w * (compact ? 0.78 : 0.8))));
  // Before the first measurement: with a video, or the shorter empty / error card.
  const estimatedHeight = !(loadClip && clip) ? 150
    : compact ? Math.round(miniWidth * 9 / 16) + 60 : Math.round((miniWidth - 16) * 9 / 16) + 128;
  useLayoutEffect(() => {
    const frame = section.current?.querySelector<HTMLElement>(".landing-map");
    if (!miniId || !anchor || !frame) { setMiniPlace(null); setCardMakesRoom(false); fullHeight.current = 0; sizedFor.current = null; return; }
    // Another beach starts again from the full size.
    if (sizedFor.current !== miniId) {
      sizedFor.current = miniId;
      fullHeight.current = 0;
    }
    const box = frame.getBoundingClientRect();
    const local = (rect: DOMRect): Box => ({ left: rect.left - box.left, top: rect.top - box.top, right: rect.right - box.left, bottom: rect.bottom - box.top });
    // The part of the map on screen, less a margin and Google's logo and attribution along the bottom.
    const room: Box = {
      left: Math.max(0, -box.left) + EDGE, top: Math.max(0, -box.top) + EDGE,
      right: Math.min(box.width, window.innerWidth - box.left) - EDGE,
      bottom: Math.min(box.height - ATTRIBUTION_BAND, window.innerHeight - box.top - EDGE),
    };
    const pin = frame.querySelector<HTMLElement>(`button[data-beach="${miniId}"]`);
    const own = pin ? local(pin.getBoundingClientRect()) : undefined;
    // Google's zoom buttons at the bottom right, the result bar and the location or preview cards.
    const hard: Box[] = [zoomBox({ w: box.width, h: box.height })];
    const cards = [side.current, top.current?.querySelector<HTMLElement>(".landing-bar[data-empty='false']")]
      .flatMap((element) => {
        const rect = element?.getBoundingClientRect();
        return rect && rect.width > 0 && rect.height > 0 && rect.top < box.bottom && rect.bottom > box.top && rect.left < box.right && rect.right > box.left ? [local(rect)] : [];
      });
    hard.push(...cards);
    const card = top.current?.querySelector<HTMLElement>(".landing-ask");
    const question = card && !cardMakesRoom ? card.getBoundingClientRect() : null;
    const questionBox = question && question.width > 0 ? [local(question)] : [];
    // Other beach labels are spared when some position allows it.
    const others = [...frame.querySelectorAll<HTMLElement>(".landing-map-pin")].filter((element) => element !== pin).map((element) => local(element.getBoundingClientRect()));
    const w = Math.min(miniWidth, room.right - room.left);
    const full = fullHeight.current || estimatedHeight;
    const video = Math.round((w - 16) * 9 / 16);
    // Each size the player may take, largest first, and how much shorter than the full player it is.
    const sizes: { shrink: Shrink | null; cut: number }[] = [{ shrink: null, cut: 0 }];
    // Only a player with a video shrinks; the empty and error cards keep their message.
    const playable = Boolean(loadClip && clip);
    if (playable) for (const height of [128, 96]) if (video > height) sizes.push({ shrink: { video: height, meta: true }, cut: video - height });
    if (playable && !compact) sizes.push({ shrink: { video: Math.min(96, video), meta: false }, cut: Math.max(0, video - 96) + 24 });
    const attempts = [[...hard, ...questionBox, ...others], [...hard, ...questionBox]];
    for (const avoid of attempts) {
      for (const option of sizes) {
        const place = placePopover({ anchor, size: { w, h: full - option.cut }, box: room, own, avoid });
        if (!place.fits) continue;
        setMiniPlace({ ...place, shrink: option.shrink, cut: option.cut });
        return;
      }
    }
    // Only if nothing fits beside it does the idle question card step aside while the player is open.
    if (questionBox.length && !cardMakesRoom) { setCardMakesRoom(true); return; }
    const smallest = sizes[sizes.length - 1];
    setMiniPlace({ ...placePopover({ anchor, size: { w, h: full - smallest.cut }, box: room, own, avoid: hard }), shrink: smallest.shrink, cut: smallest.cut });
  }, [miniId, anchor, miniWidth, miniHeight, estimatedHeight, tick, showCard, located, checking, cardMakesRoom, compact, loadClip, clip]);

  // Enter on a beach moves focus into its player once the player is placed.
  useEffect(() => {
    if (miniId && miniPlace && focusMini.current) {
      focusMini.current = false;
      miniTitle.current?.focus({ preventScroll: true });
    }
  }, [miniId, miniPlace]);

  // Focus moves once the map has arrived: the first beach after a keyboard expand, the Costa Rica
  // marker after "Show all beaches".
  useEffect(() => {
    const want = focusAfterMove.current;
    if (!want || map.moving) return;
    const root = section.current;
    const element = want === "cluster" ? root?.querySelector<HTMLButtonElement>("button.landing-cluster")
      : root?.querySelector<HTMLButtonElement>("button.landing-map-pin");
    if (!element) return;
    focusAfterMove.current = null;
    returningFocus.current = true;
    element.focus({ preventScroll: true });
    returningFocus.current = false;
  });

  function activate(id: string, source: Source, explicitPlay = false) {
    stopHover();
    stopLeave();
    stopFocusTimer();
    cancelLocation();
    const open = current.current;
    if (open && selectedId.current === id && open.loadClip && open.source !== "location") {
      if (source === "pinned" && open.source !== "pinned") setSelection({ ...open, source });
      return;
    }
    stopVideo();
    selectedId.current = id;
    setBrokenClip(null);
    setMuted(true);
    focusPlayer.current = explicitPlay && source === "list";
    const autoPlay = explicitPlay || !calm();
    setPlayback(autoPlay ? "landingClipLoading" : "landingClipManual");
    setSelection({ id, source, loadClip: true, autoPlay });
    const beach = beaches.find((item) => item.id === id);
    if (beach && MINI_SOURCES.includes(source)) {
      const label = t("landingMiniLabel", { beach: beach.name });
      setAnnouncement(failed ? `${label}. ${t("landingWeeklyFailed")}` : beach.clip ? label : `${label}. ${t("landingWeeklyEmpty")}`);
    }
  }

  // Any use of the player keeps it open after the pointer leaves.
  const pinPlayer = () => {
    stopLeave();
    const open = current.current;
    if (open && (open.source === "hover" || open.source === "focus")) setSelection({ ...open, source: "pinned" });
  };

  const scheduleLeave = () => {
    stopLeave();
    if (current.current?.source !== "hover") return;
    leaveTimer.current = setTimeout(() => {
      leaveTimer.current = null;
      if (current.current?.source === "hover") clearSelection();
    }, LEAVE_GRACE);
  };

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
    function complete(next: Located) {
      if (!stillVisible()) return;
      cancelLocation();
      clearSelection();
      setLocated(next);
      const nextView = locationView(next.outcome);
      if (next.outcome === "match") {
        // A location match changes local presentation only. Loading the winner
        // would disclose the matched beach to the server through the clip ID.
        selectedId.current = next.ids[0];
        setPlayback("landingClipManual");
        setSelection({ id: next.ids[0], source: "location", loadClip: false, autoPlay: false });
      }
      // Near: a short flight to the beaches found. Far: straight to the Osa coast, no trip around the world.
      frameTo(nextView, next.ids, nextView === "area" ? "fly" : "jump");
    }
    setLocated(null);
    if (!navigator.geolocation) {
      complete({ outcome: "unavailable", ids: [] });
      return;
    }
    locationPending.current = true;
    setChecking(true);
    watchdog.current = setTimeout(() => complete({ outcome: "timeout", ids: [] }), WATCHDOG);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (!stillVisible()) return;
      // The reading is compared here and dropped: only public beach IDs go on.
      const result = nearbyLandingBeaches(coords, beaches);
      complete(result.kind === "match" ? { outcome: "match", ids: result.beachIds } : { outcome: result.kind, ids: [] });
    }, ({ code }) => complete({ outcome: code === 1 ? "denied" : code === 3 ? "timeout" : "unavailable", ids: [] }),
    { enableHighAccuracy: false, maximumAge: 0, timeout: 10_000 });
  }

  function answer(allow: boolean) {
    writeAsked();
    setAnswered(true);
    locateButton.current?.focus({ preventScroll: true });
    if (allow) locate();
  }

  const total = (shakas: number) => plural(locale, shakas, "landingWeeklyShakaOne", "landingWeeklyShakaOther");
  const beachStatus = ({ clip }: LandingBeach) =>
    failed ? t("landingPinUnavailable") : clip ? total(clip.shakas) : t("landingPinEmpty");
  const pinName = (beach: LandingBeach) => {
    const name = t("landingBeachPin", { beach: beach.name, state: beachStatus(beach) });
    return matched.includes(beach.id) ? `${name} · ${t("landingNearYou")}` : name;
  };
  const nameOf = (id: string) => beaches.find((beach) => beach.id === id)?.name ?? "";

  const outcomeKeys: Record<Exclude<LocationOutcome, "match" | "none">, MessageKey> = {
    imprecise: "landingLocationImprecise", denied: "landingLocationDenied", timeout: "landingLocationTimeout", unavailable: "landingLocationUnavailable",
  };
  const resultText = checking ? t("landingLocationChecking") : !located ? "" : located.outcome === "match"
    ? located.ids.length === 1 ? t("landingLocFound1", { beach: nameOf(located.ids[0]) })
      : located.ids.length === 2 ? t("landingLocFound2", { first: nameOf(located.ids[0]), second: nameOf(located.ids[1]) })
      : t("landingLocFoundMany", { count: located.ids.length })
    : located.outcome === "none" ? t(onMap ? "landingLocFar" : "landingLocFarList") : t(outcomeKeys[located.outcome]);
  const tone = checking || !located ? "info" : located.outcome === "match" ? "found" : located.outcome === "none" ? "info" : "failure";

  // List view: the preview panel, as before.
  const selectFromList = (beach: LandingBeach, button: HTMLButtonElement, keyboard: boolean) => {
    originPin.current = button;
    activate(beach.id, "list");
    if (keyboard) {
      previewTitle.current?.focus();
    } else if (window.matchMedia("(max-width: 760px)").matches) {
      requestAnimationFrame(() => panel.current?.scrollIntoView({ block: "nearest", behavior: calm() ? "auto" : "smooth" }));
    }
  };
  const focusListItem = (beach: LandingBeach, button: HTMLButtonElement) => {
    if (!returningFocus.current && button.matches(":focus-visible")) {
      originPin.current = button;
      activate(beach.id, "list");
    }
  };
  const updatePlayback = (element: HTMLVideoElement, next: Playback) => {
    if (video.current === element && selectedId.current === selected?.id) setPlayback(next);
  };
  const videoEvents = {
    onPlaying: (event: { currentTarget: HTMLVideoElement }) => updatePlayback(event.currentTarget, "landingClipPlaying"),
    onPause: (event: { currentTarget: HTMLVideoElement }) => {
      if (!event.currentTarget.ended) updatePlayback(event.currentTarget, "landingClipPaused");
    },
    onEnded: (event: { currentTarget: HTMLVideoElement }) => updatePlayback(event.currentTarget, "landingClipEnded"),
    onWaiting: (event: { currentTarget: HTMLVideoElement }) => updatePlayback(event.currentTarget, "landingClipLoading"),
    onCanPlay: (event: { currentTarget: HTMLVideoElement }) => {
      if (event.currentTarget.paused && !event.currentTarget.ended) updatePlayback(event.currentTarget, "landingClipManual");
    },
    onError: (event: { currentTarget: HTMLVideoElement }) => {
      const element = event.currentTarget;
      if (video.current !== element || selectedId.current !== selected?.id || !clip) return;
      if (document.activeElement === element) (miniTitle.current ?? previewTitle.current)?.focus({ preventScroll: true });
      setBrokenClip(clip.id);
    },
  };

  // Map view: pins open the mini player.
  const pinPointerEnter = (beach: LandingBeach, button: HTMLButtonElement) => {
    stopLeave();
    const open = current.current;
    if (open?.id === beach.id && isMini(open)) return;
    if (open?.source === "pinned") return;
    stopHover();
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = null;
      if (current.current?.source === "pinned") return;
      originPin.current = button;
      activate(beach.id, "hover");
    }, HOVER_DELAY);
  };
  const pinClick = (beach: LandingBeach, button: HTMLButtonElement, keyboard: boolean) => {
    const open = current.current;
    // A second tap or click on the beach of a kept player closes it.
    if (!keyboard && open?.id === beach.id && open.source === "pinned" && miniId === beach.id) {
      dismissSelection(false);
      return;
    }
    originPin.current = button;
    // Enter on a beach whose player is already open (after the focus rest) moves into it at once.
    if (keyboard && miniId === beach.id && miniPlace) {
      activate(beach.id, "pinned");
      miniTitle.current?.focus({ preventScroll: true });
      return;
    }
    if (keyboard) focusMini.current = true;
    activate(beach.id, "pinned");
  };
  const pinFocus = (beach: LandingBeach, button: HTMLButtonElement) => {
    stopFocusTimer();
    if (returningFocus.current || !button.matches(":focus-visible")) return;
    focusTimer.current = setTimeout(() => {
      focusTimer.current = null;
      if (document.activeElement !== button) return;
      const open = current.current;
      if (open?.id === beach.id && isMini(open)) return;
      originPin.current = button;
      activate(beach.id, "focus");
    }, FOCUS_DELAY);
  };
  // Keyboard focus that leaves both the beach and its player closes the player.
  const slotBlur = (slot: HTMLElement) => {
    stopFocusTimer();
    setTimeout(() => {
      const open = current.current;
      if (!document.hasFocus() || slot.contains(document.activeElement) || !isMini(open) || open?.source === "hover") return;
      if (document.activeElement?.closest(".landing-map-pin")) return;
      if (open?.id === slot.dataset.slot) clearSelection();
    }, 0);
  };
  const expand = (ids: string[]) => {
    // The marker goes away, so focus moves on to the first beach instead of falling to the page.
    focusAfterMove.current = "pin";
    setAnnouncement(t("landingClusterExpanded", { count: ids.length }));
    frameTo("world", [], "fly", ids);
  };

  const miniState = failed || clipFailed ? "error" : !clip ? "empty" : playback === "landingClipLoading" ? "loading"
    : playback === "landingClipPlaying" ? "playing" : playback === "landingClipEnded" ? "ended" : "paused";
  const togglePlay = () => {
    pinPlayer();
    const element = video.current;
    if (!element) return;
    if (element.paused || element.ended) void element.play().catch(() => setPlayback("landingClipManual"));
    else element.pause();
  };
  const toggleSound = () => {
    pinPlayer();
    const element = video.current;
    if (!element) return;
    element.muted = !muted;
    setMuted(!muted);
  };
  const retryClip = () => {
    pinPlayer();
    setBrokenClip(null);
    setPlayback("landingClipLoading");
    setSelection((open) => open && { ...open, autoPlay: true });
  };

  const renderMini = (beach: LandingBeach) => {
    const place = miniPlace;
    const point = map.positions[beach.id];
    const w = miniWidth;
    const h = miniHeight || estimatedHeight;
    const style = {
      width: w,
      left: place && point ? place.left - point.x : -w / 2,
      top: place && point ? place.top - point.y : -h - 30,
      visibility: place ? "visible" : "hidden",
      ...(shrink ? { "--mini-video": `${shrink.video}px` } : {}),
    } as CSSProperties;
    const above = place?.placement !== "below";
    const tipX = place && point ? point.x - place.left : w / 2;
    const base = above ? h - 1 : 1;
    const tipY = place ? (above ? h + place.reach : -place.reach) : base;
    const running = miniState === "playing" || miniState === "loading";
    const meta = miniState === "error" ? (failed ? t("landingWeeklyFailed") : t("landingClipUnavailable"))
      : miniState === "empty" ? t("landingWeeklyEmpty")
      : `${playback === "landingClipManual" ? t("landingClipManual") : t(playback, { beach: beach.name })} · ${total(clip?.shakas ?? 0)}`;
    return (
      <div ref={mini} className="landing-mini" id="landing-mini" data-mini-player={beach.id} data-placement={above ? "above" : "below"}
        data-state={miniState} data-compact={compact || undefined} data-shrink={shrink ? (shrink.meta ? "video" : "meta") : undefined} data-cut={miniPlace?.cut || undefined} role="group" aria-labelledby="landing-mini-title" style={style}
        onPointerEnter={stopLeave} onPointerLeave={(event) => { if (event.pointerType === "mouse") scheduleLeave(); }}
        onPointerDown={pinPlayer} onWheel={(event) => event.stopPropagation()}>
        {place && <svg className="landing-mini-pointer" aria-hidden="true" width={w} height={h}>
          <polygon points={`${place.pointer - 9},${base} ${place.pointer + 9},${base} ${tipX},${tipY}`} />
          <line x1={place.pointer - 8} y1={base} x2={place.pointer + 8} y2={base} />
        </svg>}
        <div className="landing-mini-head">
          <h3 id="landing-mini-title" ref={miniTitle} tabIndex={-1} aria-label={t("landingMiniLabel", { beach: beach.name })}>{beach.name}</h3>
        </div>
        {loadClip && clip ? <div className="landing-mini-screen">
          <video key={clip.id} ref={attachVideo} src={`/api/landing-clip/${clip.id}`}
            aria-label={t("landingClipLabel", { beach: beach.name })}
            muted playsInline autoPlay={selection?.autoPlay} preload={selection?.autoPlay ? "auto" : "metadata"}
            {...videoEvents} />
          {miniState !== "playing" ? <span className="landing-mini-glyph" aria-hidden="true">{miniState === "ended" ? "↻" : miniState === "loading" ? "" : "▶"}</span> : null}
        </div> : null}
        <p className="landing-mini-meta">{meta}</p>
        <div className="landing-mini-controls">
          {loadClip && clip ? <>
            <button type="button" className="landing-mini-button" onClick={togglePlay} onFocus={pinPlayer}
              aria-label={miniState === "ended" ? t("landingMiniReplay") : running ? t("landingMiniPause") : t("landingMiniPlay")}>
              <span aria-hidden="true">{miniState === "ended" ? "↻" : running ? "❚❚" : "▶"}</span></button>
            <button type="button" className="landing-mini-button" onClick={toggleSound} onFocus={pinPlayer}
              aria-label={muted ? t("landingMiniUnmute") : t("landingMiniMute")}>
              <span aria-hidden="true">{muted ? "🔇" : "🔊"}</span></button>
          </> : null}
          {clipFailed ? <button type="button" className="secondary" onClick={retryClip} onFocus={pinPlayer}>{t("tryAgain")}</button> : null}
          {failed ? <button type="button" className="secondary" onClick={() => window.location.reload()} onFocus={pinPlayer}>{t("tryAgain")}</button> : null}
          <Link prefetch={false} className="landing-mini-open" href={`/gallery?edit=1&beach=${beach.id}`} onFocus={pinPlayer}>{t("landingMiniOpenBeach")}</Link>
          <button type="button" className="landing-mini-close" aria-label={t("landingMiniClose")}
            onClick={() => dismissSelection(true)}><span aria-hidden="true">×</span></button>
        </div>
      </div>
    );
  };

  const panelSelection = !onMap ? selection : null;
  const panelBeach = panelSelection ? selected : undefined;
  const panelFromLocation = panelSelection?.source === "location";
  const panelText = failed ? null : panelBeach && clipFailed
    ? t("landingBeachPin", { beach: panelBeach.name, state: t("landingClipUnavailable") })
    : panelBeach && clip ? t(playback, { beach: panelBeach.name })
    : panelBeach ? t("landingBeachPin", { beach: panelBeach.name, state: t("landingWeeklyEmpty") }) : t("landingSelectPin");
  // On the map the idle preview text waits until the question is answered (or known answered), so the card
  // appearing when the map is ready does not move the page under a finger.
  const previewHidden = (onMap && (asked !== true || showCard || nearbyCards.length > 0)) || (!onMap && nearbyCards.length > 0 && !panelBeach);
  const centred = matched[0];

  const clusterNames = (ids: string[], sub = false) => {
    const members = ids.flatMap((id) => beaches.find((beach) => beach.id === id) ?? []);
    const count = members.length;
    if ((!sub || count === beaches.length) && members.every(({ position }) => inCostaRica(position))) {
      const place = t("landingPlaceCostaRica");
      return { label: t("landingClusterLabel", { place, count }), name: t("landingClusterName", { place, count }) };
    }
    return { label: t("landingClusterLabelN", { count }), name: t("landingClusterNameN", { count, names: formatList(locale, members.map(({ name }) => name)) }) };
  };

  return (
    <section className="landing-beaches" ref={section} aria-labelledby="landing-beaches-heading">
      <div className="landing-map-heading">
        <h2 id="landing-beaches-heading" ref={title} tabIndex={-1}>{t("landingChooseBeach")}</h2>
        <p>{t("landingWeeklyHelp")}</p>
      </div>
      <p className="landing-pin-hint" id="landing-pin-hint">{t("landingPinKeyboard")}{onMap ? <> {t("landingMapHint")}</> : null}</p>
      {unavailable ? <p className="landing-map-unavailable panel" role="status">{t("mapUnavailable")}</p> : (
        <div className="landing-map-switcher" role="group" aria-label={t("landingBeachView")}>
          <button className="secondary" type="button" aria-pressed={view === "map"} onClick={() => {
            if (view !== "map") { if (current.current?.source !== "location") clearSelection(); setView("map"); }
          }}>{t("landingBeachMap")}</button>
          <button className="secondary" type="button" aria-pressed={view === "list"} onClick={() => {
            if (view !== "list") { if (current.current?.source !== "location") clearSelection(); setView("list"); }
          }}>{t("landingBeachList")}</button>
        </div>
      )}
      <div className="landing-map-frame" data-view={shownView}
        style={{ "--column": `${columnWidth(map.size.w || 1000)}px`, "--top-height": `${topHeight}px` } as CSSProperties}>
        <div className="landing-map-body">
          <div className="landing-top" ref={top} data-filled={showCard || Boolean(resultText) || undefined}>
            {showCard ? (
              <div className="landing-ask" role="group" aria-labelledby="landing-ask-title" aria-describedby="landing-ask-note" hidden={(cardMakesRoom && Boolean(miniId)) || cardAside}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return;
                  event.preventDefault();
                  event.stopPropagation();
                  answer(false);
                }}>
                <h3 id="landing-ask-title">{t("landingLocQTitle")}</h3>
                <p id="landing-ask-note">{t("landingLocQBody")}</p>
                <div className="landing-ask-actions">
                  <button type="button" className="landing-ask-allow" aria-label={t("landingLocQAllowName")} onClick={() => answer(true)}>{t("landingLocQAllow")}</button>
                  <button type="button" className="secondary" onClick={() => answer(false)}>{t("landingLocQLater")}</button>
                </div>
              </div>
            ) : null}
            {/* The page's one polite live region for the location check: always present, empty when unused. */}
            <div className="landing-bar" data-empty={!resultText} data-tone={tone}>
              <p role="status" aria-atomic="true">{resultText ? <><span className="landing-bar-icon" aria-hidden="true">
                {tone === "found" ? "✓" : tone === "failure" ? "!" : "ℹ\uFE0E"}</span>{resultText}</> : null}</p>
              {located ? <button type="button" className="landing-bar-dismiss" aria-label={t("landingLocDismiss")} onClick={() => dismissLocation("button")}>
                <span aria-hidden="true">×</span></button> : null}
              {located && framed && onMap ? <button type="button" className="secondary landing-show-all" onClick={() => dismissLocation("cluster")}>
                {t("landingShowAll")}</button> : null}
            </div>
          </div>
          {apiKey && !unavailable ? (
            <SurfMapFrame container={map.container} loading={map.status === "loading"} label={t("mapRegion")}
              className="landing-map" hidden={shownView !== "map"} data-centered-beach={centred}
              data-map-view={target.view} data-map-zoom={map.zoom ?? undefined} data-expanded={target.expanded ? "true" : undefined}
              data-moving={map.moving || undefined}>
              {map.status === "loading" ? <p className="landing-map-note" role="status">{t("mapLoading")}</p> : null}
              {grouping.groups.map((cluster) => {
                const { label, name } = clusterNames(cluster.ids, cluster.sub);
                return (
                  <div key={cluster.ids.join(" ")} className="landing-cluster-slot" style={{ left: cluster.x, top: cluster.y }}>
                    <button type="button" className="landing-cluster" data-cluster={cluster.ids.join(" ")}
                      aria-label={name} onClick={() => expand(cluster.ids)}>
                      <span className="landing-cluster-count" aria-hidden="true">{cluster.ids.length}</span>
                      <span className="landing-cluster-label" aria-hidden="true">{label}</span>
                    </button>
                  </div>
                );
              })}
              {singles.map((beach) => (
                <PinSlot key={beach.id} point={map.positions[beach.id]} placement={placements[beach.id]} selected={miniId === beach.id || centred === beach.id}
                  data-slot={beach.id} onBlur={(event) => slotBlur(event.currentTarget)}>
                  <button type="button" className={`${pinClass} landing-map-pin`}
                    aria-label={pinName(beach)} aria-expanded={miniId === beach.id} aria-controls={miniId === beach.id ? "landing-mini" : undefined}
                    aria-describedby="landing-pin-hint" data-beach={beach.id} data-selected={centred === beach.id || miniId === beach.id}
                    onClick={(event) => pinClick(beach, event.currentTarget, event.detail === 0)}
                    onFocus={(event) => pinFocus(beach, event.currentTarget)}
                    onPointerEnter={(event) => { if (event.pointerType === "mouse") entered.current = beach.id; }}
                    onPointerMove={(event) => {
                      if (event.pointerType !== "mouse" || entered.current !== beach.id) return;
                      entered.current = null;
                      pinPointerEnter(beach, event.currentTarget);
                    }}
                    onPointerLeave={(event) => { entered.current = null; stopHover(); if (event.pointerType === "mouse") scheduleLeave(); }}>
                    {(miniId === beach.id || centred === beach.id) && <span aria-hidden="true">✓ </span>}{beach.name}
                    {matched.includes(beach.id) ? <span className="landing-near-tag" aria-hidden="true">{t("landingNearYou")}</span> : null}</button>
                  {miniId === beach.id ? renderMini(beach) : null}
                </PinSlot>
              ))}
              {/* The player's own polite status: "Preview of …" once per opening. */}
              <p className="visually-hidden" role="status">{onMap ? announcement : ""}</p>
            </SurfMapFrame>
          ) : null}
          {shownView === "list" ? <ul className="landing-map-list">{beaches.map((beach) => <li key={beach.id}>
            <button className="secondary" type="button" aria-label={pinName(beach)} aria-pressed={selected?.id === beach.id || matched.includes(beach.id)}
              data-beach={beach.id} aria-controls="landing-beach-preview" aria-describedby="landing-pin-hint"
              onFocus={(event) => focusListItem(beach, event.currentTarget)}
              onClick={(event) => selectFromList(beach, event.currentTarget, event.detail === 0)}>
              <span>{(selected?.id === beach.id || matched.includes(beach.id)) && <span aria-hidden="true">✓ </span>}{beach.name}
                {matched.includes(beach.id) ? <span className="landing-near-tag" aria-hidden="true">{t("landingNearYou")}</span> : null}</span>
              <span>{beachStatus(beach)}</span>
            </button>
          </li>)}</ul> : null}
          <div className="landing-side" ref={side}>
            {nearbyCards.length > 0 ? (
              <ul className="landing-nearby" aria-label={t("landingNearYou")}>{nearbyCards.map((beach) => (
                <li key={beach.id} className="landing-nearby-card" data-nearby={beach.id} data-selected={beach.id === centred}>
                  <h3>{beach.id === centred && <span aria-hidden="true">✓ </span>}{beach.name}<span className="landing-near-tag">{t("landingNearYou")}</span></h3>
                  <p>{failed ? t("landingWeeklyFailed") : beach.clip ? total(beach.clip.shakas) : t("landingWeeklyEmpty")}</p>
                  <div className="landing-nearby-actions">
                    {!failed && beach.clip ? <button type="button" className="secondary" onClick={() => {
                      const button = section.current?.querySelector<HTMLButtonElement>(`button.landing-map-pin[data-beach="${beach.id}"]`);
                      if (onMap && button) { originPin.current = button; focusMini.current = true; activate(beach.id, "pinned", true); }
                      else activate(beach.id, "list", true);
                    }}>{t("landingPlayNearbyClip")}</button> : null}
                    {failed ? <button type="button" className="secondary" onClick={() => window.location.reload()}>{t("tryAgain")}</button> : null}
                    <Link prefetch={false} href={`/gallery?edit=1&beach=${beach.id}`}>{t("landingFindBeachFootage")}</Link>
                  </div>
                </li>
              ))}</ul>
            ) : null}
            <div className="landing-preview" id="landing-beach-preview" ref={panel} role="region" hidden={previewHidden}
              data-selected={Boolean(panelBeach)} data-has-player={!onMap && loadClip} aria-labelledby="landing-preview-title">
              <h3 id="landing-preview-title" ref={previewTitle} tabIndex={-1}>{panelBeach?.name ?? t("landingBeachPreview")}</h3>
              {failed && <p role="alert">{t("landingWeeklyFailed")}</p>}
              {panelBeach && clip && !clipFailed && <p>{total(clip.shakas)}</p>}
              {/* A location result is announced once, by the result bar; the panel only shows it. */}
              <p role="status" aria-atomic="true">{panelFromLocation ? null : panelText}</p>
              {panelFromLocation && <p>{panelText}</p>}
              {failed && <button type="button" className="secondary" onClick={() => window.location.reload()}>{t("tryAgain")}</button>}
              {!onMap && clip && panelBeach && !panelSelection?.loadClip && <button type="button" className="secondary"
                onClick={() => activate(panelBeach.id, "list", true)}>{t("landingPlayNearbyClip")}</button>}
              {!onMap && clip && loadClip && <video key={clip.id} ref={attachVideo} src={`/api/landing-clip/${clip.id}`}
                aria-label={t("landingClipLabel", { beach: panelBeach?.name ?? "" })} tabIndex={0}
                muted playsInline controls autoPlay={selection?.autoPlay} preload={selection?.autoPlay ? "auto" : "none"} {...videoEvents} />}
              {panelBeach && <button type="button" className="landing-preview-dismiss" aria-label={t("landingDismissPreview")}
                onClick={() => (panelFromLocation ? dismissLocation("button") : dismissSelection(true))}><span aria-hidden="true">×</span></button>}
              {panelBeach && <div className="landing-preview-links">
                {clip && loadClip && <Link prefetch={false} href={`/media/${clip.id}`}>{t("landingOpenClip")}</Link>}
                <Link prefetch={false} href={`/gallery?edit=1&beach=${panelBeach.id}`}>{t("landingFindBeachFootage")}</Link>
              </div>}
            </div>
          </div>
        </div>
        <p className="landing-map-credit">{messageParts(t("mapCredit"), {
          source: <a key="source" href="https://www.openstreetmap.org/copyright">{t("mapCreditLink")}</a>,
        })}</p>
      </div>
      <div className="landing-map-options">
        <div className="landing-location">
          <button type="button" className="secondary" ref={locateButton} aria-disabled={checking || undefined}
            aria-describedby="landing-location-note" onClick={locate}>{t("landingUseLocation")}</button>
          <p id="landing-location-note">{t("landingLocationPrivacy")}</p>
        </div>
      </div>
    </section>
  );
}
