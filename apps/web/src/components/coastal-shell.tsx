import type { ReactNode } from "react";

// The content frame of the Coastal pages (Footage, a capture, Beaches, public profiles). The navigation, skip link and
// sign-in door are the one site navigation in the root layout (components/site-nav.tsx); the props stay so the
// pages that pass them keep working, and the layout is the same for every role.
export function CoastalShell({ children }: {
  active: "gallery" | "detail" | "map" | "profile";
  guest: boolean;
  returnTo: string;
  children: ReactNode;
}) {
  return (
    <div className="coastal">
      <div className="coastal-content" id="coastal-content">{children}</div>
    </div>
  );
}
