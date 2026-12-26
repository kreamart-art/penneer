// Pen Neer — audio. Two channels with independent volume + mute (persisted):
//   - sfx   : short effects. Plays the studio mp3 in /public/sfx when present,
//             otherwise a synthesized Web Audio fallback so nothing is silent.
//   - music : the KREAM background beat (looped HTMLAudio), heard after the
//             intro until a game starts.
// Each channel has its own mute so you can kill the music everywhere while the
// effects (intro sting, results/win jingle) keep playing.

const K_SFX = "penneer.vol.sfx";
const K_MUSIC = "penneer.vol.music";
const K_MUSIC_MUTE = "penneer.mute.music";
const K_SFX_MUTE = "penneer.mute.sfx";
const K_LEGACY_MUTE = "penneer.muted"; // old single master-mute flag
const K_LEGACY = "penneer.sound"; // oldest single on/off flag

function loadVol(key: string, def: number): number {
  try {
    const v = localStorage.getItem(key);
    if (v === null) return def;
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : def;
  } catch {
    return def;
  }
}

function loadBool(key: string, def: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? def : v === "1";
  } catch {
    return def;
  }
}

// Migrate the oldest boolean: if the user had all sound off, keep sfx off.
const legacyOff = (() => {
  try {
    return localStorage.getItem(K_LEGACY) === "0";
  } catch {
    return false;
  }
})();
// Migrate the v1.8 master mute into both channel mutes.
const legacyMasterMuted = loadBool(K_LEGACY_MUTE, false);

let sfxVol = loadVol(K_SFX, legacyOff ? 0 : 0.8);
let musicVol = loadVol(K_MUSIC, legacyOff ? 0 : 0.5);
let musicMuted = loadBool(K_MUSIC_MUTE, legacyMasterMuted);
let sfxMuted = loadBool(K_SFX_MUTE, legacyMasterMuted);

const save = (key: string, v: number | string) => {
  try {
    localStorage.setItem(key, String(v));
  } catch {
    /* ignore */
  }
};

// ---- Web Audio (sfx) --------------------------------------------------------

let ctx: AudioContext | null = null;
let sfxGain: GainNode | null = null;
let keepAlive: AudioBufferSourceNode | null = null;

function startKeepAlive() {
  // A silent looping source keeps the audio graph active, so iOS does not
  // suspend the context when the background music (HTMLAudio) pauses at game
  // start — which was silencing all in-game sfx until you returned to the lobby.
  if (!ctx || keepAlive) return;
  try {
    const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    keepAlive = ctx.createBufferSource();
    keepAlive.buffer = buf;
    keepAlive.loop = true;
    keepAlive.connect(ctx.destination);
    keepAlive.start();
  } catch {
    /* ignore */
  }
}

function ensureCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    sfxGain = ctx.createGain();
    sfxGain.gain.value = sfxMuted ? 0 : sfxVol;
    sfxGain.connect(ctx.destination);
    startKeepAlive();
    // De sfx (2,5MB samen) hoeven de eerste seconden niet voor de voeten te
    // lopen: decodeer ze pas als de boel op adem is. BEHALVE de typemachine:
    // die klinkt METEEN in de intro, en de synth-terugval klinkt anders dan de
    // echte aanslag. Wie de eerste drie tikken synth hoort en daarna het
    // sample, hoort de wissel. Dus die twee eerst, de rest na de adempauze.
    void Promise.all([decodeOne("twKey", FILES.twKey), decodeOne("twBell", FILES.twBell)]);
    setTimeout(() => { void decodeAll(); }, 2500);
    // Re-resume whenever the page comes back to the foreground (iOS suspends).
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
    });
  }
  if (ctx.state === "suspended") ctx.resume();
  return ctx;
}

function applySfxGain() {
  if (sfxGain) sfxGain.gain.value = sfxMuted ? 0 : sfxVol;
}

// Decoded studio samples, keyed by effect name. undefined = not tried,
// null = failed (use synth fallback), AudioBuffer = ready.
const FILES: Record<string, string> = {
  // One click cut from the roulette sample; the reel plays it per letter, so it
  // ticks for exactly as long as the reel actually spins.
  spinTick: "spin-tick",
  chat: "message",
  approve: "approve",
  reject: "reject",
  dubbel: "dubbel",
  friend: "friend",
  gameStart: "game-start",
  playerJoin: "player-join",
  intro: "intro",
  tick: "tick", // the full 10s countdown — played ONCE when 10s remain
  win: "win",
  penNeer: "pen-neer",
  ready: "ready",
  badge: "badge",
  invite: "invite",
  error: "error",
  uiTap: "ui-tap",
  // Artnomad typewriter intro (same files as Kings/Ezelen): a key-strike per
  // typed character and a carriage bell at the end of the line.
  twKey: "tw-key",
  twBell: "tw-bell",
  // Kleurenklem. Goed en fout zijn kort genoeg om elkaar niet in de weg te
  // zitten bij zeven tienden seconde per opgave; de riser hoort bij het
  // dichtlopen van de klem en speelt alleen als het venster lang genoeg is.
  klemGoed: "klem-goed",
  klemFout: "klem-fout",
  klemRiser: "klem-riser",
  reeks: "reeks",
  // Belonen.
  munten: "munten",
  kist: "kist",
  levelUp: "level-up",
  rangUp: "rang-up",
  woosh: "woosh",
};
const buffers: Record<string, AudioBuffer | null | undefined> = {};

