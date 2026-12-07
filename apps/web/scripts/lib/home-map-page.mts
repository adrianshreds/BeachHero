// Shared steps and checks for the home page's world map in browser tests (fake Google, see fake-google-maps.mts).
import assert from "node:assert/strict";
import type { Locator, Page } from "playwright";

export const PHONE = { width: 390, height: 844 };
export const DESKTOP = { width: 1280, height: 800 };
// The desktop size where the live map lost Pavones under the preview column.
export const LIVE_BUG = { width: 1238, height: 650 };

export const mapFrame = (page: Page) => page.locator(".landing-map");
export const pin = (page: Page, id: string) => page.locator(`button.landing-map-pin[data-beach="${id}"]`);
export const pins = (page: Page) => page.locator("button.landing-map-pin");
export const cluster = (page: Page) => page.locator("button.landing-cluster");
export const mini = (page: Page) => page.locator("[data-mini-player]");
export const miniTitle = (page: Page) => page.locator("#landing-mini-title");
export const videos = (page: Page) => page.locator("video");
export const panel = (page: Page) => page.locator("#landing-beach-preview");
export const listBeach = (page: Page, id: string) => page.locator(`.landing-map-list button[data-beach="${id}"]`);
export const question = (page: Page, name = "Show clips near you?") => page.getByRole("group", { name });
export const bar = (page: Page) => page.locator(".landing-bar [role=status]");
export const source = (id: string) => `/api/landing-clip/${id}`;
export const ASKED_KEY = "beachhero.location-question";

export async function active(element: Locator) {
  return element.evaluate((node) => document.activeElement === node);
}

// The map has stopped moving and its markers stay put for two frames.
export async function settled(page: Page) {
  await page.waitForFunction(async () => {
    const frame = document.querySelector(".landing-map");
    if (!frame || frame.hasAttribute("data-moving")) return false;
    const read = () => [...document.querySelectorAll(".landing-map-pin, .landing-cluster")]
      .map((element) => { const box = element.getBoundingClientRect(); return `${box.x},${box.y}`; }).join("|");
    const first = read();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return first === read();
  }, undefined, { timeout: 8_000 });
}

// Opens the Costa Rica marker and waits for its beaches to show: each with its own button, or (on a
// narrow phone, UI-SPEC 3.3) some still in a smaller group marker.
export async function expand(page: Page, how: "click" | "tap" | "keyboard" = "click", count = 5) {
  await settled(page);
  const marker = cluster(page).first();
  const before = await marker.getAttribute("data-cluster");
  if (how === "tap") await marker.tap();
  else if (how === "keyboard") { await marker.focus(); await page.keyboard.press("Enter"); }
  else await marker.click();
  await page.waitForFunction(({ count, before }) => {
    if (document.querySelector(".landing-map")?.hasAttribute("data-moving")) return false;
    const groups = [...document.querySelectorAll<HTMLElement>("button.landing-cluster")].map((button) => button.dataset.cluster!);
    const ids = [...document.querySelectorAll<HTMLElement>("button.landing-map-pin")].map((button) => button.dataset.beach!)
      .concat(groups.flatMap((group) => group.split(" ")));
    return !groups.includes(before!) && ids.length === count;
  }, { count, before }, { timeout: 8_000 })
    .catch(async () => { throw new Error(`${count} beaches after the marker opens; have ${await pins(page).count()} buttons`); });
  await settled(page);
}

