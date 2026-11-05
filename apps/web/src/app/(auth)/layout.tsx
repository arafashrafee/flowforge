import type { PropsWithChildren } from "react";

/**
 * Auth chrome for the `(auth)` route group: a centered card on a quiet
 * background. The dashboard shell is deliberately NOT shared with these
 * screens — anonymous flows never render account-aware UI. The root layout
 * still supplies `<html>`, the theme provider and the skip link.
 */
export default function AuthLayout({ children }: PropsWithChildren) {
  return (
    <div className="flex min-h-dvh flex-1 flex-col bg-muted/40">
      <main
        id="main-content"
        className="flex flex-1 items-center justify-center px-4 py-16 sm:px-6"
      >
        {children}
      </main>
      <footer className="px-4 pb-6 text-center">
        <p className="mx-auto max-w-md text-[11px] leading-relaxed text-muted-foreground">
          FlowForge · Phase 1A — email + password sign-in. Verified email,
          password reset and abuse-protection tooling are planned for later
          phases.
        </p>
      </footer>
    </div>
  );
}
