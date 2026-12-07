"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * A message that is already in the page when it loads (a link opened in the wrong browser, or a used link).
 * Screen readers often skip an alert that was there from the start, and this message is the whole instruction,
 * so focus moves to it once the page is ready, which reads it out.
 */
export function LoadAlert({ children }: { children: ReactNode }) {
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => { alert.current?.focus(); }, []);
  return <p ref={alert} className="error" role="alert" tabIndex={-1}>{children}</p>;
}
