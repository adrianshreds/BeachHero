"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { OFFLINE_SUBMIT_MESSAGE, UNCONFIRMED_SUBMIT_MESSAGE, useSubmissionLock } from "@/components/use-reliable-submit";
import { keepMediaPrivateAction, requestMediaPublicationAction } from "@/app/actions/studio";
import { secondaryButtonClass } from "@/components/ui-links";

type Props = { mediaId: string; visibility: string; moderationStatus: string; status: string; storageBucket?: string; ownerPublication?: unknown };
export function MediaModerationControls({mediaId,visibility,moderationStatus,status,storageBucket,ownerPublication}: Props) {
 const router=useRouter();const [pending,setPending]=useState(false);const [message,setMessage]=useState<string|null>(null);
 const lock=useSubmissionLock();
 const [failed,setFailed]=useState(false);
 const [unconfirmed,setUnconfirmed]=useState(false);
 const value=Array.isArray(ownerPublication)?ownerPublication[0]:ownerPublication;
 const receipt=value && typeof value==='object' ? value as {published_at?:string|null;withdrawn_at?:string|null;blocked?:boolean} : null;
 const published=!!receipt?.published_at && !receipt.withdrawn_at && receipt.blocked===false;
 async function submit() {
  const acquired=lock.acquire();
  if(acquired==='busy')return;
  if(acquired==='offline'){setFailed(true);setMessage(OFFLINE_SUBMIT_MESSAGE);return;}
  setPending(true);setMessage(null);setFailed(false);setUnconfirmed(false);
  try {
   const result=published?await keepMediaPrivateAction(mediaId):await requestMediaPublicationAction(mediaId);
   setFailed(!result.ok);
   setMessage(result.message??(result.ok?'Change saved. Refreshing current publication state…':'Change was not confirmed. Check the current state before trying again.'));
   if(result.ok)router.refresh();
  }catch{
   setFailed(true);setUnconfirmed(true);setMessage(UNCONFIRMED_SUBMIT_MESSAGE);
  }finally{lock.release();setPending(false);}
 }
 if(status!=="ready")return <p className="text-xs text-zinc-500">Upload status: {status}</p>;
 if(!["pending","approved"].includes(moderationStatus)||receipt?.blocked)return <p className="text-xs text-zinc-500">Unavailable for publication. Rejected or taken-down media cannot be republished.</p>;
 if(moderationStatus==='approved'&&visibility==='public'&&storageBucket==='media-public')return <p className="text-xs text-emerald-800">Published by moderation.</p>;
 return <div className="flex flex-col gap-2" aria-busy={pending}>
  <p className="text-xs text-zinc-500">{published?'Published by you. Anyone can view this footage.':'Private until you explicitly publish. No moderator preapproval is required; reports and takedowns still apply.'}</p>
  <button type="button" className={secondaryButtonClass} disabled={pending} onClick={()=>void submit()}>{pending?(published?'Unpublishing…':'Publishing…'):(published?'Unpublish':'Publish publicly')}</button>
  {pending?<p role="status" aria-live="polite">Waiting for confirmation…</p>:null}
  {message?<p role={failed?'alert':'status'} className="text-xs text-zinc-600">{message}</p>:null}
  {unconfirmed?<button type="button" className={secondaryButtonClass} onClick={()=>router.refresh()}>Refresh to check publication</button>:null}
 </div>;
}
