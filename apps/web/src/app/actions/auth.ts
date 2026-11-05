"use server";

import { AuthError } from "next-auth";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { signIn, signOut } from "@/auth";
import { registerUser } from "@/lib/server/auth-service";
import {
  clientIpFromHeader,
  consumeRateLimit,
} from "@/lib/server/rate-limit";
import {
  loginSchema,
  parseSafeRedirect,
  registerSchema,
  zodFieldErrors,
} from "@/lib/validation";

/**
 * Server actions for the login/signup/logout forms.
 *
 * All actions live in one "use server" module; forms are React client islands
 * wired with `useActionState`. Redirect targets go through `parseSafeRedirect`
 * exactly once here (the source of truth the proxy's `from` hint feeds into).
 */

export type AuthFormState = {
  /** Non-field error shown below the form. */
  error?: string;
  /** Per-field errors keyed by input name. */
  fieldErrors?: Record<string, string>;
};

const GENERIC_LOGIN_ERROR = "Invalid email or password.";
const TOO_MANY_ATTEMPTS =
  "Too many attempts. Please wait a minute and try again.";
const GENERIC_REGISTER_ERROR =
  "We could not create your account. Please review the form and try again.";

function clientIp(
  headerList: Awaited<ReturnType<typeof headers>>,
): string {
  return clientIpFromHeader(
    headerList.get("x-forwarded-for"),
    headerList.get("x-real-ip"),
  );
}

export async function logInAction(
  _state: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const parsed = loginSchema.safeParse({
    email: formData.get("email") ?? "",
    password: formData.get("password") ?? "",
  });
  if (!parsed.success) {
    return { fieldErrors: zodFieldErrors(parsed.error) };
  }

  const target = parseSafeRedirect(formData.get("from"));

  const headerList = await headers();
  const ip = clientIp(headerList);

  const emailLimit = await consumeRateLimit("loginEmail", parsed.data.email);
  if (!emailLimit.allowed) return { error: TOO_MANY_ATTEMPTS };

  const ipLimit = await consumeRateLimit("loginIp", ip);
  if (!ipLimit.allowed) return { error: TOO_MANY_ATTEMPTS };

  try {
    await signIn("credentials", {
      email: parsed.data.email,
      password: parsed.data.password,
      redirect: false,
    });
  } catch (error) {
    if (error instanceof AuthError) {
      // One message for unknown users, bad passwords, CSRF hiccups… — no
      // account-existence signal, no error-code passthrough.
      return { error: GENERIC_LOGIN_ERROR };
    }
    throw error;
  }

  redirect(target);
}

export async function signUpAction(
  _state: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const target = parseSafeRedirect(formData.get("from"));

  const parsed = registerSchema.safeParse({
    email: formData.get("email") ?? "",
    password: formData.get("password") ?? "",
    name: formData.get("name") ?? "",
  });
  if (!parsed.success) {
    return { fieldErrors: zodFieldErrors(parsed.error) };
  }

  const ipLimit = await consumeRateLimit("register", clientIp(await headers()));
  if (!ipLimit.allowed) {
    return {
      error: "Too many signups from this network. Please try again later.",
    };
  }

  const result = await registerUser(parsed.data);
  if (!result.ok) {
    // Unique-user enforcement: surfaced as a field error so the user can fix
    // the value (or continue to login — full account enumeration is
    // unavoidable for username/password signup flows that enforce uniqueness).
    if (result.reason === "EMAIL_TAKEN") {
      return {
        fieldErrors: {
          email: "An account with this email already exists. Try logging in instead.",
        },
      };
    }
    return { error: GENERIC_REGISTER_ERROR };
  }

  // Registration succeeded — sign straight in. A failure here (rare: e.g.
  // Redis hiccup mid-flow) sends the user to login as their account exists.
  try {
    await signIn("credentials", {
      email: parsed.data.email,
      password: parsed.data.password,
      redirect: false,
    });
  } catch (error) {
    if (error instanceof AuthError) redirect("/login");
    throw error;
  }

  redirect(target);
}

export async function signOutAction(): Promise<void> {
  // signOut throws the redirect internally (NEXT_REDIRECT) — do not re-wrap.
  await signOut({ redirectTo: "/login" });
}
