/* صَوْت | SAWT Studio — v0.2.0
   تسجيل، استيراد، معالجة، مقارنة، تصدير WAV.
   المعالجة غير تدميرية: التسجيل الأصلي يبقى دائمًا في الذاكرة. */
'use strict';

var APP_VERSION = 'v0.2.0';
var THEME_KEY = 'sawt-theme';
var MAX_IMPORT_BYTES = 60 * 1024 * 1024;

var PRESETS = {
  poetry:    { label: 'شعري',       denoise: 40, depth: 55, clarity: 45, reverb: 28, echo: 22, target: -15, room: 2.2 },
  speech:    { label: 'خطابي',      denoise: 45, depth: 60, clarity: 50, reverb: 35, echo: 12, target: -14, room: 2.6 },
  husseini:  { label: 'حسيني',      denoise: 45, depth: 50, clarity: 45, reverb: 45, echo: 30, target: -15, room: 3.0 },
  voiceover: { label: 'تعليق صوتي', denoise: 65, depth: 25, clarity: 60, reverb: 6,  echo: 0,  target: -16, room: 1.2 },
  cinematic: { label: 'سينمائي',    denoise: 50, depth: 70, clarity: 40, reverb: 40, echo: 18, target: -14, room: 2.8 }
};

var state = {
  ctx: null,
  original: null,     // { buffer, blob, name, mime }
  processed: null,    // AudioBuffer
  sourceNode: null,
  playingWhich: null,
  preset: 'voiceover',
  params: { denoise: 45, depth: 35, clarity: 40, reverb: 15, echo: 10, target: -16, room: 2.2 },
  rec: { recorder: null, chunks: [], stream: null, startedAt: 0, tick: null, analyser: null, raf: 0 },
  busy: false,
  theme: 'light'
};

/* ---------- عناصر الواجهة ---------- */
function $(id) { return document.getElementById(id); }
var el = {};
['status','timer','meterFill','recBtn','recHint','pickBtn','fileInput','editCard','playBtn',
 'playIcon','playLabel','wave','meta','presetCard','presets','actionCard','processBtn',
 'exportBtn','toast','settingsBtn','sheet','backdrop','closeSheet','themeSeg','newBtn','about',
 'denoise','depth','clarity','reverb','echo','target',
 'out-denoise','out-depth','out-clarity','out-reverb','out-echo','out-target'].forEach(function (id) {
  el[id] = $(id);
});

var SLIDERS = ['denoise','depth','clarity','reverb','echo','target'];

/* ---------- أدوات عامة ---------- */
function toast(msg, ms) {
  el.toast.textContent = msg;
  el.toast.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(function () { el.toast.classList.remove('show'); }, ms || 3000);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec));
  var m = Math.floor(sec / 60), s = sec % 60;
  return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
}

function fmtSize(bytes) {
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' م.ب';
  return Math.max(1, Math.round(bytes / 1024)) + ' ك.ب';
}

function getCtx() {
  if (!state.ctx) {
    var AC = window.AudioContext || window.webkitAudioContext;
    state.ctx = new AC();
  }
  if (state.ctx.state === 'suspended') state.ctx.resume();
  return state.ctx;
}

function setBusy(on, label) {
  state.busy = on;
  el.processBtn.disabled = on || !state.original;
  el.processBtn.textContent = on ? (label || 'جاري المعالجة…') : 'معالجة الصوت';
}

/* ---------- المظهر ---------- */
function readStoredTheme() {
  try {
    var t = localStorage.getItem(THEME_KEY);
    if (t === 'light' || t === 'dark' || t === 'auto') return t;
  } catch (e) {}
  return 'light';
}

