import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  getAllBeaches,
  getBeachBySlug,
  getBeachSlugs,
} from "../src/data/beaches.ts";
import {
  formatApprovedHours,
  parseMonthParam,
  shiftMonth,
} from "../src/lib/surfhero/format.ts";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("testing docs and helpers", () => {
  it("keeps the testing guide and shared Supabase test helper", () => {
    assert.ok(
      existsSync(path.join(root, "../../docs/TESTING.md")),
      "docs/TESTING.md missing",
    );
    assert.ok(
      existsSync(path.join(root, "scripts/lib/supabase-test.ts")),
      "scripts/lib/supabase-test.ts missing",
    );
    assert.ok(
      existsSync(path.join(root, "scripts/public-routes.http.mts")),
      "scripts/public-routes.http.mts missing",
    );
  });
});

describe("beach sample data", () => {
  it("beach cards invite browsing published media without guarantees (copy repair c1)", () => {
    for (const beach of getAllBeaches()) {
      assert.doesNotMatch(beach.summary, /opted-in Surf Drop media later/, beach.slug);
      assert.doesNotMatch(beach.summary, /moderated approved media/, beach.slug);
      assert.doesNotMatch(beach.summary, /chose to publish/, beach.slug);
    }
    assert.match(getBeachBySlug("trestles")!.summary, /Browse published photos and videos\.$/);
    assert.match(getBeachBySlug("steamer-lane")!.summary, /Browse published photos and videos\.$/);
    assert.match(getBeachBySlug("huntington-beach")!.summary, /Sample data only/);
  });

  it("exposes unique slugs and stable ids", () => {
    const beaches = getAllBeaches();
    assert.ok(beaches.length >= 3, "expected a usable sample directory");

    const slugs = beaches.map((beach) => beach.slug);
    const ids = beaches.map((beach) => beach.id);
    assert.equal(new Set(slugs).size, slugs.length);
    assert.equal(new Set(ids).size, ids.length);

    for (const beach of beaches) {
      assert.ok(beach.name.trim().length > 0);
      assert.ok(beach.summary.trim().length > 0);
      assert.match(beach.slug, /^[a-z0-9-]+$/);
      assert.ok(!("visits" in beach));
      assert.ok(!("attendees" in beach));
    }
  });

  it("resolves beaches by slug", () => {
    for (const slug of getBeachSlugs()) {
      const beach = getBeachBySlug(slug);
      assert.ok(beach);
      assert.equal(beach.slug, slug);
    }
    assert.equal(getBeachBySlug("not-a-real-beach"), undefined);
  });
});

