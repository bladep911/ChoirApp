'use strict';
/* ===== Canzoniere del Coro - PWA (vanilla JS) ===== */

// ---------- Storage (IndexedDB per i canti, localStorage per il resto) ----------
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('choirapp', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('songs', { keyPath: 'id' });
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  tx(mode) { return this.db.transaction('songs', mode).objectStore('songs'); },
  all() { return new Promise(res => { const q = this.tx('readonly').getAll(); q.onsuccess = () => res(q.result); }); },
  put(songs) { return new Promise(res => { const t = this.db.transaction('songs', 'readwrite'); const s = t.objectStore('songs'); songs.forEach(x => s.put(x)); t.oncomplete = res; }); },
  del(id) { return new Promise(res => { const t = this.db.transaction('songs', 'readwrite'); t.objectStore('songs').delete(id); t.oncomplete = res; }); },
  clear() { return new Promise(res => { const t = this.db.transaction('songs', 'readwrite'); t.objectStore('songs').clear(); t.oncomplete = res; }); }
};
const LS = {
  get(k, d) { try { const v = localStorage.getItem('ch_' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem('ch_' + k, JSON.stringify(v)); }
};

const MAX_LIST = 15;
let songs = [], meta = { liturgico: [], tematico: [] };
const settings = Object.assign({ mode: 'chords', author: true, tags: true, numbers: true, swipe: true, wake: false, bg: 'cc-white', fs: 16 }, LS.get('settings', {}));
const saveSettings = () => LS.set('settings', settings);
const favs = new Set(LS.get('favs', []));
let lists = LS.get('events', []);
const songPrefs = LS.get('songPrefs', {}); // id -> {t: trasposizione}
const filt = { q: '', lit: '', tem: '' };

// ---------- Utilità ----------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const byId = id => songs.find(s => s.id === id);
function toast(m) { const t = $('#toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(toast.h); toast.h = setTimeout(() => t.style.display = 'none', 2200); }
function applyTheme() {
  document.body.classList.remove('cc-white', 'cc-light', 'cc-sepia', 'cc-dark');
  document.body.classList.add(settings.bg);
  document.documentElement.style.setProperty('--fs', settings.fs + 'px');
}

// ---------- Accordi: trasposizione (notazione italiana) ----------
const SCALE = ['DO', 'DO#', 'RE', 'RE#', 'MI', 'FA', 'FA#', 'SOL', 'SOL#', 'LA', 'LA#', 'SI'];
const FLAT = { REB: 'DO#', MIB: 'RE#', SOLB: 'FA#', LAB: 'SOL#', SIB: 'LA#', DOB: 'SI', FAB: 'MI' };
const FLATNAME = { 'DO#': 'REb', 'RE#': 'MIb', 'FA#': 'FA#', 'SOL#': 'LAb', 'LA#': 'SIb' };
function noteIdx(n) {
  let u = n.toUpperCase();
  if (FLAT[u]) u = FLAT[u];
  return SCALE.indexOf(u);
}
function transposeChord(ch, n) {
  if (!n) return ch;
  return ch.split('/').map((part, i) => {
    const m = part.match(/^(\(?)(DO|RE|MI|FA|SOL|LA|SI)([#b]?)(.*)$/i);
    if (!m) return part;
    const idx = noteIdx(m[2] + m[3]);
    if (idx < 0) return part;
    let name = SCALE[(idx + n + 120) % 12];
    if (n < 0 && FLATNAME[name] && name !== 'FA#') name = FLATNAME[name]; // bemolle scendendo
    const out = i > 0 && /[a-z]/.test(m[2]) ? name[0] + name.slice(1).toLowerCase() : name;
    return m[1] + out + m[4];
  }).join('/');
}

// ---------- Parser ChordPro -> HTML ----------
// Supporta: [DO] accordi, {sov}/{eov}, {soc}/{eoc}, {c:testo}, {start_verse}/{end_verse}, {start_chorus}/{end_chorus}
function renderSong(src, t) {
  const open = /^\{(sov|start_verse|start_verse_num|soc|start_chorus|start_bridge)\}$/i;
  const close = /^\{(eov|end_verse|end_verse_num|eoc|end_chorus|end_bridge)\}$/i;
  let html = '', cur = null; // cur = 'verse' | 'chorus'
  const closeBlock = () => { if (cur) { html += '</div>'; cur = null; } };
  for (const raw of String(src || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (open.test(line)) { closeBlock(); cur = /soc|chorus/i.test(line) ? 'chorus' : 'verse'; html += `<div class="${cur === 'chorus' ? 'verse chorus' : 'verse'}">`; continue; }
    if (close.test(line)) { closeBlock(); continue; }
    const c = line.match(/^\{c(?:omment)?:\s*(.*?)\}$/i);
    if (c) { html += `<div class="cm">${esc(c[1])}</div>`; continue; }
    if (/^\{.*\}$/.test(line)) continue;
    if (!line) { if (!cur) html += '<div style="height:.7em"></div>'; continue; }
    const parts = raw.split(/\[([^\]]*)\]/); // testo, accordo, testo, accordo...
    let h = '';
    if (parts[0]) h += `<span class="seg">${esc(parts[0])}</span>`;
    for (let i = 1; i < parts.length; i += 2) {
      const txt = parts[i + 1] || '';
      h += `<span class="seg${txt.trim() ? '' : ' cs'}"><span class="chr">${esc(transposeChord(parts[i], t))}</span>${esc(txt) || '&nbsp;'}</span>`;
    }
    html += `<p class="ln">${h}</p>`;
  }
  closeBlock();
  return html;
}
const stripChords = s => String(s || '').replace(/\[[^\]]*\]/g, '');

// ---------- Import ChordPro ----------
function parseChordProFile(text, nextId) {
  const dir = n => (text.match(new RegExp('\\{(?:' + n + ')\\s*:\\s*(.*?)\\}', 'i')) || [])[1] || '';
  const body = text.replace(/^\{(?:title|t|subtitle|st|artist|composer|a)\s*:.*\}\s*$/gim, '').trim();
  return { id: nextId, num: nextId, title: dir('title|t') || 'Senza titolo', author: dir('subtitle|st|artist|composer|a'), liturgico: [], tematico: [], youtube: '', chordpro: body };
}

// ---------- Router ----------
const routes = [];
function route(re, fn) { routes.push([re, fn]); }
function go() {
  stopAuto();
  if (Cloud.enabled && !Cloud.isApproved) { gateView(); return; }
  updateChrome();
  const h = location.hash.replace(/^#!?/, '') || 'all';
  document.body.classList.remove('open');
  for (const [re, fn] of routes) { const m = h.match(re); if (m) { fn(...m.slice(1)); return; } }
  location.hash = '#all';
}
function setChrome({ title, subtitle = '', back, tabs = true, tab = '', actions = '' }) {
  $('#title').innerHTML = subtitle
    ? `<span class="nav-t">${esc(title)}</span><small class="nav-s">${esc(subtitle)}</small>`
    : esc(title);
  $('#navBtn').textContent = back ? '←' : '☰';
  $('#navBtn').dataset.back = back || '';
  $('#navActions').innerHTML = actions;
  document.body.classList.toggle('no-tabs', !tabs);
  document.querySelectorAll('#tabs a').forEach(a => a.classList.toggle('active', a.dataset.tab === tab));
  window.scrollTo(0, 0);
}
$('#navBtn').onclick = () => { const b = $('#navBtn').dataset.back; if (b) { b === 'back' ? history.back() : location.hash = b; } else document.body.classList.toggle('open'); };
$('#overlay').onclick = () => document.body.classList.remove('open');
window.addEventListener('hashchange', go);

// ---------- Lista canti ----------
let baseFilter = () => true, lastListHash = '#all';
function matches(s, skip) {
  if (!baseFilter(s)) return false;
  if (filt.q) {
    const q = norm(filt.q);
    if (!(norm(s.title).includes(q) || norm(s.author).includes(q) || String(s.num) === q || norm(s.altTitle).includes(q))) return false;
  }
  if (skip !== 'lit' && filt.lit && !(s.liturgico || []).includes(filt.lit)) return false;
  if (skip !== 'tem' && filt.tem && !(s.tematico || []).includes(filt.tem)) return false;
  return true;
}
function cardHTML(s, extra = '', note = '') {
  const sub = [note && ('\u{1F4DD} ' + note), settings.author && s.author, settings.tags && [...(s.liturgico || []), ...(s.tematico || [])].join(', ')].filter(Boolean).join(' · ');
  return `<a class="card" href="#song/${s.id}${extra}"><span class="star">${favs.has(s.id) ? '★' : ''}</span><div class="b"><div class="t">${settings.numbers && s.num ? s.num + '. ' : ''}${esc(s.title)}</div><div class="s">${esc(sub)}</div></div><span class="go">›</span></a>`;
}
function pillRow(title, items, cur, key, label) {
  const cnt = v => songs.filter(s => matches(s, key) && (!v || (s[label] || []).includes(v))).length;
  const total = cnt('');
  return `<div class="filter-row"><span class="filter-lbl">${title}</span><div class="pills" data-row="${key}">` +
    ['', ...items].map(v => {
      const n = v ? cnt(v) : total;
      return `<span class="pill${cur === v ? ' on' : ''}${n === 0 && cur !== v ? ' zero' : ''}" data-k="${key}" data-v="${esc(v)}">${v ? esc(v) : 'Tutti'} (${n})</span>`;
    }).join('') + `</div></div>`;
}
function listView(onlyFav) {
  setChrome({ title: onlyFav ? 'Preferiti' : 'Coro Anime InCanto', tab: onlyFav ? 'pref' : 'all' });
  lastListHash = onlyFav ? '#pref' : '#all';
  const v = $('#view');
  baseFilter = onlyFav ? s => favs.has(s.id) : () => true;
  if (onlyFav && !favs.size) { v.innerHTML = '<div class="empty">Nessun preferito.<br>Tocca la stella in un canto per aggiungerlo.</div>'; return; }
  v.innerHTML = `<div class="searchbar"><input id="q" type="search" placeholder="Cerca titolo, autore o numero" value="${esc(filt.q)}"></div>
    <div id="pl" class="filters"></div><div id="grid" class="grid"></div><div id="az"></div>`;
  $('#q').oninput = e => { filt.q = e.target.value; draw(); };
  v.onclick = e => { const p = e.target.closest('.pill'); if (p) { filt[p.dataset.k] = p.dataset.v; draw(); } };
  function draw() {
    const sc = {};
    v.querySelectorAll('.pills[data-row]').forEach(el => { sc[el.dataset.row] = el.scrollLeft; });
    $('#pl').innerHTML = pillRow('Liturgia', meta.liturgico, filt.lit, 'lit', 'liturgico') + pillRow('Periodo', meta.tematico, filt.tem, 'tem', 'tematico');
    v.querySelectorAll('.pills[data-row]').forEach(el => {
      if (sc[el.dataset.row]) el.scrollLeft = sc[el.dataset.row];
      el.addEventListener('wheel', e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { el.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
    });
    const list = songs.filter(s => matches(s) && (!onlyFav || favs.has(s.id))).sort((a, b) => a.title.localeCompare(b.title, 'it'));
    let html = '', last = '', letters = [];
    for (const s of list) {
      const L = norm(s.title).replace(/[^a-z0-9]/g, '').charAt(0).toUpperCase() || '#';
      if (L !== last) { last = L; letters.push(L); html += `<div class="letter-h" id="L${L}">${L}</div>`; }
      html += cardHTML(s);
    }
    $('#grid').innerHTML = html || '<div class="empty" style="grid-column:1/-1">Nessun canto trovato</div>';
    $('#az').innerHTML = letters.map(L => `<a href="#" data-l="${L}">${L}</a>`).join('');
    $('#az').onclick = e => { e.preventDefault(); const a = e.target.closest('a'); if (a) $('#L' + a.dataset.l)?.scrollIntoView({ block: 'center' }); };
  }
  draw();
}
route(/^all$/, () => listView(false));
route(/^pref$/, () => listView(true));

// ---------- Canto ----------
let auto = { timer: null, speed: 1 };
function stopAuto() { clearInterval(auto.timer); auto.timer = null; document.body.classList.remove('has-player'); }
route(/^song\/(\d+)(?:\/list\/(\w+))?$/, (id, listId) => {
  id = +id;
  const s = byId(id);
  if (!s) { location.hash = '#all'; return; }
  const list = listId && lists.find(l => l.id === listId);
  const pos = list ? list.songs.indexOf(id) : -1;
  const pref = songPrefs[id] || (songPrefs[id] = { t: 0 });
  const back = list ? '#setlist/' + list.id : lastListHash;
  const star = () => favs.has(id) ? '★' : '☆';
  setChrome({ title: s.title, subtitle: s.author || (list ? list.name : ''), back, tabs: false, actions: `${isAdmin() ? `<button id="addEv" title="Aggiungi a un evento">＋</button><a href="#song-edit/${id}/from/song" title="Modifica canto">✎</a>` : ''}<button id="fav">${star()}</button>${s.youtube ? `<a href="https://www.youtube.com/watch?v=${esc(s.youtube)}" target="_blank" rel="noopener">▶</a>` : ''}` });
  const hasChords = /\[[^\]]+\]/.test(s.chordpro || '');
  const tagItems = [
    ...(list ? [`📅 ${list.name}`] : []),
    ...(s.liturgico || []),
    ...(s.tematico || []),
    ...(list && list.notes && list.notes[pos] ? [`📝 ${list.notes[pos]}`] : [])
  ];
  $('#view').innerHTML = `
    ${tagItems.length || hasChords ? `<div class="song-meta">
      <div class="tags">${tagItems.map(t => `<span>${esc(t)}</span>`).join('')}</div>
      ${hasChords ? '<div class="mode"><button id="mC">Accordi</button><button id="mT">Testo</button></div>' : ''}
    </div>` : ''}
    <div id="assets"></div><div id="song"></div>
    <div id="miniPlayer" class="mini-player"><div class="mp-head"><span id="mpTitle"></span><button id="mpClose" aria-label="Chiudi">×</button></div><audio id="mpAudio" controls></audio></div>
    <div class="auto"><button id="aSlow">«</button><button id="aPlay">▶ Autoscroll</button><button id="aFast">»</button></div>
    <div class="song-foot">
      <span class="fz">${pos > 0 ? '<button id="prev">‹</button>' : ''}<button id="fD" style="font-size:12px">A</button><button id="fU" style="font-size:20px">A</button></span>
      ${hasChords ? '<span class="tr"><button id="tD">−</button><span id="tV"></span><button id="tU">+</button></span>' : ''}
      <span class="fr"><button id="full">⛶</button>${list && pos < list.songs.length - 1 ? '<button id="next">›</button>' : ''}</span>
    </div>`;
  const song = $('#song');
  const draw = () => {
    song.innerHTML = renderSong(s.chordpro, pref.t);
    song.classList.toggle('text-only', !hasChords || settings.mode === 'text');
    if (hasChords) {
      $('#mC').classList.toggle('on', settings.mode !== 'text'); $('#mT').classList.toggle('on', settings.mode === 'text');
      $('#tV').textContent = (pref.t > 0 ? '+' : '') + pref.t;
    }
    LS.set('songPrefs', songPrefs);
  };
  if (s.assets && s.assets.length && Cloud.enabled) {
    const box = $('#assets');
    const nAud = s.assets.filter(a => a.tipo === 'audio').length;
    const nPdf = s.assets.filter(a => a.tipo === 'spartito').length;
    const summary = [
      nAud ? `🎧 ${nAud} audio` : '',
      nPdf ? `📄 ${nPdf} ${nPdf === 1 ? 'spartito' : 'spartiti'}` : ''
    ].filter(Boolean).join(' · ');
    box.innerHTML = `<div class="assets-box" id="assetsBox">
      <button type="button" class="assets-toggle" id="assetsToggle"><span>${summary}</span><span class="chev">▾</span></button>
      <div class="assets-body">${s.assets.map((a, i) => `<div class="rowbtn"><span>${a.tipo === 'audio' ? '🎧' : '📄'} ${esc(a.etichetta)}</span><button type="button" class="btn" data-ai="${i}">${a.tipo === 'audio' ? 'Ascolta' : 'Apri'}</button></div>`).join('')}</div>
    </div>`;
    $('#assetsToggle').onclick = () => $('#assetsBox').classList.toggle('open');
    const mp = $('#miniPlayer'), mpAudio = $('#mpAudio'), mpTitle = $('#mpTitle');
    $('#mpClose').onclick = () => { mpAudio.pause(); mpAudio.removeAttribute('src'); mp.classList.remove('on'); document.body.classList.remove('has-player'); };
    box.onclick = async e => {
      const b = e.target.closest('[data-ai]'); if (!b) return;
      const a = s.assets[+b.dataset.ai];
      try {
        const url = await Cloud.signedUrl(a.path);
        if (a.tipo === 'audio') {
          mpTitle.textContent = '🎧 ' + a.etichetta;
          mpAudio.src = url; mpAudio.play().catch(() => {});
          mp.classList.add('on'); document.body.classList.add('has-player');
          $('#assetsBox').classList.remove('open');
        } else {
          window.open(url, '_blank', 'noopener');
        }
      } catch { toast('File non disponibile (offline?)'); }
    };
  }
  draw();
  $('#addEv') && ($('#addEv').onclick = () => openAddToEventModal(id));
  $('#fav').onclick = e => { favs.has(id) ? favs.delete(id) : favs.add(id); LS.set('favs', [...favs]); e.target.textContent = star(); };
  $('#mC') && ($('#mC').onclick = () => { settings.mode = 'chords'; saveSettings(); draw(); });
  $('#mT') && ($('#mT').onclick = () => { settings.mode = 'text'; saveSettings(); draw(); });
  $('#tD') && ($('#tD').onclick = () => { pref.t = pref.t - 1; if (pref.t < -11) pref.t = 0; draw(); });
  $('#tU') && ($('#tU').onclick = () => { pref.t = pref.t + 1; if (pref.t > 11) pref.t = 0; draw(); });
  $('#fD').onclick = () => { settings.fs = Math.max(10, settings.fs - 1); saveSettings(); applyTheme(); };
  $('#fU').onclick = () => { settings.fs = Math.min(40, settings.fs + 1); saveSettings(); applyTheme(); };
  $('#full').onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();
  const nav = d => { location.hash = `#song/${list.songs[pos + d]}/list/${list.id}`; };
  $('#prev') && ($('#prev').onclick = () => nav(-1));
  $('#next') && ($('#next').onclick = () => nav(1));
  if (list && settings.swipe) {
    let x0 = null;
    song.addEventListener('touchstart', e => x0 = e.touches[0].clientX, { passive: true });
    song.addEventListener('touchend', e => { if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null; if (Math.abs(dx) > 80) { if (dx < 0 && pos < list.songs.length - 1) nav(1); else if (dx > 0 && pos > 0) nav(-1); } });
  }
  const tick = () => window.scrollBy(0, auto.speed);
  $('#aPlay').onclick = () => { if (auto.timer) { stopAuto(); $('#aPlay').textContent = '▶ Autoscroll'; } else { auto.timer = setInterval(tick, 60); $('#aPlay').textContent = '❚❚ Stop'; } };
  $('#aSlow').onclick = () => auto.speed = Math.max(.5, auto.speed - .5);
  $('#aFast').onclick = () => auto.speed = Math.min(6, auto.speed + .5);
});

// ---------- Eventi (scalette condivise, gestite dagli admin) ----------
const isAdmin = () => !Cloud.enabled || Cloud.isAdmin;
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fmtDate = d => d ? new Date(d + 'T00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
const evBadge = d => {
  if (!d) return '<div class="ev-date"><span class="d" style="font-size:20px">📅</span></div>';
  const dt = new Date(d + 'T00:00');
  const mon = dt.toLocaleDateString('it-IT', { month: 'short' }).replace('.', '');
  const yr = dt.getFullYear() !== new Date().getFullYear() ? `<span class="y">${dt.getFullYear()}</span>` : '';
  return `<div class="ev-date"><span class="d">${dt.getDate()}</span><span class="m">${esc(mon)}</span>${yr}</div>`;
};
async function reloadEvents() {
  if (!Cloud.enabled) return;
  lists = await Cloud.loadEvents(); LS.set('events', lists);
}

// Modale rapida: aggiungi canto a un evento (solo admin)
function openAddToEventModal(songId) {
  const s = byId(songId); if (!s) return;
  const today = todayISO();
  const upcoming = lists
    .filter(l => !l.date || l.date >= today)
    .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
  const m = document.createElement('div');
  m.className = 'modal-bg';
  m.innerHTML = `<div class="modal-card">
    <h3>Aggiungi a un evento</h3>
    <p style="font-size:13px;color:var(--muted);margin:0 0 8px"><b>${esc(s.title)}</b></p>
    <input id="mNote" type="text" placeholder="Nota opzionale (es. Ingresso, Tono +2)" style="width:100%;padding:8px;border:1px solid var(--bd);border-radius:6px;font-size:16px;margin-bottom:10px;background:#fff;color:#2B211C">
    ${upcoming.length ? upcoming.map(l => {
      const has = l.songs.includes(songId);
      return `<div class="rowbtn"><span><b>${esc(l.name)}</b><br><small style="color:var(--muted)">${l.date ? esc(fmtDate(l.date)) + ' · ' : ''}${l.songs.length} canti${has ? ' · ✓ Già presente' : ''}</small></span>
        <button type="button" class="btn${has ? ' sec' : ''}" data-ev="${l.id}" style="padding:6px 12px;font-size:13px">${has ? '+ Di nuovo' : '+ Aggiungi'}</button></div>`;
    }).join('') : '<div class="empty" style="padding:12px">Nessun evento in programma.</div>'}
    <div class="rowbtn" style="margin-top:10px;justify-content:space-between">
      <a class="btn sec" href="#setlist-edit/new/song/${songId}" id="mNew" style="padding:8px 12px;font-size:14px">+ Nuovo evento</a>
      <button type="button" class="btn sec" id="mClose" style="padding:8px 12px;font-size:14px">Chiudi</button>
    </div>
  </div>`;
  const close = () => m.remove();
  m.onclick = async e => {
    if (e.target === m || e.target.id === 'mClose') { close(); return; }
    if (e.target.id === 'mNew') { close(); return; }
    const b = e.target.closest('button[data-ev]'); if (!b) return;
    const l = lists.find(x => x.id === b.dataset.ev); if (!l) return;
    const updated = { ...l, songs: [...l.songs, songId], notes: [...(l.notes || l.songs.map(() => '')), $('#mNote').value.trim()] };
    try {
      if (Cloud.enabled) { await Cloud.saveEvent(updated); await reloadEvents(); }
      else { Object.assign(l, updated); LS.set('events', lists); }
      toast('Aggiunto a ' + l.name); close();
    } catch (err) { toast('Errore: ' + err.message); }
  };
  document.body.appendChild(m);
}

let eventQ = '';
route(/^setlists$/, () => {
  setChrome({ title: 'Eventi', tab: 'setlists' });
  $('#view').innerHTML = `
    <div class="manage-bar">
      <input id="evq" type="search" placeholder="Cerca evento…" value="${esc(eventQ)}">
      ${isAdmin() ? '<a class="btn" href="#setlist-edit/new">+ Nuovo evento</a>' : ''}
    </div>
    <div id="evBody"></div>`;
  const card = (l, isPast) => {
    const sub = [l.songs.length + (l.songs.length === 1 ? ' canto' : ' canti'), l.note && l.note.split('\n')[0]].filter(Boolean).join(' · ');
    return `<div class="ev-card${isPast ? ' past' : ''}" data-open="${l.id}" style="cursor:pointer">
      ${evBadge(l.date)}
      <div class="b"><div class="t">${esc(l.name)}</div><div class="s">${esc(sub)}</div></div>
      ${isAdmin() ? `<div class="ev-acts"><a href="#setlist-edit/dup/${l.id}" title="Duplica evento" onclick="event.stopPropagation()">⧉</a><a href="#setlist-edit/${l.id}" title="Modifica evento" onclick="event.stopPropagation()">✎</a></div>` : '<span class="go" style="color:var(--muted)">›</span>'}
    </div>`;
  };
  const draw = () => {
    const q = norm(eventQ), today = todayISO();
    const filtered = lists.filter(l => !q || norm(l.name).includes(q) || norm(l.note).includes(q));
    const upcoming = filtered.filter(l => !l.date || l.date >= today).sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
    const past = filtered.filter(l => l.date && l.date < today).sort((a, b) => b.date.localeCompare(a.date));
    let html = '';
    if (upcoming.length) {
      html += `<div class="ev-sec">Prossimi eventi (${upcoming.length})</div>` + upcoming.map(l => card(l, false)).join('');
    }
    if (past.length) {
      const openPast = !upcoming.length || !!q;
      html += `<div class="assets-box${openPast ? ' open' : ''}" id="pastBox" style="margin:12px 8px">
        <button type="button" class="assets-toggle" id="pastToggle"><span>Eventi passati (${past.length})</span><span class="chev">▾</span></button>
        <div class="assets-body" style="padding:4px 0 8px">${past.map(l => card(l, true)).join('')}</div>
      </div>`;
    }
    $('#evBody').innerHTML = html || '<div class="empty">Nessun evento in programma.</div>';
    $('#pastToggle') && ($('#pastToggle').onclick = () => $('#pastBox').classList.toggle('open'));
  };
  $('#evq').oninput = e => { eventQ = e.target.value; draw(); };
  $('#evBody').onclick = e => {
    if (e.target.closest('.ev-acts') || e.target.closest('.assets-toggle')) return;
    const c = e.target.closest('.ev-card[data-open]');
    if (c) location.hash = '#setlist/' + c.dataset.open;
  };
  draw();
});

route(/^setlist\/(\w+)$/, id => {
  const l = lists.find(x => x.id === id);
  if (!l) { location.hash = '#setlists'; return; }
  setChrome({ title: l.name, back: '#setlists', tab: 'setlists', actions: isAdmin() ? `<a href="#setlist-edit/${l.id}" title="Modifica evento">✎</a>` : '' });
  const validSongs = l.songs.map((sid, i) => ({ s: byId(sid), note: (l.notes || [])[i] || '', pos: i })).filter(x => x.s);
  $('#view').innerHTML = `
    <div class="ev-head">
      <div class="info">
        <div class="dt">${l.date ? esc(fmtDate(l.date)) : 'Data da definire'} · ${validSongs.length} ${validSongs.length === 1 ? 'canto' : 'canti'}</div>
        ${l.note ? `<div class="nt">${esc(l.note)}</div>` : ''}
      </div>
      ${validSongs.length ? `<a class="btn" href="#song/${validSongs[0].s.id}/list/${l.id}">▶ Inizia scaletta</a>` : ''}
    </div>
    <div class="grid" style="padding:8px">${validSongs.map((x, idx) => {
      const nAud = (x.s.assets || []).filter(a => a.tipo === 'audio').length;
      const nPdf = (x.s.assets || []).filter(a => a.tipo === 'spartito').length;
      const badges = (nAud ? `<span class="badge">🎧 ${nAud}</span>` : '') + (nPdf ? `<span class="badge">📄 ${nPdf}</span>` : '');
      const sub = [x.note && ('📝 ' + x.note), settings.author && x.s.author].filter(Boolean).join(' · ');
      return `<a class="card" href="#song/${x.s.id}/list/${l.id}"><span class="ev-num">${idx + 1}</span><div class="b"><div class="t">${esc(x.s.title)}${badges}</div><div class="s">${esc(sub)}</div></div><span class="go">›</span></a>`;
    }).join('') || '<div class="empty" style="grid-column:1/-1">Nessun canto in scaletta.</div>'}</div>`;
});

function eventEditorView({ mode, id, preSongId }) {
  if (!isAdmin()) { location.hash = '#setlists'; return; }
  const isNew = mode === 'new' || mode === 'dup';
  const orig = (mode === 'edit' || mode === 'dup') ? lists.find(x => x.id === id) : null;
  if ((mode === 'edit' || mode === 'dup') && !orig) { location.hash = '#setlists'; return; }
  const l = mode === 'edit'
    ? orig
    : {
        id: 'l' + Date.now().toString(36),
        name: mode === 'dup' ? orig.name + ' (copia)' : '',
        date: '',
        note: mode === 'dup' ? (orig.note || '') : '',
        songs: mode === 'dup' ? [...orig.songs] : (preSongId ? [preSongId] : []),
        notes: mode === 'dup' ? [...(orig.notes || [])] : (preSongId ? [''] : [])
      };
  const sel = l.songs.map((sid, i) => ({ id: sid, note: (l.notes || [])[i] || '' }));
  const returnHash = mode === 'edit' ? '#setlist/' + l.id : '#setlists';
  setChrome({ title: mode === 'edit' ? 'Modifica evento' : (mode === 'dup' ? 'Duplica evento' : 'Nuovo evento'), back: returnHash, tabs: false });
  $('#view').innerHTML = `<div class="edit-wrap">
    <div class="panel"><h3>Dettagli evento</h3>
      <input id="ln" type="text" placeholder="Nome (es. Concerto di Natale 2026) *" value="${esc(l.name)}">
      <input id="ld" type="date" value="${esc(l.date || '')}">
      <textarea id="lNote" placeholder="Note generali (es. Ritrovo ore 20:30, abito scuro)" style="min-height:68px;font-family:inherit">${esc(l.note || '')}</textarea>
    </div>
    <div class="panel"><h3>Scaletta (<span id="cnt"></span>)</h3><div id="sel"></div></div>
    <div class="panel"><h3>Aggiungi canti</h3>
      <input id="sq" type="text" placeholder="Cerca per titolo, autore o numero…">
      <div class="ev-filters">
        <select id="sLit"><option value="">Tutte le liturgie</option>${meta.liturgico.map(x => `<option>${esc(x)}</option>`).join('')}</select>
        <select id="sTem"><option value="">Tutti i periodi</option>${meta.tematico.map(x => `<option>${esc(x)}</option>`).join('')}</select>
      </div>
      <div id="res"></div>
    </div>
    ${mode === 'edit' ? '<div class="panel"><button type="button" class="btn danger" id="del">Elimina evento</button></div>' : ''}
  </div>
  <div class="edit-foot">
    <button type="button" class="btn sec" id="eCancel">Annulla</button>
    <button type="button" class="btn" id="save">Salva</button>
  </div>`;

  const drawSel = () => {
    $('#cnt').textContent = sel.length;
    $('#sel').innerHTML = sel.map((x, i) => `<div class="ev-sel-row">
      <div class="ev-sel-top">
        <span>${i + 1}. ${esc(byId(x.id)?.title || 'Canto #' + x.id)}</span>
        <button type="button" class="btn sec" data-a="up" data-i="${i}" ${i === 0 ? 'disabled style="opacity:.4"' : ''}>↑</button>
        <button type="button" class="btn sec" data-a="dn" data-i="${i}" ${i === sel.length - 1 ? 'disabled style="opacity:.4"' : ''}>↓</button>
        <button type="button" class="btn danger" data-a="rm" data-i="${i}">×</button>
      </div>
      <input type="text" data-note="${i}" value="${esc(x.note)}" placeholder="Nota canto (es. Ingresso, tono +2, solo tenori)" style="margin-top:6px">
    </div>`).join('') || '<div class="empty" style="padding:12px">Nessun canto selezionato. Cerca qui sotto per aggiungerli.</div>';
  };
  const drawRes = () => {
    const q = norm($('#sq').value), fl = $('#sLit').value, ft = $('#sTem').value;
    const inSel = new Set(sel.map(x => x.id));
    const matchesRes = songs.filter(s =>
      (!q || norm(s.title).includes(q) || norm(s.author).includes(q) || String(s.num) === q) &&
      (!fl || (s.liturgico || []).includes(fl)) &&
      (!ft || (s.tematico || []).includes(ft))
    ).sort((a, b) => a.title.localeCompare(b.title, 'it')).slice(0, 35);
    $('#res').innerHTML = matchesRes.map(s => {
      const has = inSel.has(s.id);
      return `<div class="rowbtn"><span>${esc(s.title)}${has ? ' <span class="badge">✓ in scaletta</span>' : ''}<br><small style="color:var(--muted)">${esc(s.author)}</small></span>
        <button type="button" class="btn${has ? ' sec' : ''}" data-a="add" data-id="${s.id}" style="padding:6px 12px">+</button></div>`;
    }).join('') || '<div class="empty" style="padding:12px">Nessun canto trovato</div>';
  };
  $('#sq').oninput = drawRes;
  $('#sLit').onchange = drawRes;
  $('#sTem').onchange = drawRes;
  $('#view').oninput = e => { if (e.target.dataset.note !== undefined) sel[+e.target.dataset.note].note = e.target.value; };
  $('#view').onclick = e => {
    const b = e.target.closest('button[data-a]'); if (!b) return;
    const i = +b.dataset.i, a = b.dataset.a;
    if (a === 'add') { sel.push({ id: +b.dataset.id, note: '' }); toast('Aggiunto alla scaletta'); }
    if (a === 'rm') sel.splice(i, 1);
    if (a === 'up' && i > 0) [sel[i - 1], sel[i]] = [sel[i], sel[i - 1]];
    if (a === 'dn' && i < sel.length - 1) [sel[i + 1], sel[i]] = [sel[i], sel[i + 1]];
    drawSel(); drawRes();
  };
  $('#eCancel').onclick = () => { location.replace(returnHash); };
  $('#save').onclick = async () => {
    const name = $('#ln').value.trim(); if (!name) return toast('Inserisci il nome dell\'evento');
    l.name = name; l.date = $('#ld').value || null; l.note = $('#lNote').value.trim();
    l.songs = sel.map(x => x.id); l.notes = sel.map(x => x.note.trim());
    try {
      if (Cloud.enabled) { l.id = await Cloud.saveEvent(l); await reloadEvents(); }
      else { if (isNew) lists.push(l); LS.set('events', lists); }
      toast('Evento salvato'); location.replace('#setlist/' + l.id);
    } catch (e) { toast('Errore: ' + e.message); }
  };
  $('#del') && ($('#del').onclick = async () => {
    if (!confirm(`Eliminare "${l.name}"?`)) return;
    try {
      if (Cloud.enabled) { await Cloud.deleteEvent(l.id); await reloadEvents(); }
      else { lists = lists.filter(x => x !== l); LS.set('events', lists); }
      toast('Evento eliminato'); location.replace('#setlists');
    } catch (e) { toast('Errore: ' + e.message); }
  });
  drawSel(); drawRes();
}
route(/^setlist-edit\/new(?:\/song\/(\d+))?$/, sid => eventEditorView({ mode: 'new', preSongId: sid ? +sid : null }));
route(/^setlist-edit\/dup\/(\w+)$/, id => eventEditorView({ mode: 'dup', id }));
route(/^setlist-edit\/(\w+)$/, id => eventEditorView({ mode: 'edit', id }));

// ---------- Impostazioni ----------
route(/^settings$/, () => {
  setChrome({ title: 'Impostazioni', tabs: false });
  const chk = (k, t) => `<label><input type="checkbox" data-k="${k}" ${settings[k] ? 'checked' : ''}> ${t}</label>`;
  $('#view').innerHTML = `
    <div class="panel"><h3>Contenuto</h3>
      <label><input type="radio" name="mode" value="chords" ${settings.mode !== 'text' ? 'checked' : ''}> Testo e accordi</label>
      <label><input type="radio" name="mode" value="text" ${settings.mode === 'text' ? 'checked' : ''}> Solo testo</label></div>
    <div class="panel"><h3>Lista</h3>${chk('author', 'Mostra autore')}${chk('tags', 'Mostra momento liturgico e periodo')}${chk('numbers', 'Mostra numero canto')}${chk('swipe', 'Cambio canto con swipe nelle scalette')}</div>
    <div class="panel"><h3>Generali</h3>${chk('wake', 'Mantieni acceso lo schermo')}
      <div class="rowbtn"><button class="btn sec" id="upd">Controlla aggiornamenti app</button></div></div>
    <div class="panel"><h3>Colore sfondo</h3><div class="swatches">
      ${[['cc-white', '#FAF5EC'], ['cc-light', '#E6D5BC'], ['cc-sepia', '#DFC7A0'], ['cc-dark', '#2B211C']].map(([c, col]) => `<div class="sw" data-bg="${c}" style="background:${col};${settings.bg === c ? 'border-color:#B80F0A;border-width:4px' : ''}"></div>`).join('')}</div></div>
    <div class="panel"><button class="btn danger" id="reset">Reset app</button></div>`;
  $('#view').onchange = e => {
    const t = e.target;
    if (t.name === 'mode') settings.mode = t.value;
    if (t.dataset.k) { settings[t.dataset.k] = t.checked; if (t.dataset.k === 'wake') wake(); }
    saveSettings();
  };
  $('#view').onclick = e => { const s = e.target.closest('.sw'); if (s) { settings.bg = s.dataset.bg; saveSettings(); applyTheme(); location.reload(); } };
  $('#upd').onclick = async () => { const r = await navigator.serviceWorker?.getRegistration(); if (r) { await r.update(); toast('Controllo effettuato'); } };
  $('#reset').onclick = async () => { if (confirm('Cancellare tutti i dati locali?')) { localStorage.clear(); await DB.clear(); (await caches.keys()).forEach(k => caches.delete(k)); location.reload(); } };
});

// ---------- Gestione canti (admin): lista + ricerca ----------
let manageQ = '';
route(/^import$/, () => {
  if (!isAdmin()) { location.hash = '#all'; return; }
  setChrome({ title: 'Gestione canti', tabs: false });
  let limit = 60;
  $('#view').innerHTML = `
    <div class="manage-bar">
      <input id="mq" type="search" placeholder="Cerca canto per titolo, autore o numero…" value="${esc(manageQ)}">
      <a class="btn" href="#song-new">+ Aggiungi canto</a>
    </div>
    <div id="mCount" style="padding:6px 12px 0;font-size:12px;color:var(--muted)"></div>
    <div id="mList"></div>
    <div style="padding:12px;display:flex;gap:8px;justify-content:center">
      <button class="btn sec" id="mMore" style="display:none">Mostra altri</button>
      <button class="btn sec" id="exp">Esporta JSON</button>
    </div>`;
  const draw = () => {
    const q = norm(manageQ);
    const filtered = songs
      .filter(s => !q || norm(s.title).includes(q) || norm(s.author).includes(q) || String(s.num) === q || norm(s.altTitle).includes(q))
      .sort((a, b) => a.title.localeCompare(b.title, 'it'));
    $('#mCount').textContent = `${filtered.length} canti${q ? ' trovati' : ' totali'}`;
    const slice = filtered.slice(0, limit);
    $('#mList').innerHTML = slice.map(s => {
      const nAud = (s.assets || []).filter(a => a.tipo === 'audio').length;
      const nPdf = (s.assets || []).filter(a => a.tipo === 'spartito').length;
      const badges = (nAud ? `<span class="badge">🎧 ${nAud}</span>` : '') + (nPdf ? `<span class="badge">📄 ${nPdf}</span>` : '');
      const sub = [s.author, [...(s.liturgico || []), ...(s.tematico || [])].join(', ')].filter(Boolean).join(' · ');
      return `<div class="manage-row">
        <div class="b"><div class="t">${s.num ? s.num + '. ' : ''}${esc(s.title)}${badges}</div><div class="s">${esc(sub)}</div></div>
        <a class="btn sec" href="#song-edit/${s.id}/from/manage" title="Modifica">✎</a>
        <button class="btn danger" data-d="${s.id}" title="Elimina">×</button>
      </div>`;
    }).join('') || '<div class="empty">Nessun canto trovato</div>';
    $('#mMore').style.display = filtered.length > limit ? 'inline-block' : 'none';
  };
  $('#mq').oninput = e => { manageQ = e.target.value; limit = 60; draw(); };
  $('#mMore').onclick = () => { limit += 60; draw(); };
  $('#exp').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ ...meta, songs: songs.map(({ assets, ...r }) => r) }, null, 1)], { type: 'application/json' }));
    a.download = 'songs.json'; a.click();
  };
  $('#mList').onclick = async e => {
    const b = e.target.closest('button[data-d]'); if (!b) return;
    const s = byId(+b.dataset.d);
    if (!confirm(`Eliminare "${s?.title || 'il canto'}"?`)) return;
    try {
      Cloud.enabled ? await Cloud.deleteSong(+b.dataset.d) : await DB.del(+b.dataset.d);
      Cloud.enabled ? await syncCatalog() : await load();
      toast('Canto eliminato'); draw();
    } catch (err) { toast('Errore: ' + err.message); }
  };
  draw();
});

// ---------- Editor canto condiviso (nuovo / modifica) ----------
function songEditorView(editId, returnHash) {
  if (!isAdmin()) { location.hash = '#all'; return; }
  const isNew = !editId;
  const s = isNew ? { title: '', author: '', altTitle: '', liturgico: [], tematico: [], youtube: '', chordpro: '', assets: [] } : byId(editId);
  if (!isNew && !s) { location.hash = returnHash; return; }
  const selLit = new Set(s.liturgico || []);
  const selTem = new Set(s.tematico || []);
  const nextId = () => songs.reduce((m, x) => Math.max(m, x.id), 0) + 1;
  setChrome({ title: isNew ? 'Aggiungi canto' : 'Modifica canto', back: returnHash, tabs: false });

  const chipGroup = (title, items, selected, group) =>
    `<div class="chip-group"><span class="lbl">${title}</span><div class="chip-pick">${items.map(name =>
      `<span class="pill${selected.has(name) ? ' on' : ''}" data-g="${group}" data-v="${esc(name)}">${esc(name)}</span>`
    ).join('') || '<small style="color:var(--muted)">Nessun tag disponibile</small>'}</div></div>`;

  $('#view').innerHTML = `<div class="edit-wrap">
    ${isNew ? `<div class="panel"><h3>Importa</h3>
      <p style="font-size:13px;margin:0 0 8px">Carica uno o più file <b>.json</b> o ChordPro <b>.cho / .pro / .txt</b> (accordi tra parentesi quadre, es. <code>[DO]Amen</code>).</p>
      <input type="file" id="file" multiple accept=".json,.cho,.chopro,.pro,.txt"></div>` : ''}
    <div class="panel"><h3>${isNew ? 'Nuovo canto' : 'Dettagli canto'}</h3>
      <input id="eTitle" type="text" placeholder="Titolo *" value="${esc(s.title)}">
      <input id="eAuth" type="text" placeholder="Autore" value="${esc(s.author)}">
      <input id="eAlt" type="text" placeholder="Titolo alternativo / parole chiave (opzionale)" value="${esc(s.altTitle || '')}">
      <input id="eYt" type="text" placeholder="ID video YouTube (opzionale)" value="${esc(s.youtube || '')}">
      ${chipGroup('Liturgia', meta.liturgico, selLit, 'lit')}
      ${chipGroup('Periodo', meta.tematico, selTem, 'tem')}
      <div class="rowbtn" style="margin-top:8px"><span style="font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase">Testo e accordi (ChordPro)</span><button type="button" class="btn sec" id="ePrevBtn" style="padding:5px 10px;font-size:13px">Anteprima</button></div>
      <textarea id="eBody" placeholder="{sov}\n[DO]Testo con [SOL]accordi\n{eov}">${esc(s.chordpro)}</textarea>
      <div id="ePrev" class="preview-box" style="display:none"></div>
    </div>
    ${!isNew && Cloud.enabled ? `<div class="panel" id="assetPanel"><h3>Audio e spartiti del canto</h3><div id="assetList"></div>
      <select id="aTipo"><option value="audio">Audio</option><option value="spartito">Spartito (PDF)</option></select>
      <input id="aLab" type="text" placeholder="Etichetta (es. Bassi, Tenori, Base, Spartito polifonico)">
      <input id="aFile" type="file" accept="audio/*,application/pdf">
      <button type="button" class="btn" id="aUp">Carica file</button></div>` : ''}
    ${!isNew ? `<div class="panel"><button type="button" class="btn danger" id="eDel">Elimina canto</button></div>` : ''}
  </div>
  <div class="edit-foot">
    <button type="button" class="btn sec" id="eCancel">Annulla</button>
    <button type="button" class="btn" id="eSave">Salva</button>
  </div>`;

  const drawAssets = () => {
    const cur = byId(editId);
    if (!cur || !$('#assetList')) return;
    $('#assetList').innerHTML = (cur.assets || []).map((a, i) =>
      `<div class="rowbtn"><span>${a.tipo === 'audio' ? '🎧' : '📄'} ${esc(a.etichetta)}</span><button type="button" class="btn danger" data-ad="${i}">×</button></div>`
    ).join('') || '<div class="empty" style="padding:8px">Nessun file allegato</div>';
  };
  if (!isNew && Cloud.enabled) drawAssets();

  $('#view').onclick = async e => {
    const pill = e.target.closest('.pill[data-g]');
    if (pill) {
      const set = pill.dataset.g === 'lit' ? selLit : selTem;
      const v = pill.dataset.v;
      set.has(v) ? set.delete(v) : set.add(v);
      pill.classList.toggle('on', set.has(v));
      return;
    }
    const delAsset = e.target.closest('button[data-ad]');
    if (delAsset) {
      const cur = byId(editId);
      if (confirm('Eliminare il file?')) {
        try { await Cloud.deleteAsset(cur.assets[+delAsset.dataset.ad], cur.id); await syncCatalog(); drawAssets(); toast('File eliminato'); }
        catch (err) { toast('Errore: ' + err.message); }
      }
    }
  };

  $('#ePrevBtn').onclick = () => {
    const box = $('#ePrev');
    const show = box.style.display === 'none';
    if (show) {
      const txt = $('#eBody').value;
      box.classList.toggle('text-only', !/\[[^\]]+\]/.test(txt));
      box.innerHTML = renderSong(txt, 0) || '<span style="color:var(--muted)">Nessun testo</span>';
    }
    box.style.display = show ? 'block' : 'none';
    $('#ePrevBtn').textContent = show ? 'Nascondi anteprima' : 'Anteprima';
  };

  if ($('#file')) {
    $('#file').onchange = async e => {
      let id = nextId(), added = [];
      try {
        toast('Importazione in corso…');
        for (const f of e.target.files) {
          const text = await f.text();
          if (/\.json$/i.test(f.name)) { const j = JSON.parse(text); (j.songs || j).forEach(x => { x.id = id++; x.num = x.num || x.id; added.push(x); }); }
          else added.push(parseChordProFile(text, id++));
        }
        if (Cloud.enabled) { for (const item of added) await Cloud.saveSong({ ...item, cloud: false }); await syncCatalog(); }
        else { await DB.put(added); await load(); }
        toast(added.length + (added.length === 1 ? ' canto importato' : ' canti importati'));
        location.hash = '#import';
      } catch (err) { toast('Errore: ' + err.message); }
    };
  }

  if ($('#aUp')) {
    $('#aUp').onclick = async () => {
      const f = $('#aFile').files[0], lab = $('#aLab').value.trim();
      if (!f || !lab) return toast('Scegli file ed etichetta');
      try {
        toast('Caricamento…');
        await Cloud.uploadAsset(editId, $('#aTipo').value, lab, f);
        await syncCatalog(); drawAssets();
        $('#aFile').value = ''; $('#aLab').value = '';
        toast('File caricato');
      } catch (err) { toast('Errore: ' + err.message); }
    };
  }

  if ($('#eDel')) {
    $('#eDel').onclick = async () => {
      if (!confirm(`Eliminare "${s.title}"?`)) return;
      try {
        Cloud.enabled ? await Cloud.deleteSong(editId) : await DB.del(editId);
        Cloud.enabled ? await syncCatalog() : await load();
        toast('Canto eliminato'); location.hash = '#import';
      } catch (err) { toast('Errore: ' + err.message); }
    };
  }

  $('#eCancel').onclick = () => { location.replace(returnHash); };
  $('#eSave').onclick = async () => {
    const t = $('#eTitle').value.trim(); if (!t) return toast('Titolo obbligatorio');
    const payload = {
      id: isNew ? nextId() : editId,
      num: isNew ? nextId() : s.num,
      title: t,
      author: $('#eAuth').value.trim(),
      altTitle: $('#eAlt').value.trim(),
      liturgico: [...selLit],
      tematico: [...selTem],
      youtube: $('#eYt').value.trim(),
      chordpro: $('#eBody').value
    };
    try {
      if (Cloud.enabled) { await Cloud.saveSong({ ...payload, cloud: !isNew }); await syncCatalog(); }
      else { await DB.put([payload]); await load(); }
      toast('Canto salvato');
      location.replace(returnHash);
    } catch (err) { toast('Errore: ' + err.message); }
  };
}
route(/^song-new$/, () => songEditorView(null, '#import'));
route(/^song-edit\/(\d+)(?:\/from\/(song|manage))?$/, (id, from) => songEditorView(+id, from === 'song' ? '#song/' + id : '#import'));

// ---------- Utenti e accessi (admin) ----------
route(/^admin$/, async () => {
  if (!Cloud.enabled || !Cloud.isAdmin) { location.hash = '#all'; return; }
  setChrome({ title: 'Utenti e accessi', tabs: false });
  const draw = async () => {
    let ps; try { ps = await Cloud.listProfiles(); } catch (e) { $('#view').innerHTML = '<div class="empty">Errore: ' + esc(e.message) + '</div>'; return; }
    const row = p => `<div class="rowbtn" style="flex-wrap:wrap"><span><b>${esc(p.nome || p.email)}</b><br><small>${esc(p.email)} · ${p.ruolo}</small></span>
      ${p.approvato ? `<button class="btn sec" data-u="${p.id}" data-a="revoke">Revoca</button>` : `<button class="btn" data-u="${p.id}" data-a="approve">Approva</button>`}
      <button class="btn sec" data-u="${p.id}" data-a="${p.ruolo === 'admin' ? 'member' : 'admin'}">${p.ruolo === 'admin' ? 'Rendi membro' : 'Rendi admin'}</button>
      <button class="btn danger" data-u="${p.id}" data-a="del">×</button></div>`;
    $('#view').innerHTML = `<div class="panel"><h3>In attesa (${ps.filter(p => !p.approvato).length})</h3>${ps.filter(p => !p.approvato).map(row).join('') || '<div class="empty" style="padding:8px">Nessuna richiesta</div>'}</div>
      <div class="panel"><h3>Utenti approvati</h3>${ps.filter(p => p.approvato).map(row).join('')}</div>`;
  };
  $('#view').onclick = async e => {
    const b = e.target.closest('button[data-u]'); if (!b) return;
    const id = b.dataset.u, a = b.dataset.a;
    try {
      if (a === 'approve') await Cloud.updateProfile(id, { approvato: true });
      if (a === 'revoke') { if (id === Cloud.session.user.id) return toast('Non puoi revocare te stesso'); await Cloud.updateProfile(id, { approvato: false }); }
      if (a === 'admin') await Cloud.updateProfile(id, { ruolo: 'admin' });
      if (a === 'member') { if (id === Cloud.session.user.id) return toast('Non puoi declassare te stesso'); await Cloud.updateProfile(id, { ruolo: 'membro' }); }
      if (a === 'del') { if (id === Cloud.session.user.id) return toast('Non puoi eliminare te stesso'); if (confirm('Eliminare la richiesta/utente?')) await Cloud.deleteProfile(id); }
      draw();
    } catch (err) { toast('Errore: ' + err.message); }
  };
  draw();
});

route(/^info$/, () => {
  setChrome({ title: 'Informazioni', tabs: false });
  $('#view').innerHTML = `<div class="panel"><h3>Coro Anime InCanto</h3><p>Versione 0.1 · ${songs.length} canti salvati sul dispositivo (funziona offline).</p>
    <p style="font-size:13px;color:#6c757d">Assicurati di avere i diritti (SIAE/editori) sui testi e gli accordi che inserisci.</p></div>`;
});

// ---------- Wake lock ----------
let lock = null;
async function wake() {
  try { if (settings.wake && 'wakeLock' in navigator) lock = await navigator.wakeLock.request('screen'); else { await lock?.release(); lock = null; } } catch {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake(); });
document.addEventListener('gesturestart', e => e.preventDefault());

// ---------- Accesso (login / attesa approvazione) ----------
function gateView() {
  setChrome({ title: 'Coro Anime InCanto', tabs: false });
  $('#navBtn').style.visibility = 'hidden';
  if (Cloud.session) {
    $('#view').innerHTML = `<div class="gate-wrap"><div class="panel gate-card"><h3>Richiesta in attesa</h3><p>Il tuo account (${esc(Cloud.session.user.email)}) non è ancora stato approvato.<br>Un amministratore del coro deve abilitarti.</p>
      <p style="font-size:12px;color:var(--muted)">Diagnostica: ${Cloud.profile ? `profilo trovato (ruolo: ${esc(Cloud.profile.ruolo)}, approvato: ${Cloud.profile.approvato})` : 'profilo assente'}${Cloud.profileError ? ' — ' + esc(Cloud.profileError) : ''}</p>
      <div class="rowbtn"><button class="btn" id="recheck">Ricontrolla</button><button class="btn sec" id="out">Esci</button></div></div></div>`;
    $('#recheck').onclick = async () => {
      toast('Controllo in corso…');
      await Cloud.loadSession();
      await bootData();
      if (!Cloud.isApproved) toast(Cloud.profileError || 'Account non ancora approvato');
      go();
    };
    $('#out').onclick = logout;
    return;
  }
  $('#view').innerHTML = `<div class="gate-wrap"><div class="panel gate-card"><img class="gate-logo" src="icons/icon-192.png" alt="Coro Anime InCanto"><h3>Accedi</h3>
      <input id="gEmail" type="text" placeholder="Email" autocomplete="username">
      <input id="gPwd" type="password" placeholder="Password" autocomplete="current-password">
      <input id="gNome" type="text" placeholder="Nome e cognome (solo per la richiesta di accesso)">
      <div class="rowbtn"><button class="btn" id="gIn">Accedi</button><button class="btn sec" id="gUp">Richiedi accesso</button></div></div></div>`;
  $('#gPwd').onkeydown = e => { if (e.key === 'Enter') $('#gIn').click(); };
  $('#gIn').onclick = async () => {
    try { await Cloud.signIn($('#gEmail').value.trim(), $('#gPwd').value); await bootData(); go(); }
    catch (e) { toast('Accesso non riuscito: ' + e.message); }
  };
  $('#gUp').onclick = async () => {
    const email = $('#gEmail').value.trim(), pwd = $('#gPwd').value, nome = $('#gNome').value.trim();
    if (!email || pwd.length < 8 || !nome) return toast('Inserisci nome, email e password (min. 8 caratteri)');
    try {
      const d = await Cloud.signUp(email, pwd, nome);
      if (d.session) { await Cloud.loadSession(); go(); }
      else toast('Richiesta inviata. Conferma l\'email se richiesto, poi accedi.');
    } catch (e) { toast('Errore: ' + e.message); }
  };
}
async function logout() { await Cloud.signOut(); await DB.clear(); localStorage.removeItem('ch_lastSync'); songs = []; lists = []; LS.set('events', []); go(); }
$('#logout').onclick = e => { e.preventDefault(); logout(); };
function updateChrome() {
  document.body.classList.toggle('is-admin', isAdmin());
  $('#logout').style.display = Cloud.enabled && Cloud.session ? 'block' : 'none';
  $('#navBtn').style.visibility = 'visible';
}

// ---------- Sincronizzazione catalogo ----------
async function syncCatalog(full) {
  const since = full ? null : LS.get('lastSync', null);
  const r = await Cloud.syncCatalog(since);
  if (!since) await DB.clear();
  for (const id of r.deletedIds) await DB.del(id);
  await DB.put(r.songs);
  meta = r.meta; LS.set('meta', meta);
  if (r.maxTs) LS.set('lastSync', r.maxTs);
  await load();
}
async function bootData() {
  meta = LS.get('meta', meta);
  await load();
  if (Cloud.isApproved) {
    try { await syncCatalog(); await reloadEvents(); } catch (e) { console.warn('Sync non riuscita (offline?)', e); }
  }
  updateChrome();
}

// ---------- Avvio ----------
async function load() { songs = await DB.all(); }
(async function init() {
  applyTheme();
  await DB.open();
  Cloud.init();
  if (Cloud.enabled) {
    if (!LS.get('cloudInit', false)) { await DB.clear(); localStorage.removeItem('ch_lastSync'); LS.set('cloudInit', true); }
    try { await Cloud.loadSession(); } catch (e) { console.warn(e); }
    await bootData();
  } else {
    if (!LS.get('seeded', false)) {
      const j = await (await fetch('data/songs.json')).json();
      meta = { liturgico: j.liturgico, tematico: j.tematico };
      LS.set('meta', meta);
      await DB.put(j.songs); LS.set('seeded', true);
    }
    meta = LS.get('meta', meta);
    await load(); updateChrome();
  }
  wake();
  go();
  if ('serviceWorker' in navigator) {
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
    navigator.serviceWorker.register('sw.js').then(r => {
      r.addEventListener('updatefound', () => { const w = r.installing; w?.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) { w.postMessage('skipWaiting'); } }); });
    });
  }
})();
