"use client";

// The one site navigation (responsive Coastal navigation, design 06, Standard density): every page, every role.
// Phones (< 700 px): a compact header (logo, language, account) and a labelled bar fixed to the bottom of the screen
// with Home, Footage, Beaches and Publish. From 700 px: one sticky row, logo (= Home) | Footage, Beaches, Publish |
// language, account. Guests get one Sign in door; members and moderators an Account disclosure (My uploads, Settings,
// Reports for moderators, Sign out as the existing POST). Publish is always visible; a guest signs in first and
// returns to /upload. Styles: app/site-nav.css.
//
// Keyboard order follows what is seen. The same destinations render in two places and CSS shows exactly one
// (display: none hides the other from the keyboard and from assistive technology too):
//   wide (>= 700): Skip, logo, Footage, Beaches, Publish, language, account, page
//   phone (< 700): Skip, logo, language, account, Home, Footage, Beaches, Publish, page
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject } from "react";
import { LanguageSwitch } from "@/components/language-switch";
import { loginPath } from "@/lib/auth-links";
import { useTranslations } from "@/lib/i18n/client";
import { onOwnAvatar, showingRender, takesAnswer } from "@/lib/profile/own-avatar-signal";

export type NavRole = "guest" | "member" | "moderator";
type Place = "home" | "footage" | "beaches" | "publish";
type Slot = "wide" | "phone";

const ACCOUNT_ROUTES = ["/me", "/settings", "/mod"] as const;
const WIDE = "(min-width: 700px)";

/** Which destination is current: the page itself ("page") or a page inside it, such as one capture ("location"). */
export function currentPlace(pathname: string): { place: Place; kind: "page" | "location" } | null {
  if (pathname === "/") return { place: "home", kind: "page" };
  if (pathname === "/gallery") return { place: "footage", kind: "page" };
  if (pathname.startsWith("/media/")) return { place: "footage", kind: "location" };
  if (pathname === "/map") return { place: "beaches", kind: "page" };
  if (pathname === "/upload") return { place: "publish", kind: "page" };
  return null;
}

/** Where the guest's Sign in returns: the page it was chosen on (Home goes on to Footage, as before). */
function signInReturn(pathname: string, search: string, next: string | null) {
  if (pathname === "/login") return next ?? "/gallery";
  if (pathname === "/") return "/gallery";
  return pathname + search;
}

function subscribeWide(callback: () => void) {
  const query = matchMedia(WIDE);
  query.addEventListener("change", callback);
  return () => query.removeEventListener("change", callback);
}

function Icon({ name }: { name: Place | "account" | "chevron" }) {
  if (name === "chevron") {
    return <svg viewBox="0 0 14 14" aria-hidden="true" className="site-icon site-account-chevron"><path d="m2 4.5 5 5 5-5" /></svg>;
  }
  if (name === "account") {
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true" className="site-icon">
        <path d="M13.33 6.67a3.33 3.33 0 1 1-6.66 0 3.33 3.33 0 0 1 6.66 0Z" /><path d="M3.33 17.5v-1.67a6.67 6.67 0 0 1 13.34 0v1.67" />
      </svg>
    );
  }
  if (name === "publish") {
    return <svg viewBox="0 0 24 24" aria-hidden="true" className="site-icon"><path d="M12 16V5M7.5 9.5 12 5l4.5 4.5M5 19h14" /></svg>;
  }
  return (
    <svg viewBox="0 0 21 21" aria-hidden="true" className="site-icon">
      {name === "home" ? <path d="M2.63 8.75 10.5 2.63l7.88 6.12v8.75h-5.25v-6.13H7.88v6.13H2.63V8.75Z" /> : null}
      {name === "footage" ? (
        <><path d="M5.25 4.38h10.5a2.63 2.63 0 0 1 2.63 2.62v7.88a2.63 2.63 0 0 1-2.63 2.62H5.25a2.63 2.63 0 0 1-2.63-2.62V7a2.63 2.63 0 0 1 2.63-2.62Z" /><circle cx="10.5" cy="10.5" r="3.5" /></>
      ) : null}
      {name === "beaches" ? (
        <><path d="M10.5 18.38S4.38 12.9 4.38 8.75a6.13 6.13 0 0 1 12.25 0c0 4.15-6.13 9.63-6.13 9.63Z" /><circle cx="10.5" cy="8.75" r="2.19" /></>
      ) : null}
    </svg>
  );
}

/** The fixed phone bar, when it is the one shown; null from 700 px. */
function shownPhoneBar() {
  const bar = document.querySelector<HTMLElement>(".site-nav-phone");
  if (!bar) return null;
  const style = getComputedStyle(bar);
  return style.display !== "none" && style.position === "fixed" ? bar : null;
}

