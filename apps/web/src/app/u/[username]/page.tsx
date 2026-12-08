import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ClipActivity } from "@/components/clip-activity";
import { CoastalShell } from "@/components/coastal-shell";
import { LandingPhoto } from "@/components/landing-photo";
import { PinButton } from "@/components/pin-button";
import { ProfileAvatar } from "@/components/profile-avatar";
import { getViewer } from "@/lib/auth";
import { formatDate } from "@/lib/beaches";
import { formatNumber, translations } from "@/lib/i18n/messages";
import { getLocale } from "@/lib/i18n/server";
import { isUuid } from "@/lib/media/rules";
import { parseActivity, parseActivityCursor } from "@/lib/profile/activity";
import {
  lifetimeShakas, ownerPinIds, parseCaptureCursor, profilePath, PROFILE_PAGE_SIZE, profilePins, publicProfile,
} from "@/lib/profile/data";
import { instagramProfileUrl } from "@/lib/profile/instagram";
import { parseUsername } from "@/lib/profile/rules";
import "../../landing.css";

type Props = {
  params: Promise<{ username: string }>;
  searchParams: Promise<{
    before?: string | string[]; capture?: string | string[]; day?: string | string[]; clips?: string | string[];
  }>;
};

export async function generateMetadata({ params }: Props) {
  const { username } = parseUsername((await params).username);
  const t = translations(await getLocale());
  return { title: username ? `@${username} · BeachHero` : `${t("profileUnavailable")} · BeachHero` };
}

