import type { Metadata } from "next";
import MatchShell from "@/components/MatchShell";

export const metadata: Metadata = { title: "Play Game" };

export default function Page() {
  return <MatchShell mode="local" />;
}
