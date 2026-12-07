import { getTranslations } from "@/lib/i18n/server";
import type { Beach } from "@/lib/beaches";

export async function SearchForm({ beaches, beach, date }: { beaches: Beach[]; beach?: string; date?: string }) {
  const t = await getTranslations();
  return (
    <form className="coastal-search" action="/gallery" method="get" role="search" aria-label={t("searchLabel")}>
      <label>
        {t("beach")}
        <select name="beach" defaultValue={beach ?? ""} required>
          <option value="" disabled>
            {t("selectBeach")}
          </option>
          {beaches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("date")}
        <input type="date" name="date" defaultValue={date ?? ""} required />
      </label>
      <button className="coastal-button" type="submit">{t("findFootage")}</button>
    </form>
  );
}
