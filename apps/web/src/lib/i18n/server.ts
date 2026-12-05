import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, parseLocale } from "./locale";
import { translations } from "./messages";

export const getLocale = cache(async () => parseLocale((await cookies()).get(LOCALE_COOKIE)?.value));

export async function getTranslations() {
  return translations(await getLocale());
}
