"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { signUpPasswordError } from "@/lib/auth-password";
import { safeNextPath } from "@/lib/media/rules";
import { createClient } from "@/lib/supabase/server";

export type AuthState = { error?: string; info?: string; field?: "email" | "password" };

function readCredentials(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const next = safeNextPath(formData.get("next"));
  return { email, password, next };
}

export async function signInAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const { email, password, next } = readCredentials(formData);
  if (!email || !password) return { error: "Enter your email and password." };
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return { error: "That email and password did not match." };
  redirect(next === "/" ? "/upload" : next);
}

export async function signUpAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const { email, password, next } = readCredentials(formData);
  if (!email || !email.includes("@")) return { error: "Enter a valid email.", field: "email" };
  const passwordError = signUpPasswordError(password);
  if (passwordError) return { error: passwordError, field: "password" };
  const supabase = await createClient();
  const origin = (await headers()).get("origin") ?? "";
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: origin
      ? { emailRedirectTo: `${origin}/auth/callback?next=${encodeURIComponent(next === "/" ? "/upload" : next)}` }
      : undefined,
  });
  if (error) {
    if (error.code === "weak_password") {
      return { error: "Choose a different password that meets the requirements.", field: "password" };
    }
    if (error.code === "email_address_invalid") {
      return { error: "Use a different email address.", field: "email" };
    }
    if (error.status === 429) return { error: "Too many attempts. Wait a few minutes, then try again." };
    return { error: "Could not create your account. Try again, or sign in if you already have an account." };
  }
  if (!data.session) return { info: "Check your email to confirm your account, then sign in." };
  redirect(next === "/" ? "/upload" : next);
}
