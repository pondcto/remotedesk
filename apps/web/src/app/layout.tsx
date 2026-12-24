import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { FeedbackProvider } from "@/components/ui";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://remotemorrow.com"),
  title: { default: "RemoteMorrow - access your computers from anywhere", template: "%s - RemoteMorrow" },
  description: "Sign in from any browser and take full control of your own Windows, macOS and Linux computers over an end-to-end encrypted connection.",
  icons: { icon: "/logo.svg", apple: "/apple-touch-icon.png" },
  openGraph: { siteName: "RemoteMorrow", type: "website", url: "/" },
};
export const viewport: Viewport = { themeColor: "#0f1629", colorScheme: "dark" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  await connection(); // Rendered per request, so scripts can carry the request's nonce.
  return <html lang="en"><body><FeedbackProvider>{children}</FeedbackProvider></body></html>;
}
