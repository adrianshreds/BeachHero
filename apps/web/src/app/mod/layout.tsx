export default function ModLayout({ children }: LayoutProps<"/mod">) {
  return <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 sm:py-12 space-y-8">{children}</main>;
}