async function decodeOne(name: string, file: string) {
  // Al gedecodeerd (de typemachine gaat voor de rest uit): niet nog een keer.
  if (buffers[name] !== undefined) return;
  if (!ctx) return;
  try {
    const res = await fetch(`/sfx/${file}.mp3`);
    if (!res.ok) throw new Error("404");
    const buf = await res.arrayBuffer();
    buffers[name] = await ctx.decodeAudioData(buf);
  } catch {
    buffers[name] = null; // fall back to synth
  }
}

let decoded = false;
async function decodeAll() {
  if (decoded) return;
  decoded = true;
  // Een voor een en niet alles tegelijk: dertig bestanden ineens ophalen en
  // uitpakken laat een trage telefoon haperen net als het hoofdscherm opbouwt.
  for (const [name, file] of Object.entries(FILES)) await decodeOne(name, file);
}

function playBuffer(name: string): boolean {
  const buf = buffers[name];
  if (!buf || !ctx || !sfxGain) return false;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(sfxGain);
  src.start();
  return true;
}

function tone(freq: number, start: number, dur: number, type: OscillatorType = "sine", peak = 0.18) {
  if (!ctx || !sfxGain) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, ctx.currentTime + start);
  gain.gain.setValueAtTime(0.0001, ctx.currentTime + start);
  gain.gain.exponentialRampToValueAtTime(peak, ctx.currentTime + start + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + dur);
  osc.connect(gain).connect(sfxGain);
  osc.start(ctx.currentTime + start);
  osc.stop(ctx.currentTime + start + dur + 0.02);
}

function sweep(from: number, to: number, start: number, dur: number, type: OscillatorType = "sawtooth", peak = 0.16) {
  if (!ctx || !sfxGain) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, ctx.currentTime + start);
  osc.frequency.exponentialRampToValueAtTime(to, ctx.currentTime + start + dur);
  gain.gain.setValueAtTime(0.0001, ctx.currentTime + start);
  gain.gain.exponentialRampToValueAtTime(peak, ctx.currentTime + start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + dur);
  osc.connect(gain).connect(sfxGain);
  osc.start(ctx.currentTime + start);
  osc.stop(ctx.currentTime + start + dur + 0.02);
}

// Play a named effect: studio sample if decoded, else the synth fallback.
function sfx(name: string, fallback: () => void) {
  if (sfxMuted || sfxVol <= 0) return;
  const c = ensureCtx();
  if (!c) return;
  const play = () => {
    if (buffers[name]) playBuffer(name);
    else fallback();
  };
  // resume() is async: playing while still suspended is silent (the in-game
  // dropout), so wait for the context to actually run before playing.
  if (c.state === "suspended") {
    c.resume().then(play).catch(() => {});
  } else {
    play();
  }
}

// ---- Music (HTMLAudio loop) -------------------------------------------------

let musicEl: HTMLAudioElement | null = null;
let musicWanted = false;
let gesturePrimed = false;
let priming = false; // the element is playing silence.mp3 inside the gesture
let musicHoldUntil = 0; // don't start the beat until the intro sting is done

function nowSec(): number {
  return (typeof performance !== "undefined" ? performance.now() : 0) / 1000;
}

function ensureMusicEl(): HTMLAudioElement | null {
  if (typeof window === "undefined") return null;
  if (!musicEl) {
    musicEl = new Audio("/music/daftneo.mp3");
    musicEl.loop = true;
    // "none": de 5MB-track streamt zodra hij ECHT speelt, in plaats van dat de
    // browser hem meteen volledig binnentrekt terwijl de pagina nog laadt.
    musicEl.preload = "none";
  }
  musicEl.volume = musicMuted ? 0 : musicVol;
  // Belt and braces: a muted channel also mutes the ELEMENT, so even a stray
  // play() that slips past the pause logic stays silent.
  musicEl.muted = musicMuted;
  return musicEl;
}