function resolveTheme(pref) {
  if (pref === 'auto') {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return pref;
}

function applyTheme(pref, persist) {
  state.theme = pref;
  var resolved = resolveTheme(pref);
  document.documentElement.setAttribute('data-theme', resolved);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolved === 'dark' ? '#0e1116' : '#f5f7fa');
  var btns = document.querySelectorAll('#themeSeg button');
  for (var i = 0; i < btns.length; i++) {
    btns[i].classList.toggle('active', btns[i].getAttribute('data-theme') === pref);
  }
  if (persist) {
    try { localStorage.setItem(THEME_KEY, pref); } catch (e) {}
  }
}

/* ---------- شريط الإعدادات ---------- */
var sheetTimer = null;

function openSheet() {
  clearTimeout(sheetTimer);
  el.sheet.hidden = false;
  el.backdrop.hidden = false;
  el.sheet.classList.add('open');
  el.backdrop.classList.add('show');
  el.settingsBtn.setAttribute('aria-expanded', 'true');
}

function closeSheet() {
  el.sheet.classList.remove('open');
  el.backdrop.classList.remove('show');
  el.settingsBtn.setAttribute('aria-expanded', 'false');
  clearTimeout(sheetTimer);
  sheetTimer = setTimeout(function () {
    if (!el.sheet.classList.contains('open')) {
      el.sheet.hidden = true;
      el.backdrop.hidden = true;
    }
  }, 300);
}

/* ---------- التسجيل ---------- */
function pickMime() {
  var list = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
  for (var i = 0; i < list.length; i++) {
    if (MediaRecorder.isTypeSupported(list[i])) return list[i];
  }
  return '';
}

async function startRecording() {
  if (state.busy) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast('المتصفح ما يدعم التسجيل. جرّب Chrome أو Safari حديث.');
    return;
  }
  var stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    });
  } catch (e) {
    toast('ما وصلت صلاحية الميكروفون. اسمح للموقع بالميكروفون وجرّب مرة ثانية.');
    return;
  }

  stopPlayback();
  var ctx = getCtx();
  var src = ctx.createMediaStreamSource(stream);
  var analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  src.connect(analyser);

  var mime = pickMime();
  var recorder;
  try {
    recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
  } catch (e) {
    toast('تعذّر بدء التسجيل على هذا المتصفح.');
    stream.getTracks().forEach(function (t) { t.stop(); });
    return;
  }

  state.rec.recorder = recorder;
  state.rec.chunks = [];
  state.rec.stream = stream;
  state.rec.analyser = analyser;
  state.rec.startedAt = Date.now();

  recorder.ondataavailable = function (ev) {
    if (ev.data && ev.data.size > 0) state.rec.chunks.push(ev.data);
  };
  recorder.onstop = function () {
    var blob = new Blob(state.rec.chunks, { type: recorder.mimeType || 'audio/webm' });
    cleanupRecorder();
    if (blob.size < 1200) {
      toast('التسجيل قصير جدًا، جرّب مرة ثانية.');
      resetToIdle();
      return;
    }
    loadBlob(blob, 'تسجيل الميكروفون');
  };

  recorder.start(250);
  el.recBtn.classList.add('recording');
  el.status.textContent = 'جاري التسجيل…';
  el.status.classList.add('live');
  el.recHint.textContent = 'اضغط لإيقاف التسجيل';
  el.timer.textContent = '00:00';

  state.rec.tick = setInterval(function () {
    el.timer.textContent = fmtTime((Date.now() - state.rec.startedAt) / 1000);
  }, 200);

  drawMeter();
}

function drawMeter() {
  var analyser = state.rec.analyser;
  if (!analyser) return;
  var data = new Uint8Array(analyser.fftSize);
  function frame() {
    analyser.getByteTimeDomainData(data);
    var peak = 0;
    for (var i = 0; i < data.length; i++) {
      var v = Math.abs(data[i] - 128) / 128;
      if (v > peak) peak = v;
    }
    el.meterFill.style.width = Math.min(100, Math.round(peak * 140)) + '%';
    state.rec.raf = requestAnimationFrame(frame);
  }
  frame();
}

function stopRecording() {
  var rec = state.rec.recorder;
  if (rec && rec.state !== 'inactive') rec.stop();
}

