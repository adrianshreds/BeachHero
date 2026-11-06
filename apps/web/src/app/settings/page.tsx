import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/sign-in?next=/settings");
  }

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 py-10 sm:px-6 sm:py-12">
      <PageHeader
        eyebrow="Account"
        title="Settings"
        description="Manage the settings shared by every BeachHero account, regardless of your role."
      />

      <section
        className="mt-8 border border-zinc-200 bg-white p-5 sm:p-6"
        aria-labelledby="account-security-heading"
      >
        <h2
          id="account-security-heading"
          className="text-lg font-semibold text-zinc-900"
        >
          Account &amp; security
        </h2>
        <p className="mt-2 text-sm leading-6 text-zinc-600">
          Review your sign-in email, sign out, or add an optional password while
          keeping email one-time codes available.
        </p>
        <Link
          href="/settings/security"
          className="mt-4 inline-flex rounded-md font-medium text-zinc-900 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-zinc-900"
        >
          Open account &amp; security
        </Link>
      </section>
    </main>
  );
}
