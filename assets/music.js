(() => {
  'use strict';
  const get = id => document.getElementById(id);
  const canvas = get('stage'), player = get('player'), scene = get('scene');
  const motion = get('motion'), status = get('status');
  const ctx = canvas.getContext('2d');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  motion.checked = reduced.matches;
  reduced.addEventListener('change', e => { motion.checked = e.matches; reset(); });
  let audio, analyser, bins, url, width, height, frame;
  let baseline = 0, lastBeat = -Infinity, energy = 0, previous = 0, time = 0;
  const rings = [];
  const stars = Array.from({length: 135}, () => [Math.random(), Math.random(), Math.random()]);

  function reset() {
    baseline = energy = 0;
    lastBeat = -Infinity;
    rings.length = 0;
    paint();
  }

  // Eight bars of synthesized percussion; no download or external audio service.
  function demo() {
    const rate = 22050, step = .48, count = Math.round(rate * step * 32);
    const buffer = new ArrayBuffer(44 + 2 * count), view = new DataView(buffer);
    const text = (offset, value) => [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
    text(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true); text(8, 'WAVEfmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, 2 * rate, true);
    view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    text(36, 'data'); view.setUint32(40, 2 * count, true);
    for (let i = 0; i < count; i++) {
      const t = i / rate, beat = Math.floor(t / step), phase = t % step, hat = phase % (step / 2);
      const bass = .62 * Math.sin(2 * Math.PI * (48 * phase + 2.2 * (1 - Math.exp(-26 * phase)))) * Math.exp(-24 * phase);
      const notes = [55, 65.41, 49, 73.42];
      const tone = .16 * Math.sin(2 * Math.PI * notes[Math.floor(beat / 8)] * phase * 2) * Math.min(1, phase * 100) * Math.exp(-8 * phase);
      const noise = .08 * Math.exp(-85 * hat) * (Math.random() * 2 - 1);
      view.setInt16(44 + i * 2, Math.round(32767 * (bass + tone + noise)), true);
    }
    return new Blob([buffer], {type: 'audio/wav'});
  }

  async function play(file, label) {
    player.pause();
    if (url) URL.revokeObjectURL(url);
    const next = URL.createObjectURL(file);
    url = player.src = next;
    player.hidden = false;
    status.textContent = '正在载入：' + label;
    reset();
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (Audio && ctx && !audio) {
        audio = new Audio();
        analyser = audio.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = .47;
        bins = new Uint8Array(analyser.frequencyBinCount);
        audio.createMediaElementSource(player).connect(analyser).connect(audio.destination);
      }
      await Promise.all([audio?.resume(), player.play()]);
      if (url === next) status.textContent = label + (analyser ? ' · 音频仅在本机处理' : ' · 当前浏览器只支持播放');
    } catch (error) {
      if (url === next) status.textContent = error.name === 'NotAllowedError'
        ? '浏览器阻止了自动播放，请点播放器的播放键。' : '无法播放这段音频，请试试 MP3 或 WAV。';
    }
  }

  function paint() {
    if (!ctx) return;
    ctx.fillStyle = '#080c20';
    ctx.fillRect(0, 0, width, height);
    const sky = scene.value === 'stars', x = width / 2, y = height / 2;
    const glow = ctx.createRadialGradient(x, y, 0, x, y, Math.max(1, width * .54));
    glow.addColorStop(0, sky ? '#30234e' : '#113951');
    glow.addColorStop(1, '#080c20');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
    for (const [a, b, c] of stars) {
      const drift = motion.checked ? 0 : time * (.008 + c * .018);
      ctx.fillStyle = `rgba(${sky ? '218,197,255' : '125,224,255'},${.16 + c * .42 + (motion.checked ? 0 : energy * .17)})`;
      ctx.beginPath();
      ctx.arc((a + drift) % 1 * width, b * height, .5 + c * (sky ? 1.6 : .8), 0, 2 * Math.PI);
      ctx.fill();
    }
    if (motion.checked) return;
    for (const at of rings) {
      const age = time - at;
      ctx.strokeStyle = `rgba(${sky ? '198,146,253' : '80,222,245'},${.38 * Math.max(0, 1 - age / 1.8)})`;
      ctx.lineWidth = sky ? 1.4 : 2.4;
      ctx.beginPath();
      ctx.ellipse(x, y, 8 + age * width * .42, 8 + age * height * .41, 0, 0, 2 * Math.PI);
      ctx.stroke();
    }
  }

  function resize() {
    width = canvas.clientWidth; height = canvas.clientHeight;
    const scale = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
    ctx?.setTransform(scale, 0, 0, scale, 0, 0);
    paint();
  }

  function tick(now) {
    const dt = Math.min(.05, (now - previous) / 1000);
    previous = now;
    time += dt;
    if (!motion.checked && analyser) {
      analyser.getByteFrequencyData(bins);
      const hz = audio.sampleRate / analyser.fftSize;
      const lo = Math.ceil(38 / hz), hi = Math.floor(125 / hz);
      let total = 0;
      for (let i = lo; i <= hi; i++) total += bins[i];
      const bass = total / ((hi - lo + 1) * 255);
      energy += (bass - energy) * (1 - Math.exp(-dt * 6));
      if (bass > .27 && bass > baseline + .12 && time - lastBeat >= .32) {
        rings.push(time);
        lastBeat = time;
      }
      baseline += (bass - baseline) * (1 - Math.exp(-dt * 4));
      while (rings.length && time - rings[0] >= 1.8) rings.shift();
      paint();
    }
    frame = requestAnimationFrame(tick);
  }

  player.addEventListener('playing', () => {
    if (!ctx || !analyser || frame != null) return;
    previous = performance.now();
    frame = requestAnimationFrame(tick);
  });
  function stop() { cancelAnimationFrame(frame); frame = null; reset(); }
  for (const event of ['pause', 'ended', 'waiting']) player.addEventListener(event, stop);
  player.addEventListener('seeking', reset);
  player.addEventListener('error', () => {
    if (player.error) status.textContent = '无法读取这段音频，请试试 MP3 或 WAV。';
  });
  get('demo').addEventListener('click', () => play(demo(), '内置节拍'));
  get('track').addEventListener('change', e => {
    const file = e.target.files[0];
    if (file) play(file, file.name);
    e.target.value = '';
  });
  scene.addEventListener('change', paint);
  motion.addEventListener('change', reset);
  new ResizeObserver(resize).observe(canvas);
  resize();
})();