function cleanupRecorder() {
  clearInterval(state.rec.tick);
  cancelAnimationFrame(state.rec.raf);
  state.rec.raf = 0;
  state.rec.analyser = null;
  if (state.rec.stream) {
    state.rec.stream.getTracks().forEach(function (t) { t.stop(); });
    state.rec.stream = null;
  }
  el.recBtn.classList.remove('recording');
  el.meterFill.style.width = '0%';
  el.status.classList.remove('live');
}

function resetToIdle() {
  el.status.textContent = 'جاهز للتسجيل';
  el.recHint.textContent = 'اضغط لبدء التسجيل';
  el.timer.textContent = '00:00';
}

/* ---------- الاستيراد ---------- */
async function loadBlob(blob, name) {
  if (!blob || blob.size === 0) {
    toast('الملف فاضي. جرّب ملف ثاني.');
    return;
  }
  if (blob.size > MAX_IMPORT_BYTES) {
    toast('الملف كبير (' + fmtSize(blob.size) + '). الحد ' + fmtSize(MAX_IMPORT_BYTES) + '.');
    return;
  }
  stopPlayback();
  var prevStatus = el.status.textContent;
  el.status.textContent = 'جاري تحميل الملف…';
  el.pickBtn.disabled = true;
  try {
    var ctx = getCtx();
    var arr = await blob.arrayBuffer();
    var buffer = await ctx.decodeAudioData(arr.slice(0));
    if (!buffer || !buffer.length) throw new Error('empty');
    state.original = { buffer: buffer, blob: blob, name: name, mime: blob.type || '' };
    state.processed = null;
    afterLoad();
    toast('تم تحميل: ' + name, 2200);
  } catch (e) {
    el.status.textContent = prevStatus;
    toast('ما قدرت أقرأ هذا الملف. الصيغ المدعومة: WAV و MP3 و M4A و OGG و WebM.', 4200);
  } finally {
    el.pickBtn.disabled = false;
  }
}

function afterLoad() {
  el.editCard.hidden = false;
  el.presetCard.hidden = false;
  el.actionCard.hidden = false;
  el.exportBtn.disabled = true;
  el.playBtn.disabled = false;
  setBusy(false);
  el.status.textContent = 'التسجيل جاهز';
  el.recHint.textContent = 'اضغط لتسجيل جديد';
  el.timer.textContent = fmtTime(state.original.buffer.duration);
  setAB('original');
  drawWaveform(state.original.buffer);
  var b = state.original.buffer;
  el.meta.innerHTML = '<bdi>' + escapeHtml(state.original.name) + '</bdi> · <bdi>' + fmtTime(b.duration) +
    '</bdi> · <bdi>' + (b.sampleRate / 1000).toFixed(1) + '</bdi> ك.هرتز · <bdi>' +
    (state.original.blob ? fmtSize(state.original.blob.size) : '') + '</bdi>';
  applyPreset(state.preset, true);
}

/* ---------- الرسم الموجي ---------- */
function drawWaveform(buffer) {
  var c = el.wave;
  var dpr = window.devicePixelRatio || 1;
  var w = c.clientWidth || 320, h = 72;
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  var g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  var data = buffer.getChannelData(0);
  var cols = Math.min(320, Math.max(80, Math.floor(w / 2)));
  var step = Math.floor(data.length / cols) || 1;
  var mid = h / 2;
  var color = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#0f8a6b';
  g.fillStyle = color;
  for (var i = 0; i < cols; i++) {
    var start = i * step, peak = 0;
    for (var j = 0; j < step; j += 4) {
      var v = Math.abs(data[start + j] || 0);
      if (v > peak) peak = v;
    }
    var barH = Math.max(1, peak * (h - 8));
    g.fillRect(i * (w / cols), mid - barH / 2, Math.max(1, (w / cols) - 1), barH);
  }
}

