import type { Metadata } from "next";
import MatchShell from "@/components/MatchShell";

export const metadata: Metadata = { title: "Play vs Computer" };

export default function Page() {
  return <MatchShell mode="computer" />;
}
