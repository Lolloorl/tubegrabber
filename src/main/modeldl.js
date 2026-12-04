'use strict';
// Scarico di file grandi (modelli) con avanzamento, annullamento e controlli di integrità di base.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const modelFile = (dir, entry) => path.join(dir, entry.file);
// una dimensione molto inferiore all'attesa indica un file incompleto o una pagina di errore
const plausible = (entry, bytes) => bytes >= entry.sizeMB * 1e6 * 0.5;

function statusFor(dir, catalog) {
  return catalog.map((m) => {
    let bytes = 0; try { bytes = fs.statSync(modelFile(dir, m)).size; } catch (_) { /* non scaricato */ }
    return { id: m.id, name: m.name, sizeMB: m.sizeMB, desc: m.desc, installed: plausible(m, bytes), bytes };
  });
}

function removeFile(dir, entry) {
  for (const f of [modelFile(dir, entry), modelFile(dir, entry) + '.part']) { try { fs.rmSync(f, { force: true }); } catch (_) { /* ok */ } }
}

async function download(entry, { dir, fetchFn, onProgress, signal }) {
  fs.mkdirSync(dir, { recursive: true });
  const final = modelFile(dir, entry), part = final + '.part';
  const cleanup = () => { try { fs.rmSync(part, { force: true }); } catch (_) { /* ok */ } };
  const res = await fetchFn(entry.url, { signal, redirect: 'follow' });
  if (!res.ok) throw new Error(`il server ha risposto HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(part), hash = crypto.createHash('sha256');
  let received = 0;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value); received += value.length;
      if (!out.write(value)) await new Promise((r) => out.once('drain', r));
      if (onProgress) onProgress({ received, total });
    }
  } catch (e) { out.destroy(); cleanup(); throw e; }
  await new Promise((resolve, reject) => { out.on('error', reject); out.end(resolve); });
  if (total && received !== total) { cleanup(); throw new Error('scaricamento incompleto: riprova'); }
  if (!plausible(entry, received)) { cleanup(); throw new Error(`il file scaricato è troppo piccolo (${Math.round(received / 1e6)} MB): non sembra il modello`); }
  fs.rmSync(final, { force: true }); fs.renameSync(part, final);
  return { bytes: received, sha256: hash.digest('hex') };
}

module.exports = { modelFile, plausible, statusFor, removeFile, download };