/**
 * The signed-in viewer's own profile photo in the Account button's circle (the layout reads it for the viewer, never
 * for the page being viewed). No photo, a hidden profile or an image that does not load keeps the person icon. The
 * button's name stays "Account menu", so the photo is decoration. The caller keys it by `src`, so a failure belongs
 * to one rendering of one address: a new address, or the same one again after none (hide, then show), tries again.
 */
function AccountAvatar({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  // An image that failed before React attached its handlers (during hydration) reports itself here.
  const inspect = useCallback((image: HTMLImageElement | null) => {
    if (image?.complete && image.naturalWidth === 0) setFailed(true);
  }, []);
  const photo = src && !failed ? src : null;
  return (
    <span className="site-avatar" aria-hidden="true" data-photo={photo ? "" : undefined}>
      {/* eslint-disable-next-line @next/next/no-img-element -- the app serves the normalized avatar directly */}
      {photo ? <img ref={inspect} src={photo} alt="" width={28} height={28} decoding="async" onError={() => setFailed(true)} />
        : <Icon name="account" />}
    </span>
  );
}

/**
 * The viewer's own photo as one server render saw it; `viewer` is an opaque tag for the signed-in account. The
 * object itself is the render's identity: every server render of the layout (a refresh, a language switch, a sign-in)
 * arrives in the browser as a new object, while a page kept from an earlier render keeps the same one. Nothing
 * random is serialized, so the same viewer's pages stay identical.
 */
export type OwnAvatar = { avatar: string | null; viewer: string | null };

function AccountMenu({ role, pathname, account }: { role: Exclude<NavRole, "guest">; pathname: string; account: OwnAvatar }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const here = ACCOUNT_ROUTES.find((route) => pathname === route);

  // Settings passes on the current photo address a successful write returned (see own-avatar-signal.ts). It counts
  // only for the viewer this server render named, only for a write that started under this render, and only if it
  // started after the write taken last. The next server render always wins: the update is dropped then and can never
  // come back, and a response still in flight when that render arrived is ignored (even for the same viewer).
  const [announced, setAnnounced] = useState<{ render: OwnAvatar; order: number; avatar: string | null } | null>(null);
  if (announced && announced.render !== account) setAnnounced(null);
  useLayoutEffect(() => {
    showingRender(account.viewer, account);
    return () => showingRender(null, null);
  }, [account]);
  useEffect(() => onOwnAvatar((answer) => setAnnounced((previous) => {
    const taken = previous?.render === account ? previous.order : 0;
    return takesAnswer({ viewer: account.viewer, render: account, taken }, answer)
      ? { render: account, order: answer.write.order, avatar: answer.avatar }
      : previous;
  })), [account]);
  const photo = announced?.render === account ? announced.avatar : account.avatar;

  // A new page closes the panel.
  const [shownFor, setShownFor] = useState(pathname);
  if (shownFor !== pathname) {
    setShownFor(pathname);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  // Short screens (a phone held sideways): the open panel ends above the phone bar, or above the bottom safe area
  // when there is no bar, and scrolls inside itself. The measured bar already includes the safe area, so it is
  // subtracted once (site-nav.css adds env(safe-area-inset-bottom) only in the no-bar case).
  useLayoutEffect(() => {
    const element = panel.current;
    if (!open || !element) return;
    const fit = () => {
      const bar = shownPhoneBar();
      const bottom = bar ? bar.getBoundingClientRect().top : innerHeight;
      element.dataset.bar = bar ? "fixed" : "none";
      element.style.setProperty("--menu-room", `${Math.max(96, Math.floor(bottom - element.getBoundingClientRect().top - 8))}px`);
    };
    fit();
    addEventListener("resize", fit);
    addEventListener("scroll", fit, { passive: true });
    return () => { removeEventListener("resize", fit); removeEventListener("scroll", fit); };
  }, [open]);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && open) {
      event.stopPropagation();
      setOpen(false);
      button.current?.focus();
    }
  }

  // Choosing the page already shown changes no route, so nothing would take the focus the closing panel drops:
  // it goes back to the opener. Another page starts from the top (useTabFromTopOnPageChange).
  const item = (href: (typeof ACCOUNT_ROUTES)[number], label: string) => (
    <Link href={href} aria-current={here === href ? "page" : undefined} onClick={() => {
      setOpen(false);
      if (here === href) button.current?.focus();
    }}>{label}</Link>
  );

  return (
    <div className="site-account-wrap" ref={wrap} onKeyDown={onKeyDown}
      onBlur={(event) => { if (open && !wrap.current?.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
      {/* One current page at a time: the opener while closed, its matching item while open (data-here keeps the
          opener's look either way). */}
      <button ref={button} type="button" className="site-account is-member" aria-expanded={open} aria-controls={menuId}
        aria-label={t("accountMenu")} aria-current={here && !open ? "page" : undefined} data-here={here ? "" : undefined}
        onClick={() => setOpen((value) => !value)}>
        <AccountAvatar key={photo ?? ""} src={photo} />
        <span className="site-account-text">{t("account")}</span>
        <Icon name="chevron" />
      </button>
      <div ref={panel} className="site-account-menu" id={menuId} role="group" aria-label={t("accountMenu")} hidden={!open}>
        {item("/me", t("myUploads"))}
        {item("/settings", t("settings"))}
        {role === "moderator" ? item("/mod", t("reports")) : null}
        <form action="/auth/signout" method="post" className="site-account-out">
          <button type="submit">{t("signOut")}</button>
        </form>
      </div>
    </div>
  );
}

function Destinations({ slot, guest, pathname, wideHome }: { slot: Slot; guest: boolean; pathname: string; wideHome: boolean }) {
  const t = useTranslations();
  const hintId = useId();
  const current = currentPlace(pathname);
  const bar = useRef<HTMLElement>(null);

  // The phone bar's real height (labels may wrap at a large text size): page clearance in site-nav.css reads it.
  useEffect(() => {
    const element = bar.current;
    if (slot !== "phone" || !element) return;
    const root = document.documentElement;
    const update = () => {
      if (shownPhoneBar()) root.style.setProperty("--site-bar-block", `${Math.ceil(element.getBoundingClientRect().height)}px`);
      else root.style.removeProperty("--site-bar-block");
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    addEventListener("resize", update);
    return () => { observer.disconnect(); removeEventListener("resize", update); root.style.removeProperty("--site-bar-block"); };
  }, [slot]);

  // Home on a wide screen is the logo's place, so its current marker moves there.
  const mark = (place: Place) => (current?.place === place && !(place === "home" && wideHome) ? current.kind : undefined);
  const tab = (place: Exclude<Place, "publish">, href: string, label: string) => (
    <Link href={href} className={`site-nav-tab site-nav-${place}`} aria-current={mark(place)}
      prefetch={place === "beaches" ? false : undefined}>
      <Icon name={place} /><span className="site-nav-label">{label}</span>
    </Link>
  );

  return (
    <nav className={`site-nav site-nav-${slot}`} aria-label={t("mainNav")} ref={bar}>
      <div className="site-nav-tabs">
        {slot === "phone" ? tab("home", "/", t("home")) : null}
        {tab("footage", "/gallery", t("footage"))}
        {tab("beaches", "/map", t("beaches"))}
      </div>
      <Link href={guest ? loginPath("/upload") : "/upload"} className="site-nav-publish" prefetch={false}
        aria-current={mark("publish")} aria-describedby={guest ? hintId : undefined}>
        <span className="site-nav-disc"><Icon name="publish" /></span><span className="site-nav-label">{t("publish")}</span>
      </Link>
      {guest ? <span id={hintId} className="visually-hidden">{t("publishSignInHint")}</span> : null}
    </nav>
  );
}

/**
 * A focused destination that the other layout hides (the window crossed 700 px, or the phone turned) hands focus to
 * the same destination in the layout now shown; the phone's Home goes to the logo, which is Home on a wide screen.
 */
function useKeepFocusAcrossBreakpoint() {
  useEffect(() => {
    let last: HTMLElement | null = null;
    const track = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null;
      last = target?.closest?.(".site-nav a") ? target : null;
    };
    // A deliberate press elsewhere (the link itself excepted) dismisses that focus; a later resize leaves it alone.
    const pressed = (event: PointerEvent) => {
      if (last && !last.contains(event.target as Node)) last = null;
    };
    const query = matchMedia(WIDE);
    const moved = () => requestAnimationFrame(() => {
      const from = last;
      if (!from || from.checkVisibility()) return;
      // The browser may not have dropped focus from the hidden link yet; anything else focused meanwhile stays.
      const active = document.activeElement;
      if (active && active !== document.body && active !== from) return;
      const place = [...from.classList].find((name) => /^site-nav-(home|footage|beaches|publish)$/.test(name));
      const shown = query.matches ? ".site-nav-wide" : ".site-nav-phone";
      const target = place === "site-nav-home" ? ".site-brand" : `${shown} .${place}`;
      const to = document.querySelector<HTMLElement>(target);
      if (!to) return;
      to.focus({ preventScroll: true });
      // The page stays where it is when the destination already shows (a sticky header, the phone bar). A header
      // that scrolls with the page (much larger text on a short window) may be out of view: bring it just into view,
      // inside the page's scroll padding, so the focus ring shows.
      const box = to.getBoundingClientRect();
      if (box.top < 0 || box.bottom > innerHeight) to.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    document.addEventListener("focusin", track);
    document.addEventListener("pointerdown", pressed, true);
    query.addEventListener("change", moved);
    return () => {
      document.removeEventListener("focusin", track);
      document.removeEventListener("pointerdown", pressed, true);
      query.removeEventListener("change", moved);
    };
  }, []);
}

/**
 * From 700 px the header is a sticky row. Pages keep room for it (scroll-padding-top in site-nav.css) from its real
 * height, which grows when much larger text wraps it. A wrapped header that would take more than a quarter of a
 * short window stops sticking and scrolls away with the page, so a field and its message can show together; the
 * ordinary one-row header always sticks.
 */
function useHeaderRoom(header: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = header.current;
    if (!element) return;
    const root = document.documentElement;
    const query = matchMedia(WIDE);
    const update = () => {
      if (!query.matches) {
        element.removeAttribute("data-scrolls");
        root.style.removeProperty("--site-top-block");
        return;
      }
      const height = element.getBoundingClientRect().height;
      const row = parseFloat(getComputedStyle(root).getPropertyValue("--top-h")) || 72;
      const scrolls = height > row + 4 && height > innerHeight / 4;
      element.toggleAttribute("data-scrolls", scrolls);
      root.style.setProperty("--site-top-block", scrolls ? "0px" : `${Math.ceil(height)}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    addEventListener("resize", update);
    query.addEventListener("change", update);
    return () => {
      observer.disconnect();
      removeEventListener("resize", update);
      query.removeEventListener("change", update);
      element.removeAttribute("data-scrolls");
      root.style.removeProperty("--site-top-block");
    };
  }, [header]);
}

/**
 * The nav lives in the root layout and survives page changes. When the link that started a page change went away
 * with the old page (a gallery card, say), the next Tab would otherwise continue from where that link was, deep in
 * the new page. Starting again from the top makes Skip the first stop, as after a full page load. Focus that is
 * still on something visible (a nav link, a field the new page focused) is left alone.
 */
function useTabFromTopOnPageChange(pathname: string) {
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    // A link inside a panel that just closed may still be reported as focused while hidden: that counts as lost.
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && active.isConnected && active.checkVisibility()) return;
    const body = document.body;
    const had = body.hasAttribute("tabindex");
    if (!had) body.setAttribute("tabindex", "-1");
    body.focus({ preventScroll: true });
    if (!had) body.removeAttribute("tabindex");
  }, [pathname]);
}

const NO_OWN_AVATAR: OwnAvatar = { avatar: null, viewer: null };

export function SiteNav({ role, account = NO_OWN_AVATAR }: { role: NavRole; account?: OwnAvatar }) {
  const t = useTranslations();
  const pathname = usePathname() ?? "/";
  const params = useSearchParams();
  const search = params?.size ? `?${params}` : "";
  const isWide = useSyncExternalStore(subscribeWide, () => matchMedia(WIDE).matches, () => false);
  const guest = role === "guest";
  const onHome = pathname === "/";
  useKeepFocusAcrossBreakpoint();
  useTabFromTopOnPageChange(pathname);
  const header = useRef<HTMLElement>(null);
  useHeaderRoom(header);

  return (
    <>
      <a className="site-skip" href="#main-content">{t("skip")}</a>
      <header className="site-top" data-nav={role} ref={header}>
        <Link href="/" className="site-brand" aria-current={isWide && onHome ? "page" : undefined}>
          {/* eslint-disable-next-line @next/next/no-img-element -- local brand rendition at a fixed size */}
          <img src="/coastal/beachhero-logo.png" width="512" height="84" alt="BeachHero" />
        </Link>
        <Destinations slot="wide" guest={guest} pathname={pathname} wideHome />
        <div className="site-utilities">
          <LanguageSwitch />
          {guest ? (
            <Link href={loginPath(signInReturn(pathname, search, params?.get("next") ?? null))} className="site-account"
              aria-label={t("accountSignIn")} aria-current={pathname === "/login" ? "page" : undefined}>
              <Icon name="account" /><span className="site-account-text">{t("navSignIn")}</span>
            </Link>
          ) : <AccountMenu role={role} pathname={pathname} account={account} />}
        </div>
        <Destinations slot="phone" guest={guest} pathname={pathname} wideHome={false} />
      </header>
    </>
  );
}