// AC-04b: opens the Costa Rica marker, then (on a narrow phone) each smaller group it leaves, and checks
// that every beach gets a clear button. Returns how many presses each beach needed.
export async function reachEvery(page: Page, ids: readonly string[], how: "click" | "tap", where: string) {
  const presses: Record<string, number> = {};
  const look = async (press: number) => {
    const shown = await pins(page).evaluateAll((buttons) => buttons.map((button) => (button as HTMLElement).dataset.beach!));
    await assertReachable(page, shown, `${where}, press ${press}`);
    for (const id of shown) presses[id] ??= press;
    return cluster(page).evaluateAll((buttons) => buttons.map((button) => (button as HTMLElement).dataset.cluster!));
  };
  await expand(page, how);
  // Each group still holding an unseen beach, with the presses that lead to it.
  const queue = (await look(1)).map((group) => ({ group, path: [] as string[] }));
  for (let round = 0; queue.length && round < 8; round++) {
    const { group, path } = queue.shift()!;
    if (group.split(" ").every((id) => presses[id] !== undefined)) continue;
    let marker = page.locator(`button.landing-cluster[data-cluster="${group}"]`);
    if (!(await marker.count())) {
      // Gone off screen after another group zoomed in: start again from the Costa Rica marker.
      await page.reload({ waitUntil: "networkidle" });
      await expand(page, how);
      for (const step of path) await pressGroup(page, step, how);
      marker = page.locator(`button.landing-cluster[data-cluster="${group}"]`);
    }
    const box = (await marker.boundingBox())!;
    assert.ok(box.width >= 44 && box.height >= 44, `${where}: the group marker is a 44 px target`);
    await pressGroup(page, group, how);
    for (const next of await look(path.length + 2)) queue.push({ group: next, path: [...path, group] });
  }
  assert.deepEqual(Object.keys(presses).sort(), [...ids].sort(), `${where}: every beach had a clear button`);
  return presses;
}

// Makes sure `id` has its own button on the opened map, pressing the group marker that holds it if needed
// (from a fresh Costa Rica marker when that group is no longer on screen).
export async function showBeach(page: Page, id: string, how: "click" | "tap") {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await pin(page, id).count()) return;
    const groups = await cluster(page).evaluateAll((buttons) => buttons.map((button) => (button as HTMLElement).dataset.cluster!));
    const holder = groups.find((group) => group.split(" ").includes(id));
    if (holder && holder.split(" ").length < 5) await pressGroup(page, holder, how);
    else if (holder) await expand(page, how);
    else { await page.reload({ waitUntil: "networkidle" }); await expand(page, how); }
  }
  assert.ok(await pin(page, id).count(), `${id} has a button`);
}

async function pressGroup(page: Page, group: string, how: "click" | "tap") {
  const marker = page.locator(`button.landing-cluster[data-cluster="${group}"]`);
  if (how === "tap") await marker.tap(); else await marker.click();
  await page.waitForFunction((group) => !document.querySelector(".landing-map")?.hasAttribute("data-moving")
    && !document.querySelector(`button.landing-cluster[data-cluster="${group}"]`), group, { timeout: 8_000 });
  await settled(page);
}

// The player is open on `beach`, placed and visible; with `id`, it plays that clip.
export async function miniIs(page: Page, beach: string, id?: string) {
  await miniTitle(page).filter({ hasText: beach }).waitFor();
  await page.waitForFunction(() => {
    const element = document.querySelector<HTMLElement>("[data-mini-player]");
    return element && getComputedStyle(element).visibility === "visible";
  });
  if (id) {
    assert.equal(await videos(page).count(), 1, "one video in the page");
    assert.equal(await mini(page).locator("video").getAttribute("src"), source(id));
  }
}

type Rect = { left: number; top: number; right: number; bottom: number };