/* ---------- التشغيل ---------- */
function stopPlayback() {
  if (state.sourceNode) {
    try { state.sourceNode.onended = null; state.sourceNode.stop(); } catch (e) {}
    state.sourceNode = null;
  }
  state.playingWhich = null;
  el.playIcon.textContent = '▶';
  el.playLabel.textContent = 'تشغيل';
}

function playBuffer(which) {
  var buffer = which === 'processed' ? state.processed : (state.original && state.original.buffer);
  if (!buffer) return;
  stopPlayback();
  var ctx = getCtx();
  var src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(ctx.destination);
  src.onended = function () {
    if (state.sourceNode === src) {
      state.sourceNode = null;
      state.playingWhich = null;
      el.playIcon.textContent = '▶';
      el.playLabel.textContent = 'تشغيل';
    }
  };
  src.start();
  state.sourceNode = src;
  state.playingWhich = which;
  el.playIcon.textContent = '❚❚';
  el.playLabel.textContent = 'إيقاف';
}

function togglePlay() {
  if (state.sourceNode) { stopPlayback(); return; }
  playBuffer(state.ab === 'processed' && state.processed ? 'processed' : 'original');
}

/* ---------- التجهيزات والضبط ---------- */
function setAB(which) {
  state.ab = which;
  var btns = document.querySelectorAll('.ab-btn');
  for (var i = 0; i < btns.length; i++) {
    btns[i].classList.toggle('active', btns[i].getAttribute('data-ab') === which);
  }
  if (state.sourceNode) playBuffer(which);
}

function applyPreset(key, silent) {
  var p = PRESETS[key] || PRESETS.voiceover;
  state.preset = key;
  state.params.denoise = p.denoise;
  state.params.depth = p.depth;
  state.params.clarity = p.clarity;
  state.params.reverb = p.reverb;
  state.params.echo = p.echo;
  state.params.target = p.target;
  state.params.room = p.room;
  SLIDERS.forEach(function (id) {
    if (el[id]) el[id].value = state.params[id];
  });
  syncSliderOutputs();
  var chips = document.querySelectorAll('#presets button');
  for (var i = 0; i < chips.length; i++) {
    chips[i].classList.toggle('active', chips[i].getAttribute('data-preset') === key);
  }
  if (!silent) toast('تم اختيار نمط ' + p.label, 1800);
}

function syncSliderOutputs() {
  el['out-denoise'].textContent = state.params.denoise;
  el['out-depth'].textContent = state.params.depth;
  el['out-clarity'].textContent = state.params.clarity;
  el['out-reverb'].textContent = state.params.reverb;
  el['out-echo'].textContent = state.params.echo;
  el['out-target'].textContent = state.params.target + ' dB';
}

/* ---------- المعالجة ---------- */
function gateBuffer(offline, buffer, sr, amount) {
  var out = offline.createBuffer(buffer.numberOfChannels, buffer.length, sr);
  if (amount <= 0.001) {
    for (var c = 0; c < buffer.numberOfChannels; c++) {
      out.getChannelData(c).set(buffer.getChannelData(c));
    }
    return out;
  }

  var frame = 256;
  var threshDb = -52 + 18 * amount;          // -52 .. -34 dB
  var floorGain = Math.max(0.06, 1 - 0.92 * amount);
  var frameDur = frame / sr;
  var aCoef = Math.exp(-frameDur / 0.004);   // إغلاق سريع
  var rCoef = Math.exp(-frameDur / 0.120);   // فتح هادئ

  for (var ch = 0; ch < buffer.numberOfChannels; ch++) {
    var src = buffer.getChannelData(ch);
    var dst = out.getChannelData(ch);
    var nFrames = Math.ceil(src.length / frame);
    var gains = new Float32Array(nFrames);
    var cur = 1;

    for (var f = 0; f < nFrames; f++) {
      var s = f * frame, e = Math.min(s + frame, src.length);
      var sum = 0;
      for (var i = s; i < e; i++) sum += src[i] * src[i];
      var rms = Math.sqrt(sum / Math.max(1, e - s));
      var db = rms > 0 ? 20 * Math.log10(rms) : -120;
      var targetGain = db < threshDb ? floorGain : 1;
      var coef = targetGain < cur ? aCoef : rCoef;
      cur = targetGain + (cur - targetGain) * coef;
      gains[f] = cur;
    }

    for (var f2 = 0; f2 < nFrames; f2++) {
      var g0 = gains[f2];
      var g1 = f2 + 1 < nFrames ? gains[f2 + 1] : g0;
      var st = f2 * frame, en = Math.min(st + frame, src.length);
      var span = Math.max(1, en - st);
      for (var k = st; k < en; k++) {
        dst[k] = src[k] * (g0 + (g1 - g0) * ((k - st) / span));
      }
    }
  }
  return out;
}

