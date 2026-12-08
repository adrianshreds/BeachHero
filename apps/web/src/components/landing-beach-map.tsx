"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { useLocale, useTranslations } from "@/lib/i18n/client";
import { formatList, messageParts, plural, type MessageKey } from "@/lib/i18n/messages";
import { locationView, nearbyLandingBeaches, OSA_BEACH_IDS, type LocationOutcome, type MapView } from "@/lib/landing-beach";
import type { LandingBeach } from "@/lib/landing";
import { clusterPins, inCostaRica, LABEL_ZOOM, mergeUntilClean, type Group } from "@/lib/maps/cluster-pins";
import { isUsable, labelWidth, layoutLabels, type PinArea, type PinPlacement } from "@/lib/maps/place-pins";
import { placePopover, type Box, type PopoverPlacement } from "@/lib/maps/popover-place";
import { ATTRIBUTION_BAND, columnWidth, homeInset, zoomBox } from "@/lib/maps/preview-inset";
import { useSurfMap, type MapArea, type Motion } from "@/lib/maps/use-surf-map";
import { worldStage } from "@/lib/maps/camera";
import { clusterSpots, SPOT_ZOOM, SURF_SPOT_CATALOGUE_URL, SURF_SPOTS, type SurfSpot } from "@/lib/maps/surf-spots";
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
// Half a beach dot (place-pins.ts): a dot this far inside the map keeps its button.
const DOT_HALF = 9;
const MINI_MAX = 320;
const COMPACT_MAP = 480;
// A surf beach chosen in the List is shown at this zoom, where it has its own marker.
const SPOT_FOCUS_ZOOM = 12;
// A surf beach card on the map sits 48 px up (clear of Google's attribution) and keeps this gap above it.
const SPOT_CARD_GAP = 8;
// The space kept above and below the map and its surf beach card when they are brought into view together.
const SPOT_VIEW_MARGIN = 8;
// The band the map must keep for the beach's own marker (44 px) between the cards at its top and the card at
// its foot; with less, the card goes below the map instead.
const SPOT_MARKER_ROOM = 96;
// How far a pointer may move and still be a tap (not the start of a pan).
const TAP_SLOP = 10;
// The narrower player a phone falls back to when the usual one has no room.
const NARROW_MINI = 200;

