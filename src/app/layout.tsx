import type { Metadata, Viewport } from "next";
import { Geist } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Dementa OS",
  description: "A complete computer desktop that runs in your browser.",
  icons: { icon: "/icon.svg" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Docs and Sheets have their own zoom. Without this, phones zoom the whole OS in whenever a small
  // box (the Name Box, the font size) is tapped, and leave it zoomed.
  maximumScale: 1,
  // The on-screen keyboard shrinks the OS instead of covering the line being typed.
  interactiveWidget: "resizes-content",
  themeColor: "#000000",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className={`${geistSans.variable} antialiased`}>{children}</body>
    </html>
  );
}
