"use client";

import Link from "next/link";
import { useRef, useState, type KeyboardEvent } from "react";
import { useLocale, useTranslations } from "@/lib/i18n/client";
import { intlLocale, type Locale } from "@/lib/i18n/locale";
import { plural } from "@/lib/i18n/messages";
import {
  ACTIVITY_LEVELS, activityDayHref, activityDays, activityTotal, activityWeeks, defaultActivityDay, moveActivityDay,
  type Activity,
} from "@/lib/profile/activity";

function formatDay(day: string, locale: Locale, style: "long" | "weekday" | "month") {
  const options: Intl.DateTimeFormatOptions = style === "month"
    ? { month: "short", timeZone: "UTC" }
    : style === "weekday"
      ? { weekday: "narrow", timeZone: "UTC" }
      : { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" };
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(intlLocale(locale), options);
}

/**
 * selectedDay comes from the profile URL when a day's later clips were opened; basePath is the profile URL
 * those "more" and "newest" links start from.
 */
export function ClipActivity({ activity, selectedDay, basePath }: { activity: Activity; selectedDay?: string; basePath: string }) {
  const t = useTranslations();
  const locale = useLocale();
  const initial = selectedDay && selectedDay >= activity.first && selectedDay <= activity.today
    ? selectedDay
    : defaultActivityDay(activity);
  const [selected, setSelected] = useState(initial ?? activity.today);
  const cells = useRef(new Map<string, HTMLButtonElement>());
  const weeks = activityWeeks(activity);
  const days = activityDays(activity);
  const total = activityTotal(activity);
  const current = days.find((day) => day.day === selected) ?? days.at(-1)!;
  const clipCount = (count: number) => plural(locale, count, "profileActivityClipOne", "profileActivityClipOther");

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, day: string) {
    const next = moveActivityDay(activity, day, event.key);
    if (!next) return;
    event.preventDefault();
    setSelected(next);
    cells.current.get(next)?.focus();
  }

  // Month names sit above the week where a month first appears: the window's first day, then each 1st.
  const months = weeks.map((week) => {
    const first = week.find((cell) => cell && (cell.day.endsWith("-01") || cell.day === activity.first));
    return first ? formatDay(first.day, locale, "month") : "";
  });
  const weekdays = Array.from({ length: 7 }, (_, index) => formatDay(`2026-11-${String(index + 2).padStart(2, "0")}`, locale, "weekday"));

  return (
    <section className="panel clip-activity" aria-labelledby="clip-activity-heading">
      <div className="clip-activity-head">
        <h2 id="clip-activity-heading">{t("profileActivity")}</h2>
        <p className="clip-activity-total">
          {total ? plural(locale, total, "profileActivityTotalOne", "profileActivityTotalOther") : t("profileActivityNone")}
        </p>
      </div>
      <div className="clip-activity-layout">
      <div className="clip-activity-body">
        <div className="clip-activity-calendar">
          <div className="clip-activity-months" aria-hidden="true">
            <span />
            {months.map((month, index) => <span key={index}>{month}</span>)}
          </div>
          <div role="group" aria-label={t("profileActivityCalendar")} className="clip-activity-grid">
            {weekdays.map((name, row) => (
              <span key={`w${row}`} className="clip-activity-weekday" aria-hidden="true" style={{ gridRow: row + 1 }}>{name}</span>
            ))}
            {weeks.map((week, column) => week.map((cell, row) => cell ? (total === 0 ? (
              // Nothing was posted in the window, so no day summary renders: plain cells, no dead selection ring.
              <span
                key={cell.day}
                className="clip-activity-day"
                data-level={cell.level}
                data-day={cell.day}
                style={{ gridColumn: column + 2, gridRow: row + 1 }}
                role="img"
                aria-label={t("profileActivityDayLabel", { date: formatDay(cell.day, locale, "long"), clips: clipCount(cell.clips) })}
                title={t("profileActivityDayLabel", { date: formatDay(cell.day, locale, "long"), clips: clipCount(cell.clips) })}
              >
                <span className="clip-activity-dot" aria-hidden="true" />
              </span>
            ) : (
              <button
                key={cell.day}
                ref={(node) => { if (node) cells.current.set(cell.day, node); else cells.current.delete(cell.day); }}
                type="button"
                className="clip-activity-day"
                data-level={cell.level}
                data-day={cell.day}
                style={{ gridColumn: column + 2, gridRow: row + 1 }}
                tabIndex={cell.day === selected ? 0 : -1}
                aria-pressed={cell.day === selected}
                aria-label={t("profileActivityDayLabel", { date: formatDay(cell.day, locale, "long"), clips: clipCount(cell.clips) })}
                title={t("profileActivityDayLabel", { date: formatDay(cell.day, locale, "long"), clips: clipCount(cell.clips) })}
                onClick={() => setSelected(cell.day)}
                onKeyDown={(event) => onKeyDown(event, cell.day)}
              >
                <span className="clip-activity-dot" aria-hidden="true" />
              </button>
            )) : <span key={`${column}-${row}`} aria-hidden="true" style={{ gridColumn: column + 2, gridRow: row + 1 }} />))}
          </div>
        </div>
        <div className="clip-activity-legend" aria-hidden="true">
          <span>{t("profileActivityFewer")}</span>
          {Array.from({ length: ACTIVITY_LEVELS + 1 }, (_, level) => <span key={level} className="clip-activity-dot" data-level={level} />)}
          <span>{t("profileActivityMore")}</span>
        </div>
        <p className="muted clip-activity-help">{t("profileActivityHelp")}</p>
      </div>
      {total ? (
        <div className="clip-activity-selected" aria-live="polite">
          <h3>{t("profileActivityThatDay")}</h3>
          <p className="clip-activity-date">
            <time dateTime={current.day}>{formatDay(current.day, locale, "long")}</time> · {clipCount(current.clips)}
          </p>
          {current.available.length ? (
            <ul className="clip-activity-clips">
              {current.available.map((clip) => (
                <li key={clip.id}>
                  <Link href={`/media/${clip.id}`} prefetch={false}>
                    <strong>{clip.caption ?? t("profileActivityUntitled", { beach: clip.beach })}</strong>
                    <span>{clip.beach}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
          {current.more || current.after ? (
            <p className="clip-activity-pages">
              {current.after ? (
                <Link href={activityDayHref(basePath, current.day)} prefetch={false}>{t("profileActivityNewestClips")}</Link>
              ) : null}
              {current.more ? (
                <Link href={activityDayHref(basePath, current.day, current.available.at(-1))} prefetch={false}>
                  {t("profileActivityMoreClips")}
                </Link>
              ) : null}
            </p>
          ) : null}
          {current.clips > current.playable ? (
            <p className="muted">
              {plural(locale, current.clips - current.playable, "profileActivityUnavailableOne", "profileActivityUnavailableOther")}
            </p>
          ) : null}
          {current.clips ? null : <p className="muted">{t("profileActivityDayEmpty")}</p>}
        </div>
      ) : null}
      </div>
    </section>
  );
}
