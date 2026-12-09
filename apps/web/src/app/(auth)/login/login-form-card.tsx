import { LoginForm } from "./login-form";
import { parseSafeRedirect } from "@/lib/validation";

/**
 * Reads `?from=` inside the Suspense boundary and hands the client form a
 * redirect target that has already been validated server-side.
 */
export async function LoginFormCard({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[]; reset?: string | string[] }>;
}) {
  const { from, reset } = await searchParams;
  const redirectTo = parseSafeRedirect(
    Array.isArray(from) ? from[from.length - 1] : from,
  );

  return <LoginForm redirectTo={redirectTo} passwordReset={reset === "1"} />;
}
