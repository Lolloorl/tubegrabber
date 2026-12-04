'use strict';
// Sottotitoli: video/audio -> file .srt con 1 o 2 parole per sottotitolo (come lo script "Sottotitoli Veloci").
window.Tools = window.Tools || {};
window.Tools.subs = function (ctx) {
  const el = ctx.el, dock = ctx.dock, api = ctx.api, S = ctx.settings;
  const EXT = ['mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma'];
  const STATE = { running: ['In corso…', 'st-run'], ok: ['Fatto', 'st-ok'], error: ['Errore', 'st-error'], cancelled: ['Annullato', 'st-warn'] };
  let files = [], info = { models: [], engine: { found: true, caps: null } }, downloading = false, per = S.subsPer === 1 ? 1 : 2;
  const states = new Map();

  // ----- file
  const ul = el('list');
  function render() {
    ul.textContent = '';
    for (const f of files) {
      const li = document.createElement('li');
      li.innerHTML = '<span class="nm"></span><span class="st"></span><button class="rm" title="Rimuovi" aria-label="Rimuovi">✕</button>';
      li.querySelector('.nm').textContent = ctx.baseName(f); li.querySelector('.nm').title = f;
      const st = states.get(f); if (st) { const s = li.querySelector('.st'); s.textContent = STATE[st][0]; s.classList.add(STATE[st][1]); }
      li.querySelector('.rm').addEventListener('click', () => { files = files.filter((x) => x !== f); render(); });
      ul.appendChild(li);
    }
  }
  ctx.makeDrop(el('drop'), (paths) => {
    for (const p of paths) if (EXT.includes(p.split('.').pop().toLowerCase()) && !files.includes(p)) files.push(p);
    states.clear(); render();
  }, { filters: [{ name: 'Video e audio', extensions: EXT }] });

  // ----- opzioni (ricordate a ogni avvio)
  const seg = el('persub');
  const showPer = () => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === per));
  seg.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; per = Number(b.dataset.v); ctx.saveSettings({ subsPer: per }); showPer(); });
  showPer();
  el('lang').value = S.subsLang || 'it'; el('fill').checked = S.subsFill !== false; el('vad').checked = S.subsVad !== false; el('side').checked = S.subsSide !== false;
  el('lang').addEventListener('change', () => ctx.saveSettings({ subsLang: el('lang').value }));
  el('fill').addEventListener('change', () => ctx.saveSettings({ subsFill: el('fill').checked }));
  el('vad').addEventListener('change', () => ctx.saveSettings({ subsVad: el('vad').checked }));
  el('side').addEventListener('change', () => ctx.saveSettings({ subsSide: el('side').checked }));

  // ----- motore e modelli
  const sel = el('model'), cur = () => info.models.find((m) => m.id === sel.value);
  function renderEngine() {
    const e = info.engine, w = el('enginewarn'); let msg = '';
    if (!e.found) msg = 'Il motore di trascrizione (whisper-cli) non è presente in questa installazione: i sottotitoli non possono partire.';
    else if (e.error) msg = 'Il motore di trascrizione non si avvia: ' + e.error;
    else if (e.caps && (!e.caps.json || !e.caps.maxLen)) msg = 'Questa versione di whisper-cli è troppo vecchia: serve la più recente.';
    w.hidden = !msg; w.textContent = msg;
    const noVad = !!(e.caps && !e.caps.vad); el('vad').disabled = noVad; if (noVad) el('vad').parentElement.title = 'Questa versione del motore non supporta il rilevatore di silenzi';
  }
  function fillSelect() {
    const keep = sel.value || S.subsModel || 'small'; sel.textContent = '';
    for (const m of info.models) { const o = document.createElement('option'); o.value = m.id; o.textContent = `${m.name}${m.installed ? '  ✓' : ''}`; sel.appendChild(o); }
    sel.value = info.models.some((m) => m.id === keep) ? keep : 'small';
  }
  function renderModel() {
    const m = cur(); if (!m) return;
    const size = m.sizeMB >= 1000 ? `${(m.sizeMB / 1000).toFixed(1)} GB` : `${m.sizeMB} MB`;
    const i = el('modelinfo'); i.textContent = m.installed ? '✓ Installato' : `Da scaricare (circa ${size}, una volta sola)`; i.className = m.installed ? 'ok' : '';
    el('mdl-get').hidden = m.installed || downloading; el('mdl-cancel').hidden = !downloading; el('mdl-del').hidden = !m.installed || downloading;
    el('mdl-desc').textContent = m.desc; sel.disabled = downloading;
  }
  async function refresh() { info = await api.listWhisper(); fillSelect(); renderModel(); renderEngine(); }
  sel.addEventListener('change', () => { ctx.saveSettings({ subsModel: sel.value }); renderModel(); });
  refresh();

  const off = api.onWhisperProgress((p) => {
    if (!ctx.root.isConnected) { off(); return; }
    if (!cur() || p.id !== cur().id || !(p.state === 'start' || p.state === 'progress')) return;
    el('mdl-progress').hidden = false;
    const mb = (n) => (n / 1e6).toFixed(0);
    if (p.total) { el('mdl-bar').style.transform = `scaleX(${Math.min(1, p.received / p.total)})`; el('modelinfo').textContent = `Scarico… ${mb(p.received)} / ${mb(p.total)} MB`; }
    else { el('mdl-bar').style.transform = 'scaleX(0.05)'; el('modelinfo').textContent = `Scarico… ${mb(p.received)} MB`; }
  });
  el('mdl-get').addEventListener('click', async () => {
    const m = cur(); if (!m) return;
    downloading = true; renderModel(); el('mdl-progress').hidden = false; el('mdl-bar').style.transform = 'scaleX(0)';
    dock.setStatus(`Scarico il modello "${m.name}"…`, 'info');
    const r = await api.downloadWhisper(m.id);
    downloading = false; el('mdl-progress').hidden = true; await refresh();
    dock.setStatus(r.ok ? 'Modello scaricato: ora puoi creare i sottotitoli.' : r.error, r.ok ? 'ok' : (r.cancelled ? 'warn' : 'error'));
  });
  el('mdl-cancel').addEventListener('click', () => { const m = cur(); if (m) api.cancelWhisper(m.id); });
  el('mdl-del').addEventListener('click', async () => {
    const m = cur(); if (!m || !confirm(`Eliminare il modello "${m.name}"? Potrai riscaricarlo quando vuoi.`)) return;
    await api.removeWhisper(m.id); await refresh(); dock.setStatus('Modello eliminato.', 'info');
  });

  // ----- avvio
  el('go').addEventListener('click', () => {
    const m = cur();
    if (!files.length) { dock.setStatus('Aggiungi prima un video o un file audio.', 'error'); return; }
    if (!info.engine.found) { dock.setStatus('Il motore di trascrizione non è presente in questa installazione.', 'error'); return; }
    if (!m || !m.installed) { dock.setStatus('Scarica prima il modello (pulsante "Scarica modello").', 'error'); return; }
    states.clear(); render(); el('preview').hidden = true;
    dock.start('subs', { files, model: m.id, lang: el('lang').value, perSub: per, fillGaps: el('fill').checked, vad: el('vad').checked && !el('vad').disabled, sideBySide: el('side').checked });
  });
  ctx.onItem = (ev) => { states.set(ev.path, ev.state); render(); };
  ctx.onDone = (ev) => {
    if (ev.preview && (ev.status === 'ok' || ev.status === 'warn')) {
      el('prevcap').textContent = `Anteprima di ${ctx.baseName(ev.outputs[0])}${ev.outputs.length > 1 ? ` (primo di ${ev.outputs.length} file)` : ''}`;
      el('prevtext').textContent = ev.preview; el('preview').hidden = false;
    }
    if (ev.status === 'ok') { files = []; states.clear(); render(); }
  };

  // ----- diagnostica
  let report = '';
  el('check').addEventListener('click', async () => {
    const out = el('diagout'); out.hidden = false; out.textContent = 'Controllo…'; el('diagcopy').hidden = true;
    await refresh(); const i = await api.info(), e = info.engine;
    const lines = [`TubeGrabber ${i.version} (${i.platform})`, `Motore whisper-cli: ${e.found ? 'trovato' : 'NON TROVATO'}${e.error ? ' · errore: ' + e.error : ''}`];
    if (e.caps) lines.push(`Opzioni: json=${e.caps.json} · parola per parola=${e.caps.maxLen && e.caps.sow} · avanzamento=${e.caps.progress} · silenzi (VAD)=${e.caps.vad}`, `Aiuto: ${e.caps.help || '-'}`);
    lines.push('Modelli: ' + info.models.map((m) => `${m.id}${m.installed ? ' ✓' : ''}`).join(', '));
    report = lines.join('\n'); out.textContent = report; el('diagcopy').hidden = false;
  });
  el('diagcopy').addEventListener('click', async () => { await api.copyText(report); el('diagcopy').textContent = 'Copiato!'; setTimeout(() => { el('diagcopy').textContent = 'Copia rapporto'; }, 2000); });
};
