/**
 * Whether raw invitation links may be returned to API callers. This is disabled
 * outside local development/testing unless explicitly enabled by an environment
 * variable that only affects non-production hosts.
 */
export function isLocalInvitationDevelopmentMode(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.NODE_ENV === "production") {
    return false;
  }

  return (
    env.NODE_ENV === "development" ||
    env.NODE_ENV === "test" ||
    env.FLOWFORGE_DEV_INVITE_LINKS === "true"
  );
}
