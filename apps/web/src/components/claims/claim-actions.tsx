import { transitionIdentityClaimAction } from "@/app/actions/identity-claims";
import { AuthForm } from "@/components/auth-form";
import type { Claim, ClaimRole } from "@/lib/claims";

type Transition = "approve" | "reject" | "revoke" | "dispute" | "resolve_approved" | "resolve_rejected";

function TransitionForm({
  claimId,
  role,
  action,
  title,
  description,
  submitLabel,
}: {
  claimId: string;
  role: ClaimRole;
  action: Transition;
  title: string;
  description: string;
  submitLabel: string;
}) {
  const requiresVerification = action === "approve" || action === "resolve_approved";
  const fieldId = `claim-${action}`;

  return (
    <section className="space-y-4 border border-zinc-200 bg-white p-5">
      <div className="space-y-2">
        <h2 className="text-lg font-semibold text-zinc-900">{title}</h2>
        <p className="text-sm leading-6 text-zinc-600">{description}</p>
      </div>
      <AuthForm action={transitionIdentityClaimAction} submitLabel={submitLabel} pendingLabel="Saving…">
        <input type="hidden" name="claim_id" value={claimId} />
        <input type="hidden" name="action" value={action} />
        <input type="hidden" name="return_role" value={role} />
        {requiresVerification ? (
          <div className="space-y-2">
            <label htmlFor={`${fieldId}-method`} className="block text-sm font-medium text-zinc-800">
              How did you verify this person?
            </label>
            <select
              id={`${fieldId}-method`}
              name="verification_method"
              required
              defaultValue=""
              className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm"
            >
              <option value="" disabled>Choose a verification method</option>
              <option value="recognized_details">Recognized identifying details</option>
              <option value="direct_confirmation">Direct confirmation</option>
            </select>
          </div>
        ) : null}
        <div className="space-y-2">
          <label htmlFor={`${fieldId}-note`} className="block text-sm font-medium text-zinc-800">
            {requiresVerification ? "Verification details" : "Reason"}
          </label>
          <textarea
            id={`${fieldId}-note`}
            name="note"
            required
            maxLength={1000}
            rows={3}
            aria-describedby={`${fieldId}-help`}
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm"
          />
          <p id={`${fieldId}-help`} className="text-xs leading-5 text-zinc-500">
            Notes are shared with both participants and authorized moderators.
          </p>
        </div>
        {requiresVerification ? (
          <label className="flex items-start gap-3 text-sm leading-6 text-zinc-700">
            <input type="checkbox" name="independent_verification" value="on" required className="mt-1 size-4 shrink-0" />
            <span>I independently verified this person. A referral, time overlap, or matching result was not my only evidence.</span>
          </label>
        ) : null}
      </AuthForm>
    </section>
  );
}

export function ClaimActions({ claim, role, viewerId }: { claim: Claim; role: ClaimRole; viewerId: string }) {
  const participant = viewerId === claim.surfer_id || viewerId === claim.photographer_id;
  const canReview = role === "photographer" && viewerId === claim.photographer_id && viewerId !== claim.surfer_id && claim.status === "requested";
  const canDispute = role === "surfer" && viewerId === claim.surfer_id && (claim.status === "approved" || claim.status === "rejected");
  const canRevoke = role !== "moderator" && participant && claim.status !== "resolved";
  const canResolve = role === "moderator" && !participant && claim.status === "disputed";

  return (
    <div className="space-y-5">
      {canReview ? (
        <>
          <TransitionForm claimId={claim.id} role={role} action="approve" title="Approve this claim" description="Confirm who appears in the footage." submitLabel="Approve claim" />
          <TransitionForm claimId={claim.id} role={role} action="reject" title="Reject this claim" description="Reject if the person does not match or you cannot independently verify them." submitLabel="Reject claim" />
        </>
      ) : null}
      {canDispute ? (
        <TransitionForm claimId={claim.id} role={role} action="dispute" title="Dispute this decision" description="Explain what needs review. The claim will remain unverified while an independent moderator reviews the dispute." submitLabel="Submit dispute" />
      ) : null}
      {canResolve ? (
        <>
          <TransitionForm claimId={claim.id} role={role} action="resolve_approved" title="Resolve and approve" description="Review the claim history and independent evidence." submitLabel="Resolve as approved" />
          <TransitionForm claimId={claim.id} role={role} action="resolve_rejected" title="Resolve and reject" description="Explain why the claim cannot be verified. Your decision will be recorded in the claim history." submitLabel="Resolve as rejected" />
        </>
      ) : null}
      {role === "moderator" && participant && claim.status === "disputed" ? (
        <p role="status" className="border border-zinc-200 bg-white p-4 text-sm leading-6 text-zinc-700">
          You are a participant in this claim. Another moderator must resolve this dispute.
        </p>
      ) : null}
      {canRevoke ? (
        <details className="border border-zinc-200 bg-white">
          <summary className="cursor-pointer px-5 py-4 text-sm font-medium text-zinc-800">Revoke claim</summary>
          <div className="px-4 pb-4">
            <TransitionForm claimId={claim.id} role={role} action="revoke" title="Revoke this claim" description="Revoking ends this claim and removes its verified status. The record stays in claim history and cannot be reopened." submitLabel="Revoke claim" />
          </div>
        </details>
      ) : null}
    </div>
  );
}
