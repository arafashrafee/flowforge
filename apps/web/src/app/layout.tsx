import type { Metadata } from "next";
import type { PropsWithChildren } from "react";
import { Geist, Geist_Mono } from "next/font/google";
import { ThemeProvider } from "@/components/theme-provider";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    default: "FlowForge",
    template: "%s · FlowForge",
  },
  description:
    "FlowForge — premium workflow automation. Preview interface (Phase 0.4A).",
};

export default function RootLayout({ children }: PropsWithChildren) {
  return (
    <html
      lang="en"
      // next-themes flips the color-scheme class before hydration
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <ThemeProvider>
          {/* Keyboard users can skip the shell straight to content */}
          <a
            href="#main-content"
            className={cnSkip()}
          >
            Skip to content
          </a>
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}

/** Kept out of the element above for readability; static utility string. */
function cnSkip(): string {
  return [
    "sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50",
    "focus:rounded-lg focus:bg-primary focus:px-3 focus:py-2",
    "focus:text-xs focus:font-medium focus:text-primary-foreground",
  ].join(" ");
}