function makeIR(offline, seconds, sr) {
  var len = Math.max(1, Math.floor(sr * Math.max(0.3, seconds)));
  var ir = offline.createBuffer(2, len, sr);
  var fade = Math.floor(sr * 0.004);
  for (var ch = 0; ch < 2; ch++) {
    var d = ir.getChannelData(ch);
    var lp = 0;
    for (var i = 0; i < len; i++) {
      var t = i / len;
      var noise = Math.random() * 2 - 1;
      lp = lp * 0.62 + noise * 0.38;
      var env = Math.pow(1 - t, 2.4);
      var att = i < fade ? i / fade : 1;
      d[i] = lp * env * att * 0.85;
    }
  }
  return ir;
}

function softClipCurve() {
  var n = 2048;
  var curve = new Float32Array(n);
  var k = 1.6;
  for (var i = 0; i < n; i++) {
    var x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * k) / Math.tanh(k);
  }
  return curve;
}

function normalizeBuffer(buffer, targetDb, ceilingDb) {
  var chs = buffer.numberOfChannels;
  var total = 0, count = 0, peak = 0;
  for (var c = 0; c < chs; c++) {
    var d = buffer.getChannelData(c);
    for (var i = 0; i < d.length; i++) {
      var v = d[i];
      total += v * v;
      count++;
      var a = Math.abs(v);
      if (a > peak) peak = a;
    }
  }
  var rms = Math.sqrt(total / Math.max(1, count));
  if (rms <= 0) return;
  var gainDb = targetDb - (20 * Math.log10(rms));
  var ceiling = Math.pow(10, ceilingDb / 20);
  if (peak > 0) {
    var maxGain = ceiling / peak;
    var wanted = Math.pow(10, gainDb / 20);
    if (wanted > maxGain) gainDb = 20 * Math.log10(maxGain);
  }
  if (gainDb > 18) gainDb = 18;
  var g = Math.pow(10, gainDb / 20);
  for (var c2 = 0; c2 < chs; c2++) {
    var d2 = buffer.getChannelData(c2);
    for (var j = 0; j < d2.length; j++) d2[j] *= g;
  }
}

