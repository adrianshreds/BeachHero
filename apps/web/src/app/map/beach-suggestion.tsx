"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { detectBeach } from "@/lib/beach-detect";
import { BEACH_PLACES } from "@/lib/beach-geography";
import styles from "./map.module.css";
import { useFocusHandoff } from "./use-focus-handoff";

const MANUAL = "Choose your beach from the list.";
const NO_MATCH = {
  imprecise: `Your location is not precise enough to suggest a beach. ${MANUAL}`,
  overlap: `Your location is near more than one beach. ${MANUAL}`,
  none: `You do not appear to be at a beach we can detect. ${MANUAL}`,
};

type View = { looking?: boolean; message?: string; found?: string };

// One foreground reading, on request. No watching and no background use. A
// result is only offered here: the address and the map change, and Google
// learns which beach, only if the person chooses to show it. Nothing is
// counted until they check in.
export function BeachSuggestion({ names, selected }: { names: Record<string, string>; selected: string }) {
  const router = useRouter();
  const [view, setView] = useState<View>({});
  const [shownFor, setShownFor] = useState(selected);
  // Each lookup owns a number. Raising it makes every older callback inert.
  const run = useRef(0);
  const locateButton = useRef<HTMLButtonElement>(null);
  const showButton = useRef<HTMLButtonElement>(null);
  const handoff = useFocusHandoff();

  if (shownFor !== selected) {
    setShownFor(selected);
    setView({});
  }

  const cancel = useCallback(() => {
    run.current += 1;
    if (showButton.current && document.activeElement === showButton.current) locateButton.current?.focus();
    setView({});
  }, []);

  // Leaving the page, or hiding it, drops whatever is pending.
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden") cancel();
    };
    const followed = (event: Event) => {
      if (event.target instanceof Element && event.target.closest("a[href]")) cancel();
    };
    document.addEventListener("visibilitychange", hidden);
    document.addEventListener("click", followed, true);
    window.addEventListener("pagehide", cancel);
    window.addEventListener("popstate", cancel);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      document.removeEventListener("click", followed, true);
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("popstate", cancel);
      cancel();
    };
  }, [cancel]);

  // So does showing another beach, however it was chosen.
  useEffect(() => () => {
    run.current += 1;
  }, [selected]);

  const locate = useCallback(() => {
    if (!navigator.geolocation) {
      setView({ message: `This browser cannot share a location. ${MANUAL}` });
      return;
    }
    const mine = ++run.current;
    const current = () => mine === run.current && document.visibilityState === "visible";
    setView({ looking: true, message: "Checking your location on this device…" });
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (!current()) return;
      const result = detectBeach(coords, BEACH_PLACES);
      setView(result.kind === "match" ? { found: result.beachId } : { message: NO_MATCH[result.kind] });
    }, (error) => {
      if (!current()) return;
      setView({
        message: error.code === error.PERMISSION_DENIED
          ? `Location access is off. ${MANUAL}`
          : `Your location is unavailable right now. ${MANUAL}`,
      });
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 10_000 });
  }, []);

  // Someone who already allowed location gets a suggestion on opening. Anyone
  // else is asked only after pressing the button.
  useEffect(() => {
    const opened = run.current;
    let mounted = true;
    navigator.permissions?.query({ name: "geolocation" }).then((status) => {
      if (mounted && opened === run.current && document.visibilityState === "visible" && status.state === "granted") {
        locate();
      }
    }, () => undefined);
    return () => {
      mounted = false;
    };
  }, [locate]);

  // Showing the suggested beach removes that button; continue from its heading.
  useLayoutEffect(() => {
    handoff.settle(document.getElementById("beach-heading"));
  }, [selected, handoff]);

  const found = view.found && names[view.found] ? view.found : undefined;
  const manual = Object.keys(names).filter((id) => !BEACH_PLACES[id]?.outline).map((id) => names[id]);
  return (
    <div className={styles.suggestion}>
      {/* aria-disabled, not disabled: a disabled button would drop keyboard focus. */}
      <button ref={locateButton} type="button" className="secondary coastal-button" aria-disabled={view.looking || undefined}
        onClick={() => {
          if (!view.looking) locate();
        }}>
        Use my location to suggest a beach
      </button>
      <p className="muted">
        Your position stays on this device and is not saved.
        {manual.length ? ` ${manual.join(" and ")} can only be chosen by hand.` : ""}
      </p>
      <p role="status">
        {found ? `You appear to be at ${names[found]}. This is an estimate: nothing is counted until you check in.` : view.message}
      </p>
      {found && found !== selected ? (
        <button ref={showButton} type="button" className="coastal-button" onClick={(event) => {
          handoff.arm(event.currentTarget);
          router.replace(`/map?beach=${found}`, { scroll: false });
        }}>
          Show {names[found]}
        </button>
      ) : null}
    </div>
  );
}
