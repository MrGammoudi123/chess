"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import LivingBackdrop from "./LivingBackdrop";
import SettingsDialog from "./SettingsDialog";
import { useAmbience } from "./useSound";
import { useSettings } from "@/lib/settings";
import type { Mood } from "@/scene/BoardScene";

const ITEMS: { href: string; title: string; note: string; mood: Mood }[] = [
  { href: "/local", title: "Play Game", note: "Two players at one table", mood: "local" },
  { href: "/computer", title: "Play vs Computer", note: "Six opponents, on your device", mood: "computer" },
  { href: "/play", title: "Play with a Friend", note: "A private room and a journal", mood: "friend" },
  { href: "/puzzle", title: "Queen to h7", note: "A memory left one move from the end", mood: "puzzle" },
];

export default function MenuScreen() {
  const [mood, setMood] = useState<Mood>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settings = useSettings();
  useAmbience();
  useEffect(() => {
    document.documentElement.classList.toggle("hc", settings.highContrast);
  }, [settings.highContrast]);

  const hover = (next: Mood) => ({
    onPointerEnter: () => setMood(next),
    onFocus: () => setMood(next),
    onPointerLeave: () => setMood(null),
    onBlur: () => setMood(null),
  });

  return (
    <main className="relative min-h-dvh overflow-hidden bg-night text-moon">
      <LivingBackdrop mood={settingsOpen ? "settings" : mood} />
      <div aria-hidden className="menu-shade pointer-events-none absolute inset-0" />
      <div className="relative z-10 flex min-h-dvh flex-col justify-end px-[max(1.25rem,6vw)] pt-6 pb-[max(1rem,4vh)] md:justify-center">
        <p className="font-pica text-base tracking-[0.18em] text-[#c8a66a] uppercase">Chess</p>
        <h1 className="font-canon text-[clamp(2.5rem,6vw,4.8rem)] leading-[0.95] text-[#e7d9bc]">
          The Midnight
          <br /> Library
        </h1>
        <nav aria-label="Main menu" className="mt-4 grid max-w-sm gap-0.5 md:mt-8">
          {ITEMS.map((item) => (
            <Link key={item.href} href={item.href} className="menu-item" data-testid={`menu-${item.href.slice(1)}`} {...hover(item.mood)}>
              <span>{item.title}</span>
              <small>{item.note}</small>
            </Link>
          ))}
          <button type="button" className="menu-item text-left" onClick={() => setSettingsOpen(true)} data-testid="open-settings">
            <span>Settings</span>
            <small>Sound, picture and comfort</small>
          </button>
        </nav>
      </div>
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </main>
  );
}