// What the page draws over the map, measured in the page: the frame, Google's zoom buttons (bottom
// right, above the attribution), the cards on the map, the open player, and each beach button.
export async function mapBoxes(page: Page) {
  return page.evaluate(() => {
    const rect = (element: Element) => { const box = element.getBoundingClientRect(); return { left: box.left, top: box.top, right: box.right, bottom: box.bottom }; };
    const frame = rect(document.querySelector(".landing-map")!);
    const shown = (element: Element) => { const box = element.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility === "visible"; };
    // A result bar that stepped aside for a player shows only its buttons: those are what must stay clear.
    const parts = [...document.querySelectorAll(".landing-top > *, .landing-side > *")]
      .flatMap((element) => element.matches(".landing-bar[data-aside]") ? [...element.querySelectorAll("button")] : [element]);
    const cards = parts.filter(shown).map(rect)
      .filter((box) => box.left < frame.right && box.right > frame.left && box.top < frame.bottom && box.bottom > frame.top);
    const player = document.querySelector("[data-mini-player]");
    const buttons = Object.fromEntries([...document.querySelectorAll<HTMLElement>("button.landing-map-pin")].map((button) => {
      const box = button.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      const slot = button.closest("[data-slot]")!.getBoundingClientRect();
      return [button.dataset.beach!, { ...rect(button), hit: Boolean(hit && button.contains(hit)), dot: { x: slot.left, y: slot.top } }];
    }));
    return {
      frame, cards, buttons,
      zoom: { left: frame.right - 64, top: frame.bottom - 40 - 112, right: frame.right, bottom: frame.bottom },
      player: player && getComputedStyle(player).visibility === "visible" ? rect(player) : null,
      placement: player?.getAttribute("data-placement") ?? null,
    };
  });
}

export const overlaps = (a: Rect, b: Rect) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

// Scope AC-04b: each beach has a visible, enabled, focusable button of at least 44 x 44 px, 8 px inside
// the map, clear of the zoom buttons, the cards and the player, and nothing else on top of its middle.
export async function assertReachable(page: Page, ids: readonly string[], where: string) {
  const boxes = await mapBoxes(page);
  const problems: string[] = [];
  for (const id of ids) {
    const box = boxes.buttons[id];
    if (!box) { problems.push(`${id}: no button`); continue; }
    if (box.right - box.left < 44 - 0.5 || box.bottom - box.top < 44 - 0.5) problems.push(`${id}: smaller than 44 px`);
    if (box.left < boxes.frame.left + 8 - 0.5 || box.top < boxes.frame.top + 8 - 0.5 || box.right > boxes.frame.right - 8 + 0.5 || box.bottom > boxes.frame.bottom - 8 + 0.5) {
      problems.push(`${id}: not 8 px inside the map`);
    }
    if (overlaps(box, boxes.zoom)) problems.push(`${id}: under the zoom buttons`);
    if (boxes.cards.some((card) => overlaps(box, card))) problems.push(`${id}: under a card`);
    if (boxes.player && overlaps(box, boxes.player)) problems.push(`${id}: under the player`);
    // A button below the fold is checked once the page is scrolled to it, as a visitor would.
    let hit = box.hit;
    if (!hit) {
      await pin(page, id).scrollIntoViewIfNeeded();
      hit = (await mapBoxes(page)).buttons[id]?.hit ?? false;
    }
    if (!hit) problems.push(`${id}: covered`);
    if (await pin(page, id).isDisabled()) problems.push(`${id}: disabled`);
  }
  if (problems.length) {
    if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/reachable-${where.replace(/\W+/g, "-")}.png` });
    assert.fail(`Beach buttons ${where}: ${problems.join("; ")} ${JSON.stringify(boxes)}`);
  }
}

// The open player stays inside the map's visible room and off Google's zoom buttons, the attribution
// band, the cards and its own beach button; its pointer reaches the dot.
export async function assertPlayerClear(page: Page, id: string, where: string) {
  // A player on screen first (it may wait for the map to scroll into view), then placed, measured and placed
  // again: the box stays put for two frames.
  await page.locator("[data-mini-player]").waitFor({ state: "visible" });
  await page.waitForFunction(async () => {
    const element = document.querySelector<HTMLElement>("[data-mini-player]");
    if (!element || getComputedStyle(element).visibility !== "visible") return false;
    const read = () => JSON.stringify(element.getBoundingClientRect());
    const first = read();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return first === read();
  });
  const boxes = await mapBoxes(page);
  const player = boxes.player;
  assert.ok(player, `a visible player ${where}: ${await page.evaluate(() => [...document.querySelectorAll("[data-mini-player]")].map((element) => `${getComputedStyle(element).visibility} ${element.getAttribute("style")} ${element.className}`).join(" | ") || "none")}`);
  const viewport = page.viewportSize()!;
  const problems: string[] = [];
  const room = { left: Math.max(boxes.frame.left, 0), top: Math.max(boxes.frame.top, 0), right: Math.min(boxes.frame.right, viewport.width), bottom: Math.min(boxes.frame.bottom - 40, viewport.height) };
  if (player.left < room.left - 0.5 || player.right > room.right + 0.5 || player.top < room.top - 0.5 || player.bottom > room.bottom + 0.5) problems.push("outside the visible map");
  if (overlaps(player, boxes.zoom)) problems.push("over the zoom buttons");
  for (const card of boxes.cards) if (overlaps(player, card)) problems.push(`over a card ${JSON.stringify(card)}`);
  const own = boxes.buttons[id];
  if (!own || overlaps(player, own) || !own.hit) problems.push("over its own beach button");
  const dot = own?.dot;
  if (dot) {
    const gap = boxes.placement === "below" ? player.top - dot.y : dot.y - player.bottom;
    if (gap < 0) problems.push("over its own dot");
    const across = Math.max(player.left - dot.x, dot.x - player.right, 0);
    if (across > 0) problems.push(`pointer cannot reach the dot (${across}px)`);
  }
  if (problems.length) {
    if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/player-${where.replace(/\W+/g, "-")}.png` });
    assert.fail(`Player for ${id} ${where}: ${problems.join("; ")} ${JSON.stringify(boxes)}`);
  }
  return boxes;
}

