"use client";

import { useLocale, useTranslations } from "@/lib/i18n/client";
import { useRouter } from "next/navigation";
import {
  startTransition, useActionState, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent,
} from "react";
import { checkInAction, checkOutAction, type CheckInState } from "@/app/actions/check-in";
import {
  ACTIVITIES, DEFAULT_CHECK_IN_HOURS, expiryCheckDelay, hourChoices, hoursForActivity, minutesLeft, type Activity,
} from "@/lib/check-in-hours";
import { intlLocale } from "@/lib/i18n/locale";
import { formatDuration, formatHoursMinutes, messageParts, plural } from "@/lib/i18n/messages";
import styles from "./map.module.css";
import { useFocusHandoff } from "./use-focus-handoff";

export type { Activity };
/**
 * `expiresAt` is the database's expiry, shown as a time of day. `remainingMs` is the time left when the server made
 * the page (at `checkedAt`, which also tells one server answer from the next); the countdown and the expiry check
 * run from it on a monotonic clock, never from the device's date and time.
 */
export type CheckIn = {
  beachId: string; beachName: string; activity: Activity; expiresAt: string; remainingMs: number; checkedAt: number;
};

// The viewer's own clock, rendered only after hydration to avoid a mismatch.
function SessionStatus({ checkIn }: { checkIn: CheckIn }) {
  const t = useTranslations();
  const locale = useLocale();
  const time = useSyncExternalStore(
    () => () => undefined,
    () => new Date(checkIn.expiresAt).toLocaleTimeString(intlLocale(locale), { hour: "numeric", minute: "2-digit" }),
    () => "",
  );
  const surfing = checkIn.activity === "surfing";
  const key = time
    ? surfing ? "checkedInSurfingUntil" : "checkedInFilmingUntil"
    : surfing ? "checkedInSurfing" : "checkedInFilming";
  return messageParts(t(key), {
    beach: <strong key="beach">{checkIn.beachName}</strong>,
    time: <time key="time" dateTime={checkIn.expiresAt}>{time}</time>,
  });
}

// One shared one-second clock for the countdown, read from performance.now(): monotonic, so changing or
// correcting the device's date and time does not move it. 0 (no reading) on the server and before hydration.
const clock = { now: 0, listeners: new Set<() => void>(), timer: undefined as ReturnType<typeof setInterval> | undefined };
function subscribeClock(listener: () => void) {
  clock.listeners.add(listener);
  if (!clock.timer) {
    clock.now = performance.now();
    clock.timer = setInterval(() => {
      clock.now = performance.now();
      for (const notify of clock.listeners) notify();
    }, 1_000);
  }
  return () => {
    clock.listeners.delete(listener);
    if (!clock.listeners.size) { clearInterval(clock.timer); clock.timer = undefined; }
  };
}

// When each server answer's time left runs out on the monotonic clock: fixed when the answer first reaches the
// browser, so delivery time only makes the countdown later, never earlier.
const deadlines = new Map<string, number>();
const answerKey = (checkIn: CheckIn) => `${checkIn.checkedAt}|${checkIn.expiresAt}`;
function useDeadline(checkIn: CheckIn | null) {
  const key = checkIn ? answerKey(checkIn) : null;
  const remainingMs = checkIn?.remainingMs ?? 0;
  const subscribe = useCallback((notify: () => void) => {
    if (key === null) return () => undefined;
    if (!deadlines.has(key)) {
      deadlines.set(key, performance.now() + remainingMs);
      notify();
    }
    return () => { deadlines.delete(key); };
  }, [key, remainingMs]);
  return useSyncExternalStore(subscribe, () => (key === null ? null : deadlines.get(key) ?? null), () => null);
}

// Time left, counted down from the server's answer. Kept out of the status line so a screen reader is not
// interrupted every minute. Once it runs out the line goes quiet and the status stays as it is until the
// server confirms the end (the status then changes, and is announced).
function TimeLeft({ deadline }: { deadline: number | null }) {
  const t = useTranslations();
  const locale = useLocale();
  const now = useSyncExternalStore(subscribeClock, () => clock.now, () => 0);
  const minutes = now && deadline !== null ? minutesLeft(deadline - now) : 0;
  return (
    <p className={styles.timeLeft}>
      {minutes > 0 ? messageParts(t("timeLeft"), {
        time: <time key="time" dateTime={`PT${Math.floor(minutes / 60)}H${minutes % 60}M`}>{formatHoursMinutes(locale, minutes)}</time>,
      }) : null}
    </p>
  );
}

