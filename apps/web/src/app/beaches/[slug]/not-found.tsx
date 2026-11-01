import Link from "next/link";

export default function BeachNotFound() {
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-16 sm:px-6">
      <h1 className="text-3xl font-semibold tracking-tight text-zinc-900">
        Beach not found
      </h1>
      <p className="mt-3 max-w-xl text-base leading-7 text-zinc-600">
        That spot is not in the current sample directory. Browse supported
        beaches or return home.
      </p>
      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        <Link
          href="/beaches"
          className="inline-flex items-center justify-center rounded-md bg-zinc-900 px-5 py-3 text-sm font-medium text-zinc-50 hover:bg-zinc-800"
        >
          Beach directory
        </Link>
        <Link
          href="/"
          className="inline-flex items-center justify-center rounded-md border border-zinc-300 bg-white px-5 py-3 text-sm font-medium text-zinc-900 hover:bg-zinc-100"
        >
          Home
        </Link>
      </div>
    </main>
  );
}
