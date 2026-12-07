import type { Metadata } from "next";
import type { MessageKey } from "./messages";
import { getTranslations } from "./server";

// Each page names itself, in the visitor's language, so tabs, history and screen readers tell pages apart.
export async function pageTitle(key: Extract<MessageKey, `title${string}`>): Promise<Metadata> {
  return { title: (await getTranslations())(key) };
}
