import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CoastalShell } from "@/components/coastal-shell";
import { LandingPhoto } from "@/components/landing-photo";
import { ProfileAvatar } from "@/components/profile-avatar";
import { getViewer } from "@/lib/auth";
import { formatDate } from "@/lib/beaches";
import { translations } from "@/lib/i18n/messages";
import { getLocale } from "@/lib/i18n/server";
import { isUuid } from "@/lib/media/rules";
import { ownProfile, parseCaptureCursor, profilePath, PROFILE_PAGE_SIZE, publicProfile } from "@/lib/profile/data";
import { instagramProfileUrl } from "@/lib/profile/instagram";
import { parseUsername } from "@/lib/profile/rules";
import "../../landing.css";

type Props = {
  params: Promise<{ username: string }>;
  searchParams: Promise<{ before?: string | string[]; capture?: string | string[] }>;
};

export async function generateMetadata({ params }: Props) {
  const { username } = parseUsername((await params).username);
  const t = translations(await getLocale());
  return { title: username ? `@${username} · BeachHero` : `${t("profileUnavailable")} · BeachHero` };
}

export default async function PublicProfilePage({ params, searchParams }: Props) {
  const [{ username: raw }, { before, capture }, locale] = await Promise.all([params, searchParams, getLocale()]);
  const { username } = parseUsername(raw);
  if (!username || (capture !== undefined && !isUuid(capture))) notFound();
  const t = translations(locale);
  const canonical = profilePath(username);
  const path = profilePath(username, capture);
  const cursor = parseCaptureCursor(before);
  function pagePath(before?: string) {
    const url = new URLSearchParams(isUuid(capture) ? { capture } : undefined);
    if (before) url.set("before", before);
    return `${canonical}?${url}`;
  }
  const currentPath = cursor && typeof before === "string" ? pagePath(before) : path;
  if (username !== raw) redirect(currentPath);
  const { supabase, user } = await getViewer();
  const { data: profile, error } = await publicProfile(supabase, username, cursor, capture);
  if (!error && !profile) notFound();
  // The owner sees a way back to settings. If that lookup fails the link is simply left out.
  const isOwner = Boolean(user && profile && await ownProfile(supabase).then(
    ({ data, error: ownError }) => !ownError && data?.username === profile.username, () => false));
  const instagramUrl = profile ? instagramProfileUrl(profile.instagram) : null;

  const captures = profile?.captures.slice(0, PROFILE_PAGE_SIZE) ?? [];
  const last = profile && profile.captures.length > PROFILE_PAGE_SIZE ? captures.at(-1) : undefined;
  const older = last ? pagePath(`${last.captured_on}|${last.published_at}|${last.id}`) : null;

  return (
    <CoastalShell active="profile" guest={!user} returnTo={currentPath}>
      <div className="stack public-profile">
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
              {isOwner ? <Link className="profile-inline-link" href="/settings" prefetch={false}>{t("profileEdit")}</Link> : null}
            </div>
          </header>
        ) : <h1>{t("publicProfile")}</h1>}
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
    </CoastalShell>
  );
}
