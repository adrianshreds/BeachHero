/* eslint-disable @next/next/no-img-element -- the app serves the normalized avatar directly */
"use client";

import { useCallback, useState } from "react";
import { avatarPath } from "@/lib/profile/data";

export function ProfileAvatar({ username, version }: { username: string | null; version: string | null }) {
  const src = username && version ? avatarPath(username, version) : null;
  const [failed, setFailed] = useState<string | null>(null);
  const inspect = useCallback((image: HTMLImageElement | null) => {
    if (image?.complete && image.naturalWidth === 0) setFailed(src);
  }, [src]);
  return (
    <span className="profile-avatar" aria-hidden="true">
      {src && failed !== src
        ? <img ref={inspect} src={src} alt="" width={96} height={96} onError={() => setFailed(src)} />
        : <img className="profile-avatar-placeholder" src="/coastal/profile.svg" alt="" width={32} height={32} />}
    </span>
  );
}