describe("public routes exist", () => {
  it("keeps homepage, directory, detail, and photographer entry files", () => {
    const required = [
      "src/app/page.tsx",
      "src/app/beaches/page.tsx",
      "src/app/beaches/[slug]/page.tsx",
      "src/app/beaches/[slug]/not-found.tsx",
      "src/app/photographers/page.tsx",
      "src/app/not-found.tsx",
      "src/components/site-header.tsx",
    ];

    for (const relative of required) {
      assert.ok(
        existsSync(path.join(root, relative)),
        `missing route/component file: ${relative}`,
      );
    }
  });

  it("keeps homepage copy accurate for the web MVP", () => {
    // Render the active route composition. Unused source or comments cannot
    // supply copy, and a page-level promise cannot hide behind a child component.
    // Next Link/Image are framework stubs; this is not a browser/backend check.
    const require = createRequire(path.join(root, "package.json"));
    const ts = require("typescript");
    const React = require("react");
    const { renderToStaticMarkup } = require("react-dom/server");
    const { runInNewContext } = require("node:vm");
    const allowed = new Set([
      "src/app/page.tsx", "src/components/marketing-home.tsx",
      "src/components/brand-mark.tsx", "src/components/beach-card.tsx",
      "src/components/ui-links.ts", "src/data/beaches.ts",
    ]);
    const cache = new Map<string, Record<string, unknown>>();
    const boundaries = {
      react: React,
      "react/jsx-runtime": require("react/jsx-runtime"),
      "next/link": { __esModule: true, default: ({ children, ...props }: { children: unknown }) => React.createElement("a", props, children) },
      "next/image": { __esModule: true, default: ({ priority: _priority, fill: _fill, ...props }: { priority?: boolean; fill?: boolean }) => React.createElement("img", props) },
    };
    function load(file: string): Record<string, unknown> {
      assert.ok(allowed.has(path.relative(root, file)), "unexpected homepage dependency");
      const cached = cache.get(file);
      if (cached) return cached;
      const mod: { exports: Record<string, unknown> } = { exports: {} };
      cache.set(file, mod.exports);
      const code = ts.transpileModule(readFileSync(file, "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
      }).outputText;
      runInNewContext(code, {
        module: mod, exports: mod.exports,
        require(specifier: string) {
          if (Object.hasOwn(boundaries, specifier)) return boundaries[specifier as keyof typeof boundaries];
          const base = specifier.startsWith("@/") ? path.join(root, "src", specifier.slice(2))
            : specifier.startsWith(".") ? path.resolve(path.dirname(file), specifier) : "";
          const target = [base, `${base}.ts`, `${base}.tsx`].find((candidate) => allowed.has(path.relative(root, candidate)));
          assert.ok(target, "unexpected homepage import");
          return load(target);
        },
      }, { filename: file, timeout: 2000 });
      cache.set(file, mod.exports);
      return mod.exports;
    }
    const entry = load(path.join(root, "src/app/page.tsx"));
    assert.equal(typeof entry.default, "function", "homepage route must render a component");
    const home = renderToStaticMarkup(React.createElement(entry.default));
    assert.ok(
      /Browse published/i.test(home),
      "home must promote published media browsing",
    );
    assert.match(home, /<a\b[^>]*href="\/beaches"/, "home must link to public beach browsing");
    assert.ok(
      !/earn SurfHero hours|automatic GPS tracking/i.test(home),
      "home must not claim native GPS tracking awards hours on web",
    );
    assert.ok(
      !/Opt into beach geofencing/i.test(home),
      "home must not instruct users to use unavailable geofencing",
    );
    assert.ok(
      existsSync(path.join(root, "src/proxy.ts")),
      "Next.js proxy convention should replace deprecated middleware.ts",
    );
    assert.ok(
      !existsSync(path.join(root, "src/middleware.ts")),
      "deprecated middleware.ts should be removed after proxy migration",
    );
  });
});

describe("HERO-15 gallery and footage inbox surfaces", () => {
  it("keeps public gallery detail, private inbox, signed access, and report helpers", () => {
    const required = [
      "src/components/public-gallery.tsx",
      "src/components/footage-inbox.tsx",
      "src/app/beaches/[slug]/media/[id]/page.tsx",
      "src/app/app/footage/page.tsx",
      "src/app/app/footage/[candidateId]/page.tsx",
      "src/app/api/media/[id]/access/route.ts",
      "src/app/api/media/[id]/content/route.ts",
      "src/app/api/footage/[candidateId]/content/route.ts",
      "src/app/actions/media-report.ts",
      "src/lib/media/gallery.ts",
      "src/lib/media/footage-inbox.ts",
      "src/lib/media/delivery.ts",
      "src/lib/supabase/admin.ts",
    ];
    for (const relative of required) {
      assert.ok(
        existsSync(path.join(root, relative)),
        `missing HERO-15 file: ${relative}`,
      );
    }

    const beachPage = readFileSync(
      path.join(root, "src/app/beaches/[slug]/page.tsx"),
      "utf8",
    );
    assert.ok(
      beachPage.includes("PublicGallery"),
      "beach detail must render PublicGallery",
    );
    assert.ok(
      !beachPage.includes("MediaGalleryPlaceholder"),
      "placeholder gallery must be replaced",
    );

    const footagePage = readFileSync(
      path.join(root, "src/app/app/footage/page.tsx"),
      "utf8",
    );
    assert.ok(
      footagePage.includes("listFootageInbox"),
      "Your Footage must load live inbox data",
    );
  });
});