function applyMusic() {
  if (priming) return; // silence.mp3 is in the element; primeMusic re-calls us
  const el = ensureMusicEl();
  if (!el) return;
  el.volume = musicMuted ? 0 : musicVol;
  el.muted = musicMuted;
  const shouldPlay = musicWanted && !musicMuted && musicVol > 0;
  if (shouldPlay) {
    const wait = musicHoldUntil - nowSec();
    if (wait > 0.05) {
      // The intro sting is still playing; hold the beat until it finishes.
      el.pause();
      window.setTimeout(() => {
        if (musicWanted && !musicMuted && musicVol > 0) applyMusic();
      }, wait * 1000);
      return;
    }
    el.play().catch(() => {
      // Autoplay blocked (returning user, no gesture yet): retry on first tap.
      if (!gesturePrimed) {
        gesturePrimed = true;
        const retry = () => {
          window.removeEventListener("pointerdown", retry);
          if (musicWanted && !musicMuted && musicVol > 0) el.play().catch(() => {});
        };
        window.addEventListener("pointerdown", retry, { once: true });
      }
    });
  } else {
    el.pause();
  }
}

// ---- public API -------------------------------------------------------------

export const sound = {
  sfxVolume: () => sfxVol,
  musicVolume: () => musicVol,
  isMusicMuted: () => musicMuted,
  isSfxMuted: () => sfxMuted,

  setSfxVolume(v: number) {
    sfxVol = Math.min(1, Math.max(0, v));
    save(K_SFX, sfxVol);
    if (sfxVol > 0 && sfxMuted) this.setSfxMuted(false);
    ensureCtx();
    applySfxGain();
  },
  setMusicVolume(v: number) {
    musicVol = Math.min(1, Math.max(0, v));
    save(K_MUSIC, musicVol);
    if (musicVol > 0 && musicMuted) this.setMusicMuted(false);
    applyMusic();
  },
  setMusicMuted(v: boolean) {
    musicMuted = v;
    save(K_MUSIC_MUTE, v ? "1" : "0");
    applyMusic();
  },
  toggleMusicMuted() {
    this.setMusicMuted(!musicMuted);
  },
  setSfxMuted(v: boolean) {
    sfxMuted = v;
    save(K_SFX_MUTE, v ? "1" : "0");
    ensureCtx();
    applySfxGain();
  },
  toggleSfxMuted() {
    this.setSfxMuted(!sfxMuted);
  },

  // Subtle haptic feedback on important taps/moments. No-op when sfx is muted
  // or the device has no vibration motor (desktop). Keep patterns short.
  haptic(pattern: number | number[] = 12) {
    if (sfxMuted) return;
    try {
      (navigator as Navigator & { vibrate?: (p: number | number[]) => boolean }).vibrate?.(pattern);
    } catch {
      /* vibration unsupported */
    }
  },

  // Call inside a user gesture (intro tap, create/join) to unlock audio on iOS.
  unlock: () => {
    ensureCtx();
    if (musicWanted) applyMusic();
  },

  // Bless the music element within a user gesture (the intro tap) so the loop
  // can start programmatically later, even on iOS. Plays an actually-silent
  // FILE (silence.mp3): iOS ignores muted/volume on audio elements, so priming
  // with the real track leaked audibly into the intro. A silent file cannot.
  primeMusic: () => {
    const el = ensureMusicEl();
    if (!el) return;
    priming = true;
    try {
      el.src = "/music/silence.mp3";
      el.loop = false;
      const done = () => {
        el.pause();
        el.src = "/music/daftneo.mp3";
        el.loop = true;
        el.load();
        el.volume = musicMuted ? 0 : musicVol;
        el.muted = musicMuted;
        priming = false;
        if (musicWanted) applyMusic();
      };
      el.play().then(done).catch(done);
    } catch {
      priming = false;
    }
  },

  // Background music on/off (App drives this from the current screen/phase).
  musicActive(on: boolean) {
    musicWanted = on;
    applyMusic();
  },

  // ---- effects (studio sample or synth fallback) ----
  buzz: () => sfx("buzz", () => sweep(220, 90, 0, 0.18, "square", 0.2)),
  chat: () => sfx("chat", () => {
    tone(740, 0, 0.08, "sine", 0.12);
    tone(1040, 0.06, 0.12, "sine", 0.11);
  }),
  approve: () => sfx("approve", () => {
    tone(660, 0, 0.09, "triangle", 0.16);
    tone(990, 0.07, 0.14, "triangle", 0.15);
  }),
  reject: () => sfx("reject", () => sweep(300, 150, 0, 0.18, "sawtooth", 0.16)),
  dubbel: () => sfx("dubbel", () => {
    tone(784, 0, 0.1, "triangle", 0.15);
    tone(784, 0.14, 0.1, "triangle", 0.15);
  }),
  friend: () => sfx("friend", () => {
    [523, 659, 784].forEach((f, i) => tone(f, i * 0.07, 0.22, "triangle", 0.14));
  }),
  gameStart: () => sfx("gameStart", () => sweep(200, 700, 0, 0.5, "sawtooth", 0.14)),
  playerJoin: () => sfx("playerJoin", () => {
    tone(523, 0, 0.09, "triangle", 0.14);
    tone(784, 0.08, 0.13, "triangle", 0.14);
  }),

  spinTick: () => sfx("spinTick", () => tone(880, 0, 0.03, "square", 0.06)),
  penNeer: () => sfx("penNeer", () => sweep(320, 110, 0, 0.22, "square", 0.22)),
  ready: () => sfx("ready", () => tone(880, 0, 0.08, "triangle", 0.12)),
  badge: () => sfx("badge", () => [784, 1046, 1318].forEach((f, i) => tone(f, i * 0.08, 0.24, "triangle", 0.15))),
  invite: () => sfx("invite", () => {
    tone(660, 0, 0.12, "triangle", 0.14);
    tone(880, 0.12, 0.16, "triangle", 0.14);
  }),
  error: () => sfx("error", () => sweep(220, 110, 0, 0.2, "sawtooth", 0.16)),
  uiTap: () => sfx("uiTap", () => tone(1000, 0, 0.025, "square", 0.05)),
  klemGoed: () => sfx("klemGoed", () => tone(1046, 0, 0.09, "triangle", 0.14)),
  klemFout: () => sfx("klemFout", () => sweep(300, 140, 0, 0.16, "sawtooth", 0.14)),
  klemRiser: () => sfx("klemRiser", () => sweep(220, 560, 0, 0.5, "sawtooth", 0.08)),
  reeks: () => sfx("reeks", () => [784, 988, 1318].forEach((f, i) => tone(f, i * 0.06, 0.18, "triangle", 0.14))),
  munten: () => sfx("munten", () => [1318, 1568, 1975].forEach((f, i) => tone(f, i * 0.05, 0.2, "triangle", 0.13))),
  kist: () => sfx("kist", () => sweep(200, 1200, 0, 0.6, "triangle", 0.14)),
  levelUp: () => sfx("levelUp", () => [523, 784, 1046].forEach((f, i) => tone(f, i * 0.09, 0.28, "triangle", 0.16))),
  rangUp: () => sfx("rangUp", () => [392, 523, 784, 1046].forEach((f, i) => tone(f, i * 0.1, 0.34, "triangle", 0.17))),
  woosh: () => sfx("woosh", () => sweep(900, 300, 0, 0.14, "sine", 0.1)),
  twKey: () => sfx("twKey", () => tone(1400, 0, 0.02, "square", 0.07)),
  twBell: () => sfx("twBell", () => tone(1568, 0, 0.35, "triangle", 0.14)),
  tick: () => sfx("tick", () => tone(1200, 0, 0.05, "square", 0.08)),
  win: () => sfx("win", () => {
    [523, 659, 784, 1046].forEach((f, i) => tone(f, i * 0.1, 0.3, "triangle", 0.18));
    sweep(300, 900, 0.05, 0.5, "sawtooth", 0.1);
  }),
  // Short arcade effect on the intro tap (SFX channel — this is an effect,
  // not music, so it may play while the music is muted).
  introFx: () => sfx("introFx", () => {
    sweep(120, 520, 0, 0.6, "sawtooth", 0.12);
    [392, 523, 659].forEach((f, i) => tone(f, 0.25 + i * 0.08, 0.4, "triangle", 0.14));
  }),

  // The musical intro sting (intro.mp3) leads into the track, so it belongs to
  // the MUSIC channel and only plays when the MAIN PAGE appears — never during
  // the intro screen. The track follows when the sting ends (musicHoldUntil).
  intro: () => {
    if (musicMuted || musicVol <= 0) return;
    if (!ensureCtx() || !ctx) return;
    if (buffers.intro) {
      const src = ctx.createBufferSource();
      const g = ctx.createGain();
      g.gain.value = musicVol;
      src.buffer = buffers.intro;
      src.connect(g).connect(ctx.destination);
      src.start();
      musicHoldUntil = nowSec() + Math.max(0, buffers.intro.duration - 0.8);
    } else {
      // Studio file not decoded yet (first load): brief synth sting.
      sweep(120, 520, 0, 0.6, "sawtooth", 0.12);
      [392, 523, 659].forEach((f, i) => tone(f, 0.25 + i * 0.08, 0.4, "triangle", 0.14));
      musicHoldUntil = nowSec() + 0.1;
    }
  },

  // synth-only (no studio file yet)
  lock: () => sfx("lock", () => {
    tone(660, 0, 0.12, "triangle", 0.2);
    tone(990, 0.06, 0.18, "triangle", 0.18);
  }),
  results: () => sfx("results", () => {
    [523, 659, 784].forEach((f, i) => tone(f, i * 0.08, 0.2, "triangle", 0.16));
  }),
};
