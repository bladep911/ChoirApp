'use strict';
/**
 * Verifica data/catalogo_canti.json e genera gli script SQL in supabase/seed/
 * pronti per essere eseguiti nel SQL Editor di Supabase (in file spezzati <= ~800KB).
 *
 * Uso: node scripts/generate-seed-sql.js
 */
const fs = require('fs');
const path = require('path');

const INPUT = path.join(__dirname, '..', 'data', 'catalogo_canti.json');
const OUT_DIR = path.join(__dirname, '..', 'supabase', 'seed');
const SONGS_PER_FILE = 350;

function parseRelaxedJson(raw) {
  let out = '', inStr = false, esc = false, fixed = 0;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i], code = raw.charCodeAt(i);
    if (inStr) {
      if (esc) { out += c; esc = false; continue; }
      if (c === '\\') { out += c; esc = true; continue; }
      if (c === '"') { out += c; inStr = false; continue; }
      if (code < 32) {
        fixed++;
        if (c === '\n') out += '\\n';
        else if (c === '\r') { if (raw[i + 1] === '\n') i++; out += '\\n'; }
        else if (c === '\t') out += '\\t';
        continue;
      }
      out += c;
    } else {
      if (c === '"') inStr = true;
      out += c;
    }
  }
  return { data: JSON.parse(out), fixed };
}

