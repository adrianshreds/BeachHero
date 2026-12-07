"use client";

import { useEffect, useRef, type ReactNode } from "react";
import styles from "../auth-forms.module.css";

/**
 * A message that is already in the page when it loads (a link opened in the wrong browser, or a used link).
 * Screen readers often skip an alert that was there from the start, and this message is the whole instruction,
 * so focus moves to it once the page is ready, which reads it out.
 */
export function LoadAlert({ children }: { children: ReactNode }) {
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => { alert.current?.focus(); }, []);
  return <div ref={alert} className={`error ${styles.loadAlert}`} role="alert" tabIndex={-1}>{children}</div>;
}