async function processAudio() {
  if (!state.original || state.busy) return;
  var src = state.original.buffer;
  var sr = src.sampleRate;
  var p = state.params;
  var room = p.room || 2.0;

  setBusy(true);
  el.exportBtn.disabled = true;
  el.status.textContent = 'جاري المعالجة…';

  try {
    var tail = Math.ceil(sr * Math.min(3.2, room + 0.4));
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    var offline = new OAC(2, src.length + tail, sr);

    var gated = gateBuffer(offline, src, sr, p.denoise / 100);
    var source = offline.createBufferSource();
    source.buffer = gated;

    var hp = offline.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 70 + 45 * (p.denoise / 100);
    hp.Q.value = 0.7;

    var lowShelf = offline.createBiquadFilter();
    lowShelf.type = 'lowshelf';
    lowShelf.frequency.value = 175;
    lowShelf.gain.value = 0.5 + 4.5 * (p.depth / 100);

    var mud = offline.createBiquadFilter();
    mud.type = 'peaking';
    mud.frequency.value = 330;
    mud.Q.value = 0.9;
    mud.gain.value = -1.5 * (p.depth / 100);

    var presence = offline.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = 2800;
    presence.Q.value = 1.0;
    presence.gain.value = 0.5 + 3.5 * (p.clarity / 100);

    var deEss = offline.createBiquadFilter();
    deEss.type = 'highshelf';
    deEss.frequency.value = 7000;
    deEss.gain.value = -(1.5 + 2.5 * (p.clarity / 100));

    var comp = offline.createDynamicsCompressor();
    comp.threshold.value = -26;
    comp.knee.value = 24;
    comp.ratio.value = 2.5 + 1.5 * (p.clarity / 100);
    comp.attack.value = 0.008;
    comp.release.value = 0.25;

    var makeup = offline.createGain();
    makeup.gain.value = 1.5;

    var sum = offline.createGain();
    sum.gain.value = 1;

    var shaper = offline.createWaveShaper();
    shaper.curve = softClipCurve();
    shaper.oversample = '4x';

    source.connect(hp);
    hp.connect(lowShelf);
    lowShelf.connect(mud);
    mud.connect(presence);
    presence.connect(deEss);
    deEss.connect(comp);
    comp.connect(makeup);

    makeup.connect(sum);                                   // مسار جاف

    if (p.reverb > 0) {
      var conv = offline.createConvolver();
      conv.buffer = makeIR(offline, room, sr);
      var revGain = offline.createGain();
      revGain.gain.value = (p.reverb / 100) * 0.85;
      makeup.connect(conv);
      conv.connect(revGain);
      revGain.connect(sum);
    }

    if (p.echo > 0) {
      var delay = offline.createDelay(1.5);
      delay.delayTime.value = 0.19;
      var fb = offline.createGain();
      fb.gain.value = 0.18 + 0.22 * (p.echo / 100);
      var echoGain = offline.createGain();
      echoGain.gain.value = (p.echo / 100) * 0.45;
      makeup.connect(delay);
      delay.connect(fb);
      fb.connect(delay);
      delay.connect(echoGain);
      echoGain.connect(sum);
    }

    sum.connect(shaper);
    shaper.connect(offline.destination);

    source.start(0);
    var rendered = await offline.startRendering();
    normalizeBuffer(rendered, p.target, -1.0);

    state.processed = rendered;
    var btns = document.querySelectorAll('.ab-btn');
    for (var i = 0; i < btns.length; i++) {
      if (btns[i].getAttribute('data-ab') === 'processed') btns[i].disabled = false;
    }
    el.exportBtn.disabled = false;
    el.status.textContent = 'المعالجة جاهزة';
    setAB('processed');
    toast('تمت المعالجة. اضغط تشغيل للمقارنة.', 2600);
  } catch (e) {
    el.status.textContent = 'تعذّرت المعالجة';
    toast('صار خطأ في المعالجة. جرّب تسجيل أقصر أو متصفح ثاني.', 4000);
  } finally {
    setBusy(false);
  }
}