// hover / focus: the mini player opened by resting on a pin. pinned: opened or kept by a click, tap,
// Enter or a player control. location: the nearest beach of a location result (no clip until a tap).
// list: chosen in the List view, which keeps the preview panel and its player.
type Source = "hover" | "focus" | "pinned" | "location" | "list";
type Offset = { x: number; y: number };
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
// Focus is still where a press left it: on that element, or on the page because that element went away.
const focusStayed = (from: Element | null) => {
  const active = document.activeElement;
  return active === from || !active || active === document.body || !from?.isConnected;
};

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
  // The surf beach (no clips) whose card is open on the map.
  const [openSpot, setOpenSpot] = useState<string | null>(null);
  // What opened it (a marker, or a row in the List), for focus on close; whether its heading takes focus
  // once it shows; a spot from the List the map still has to go to; and whether the card is too tall for
  // the map and sits below it, in the page (enlarged text, a short phone).
  const spotOrigin = useRef<{ element: HTMLElement; from: "map" | "list" } | null>(null);
  const spotFocus = useRef(false);
  const [spotGoal, setSpotGoal] = useState<string | null>(null);
  const [spotBelow, setSpotBelow] = useState(false);
  const spotCardBox = useRef<HTMLDivElement>(null);
  const spotHeading = useRef<HTMLHeadingElement>(null);
  const mapSwitch = useRef<HTMLButtonElement>(null);
  const listSwitch = useRef<HTMLButtonElement>(null);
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
  const [miniPlace, setMiniPlace] = useState<(PopoverPlacement & { width: number; shrink: Shrink | null; cut: number }) | null>(null);
  const [miniHeight, setMiniHeight] = useState(0);
  // UI-SPEC 7.1 shrink order when neither side has room: the video down to 96 px high, then (desktop) the meta line.
  const fullHeight = useRef(0);
  const sizedFor = useRef<string | null>(null);
  const [cardMakesRoom, setCardMakesRoom] = useState(false);
  const [barMakesRoom, setBarMakesRoom] = useState(false);
  // No room for the player anywhere it may go: it waits until there is.
  const [miniDeferred, setMiniDeferred] = useState(false);
  // The beach the map last moved for to make room for its player, and by how much in all (undone on close).
  const nudged = useRef<{ for: string | null; tries: number; by: Offset }>({ for: null, tries: 0, by: { x: 0, y: 0 } });
  const scrolledFor = useRef<string | null>(null);
  // The map on its way into view for one player: the steps after it wait for the final room. One owner at a
  // time; switching beaches, closing the player or leaving the page stops it (`stopScroll`).
  const pendingScroll = useRef<{ for: string; stop: () => void } | null>(null);
  const stopScroll = useCallback(() => {
    pendingScroll.current?.stop();
    pendingScroll.current = null;
  }, []);
  // A nearby card's Play whose pin is off the map or inside a group: the map goes back to the beaches found
  // and the clip opens on the pin there (or, if the pin never comes clear, in the List view).
  // `key`: the map target it asked for; any other target (Show all beaches, dismiss, a new location answer)
  // cancels it, as do the List view, another choice, a press or a wheel anywhere (a new input, before any clip
  // is requested), and leaving the page.
  // `moved`: the visitor has navigated by keyboard since (see `navigate`): the player still opens with its pin,
  // but it may no longer scroll the page or move the map to find room, and it no longer falls back to the List.
  const pendingPlay = useRef<{ id: string; key: number; from: Element | null; moved: boolean; timer: ReturnType<typeof setTimeout> } | null>(null);
  const stopPendingPlay = useCallback(() => {
    if (pendingPlay.current) clearTimeout(pendingPlay.current.timer);
    pendingPlay.current = null;
  }, []);
  useEffect(() => () => { stopScroll(); stopPendingPlay(); }, [stopScroll, stopPendingPlay]);
  // The beach the visitor just chose whose player has not been shown yet. Only for it may the page bring the
  // map into view or the map move to make room; once the player is shown, or the visitor's hand is back on the
  // page (a press, a touch scroll, a wheel), nothing moves by itself for that choice any more.
  const fresh = useRef<string | null>(null);
  // Until its player is first shown (also while it waits out of sight for room), the chosen beach has requested
  // no clip: its video comes with the shown player. A new input drops that choice, as it drops a Play still
  // waiting for its pin.
  const unshown = useRef<string | null>(null);
  // The beach whose player has been on screen for the current selection.
  const shownFor = useRef<string | null>(null);
  // Stops the page's own smooth scroll, if one is running, on the frame on screen.
  const ownScroll = useRef<(() => void) | null>(null);
  // Scrolls the page until an element is in view, as "nearest" does: the least scroll that shows it whole (its
  // top if it is taller than the screen). Smooth unless the visitor asked for less motion, frame by frame, so it
  // can stop exactly where it is: a press or a wheel does that (see `input`). `done` runs once it has arrived
  // (not when stopped). Returns the stop.
  const scrollPage = useCallback((element: Element, done?: () => void) => {
    ownScroll.current?.();
    const box = element.getBoundingClientRect();
    const delta = box.top < 0 || box.height > window.innerHeight ? box.top : box.bottom > window.innerHeight ? box.bottom - window.innerHeight : 0;
    const from = window.scrollY;
    const to = Math.max(0, Math.min(from + delta, document.documentElement.scrollHeight - window.innerHeight));
    if (Math.abs(to - from) < 1 || calm()) {
      if (Math.abs(to - from) >= 1) window.scrollTo({ left: window.scrollX, top: to, behavior: "instant" });
      done?.();
      return () => {};
    }
    const start = performance.now();
    const duration = Math.min(600, 200 + Math.abs(to - from) / 2);
    const stop = () => {
      cancelAnimationFrame(frame);
      if (ownScroll.current === stop) ownScroll.current = null;
    };
    let frame = requestAnimationFrame(function step(now) {
      const progress = Math.min(1, (now - start) / duration);
      window.scrollTo({ left: window.scrollX, top: from + (to - from) * (1 - (1 - progress) ** 3), behavior: "instant" });
      if (progress < 1) { frame = requestAnimationFrame(step); return; }
      if (ownScroll.current === stop) ownScroll.current = null;
      done?.();
    });
    ownScroll.current = stop;
    return stop;
  }, []);
  useEffect(() => () => ownScroll.current?.(), []);
  const [asideFor, setAsideFor] = useState<number | null>(null);
  const [topHeight, setTopHeight] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const [bodyWidth, setBodyWidth] = useState(0);
  const [tick, setTick] = useState(0);

  const selectedId = useRef<string | null>(null);
  // The selection as event handlers and timers see it (they run after the render that set it).
  const current = useRef<Selection | null>(null);
  // A choice made but not rendered yet (`current` catches up only when it is): a press in between still drops it.
  const queued = useRef<Selection | null>(null);
  // The beach whose waiting Play fell back to the List, while that switch and its player are queued: still the
  // Play's own request, so a press or keyboard navigation in between cancels both.
  const fallback = useRef<string | null>(null);
  useLayoutEffect(() => { current.current = selection; queued.current = null; fallback.current = null; }, [selection]);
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
  // Enter or a Play moves focus into the player once it is placed, if focus is still where that press left it
  // (`from`): a visitor who has tabbed on meanwhile keeps their place.
  const focusMini = useRef<{ from: Element | null } | null>(null);
  // After a keyboard expand, the first beach; after "Show all beaches", the Costa Rica marker.
  const focusAfterMove = useRef<"pin" | "cluster" | null>(null);
  const attachVideo = useCallback((element: HTMLVideoElement | null) => {
    // A player that leaves the page (its pin panned away or merged, the view switched) stops here, on its
    // way out: without a source the element drops its download (AC-37), whatever removed it.
    const leaving = video.current;
    if (leaving && leaving !== element) {
      leaving.pause();
      leaving.removeAttribute("src");
      leaving.load();
    }
    video.current = element;
    if (element && focusPlayer.current) {
      focusPlayer.current = false;
      // A Play that fell back to the List can leave its player far below the screen: it comes into view (once,
      // instantly) before it takes focus, so focus never lands off screen (WCAG 2.4.11).
      element.scrollIntoView({ block: "nearest", behavior: "instant" });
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
  // A control focused by a keyboard action that changes the layout (Allow, Not now, dismissing a location
  // result): once the check and the map have settled, it is brought into view (WCAG 2.4.7).
  const reveal = useRef<HTMLElement | null>(null);
  // The beach a closed player gives focus back to: if re-layout drops that focus, it returns by beach ID.
  const focusBack = useRef<{ id: string; until: number } | null>(null);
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
  // A staged world (below) has the desktop's cards beside it, not over it.
  const staged = useRef(false);
  const inset = useCallback((width: number) => {
    const covered = homeInset(width, reservedTop.current);
    return staged.current ? { ...covered, right: 0 } : covered;
  }, []);
  const map = useSurfMap({ apiKey, pins: beaches, inset, world: true, spots: SURF_SPOTS });
  const unavailable = map.status === "off" || map.status === "failed";
  const shownView = unavailable ? "list" : view;
  const onMap = shownView === "map";
  const { status: mapStatus, show, refresh, nudge, zoomAt } = map;

  const matched = located?.outcome === "match" ? located.ids : [];
  // At world and regional zooms the beaches merge into one marker; from the coast on, each has a label.
  // A dot under Google's zoom buttons is not a usable beach on the map (the List view still has it).
  const controls = map.size.w > 0 ? [zoomBox(map.size)] : [];
  const visible = beaches.flatMap(({ id }) => {
    const point = map.positions[id];
    return point && isUsable(point, { ...map.size, blocked: controls }) ? [{ id, x: point.x, y: point.y }] : [];
  });
  // Once the visitor opens a marker, its beaches stay apart near the zoom it reached (UI-SPEC 3.3, held
  // expanded); only crowding (below) merges them again, as it does when the visitor zooms far out.
  const held = Boolean(target.expanded) && map.zoom !== null && map.zoom >= LABEL_ZOOM - 1.5;
  const first = map.zoom === null ? { singles: [] as string[], clusters: [] as Group[] }
    : held ? { singles: visible.map(({ id }) => id), clusters: [] as Group[] } : clusterPins(visible, map.zoom);
  // Labels for the beaches on their own; while they cannot all be laid out cleanly, the closest merge.
  const points = Object.fromEntries(visible.map((point) => [point.id, point]));
  const labelArea = (groups: Group[]): PinArea => ({ ...map.size, margin: EDGE, width: measureLabel, center: true,
    blocked: map.size.w > 0 ? [...controls, ...groups.map(markerBox)] : [] });
  // A "Near you" tag makes a label wider: the layout reserves room for it. When the tags alone would crowd
  // the beaches together (a narrow phone, a longer language), the map's labels go without them: the cards
  // and each button's name still say it.
  const labelled = (ids: string[], tags: boolean) => beaches.flatMap((beach) => ids.includes(beach.id) && points[beach.id]
    ? [{ ...points[beach.id], name: tags && matched.includes(beach.id) ? `${beach.name} ${t("landingNearYou")}…` : beach.name }] : []);
  const layout = (ids: string[], groups: Group[]) => {
    if (!(map.size.w > 0 && ids.length)) return { placed: {} as Record<string, PinPlacement>, clean: true, tags: true };
    const tagged = { ...layoutLabels(labelled(ids, true), labelArea(groups), "left"), tags: true };
    if (tagged.clean || !ids.some((id) => matched.includes(id))) return tagged;
    const plain = { ...layoutLabels(labelled(ids, false), labelArea(groups), "left"), tags: false };
    return plain.clean ? plain : tagged;
  };
  // The beaches a near or Osa view went to keep their own buttons (they are why the map went there), as
  // does the beach whose player is open.
  const kept = [...(target.view === "area" || target.view === "osa" ? target.ids : []), ...(isMini(selection) && selection ? [selection.id] : [])];
  const { labels, firstClean, ...grouping } = mergeUntilClean(first.singles, first.clusters as Group[], points, layout, kept);
  const singles = beaches.filter(({ id }) => grouping.singles.includes(id));
  const placements: Record<string, PinPlacement> = labels.placed;
  const miniId = onMap && selection && isMini(selection) && placements[selection.id] && !map.moving ? selection.id : null;
  const showCard = asked === false && mapStatus === "ready" && onMap && !checking && !located;
  const nearbyCards = matched.flatMap((id) => beaches.find((beach) => beach.id === id) ?? []);
  const framed = target.view === "area" || target.view === "osa";
  // The opening world view shows the world once: the map is a square as large as the room the cards leave,
  // centred in it, until the visitor zooms in or opens a view of some beaches; then it fills its frame again.
  const room = bodyWidth > 0 && map.size.h > 0 ? homeInset(bodyWidth, topHeight) : null;
  const square = room ? worldStage({ w: bodyWidth, h: map.size.h }, room) : null;
  // Zoomed in past the world view the map shows in its frame now, the visitor is exploring: no stage.
  const worldZoom = Math.log2(Math.max(256, Math.min(map.size.w, map.size.h - (map.size.top ?? 0) - (map.size.bottom ?? 0))) / 256);
  const stage = square && onMap && !unavailable && target.view === "world" && !target.expanded
    && (map.zoom === null || map.zoom <= worldZoom + 0.01) ? square : null;
  useLayoutEffect(() => { staged.current = stage !== null; }, [stage]);
  const compact = map.size.w > 0 && map.size.w <= COMPACT_MAP;
  // A narrow map whose opened beaches do not all fit beside the idle question card: the card steps aside
  // (hidden, not answered) until the map is sent somewhere else, as it does for a player (AC-46).
  if (compact && showCard && target.expanded && !firstClean && asideFor !== target.key) setAsideFor(target.key);
  const cardAside = asideFor === target.key && Boolean(target.expanded);
  // Surf beaches with no clips, from the coast zoom on: small markers under the beach labels, merged into a
  // count where they crowd. Not in the Tab order (the List view names them all); a tap opens a small card.
  const spotPoints = onMap && mapStatus === "ready" && !map.moving && map.zoom !== null && map.zoom >= SPOT_ZOOM
    ? SURF_SPOTS.flatMap(({ id }) => {
      const point = map.spotPositions[id];
      return point && isUsable(point, { ...map.size, blocked: controls }) ? [{ id, x: point.x, y: point.y }] : [];
    }) : [];
  const spotMarkers = clusterSpots(spotPoints);
  const spotCard = onMap && !miniId ? SURF_SPOTS.find(({ id }) => id === openSpot) : undefined;

  useRescueFocus(map.status === "failed", title);

  // When the map fails after it was on the page (Google refuses the key or never draws), the list takes its
  // place. The section never gets shorter, and when the list needs more room while the gallery below is on
  // screen the page scrolls by that much, so a tap on its way to the gallery keeps its target. The browser's
  // own scroll anchoring may already have done it: only what is still off is made up.
  const lastHeight = useRef(0);
  // The scroll position when the map failed, read while rendering that change, before React touches the page:
  // the scroll event for a scroll made just before the failure may not have arrived yet.
  const scrollAtFailure = useMemo(() => (unavailable && typeof window !== "undefined" ? window.scrollY : 0), [unavailable]);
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
    const anchored = window.scrollY - scrollAtFailure;
    const box = element.getBoundingClientRect();
    const moved = box.height - lastHeight.current - anchored;
    const bottomBefore = box.top + anchored + lastHeight.current;
    if (Math.abs(moved) >= 0.5 && bottomBefore < window.innerHeight) window.scrollBy({ top: moved, behavior: "instant" });
  }, [unavailable, scrollAtFailure]);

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

  // The map body's width: the frame the opening world view is staged in.
  useLayoutEffect(() => {
    const element = body.current;
    if (!element) return;
    setBodyWidth(element.clientWidth);
    const observer = new ResizeObserver(() => setBodyWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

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

  // The map goes where the page last asked, once it can (a location answer may come before the map is drawn)
  // and once it is shown: with the List open, a nearby result stays on the page and Google gets no camera
  // from it until the visitor opens the Map, which then starts there (no flight from where it was).
  // How much of the map's foot a surf beach card on it covers (its own height, the space below it and a gap),
  // and whether that leaves its marker a band between that and the cards at the map's top, as laid out now.
  const spotCardFoot = (card: HTMLElement) =>
    card.offsetHeight + (parseFloat(getComputedStyle(card).bottom) || 0) + SPOT_CARD_GAP;
  const spotCardFits = (card: HTMLElement, foot: number) => {
    const frame = card.closest<HTMLElement>("[data-surf-map]");
    if (!frame) return true;
    return frame.clientHeight - (homeInset(frame.clientWidth, top.current?.offsetHeight ?? 0).top ?? 0) - foot >= SPOT_MARKER_ROOM;
  };
  const spotCardCover = useCallback(() => {
    const card = spotCardBox.current;
    if (!card || card.hasAttribute("data-below")) return 0;
    const foot = spotCardFoot(card);
    return spotCardFits(card, foot) ? foot : 0;
  }, []);
  const applied = useRef(-1);
  const deferred = useRef(false);
  // A surf beach chosen in the List: once the map shows, it centres on that beach close enough for its own
  // marker. The visitor's choice replaces any view still waiting (applied before the effect below runs).
  useEffect(() => {
    if (!spotGoal || mapStatus !== "ready" || !onMap) return;
    const spot = SURF_SPOTS.find(({ id }) => id === spotGoal);
    setSpotGoal(null);
    if (!spot) return;
    applied.current = target.key;
    deferred.current = false;
    // Its card, while it stays on the map (the effect below moves one without room under it), covers the foot.
    zoomAt(spot.position, SPOT_FOCUS_ZOOM, { bottom: spotCardCover });
  }, [spotGoal, mapStatus, onMap, target.key, zoomAt, spotCardCover]);
  useEffect(() => {
    if (mapStatus !== "ready" || applied.current === target.key) return;
    if (!onMap) { deferred.current = true; return; }
    applied.current = target.key;
    const motion = deferred.current ? "jump" : target.motion;
    deferred.current = false;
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
    show(area, motion);
  }, [mapStatus, onMap, target, beaches, show]);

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
    queued.current = null;
    fallback.current = null;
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
      const back = origin ?? title.current;
      // Without scrolling now, while the player or preview is still in the layout; once the page has settled
      // without it, the beach is brought into view (the preview below the list can leave it above the screen).
      back?.focus({ preventScroll: true });
      reveal.current = back;
      returningFocus.current = false;
      if (origin && selectedId.current) focusBack.current = { id: selectedId.current, until: performance.now() + 2000 };
    }
    clearSelection();
  }, [clearSelection]);

  // A location result is closed: the message goes and the map returns to the whole world. ×, Escape
  // and "Show all beaches" do this; only the focus target differs.
  const dismissLocation = useCallback((focus: "button" | "cluster" | null, keyboard = false) => {
    stopPendingPlay();
    cancelLocation();
    setLocated(null);
    if (current.current?.source === "location" || isMini(current.current)) clearSelection();
    frameTo("world", [], "jump");
    if (focus === "button") {
      locateButton.current?.focus({ preventScroll: true });
      if (keyboard) reveal.current = locateButton.current;
    }
    if (focus === "cluster") focusAfterMove.current = "cluster";
  }, [cancelLocation, clearSelection, frameTo, stopPendingPlay]);

  // Opening a surf beach's card: from its marker, or from its row in the List (the keyboard's way to every
  // one of them, so the 36 markers stay out of the Tab order). Its heading takes focus once it shows.
  const openSpotCard = useCallback((id: string, element: HTMLElement, from: "map" | "list") => {
    spotOrigin.current = { element, from };
    spotFocus.current = true;
    setSpotBelow(false);
    setOpenSpot(id);
  }, []);
  const showSpotFromList = (spot: SurfSpot, button: HTMLButtonElement) => {
    if (current.current?.source !== "location") clearSelection();
    openSpotCard(spot.id, button, "list");
    setSpotGoal(spot.id);
    setView("map");
  };
  // Closing it: focus goes back to what opened it if that is still on the page, else to the visible Map or
  // List switch (a List row is gone while the map shows). From the keyboard it is brought into view; a
  // pointer's scroll position is left as it was.
  const closeSpot = useCallback((keyboard: boolean) => {
    const origin = spotOrigin.current;
    spotOrigin.current = null;
    spotFocus.current = false;
    setOpenSpot(null);
    setSpotBelow(false);
    const element = origin?.element;
    const back = element?.isConnected && element.getClientRects().length > 0 ? element
      : origin?.from === "list" ? listSwitch.current : mapSwitch.current;
    if (!back) return;
    back.focus({ preventScroll: true });
    if (keyboard) reveal.current = back;
  }, []);

  useEffect(() => {
    if (!spotCard) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // Escape is the card's while focus is in it, on what opened it, on the map around it or nowhere. Focus
      // the visitor took to an unrelated control (a footer link) stays there, and the card stays open.
      const active = document.activeElement;
      const ours = !active || active === document.body || spotCardBox.current?.contains(active)
        || active === spotOrigin.current?.element || active.closest(".landing-map") !== null;
      if (!ours) return;
      event.preventDefault();
      closeSpot(true);
    };
    document.addEventListener("keydown", close, true);
    return () => document.removeEventListener("keydown", close, true);
  }, [spotCard, closeSpot]);

  // A card that would leave its marker no room on the map moves below the map, into the page, where its
  // heading, text and Close can all be reached (enlarged text, a short phone, the question card along the
  // top). Then its heading takes focus.
  useLayoutEffect(() => {
    const card = spotCardBox.current;
    if (!spotCard || !card) return;
    if (!spotBelow && !spotCardFits(card, spotCardFoot(card))) {
      // Moving it remounts it: a heading that already had focus gets it back there.
      if (document.activeElement === spotHeading.current) spotFocus.current = true;
      setSpotBelow(true);
      return;
    }
    if (!spotFocus.current) return;
    spotFocus.current = false;
    // Opened from its marker, the card is beside it (or the browser brings a card below the map into view).
    // Opened from a List row that switched the view, the map and the card together come into view (its
    // marker and its text) when they fit the window, else the heading does.
    const heading = spotHeading.current;
    const fromList = spotOrigin.current?.from === "list";
    heading?.focus({ preventScroll: fromList || !spotBelow });
    const shown = card.closest(".landing-map-frame")?.querySelector<HTMLElement>(".landing-map");
    if (!fromList || !heading) return;
    const span = () => {
      const map = shown!.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      return { top: Math.min(map.top, box.top) - SPOT_VIEW_MARGIN, bottom: Math.max(map.bottom, box.bottom) + SPOT_VIEW_MARGIN };
    };
    if (!shown || span().bottom - span().top > window.innerHeight) { reveal.current = heading; return; }
    requestAnimationFrame(() => {
      if (document.activeElement !== heading) return;
      const { top, bottom } = span();
      const by = top < 0 ? top : bottom > window.innerHeight ? Math.min(top, bottom - window.innerHeight) : 0;
      if (by) window.scrollBy({ top: by, behavior: "instant" });
    });
  }, [spotCard, spotBelow, topHeight]);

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
        dismissLocation(inPanel ? "button" : null, true);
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

  // Whether a finger or mouse button is down anywhere on the page.
  const pressing = useRef(false);
  useEffect(() => {
    // A press or a wheel is a new input. A choice that has requested no clip yet is dropped: a Play still waiting
    // for its pin, or a player not shown yet (waiting for the map to scroll into view). A player already shown
    // stays (an outside tap closes it below, a drag keeps it). The page no longer scrolls, nor the map moves, by
    // itself for the last choice. Whatever the press then reaches does its own job.
    const yieldTo = (press: boolean) => {
      // The page's own smooth scroll stops at once, on the frame on screen (the visitor's own scroll goes on).
      ownScroll.current?.();
      fresh.current = null;
      if (press) stopPendingPlay();
      else if (pendingPlay.current) pendingPlay.current.moved = true;
      const waiting = unshown.current;
      unshown.current = null;
      const scrolling = Boolean(pendingScroll.current);
      stopScroll();
      // The choice may still be queued (a Play whose pin just came back, say): `current` then still holds the
      // earlier selection, and the queued one must not go on to place its player and request the clip.
      const choice = queued.current ?? current.current;
      if (waiting && fallback.current === waiting && queued.current?.id === waiting) {
        // A Play's fallback to the List not rendered yet gives way as the waiting Play would have: no List, no
        // clip, the Map stays (the fallback only ever leaves the Map), and focus stays where the visitor has it.
        focusPlayer.current = false;
        setView("map");
        clearSelection();
      } else if (waiting && choice?.id === waiting && isMini(choice)) clearSelection();
      else if (scrolling) setTick((value) => value + 1);
    };
    const input = () => yieldTo(true);
    const down = () => { pressing.current = true; input(); };
    // Keyboard navigation the page itself performs (Tab, a scroll key; not one a control or the map uses for
    // itself, nor Enter or Space on a button) is the visitor's too: the page's own scroll and a player not shown
    // yet give way to it, as to a press. A Play waiting for its pin still opens there, without scrolling.
    const navigate = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const on = event.target instanceof Element ? event.target : null;
      const consumes = on?.closest("input, select, textarea, video, audio, [contenteditable]:not([contenteditable='false']), "
        + "[role='slider'], [role='spinbutton'], [role='listbox'], [role='menu'], [role='tablist'], [role='radiogroup'], [role='grid']");
      const presses = on?.closest("button, a[href], summary, [role='button'], [role='link'], [role='checkbox'], [role='switch'], [role='tab'], [role='option'], [role='menuitem']");
      const scrolls = ["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key) && !consumes;
      if (event.key === "Tab" || scrolls || (event.key === " " && !consumes && !presses)) yieldTo(false);
    };
    // Focus moved elsewhere (by a screen reader, say) while the page scrolls by itself for a player.
    const refocus = (event: FocusEvent) => {
      if (!ownScroll.current && !pendingScroll.current) return;
      if (event.target instanceof Node && mini.current?.contains(event.target)) return;
      yieldTo(false);
    };
    const up = (event: PointerEvent) => { if (event.isPrimary) pressing.current = false; };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    document.addEventListener("wheel", input, { capture: true, passive: true });
    window.addEventListener("keydown", navigate);
    document.addEventListener("focusin", refocus, true);
    return () => {
      window.removeEventListener("keydown", navigate);
      document.removeEventListener("focusin", refocus, true);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
      document.removeEventListener("wheel", input, true);
    };
  }, [stopPendingPlay, stopScroll, clearSelection]);

  // A tap or click anywhere but the open player and the beach buttons closes the player. Only a finished
  // tap counts: a drag or pinch that pans or zooms the map keeps the player on its pin while the pin is in
  // view (it closes with the pin, below). The result bar's buttons close it themselves, on their click: closing
  // it as the finger lifts would bring the bar back from aside first and move them from under that click.
  useEffect(() => {
    if (!miniId) return;
    let start: { id: number; x: number; y: number } | null = null;
    const down = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (start || !event.isPrimary) { start = null; return; } // a second finger: a pinch, not a tap
      if (!target || mini.current?.contains(target) || target.closest(".landing-map-pin, .landing-cluster, .landing-bar button")) return;
      start = { id: event.pointerId, x: event.clientX, y: event.clientY };
    };
    const move = (event: PointerEvent) => {
      if (start?.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) > TAP_SLOP) start = null;
    };
    const up = (event: PointerEvent) => {
      if (start?.id !== event.pointerId) return;
      start = null;
      dismissSelection(false);
    };
    const cancel = () => { start = null; };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", cancel, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", cancel, true);
    };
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
    const observer = new ResizeObserver(() => {
      // A shrunk player adds back what it gave up. The largest seen for this player counts: a narrower
      // player wraps its text differently, and a smaller estimate from it would flip the sizes back and forth.
      fullHeight.current = Math.max(fullHeight.current, element.offsetHeight + Number(element.dataset.cut ?? 0));
      setMiniHeight(element.offsetHeight);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [miniId, miniDeferred]);

  const anchor = miniId ? map.positions[miniId] : undefined;
  const shrink = miniPlace?.shrink ?? null;
  const miniWidth = Math.round(Math.min(MINI_MAX, Math.max(200, map.size.w * (compact ? 0.78 : 0.8))));
  // Before the first measurement: with a video, or the shorter empty / error card.
  const estimatedHeight = !(loadClip && clip) ? 150
    : compact ? Math.round(miniWidth * 9 / 16) + 60 : Math.round((miniWidth - 16) * 9 / 16) + 128;
  const chosen = selection?.source;
  const moving = map.moving;
  useLayoutEffect(() => {
    const frame = section.current?.querySelector<HTMLElement>(".landing-map");
    if (pendingScroll.current && pendingScroll.current.for !== miniId) stopScroll();
    if (!miniId || !anchor || !frame) {
      setMiniPlace(null); setCardMakesRoom(false); setBarMakesRoom(false); setMiniDeferred(false);
      fullHeight.current = 0; sizedFor.current = null; scrolledFor.current = null;
      // The map goes back to where it was before it moved for the player (not during a flight elsewhere).
      const back = nudged.current.by;
      if (!miniId && (back.x || back.y) && !moving) nudge(-back.x, -back.y);
      if (!miniId) nudged.current = { for: null, tries: 0, by: { x: 0, y: 0 } };
      return;
    }
    // Another beach starts again from the full size.
    if (sizedFor.current !== miniId) {
      sizedFor.current = miniId;
      fullHeight.current = 0;
      // ... and may bring the map into view, and move it once, again (switching straight from another
      // beach's player, which may not have needed either).
      if (scrolledFor.current !== miniId) scrolledFor.current = null;
      if (nudged.current.for !== miniId) nudged.current = { ...nudged.current, for: miniId, tries: 0 };
    }
    const box = frame.getBoundingClientRect();
    const local = (rect: DOMRect): Box => ({ left: rect.left - box.left, top: rect.top - box.top, right: rect.right - box.left, bottom: rect.bottom - box.top });
    const shown = (element: Element | null | undefined) => {
      const rect = element?.getBoundingClientRect();
      return rect && rect.width > 0 && rect.height > 0 && rect.top < box.bottom && rect.bottom > box.top && rect.left < box.right && rect.right > box.left ? [local(rect)] : [];
    };
    const focused = (element: Element | null | undefined) => Boolean(element?.contains(document.activeElement));
    // The usable map (inside its edges, above Google's logo and attribution), and the part of it on screen.
    const usable: Box = { left: EDGE, top: EDGE, right: box.width - EDGE, bottom: box.height - ATTRIBUTION_BAND };
    const room: Box = {
      left: Math.max(0, -box.left) + EDGE, top: Math.max(0, -box.top) + EDGE,
      right: Math.min(box.width, window.innerWidth - box.left) - EDGE,
      bottom: Math.min(usable.bottom, window.innerHeight - box.top - EDGE),
    };
    const pin = frame.querySelector<HTMLElement>(`button[data-beach="${miniId}"]`);
    const own = pin ? local(pin.getBoundingClientRect()) : undefined;
    // Never covered: Google's zoom buttons, the location or preview cards, and the result bar unless it
    // stepped aside. The question card is spared too, and never steps aside while it holds focus.
    const bar = top.current?.querySelector<HTMLElement>(".landing-bar[data-empty='false']");
    const card = top.current?.querySelector<HTMLElement>(".landing-ask");
    // A bar that stepped aside keeps its buttons ("Show all beaches", dismiss) on the map: they stay clear.
    const barButtons = [...(bar?.querySelectorAll("button") ?? [])].flatMap((button) => shown(button));
    const hard: Box[] = [zoomBox({ w: box.width, h: box.height }), ...shown(side.current), ...(barMakesRoom && !focused(bar) ? barButtons : shown(bar))];
    const questionBox = cardMakesRoom && !focused(card) ? [] : shown(card);
    // Other beach buttons are spared whenever some position allows it.
    const others = [...frame.querySelectorAll<HTMLElement>(".landing-map-pin")].filter((element) => element !== pin).map((element) => local(element.getBoundingClientRect()));
    const w = Math.min(miniWidth, room.right - room.left);
    const full = fullHeight.current || estimatedHeight;
    const video = Math.round((w - 16) * 9 / 16);
    // Each size the player may take, largest first, and how much shorter than the full player it is.
    const sizes: { width: number; shrink: Shrink | null; cut: number }[] = [{ width: w, shrink: null, cut: 0 }];
    // Only a player with a video shrinks; the empty and error cards keep their message.
    const playable = Boolean(loadClip && clip);
    if (playable) for (const height of compact ? [128, 96, 72] : [128, 96]) if (video > height) sizes.push({ width: w, shrink: { video: height, meta: true }, cut: video - height });
    if (playable && !compact) sizes.push({ width: w, shrink: { video: Math.min(96, video), meta: false }, cut: Math.max(0, video - 96) + 24 });
    // Last on a phone, a narrower player (it can then pass beside the zoom buttons or a beach near an edge).
    if (compact && w > NARROW_MINI + 8) {
      const narrowVideo = Math.round((NARROW_MINI - 16) * 9 / 16);
      sizes.push({ width: NARROW_MINI, shrink: null, cut: playable ? video - narrowVideo : 0 });
      if (playable) for (const height of [96, 72]) if (narrowVideo > height) sizes.push({ width: NARROW_MINI, shrink: { video: height, meta: true }, cut: video - height });
    }
    // `by` is how far the map would move first (see the nudge below).
    const shift = (b: Box, by: Offset): Box => ({ left: b.left + by.x, right: b.right + by.x, top: b.top + by.y, bottom: b.bottom + by.y });
    const fit = (avoid: Box[], by: Offset = { x: 0, y: 0 }, others: Box[] = []) => {
      for (const option of sizes) {
        const place = placePopover({ anchor: { x: anchor.x + by.x, y: anchor.y + by.y }, size: { w: option.width, h: full - option.cut }, box: room, own: own && shift(own, by), avoid: [...avoid, ...others.map((b) => shift(b, by))] });
        if (place.fits) return { ...place, ...option };
      }
      return null;
    };
    const done = (place: NonNullable<ReturnType<typeof fit>>) => {
      setMiniPlace(place);
      setMiniDeferred(false);
      if (fresh.current === miniId) fresh.current = null;
      if (unshown.current === miniId) unshown.current = null;
      shownFor.current = miniId;
    };
    // While the map scrolls into view for this player, nothing is placed: it appears once, where it stays.
    if (pendingScroll.current?.for === miniId) { setMiniPlace(null); setMiniDeferred(true); return; }
    const spared = fit([...hard, ...questionBox], undefined, others);
    if (spared) return done(spared);
    const explicit = chosen !== "hover" && chosen !== "focus";
    const cramped = room.top > usable.top || room.bottom < usable.bottom;
    // On a narrow map the idle question card, then the result bar, step aside while the player is open
    // (not while either holds focus), before the player would cover another beach.
    if (compact && questionBox.length && !cardMakesRoom && !focused(card)) { setCardMakesRoom(true); return; }
    if (compact && explicit && bar && !barMakesRoom && !focused(bar)) { setBarMakesRoom(true); return; }
    // A beach just chosen on a map partly scrolled away: the map comes into view first (once), and the steps
    // below (a move, or covering a neighbour) wait for the room it then has. Never after the player was shown
    // or the visitor scrolled or pressed since the choice (`fresh`): that scroll is theirs to keep.
    if (cramped && explicit && fresh.current === miniId && scrolledFor.current !== miniId) {
      setMiniPlace(null);
      setMiniDeferred(true);
      scrolledFor.current = miniId;
      stopScroll();
      // The player is placed once the page's own scroll has ended (at once with reduced motion). A press or a
      // wheel stops that scroll on the frame on screen (see `input`), as switching beaches or closing does.
      let cancel = () => {};
      const owner = { for: miniId, stop: () => cancel() };
      pendingScroll.current = owner;
      cancel = scrollPage(frame, () => {
        if (pendingScroll.current !== owner) return;
        pendingScroll.current = null;
        setTick((value) => value + 1);
      });
      return;
    }
    // Still no room beside it: right after a tap or click (never under a resting pointer, never once the
    // visitor's hand is back on the page) the map moves once, as little as it can, so the player fits, clear
    // of the other beaches on the map if possible. No beach is left under the zoom buttons (on a wider map,
    // nor under the cards beside it); one may leave the map (the List view and closing the player bring it back).
    const move = (spare: boolean) => {
      const zones = compact ? [hard[0]] : hard;
      const under = (b: Box) => zones.some((zone) => b.left < zone.right && b.right > zone.left && b.top < zone.bottom && b.bottom > zone.top);
      const clear = (b: Box) => b.left >= usable.left && b.right <= usable.right && b.top >= usable.top && b.bottom <= usable.bottom && !under(b);
      const moves: Offset[] = [];
      for (let x = -box.width / 2; x <= box.width / 2; x += 12) for (let y = -box.height / 2; y <= box.height / 2; y += 12) moves.push({ x: Math.round(x), y: Math.round(y) });
      moves.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
      // The beach's dot stays on the usable map too: a dot moved off it loses its button, and the player with it.
      const dot = (by: Offset): Box => ({ left: anchor.x + by.x - DOT_HALF, right: anchor.x + by.x + DOT_HALF, top: anchor.y + by.y - DOT_HALF, bottom: anchor.y + by.y + DOT_HALF });
      return moves.find((by) => own && clear(shift(own, by)) && clear(dot(by)) && others.every((b) => !under(shift(b, by)))
        && fit([...hard, ...questionBox], by, spare ? others : []));
    };
    const go = (by: Offset) => {
      nudged.current = { ...nudged.current, by: { x: nudged.current.by.x + by.x, y: nudged.current.by.y + by.y } };
      nudge(by.x, by.y);
      // Placed again once the map has drawn there, even if nothing else changes.
      requestAnimationFrame(() => setTick((value) => value + 1));
    };
    // One move per player: the labels may lie differently afterwards, and the steps below take it from there.
    if (nudged.current.for !== miniId) nudged.current = { ...nudged.current, for: miniId, tries: 0 };
    const canMove = explicit && fresh.current === miniId && nudged.current.tries < 1;
    if (canMove) {
      nudged.current.tries++;
      const by = move(true);
      if (by) return go(by);
    }
    // Covering another beach's label is the last resort; covering a control or a focused card never is.
    const covering = fit([...hard, ...questionBox]);
    if (covering) return done(covering);

    if (questionBox.length && !cardMakesRoom && !focused(card)) { setCardMakesRoom(true); return; }
    // A beach the visitor chose on a map with no clean spot left: the smallest player, inside the visible
    // map and still clear of every control and card (it may sit over its own label).
    if (explicit) {
      const protect = [...hard, ...questionBox];
      for (const option of [...sizes].reverse()) {
        const place = placePopover({ anchor, size: { w: option.width, h: full - option.cut }, box: room, own, avoid: protect });
        const rect = { left: place.left, top: place.top, right: place.left + option.width, bottom: place.top + full - option.cut };
        if (rect.top >= room.top && rect.bottom <= room.bottom && !protect.some((b) => rect.left < b.right && rect.right > b.left && rect.top < b.bottom && rect.bottom > b.top)) {
          return done({ ...place, ...option });
        }
      }
    }
    // Nothing fits: the player waits, out of sight, until there is room; it never hangs over a control, a
    // focused card or off the visible map. When part of the map is scrolled away, a tap or Enter brings
    // the map into view (once); under a resting pointer it just waits for the visitor to scroll.
    setMiniPlace(null);
    setMiniDeferred(true);
    if (cramped && explicit && fresh.current === miniId && scrolledFor.current !== miniId) {
      scrolledFor.current = miniId;
      scrollPage(frame);
    }
    // The choice has had its one chance to move things; from here the player only follows the visitor.
    if (fresh.current === miniId) fresh.current = null;
  }, [miniId, anchor, miniWidth, miniHeight, estimatedHeight, tick, showCard, located, checking, cardMakesRoom, barMakesRoom, compact, loadClip, clip, chosen, nudge, moving, stopScroll, scrollPage]);

  // Enter on a beach moves focus into its player once the player is placed.
  useEffect(() => {
    if (miniId && miniPlace && focusMini.current) {
      const { from } = focusMini.current;
      focusMini.current = null;
      if (!focusStayed(from)) return;
      miniTitle.current?.focus({ preventScroll: true });
    }
  }, [miniId, miniPlace]);

  // After a layout change from the keyboard, the focused control is brought into view (once, instantly).
  useEffect(() => {
    const element = reveal.current;
    if (!element) return;
    if (document.activeElement !== element) { reveal.current = null; return; }
    if (checking || map.moving) return;
    reveal.current = null;
    requestAnimationFrame(() => {
      if (document.activeElement === element) element.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  });

  // A closed player's beach keeps focus through the map's re-layout: if the button was replaced while the
  // camera settled and focus fell to the page, it goes back to the beach's button (without reopening it).
  useEffect(() => {
    const wanted = focusBack.current;
    if (!wanted) return;
    const active = document.activeElement;
    const button = section.current?.querySelector<HTMLButtonElement>(`button.landing-map-pin[data-beach="${wanted.id}"]`);
    if (performance.now() > wanted.until || (active && active !== document.body && active !== button)) { focusBack.current = null; return; }
    if (map.moving || !button || active === button) return;
    focusBack.current = null;
    returningFocus.current = true;
    button.focus({ preventScroll: true });
    returningFocus.current = false;
    // The replaced button is the one to bring into view.
    reveal.current = null;
    requestAnimationFrame(() => {
      if (document.activeElement === button) button.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  });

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
    fallback.current = null;
    if (pendingPlay.current?.id !== id) stopPendingPlay();
    stopHover();
    stopLeave();
    stopFocusTimer();
    cancelLocation();
    const open = current.current;
    if (open && selectedId.current === id && open.loadClip && open.source !== "location") {
      if (source === "pinned" && open.source !== "pinned") {
        queued.current = { ...open, source };
        setSelection(queued.current);
        // A preview that opened on its own (a focus rest, a hover) and has not found room on screen yet is now
        // an explicit choice: it gets a fresh placement, which may bring the map into view or move it.
        if (shownFor.current !== id) fresh.current = unshown.current = id;
      }
      return;
    }
    stopVideo();
    selectedId.current = id;
    fresh.current = unshown.current = source === "hover" || source === "focus" ? null : id;
    shownFor.current = null;
    setBrokenClip(null);
    setMuted(true);
    focusPlayer.current = explicitPlay && source === "list";
    const autoPlay = explicitPlay || !calm();
    setPlayback(autoPlay ? "landingClipLoading" : "landingClipManual");
    queued.current = { id, source, loadClip: true, autoPlay };
    setSelection(queued.current);
    const beach = beaches.find((item) => item.id === id);
    if (beach && MINI_SOURCES.includes(source)) {
      const label = t("landingMiniLabel", { beach: beach.name });
      setAnnouncement(failed ? `${label}. ${t("landingWeeklyFailed")}` : beach.clip ? label : `${label}. ${t("landingWeeklyEmpty")}`);
    }
  }

  // A nearby card's Play: on the map the player opens on the beach's own pin. A pin panned off the map or
  // inside a group first comes back: the map returns to the beaches found, then the clip opens there.
  function playNearby(id: string) {
    const button = section.current?.querySelector<HTMLButtonElement>(`button.landing-map-pin[data-beach="${id}"]`);
    if (!onMap) { activate(id, "list", true); return; }
    if (button) { originPin.current = button; focusMini.current = { from: document.activeElement }; activate(id, "pinned", true); return; }
    stopPendingPlay();
    clearSelection();
    const entry = { id, key: target.key + 1, from: document.activeElement, moved: false, timer: undefined as unknown as ReturnType<typeof setTimeout> };
    entry.timer = setTimeout(() => {
      // Never clear on the map (under the zoom buttons, say): the List view plays it, with focus in its player.
      // Only this very request, if nothing replaced or cancelled it meanwhile.
      if (pendingPlay.current !== entry) return;
      pendingPlay.current = null;
      // The visitor has navigated on by keyboard meanwhile: the request gives way, as it would to a press. No
      // List, no clip, and focus stays where they took it.
      if (entry.moved) return;
      setView("list");
      activate(id, "list", true);
      fallback.current = id;
      focusPlayer.current = focusStayed(entry.from);
    }, 2500);
    pendingPlay.current = entry;
    frameTo("area", matched.includes(id) ? matched : [id], "fly");
  }
  // ... and plays once its pin is on the map again (checked after every render while one waits).
  useEffect(() => {
    const waiting = pendingPlay.current;
    if (!waiting) return;
    if (!onMap || target.key !== waiting.key) { stopPendingPlay(); return; }
    const button = section.current?.querySelector<HTMLButtonElement>(`button.landing-map-pin[data-beach="${waiting.id}"]`);
    if (!button || map.moving || applied.current !== target.key) return;
    stopPendingPlay();
    originPin.current = button;
    focusMini.current = { from: waiting.from };
    activate(waiting.id, "pinned", true);
    if (waiting.moved) fresh.current = null;
  });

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
    // A new location check replaces a Play still waiting for its pin.
    stopPendingPlay();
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

  function answer(allow: boolean, keyboard: boolean) {
    writeAsked();
    setAnswered(true);
    locateButton.current?.focus({ preventScroll: true });
    // From the keyboard, the focused button comes into view once the page has its new layout (below).
    if (keyboard) reveal.current = locateButton.current;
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
      requestAnimationFrame(() => { if (panel.current) scrollPage(panel.current); });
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
    if (keyboard) focusMini.current = { from: button };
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
  // Keyboard focus that leaves both the beach and its player closes the player. Focus lost to a press of a
  // finger or the mouse is left to the tap rule above (a drag over the map keeps the player).
  const slotBlur = (slot: HTMLElement) => {
    stopFocusTimer();
    setTimeout(() => {
      const open = current.current;
      if (pressing.current || !document.hasFocus() || slot.contains(document.activeElement) || !isMini(open) || open?.source === "hover") return;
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
    const w = place?.width ?? miniWidth;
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
          {place ? <video key={clip.id} ref={attachVideo} src={`/api/landing-clip/${clip.id}`}
            aria-label={t("landingClipLabel", { beach: beach.name })}
            muted playsInline autoPlay={selection?.autoPlay} preload={selection?.autoPlay ? "auto" : "metadata"}
            {...videoEvents} /> : <div className="landing-mini-slot" />}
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

  const spotCardView = spotCard ? (
    <div className="landing-spot-card" role="group" aria-labelledby="landing-spot-title" data-spot={spotCard.id}
      data-below={spotBelow || undefined} ref={spotCardBox}>
      <h3 id="landing-spot-title" ref={spotHeading} tabIndex={-1}>{spotCard.name}</h3>
      <p>{spotCard.area}, {spotCard.province}</p>
      <p>{t("spotNoClips")}</p>
      <p className="landing-spot-source">{messageParts(t("spotSource"), {
        source: <a key="source" href="https://www.openstreetmap.org/copyright">{t("mapCreditLink")}</a>,
      })}</p>
      <button type="button" className="landing-spot-close" aria-label={t("spotClose", { name: spotCard.name })}
        onClick={(event) => closeSpot(event.detail === 0)}><span aria-hidden="true">×</span></button>
    </div>
  ) : null;

  return (
    <section className="landing-beaches" ref={section} aria-labelledby="landing-beaches-heading">
      <div className="landing-map-heading">
        <h2 id="landing-beaches-heading" ref={title} tabIndex={-1}>{t("landingChooseBeach")}</h2>
        <p>{t("landingWeeklyHelp")}</p>
      </div>
      <p className="landing-pin-hint" id="landing-pin-hint">{t("landingPinKeyboard")}{onMap ? <> {t("landingMapHint")}</> : null}</p>
      {unavailable ? <p className="landing-map-unavailable panel" role="status">{t("mapUnavailable")}</p> : (
        <div className="landing-map-switcher" role="group" aria-label={t("landingBeachView")}>
          <button className="secondary" type="button" ref={mapSwitch} aria-pressed={view === "map"} onClick={() => {
            if (view !== "map") { if (current.current?.source !== "location") clearSelection(); setView("map"); }
          }}>{t("landingBeachMap")}</button>
          <button className="secondary" type="button" ref={listSwitch} aria-pressed={view === "list"} onClick={() => {
            if (view !== "list") { if (current.current?.source !== "location") clearSelection(); setView("list"); }
          }}>{t("landingBeachList")}</button>
        </div>
      )}
      <div className="landing-map-frame" data-view={shownView}
        style={{ "--column": `${columnWidth(bodyWidth || map.size.w || 1000)}px`, "--top-height": `${topHeight}px` } as CSSProperties}>
        <div className="landing-map-body" ref={body}>
          <div className="landing-top" ref={top} data-filled={showCard || Boolean(resultText) || undefined}>
            {showCard ? (
              <div className="landing-ask" role="group" aria-labelledby="landing-ask-title" aria-describedby="landing-ask-note" hidden={cardAside}
                data-aside={(cardMakesRoom && Boolean(miniId)) || undefined}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return;
                  event.preventDefault();
                  event.stopPropagation();
                  answer(false, true);
                }}>
                <h3 id="landing-ask-title">{t("landingLocQTitle")}</h3>
                <p id="landing-ask-note">{t("landingLocQBody")}</p>
                <div className="landing-ask-actions">
                  <button type="button" className="landing-ask-allow" aria-label={t("landingLocQAllowName")} aria-describedby="landing-ask-note" onClick={(event) => answer(true, event.detail === 0)}>{t("landingLocQAllow")}</button>
                  <button type="button" className="secondary" onClick={(event) => answer(false, event.detail === 0)}>{t("landingLocQLater")}</button>
                </div>
              </div>
            ) : null}
            {/* The page's one polite live region for the location check: always present, empty when unused. */}
            <div className="landing-bar" data-empty={!resultText} data-tone={tone} data-compact={(compact && onMap) || undefined}
              data-aside={(barMakesRoom && Boolean(miniId)) || undefined}>
              <p role="status" aria-atomic="true">{resultText ? <><span className="landing-bar-icon" aria-hidden="true">
                {tone === "found" ? "✓" : tone === "failure" ? "!" : "ℹ\uFE0E"}</span>{resultText}</> : null}</p>
              {located ? <button type="button" className="landing-bar-dismiss" aria-label={t("landingLocDismiss")} onClick={(event) => dismissLocation("button", event.detail === 0)}>
                <span aria-hidden="true">×</span></button> : null}
              {located && framed && onMap ? <button type="button" className="secondary landing-show-all" onClick={() => dismissLocation("cluster")}>
                {t("landingShowAll")}</button> : null}
            </div>
          </div>
          {apiKey && !unavailable ? (
            <SurfMapFrame container={map.container} loading={map.status === "loading"} label={t("mapRegion")}
              className="landing-map" hidden={shownView !== "map"} data-centered-beach={centred}
              data-map-view={target.view} data-map-zoom={map.zoom ?? undefined} data-expanded={target.expanded ? "true" : undefined}
              data-moving={map.moving || undefined} data-stage={stage ? "world" : undefined}
              style={stage ? { left: stage.left, width: stage.width } : undefined}>
              {map.status === "loading" ? <p className="landing-map-note" role="status">{t("mapLoading")}</p> : null}
              {spotMarkers.map((marker) => {
                if (marker.kind === "spot") {
                  const spot = SURF_SPOTS.find(({ id }) => id === marker.id)!;
                  return (
                    <div key={marker.id} className="landing-spot-slot" style={{ left: marker.x, top: marker.y }}>
                      <button type="button" className="landing-spot" tabIndex={-1} data-spot={marker.id} data-selected={openSpot === marker.id || undefined}
                        aria-label={t("spotName", { name: spot.name })} onClick={(event) => openSpotCard(marker.id, event.currentTarget, "map")}><span aria-hidden="true" /></button>
                    </div>
                  );
                }
                const members = SURF_SPOTS.filter(({ id }) => marker.ids.includes(id));
                const middle = { lat: members.reduce((sum, { position }) => sum + position.lat, 0) / members.length,
                  lng: members.reduce((sum, { position }) => sum + position.lng, 0) / members.length };
                return (
                  <div key={marker.ids.join(" ")} className="landing-spot-slot" style={{ left: marker.x, top: marker.y }}>
                    <button type="button" className="landing-spot-cluster" tabIndex={-1} data-spots={marker.ids.join(" ")}
                      aria-label={t("spotGroupName", { count: String(marker.ids.length) })}
                      onClick={() => map.zoomAt(middle, Math.max(SPOT_ZOOM, map.zoom ?? SPOT_ZOOM) + 2)}>
                      <span aria-hidden="true">{marker.ids.length}</span></button>
                  </div>
                );
              })}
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
                    aria-label={pinName(beach)} aria-expanded={miniId === beach.id && !miniDeferred} aria-controls={miniId === beach.id && !miniDeferred ? "landing-mini" : undefined}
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
                    {matched.includes(beach.id) && labels.tags ? <span className="landing-near-tag" aria-hidden="true">{t("landingNearYou")}</span> : null}</button>
                  {miniId === beach.id && !miniDeferred ? renderMini(beach) : null}
                </PinSlot>
              ))}
              {spotCard && !spotBelow ? spotCardView : null}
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
          </li>)}
            <li className="landing-spot-list">
              <h3 id="landing-spot-list-title">{t("spotListTitle")}</h3>
              <p>{t("spotListNote")}</p>
              <ul aria-labelledby="landing-spot-list-title">{SURF_SPOTS.map((spot) => (
                <li key={spot.id} data-spot={spot.id}>{apiKey && !unavailable ? (
                  <button type="button" className="landing-spot-show" data-spot={spot.id} onClick={(event) => showSpotFromList(spot, event.currentTarget)}
                    aria-label={`${spot.name}, ${spot.area}, ${spot.province}. ${t("spotShowOnMap")}`}>
                    <span>{spot.name}</span> <span>{spot.area}, {spot.province}</span>
                  </button>
                ) : <><span>{spot.name}</span> <span>{spot.area}, {spot.province}</span></>}</li>
              ))}</ul>
            </li>
          </ul> : null}
          <div className="landing-side" ref={side}>
            {nearbyCards.length > 0 ? (
              <ul className="landing-nearby" aria-label={t("landingNearYou")}>{nearbyCards.map((beach) => (
                <li key={beach.id} className="landing-nearby-card" data-nearby={beach.id} data-selected={beach.id === centred}>
                  <h3>{beach.id === centred && <span aria-hidden="true">✓ </span>}{beach.name}<span className="landing-near-tag">{t("landingNearYou")}</span></h3>
                  <p>{failed ? t("landingWeeklyFailed") : beach.clip ? total(beach.clip.shakas) : t("landingWeeklyEmpty")}</p>
                  <div className="landing-nearby-actions">
                    {!failed && beach.clip ? <button type="button" className="secondary" onClick={() => playNearby(beach.id)}>{t("landingPlayNearbyClip")}</button> : null}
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
                onClick={(event) => (panelFromLocation ? dismissLocation("button", event.detail === 0) : dismissSelection(true))}><span aria-hidden="true">×</span></button>}
              {panelBeach && <div className="landing-preview-links">
                {clip && loadClip && <Link prefetch={false} href={`/media/${clip.id}`}>{t("landingOpenClip")}</Link>}
                <Link prefetch={false} href={`/gallery?edit=1&beach=${panelBeach.id}`}>{t("landingFindBeachFootage")}</Link>
              </div>}
            </div>
          </div>
        </div>
        {spotCard && spotBelow ? spotCardView : null}
        <p className="landing-map-credit">{messageParts(t("mapCredit"), {
          source: <a key="source" href="https://www.openstreetmap.org/copyright">{t("mapCreditLink")}</a>,
        })} {messageParts(t("spotCredit"), {
          source: <a key="source" href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>,
          licence: <a key="licence" href="https://opendatacommons.org/licenses/odbl/1-0/">{t("spotLicence")}</a>,
        })} <a href={SURF_SPOT_CATALOGUE_URL} download="cr-pacific.json" type="application/json">{t("spotDownload")}</a></p>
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