describe("HERO-6 auth routes exist", () => {
  it("keeps email-code sign-in, onboarding, and role-neutral security settings", () => {
    const required = [
      "src/app/sign-in/page.tsx",
      "src/app/sign-in/verify/page.tsx",
      "src/app/onboarding/role/page.tsx",
      "src/app/onboarding/find-footage/page.tsx",
      "src/app/settings/security/page.tsx",
      "src/app/app/page.tsx",
      "src/app/studio/page.tsx",
      "src/proxy.ts",
      "src/app/actions/auth.ts",
      "src/lib/auth/password.ts",
      "src/lib/auth/roles.ts",
      "src/lib/auth/guards.ts",
    ];


    for (const relative of required) {
      assert.ok(
        existsSync(path.join(root, relative)),
        `missing auth file: ${relative}`,
      );
    }
  });
});

describe("HERO-7 / HERO-14 / HERO-18 ranking surfaces", () => {
  it("fences retired BeachHero scoring instead of showing live or sample boards", () => {
    assert.ok(
      existsSync(path.join(root, "src/lib/beachhero/rankings.ts")),
      "missing BeachHero rankings data helper",
    );
    const page = readFileSync(
      path.join(root, "src/app/rankings/beachhero/page.tsx"),
      "utf8",
    );
    assert.match(page, /unavailable/);
    assert.doesNotMatch(
      page,
      /getBeachHeroBoard|RANKINGS_SAMPLE_NOTICE|SampleBadge|Previous winners|name="month"|One point per unique surfer/,
    );
    assert.doesNotMatch(
      readFileSync(path.join(root, "src/app/studio/page.tsx"), "utf8"),
      /getOwnBeachHeroPoints|own-beachhero-points|\/rankings\/beachhero/,
    );
  });

  it("retains historical helpers but retires the SurfHero page without queries", () => {
    assert.ok(
      existsSync(path.join(root, "src/lib/surfhero/rankings.ts")),
      "missing SurfHero rankings data helper",
    );
    const page = readFileSync(
      path.join(root, "src/app/rankings/surfhero/page.tsx"),
      "utf8",
    );
    assert.doesNotMatch(page, /getSurfHeroBoard/);
    assert.doesNotMatch(page, /getSurfHeroBoards|RANKINGS_SAMPLE_NOTICE|SampleBadge/);
    assert.match(page, /not available in this MVP/);
    assert.doesNotMatch(page, /name="beach"/);
    assert.doesNotMatch(page, /name="month"/);
  });

  it("formats SurfHero month helpers deterministically", () => {
    assert.equal(formatApprovedHours(120), "2");
    assert.equal(formatApprovedHours(90), "1.5");
    assert.equal(parseMonthParam("2026-10", "America/Los_Angeles"), "2026-10-01");
    assert.equal(shiftMonth("2026-01-01", -1), "2025-12-01");
    assert.equal(shiftMonth("2026-12-01", 1), "2027-01-01");
  });
});