/* ---------- التصدير ---------- */
function encodeWav(buffer, bitDepth) {
  var chs = buffer.numberOfChannels;
  var sr = buffer.sampleRate;
  var len = buffer.length;
  var bytesPerSample = bitDepth / 8;
  var blockAlign = chs * bytesPerSample;
  var dataSize = len * blockAlign;
  var ab = new ArrayBuffer(44 + dataSize);
  var view = new DataView(ab);

  function writeStr(offset, s) {
    for (var i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  }

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, chs, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  var offset = 44;
  var chData = [];
  for (var c = 0; c < chs; c++) chData.push(buffer.getChannelData(c));

  for (var i = 0; i < len; i++) {
    for (var c2 = 0; c2 < chs; c2++) {
      var s = Math.max(-1, Math.min(1, chData[c2][i]));
      if (bitDepth === 16) {
        view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      } else {
        view.setInt32(offset, Math.round(s * 0x7fffff) << 8, true);
      }
      offset += bytesPerSample;
    }
  }
  return new Blob([ab], { type: 'audio/wav' });
}

function stamp() {
  var d = new Date();
  function p(n) { return (n < 10 ? '0' : '') + n; }
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
}

function exportWav() {
  if (!state.processed) { toast('اعمل معالجة أولًا.', 2400); return; }
  var name = 'sawt-' + stamp() + '.wav';
  var blob;
  try {
    blob = encodeWav(state.processed, 16);
  } catch (e) {
    toast('تعذّر تجهيز الملف. جرّب تسجيل أقصر.', 3600);
    return;
  }
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  toast('تم التصدير: ' + name + ' · ' + fmtSize(blob.size), 4200);
}

/* ---------- الأحداث ---------- */
el.recBtn.addEventListener('click', function () {
  if (state.rec.recorder && state.rec.recorder.state === 'recording') stopRecording();
  else startRecording();
});

el.pickBtn.addEventListener('click', function () { el.fileInput.click(); });

el.fileInput.addEventListener('change', function () {
  var f = el.fileInput.files && el.fileInput.files[0];
  el.fileInput.value = '';
  if (f) loadBlob(f, f.name);
});

el.playBtn.addEventListener('click', togglePlay);

document.querySelectorAll('.ab-btn').forEach(function (b) {
  b.addEventListener('click', function () {
    var which = b.getAttribute('data-ab');
    if (which === 'processed' && !state.processed) return;
    setAB(which);
  });
});

el.presets.addEventListener('click', function (ev) {
  var btn = ev.target.closest('button[data-preset]');
  if (!btn) return;
  applyPreset(btn.getAttribute('data-preset'));
});

SLIDERS.forEach(function (id) {
  var input = el[id];
  if (!input) return;
  input.addEventListener('input', function () {
    var v = parseFloat(input.value);
    state.params[id] = v;
    syncSliderOutputs();
    var chips = document.querySelectorAll('#presets button');
    for (var i = 0; i < chips.length; i++) chips[i].classList.remove('active');
    state.preset = 'custom';
    if (id === 'reverb') state.params.room = 0.8 + (v / 100) * 2.4;
  });
});

el.processBtn.addEventListener('click', processAudio);
el.exportBtn.addEventListener('click', exportWav);

el.settingsBtn.addEventListener('click', openSheet);
el.closeSheet.addEventListener('click', closeSheet);
el.backdrop.addEventListener('click', closeSheet);
document.addEventListener('keydown', function (ev) {
  if (ev.key === 'Escape' && el.sheet.classList.contains('open')) closeSheet();
});

el.themeSeg.addEventListener('click', function (ev) {
  var b = ev.target.closest('button[data-theme]');
  if (!b) return;
  applyTheme(b.getAttribute('data-theme'), true);
  if (state.original) drawWaveform(state.original.buffer);
});

el.newBtn.addEventListener('click', function () {
  closeSheet();
  stopPlayback();
  state.original = null;
  state.processed = null;
  el.editCard.hidden = true;
  el.presetCard.hidden = true;
  el.actionCard.hidden = true;
  el.exportBtn.disabled = true;
  el.processBtn.disabled = true;
  resetToIdle();
});

window.addEventListener('resize', function () {
  if (state.original) drawWaveform(state.original.buffer);
});

if (window.matchMedia) {
  var mq = window.matchMedia('(prefers-color-scheme: dark)');
  var onScheme = function () { if (state.theme === 'auto') applyTheme('auto', false); };
  if (mq.addEventListener) mq.addEventListener('change', onScheme);
  else if (mq.addListener) mq.addListener(onScheme);
}

/* ---------- تهيئة ---------- */
applyTheme(readStoredTheme(), false);
el.about.textContent = 'صَوْت | SAWT Studio · ' + APP_VERSION;
applyPreset('voiceover', true);
el.processBtn.disabled = true;
syncSliderOutputs();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  });
}
