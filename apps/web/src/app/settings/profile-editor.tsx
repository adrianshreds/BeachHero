"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ProfileLinkStatus } from "@/components/profile-link-status";
import { ProfileAvatar } from "@/components/profile-avatar";
import { loginPath } from "@/lib/auth-links";
import { useTranslations } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/messages";
import { ownAvatarPath, profilePath, type OwnProfile } from "@/lib/profile/data";
import { announceOwnAvatar } from "@/lib/profile/own-avatar-signal";
import { parseInstagramHandle } from "@/lib/profile/instagram";
import { AVATAR_TYPES, countBioCharacters, isAvatarType, MAX_AVATAR_INPUT_BYTES, MAX_BIO_LENGTH, validateBio } from "@/lib/profile/rules";

type Operation = "save" | "upload" | "remove" | "visibility" | "instagram";
type Field = "username" | "bio" | "instagram" | "avatar";
type Patch = { username?: string; bio?: string; instagram?: string | null };
type Notice = { message: MessageKey; error?: boolean; field?: Field };

export function ProfileEditor({ initial }: { initial: OwnProfile }) {
  const t = useTranslations();
  const router = useRouter();
  const [profile, setProfile] = useState(initial);
  const [username, setUsername] = useState(initial.username ?? "");
  const [bio, setBio] = useState(initial.bio ?? "");
  const [instagram, setInstagram] = useState(initial.instagram ?? "");
  const [pending, setPending] = useState<Operation | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const sending = useRef(false);
  const photoInput = useRef<HTMLInputElement>(null);
  const visibilityDialog = useRef<HTMLDialogElement>(null);
  const fields = { username: useRef<HTMLInputElement>(null), bio: useRef<HTMLTextAreaElement>(null), instagram: useRef<HTMLInputElement>(null) };
  const bioCount = countBioCharacters(bio);
  const bioTooLong = bioCount > MAX_BIO_LENGTH;

  async function run(operation: Operation, work: () => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setPending(operation);
    setNotice(null);
    try {
      await work();
    } catch {
      const message = operation === "visibility" ? "profileVisibilityFailed"
        : operation === "save" || operation === "instagram" ? "profileSaveFailed" : "profileAvatarFailed";
      setNotice({ message, error: true, field: operation === "upload" || operation === "remove" ? "avatar" : undefined });
    } finally {
      sending.current = false;
      setPending(null);
    }
  }

  // A rejected save puts the cursor on the field that needs a change, with the typed value kept.
  useEffect(() => {
    if (notice?.error && (notice.field === "username" || notice.field === "bio" || notice.field === "instagram")) {
      fields[notice.field].current?.focus();
    }
  }, [notice]); // eslint-disable-line react-hooks/exhaustive-deps -- refs are stable

  function signIn() {
    router.replace(loginPath("/settings"));
  }

  // The header's Account button shows this account's public photo. When a change saved here moves its address (a
  // new, replaced or removed photo, hiding or showing the profile, a new username) the button is told directly.
  // Nothing is refetched, so this form stays mounted with everything typed even if a later read would fail.
  const headerPhoto = ownAvatarPath(profile);
  const toldHeader = useRef(headerPhoto);
  useEffect(() => {
    if (toldHeader.current === headerPhoto) return;
    toldHeader.current = headerPhoto;
    announceOwnAvatar(headerPhoto);
  }, [headerPhoto]);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    const form = new FormData(event.currentTarget);
    if (validateBio(form.get("bio")).error) {
      setNotice({ message: "profileBioInvalid", error: true, field: "bio" });
      return;
    }
    const handle = parseInstagramHandle(form.get("instagram"));
    if (handle.error) {
      setNotice({ message: handle.error, error: true, field: "instagram" });
      return;
    }
    // Only what was edited in this form is sent, so nothing this tab merely remembers
    // (a handle removed in another tab, an old username) is written back.
    const nextUsername = String(form.get("username")).trim();
    const nextBio = validateBio(form.get("bio")).bio ?? "";
    const patch: Patch = {};
    if (!profile.username || nextUsername.toLowerCase() !== profile.username.toLowerCase()) patch.username = nextUsername;
    if (nextBio !== (profile.bio ?? "")) patch.bio = nextBio;
    if ((handle.handle ?? null) !== (profile.instagram ?? null)) patch.instagram = handle.handle ?? null;
    // Nothing was edited, so nothing was sent and nothing was saved: say that, not "saved".
    if (Object.keys(patch).length === 0) {
      setNotice({ message: "profileNoChanges" });
      return;
    }
    void run("save", () => saveDetails(patch, "profileSaved"));
  }

  // The request names only the details being changed. The server answers with the saved
  // profile: the form takes it for every detail that was sent or left unedited, and keeps
  // what was typed elsewhere. Typed values also stay in the form when a save is refused.
  async function saveDetails(patch: Patch, done: MessageKey) {
    const response = await fetch("/api/profile", {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
    });
    if (response.status === 401) return signIn();
    if (!response.ok) {
      const { error } = await response.json() as { error: MessageKey };
      const field = error.startsWith("profileUsername") ? "username" : error === "profileBioInvalid" ? "bio"
        : error.startsWith("profileInstagram") ? "instagram" : undefined;
      setNotice({ message: error, error: true, field });
      return;
    }
    const result = await response.json() as { verified?: false; username?: string; bio?: string | null; instagram?: string | null };
    // The save went through but the saved profile could not be read back. Take only the
    // details this request wrote, keep everything typed, and ask for a refresh to verify.
    if (result.verified === false) {
      setProfile((previous) => ({
        ...previous,
        ...result.username === undefined ? {} : { username: result.username },
        ...result.bio === undefined ? {} : { bio: result.bio },
        ...result.instagram === undefined ? {} : { instagram: result.instagram },
      }));
      if (result.username !== undefined) setUsername(result.username);
      if (result.bio !== undefined) setBio(result.bio ?? "");
      if (result.instagram !== undefined) setInstagram(result.instagram ?? "");
      setNotice({ message: "profileSavedUnverified" });
      return;
    }
    const saved = result as { username: string; bio: string | null; instagram: string | null };
    const known = { username: profile.username ?? "", bio: profile.bio ?? "", instagram: profile.instagram ?? "" };
    const latest = { username: saved.username, bio: saved.bio ?? "", instagram: saved.instagram ?? "" };
    let refreshed = false;
    const take = (field: keyof typeof known, current: string, set: (value: string) => void) => {
      const edited = current.trim() !== known[field].trim() && !(field in patch);
      if (edited) return;
      if (!(field in patch) && latest[field] !== known[field]) refreshed = true;
      set(latest[field]);
    };
    take("username", username, setUsername);
    take("bio", bio, setBio);
    take("instagram", instagram, setInstagram);
    setProfile((previous) => ({ ...previous, username: saved.username, bio: saved.bio, instagram: saved.instagram }));
    setNotice({ message: refreshed ? "profileSavedRefreshed" : done });
  }

  // Removing the handle sends the handle alone: whatever this tab remembers or has typed
  // for the username and bio is neither saved nor overwritten.
  function removeInstagram() {
    if (sending.current) return;
    void run("instagram", async () => {
      await saveDetails({ instagram: null }, "profileInstagramRemoved");
      fields.instagram.current?.focus();
    });
  }

  async function changeAvatar(file: File | null) {
    const response = await fetch("/api/profile/avatar", file
      ? { method: "PUT", headers: { "Content-Type": file.type }, body: file }
      : { method: "DELETE" });
    if (response.status === 401) {
      signIn();
      return false;
    }
    if (!response.ok) {
      const result = await response.json() as { error: MessageKey };
      const message = result.error ?? "profileAvatarFailed";
      setNotice({ message, error: true, field: "avatar" });
      return false;
    }
    const version: string | null = file ? (await response.json()).version : null;
    setProfile((previous) => ({ ...previous, avatar_version: version }));
    setNotice({ message: file ? "profileAvatarSaved" : "profileAvatarRemoved" });
    return true;
  }

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get("avatar");
    if (sending.current) return;
    if (!(file instanceof File) || !isAvatarType(file.type)) {
      setNotice({ message: "profileAvatarType", field: "avatar", error: true });
      return;
    }
    if (file.size > MAX_AVATAR_INPUT_BYTES) {
      setNotice({ message: "profileAvatarLarge", field: "avatar", error: true });
      return;
    }
    void run("upload", async () => {
      if (await changeAvatar(file)) form.reset();
    });
  }

  function confirmVisibility() {
    visibilityDialog.current?.close();
    const hidden = !profile.hidden;
    void run("visibility", async () => {
      const response = await fetch("/api/profile/visibility", { method: hidden ? "DELETE" : "PUT" });
      if (response.status === 401) return signIn();
      if (!response.ok) {
        setNotice({ message: "profileVisibilityFailed", error: true });
        return;
      }
      setProfile((previous) => ({ ...previous, hidden }));
      setNotice({ message: hidden ? "profileHidden" : "profileShown" });
    });
  }

  function describedBy(field: Field) {
    return notice?.field === field ? `profile-${field}-hint profile-feedback` : `profile-${field}-hint`;
  }

  const showInstagramFieldError = notice?.field === "instagram";
  const fieldNotice = notice?.error && (notice.field === "username" || notice.field === "bio" || notice.field === "instagram");
  // Success and general errors appear in the panel they belong to; field errors sit by their field.
  const section = !notice || fieldNotice ? null
    : notice.field === "avatar" || notice.message.startsWith("profileAvatar") ? "photo"
      : notice.message.startsWith("profileVisibility") || notice.message === "profileHidden" || notice.message === "profileShown"
        ? "visibility" : "details";
  const feedback = (where: "photo" | "visibility" | "details") => notice && section === where
    ? <p id="profile-feedback" tabIndex={-1} className={notice.error ? "error" : "ok"}
      role={notice.error ? "alert" : "status"}>{t(notice.message)}</p> : null;
  return (
    <div className="profile-settings">
      <section className="panel profile-details-panel" aria-labelledby="public-profile-heading">
        <div className="profile-panel-head">
          <h2 id="public-profile-heading">{t("publicProfile")}</h2>
          {profile.username && !profile.hidden
            ? <Link className="profile-inline-link" href={profilePath(profile.username)} prefetch={false}>
              {t("profileView")} <ProfileLinkStatus />
            </Link>
            : null}
        </div>
        <p className="muted">{t(profile.hidden ? "profileHiddenHelp"
          : profile.username ? "publicProfileOwnerHelp" : "profileFirstSave")}</p>
        <form className="stack" onSubmit={save} aria-label={t("publicProfile")} noValidate>
          <label>
            {t("profileUsername")}
            <span className="input-affix">
              <span aria-hidden="true">@</span>
              <input ref={fields.username} name="username" required maxLength={60} value={username}
                onChange={(event) => setUsername(event.target.value)}
                readOnly={pending === "save"} autoCapitalize="none" spellCheck={false} autoComplete="off"
                aria-describedby={describedBy("username")} aria-invalid={notice?.field === "username" || undefined} />
            </span>
          </label>
          <p id="profile-username-hint" className="muted">{t("profileUsernameHint")} {t("profileUsernameRulesHint")}</p>
          {notice?.field === "username" && notice.error
            ? <p id="profile-feedback" className="error" role="alert">{t(notice.message)}</p> : null}
          {profile.username && username.trim().toLowerCase() !== profile.username
            ? <p className="notice">{t("profileRenameNotice")}</p>
            : null}
          <label>
            {t("profileBio")}
            <textarea ref={fields.bio} name="bio" value={bio} onChange={(event) => {
              setBio(event.target.value);
              if (notice?.field === "bio") setNotice(null);
            }} readOnly={pending === "save"} aria-describedby={`${describedBy("bio")} profile-bio-count`}
              aria-invalid={bioTooLong || notice?.field === "bio" || undefined} />
          </label>
          <div className="profile-bio-meta">
            <p id="profile-bio-hint" className="muted">{t("profileBioHint", { length: MAX_BIO_LENGTH })}</p>
            <p id="profile-bio-count" className={bioTooLong ? "error" : "muted"}>
              {t("profileBioCount", { count: bioCount, length: MAX_BIO_LENGTH })}
            </p>
          </div>
          {notice?.field === "bio" && notice.error
            ? <p id="profile-feedback" className="error" role="alert">{t(notice.message)}</p> : null}
          <label>
            {t("profileInstagram")}
            <span className="input-affix">
              <span aria-hidden="true">@</span>
              <input ref={fields.instagram} name="instagram" maxLength={60} value={instagram}
                onChange={(event) => {
                  setInstagram(event.target.value);
                  if (notice?.field === "instagram") setNotice(null);
                }}
                readOnly={pending === "save" || pending === "instagram"} autoCapitalize="none" spellCheck={false}
                autoComplete="off"
                aria-describedby={showInstagramFieldError ? "profile-instagram-hint profile-feedback" : "profile-instagram-hint"}
                aria-invalid={showInstagramFieldError || undefined} />
            </span>
          </label>
          <p id="profile-instagram-hint" className="muted">{t("profileInstagramHint")}</p>
          {showInstagramFieldError && notice?.error
            ? <p id="profile-feedback" className="error" role="alert">{t(notice.message)}</p> : null}
          <div className="action-row">
            <button type="submit" className="coastal-button" aria-disabled={Boolean(pending)}>
              {t(pending === "save" ? "saving" : "profileSave")}
            </button>
            {profile.instagram ? (
              <button type="button" className="secondary" aria-disabled={Boolean(pending)} onClick={removeInstagram}>
                {t(pending === "instagram" ? "profileInstagramRemoving" : "profileInstagramRemove")}
              </button>
            ) : null}
          </div>
        </form>
        {feedback("details")}
      </section>
      <div className="profile-side">
        <section className="panel profile-photo-editor" aria-labelledby="profile-picture-heading">
          <h2 id="profile-picture-heading">{t("profileAvatar")}</h2>
          <div className="profile-photo-row">
            {profile.hidden && profile.avatar_version ? <p className="muted">{t("profileAvatarHidden")}</p>
              : <ProfileAvatar username={profile.username} version={profile.avatar_version} />}
            <p id="profile-avatar-hint" className="muted">{t(profile.username ? "profileAvatarHelp" : "profileAvatarNeedsUsername")}</p>
          </div>
          {profile.username ? (
            <form className="stack" onSubmit={upload} aria-label={t("profileAvatar")}>
              <input ref={photoInput} type="file" name="avatar" required accept={AVATAR_TYPES.join(",")}
                disabled={pending === "upload"} aria-labelledby="profile-picture-heading" aria-describedby={describedBy("avatar")}
                aria-invalid={notice?.field === "avatar" || undefined} />
              <div className="action-row">
                <button type="submit" className="secondary" aria-disabled={Boolean(pending)}>
                  {t(pending === "upload" ? "uploading" : profile.avatar_version ? "profileAvatarReplace" : "profileAvatarUpload")}
                </button>
                {profile.avatar_version || pending === "remove" ? (
                  <button type="button" className="text-button" aria-disabled={Boolean(pending)}
                    onClick={(event) => {
                      const button = event.currentTarget;
                      void run("remove", async () => {
                        if (await changeAvatar(null) && document.activeElement === button) photoInput.current?.focus();
                      });
                    }}>
                    {t(pending === "remove" ? "profileAvatarRemoving" : "profileAvatarRemove")}
                  </button>
                ) : null}
              </div>
            </form>
          ) : null}
          {feedback("photo")}
        </section>
        {profile.username ? (
          <section className="panel profile-visibility" aria-labelledby="profile-visibility-heading">
            <h2 id="profile-visibility-heading">{t("profileVisibility")}</h2>
            <p className="profile-status"><span className={`badge ${profile.hidden ? "hidden" : "published"}`}>
              {t(profile.hidden ? "profileStatusHidden" : "profileStatusPublic")}</span></p>
            <p className="muted">{t(profile.hidden ? "profileHiddenHelp" : "profileVisibilityPublicHelp")}</p>
            <div className="action-row">
              <button type="button" className="secondary" aria-disabled={Boolean(pending)} onClick={() => {
                if (!sending.current) visibilityDialog.current?.showModal();
              }}>{t(profile.hidden ? "profileShow" : "profileHide")}</button>
            </div>
            <dialog ref={visibilityDialog} className="panel" aria-labelledby="profile-visibility-title"
              aria-describedby="profile-visibility-description">
              <div className="stack">
                <h3 id="profile-visibility-title">{t(profile.hidden ? "profileShow" : "profileHide")}</h3>
                <p id="profile-visibility-description">{t(profile.hidden ? "profileShowHelp" : "profileHideHelp")}</p>
                <div className="action-row">
                  <button type="button" className="secondary" autoFocus onClick={() => visibilityDialog.current?.close()}>
                    {t("profileVisibilityCancel")}
                  </button>
                  <button type="button" className={profile.hidden ? "coastal-button" : "danger"} onClick={confirmVisibility}>
                    {t(profile.hidden ? "profileShow" : "profileHide")}
                  </button>
                </div>
              </div>
            </dialog>
            {feedback("visibility")}
          </section>
        ) : null}
      </div>
    </div>
  );
}
