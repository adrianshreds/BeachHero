"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { ProfileLinkStatus } from "@/components/profile-link-status";
import { ProfileAvatar } from "@/components/profile-avatar";
import { loginPath } from "@/lib/auth-links";
import { useTranslations } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/messages";
import { profilePath, type OwnProfile } from "@/lib/profile/data";
import { AVATAR_TYPES, countBioCharacters, isAvatarType, MAX_AVATAR_INPUT_BYTES, MAX_BIO_LENGTH, validateBio } from "@/lib/profile/rules";

type Operation = "save" | "upload" | "remove" | "visibility";
type Field = "username" | "bio" | "avatar";
type Notice = { message: MessageKey; error?: boolean; field?: Field };

export function ProfileEditor({ initial }: { initial: OwnProfile }) {
  const t = useTranslations();
  const router = useRouter();
  const [profile, setProfile] = useState(initial);
  const [username, setUsername] = useState(initial.username ?? "");
  const [bio, setBio] = useState(initial.bio ?? "");
  const [pending, setPending] = useState<Operation | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const sending = useRef(false);
  const photoInput = useRef<HTMLInputElement>(null);
  const visibilityDialog = useRef<HTMLDialogElement>(null);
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
        : operation === "save" ? "profileSaveFailed" : "profileAvatarFailed";
      setNotice({ message, error: true, field: operation === "upload" || operation === "remove" ? "avatar" : undefined });
    } finally {
      sending.current = false;
      setPending(null);
    }
  }

  function signIn() {
    router.replace(loginPath("/settings"));
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    const form = new FormData(event.currentTarget);
    if (validateBio(form.get("bio")).error) {
      setNotice({ message: "profileBioInvalid", error: true, field: "bio" });
      return;
    }
    void run("save", async () => {
      const response = await fetch("/api/profile", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: form.get("username"), bio: form.get("bio") }),
      });
      if (response.status === 401) return signIn();
      if (!response.ok) {
        const { error } = await response.json() as { error: MessageKey };
        const field = error.startsWith("profileUsername") ? "username" : error === "profileBioInvalid" ? "bio" : undefined;
        setNotice({ message: error, error: true, field });
        return;
      }
      const result = await response.json() as { username: string; bio: string | null };
      setProfile((previous) => ({ ...previous, username: result.username, bio: result.bio }));
      setUsername(result.username);
      setBio(result.bio ?? "");
      setNotice({ message: "profileSaved" });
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

  return (
    <div className="stack">
      <p className="muted">{t(profile.hidden ? "profileHiddenHelp"
        : profile.username ? "publicProfileOwnerHelp" : "profileFirstSave")}</p>
      {profile.username && !profile.hidden
        ? <Link className="profile-inline-link" href={profilePath(profile.username)} prefetch={false}>
          {t("profileView")} <ProfileLinkStatus />
        </Link>
        : null}
      <form className="stack" onSubmit={save} aria-label={t("publicProfile")}>
        <label>
          {t("profileUsername")}
          <input name="username" required maxLength={60} value={username}
            onChange={(event) => setUsername(event.target.value)}
            readOnly={pending === "save"} autoCapitalize="none" spellCheck={false} autoComplete="off"
            aria-describedby={describedBy("username")} aria-invalid={notice?.field === "username" || undefined} />
        </label>
        <p id="profile-username-hint" className="muted">{t("profileUsernameHint")}</p>
        {profile.username && username.trim().toLowerCase() !== profile.username
          ? <p className="notice">{t("profileRenameNotice")}</p>
          : null}
        <label>
          {t("profileBio")}
          <textarea name="bio" value={bio} onChange={(event) => {
            setBio(event.target.value);
            if (notice?.field === "bio") setNotice(null);
          }} readOnly={pending === "save"} aria-describedby={`${describedBy("bio")} profile-bio-count`}
            aria-invalid={bioTooLong || notice?.field === "bio" || undefined} />
        </label>
        <p id="profile-bio-hint" className="muted">{t("profileBioHint", { length: MAX_BIO_LENGTH })}</p>
        <p id="profile-bio-count" className={bioTooLong ? "error" : "muted"}>
          {t("profileBioCount", { count: bioCount, length: MAX_BIO_LENGTH })}
        </p>
        <button type="submit" className="coastal-button" aria-disabled={Boolean(pending)}>
          {t(pending === "save" ? "saving" : "profileSave")}
        </button>
      </form>
      <section className="stack profile-photo-editor" aria-labelledby="profile-picture-heading">
        <h3 id="profile-picture-heading">{t("profileAvatar")}</h3>
        {profile.hidden && profile.avatar_version ? <p className="muted">{t("profileAvatarHidden")}</p>
          : <ProfileAvatar username={profile.username} version={profile.avatar_version} />}
        {profile.username ? (
          <form className="stack" onSubmit={upload} aria-label={t("profileAvatar")}>
            <input ref={photoInput} type="file" name="avatar" required accept={AVATAR_TYPES.join(",")}
              disabled={pending === "upload"} aria-labelledby="profile-picture-heading" aria-describedby={describedBy("avatar")}
              aria-invalid={notice?.field === "avatar" || undefined} />
            <p id="profile-avatar-hint" className="muted">{t("profileAvatarHelp")}</p>
            <div className="action-row">
              <button type="submit" className="secondary" aria-disabled={Boolean(pending)}>
                {t(pending === "upload" ? "uploading" : profile.avatar_version ? "profileAvatarReplace" : "profileAvatarUpload")}
              </button>
              {profile.avatar_version || pending === "remove" ? (
                <button type="button" className="secondary" aria-disabled={Boolean(pending)}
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
        ) : <p className="muted">{t("profileAvatarNeedsUsername")}</p>}
      </section>
      {profile.username ? (
        <section className="stack profile-visibility" aria-labelledby="profile-visibility-heading">
          <h3 id="profile-visibility-heading">{t("profileVisibility")}</h3>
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
        </section>
      ) : null}
      {notice ? <p id="profile-feedback" tabIndex={-1} className={notice.error ? "error" : "ok"}
        role={notice.error ? "alert" : "status"}>{t(notice.message)}</p> : null}
    </div>
  );
}
