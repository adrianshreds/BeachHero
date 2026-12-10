"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PinSlot, pinClass, SurfMapFrame, useRescueFocus } from "@/components/surf-map";
import { spotPlace } from "@/components/spot-credits";
import { BEACH_PLACES } from "@/lib/beach-geography";
import { matchesSearch, searchWords } from "@/lib/beach-search";
import { useLocale, useTranslations } from "@/lib/i18n/client";
import { formatList, plural } from "@/lib/i18n/messages";
import { ALL_BEACHES_PADDING, layoutMarkers, MAX_ZOOM, revealZoom } from "@/lib/maps/beach-markers";
import { pinLabel } from "@/lib/maps/place-pins";
import { SURF_SPOTS } from "@/lib/maps/surf-spots";
import { useSurfMap, type Point } from "@/lib/maps/use-surf-map";
import styles from "./map.module.css";

// One beach of /map, as the server read it. `counts` is null when its totals are unknown (a failed read, or no
// row for it): never shown as zero.
export type ActivityBeach = { id: string; name: string; counts: { surfing: number; filming: number } | null };
type View = "map" | "list";
type Position = { lat: number; lng: number };
// How long a beach chosen in the List waits for its marker before focus goes to the map itself.
const REVEAL_WAIT = 3_000;

const FEATURED = new Set(Object.keys(BEACH_PLACES));
// Every beach's point: a placed beach's own pin, else its catalogue point (Playa Hermosa - Osa Peninsula is both,
// at the same point).
const positionOf = (id: string): Position | undefined => BEACH_PLACES[id]?.position ?? SURF_SPOTS.find((spot) => spot.id === id)?.position;
const split = (points: Record<string, Point>, featured: boolean) =>
  Object.fromEntries(Object.entries(points).filter(([id]) => FEATURED.has(id) === featured));

