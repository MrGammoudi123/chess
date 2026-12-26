"use client";

import { useEffect, useRef } from "react";
import { updateSettings, useSettings, type Settings } from "@/lib/settings";
import { setSoundPreferences, useSoundPreferences } from "./useSound";

function Slider({ label, value, onChange }: { label: string; value: number; onChange(v: number): void }) {
  return (
    <label className="row">
      <span>{label}</span>
      <input type="range" min={0} max={100} step={5} value={Math.round(value * 100)} onChange={(e) => onChange(Number(e.target.value) / 100)} aria-label={label} />
    </label>
  );
}

function Toggle({ label, field }: { label: string; field: "lowPower" | "coordinates" | "markers" | "cinematics" | "chatMuted" | "highContrast" | "rotateLocal" }) {
  const settings = useSettings();
  return (
    <label className="row">
      <span>{label}</span>
      <input type="checkbox" checked={settings[field]} onChange={(e) => updateSettings({ [field]: e.target.checked })} />
    </label>
  );
}

function Select<K extends "quality" | "motion" | "camera" | "speed">({ label, field, options }: { label: string; field: K; options: [Settings[K], string][] }) {
  const settings = useSettings();
  return (
    <label className="row">
      <span>{label}</span>
      <select value={settings[field]} onChange={(e) => updateSettings({ [field]: e.target.value } as Partial<Settings>)}>
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A native modal dialog: focus is trapped and Escape closes it. */
export default function SettingsDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const settings = useSettings();
  const sound = useSoundPreferences();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog ref={ref} onClose={onClose} className="manuscript" aria-labelledby="settings-title" data-testid="settings-dialog">
      <header>
        <h2 id="settings-title">Settings</h2>
        <button type="button" onClick={onClose} data-testid="settings-close">
          Close
        </button>
      </header>
      <fieldset>
        <legend>Sound</legend>
        <label className="row">
          <span>Mute game sounds</span>
          <input type="checkbox" checked={sound.muted} onChange={(e) => setSoundPreferences({ ...sound, muted: e.target.checked })} />
        </label>
        <Slider label="Master volume" value={settings.master} onChange={(master) => updateSettings({ master })} />
        <Slider label="Gameplay volume" value={sound.volume} onChange={(volume) => setSoundPreferences({ ...sound, volume })} />
        <Slider label="Ambience (fire and wind)" value={settings.ambience} onChange={(ambience) => updateSettings({ ambience })} />
      </fieldset>
      <fieldset>
        <legend>Picture</legend>
        <Select label="Graphics" field="quality" options={[["auto", "Automatic"], ["low", "Low"], ["medium", "Medium"], ["high", "High"], ["ultra", "Ultra"]]} />
        <Toggle label="Battery saver (30 fps)" field="lowPower" />
        <Select label="Motion" field="motion" options={[["system", "Follow device"], ["reduced", "Reduced"], ["full", "Full"]]} />
        <Select label="Animation speed" field="speed" options={[["slow", "Unhurried"], ["normal", "Normal"], ["fast", "Brisk"]]} />
        <Toggle label="Cinematic endings" field="cinematics" />
        <Select label="Opening camera" field="camera" options={[["library", "Library"], ["board", "Top-down"], ["player", "Player's seat"]]} />
      </fieldset>
      <fieldset>
        <legend>Play</legend>
        <Toggle label="Board coordinates" field="coordinates" />
        <Toggle label="Legal move markers" field="markers" />
        <Toggle label="Turn board in local games" field="rotateLocal" />
        <Toggle label="Mute chat notices" field="chatMuted" />
        <Toggle label="High contrast" field="highContrast" />
        <button
          type="button"
          onClick={() => {
            if (document.fullscreenElement) void document.exitFullscreen();
            else void document.documentElement.requestFullscreen?.().catch(() => {});
          }}
        >
          Toggle full screen
        </button>
      </fieldset>
    </dialog>
  );
}
