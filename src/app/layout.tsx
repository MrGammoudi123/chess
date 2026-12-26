import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource/im-fell-french-canon/400.css";
import "@fontsource/im-fell-dw-pica/400.css";
import "@fontsource/im-fell-dw-pica/400-italic.css";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Chess: The Midnight Library", template: "%s · The Midnight Library" },
  description:
    "A moonlit castle library, a chess puzzle one move from the end, and a private game for two. Drag the white queen to h7, or invite a friend to a full match.",
};

export const viewport: Viewport = { viewportFit: "cover", interactiveWidget: "resizes-content", themeColor: "#04060b" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-night text-moon antialiased">{children}</body>
    </html>
  );
}
