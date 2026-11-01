export default function Home() {
  return (
    <div className="flex flex-1 flex-col">
      <header className="border-b border-zinc-200 px-6 py-4 sm:px-10">
        <p className="text-sm font-semibold tracking-wide text-zinc-900">
          BeachHero
        </p>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-6 px-6 py-16 sm:px-10">
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-900 sm:text-4xl">
          BeachHero web foundation
        </h1>
        <p className="max-w-2xl text-base leading-7 text-zinc-600 sm:text-lg">
          Provisional public web entry point for surfers and photographers.
          Landing, beach directory, and spot pages land in HERO-37. Visual polish
          waits for approved Figma designs.
        </p>
        <p className="max-w-2xl text-sm leading-6 text-zinc-500">
          Background location and surf tracking require the native Expo app and
          explicit opt-in. This page never shows live user location or private
          media match candidates.
        </p>
      </main>

      <footer className="border-t border-zinc-200 px-6 py-4 text-xs text-zinc-500 sm:px-10">
        BeachHero · functional MVP shell · not final UI
      </footer>
    </div>
  );
}
