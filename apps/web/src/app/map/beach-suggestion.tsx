"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { detectBeach } from "@/lib/beach-detect";
import { BEACH_PLACES } from "@/lib/beach-geography";
import styles from "./map.module.css";

const MANUAL = "Choose your beach from the list.";

// One foreground reading, on request. No watching and no background use. The
// result only selects a beach; nothing is counted until the person confirms.
export function BeachSuggestion({ names }: { names: Record<string, string> }) {
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [looking, setLooking] = useState(false);
  const asked = useRef(false);

  const locate = useCallback(() => {
    if (!navigator.geolocation) {
      setMessage(`This browser cannot share a location. ${MANUAL}`);
      return;
    }
    setLooking(true);
    setMessage("Checking your location on this device…");
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      setLooking(false);
      const result = detectBeach(coords, BEACH_PLACES);
      if (result.kind === "match" && names[result.beachId]) {
        setMessage(`You appear to be at ${names[result.beachId]}. This is an estimate: nothing is counted until you check in.`);
        router.replace(`/map?beach=${result.beachId}`, { scroll: false });
      } else if (result.kind === "imprecise") {
        setMessage(`Your location is not precise enough to suggest a beach. ${MANUAL}`);
      } else if (result.kind === "overlap") {
        setMessage(`Your location is near more than one beach. ${MANUAL}`);
      } else {
        setMessage(`You do not appear to be at a beach we can detect. ${MANUAL}`);
      }
    }, (error) => {
      setLooking(false);
      setMessage(error.code === error.PERMISSION_DENIED
        ? `Location access is off. ${MANUAL}`
        : `Your location is unavailable right now. ${MANUAL}`);
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 10_000 });
  }, [names, router]);

  // Someone who already allowed location gets a suggestion on opening. Anyone
  // else is asked only after pressing the button.
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    navigator.permissions?.query({ name: "geolocation" }).then((status) => {
      if (status.state === "granted") locate();
    }, () => undefined);
  }, [locate]);

  const manual = Object.keys(names).filter((id) => !BEACH_PLACES[id]?.outline).map((id) => names[id]);
  return (
    <div className={styles.suggestion}>
      <button type="button" className="secondary coastal-button" onClick={locate} disabled={looking}>
        Use my location to suggest a beach
      </button>
      <p className="muted">
        Your position stays on this device and is not saved.
        {manual.length ? ` ${manual.join(" and ")} can only be chosen by hand.` : ""}
      </p>
      <p role="status">{message}</p>
    </div>
  );
}
