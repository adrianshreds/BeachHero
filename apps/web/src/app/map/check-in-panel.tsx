"use client";

import { useActionState, useSyncExternalStore } from "react";
import { checkInAction, checkOutAction, type CheckInState } from "@/app/actions/check-in";
import styles from "./map.module.css";

export type Activity = "surfing" | "filming";
export type CheckIn = { beachId: string; beachName: string; activity: Activity; expiresAt: string };

const ACTIVITY: Record<Activity, string> = { surfing: "Surfing", filming: "Behind a camera" };

// The viewer's own clock, rendered only after hydration to avoid a mismatch.
function LocalTime({ iso }: { iso: string }) {
  const text = useSyncExternalStore(
    () => () => undefined,
    () => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
    () => "",
  );
  return text ? <> until <time dateTime={iso}>{text}</time></> : null;
}

export function CheckInPanel({ beachId, beachName, checkIn, lifetime }: {
  beachId: string; beachName: string; checkIn: CheckIn | null; lifetime: string;
}) {
  const [state, submit, saving] = useActionState<CheckInState, FormData>(checkInAction, {});
  const [leaveState, leave, leaving] = useActionState<CheckInState, FormData>(checkOutAction, {});
  const here = checkIn?.beachId === beachId;
  const busy = saving || leaving;

  return (
    <section className={`panel ${styles.checkIn}`} aria-labelledby="check-in-heading">
      <h3 id="check-in-heading">Your session</h3>
      <p role="status">
        {checkIn
          ? <>You are counted at <strong>{checkIn.beachName}</strong> as {ACTIVITY[checkIn.activity].toLowerCase()}<LocalTime iso={checkIn.expiresAt} />.</>
          : "You are not counted at any beach."}
      </p>
      <form action={submit} className={styles.checkInForm}>
        <input type="hidden" name="beach" value={beachId} />
        {/* Remounts with the saved activity after each change. */}
        <fieldset key={`${beachId}:${checkIn?.activity ?? ""}`}>
          <legend>What are you doing at {beachName}?</legend>
          {(Object.keys(ACTIVITY) as Activity[]).map((activity) => (
            <label key={activity}>
              <input type="radio" name="activity" value={activity} required
                defaultChecked={activity === (checkIn?.activity ?? "surfing")} />
              <span>{ACTIVITY[activity]}</span>
            </label>
          ))}
        </fieldset>
        <button type="submit" className="coastal-button" disabled={busy}>
          {saving ? "Saving…" : here ? `Update or renew at ${beachName}` : checkIn ? `Move to ${beachName}` : `Check in at ${beachName}`}
        </button>
        <p className="muted">
          Only the totals are shown. Your check-in ends after {lifetime}, or when you check out.
        </p>
      </form>
      {checkIn ? (
        <form action={leave}>
          <input type="hidden" name="beach" value={beachId} />
          <button type="submit" className="secondary coastal-button" disabled={busy}>
            {leaving ? "Checking out…" : "Check out"}
          </button>
        </form>
      ) : null}
      {state.error || leaveState.error ? <p className="error" role="alert">{state.error ?? leaveState.error}</p> : null}
    </section>
  );
}