describe("HERO-7 route shells exist", () => {
  const withLoading = (dir: string) => [
    `src/app/${dir}/page.tsx`,
    `src/app/${dir}/loading.tsx`,
  ];

  it("has public rankings and privacy routes", () => {
    const required = [
      ...withLoading("rankings/surfhero").slice(0, 1),
      ...withLoading("rankings/beachhero").slice(0, 1),
      "src/app/rankings/layout.tsx",
      "src/app/rankings/loading.tsx",
      "src/app/privacy/page.tsx",
    ];
    for (const relative of required) {
      assert.ok(existsSync(path.join(root, relative)), `missing: ${relative}`);
    }
  });

  it("has surfer, photographer, and moderator shells with loading states", () => {
    const required = [
      "src/app/app/layout.tsx",
      ...withLoading("app"),
      ...withLoading("app/sessions"),
      "src/app/app/sessions/new/page.tsx",
      "src/app/app/sessions/new/loading.tsx",
      "src/app/app/sessions/[id]/page.tsx",
      "src/app/app/sessions/[id]/loading.tsx",
      ...withLoading("app/footage"),
      ...withLoading("app/claims"),
      "src/app/studio/layout.tsx",
      ...withLoading("studio"),
      ...withLoading("studio/upload"),
      ...withLoading("studio/drops"),
      "src/app/mod/layout.tsx",
      ...withLoading("mod"),
      "src/components/page-header.tsx",
      "src/components/state-panel.tsx",
      "src/components/app-nav.tsx",
      "src/components/studio-nav.tsx",
    ];
    for (const relative of required) {
      assert.ok(existsSync(path.join(root, relative)), `missing: ${relative}`);
    }
  });

  it("keeps server-side role guards on protected layouts", () => {
    for (const relative of [
      "src/app/app/layout.tsx",
      "src/app/studio/layout.tsx",
      "src/app/mod/layout.tsx",
    ]) {
      const source = readFileSync(path.join(root, relative), "utf8");
      assert.match(
        source,
        /requireRolesOrRedirect/,
        `${relative} must call requireRolesOrRedirect`,
      );
    }
  });
});

describe("HERO-8 official BeachHero B mark", () => {
  it("ships the approved PNG and wires header/favicon metadata", () => {
    const brandPath = path.join(root, "public/brand/beachhero-b.png");
    assert.ok(existsSync(brandPath), "missing official brand PNG");
    const digest = createHash("sha256")
      .update(readFileSync(brandPath))
      .digest("hex");
    assert.equal(
      digest,
      "48347d3062cd79f1997a79770e0d5a36c38df2e8105279da47db4cee2b7088fe",
      "brand PNG must match the approved original bytes",
    );
    assert.ok(existsSync(path.join(root, "src/components/brand-mark.tsx")));
    const header = readFileSync(
      path.join(root, "src/components/site-header.tsx"),
      "utf8",
    );
    assert.match(header, /BrandMark/);
    const layout = readFileSync(path.join(root, "src/app/layout.tsx"), "utf8");
    assert.match(layout, /\/brand\/beachhero-b\.png/);
  });
});

describe("HERO-9 photographer upload surfaces", () => {
  it("keeps Surf Drop create/detail, upload actions, and media helpers", () => {
    const required = [
      "src/app/studio/upload/page.tsx",
      "src/app/studio/drops/page.tsx",
      "src/app/studio/drops/new/page.tsx",
      "src/app/studio/drops/[id]/page.tsx",
      "src/app/actions/studio.ts",
      "src/lib/media/upload-rules.ts",
      "src/components/studio/single-upload-form.tsx",
      "src/components/studio/create-drop-form.tsx",
    ];
    for (const relative of required) {
      assert.ok(existsSync(path.join(root, relative)), `missing: ${relative}`);
    }
    const actions = readFileSync(
      path.join(root, "src/app/actions/studio.ts"),
      "utf8",
    );
    assert.match(actions, /prepareMediaUploadAction/);
    assert.match(actions, /MEDIA_PRIVATE_BUCKET/);
    assert.match(actions, /requestMediaPublicationAction/);
    assert.match(actions, /finalize_media_upload/);
    assert.match(actions, /declared_byte_size/);
  });
});

