import { SOUND_NAMES, type SoundName } from "./game-feedback";
import { readSettings } from "./settings";

export interface SoundPreferences { muted: boolean; volume: number }
export const DEFAULT_SOUND: SoundPreferences = { muted: false, volume: 0.65 };
const STORAGE_KEY = "chess:room:sound";
export function readSoundPreferences(): SoundPreferences {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return { muted: raw.muted === true, volume: typeof raw.volume === "number" && Number.isFinite(raw.volume) ? Math.max(0, Math.min(1, raw.volume)) : DEFAULT_SOUND.volume };
  } catch { return DEFAULT_SOUND; }
}
export function saveSoundPreferences(preferences: SoundPreferences) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences)); } catch { /* private mode */ }
}

/** A room-scoped Web Audio player. One source at a time; never queue a backlog. */
export class RoomAudio {
  private context: AudioContext | null = null;
  private gain: GainNode | null = null;
  private buffers = new Map<SoundName, Promise<AudioBuffer>>();
  private files = new Map<SoundName, Promise<ArrayBuffer>>();
  private source: AudioBufferSourceNode | null = null;
  private pending: { name: SoundName; at: number } | null = null;
  private generation = 0;
  private closed = false;
  private settings = readSoundPreferences();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    for (const name of SOUND_NAMES) {
      const file = fetch(`/sounds/${name}.mp3`).then(response => {
        if (!response.ok) throw new Error("Sound unavailable");
        return response.arrayBuffer();
      });
      // Preload failures must not produce unhandled rejections.
      void file.catch(() => {});
      this.files.set(name, file);
    }
    window.addEventListener("pointerdown", this.unlock, { passive: true, capture: true });
    window.addEventListener("pointerup", this.unlock, { passive: true, capture: true });
    window.addEventListener("touchend", this.unlock, { passive: true, capture: true });
    window.addEventListener("keydown", this.unlock, true);
  }

  unlock = () => {
    if (this.closed) return;
    try {
      if (!this.context) {
        const AudioCtor = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtor) return;
        this.context = new AudioCtor();
        this.gain = this.context.createGain();
        this.gain.connect(this.context.destination);
        this.updateGain();
        const context = this.context;
        for (const [name, file] of this.files) {
          const buffer = file.then(bytes => context.decodeAudioData(bytes.slice(0)));
          void buffer.catch(() => {});
          this.buffers.set(name, buffer);
        }
      }
      void this.context.resume().then(() => {
        const pending = this.pending;
        this.pending = null;
        if (pending && Date.now() - pending.at < (pending.name === "game-begins" ? 15000 : 3000)) this.play(pending.name);
      }).catch(() => {});
    } catch { /* audio unavailable; chess still works */ }
  };

  setPreferences(preferences: SoundPreferences) {
    this.settings = preferences;
    this.updateGain();
    if (preferences.muted || preferences.volume === 0) {
      this.pending = null;
      this.cancelDelayed();
      this.generation++;
      this.stop();
    }
  }

  private updateGain() {
    if (this.gain) this.gain.gain.value = this.settings.muted ? 0 : this.settings.volume * readSettings().master;
  }

  /** Re-reads the master volume after a settings change. */
  refresh() {
    this.updateGain();
  }

  private cancelDelayed() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private stop() {
    try { this.source?.stop(); } catch { /* already ended */ }
    this.source = null;
  }

  /**
   * Plays a confirmed event, optionally at the moment the piece touches down.
   * A newer event replaces one still waiting, so sounds never queue up.
   */
  play(name: SoundName, delayMs = 0) {
    this.cancelDelayed();
    if (this.closed || this.settings.muted || this.settings.volume === 0) return;
    if (delayMs > 0) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.play(name);
      }, delayMs);
      return;
    }
    if (!this.context || this.context.state !== "running") {
      this.pending = { name, at: Date.now() };
      return;
    }
    const generation = ++this.generation;
    const context = this.context;
    void this.buffers.get(name)?.then(buffer => {
      if (this.closed || generation !== this.generation || context.state !== "running" || !this.gain) return;
      this.stop();
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.gain);
      source.onended = () => { if (this.source === source) this.source = null; source.disconnect(); };
      this.source = source;
      source.start();
    }).catch(() => {});
  }

  dispose() {
    this.closed = true;
    this.pending = null;
    this.cancelDelayed();
    this.stop();
    window.removeEventListener("pointerdown", this.unlock, true);
    window.removeEventListener("pointerup", this.unlock, true);
    window.removeEventListener("touchend", this.unlock, true);
    window.removeEventListener("keydown", this.unlock, true);
    void this.context?.close().catch(() => {});
  }
}