// Counts clip requests from the moment it is installed.
export function clipRequests(page: Page) {
  const seen: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/landing-clip/")) seen.push(path.slice("/api/landing-clip/".length));
  });
  return seen;
}

// A scripted navigator.geolocation: `mode` decides the answer, "pending" waits for finish().
export async function locationFixture(page: Page, near: { latitude: number; longitude: number; accuracy: number }, far: { latitude: number; longitude: number; accuracy: number }) {
  await page.addInitScript(({ near, far }) => {
    const controls: { calls: number; mode: string; hidden: boolean; finish?: () => void } = { calls: 0, mode: "near", hidden: false };
    Object.assign(window, { locationFixture: controls });
    Object.defineProperty(document, "visibilityState", { get: () => controls.hidden ? "hidden" : "visible" });
    Object.defineProperty(navigator, "geolocation", { value: {
      watchPosition() { throw new Error("Unexpected watchPosition"); },
      getCurrentPosition(success: PositionCallback, error: PositionErrorCallback, options: PositionOptions) {
        controls.calls++;
        if (options.maximumAge !== 0 || options.timeout !== 10_000 || options.enableHighAccuracy !== false) throw new Error("Incorrect location request options");
        const state = controls.mode;
        const finish = () => {
          if (state === "denied" || state === "timeout" || state === "unavailable") {
            error({ code: state === "denied" ? 1 : state === "timeout" ? 3 : 2 } as GeolocationPositionError);
          } else {
            const coords = state === "far" ? far : state === "imprecise" ? { ...near, accuracy: 26_000 } : near;
            success({ coords } as GeolocationPosition);
          }
        };
        if (state === "pending") controls.finish = finish;
        else queueMicrotask(finish);
      },
    } });
  }, { near, far });
  return {
    calls: () => page.evaluate(() => (window as unknown as { locationFixture: { calls: number } }).locationFixture.calls),
    mode: (mode: string) => page.evaluate((next) => { (window as unknown as { locationFixture: { mode: string } }).locationFixture.mode = next; }, mode),
    finish: () => page.evaluate(() => (window as unknown as { locationFixture: { finish: () => void } }).locationFixture.finish()),
  };
}