describe("HERO-13 manual surf session logging", () => {
  it("retires session pages/actions while preserving historical schema and status labels", () => {
    const required = [
      "src/app/actions/sessions.ts",
      "src/components/sessions/session-form.tsx",
      "src/components/sessions/session-status-badge.tsx",
      "src/lib/sessions/status.ts",
      "src/app/app/sessions/page.tsx",
      "src/app/app/sessions/new/page.tsx",
      "src/app/app/sessions/[id]/page.tsx",
    ];
    for (const relative of required) {
      assert.ok(existsSync(path.join(root, relative)), `missing: ${relative}`);
    }
    const actions = readFileSync(
      path.join(root, "src/app/actions/sessions.ts"),
      "utf8",
    );
    assert.match(actions, /createSurfSessionAction/);
    assert.match(actions, /updateSurfSessionAction/);
    assert.doesNotMatch(actions, /self_reported/);
    assert.doesNotMatch(actions, /surf_hours/);
    assert.doesNotMatch(actions, /beachLocalDateAndTimesToUtc/);
    assert.doesNotMatch(actions, /link_discovery_to_surf_session/);
    assert.doesNotMatch(actions, /create_surf_session_from_discovery/);
    assert.doesNotMatch(actions, /correct_linked_discovery_session/);
    assert.doesNotMatch(actions, /while linked/);
    assert.ok(
      existsSync(
        path.join(
          root,
          "../../supabase/migrations/20261101173300_discovery_surf_session_link_integrity.sql",
        ),
      ),
      "missing discovery↔session link integrity migration",
    );
    assert.ok(
      existsSync(
        path.join(
          root,
          "../../supabase/migrations/20261101173400_discovery_link_lifetime_integrity.sql",
        ),
      ),
      "missing discovery link lifetime integrity migration",
    );
    const list = readFileSync(
      path.join(root, "src/app/app/sessions/page.tsx"),
      "utf8",
    );
    assert.match(list, /not available in this MVP/);
    assert.doesNotMatch(list, /createClient|surf_sessions|SessionForm/);
    const statusCopy = readFileSync(
      path.join(root, "src/lib/sessions/status.ts"),
      "utf8",
    );
    assert.match(statusCopy, /Self-reported — not GPS verified/);
    assert.ok(
      existsSync(
        path.join(
          root,
          "../../supabase/migrations/20261101173200_surf_session_manual_logging.sql",
        ),
      ),
      "missing HERO-13 session logging migration",
    );
  });
});

describe("HERO-19 moderation report queue groundwork", () => {
  it("keeps moderator report list, detail, triage action, and RLS test", () => {
    for (const relative of [
      "src/app/mod/reports/page.tsx",
      "src/app/mod/reports/[id]/page.tsx",
      "src/app/actions/moderation-reports.ts",
      "src/components/mod/report-triage-form.tsx",
    ]) {
      assert.ok(
        existsSync(path.join(root, relative)),
        `missing HERO-19 groundwork file: ${relative}`,
      );
    }
    assert.ok(
      existsSync(
        path.join(root, "../../supabase/tests/rls_moderation_reports.sql"),
      ),
      "missing rls_moderation_reports.sql",
    );
  });
});

