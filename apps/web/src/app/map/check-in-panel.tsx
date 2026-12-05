"use client";

import { useLocale, useTranslations } from "@/lib/i18n/client";
import {
  startTransition, useActionState, useEffect, useLayoutEffect, useRef, useSyncExternalStore, type FormEvent,
} from "react";
import { checkInAction, checkOutAction, type CheckInState } from "@/app/actions/check-in";
import { intlLocale } from "@/lib/i18n/locale";
import { formatDuration, messageParts } from "@/lib/i18n/messages";
import styles from "./map.module.css";
import { useFocusHandoff } from "./use-focus-handoff";

export type Activity = "surfing" | "filming";
export type CheckIn = { beachId: string; beachName: string; activity: Activity; expiresAt: string };

const ACTIVITIES: Activity[] = ["surfing", "filming"];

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

export function CheckInPanel({ beachId, beachName, checkIn, lifetimeMinutes }: {
  beachId: string; beachName: string; checkIn: CheckIn | null; lifetimeMinutes?: number;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const [state, submit, saving] = useActionState<CheckInState, FormData>(checkInAction, {});
  const [leaveState, leave, leaving] = useActionState<CheckInState, FormData>(checkOutAction, {});
  const error = state.error ?? leaveState.error;
  const here = checkIn?.beachId === beachId;
  const busy = saving || leaving;
  const status = useRef<HTMLParagraphElement>(null);
  const handoff = useFocusHandoff();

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

  return (
    <section className={`panel ${styles.checkIn}`} aria-labelledby="check-in-heading">
      <h3 id="check-in-heading">{t("yourSession")}</h3>
      <p ref={status} role="status" tabIndex={-1}>
        {checkIn ? <SessionStatus checkIn={checkIn} /> : t("notCheckedIn")}
      </p>
      <form action={submit} onSubmit={send(submit)} className={styles.checkInForm}>
        <input type="hidden" name="beach" value={beachId} />
        {/* Another beach starts again from the saved activity. */}
        <fieldset key={beachId}>
          <legend>{t("activityAtBeach", { beach: beachName })}</legend>
          {ACTIVITIES.map((activity) => (
            <label key={activity}>
              <input type="radio" name="activity" value={activity} required
                defaultChecked={activity === (checkIn?.activity ?? "surfing")} />
              <span>{t(activity)}</span>
            </label>
          ))}
        </fieldset>
        <button type="submit" className="coastal-button" aria-disabled={busy || undefined}>
          {saving ? t("saving") : t(here ? "checkInRenew" : checkIn ? "checkInMove" : "checkIn", { beach: beachName })}
        </button>
        <p className="muted">
          {t("checkInPrivacy", { duration: lifetimeMinutes === undefined ? t("limitedTime") : formatDuration(locale, lifetimeMinutes) })}
        </p>
      </form>
      {checkIn ? (
        <form action={leave} onSubmit={send(leave)}>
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
