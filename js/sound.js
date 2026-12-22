// Todo el sonido del juego, creado por código: melodía, efectos, campanilla de las tiendas y animales.
(() => {
  const read = key => {
    try { return localStorage.getItem(key) !== "off"; } catch (error) { return true; }
  };
  const write = (key, on) => {
    try { localStorage.setItem(key, on ? "on" : "off"); } catch (error) { /* sin almacenamiento */ }
  };
  const SOUND_KEY = "granjita-sonido";
  const MUSIC_KEY = "granjita-musica";
  const MUSIC_LEVEL = 0.5;
  let soundOn = read(SOUND_KEY);
  let musicOn = read(MUSIC_KEY);
  let ctx = null;
  let effects = null;
  let music = null;
  let noiseBuffer = null;
  let place = null;

  /* ---------- Piezas básicas ---------- */

  function setup(context) {
    ctx = context;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -14;
    limiter.ratio.value = 6;
    limiter.connect(ctx.destination);
    effects = ctx.createGain();
    effects.connect(limiter);
    music = ctx.createGain();
    music.gain.value = 0;
    music.connect(limiter);
    noiseBuffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
  }

  // Volumen que sube en `attack` y se apaga hasta `end`.
  function envelope(at, attack, duration, level, output) {
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(level, at + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    gain.connect(output);
    return gain;
  }

  function tone(freq, at, duration, { wave = "sine", level = 0.06, attack = 0.004, output = effects, bend = 1 } = {}) {
    const osc = ctx.createOscillator();
    osc.type = wave;
    osc.frequency.setValueAtTime(freq, at);
    if (bend !== 1) osc.frequency.exponentialRampToValueAtTime(freq * bend, at + duration);
    osc.connect(envelope(at, attack, duration, level, output));
    osc.start(at);
    osc.stop(at + duration + 0.02);
    return osc;
  }

  function hiss(at, duration, freq, level, { q = 1, output = effects, type = "bandpass" } = {}) {
    const source = ctx.createBufferSource();
    source.buffer = noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    source.connect(filter);
    filter.connect(envelope(at, 0.003, duration, level, output));
    source.start(at, Math.random() * 0.5, duration + 0.05);
  }

  /* ---------- Efectos ---------- */

  function bell(at, freq, level) {
    // Los armónicos desiguales son los que hacen que suene a metal
    [[1, 1, 1.3], [2.76, 0.5, 0.7], [5.4, 0.26, 0.32], [8.9, 0.1, 0.14]].forEach(([ratio, share, length]) =>
      tone(freq * ratio, at, length, { level: level * share, attack: 0.002 }));
  }

  // Voz de animal: un zumbido que pasa por dos resonancias, como una garganta.
  function voice(at, { pitch, duration, formants, level, wobble = 0, wobbleRate = 7, breath = 0 }) {
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    pitch.forEach(([moment, freq], i) => {
      const time = at + moment * duration;
      if (i) osc.frequency.linearRampToValueAtTime(freq, time);
      else osc.frequency.setValueAtTime(freq, time);
    });
    const out = ctx.createGain();
    out.gain.setValueAtTime(0.0001, at);
    out.gain.linearRampToValueAtTime(level, at + duration * 0.14);
    out.gain.setValueAtTime(level, at + duration * 0.68);
    out.gain.linearRampToValueAtTime(0.0001, at + duration);
    let body = out;
    if (wobble) {
      // Balido: la voz tiembla en volumen y en tono
      const tremble = ctx.createGain();
      tremble.gain.value = 1 - wobble / 2;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = wobbleRate;
      const depth = ctx.createGain();
      depth.gain.value = wobble / 2;
      const vibrato = ctx.createGain();
      vibrato.gain.value = pitch[0][1] * 0.035;
      lfo.connect(depth);
      depth.connect(tremble.gain);
      lfo.connect(vibrato);
      vibrato.connect(osc.frequency);
      tremble.connect(out);
      body = tremble;
      lfo.start(at);
      lfo.stop(at + duration);
    }
    out.connect(effects);
    formants.forEach(([from, middle, to, q, share]) => {
      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.Q.value = q;
      filter.frequency.setValueAtTime(from, at);
      filter.frequency.linearRampToValueAtTime(middle, at + duration * 0.35);
      filter.frequency.linearRampToValueAtTime(to, at + duration);
      const gain = ctx.createGain();
      gain.gain.value = share;
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(body);
    });
    if (breath) hiss(at, duration * 0.8, formants[1][1], breath, { q: 2 });
    osc.start(at);
    osc.stop(at + duration + 0.02);
  }

  const vary = amount => 1 + (Math.random() - 0.5) * amount;
  const ANIMALS = {
    // «Mu»: empieza con la boca cerrada, se abre y vuelve a bajar
    cows(at) {
      const k = vary(0.24), duration = 1.5 * vary(0.3);
      voice(at, {
        pitch: [[0, 98 * k], [0.22, 138 * k], [0.6, 128 * k], [1, 84 * k]], duration, level: 0.5,
        formants: [[220, 520, 300, 3, 1], [650, 980, 700, 5, 0.42], [2100, 2300, 2100, 6, 0.08]]
      });
    },
    // «Bee»
    sheep(at) {
      const k = vary(0.3), duration = 0.85 * vary(0.3);
      voice(at, {
        pitch: [[0, 270 * k], [0.15, 330 * k], [0.7, 305 * k], [1, 250 * k]], duration, level: 0.42, wobble: 0.75, wobbleRate: 8.5 * vary(0.2),
        formants: [[560, 760, 640, 4, 1], [1500, 1850, 1600, 6, 0.6], [2700, 2900, 2700, 7, 0.22]], breath: 0.012
      });
    },
    // «Co, co, co... cooo-coc»
    coop(at) {
      const k = vary(0.24);
      let time = at;
      const clucks = 2 + Math.floor(Math.random() * 3);
      const cluck = (duration, high, level) => {
        voice(time, {
          pitch: [[0, 330 * k], [0.25, high * k], [1, 300 * k]], duration, level,
          formants: [[700, 1150, 800, 4, 1], [1700, 2500, 1900, 5, 0.5]], breath: 0.02
        });
      };
      for (let i = 0; i < clucks; i += 1) {
        cluck(0.09, 470, 0.3);
        time += 0.17 * vary(0.3);
      }
      cluck(0.34, 720, 0.38);
      time += 0.37;
      cluck(0.08, 480, 0.24);
    }
  };

  const EFFECTS = {
    coin(at) { tone(880, at, 0.1); tone(1320, at + 0.08, 0.16); },
    harvest(at) {
      tone(520, at, 0.08, { wave: "triangle", level: 0.05 });
      tone(680, at + 0.05, 0.09, { wave: "triangle", level: 0.04 });
    },
    train(at) {
      [0, 0.32].forEach((delay, i) => [311, 370, 466].forEach(freq =>
        tone(freq, at + delay, i ? 0.6 : 0.22, { wave: "triangle", level: 0.05, attack: 0.03 })));
      hiss(at, 0.8, 1800, 0.025, { q: 0.7 });
    },
    levelup(at) { [523, 659, 784, 1046].forEach((freq, i) => tone(freq, at + i * 0.1, i === 3 ? 0.4 : 0.14)); },
    siren(at) {
      for (let i = 0; i < 4; i += 1) tone(i % 2 ? 587 : 784, at + i * 0.24, 0.25, { wave: "triangle", level: 0.07, attack: 0.02 });
    },
    dig(at) { tone(190, at, 0.07, { wave: "square", level: 0.04 }); hiss(at, 0.09, 900, 0.05); },
    // Puerta con campanilla: pestillo, y dos toques que rebotan
    door(at) {
      hiss(at, 0.05, 1500, 0.12, { q: 2 });
      tone(120, at + 0.02, 0.12, { level: 0.12, bend: 0.6 });
      [[0.1, 2093, 0.1], [0.25, 2637, 0.085], [0.42, 2093, 0.05], [0.56, 2637, 0.03]].forEach(([delay, freq, level]) => bell(at + delay, freq, level));
    },
    close(at) {
      tone(105, at + 0.03, 0.16, { level: 0.16, bend: 0.55 });
      hiss(at, 0.07, 700, 0.12);
      bell(at + 0.05, 2093, 0.03);
    },
    // Portón de madera de los corrales
    gate(at) {
      for (let i = 0; i < 7; i += 1) tone(210 + i * 17 + Math.random() * 20, at + i * 0.035, 0.035, { wave: "sawtooth", level: 0.016 });
      tone(130, at + 0.27, 0.12, { level: 0.12, bend: 0.6 });
    }
  };

  /* ---------- Melodía ---------- */

  // Tonadilla original de aire campestre: 8 corcheas por compás, en notas MIDI (0 = silencio).
  const C = [48, 43, [60, 64, 67]], F = [41, 48, [60, 65, 69]], G = [43, 50, [59, 65, 67]], D = [50, 45, [60, 66, 69]];
  const VERSE = [C, C, F, C, G, G, C, C];
  const TUNE_START = [
    [76, 0, 79, 0, 76, 72, 0, 0], [76, 77, 79, 0, 84, 0, 79, 0], [81, 0, 81, 84, 81, 0, 77, 0], [79, 0, 76, 0, 72, 0, 0, 0],
    [74, 0, 74, 77, 74, 0, 71, 0], [67, 69, 71, 0, 74, 0, 77, 0]
  ];
  const SECTIONS = [
    { chords: VERSE, lead: "banjo", tune: [...TUNE_START, [76, 75, 76, 79, 76, 0, 72, 0], [79, 0, 0, 67, 72, 0, 0, 0]] },
    { chords: VERSE, lead: "banjo", echo: true, tune: [...TUNE_START, [76, 0, 79, 0, 84, 0, 83, 0], [84, 0, 0, 79, 84, 0, 0, 0]] },
    {
      chords: [F, F, C, C, D, D, G, G], lead: "whistle",
      tune: [
        [77, 0, 81, 0, 84, 0, 81, 0], [77, 79, 81, 79, 77, 0, 0, 0], [76, 0, 79, 0, 84, 0, 79, 0], [76, 77, 76, 74, 72, 0, 0, 0],
        [74, 0, 78, 0, 81, 0, 78, 0], [74, 76, 78, 81, 78, 0, 0, 0], [79, 0, 77, 0, 74, 0, 71, 0], [67, 68, 69, 70, 71, 0, 74, 0]
      ]
    },
    { chords: VERSE, lead: "whistle", echo: true, tune: [...TUNE_START, [76, 0, 79, 0, 84, 0, 83, 0], [84, 0, 0, 79, 84, 0, 0, 0]] }
  ];
  const EIGHTH = 60 / 116 / 2;
  const BARS = SECTIONS.length * 8 + 4; // cuatro compases de respiro antes de repetir
  const hertz = note => 440 * Math.pow(2, (note - 69) / 12);

  const INSTRUMENTS = {
    banjo(freq, at) {
      tone(freq, at, 0.34, { wave: "triangle", level: 0.13, output: music });
      tone(freq * 2, at, 0.13, { wave: "square", level: 0.018, output: music });
      hiss(at, 0.02, 3200, 0.03, { output: music });
    },
    whistle(freq, at) {
      const osc = tone(freq, at, 0.36, { level: 0.1, attack: 0.035, output: music });
      osc.frequency.setValueAtTime(freq * 0.965, at);
      osc.frequency.exponentialRampToValueAtTime(freq, at + 0.06);
    },
    tuba(freq, at) {
      tone(freq, at, 0.3, { wave: "triangle", level: 0.2, attack: 0.015, output: music });
      tone(freq * 2, at, 0.2, { level: 0.05, attack: 0.015, output: music });
    },
    strum(notes, at) {
      notes.forEach((note, i) => tone(hertz(note), at + i * 0.008, 0.12, { wave: "triangle", level: 0.035, output: music }));
    },
    block(at, high) { tone(high ? 1250 : 880, at, 0.045, { level: 0.045, output: music }); }
  };

  function playStep(step, at) {
    const bar = Math.floor(step / 8) % BARS;
    const beat = step % 8;
    const section = SECTIONS[Math.floor(bar / 8)];
    if (!section) return;
    const [root, fifth, chord] = section.chords[bar % 8];
    if (beat === 0) INSTRUMENTS.tuba(hertz(root), at);
    if (beat === 4) INSTRUMENTS.tuba(hertz(fifth), at);
    if (beat === 2 || beat === 6) INSTRUMENTS.strum(chord, at);
    if (bar % 2 && (beat === 5 || beat === 7)) INSTRUMENTS.block(at, beat === 7);
    const note = section.tune[bar % 8][beat];
    if (note) {
      INSTRUMENTS[section.lead](hertz(note), at);
      if (section.echo && beat % 2 === 0) tone(hertz(note - 12), at, 0.2, { wave: "triangle", level: 0.035, output: music });
    }
  }

  // Las corcheas pares llegan un poco tarde: ese balanceo da el aire gracioso.
  const swing = step => (step % 2 ? EIGHTH * 0.2 : 0);
  let nextStep = 0;
  let stepAt = 0;
  function schedule() {
    if (!ctx || ctx.state !== "running" || !soundOn || !musicOn) return;
    if (stepAt < ctx.currentTime) stepAt = ctx.currentTime + 0.08;
    while (stepAt < ctx.currentTime + 0.35) {
      playStep(nextStep, stepAt + swing(nextStep));
      nextStep += 1;
      stepAt += EIGHTH;
    }
  }

  /* ---------- Control ---------- */

  function levels() {
    if (!ctx) return;
    const now = ctx.currentTime;
    effects.gain.setTargetAtTime(soundOn ? 1 : 0, now, 0.02);
    // Dentro de los corrales la música baja para que se oiga a los animales
    music.gain.setTargetAtTime(soundOn && musicOn ? MUSIC_LEVEL * (ANIMALS[place] ? 0.4 : 1) : 0, now, 0.15);
  }

  // Los navegadores solo dejan sonar después de que la persona toque algo.
  function unlock() {
    if (!soundOn || document.hidden) return false;
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return false;
    try {
      if (!ctx) {
        setup(new Context());
        window.setInterval(schedule, 120);
        levels();
      }
      if (ctx.state !== "running") ctx.resume().catch(() => {});
      return true;
    } catch (error) {
      return false;
    }
  }

  function play(type) {
    if (!soundOn || !unlock()) return;
    const effect = EFFECTS[type] || ANIMALS[type];
    if (effect) effect(ctx.currentTime + 0.01);
  }

  let animalTimer = null;
  function animalsTalk(first) {
    window.clearTimeout(animalTimer);
    if (!ANIMALS[place]) return;
    animalTimer = window.setTimeout(() => {
      if (!document.hidden) play(place);
      animalsTalk(false);
    }, first ? 350 : 4500 + Math.random() * 5000);
  }

  // Entrar en un negocio (campanilla) o en un corral (portón y sus animales, si hay).
  function enter(kind, animals = 0) {
    const pen = Boolean(ANIMALS[kind]);
    place = pen && animals > 0 ? kind : null;
    play(pen ? "gate" : "door");
    levels();
    animalsTalk(true);
  }

  function leave() {
    place = null;
    window.clearTimeout(animalTimer);
    play("close");
    levels();
  }

  if (typeof document !== "undefined" && document.addEventListener) {
    ["pointerup", "keydown", "touchend"].forEach(type => window.addEventListener(type, unlock, { passive: true }));
    document.addEventListener("visibilitychange", () => {
      if (!ctx) return;
      if (document.hidden) ctx.suspend().catch(() => {});
      else unlock();
    });
  }

  window.GranjaSound = {
    play, enter, leave,
    get soundOn() { return soundOn; },
    get musicOn() { return musicOn; },
    toggleSound() { soundOn = !soundOn; write(SOUND_KEY, soundOn); if (soundOn) unlock(); levels(); return soundOn; },
    toggleMusic() { musicOn = !musicOn; write(MUSIC_KEY, musicOn); if (musicOn) unlock(); levels(); return musicOn; },
    // Para las pruebas: prepara el sonido sobre otro contexto (por ejemplo, uno sin altavoz)
    _test: { setup, playStep, swing, EIGHTH, BARS, effect: (type, at) => (EFFECTS[type] || ANIMALS[type])(at), musicGain: value => { music.gain.value = value; }, get context() { return ctx; } }
  };
})();