describe("HERO-12 confirmation and eligibility", () => {
  it("keeps Did you surf? confirmation, mod review queue, and eligibility RPCs", () => {
    const required = [
      "src/app/actions/sessions.ts",
      "src/app/actions/moderation-sessions.ts",
      "src/components/sessions/session-confirm-form.tsx",
      "src/components/sessions/mod-session-review-form.tsx",
      "src/app/mod/sessions/page.tsx",
      "src/app/mod/sessions/[id]/page.tsx",
      "src/lib/sessions/status.ts",
    ];
    for (const relative of required) {
      assert.ok(existsSync(path.join(root, relative)), `missing: ${relative}`);
    }
    const actions = readFileSync(
      path.join(root, "src/app/actions/sessions.ts"),
      "utf8",
    );
    assert.match(actions, /confirmSurfSessionAction/);
    assert.doesNotMatch(actions, /confirm_surf_session/);
    const modActions = readFileSync(
      path.join(root, "src/app/actions/moderation-sessions.ts"),
      "utf8",
    );
    assert.match(modActions, /reviewSurfSessionEligibilityAction/);
    assert.doesNotMatch(modActions, /review_surf_session_eligibility/);
    assert.match(modActions, /not available in this MVP/);
    const statusCopy = readFileSync(
      path.join(root, "src/lib/sessions/status.ts"),
      "utf8",
    );
    assert.match(statusCopy, /ELIGIBILITY_NOTICE/);
    assert.match(statusCopy, /canSurferConfirmSession/);
    assert.match(statusCopy, /not GPS verified/);
    assert.ok(
      existsSync(
        path.join(
          root,
          "../../supabase/migrations/20261101173500_surf_session_confirmation_eligibility.sql",
        ),
      ),
      "missing HERO-12 confirmation/eligibility migration",
    );
    assert.ok(
      existsSync(
        path.join(
          root,
          "../../supabase/migrations/20261101173600_surf_session_confirmation_freshness_review_gate.sql",
        ),
      ),
      "missing HERO-12 confirmation freshness / review gate migration",
    );
    assert.ok(
      existsSync(
        path.join(
          root,
          "../../supabase/migrations/20261101173700_surf_session_reconfirm_after_mod_correct.sql",
        ),
      ),
      "missing HERO-12 reconfirm-after-mod-correct migration",
    );
    assert.ok(
      existsSync(
        path.join(
          root,
          "../../supabase/migrations/20261101173800_surf_session_no_self_review.sql",
        ),
      ),
      "missing HERO-12 no-self-review migration",
    );
    const confirmForm = readFileSync(
      path.join(root, "src/components/sessions/session-confirm-form.tsx"),
      "utf8",
    );
    assert.match(confirmForm, /Did you surf/);
    assert.match(confirmForm, /Yes, I surfed/);
    assert.match(confirmForm, /No, I did not surf/);
    assert.match(confirmForm, /Skip for now/);
  });
});

