"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { confirmedSound } from "@/lib/game-feedback";
import { Ambience } from "@/lib/ambience";
import { contactDelayMs } from "@/lib/motion";
import { DEFAULT_SOUND, readSoundPreferences, RoomAudio, saveSoundPreferences, type SoundPreferences } from "@/lib/room-audio";
import { isCalm, readSettings, useSettings } from "@/lib/settings";
import type { GameSnapshot } from "@/lib/protocol";

let cached: SoundPreferences | null = null;
const listeners = new Set<() => void>();
const read = () => (cached ??= readSoundPreferences());

export function setSoundPreferences(next: SoundPreferences) {
  cached = next;
  saveSoundPreferences(next);
  listeners.forEach((l) => l());
}

export function useSoundPreferences(): SoundPreferences {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    read,
    () => DEFAULT_SOUND,
  );
}

export function useAmbience() {
  const settings = useSettings();
  const ambience = useRef<Ambience | null>(null);
  useEffect(() => {
    const player = new Ambience();
    ambience.current = player;
    return () => player.dispose();
  }, []);
  useEffect(() => {
    ambience.current?.sync();
  }, [settings.ambience, settings.master]);
}

/**
 * One confirmed sound per transition, through the approved priority rules, timed
 * to the moment the piece lands. `key` identifies the game.
 */
export function useGameSounds() {
  const preferences = useSoundPreferences();
  const settings = useSettings();
  const audio = useRef<RoomAudio | null>(null);
  useEffect(() => {
    const player = new RoomAudio();
    audio.current = player;
    return () => {
      audio.current = null;
      player.dispose();
    };
  }, []);
  useEffect(() => {
    audio.current?.setPreferences(preferences);
    audio.current?.refresh();
  }, [preferences, settings.master]);

  return useCallback((previous: GameSnapshot | null, next: GameSnapshot, fresh = false) => {
    const sound = confirmedSound(previous, next, fresh);
    if (!sound) return;
    const moved = previous && next.moves.length === previous.moves.length + 1;
    const current = readSettings();
    const delay = moved && !document.hidden ? contactDelayMs(next.moves.at(-1)!, current.speed, isCalm(current)) : 0;
    audio.current?.play(sound, delay);
  }, []);
}
