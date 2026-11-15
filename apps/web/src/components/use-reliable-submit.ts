"use client";

import { useRef, useState, type FormEvent } from "react";
import { getCurrentConnectivityHint } from "@/components/offline-notice";

export const OFFLINE_SUBMIT_MESSAGE = "Your device appears offline. Your inputs are kept here. Check your connection, then try again explicitly. Nothing will resend automatically.";
export const UNCONFIRMED_SUBMIT_MESSAGE = "The result is unconfirmed. Check your connection and refresh to check the current state before trying again.";

/** Acquire before any await or render. Connectivity is a hint, not server proof. */
export function useSubmissionLock() {
  const lock = useRef(false);
  return {
    acquire() {
      if (lock.current) return "busy" as const;
      if (getCurrentConnectivityHint() === "offline") return "offline" as const;
      lock.current = true;
      return "acquired" as const;
    },
    release() { lock.current = false; },
  };
}

type Result = { ok: boolean; message: string | null };

/** Explicit submit avoids React action-form resets; drafts stay in component memory. */
export function useReliableForm(action: (previous: Result, data: FormData) => Promise<Result>) {
  const lock = useSubmissionLock();
  const [state, setState] = useState<Result>({ ok: false, message: null });
  const [pending, setPending] = useState(false);
  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const acquired = lock.acquire();
    if (acquired === "busy") return;
    if (acquired === "offline") {
      setState({ ok: false, message: OFFLINE_SUBMIT_MESSAGE });
      return;
    }
    setPending(true);
    setState({ ok: false, message: null });
    try {
      const data = new FormData(event.currentTarget);
      setState(await action(state, data));
    } catch {
      setState({ ok: false, message: UNCONFIRMED_SUBMIT_MESSAGE });
    } finally {
      lock.release();
      setPending(false);
    }
  }
  return { state, pending, onSubmit };
}
