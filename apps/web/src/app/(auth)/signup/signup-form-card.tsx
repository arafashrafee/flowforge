import { SignUpForm } from "./signup-form";
import { parseSafeRedirect } from "@/lib/validation";

/** Same contract as the login card: validate `?from=` server-side first. */
export async function SignUpFormCard({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  const { from } = await searchParams;
  const redirectTo = parseSafeRedirect(
    Array.isArray(from) ? from[from.length - 1] : from,
  );

  return <SignUpForm redirectTo={redirectTo} />;
}
