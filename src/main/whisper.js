'use strict';
// Sottotitoli: trascrizione con whisper.cpp (whisper-cli) e creazione del file .srt.
// fmtTime e buildSrt sono la porta fedele di fmt_time e build_srt dello script "Sottotitoli Veloci".
const dl = require('./modeldl');

const HF = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/';
const CATALOG = [
  { id: 'tiny',     name: 'Tiny',               file: 'ggml-tiny.bin',     url: HF + 'ggml-tiny.bin',     sizeMB: 75,   desc: 'Velocissimo, ma sbaglia di più.' },
  { id: 'base',     name: 'Base',               file: 'ggml-base.bin',     url: HF + 'ggml-base.bin',     sizeMB: 142,  desc: 'Veloce, precisione discreta.' },
  { id: 'small',    name: 'Small (consigliato)', file: 'ggml-small.bin',    url: HF + 'ggml-small.bin',    sizeMB: 466,  desc: 'Buon equilibrio fra precisione e velocità.' },
  { id: 'medium',   name: 'Medium',             file: 'ggml-medium.bin',   url: HF + 'ggml-medium.bin',   sizeMB: 1500, desc: 'Più preciso, ma più lento e pesante.' },
  { id: 'large-v3', name: 'Large v3',           file: 'ggml-large-v3.bin', url: HF + 'ggml-large-v3.bin', sizeMB: 3100, desc: 'Il più preciso: servono molta memoria e molto tempo.' }
];
// rilevatore di silenzi (VAD): piccolo, si scarica da solo la prima volta
const VAD = { id: 'vad', name: 'Rilevatore di silenzi', file: 'ggml-silero-v5.1.2.bin', url: 'https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin', sizeMB: 0.88 };
const LANGS = ['auto', 'it', 'en', 'es', 'fr', 'de', 'pt'];
const byId = (id) => CATALOG.find((m) => m.id === id);
const status = (dir) => dl.statusFor(dir, CATALOG);

// ---------- tempi e .srt (identici allo script originale) ----------
// Python arrotonda "al pari" sui .5 esatti (round half to even): lo replico per avere file identici
function roundHalfEven(x) { const f = Math.floor(x), d = x - f; return d > 0.5 ? f + 1 : d < 0.5 ? f : (f % 2 === 0 ? f : f + 1); }
const p2 = (n) => String(n).padStart(2, '0'), p3 = (n) => String(n).padStart(3, '0');
function fmtTime(t) {
  t = Math.max(t, 0);
  let ms = roundHalfEven(t * 1000);
  const h = Math.floor(ms / 3600000); ms %= 3600000;
  const m = Math.floor(ms / 60000); ms %= 60000;
  const s = Math.floor(ms / 1000); ms %= 1000;
  return `${p2(h)}:${p2(m)}:${p2(s)},${p3(ms)}`;
}

// words: [[inizio, fine, testo], ...]  ->  testo .srt con perSub parole per sottotitolo
function buildSrt(words, perSub, fillGaps) {
  const chunks = [];
  for (let i = 0; i < words.length; i += perSub) {
    const g = words.slice(i, i + perSub);
    chunks.push([g[0][0], g[g.length - 1][1], g.map((w) => w[2]).join(' ')]);
  }
  // evita lo sfarfallio: il sottotitolo resta fino all'inizio del successivo se la pausa e breve (< 0.5 s)
  if (fillGaps) {
    for (let k = 0; k < chunks.length - 1; k++) {
      const gap = chunks[k + 1][0] - chunks[k][1];
      if (gap > 0 && gap < 0.5) chunks[k][1] = chunks[k + 1][0];
    }
  }
  const lines = [];
  chunks.forEach(([start, end, text], idx) => {
    if (end - start < 0.15) end = start + 0.15;
    lines.push(`${idx + 1}\n${fmtTime(start)} --> ${fmtTime(end)}\n${text}\n`);
  });
  return lines.join('\n');
}

// ---------- uscita di whisper-cli ----------
// JSON di whisper.cpp con "-ml 1 -sow": un elemento per parola, con i tempi in millisecondi
function parseWords(data) {
  const items = (data && data.transcription) || [];
  const words = [];
  for (const it of items) {
    const raw = String(it && it.text != null ? it.text : '');
    const text = raw.trim();
    if (!text) continue;
    if (/^[\[(].*[\])]$/.test(text) || /^<\|.*\|>$/.test(text)) continue;     // [MUSICA], (applausi), [BLANK_AUDIO], <|...|>
    const from = it.offsets && Number(it.offsets.from) / 1000, to = it.offsets && Number(it.offsets.to) / 1000;
    if (!isFinite(from) || !isFinite(to)) continue;
    const prev = words[words.length - 1];
    if (prev && !/^\s/.test(raw)) { prev[2] += text; prev[1] = Math.max(prev[1], to); continue; }   // punteggiatura o pezzo di parola senza spazio davanti
    words.push([from, Math.max(to, from), text]);
  }
  return words;
}

const parseProgress = (line) => { const m = /progress\s*=\s*(\d+)\s*%/i.exec(String(line)); return m ? Math.min(100, +m[1]) : null; };

// Quali opzioni conosce questa versione di whisper-cli (dal suo testo di aiuto)
function helpCaps(text) {
  const h = String(text || '');
  return { json: /(^|\s)-oj\b|--output-json\b/.test(h), maxLen: /(^|\s)-ml\b|--max-len\b/.test(h), sow: /(^|\s)-sow\b|--split-on-word\b/.test(h),
    progress: /(^|\s)-pp\b|--print-progress\b/.test(h), vad: /--vad\b/.test(h) };
}

function buildArgs({ modelPath, wavPath, outPrefix, lang, threads, vadModel, caps }) {
  const a = ['-m', modelPath, '-f', wavPath, '-l', lang, '-oj', '-of', outPrefix, '-ml', '1'];
  if (!caps || caps.sow !== false) a.push('-sow');
  if (!caps || caps.progress !== false) a.push('-pp');
  if (threads) a.push('-t', String(threads));
  if (vadModel) a.push('--vad', '--vad-model', vadModel);
  return a;
}

module.exports = { CATALOG, VAD, LANGS, byId, status, fmtTime, buildSrt, parseWords, parseProgress, helpCaps, buildArgs, roundHalfEven };
