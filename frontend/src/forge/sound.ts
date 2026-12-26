/** The forge's sounds, synthesised on the spot. Nothing plays until the user turns sound on. */
export class ForgeSound {
  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  private hiss: AudioBuffer | null = null;
  private fire: AudioBufferSourceNode | null = null;

  /** Returns false where the browser has no Web Audio. Call from a click: browsers block sound otherwise. */
  on(): boolean {
    if (typeof AudioContext === "undefined") return false;
    if (!this.ctx) {
      const ctx = new AudioContext();
      const squash = ctx.createDynamicsCompressor();
      this.out = ctx.createGain();
      this.out.gain.value = 0.5;
      this.out.connect(squash).connect(ctx.destination);
      const noise = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      this.hiss = noise;
      this.ctx = ctx;
    }
    void this.ctx.resume();
    this.startFire();
    return true;
  }

  off() {
    this.fire?.stop();
    this.fire = null;
    void this.ctx?.suspend();
  }

  dispose() {
    this.fire = null;
    void this.ctx?.close();
    this.ctx = null;
  }

  private noise(at: number, seconds: number, type: BiquadFilterType, freq: number, level: number, attack = 0.002) {
    const { ctx, out, hiss } = this;
    if (!ctx || !out || !hiss) return;
    const src = ctx.createBufferSource();
    src.buffer = hiss;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, at);
    f.frequency.exponentialRampToValueAtTime(freq * 0.4, at + seconds);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(level, at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    src.connect(f).connect(g).connect(out);
    src.start(at, Math.random() * 2);
    src.stop(at + seconds + 0.05);
  }

  /** Hammer on hot steel on an anvil: a dull thump, a click, and the anvil's bell-like, out-of-tune ring. */
  strike(power: number) {
    const { ctx, out } = this;
    if (!ctx || !out || ctx.state !== "running") return;
    const at = ctx.currentTime;
    const detune = 0.985 + Math.random() * 0.03;
    [[523, 0.9, 0.16], [1187, 0.7, 0.2], [1874, 0.55, 0.15], [2731, 0.42, 0.11], [3967, 0.26, 0.07], [5310, 0.15, 0.04]].forEach(([freq, secs, level]) => {
      const o = ctx.createOscillator();
      o.frequency.value = freq * detune;
      const g = ctx.createGain();
      g.gain.setValueAtTime(level * power, at);
      g.gain.exponentialRampToValueAtTime(0.0001, at + secs * (0.5 + power * 0.7));
      o.connect(g).connect(out);
      o.start(at);
      o.stop(at + 1.5);
    });
    const thump = ctx.createOscillator();
    thump.frequency.setValueAtTime(150, at);
    thump.frequency.exponentialRampToValueAtTime(48, at + 0.12);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.7 * power, at);
    tg.gain.exponentialRampToValueAtTime(0.0001, at + 0.2);
    thump.connect(tg).connect(out);
    thump.start(at);
    thump.stop(at + 0.25);
    this.noise(at, 0.05, "highpass", 2500, 0.4 * power);
  }

  quench() {
    if (!this.ctx || this.ctx.state !== "running") return;
    this.noise(this.ctx.currentTime, 2.2, "bandpass", 5200, 0.3, 0.05);
  }

  /** A low roar with the odd crackle, on a loop. */
  private startFire() {
    const { ctx, out } = this;
    if (!ctx || !out || this.fire) return;
    const len = ctx.sampleRate * 6;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let low = 0, pop = 0;
    for (let i = 0; i < len; i++) {
      low = low * 0.985 + (Math.random() * 2 - 1) * 0.015;
      if (Math.random() < 5 / ctx.sampleRate) pop = 0.15 + Math.random() * 0.4;
      pop *= 0.994;
      d[i] = (low * 2.2 + (Math.random() * 2 - 1) * pop) * Math.min(1, i / 4000, (len - i) / 4000);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const g = ctx.createGain();
    g.gain.value = 0.22;
    src.connect(g).connect(out);
    src.start();
    this.fire = src;
  }
}
