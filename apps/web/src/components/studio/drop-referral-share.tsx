"use client";

import { useActionState, useId, useState } from "react";
import {
  createDropReferralAction,
  revokeDropReferralAction,
  type ReferralActionResult,
} from "@/app/actions/referrals";

type TokenRow = {
  id: string;
  status: string;
  expiresAt: string;
  revokedAt: string | null;
  prefillLocalDate: string | null;
  createdAt: string;
};

type DropReferralSharePanelProps = {
  dropId: string;
  tokens: TokenRow[];
};

export function DropReferralSharePanel({
  dropId,
  tokens,
}: DropReferralSharePanelProps) {
  const [createState, createAction, createPending] = useActionState(
    createDropReferralAction,
    null as ReferralActionResult | null,
  );
  const [revokeState, revokeAction, revokePending] = useActionState(
    revokeDropReferralAction,
    null as ReferralActionResult | null,
  );
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const expiresId = `drop-referral-expires-${useId()}`;

  const invitePath = createState?.invitePath;
  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://beachhero.app";
  const absoluteInvite = invitePath ? `${origin}${invitePath}` : null;
  const copied = Boolean(invitePath && copiedPath === invitePath);

  return (
    <div className="space-y-8">
      <form action={createAction} aria-busy={createPending || undefined} className="max-w-xl space-y-4 border border-zinc-200 bg-white p-6">
        <input type="hidden" name="drop_id" value={dropId} />
        <h2 className="text-lg font-semibold text-zinc-900">New invite link</h2>
        <label className="flex flex-col gap-1 text-sm" htmlFor={expiresId}>
          <span className="font-medium text-zinc-800">Expires in (days)</span>
          <input
            id={expiresId}
            type="number"
            name="expires_days"
            min={1}
            max={90}
            defaultValue={14}
            className="w-28 rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
        <button
          type="submit"
          disabled={createPending}
          className="rounded-md bg-zinc-900 px-4 py-2.5 text-sm font-medium text-zinc-50 disabled:opacity-60"
        >
          {createPending ? "Creating…" : "Create referral link"}
        </button>
        {createState?.message ? (
          <p
            role={createState.ok ? "status" : "alert"}
            className={
              createState.ok ? "text-sm text-emerald-700" : "text-sm text-red-700"
            }
          >
            {createState.message}
          </p>
        ) : null}
      </form>

      {invitePath && absoluteInvite ? (
        <div className="max-w-xl space-y-4 border border-emerald-200 bg-emerald-50 p-6">
          <h3 className="text-sm font-semibold text-emerald-950">
            Copy now — secret shown once
          </h3>
          <p className="break-all font-mono text-xs text-emerald-950">
            {absoluteInvite}
          </p>
          <div className="flex flex-col gap-2">
            <button
              type="button"
              className="rounded-md border border-emerald-800 px-3 py-2 text-sm font-medium text-emerald-950"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(absoluteInvite);
                  setCopiedPath(invitePath);
                } catch {
                  setCopiedPath(null);
                }
              }}
            >
              {copied ? "Copied" : "Copy link"}
            </button>
            <p role="status" className="sr-only">
              {copied ? "Link copied" : ""}
            </p>
            <p className="text-xs text-emerald-900">
              Booth tip: generate a QR offline from this URL on your phone. We
              intentionally do not send invite secrets to third-party QR APIs.
            </p>
            <p className="font-mono text-[11px] text-emerald-900">{invitePath}</p>
          </div>
        </div>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-zinc-900">Active & recent</h2>
        {tokens.length === 0 ? (
          <p className="text-sm text-zinc-600">No referral tokens for this drop yet.</p>
        ) : (
          <ul className="divide-y divide-zinc-200 border border-zinc-200 bg-white">
            {tokens.map((token) => (
              <li
                key={token.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
              >
                <div>
                  <p className="font-medium text-zinc-900">
                    {token.status}
                    {token.prefillLocalDate ? ` · ${token.prefillLocalDate}` : ""}
                  </p>
                  <p className="text-xs text-zinc-500">
                    Expires {new Date(token.expiresAt).toLocaleString()} · created{" "}
                    {new Date(token.createdAt).toLocaleString()}
                  </p>
                </div>
                {token.status === "active" ? (
                  <form action={revokeAction} aria-busy={revokePending || undefined}>
                    <input type="hidden" name="token_id" value={token.id} />
                    <input type="hidden" name="drop_id" value={dropId} />
                    <button
                      type="submit"
                      disabled={revokePending}
                      className="text-sm font-medium text-red-700 underline"
                    >
                      Revoke
                    </button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {revokeState?.message ? (
          <p role={revokeState.ok ? "status" : "alert"} className="text-sm text-zinc-700">
            {revokeState.message}
          </p>
        ) : null}
      </section>
    </div>
  );
}
