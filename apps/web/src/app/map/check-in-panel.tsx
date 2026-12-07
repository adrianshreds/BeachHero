"use client";

import { useLocale, useTranslations } from "@/lib/i18n/client";
import { useRouter } from "next/navigation";
import {
  startTransition, useActionState, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent,
} from "react";
import { checkInAction, checkOutAction, type CheckInState } from "@/app/actions/check-in";
import {
  ACTIVITIES, DEFAULT_CHECK_IN_HOURS, hourChoices, hoursForActivity, minutesLeft, type Activity,
} from "@/lib/check-in-hours";
import { intlLocale } from "@/lib/i18n/locale";
import { formatDuration, formatHoursMinutes, messageParts, plural } from "@/lib/i18n/messages";
import styles from "./map.module.css";
import { useFocusHandoff } from "./use-focus-handoff";

export type { Activity };
export type CheckIn = { beachId: string; beachName: string; activity: Activity; expiresAt: string };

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

// One shared one-second clock for the countdown. 0 (no reading) on the server and before hydration.
const clock = { now: 0, listeners: new Set<() => void>(), timer: undefined as ReturnType<typeof setInterval> | undefined };
function subscribeClock(listener: () => void) {
  clock.listeners.add(listener);
  if (!clock.timer) {
    clock.now = Date.now();
    clock.timer = setInterval(() => {
      clock.now = Date.now();
      for (const notify of clock.listeners) notify();
    }, 1_000);
  }
  return () => {
    clock.listeners.delete(listener);
    if (!clock.listeners.size) { clearInterval(clock.timer); clock.timer = undefined; }
  };
}

// Time left, counted from the database's expiry. Kept out of the status line so a screen reader is not
// interrupted every minute; the status itself changes (and is announced) when the check-in ends.
function TimeLeft({ expiresAt }: { expiresAt: string }) {
  const t = useTranslations();
  const locale = useLocale();
  const now = useSyncExternalStore(subscribeClock, () => clock.now, () => 0);
  const minutes = now ? minutesLeft(expiresAt, now) : null;
  return (
    <p className={styles.timeLeft}>
      {minutes === null ? null : minutes > 0 ? messageParts(t("timeLeft"), {
        time: <time key="time" dateTime={`PT${Math.floor(minutes / 60)}H${minutes % 60}M`}>{formatHoursMinutes(locale, minutes)}</time>,
      }) : t("checkInEnded")}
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
  const checkoutForm = useRef<HTMLFormElement>(null);
  const handoff = useFocusHandoff();
  const { arm } = handoff;
  const helpId = useId();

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

  // "Check out" disappears once it succeeds; continue from the new status.
  useLayoutEffect(() => {
    if (!checkIn) handoff.settle(status.current);
  }, [checkIn, handoff]);

  // At the database's expiry, ask the server again: the status, the totals and "Check out" follow what it
  // says. A clock slightly ahead of the server's gets a few more checks; renewing or leaving cancels them.
  const expiresAt = checkIn?.expiresAt;
  useEffect(() => {
    const end = expiresAt ? Date.parse(expiresAt) : NaN;
    if (!Number.isFinite(end)) return;
    let checks = 0;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      // Someone on "Check out" continues from the status once the button goes away.
      const active = document.activeElement;
      if (active && checkoutForm.current?.contains(active)) arm(active);
      router.refresh();
      if (++checks < 12) timer = setTimeout(check, 5_000);
    };
    timer = setTimeout(check, Math.min(Math.max(0, end - Date.now()), 2 ** 31 - 1) + 500);
    return () => clearTimeout(timer);
  }, [expiresAt, router, arm]);

  return (
    <section className={`panel ${styles.checkIn}`} aria-labelledby="check-in-heading">
      <h3 id="check-in-heading">{t("yourSession")}</h3>
      <p ref={status} role="status" tabIndex={-1}>
        {checkIn ? <SessionStatus checkIn={checkIn} /> : t("notCheckedIn")}
      </p>
      {checkIn ? <TimeLeft expiresAt={checkIn.expiresAt} /> : null}
      <form action={submit} onSubmit={send(submit)} className={styles.checkInForm}>
        <input type="hidden" name="beach" value={beachId} />
        <CheckInChoices key={beachId} beachName={beachName} initialActivity={checkIn?.activity ?? "surfing"} describedBy={helpId} />
        <button type="submit" className="coastal-button" aria-disabled={busy || undefined}>
          {saving ? t("saving") : t(here ? "checkInRenew" : checkIn ? "checkInMove" : "checkIn", { beach: beachName })}
        </button>
      </form>
      {checkIn ? (
        <form ref={checkoutForm} action={leave} onSubmit={send(leave)}>
          <input type="hidden" name="beach" value={beachId} />
          <button type="submit" className="secondary coastal-button" aria-disabled={busy || undefined}>
            {leaving ? t("checkingOut") : t("checkOut")}
          </button>
        </form>
      ) : null}
      {error ? <p className="error" role="alert">{t(error)}</p> : null}
    </section>
  );
}
