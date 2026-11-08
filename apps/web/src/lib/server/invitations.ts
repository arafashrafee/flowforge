/**
 * Whether raw invitation links may be returned to API callers. This must never
 * be enabled for staging or preview deployments; production API clients only ever
 * receive invitation metadata.
 */
export function isLocalInvitationDevelopmentMode(): boolean {
  return (
    process.env.FLOWFORGE_DEV_INVITE_LINKS === "true" ||
    process.env.NODE_ENV === "development" ||
    process.env.NODE_ENV === "test"
  );
}