describe("HERO-24 referral + find-footage surfaces", () => {
  it("keeps invite landing, multi-step find-footage, share page, and trusted match bridge", () => {
    const required = [
      "src/app/invite/[token]/page.tsx",
      "src/app/invite/invalid/page.tsx",
      "src/app/api/invite/[token]/route.ts",
      "src/app/onboarding/find-footage/page.tsx",
      "src/app/onboarding/find-footage/beach/page.tsx",
      "src/app/onboarding/find-footage/when/page.tsx",
      "src/app/onboarding/find-footage/confirm/page.tsx",
      "src/app/onboarding/find-footage/results/page.tsx",
      "src/app/studio/drops/[id]/share/page.tsx",
      "src/app/actions/onboarding.ts",
      "src/app/actions/referrals.ts",
      "src/lib/referrals/token.ts",
      "src/lib/referrals/prefill.ts",
      "src/lib/media/run-owned-match.ts",
      "src/lib/media/match-footage.ts",
      "src/components/studio/drop-referral-share.tsx",
      "scripts/invite-http.integration.mts",
    ];
    for (const relative of required) {
      assert.ok(existsSync(path.join(root, relative)), `missing: ${relative}`);
    }

    const onboarding = readFileSync(
      path.join(root, "src/app/actions/onboarding.ts"),
      "utf8",
    );
    assert.match(onboarding, /runOwnedFootageMatch/);
    assert.match(onboarding, /readLiveInvitePrefill/);
    assert.match(onboarding, /matching_opt_in:\s*true/);
    assert.match(onboarding, /cancelFindFootageAction/);
    assert.doesNotMatch(onboarding, /matching_opt_in:\s*false/);
    // Insert owned search before enabling matching_opt_in.
    const insertIdx = onboarding.indexOf('.from("footage_search_requests")');
    const optInIdx = onboarding.indexOf("matching_opt_in: true");
    assert.ok(insertIdx >= 0 && optInIdx > insertIdx);

    const matchBridge = readFileSync(
      path.join(root, "src/lib/media/run-owned-match.ts"),
      "utf8",
    );
    assert.match(matchBridge, /matchFootageSearchRequest/);
    assert.match(matchBridge, /matching_opt_in/);
    assert.doesNotMatch(matchBridge, /matching_opt_in:\s*true/);
    assert.doesNotMatch(matchBridge, /will retry safely/);
    assert.doesNotMatch(matchBridge, /Try again from Your Footage/);
    assert.doesNotMatch(matchBridge, /NEXT_PUBLIC_.*SERVICE/);

    const invitePage = readFileSync(
      path.join(root, "src/app/invite/[token]/page.tsx"),
      "utf8",
    );
    assert.match(invitePage, /resolveInviteToken/);
    assert.match(invitePage, /\/api\/invite\//);
    assert.doesNotMatch(invitePage, /persistInviteHash|cookies\(\)\.set/);
    assert.doesNotMatch(invitePage, /qrserver|chart\.googleapis/);

    const inviteRoute = readFileSync(
      path.join(root, "src/app/api/invite/[token]/route.ts"),
      "utf8",
    );
    assert.match(inviteRoute, /bh_invite_hash/);
    assert.match(inviteRoute, /resolveInviteToken/);
    assert.doesNotMatch(inviteRoute, /referralTokenId|JSON\.stringify/);

    assert.ok(
      existsSync(path.join(root, "src/app/api/invite/clear/route.ts")),
      "missing invite cookie clear Route Handler",
    );
    const clearRoute = readFileSync(
      path.join(root, "src/app/api/invite/clear/route.ts"),
      "utf8",
    );
    assert.match(clearRoute, /safeInviteClearDestination/);
    assert.doesNotMatch(
      clearRoute,
      /startsWith\(["'`]\/["'`]\)/,
      "clear route must not use permissive startsWith('/') next checks",
    );

    const prefill = readFileSync(
      path.join(root, "src/lib/referrals/prefill.ts"),
      "utf8",
    );
    assert.match(prefill, /readLiveInvitePrefill/);
    assert.match(prefill, /bh_invite_hash/);
    assert.doesNotMatch(prefill, /JSON\.stringify\(prefill\)/);
    // Reader must stay read-only (no cookie delete during SC render).
    const reader = prefill.slice(
      prefill.indexOf("export async function readLiveInvitePrefill"),
      prefill.indexOf("export async function hasStaleInviteHashCookie"),
    );
    assert.doesNotMatch(reader, /clearInvitePrefill|jar\.delete|\.delete\(/);

    assert.ok(
      existsSync(
        path.join(
          root,
          "../../supabase/migrations/20261103100000_hero24_referral_resolve_service_role.sql",
        ),
      ),
      "missing HERO-24 referral resolve migration",
    );
  });
});

describe("HERO-17 retired identity claim app boundary", () => {
  it("keeps no-data retired routes and fences actions and private claim delivery", () => {
    const required = [
      "src/app/actions/identity-claims.ts",
      "src/lib/claims.ts",
      "src/lib/media/claim-delivery.ts",
      "src/app/api/claims/[id]/content/route.ts",
      "src/app/app/claims/page.tsx",
      "src/app/app/claims/[id]/page.tsx",
      "src/app/studio/claims/page.tsx",
      "src/app/studio/claims/[id]/page.tsx",
      "src/app/mod/disputes/page.tsx",
      "src/app/mod/disputes/[id]/page.tsx",
      "src/components/claims/claim-actions.tsx",
      "src/components/claims/claim-detail.tsx",
      "src/components/claims/claim-list.tsx",
      "scripts/identity-claims.integration.mts",
      "scripts/identity-claims-http.integration.mts",
    ];
    for (const relative of required) {
      assert.ok(existsSync(path.join(root, relative)), `missing: ${relative}`);
    }

    const actions = readFileSync(
      path.join(root, "src/app/actions/identity-claims.ts"),
      "utf8",
    );
    assert.match(actions, /Identity claims have been retired\./);
    assert.doesNotMatch(actions, /createClient|\.rpc\(|revalidatePath|redirectTo:\s*[`"']/);
    assert.doesNotMatch(actions, /\.from\(["']identity_claims["']\)\.(insert|update)/);

    const delivery = readFileSync(
      path.join(root, "src/lib/media/claim-delivery.ts"),
      "utf8",
    );
    assert.match(delivery, /loadClaimReviewContent/);
    assert.match(delivery, /Identity claims have been retired\./);
    assert.doesNotMatch(delivery, /createAdminClient|createClient|\.storage|\.from\(/);
    assert.doesNotMatch(delivery, /createSignedUrl|getPublicUrl/);

    for (const route of ["app/claims", "studio/claims", "mod/disputes"]) {
      for (const suffix of ["", "/[id]"]) {
        const page = readFileSync(path.join(root, `src/app/${route}${suffix}/page.tsx`), "utf8");
        assert.match(page, /notFound\(\)/);
        assert.doesNotMatch(page, /ClaimList|ClaimDetail|getClaim|listClaims|createClient|params/);
      }
    }

    const footageDetail = readFileSync(
      path.join(root, "src/app/app/footage/[candidateId]/page.tsx"),
      "utf8",
    );
    assert.doesNotMatch(footageDetail, /requestIdentityClaimAction|That.?s me|\/app\/claims/);
    assert.match(footageDetail, /getFootageCandidateDetail/);
    assert.match(footageDetail, /Awaiting photographer authorization/);
    assert.match(footageDetail, /Access withdrawn/);
    assert.match(footageDetail, /Public beach gallery/);

    assert.ok(
      existsSync(
        path.join(
          root,
          "../../supabase/migrations/20261103110000_hero17_independent_identity_claims.sql",
        ),
      ),
      "missing HERO-17 identity claims migration",
    );
    assert.ok(
      existsSync(path.join(root, "../../supabase/tests/identity_claims.sql")),
      "missing HERO-17 identity claims SQL suite",
    );
  });
});

describe("HERO-10 bulk upload and drop management", () => {
  it("keeps bulk queue, media library, and drop edit surfaces", () => {
    const required = [
      "src/app/studio/upload/bulk/page.tsx",
      "src/app/studio/media/page.tsx",
      "src/components/studio/bulk-upload-queue.tsx",
      "src/components/studio/edit-drop-form.tsx",
      "src/lib/media/upload-client.ts",
      "src/lib/media/bulk-queue.ts",
      "src/lib/media/drop-capture-lock.ts",
    ];
    for (const relative of required) {
      assert.ok(existsSync(path.join(root, relative)), `missing: ${relative}`);
    }
    const bulk = readFileSync(
      path.join(root, "src/components/studio/bulk-upload-queue.tsx"),
      "utf8",
    );
    assert.match(bulk, /Retry failed/);
    assert.match(bulk, /Drag and drop/);
    assert.match(bulk, /runBulkUploadJobs/);
    const actions = readFileSync(
      path.join(root, "src/app/actions/studio.ts"),
      "utf8",
    );
    assert.match(actions, /updateSurfDropAction/);
    assert.match(actions, /isSurfDropCaptureLocked/);
    assert.match(actions, /Capture date and window stay locked/);
    assert.match(actions, /Could not verify linked media before updating capture metadata/);
    assert.ok(
      existsSync(
        path.join(
          root,
          "../../supabase/migrations/20261101173000_media_ready_provenance_lock.sql",
        ),
      ),
      "missing ready media provenance lock migration",
    );
    assert.ok(
      existsSync(
        path.join(
          root,
          "../../supabase/migrations/20261101173100_surf_drop_capture_lock_sticky.sql",
        ),
      ),
      "missing sticky Surf Drop capture lock migration",
    );
    assert.match(actions, /capture_locked_at/);
    const edit = readFileSync(
      path.join(root, "src/components/studio/edit-drop-form.tsx"),
      "utf8",
    );
    assert.match(edit, /captureLocked/);
  });
});



