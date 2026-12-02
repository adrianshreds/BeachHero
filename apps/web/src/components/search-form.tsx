import type { Beach } from "@/lib/beaches";

export function SearchForm({ beaches, beach, date }: { beaches: Beach[]; beach?: string; date?: string }) {
  return (
    <form className="inline" action="/gallery" method="get" role="search" aria-label="Find media by beach and date">
      <label>
        Beach
        <select name="beach" defaultValue={beach ?? ""} required>
          <option value="" disabled>
            Choose a beach
          </option>
          {beaches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Date
        <input type="date" name="date" defaultValue={date ?? ""} required />
      </label>
      <button type="submit">Find photos and clips</button>
    </form>
  );
}
