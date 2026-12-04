'use strict';
// Sottotitoli: video/audio -> audio 16 kHz (ffmpeg) -> whisper-cli (parola per parola) -> file .srt con 1-2 parole per sottotitolo
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('./common');
const { run } = require('./runner');
const { ffmpeg, lastError } = require('./ffrun');
const W = require('./whisper');

const EXT = ['mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma'];
const rmrf = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* ok */ } };

async function runSubs(job, p, emit, ctx) {
  const files = (p.files || []).filter((f) => typeof f === 'string' && fs.existsSync(f) && EXT.includes(path.extname(f).slice(1).toLowerCase()));
  if (!files.length) return C.fail('Aggiungi almeno un video o un file audio.');
  if (!ctx.bins.ffmpeg) return C.missing('ffmpeg');
  if (!ctx.bins.whisper) return C.fail('Il motore di trascrizione (whisper-cli) non è presente in questa installazione. Reinstalla l\'app dall\'ultima versione.');
  const entry = W.byId(p.model || 'small');
  if (!entry) return C.fail('Modello non valido.');
  if (!ctx.whisper || !ctx.whisper.isInstalled(entry.id)) return C.fail(`Prima scarica il modello "${entry.name}" (pulsante "Scarica modello").`);

  const caps = await ctx.whisper.caps();
  if (caps.error) return C.fail('Non riesco ad avviare il motore di trascrizione: ' + caps.error);
  if (!caps.json || !caps.maxLen) return C.fail('Questa versione di whisper-cli è troppo vecchia (manca l\'uscita parola per parola). Serve la più recente.');

  const lang = W.LANGS.includes(p.lang) ? p.lang : 'auto';
  const perSub = Number(p.perSub) === 1 ? 1 : 2;
  const fillGaps = p.fillGaps !== false;
  const sideBySide = p.sideBySide !== false;
  if (!sideBySide && !C.ensureDir(p.outDir)) return C.fail('La cartella di output non esiste e non si riesce a crearla.');
  const threads = Math.max(1, Math.min(8, os.cpus().length - 1));

  // rilevatore di silenzi (come vad_filter dello script originale): facoltativo, se manca si va avanti senza
  let useVad = false;
  if (p.vad !== false && caps.vad) {
    emit({ type: 'status', level: 'info', text: 'Preparo il rilevatore di silenzi…' });
    useVad = await ctx.whisper.ensureVad();
  }

  const log = [], outputs = []; let ok = 0, errors = 0, lastErr = '', preview = '', note = '';
  for (let i = 0; i < files.length && !job.cancelled; i++) {
    const f = files[i], base = path.basename(f), { name } = path.parse(f);
    const pfx = files.length > 1 ? `[${i + 1}/${files.length}] ` : '';
    const frac = (x) => (i + x) / files.length;
    const work = fs.mkdtempSync(path.join(ctx.whisper.dir, 'work-')), wb = path.basename(work);
    emit({ type: 'item', path: f, state: 'running' });
    const fail = (msg) => { errors++; lastErr = `${base}: ${msg}`; emit({ type: 'item', path: f, state: 'error' }); };
    try {
      // 1) audio mono 16 kHz
      emit({ type: 'status', level: 'info', text: `${pfx}Preparo l'audio: ${base}` }); emit({ type: 'progress', value: frac(0.01) });
      const wav = path.join(work, 'audio.wav'), flog = [];
      const r1 = await ffmpeg(job, ctx.bins.ffmpeg, ['-hide_banner', '-y', '-i', f, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], { log: flog });
      log.push(...flog.slice(-6));
      if (job.cancelled) break;
      if (r1.error === 'ENOENT') return C.missing('ffmpeg');
      if (r1.code !== 0 || !fs.existsSync(wav)) { fail(/does not contain any stream|no audio|matches no streams/i.test(flog.join('\n')) ? 'il file non contiene audio' : (lastError(flog) || 'impossibile leggere l\'audio')); continue; }

      // 2) trascrizione parola per parola (percorsi relativi e semplici: funzionano anche con nomi utente con accenti)
      const prefix = `${wb}/out`;
      const attempt = async (vad) => {
        const args = W.buildArgs({ modelPath: entry.file, wavPath: `${wb}/audio.wav`, outPrefix: prefix, lang, threads, vadModel: vad ? W.VAD.file : null, caps });
        const res = await run(job, ctx.bins.whisper, args, (line) => {
          log.push(line);
          const pc = W.parseProgress(line);
          if (pc != null) { emit({ type: 'progress', value: frac(0.05 + 0.93 * pc / 100), text: `${pfx}Trascrivo ${base} · ${pc}%` }); }
        }, { cwd: ctx.whisper.dir });
        return res;
      };
      emit({ type: 'status', level: 'info', text: `${pfx}Trascrivo: ${base}` });
      let res = await attempt(useVad);
      if (!job.cancelled && res.code !== 0 && useVad) {           // se il rilevatore di silenzi da problemi, si riprova senza
        note = ' (senza rilevatore di silenzi)'; emit({ type: 'status', level: 'warn', text: `${pfx}Riprovo senza rilevatore di silenzi…` });
        res = await attempt(false);
      }
      if (job.cancelled) break;
      if (res.error === 'ENOENT') return C.fail('Il motore di trascrizione non si avvia (file mancante).');
      if (res.code !== 0) { fail(log.filter((l) => /(error|failed|cannot|unable|invalid|unknown)/i.test(l)).slice(-1)[0] || `whisper-cli ha terminato con codice ${res.code}`); continue; }

      // 3) .srt
      let words = [];
      try { words = W.parseWords(JSON.parse(fs.readFileSync(path.join(work, 'out.json'), 'utf8'))); }
      catch (e) { fail('risultato della trascrizione non leggibile'); continue; }
      if (!words.length) { fail('nessun parlato rilevato nel video'); continue; }
      const srt = W.buildSrt(words, perSub, fillGaps);
      const outDir = sideBySide ? path.dirname(f) : p.outDir;
      const wanted = path.join(outDir, `${name}.srt`), out = C.uniquePath(wanted);
      fs.writeFileSync(out, srt, 'utf8');
      if (out !== wanted) note = ' (esisteva già un .srt: ne ho creato uno nuovo senza sovrascriverlo)';
      ok++; outputs.push(out); emit({ type: 'item', path: f, state: 'ok' });
      if (!preview) preview = srt.split('\n\n').slice(0, 5).join('\n\n');
      emit({ type: 'progress', value: frac(1) });
    } catch (e) { fail(e.message || String(e)); }
    finally { rmrf(work); }
  }
  ctx.writeLog('sottotitoli', log);
  const s = C.summarize(job, ok, errors, lastErr, 'Sottotitoli');
  if (s.status === 'ok') s.message = ok === 1 ? `Fatto: ${path.basename(outputs[0])}${note}` : `${ok} file di sottotitoli creati${note}.`;
  s.outputs = outputs; s.preview = preview;
  if (outputs.length) s.openDir = path.dirname(outputs[0]);
  return s;
}

module.exports = { subs: runSubs };
