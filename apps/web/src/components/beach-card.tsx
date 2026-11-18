import Link from "next/link";
import type { Beach } from "@/data/beaches";

type BeachCardProps = {
  beach: Beach;
};

export function BeachCard({ beach }: BeachCardProps) {
  return (
    <article className="flex flex-col gap-3 border border-zinc-200 bg-white p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-zinc-900">
            <Link
              href={`/beaches/${beach.slug}`}
              className="hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900"
            >
              {beach.name}
            </Link>
          </h2>
          <p className="mt-1 text-sm text-zinc-500">
            {beach.region} · {beach.country}
          </p>
        </div>
        <span
          className={[
            "shrink-0 rounded-full px-2.5 py-1 text-xs font-medium",
            beach.status === "active"
              ? "bg-emerald-50 text-emerald-800"
              : "bg-amber-50 text-amber-800",
          ].join(" ")}
        >
          {beach.status === "active" ? "Supported" : "Coming soon"}
        </span>
      </div>
      <p className="text-sm leading-6 text-zinc-600">{beach.summary}</p>
      <p>
        <Link
          href={`/beaches/${beach.slug}`}
          className="text-sm font-medium text-zinc-900 underline-offset-4 hover:underline"
        >
          View spot<span className="sr-only">: {beach.name}</span>
        </Link>
      </p>
    </article>
  );
}