function sqlStr(v) {
  if (v === null || v === undefined) return "''";
  const s = String(v).replace(/\u0000/g, '');
  if (s.includes('\n') || s.includes('\r')) {
    return "E'" + s.replace(/\\/g, '\\\\').replace(/'/g, "''").replace(/\r\n/g, '\\n').replace(/\r/g, '\\n').replace(/\n/g, '\\n') + "'";
  }
  return "'" + s.replace(/'/g, "''") + "'";
}

function sqlInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? String(Math.trunc(n)) : 'null';
}

const raw = fs.readFileSync(INPUT, 'utf8');
const { data: j, fixed } = parseRelaxedJson(raw);

const canti = (j.canti && j.canti.data) || [];
const lit = (j.indice_liturgico && j.indice_liturgico.data) || [];
const tem = (j.indice_tematico && j.indice_tematico.data) || [];
const tema = (j.tema && j.tema.data) || [];

// Verifica integrità
const tagMap = new Map();
const tags = [];
lit.forEach((t, i) => {
  const id = Number(t.id_indice_liturgico);
  const nome = (t.tag_name || t.indice_liturgico || '').trim();
  if (!id || !nome) return;
  if (tagMap.has(id)) throw new Error('Collisione ID tag: ' + id);
  tagMap.set(id, { id, tipo: 'liturgico', nome, ordine: i + 1 });
  tags.push(tagMap.get(id));
});
tem.forEach((t, i) => {
  const id = Number(t.id_indice_tematico);
  const nome = (t.tag_name || t.indice_tematico || '').trim();
  if (!id || !nome) return;
  if (tagMap.has(id)) throw new Error('Collisione ID tag: ' + id);
  tagMap.set(id, { id, tipo: 'tematico', nome, ordine: i + 1 });
  tags.push(tagMap.get(id));
});

const songIds = new Set();
const validSongs = [];
let dupSongs = 0, emptyTitles = 0;
for (const c of canti) {
  const id = Number(c.id_canti);
  if (!id) continue;
  if (songIds.has(id)) { dupSongs++; continue; }
  if (!c.titolo || !String(c.titolo).trim()) emptyTitles++;
  songIds.add(id);
  validSongs.push(c);
}

const linkSeen = new Set();
const validLinks = [];
let orphanLinks = 0, dupLinks = 0;
for (const t of tema) {
  const sid = Number(t.id_canti);
  const tid = Number(t.id_momento);
  if (!songIds.has(sid) || !tagMap.has(tid)) { orphanLinks++; continue; }
  const key = `${sid}:${tid}`;
  if (linkSeen.has(key)) { dupLinks++; continue; }
  linkSeen.add(key);
  validLinks.push([sid, tid]);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const f of fs.readdirSync(OUT_DIR)) {
  if (f.endsWith('.sql')) fs.unlinkSync(path.join(OUT_DIR, f));
}

// 01_tags.sql
const tagsSql = [
  '-- 1. Inserimento tag liturgici e tematici',
  'begin;',
  'insert into public.tags (id, tipo, nome, ordine)',
  'overriding system value values',
  tags.map(t => `  (${t.id}, ${sqlStr(t.tipo)}, ${sqlStr(t.nome)}, ${t.ordine})`).join(',\n'),
  'on conflict (id) do update set tipo = excluded.tipo, nome = excluded.nome, ordine = excluded.ordine;',
  "select setval(pg_get_serial_sequence('public.tags', 'id'), coalesce((select max(id) from public.tags), 1), true);",
  'commit;',
  ''
].join('\n');
fs.writeFileSync(path.join(OUT_DIR, '01_tags.sql'), tagsSql, 'utf8');

// 02..NN_songs_partX.sql
let fileIdx = 2;
const generatedFiles = ['01_tags.sql'];
for (let i = 0; i < validSongs.length; i += SONGS_PER_FILE) {
  const chunk = validSongs.slice(i, i + SONGS_PER_FILE);
  const partNum = Math.floor(i / SONGS_PER_FILE) + 1;
  const fname = `${String(fileIdx++).padStart(2, '0')}_songs_part${partNum}.sql`;
  const isLast = i + SONGS_PER_FILE >= validSongs.length;
  const lines = [
    `-- Canti parte ${partNum} (${i + 1}..${i + chunk.length} di ${validSongs.length})`,
    'begin;',
    'insert into public.songs (id, num, titolo, autore, altro_titolo, chordpro, youtube, deleted)',
    'overriding system value values',
    chunk.map(c =>
      `  (${sqlInt(c.id_canti)}, ${sqlInt(c.num_canto)}, ${sqlStr(c.titolo || 'Senza titolo')}, ${sqlStr(c.autore)}, ${sqlStr(c.altro_titolo_tag)}, ${sqlStr(c.accordi)}, ${sqlStr(c.link_youtube)}, false)`
    ).join(',\n'),
    'on conflict (id) do update set num = excluded.num, titolo = excluded.titolo, autore = excluded.autore, altro_titolo = excluded.altro_titolo, chordpro = excluded.chordpro, youtube = excluded.youtube, deleted = false;',
  ];
  if (isLast) {
    lines.push("select setval(pg_get_serial_sequence('public.songs', 'id'), coalesce((select max(id) from public.songs), 1), true);");
  }
  lines.push('commit;', '');
  fs.writeFileSync(path.join(OUT_DIR, fname), lines.join('\n'), 'utf8');
  generatedFiles.push(fname);
}

// NN_song_tags.sql
const linksFname = `${String(fileIdx++).padStart(2, '0')}_song_tags.sql`;
const linksSql = [
  `-- Associazioni canti <-> tag (${validLinks.length} righe)`,
  'begin;',
  'insert into public.song_tags (song_id, tag_id) values',
  validLinks.map(([sid, tid]) => `  (${sid}, ${tid})`).join(',\n'),
  'on conflict do nothing;',
  'commit;',
  ''
].join('\n');
fs.writeFileSync(path.join(OUT_DIR, linksFname), linksSql, 'utf8');
generatedFiles.push(linksFname);

console.log('=== Verifica data/catalogo_canti.json ===');
console.log('Caratteri di controllo corretti nel JSON:', fixed);
console.log('Tag liturgici:', lit.length, '| Tag tematici:', tem.length, '| Totale tag:', tags.length);
console.log('Canti validi:', validSongs.length, '| Duplicati scartati:', dupSongs, '| Titoli vuoti:', emptyTitles);
console.log('Associazioni song_tags valide:', validLinks.length, '| Orfane scartate:', orphanLinks, '| Duplicate scartate:', dupLinks);
console.log('=== File SQL generati in supabase/seed/ ===');
for (const f of generatedFiles) {
  const kb = (fs.statSync(path.join(OUT_DIR, f)).size / 1024).toFixed(1);
  console.log(`  ${f} (${kb} KB)`);
}