export default async function PublicProfilePage({ params, searchParams }: Props) {
  const [{ username: raw }, { before, capture, day, clips }, locale] = await Promise.all([params, searchParams, getLocale()]);
  const { username } = parseUsername(raw);
  if (!username || (capture !== undefined && !isUuid(capture))) notFound();
  const t = translations(locale);
  const canonical = profilePath(username);
  const path = profilePath(username, capture);
  const cursor = parseCaptureCursor(before);
  const activityCursor = parseActivityCursor(day, clips);
  function pagePath(before?: string, activity = false) {
    const url = new URLSearchParams(isUuid(capture) ? { capture } : undefined);
    if (before) url.set("before", before);
    if (activity && activityCursor) {
      url.set("day", activityCursor.day);
      if (activityCursor.before) url.set("clips", `${activityCursor.before.time}|${activityCursor.before.id}`);
    }
    return `${canonical}?${url}`;
  }
  const captureBefore = cursor && typeof before === "string" ? before : undefined;
  // Activity links keep the capture page; capture paging starts the activity again on its newest clips.
  const activityBase = captureBefore ? pagePath(captureBefore) : path;
  const currentPath = captureBefore || activityCursor ? pagePath(captureBefore, true) : path;
  if (username !== raw) redirect(currentPath);
  const { db, user } = await getViewer();
  const { data: profile, error } = await publicProfile(db, username, cursor, capture, activityCursor);
  if (!error && !profile) notFound();
  // Identity, pins and ownership all come from that one snapshot of the profile, keyed by its account,
  // so a rename between requests cannot attach another account's pins or controls to this page.
  const isOwner = Boolean(user && profile && !error && profile.viewer_owns === true);
  const pins = profile && !error ? profilePins(profile.pins) : [];
  const pinned = profile && !error && isOwner ? ownerPinIds(profile) : null;
  const instagramUrl = profile ? instagramProfileUrl(profile.instagram) : null;
  const activity = profile && !error ? parseActivity(profile.activity_today, profile.activity) : null;
  const shakas = profile && !error ? lifetimeShakas(profile.lifetime_shakas) : null;
  const clipTitle = (item: { caption: string | null; beach: string }) =>
    item.caption ?? t("profileActivityUntitled", { beach: item.beach });

  const captures = profile?.captures.slice(0, PROFILE_PAGE_SIZE) ?? [];
  const last = profile && profile.captures.length > PROFILE_PAGE_SIZE ? captures.at(-1) : undefined;
  const older = last ? pagePath(`${last.captured_on}|${last.published_at}|${last.id}`) : null;

  return (
    <CoastalShell active="profile" guest={!user} returnTo={currentPath}>
      <div className="public-profile">
        {profile && !error ? (
          <header className="panel profile-heading">
            <ProfileAvatar username={profile.username} version={profile.avatar_version} />
            <div className="workspace-heading profile-identity">
              <p className="eyebrow">{t("publicProfile")}</p>
              <h1>@{profile.username}</h1>
              {profile.bio ? <p className="profile-bio">{profile.bio}</p> : null}
              {instagramUrl && profile.instagram ? (
                <a className="profile-social" href={instagramUrl} target="_blank" rel="noopener noreferrer nofollow ugc">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.5" cy="6.5" r=".6" />
                  </svg>
                  <span>{t("profileInstagramLabel", { handle: profile.instagram })}</span>
                  <span aria-hidden="true">↗</span>
                  <span className="visually-hidden">{t("profileOpensNewTab")}</span>
                </a>
              ) : null}
            </div>
            {shakas !== null ? (
              <p className="profile-lifetime">
                <strong>{formatNumber(locale, shakas)}</strong>{" "}
                <span>{t(new Intl.PluralRules(locale).select(shakas) === "one" ? "profileLifetimeShakaOne" : "profileLifetimeShakaOther")}</span>
              </p>
            ) : null}
            {isOwner ? <Link className="button secondary profile-edit" href="/settings" prefetch={false}>{t("profileEdit")}</Link> : null}
          </header>
        ) : <h1>{t("publicProfile")}</h1>}
        <div className="profile-main">
        {profile && !error ? (
          <section className="panel profile-pins" aria-labelledby="profile-pins-heading">
            <h2 id="profile-pins-heading">{t("profilePins")}</h2>
            {pins.length ? (
              <ul className="profile-pin-list">
                {pins.map((pin) => (
                  <li key={pin.id} className="profile-pin">
                    <video src={`/api/media/${pin.id}`} controls playsInline preload="metadata" aria-label={clipTitle(pin)} />
                    <div className="profile-pin-text">
                      <Link href={`/media/${pin.id}`} prefetch={false} aria-label={t("pinOpen", { title: clipTitle(pin) })}>
                        <strong>{clipTitle(pin)}</strong>
                      </Link>
                      <span>{pin.beach}</span>
                      <time dateTime={pin.captured_on}>{formatDate(pin.captured_on, locale)}</time>
                    </div>
                    {pinned ? <PinButton mediaId={pin.id} back={currentPath} pinned title={clipTitle(pin)} /> : null}
                  </li>
                ))}
              </ul>
            ) : <p className="muted">{t(isOwner ? "profilePinsOwnerEmpty" : "profilePinsEmpty")}</p>}
            {isOwner ? <p className="muted profile-pins-help">{t("profilePinsHelp")}</p> : null}
          </section>
        ) : null}
        {activity ? <ClipActivity activity={activity} selectedDay={activityCursor?.day} basePath={activityBase} /> : null}
        <section className="stack" aria-labelledby="profile-captures">
          <h2 id="profile-captures">{t("profileCaptures")}</h2>
          {error ? (
            <>
              <p role="alert" className="error">{t("profileLoadFailed")}</p>
              <a className="profile-inline-link" href={currentPath}>{t("tryAgain")}</a>
            </>
          ) : captures.length === 0 ? (
            <p className="panel muted">{t("profileCapturesEmpty")}</p>
          ) : (
            <ul className="coastal-captures">
              {captures.map((item) => (
                <li key={item.id}>
                  <Link className="coastal-capture" href={`/media/${item.id}`} prefetch={false}>
                    {item.kind === "photo" ? (
                      <LandingPhoto src={`/api/media/${item.id}?preview=card`} />
                    ) : (
                      <span className="coastal-capture-media coastal-capture-clip">
                        <span className="coastal-play" aria-hidden="true" />
                        <span className="coastal-capture-status">{t("watchClip")}</span>
                      </span>
                    )}
                    <div className="coastal-capture-text">
                      <span className="coastal-media-kind">{t(item.kind)}</span>
                      <h3>{item.beach}</h3>
                      <time dateTime={item.captured_on}>{formatDate(item.captured_on, locale)}</time>
                      {item.caption ? <span className="coastal-capture-caption">{item.caption}</span> : null}
                    </div>
                  </Link>
                  {pinned && item.kind === "clip" ? (
                    <PinButton mediaId={item.id} back={currentPath} pinned={pinned.has(item.id)} title={clipTitle(item)} />
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <div className="action-row">
            {cursor ? <Link className="button secondary" href={path}>{t("profileCapturesNewest")}</Link> : null}
            {older ? <Link className="button secondary" href={older}>{t("profileCapturesOlder")}</Link> : null}
          </div>
        </section>
        </div>
      </div>
    </CoastalShell>
  );
}
