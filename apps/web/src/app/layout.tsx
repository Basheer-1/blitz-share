import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Blitz Share — Private peer-to-peer transfers",
  description: "Share files directly between devices. No central file storage.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