// Role and duration. Mounted again for each beach, so another beach starts from the saved activity and 2 hours.
function CheckInChoices({ beachName, initialActivity, describedBy }: {
  beachName: string; initialActivity: Activity; describedBy: string;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const [activity, setActivity] = useState<Activity>(initialActivity);
  const [hours, setHours] = useState(() => hoursForActivity(initialActivity, DEFAULT_CHECK_IN_HOURS));
  const durationId = useId();
  const choose = (next: Activity) => {
    setActivity(next);
    // A picked duration that the new role allows stays; a longer one becomes the new role's maximum.
    setHours((current) => hoursForActivity(next, current));
  };
  return (
    <>
      <fieldset>
        <legend>{t("activityAtBeach", { beach: beachName })}</legend>
        {ACTIVITIES.map((option) => (
          <label key={option}>
            <input type="radio" name="activity" value={option} required
              checked={activity === option} onChange={() => choose(option)} />
            <span>{t(option)}</span>
          </label>
        ))}
      </fieldset>
      <div className={styles.duration}>
        <label htmlFor={durationId}>{t("checkInDuration")}</label>
        <select id={durationId} name="hours" value={hours} required aria-describedby={describedBy}
          onChange={(event) => setHours(Number(event.target.value))}>
          {hourChoices(activity).map((choice) => (
            <option key={choice} value={choice}>{plural(locale, choice, "hourOne", "hourOther")}</option>
          ))}
        </select>
      </div>
      <p id={describedBy} className="muted">{t("checkInPrivacy", { duration: formatDuration(locale, hours * 60) })}</p>
    </>
  );
}

export function CheckInPanel({ beachId, beachName, checkIn }: {
  beachId: string; beachName: string; checkIn: CheckIn | null;
}) {
  const t = useTranslations();
  const router = useRouter();
  const [state, submit, saving] = useActionState<CheckInState, FormData>(checkInAction, {});
  const [leaveState, leave, leaving] = useActionState<CheckInState, FormData>(checkOutAction, {});
  const error = state.error ?? leaveState.error;
  const here = checkIn?.beachId === beachId;
  const busy = saving || leaving;
  const status = useRef<HTMLParagraphElement>(null);
  const handoff = useFocusHandoff();
  const helpId = useId();
  const deadline = useDeadline(checkIn);

  // One operation at a time. Buttons stay focusable while it runs, so repeats
  // are refused here. Every finished action returns a new state object.
  const sending = useRef(false);
  useEffect(() => {
    sending.current = false;
  }, [state, leaveState]);
  const send = (dispatch: (data: FormData) => void) => (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending.current) return;
    sending.current = true;
    const data = new FormData(event.currentTarget);
    handoff.arm((event.nativeEvent as SubmitEvent).submitter);
    startTransition(() => dispatch(data));
  };

  // "Check out" can disappear after it succeeds, at expiry, or with any refresh (the page coming back into
  // view, the minute poll) that finds the check-in gone. Focus on it is watched from the moment it arrives,
  // and continues from the new status only if it was still there: never if the person went elsewhere.
  useLayoutEffect(() => {
    if (!checkIn) handoff.settle(status.current);
  }, [checkIn, handoff]);

  // When the time left runs out, ask the server: the status, the totals and "Check out" follow its answer, and
  // nothing says the check-in ended before it does. Each answer brings its own time left, so a wrong device
  // clock cannot run the countdown early, and a server that still counts the check-in is asked again later.
  useEffect(() => {
    if (deadline === null) return;
    const timer = setTimeout(() => router.refresh(), expiryCheckDelay(deadline - performance.now()));
    return () => clearTimeout(timer);
  }, [deadline, router]);

  return (
    <section className={`panel ${styles.checkIn}`} aria-labelledby="check-in-heading">
      <h3 id="check-in-heading">{t("yourSession")}</h3>
      <p ref={status} role="status" tabIndex={-1}>
        {checkIn ? <SessionStatus checkIn={checkIn} /> : t("notCheckedIn")}
      </p>
      {checkIn ? <TimeLeft deadline={deadline} /> : null}
      <form action={submit} onSubmit={send(submit)} className={styles.checkInForm}>
        <input type="hidden" name="beach" value={beachId} />
        <CheckInChoices key={beachId} beachName={beachName} initialActivity={checkIn?.activity ?? "surfing"} describedBy={helpId} />
        <button type="submit" className="coastal-button" aria-disabled={busy || undefined}>
          {saving ? t("saving") : t(here ? "checkInRenew" : checkIn ? "checkInMove" : "checkIn", { beach: beachName })}
        </button>
      </form>
      {checkIn ? (
        <form action={leave} onSubmit={send(leave)}>
          <input type="hidden" name="beach" value={beachId} />
          <button type="submit" className="secondary coastal-button" aria-disabled={busy || undefined}
            onFocus={(event) => handoff.arm(event.currentTarget)}>
            {leaving ? t("checkingOut") : t("checkOut")}
          </button>
        </form>
      ) : null}
      {error ? <p className="error" role="alert">{t(error)}</p> : null}
    </section>
  );
}