// The beaches of /map on one clustered map and in one searchable list. `selected` comes from ?beach=, the only
// source of the selection: choosing a beach here replaces the address, and the server page shows its quick view.
// Choosing on the map leaves the camera where the visitor put it; any other choice (the List, a location
// suggestion) moves the map until the beach has a marker of its own. A refresh or a language switch keeps the
// view, the search and the camera.
export function BeachExplorer({ apiKey, beaches, selected }: { apiKey: string | null; beaches: ActivityBeach[]; selected: string }) {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  // The map only needs where the beaches are, which does not change with a refresh.
  const ids = beaches.map(({ id }) => id).join(" ");
  const pins = useMemo(() => ids.split(" ").flatMap((id) => {
    const position = positionOf(id);
    return position ? [{ id, position }] : [];
  }), [ids]);
  const map = useSurfMap({ apiKey: pins.length ? apiKey : null, pins, minZoom: 6, padding: ALL_BEACHES_PADDING });
  const unavailable = map.status === "off" || map.status === "failed";
  const [view, setView] = useState<View>("map");
  const mapVisible = view === "map" && !unavailable;
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<string[]>([]);
  // Bumped to ask for a pending map move (it runs as an Effect, once the map is shown and measured).
  const [showRequest, setShowRequest] = useState(0);

  const notice = useRef<HTMLParagraphElement>(null);
  const mapSwitch = useRef<HTMLButtonElement>(null);
  const groupTitle = useRef<HTMLHeadingElement>(null);
  const groupOpener = useRef<HTMLButtonElement | null>(null);
  // The beach the map has shown; a choice made on the map itself needs no camera move.
  const shown = useRef(selected);
  const chosenOnMap = useRef<string | null>(null);
  // A beach the map should move to once it is shown and measured (a List choice opens the hidden map first).
  const pending = useRef<string | null>(null);
  // A beach chosen in the List: once the map has moved to it (`zoom`), its marker takes focus where the List row
  // was.
  const reveal = useRef<{ id: string; zoom: number | null; timer: ReturnType<typeof setTimeout> } | null>(null);
  // A marker chosen by keyboard or pointer keeps focus when it is redrawn (a dot that gains its name label is a
  // new button).
  const keep = useRef<string | null>(null);
  useRescueFocus(map.status === "failed", notice);

  const byId = useMemo(() => new Map(beaches.map((beach) => [beach.id, beach])), [beaches]);
  const spotsById = useMemo(() => new Map(SURF_SPOTS.map((spot) => [spot.id, spot])), []);
  const placeOf = (id: string) => {
    const spot = spotsById.get(id);
    return spot && spotPlace(t, spot);
  };
  const countsOf = ({ counts }: ActivityBeach) => counts
    ? `${plural(locale, counts.surfing, "surfingOne", "surfingOther")} · ${plural(locale, counts.filming, "filmingOne", "filmingOther")}`
    : t("countsUnavailable");

  const { status, zoomAt, size, zoom } = map;
  // The map's frame: the region around Google's canvas.
  const frame = () => map.container.current?.closest<HTMLElement>("[data-surf-map]") ?? null;
  // Shows `id` as a marker of its own, in the middle of the map, as close as that needs, once the map is shown.
  const showOnMap = (id: string) => {
    pending.current = id;
    setShowRequest((n) => n + 1);
  };
  const flushShow = useEffectEvent(() => {
    const id = pending.current;
    const places = Object.fromEntries(pins.map(({ id: key, position }) => [key, position]));
    const position = id ? places[id] : undefined;
    if (!id || !position) {
      pending.current = null;
      return;
    }
    if (status !== "ready" || !mapVisible || !size.w || !size.h) return;
    pending.current = null;
    const featured = Object.fromEntries(Object.entries(places).filter(([key]) => FEATURED.has(key)));
    const spots = Object.fromEntries(Object.entries(places).filter(([key]) => !FEATURED.has(key)));
    const target = Math.min(MAX_ZOOM, revealZoom(id, size, zoom ?? 0, featured, spots, { nearFeatured: "merge", spotZoom: 0 }));
    if (reveal.current?.id === id) reveal.current.zoom = Math.round(target * 100) / 100;
    zoomAt(position, target);
  });
  useEffect(() => flushShow(), [status, mapVisible, size.w, size.h, showRequest]);
  const showSelected = useEffectEvent((id: string) => showOnMap(id));

  // A new selection moves the map to it, unless it was chosen on the map. A refresh (same selection) does not.
  useEffect(() => {
    if (status !== "ready" || shown.current === selected) return;
    shown.current = selected;
    const onMap = chosenOnMap.current === selected;
    chosenOnMap.current = null;
    if (!onMap) showSelected(selected);
  }, [selected, status]);

  useLayoutEffect(() => {
    const button = (id: string) => frame()?.querySelector<HTMLButtonElement>(`button[data-beach="${CSS.escape(id)}"]`) ?? null;
    // A List choice: its marker takes focus once the map has moved to it (or the map itself, if it never does).
    const chosen = reveal.current;
    if (chosen && chosen.id === selected && mapVisible && chosen.zoom !== null && zoom === chosen.zoom) {
      const target = button(chosen.id);
      if (target) {
        clearTimeout(chosen.timer);
        reveal.current = null;
        frame()?.scrollIntoView({ block: "nearest" });
        target.focus({ preventScroll: true });
        keep.current = chosen.id;
      }
    }
    // A chosen marker redrawn as a new button gets focus back; focus taken elsewhere ends that.
    if (keep.current) {
      const active = document.activeElement;
      const target = button(keep.current);
      if (target && (!active || active === document.body)) target.focus({ preventScroll: true });
      else if (active && active !== document.body && active !== target) keep.current = null;
    }
  });
  useEffect(() => () => clearTimeout(reveal.current?.timer), []);

  useLayoutEffect(() => {
    if (group.length) groupTitle.current?.focus();
  }, [group]);

  // Below 800px the search sticks over the list. Its measured height (it grows with larger text) keeps a row that
  // takes focus clear of it, Shift+Tab included (scroll-margin-top in map.module.css).
  const listShown = view === "list" || unavailable;
  const listColumn = useRef<HTMLDivElement>(null);
  const searchBar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const column = listColumn.current;
    const bar = searchBar.current;
    if (!listShown || !column || !bar) return;
    const update = () => column.style.setProperty("--beach-search-block", `${Math.ceil(bar.getBoundingClientRect().height)}px`);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [listShown]);

  function choose(id: string, marker?: HTMLElement) {
    chosenOnMap.current = id;
    if (marker && marker === document.activeElement) keep.current = id;
    if (id !== selected) router.replace(`/map?beach=${encodeURIComponent(id)}`, { scroll: false });
  }

  function chooseFromList(id: string) {
    chosenOnMap.current = null;
    if (unavailable) return;
    setView("map");
    setGroup([]);
    clearTimeout(reveal.current?.timer);
    keep.current = null;
    reveal.current = { id, zoom: null, timer: setTimeout(() => {
      if (reveal.current?.id !== id) return;
      reveal.current = null;
      const region = frame();
      region?.scrollIntoView({ block: "nearest" });
      region?.focus({ preventScroll: true });
    }, REVEAL_WAIT) };
    // The same beach again: no new address, so move the map now (once it is shown).
    if (id === selected) showOnMap(id);
  }

  function closeGroup() {
    setGroup([]);
    const opener = groupOpener.current;
    (opener?.isConnected ? opener : mapSwitch.current)?.focus();
  }

  const positions = map.positions;
  const featuredPoints = useMemo(() => split(positions, true), [positions]);
  const spotPoints = useMemo(() => split(positions, false), [positions]);
  const nameOf = (id: string) => byId.get(id)?.name;
  const { clusters, singles, named } = layoutMarkers({
    size, zoom, positions: featuredPoints, spotPositions: spotPoints, nearFeatured: "merge", spotZoom: 0, name: nameOf,
    // Every single marker's name if they all fit, else the placed beaches' and the chosen one's, else the chosen one's.
    labels: (points) => {
      const all = points.map(({ id }) => id);
      return [all, all.filter((id) => FEATURED.has(id) || id === selected), all.filter((id) => id === selected)];
    },
  });
  const atLimit = (zoom ?? 0) >= MAX_ZOOM;

  const words = searchWords(query);
  const searching = words.length > 0;
  const rows = beaches.filter(({ id, name }) => {
    const place = placeOf(id);
    return !searching || matchesSearch(words, place ? [name, place] : [name]);
  });

  return (
    <div className={styles.explorer}>
      <div className={styles.controls}>
        {!unavailable && <div className={styles.views} role="group" aria-label={t("landingBeachView")}>
          <button className="secondary" type="button" ref={mapSwitch} aria-pressed={view === "map"}
            onClick={() => setView("map")}>{t("landingBeachMap")}</button>
          <button className="secondary" type="button" aria-pressed={view === "list"}
            onClick={() => setView("list")}>{t("landingBeachList")}</button>
        </div>}
        {mapVisible && <button className="secondary" type="button" onClick={() => {
          setGroup([]);
          map.reset();
        }}>{t("landingFitMap")}</button>}
      </div>
      {unavailable && <p ref={notice} tabIndex={-1} className={`panel ${styles.mapNotice}`} role="status">{t("mapUnavailable")}</p>}
      {!unavailable && <SurfMapFrame container={map.container} loading={status === "loading"} label={t("mapRegion")}
        className={styles.map} hidden={!mapVisible} tabIndex={-1} data-map-zoom={zoom ?? undefined}>
        {status === "loading" && <p className={styles.loading} role="status">{t("mapLoading")}</p>}
        {clusters.map(({ ids: members, x, y }) => {
          const names = formatList(locale, members.flatMap((id) => nameOf(id) ?? []));
          // A count that holds the chosen beach says so (it zooms or opens a list, so it is not a pressed button).
          const holdsSelected = members.includes(selected);
          const selectedName = holdsSelected ? nameOf(selected) : undefined;
          const label = t(atLimit ? "landingOpenBeachGroup" : "landingClusterNameN", { count: members.length, names });
          return <button key={members.join(" ")} type="button" className={styles.marker} style={{ left: x, top: y }}
            data-cluster={members.join(" ")} data-spot={members.every((id) => !FEATURED.has(id)) || undefined}
            data-selected={holdsSelected || undefined}
            aria-label={selectedName ? `${label} ${t("landingClusterHasSelected", { name: selectedName })}` : label}
            onClick={(event) => {
              if (atLimit) {
                groupOpener.current = event.currentTarget;
                setGroup(members);
                return;
              }
              // A keyboard press keeps focus on the map while the count it pressed goes away.
              if (event.detail === 0) frame()?.focus({ preventScroll: true });
              const points = members.flatMap((id) => positionOf(id) ?? []);
              const center = points.reduce((sum, { lat, lng }) => ({ lat: sum.lat + lat / points.length, lng: sum.lng + lng / points.length }), { lat: 0, lng: 0 });
              zoomAt(center, (zoom ?? 0) + 2);
            }}><span>{members.length}</span></button>;
        })}
        {singles.map(({ id, x, y }) => {
          const name = nameOf(id);
          if (!name) return null;
          const isSelected = id === selected;
          const placement = named?.clean ? named.placed[id] : undefined;
          const label = pinLabel(name);
          return placement ? <PinSlot key={id} point={{ x, y }} placement={placement} selected={isSelected}>
            <button className={pinClass} type="button" data-beach={id} aria-label={label === name ? undefined : name}
              aria-pressed={isSelected} onClick={(event) => choose(id, event.currentTarget)}>{label}</button>
          </PinSlot> : <button key={id} className={styles.marker} type="button" style={{ left: x, top: y }} aria-label={name}
            data-beach={id} data-spot={!FEATURED.has(id) || undefined} aria-pressed={isSelected}
            onClick={(event) => choose(id, event.currentTarget)}><span /></button>;
        })}
      </SurfMapFrame>}
      {mapVisible && group.length > 0 && <section className={styles.group} aria-labelledby="beach-group-heading">
        <div className={styles.groupHeading}>
          <h2 id="beach-group-heading" ref={groupTitle} tabIndex={-1}>{t("landingClusterLabelN", { count: group.length })}</h2>
          <button className="secondary" type="button" aria-label={t("landingCloseBeachGroup")} onClick={closeGroup}>×</button>
        </div>
        <ul className={styles.picker}>
          {group.map((id) => {
            const beach = byId.get(id);
            return beach && <li key={id}>
              <button type="button" data-group-beach={id} aria-pressed={id === selected} onClick={() => choose(id)}>
                <strong>{beach.name}</strong>{placeOf(id) && <span>{placeOf(id)}</span>}
              </button>
            </li>;
          })}
        </ul>
      </section>}
      {listShown && <div className={styles.listColumn} ref={listColumn}>
        <div className={styles.search} ref={searchBar} role="search" aria-label={t("landingSearchBeaches")}>
          <label htmlFor="beach-search">{t("landingSearchBeaches")}</label>
          <input id="beach-search" type="search" value={query} placeholder={t("landingSearchHint")}
            autoComplete="off" spellCheck={false} enterKeyHint="search" aria-controls="beach-list"
            onChange={(event) => setQuery(event.target.value)} />
          <p className="visually-hidden" role="status">{searching
            ? plural(locale, rows.length, "landingSearchCountOne", "landingSearchCountOther") : ""}</p>
        </div>
        <nav id="beach-list" className={styles.results} aria-label={t("beaches")}>
          {rows.length > 0 ? <ul className={styles.beaches}>
            {rows.map((beach) => <li key={beach.id}>
              <Link href={`/map?beach=${encodeURIComponent(beach.id)}`} replace scroll={false} prefetch={false}
                aria-current={beach.id === selected ? "true" : undefined} onClick={(event) => {
                  // A new tab or window (a modifier or another button) leaves this page as it is.
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                  chooseFromList(beach.id);
                }}>
                <strong>{beach.name}</strong>{placeOf(beach.id) && <span>{placeOf(beach.id)}</span>}<span>{countsOf(beach)}</span>
              </Link>
            </li>)}
          </ul> : <p className={styles.empty}>{t("landingSearchEmpty", { query: query.trim() })}</p>}
        </nav>
      </div>}
    </div>
  );
}
