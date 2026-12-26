/**
 * Quiet, synthesised room tone: a low wind and the crackle of a fire. No files,
 * no music, silent until the player raises the ambience slider and has made a
 * gesture. Separate from the six approved game sounds.
 */
import { readSettings } from "./settings";

export class Ambience {
  private context: AudioContext | null = null;
  private gain: GainNode | null = null;
  private crackle: ReturnType<typeof setInterval> | null = null;
  private noise: AudioBuffer | null = null;

  constructor() {
    window.addEventListener("pointerdown", this.sync, true);
    window.addEventListener("keydown", this.sync, true);
    document.addEventListener("visibilitychange", this.sync);
  }

  /** Call after any settings change. */
  sync = () => {
    const { ambience, master } = readSettings();
    const level = ambience * master * 0.22;
    if (level <= 0 || document.hidden) {
      void this.context?.suspend().catch(() => {});
      return;
    }
    try {
      if (!this.context) this.start();
      void this.context!.resume().catch(() => {});
      this.gain!.gain.value = level;
    } catch {
      /* no audio: the game is unaffected */
    }
  };

  private start() {
    const context = new AudioContext();
    this.context = context;
    this.gain = context.createGain();
    this.gain.connect(context.destination);
    const noise = context.createBuffer(1, context.sampleRate * 3, context.sampleRate);
    const data = noise.getChannelData(0);
    let brown = 0;
    for (let i = 0; i < data.length; i++) {
      brown = (brown + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      data[i] = brown * 3;
    }
    this.noise = noise;
    const wind = context.createBufferSource();
    wind.buffer = noise;
    wind.loop = true;
    const filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 340;
    wind.connect(filter).connect(this.gain);
    wind.start();
    this.crackle = setInterval(() => {
      if (context.state !== "running" || Math.random() > 0.4) return;
      const pop = context.createBufferSource();
      pop.buffer = this.noise;
      const high = context.createBiquadFilter();
      high.type = "bandpass";
      high.frequency.value = 1200 + Math.random() * 2400;
      const env = context.createGain();
      const now = context.currentTime;
      env.gain.setValueAtTime(0.5 + Math.random(), now);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      pop.connect(high).connect(env).connect(this.gain!);
      pop.start(now, Math.random() * 2, 0.06);
    }, 160);
  }

  dispose() {
    window.removeEventListener("pointerdown", this.sync, true);
    window.removeEventListener("keydown", this.sync, true);
    document.removeEventListener("visibilitychange", this.sync);
    if (this.crackle) clearInterval(this.crackle);
    void this.context?.close().catch(() => {});
    this.context = null;
  }
}
