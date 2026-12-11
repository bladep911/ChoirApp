'use strict';
/* Livello Supabase: autenticazione, sincronizzazione catalogo, eventi, amministrazione */
const Cloud = {
  enabled: false, sb: null, session: null, profile: null,

  init() {
    const c = window.CHOIR_CONFIG || {};
    if (!c.supabaseUrl || !c.supabaseKey || !window.supabase) return;
    this.sb = window.supabase.createClient(c.supabaseUrl, c.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true } });
    this.enabled = true;
  },
  get isAdmin() { return !!(this.profile && this.profile.approvato && this.profile.ruolo === 'admin'); },
  get isApproved() { return !!(this.profile && this.profile.approvato); },

  async loadSession() {
    const { data } = await this.sb.auth.getSession();
    this.session = data.session;
    if (!this.session) { this.profile = null; localStorage.removeItem('ch_profile'); return; }
    const { data: p, error } = await this.sb.from('profiles').select('*').eq('id', this.session.user.id).maybeSingle();
    this.profileError = null;
    if (p) { this.profile = p; localStorage.setItem('ch_profile', JSON.stringify(p)); }
    else if (error) { // errore (es. offline): ultimo profilo noto, se riferito allo stesso utente
      this.profileError = error.message;
      try { const c = JSON.parse(localStorage.getItem('ch_profile')); this.profile = c && c.id === this.session.user.id ? c : null; } catch { this.profile = null; }
    } else { // nessuna riga per questo utente
      this.profile = null; this.profileError = 'Profilo non trovato nel database';
      localStorage.removeItem('ch_profile');
    }
  },
  async signIn(email, password) {
    const { error } = await this.sb.auth.signInWithPassword({ email, password });
    if (error) throw error; await this.loadSession();
  },
  async signUp(email, password, nome) {
    const { data, error } = await this.sb.auth.signUp({ email, password, options: { data: { nome } } });
    if (error) throw error; return data;
  },
  async signOut() { await this.sb.auth.signOut(); this.session = this.profile = null; localStorage.removeItem('ch_profile'); },

  // Legge tutte le righe superando il limite di 1000 per richiesta
  async fetchAll(make) {
    const out = []; const step = 1000;
    for (let from = 0; ; from += step) {
      const { data, error } = await make().range(from, from + step - 1);
      if (error) throw error;
      out.push(...data); if (data.length < step) break;
    }
    return out;
  },

  // Sincronizzazione incrementale del catalogo -> { songs, deletedIds, meta }
  async syncCatalog(since) {
    const tags = await this.fetchAll(() => this.sb.from('tags').select('*').order('ordine').order('nome'));
    const meta = { liturgico: tags.filter(t => t.tipo === 'liturgico').map(t => t.nome), tematico: tags.filter(t => t.tipo === 'tematico').map(t => t.nome) };
    const tagById = Object.fromEntries(tags.map(t => [t.id, t]));
    let q = () => { let r = this.sb.from('songs').select('*').order('updated_at'); return since ? r.gt('updated_at', since) : r; };
    const rows = await this.fetchAll(q);
    const deletedIds = rows.filter(r => r.deleted).map(r => r.id);
    const live = rows.filter(r => !r.deleted);
    const ids = live.map(r => r.id);
    const links = [], assets = [];
    for (let i = 0; i < ids.length; i += 150) {
      const chunk = ids.slice(i, i + 150);
      links.push(...await this.fetchAll(() => this.sb.from('song_tags').select('*').in('song_id', chunk)));
      assets.push(...await this.fetchAll(() => this.sb.from('song_assets').select('*').in('song_id', chunk).order('ordine')));
    }
    const songs = live.map(r => ({
      id: r.id, num: r.num, title: r.titolo, author: r.autore || '', altTitle: r.altro_titolo || '', chordpro: r.chordpro, youtube: r.youtube || '',
      liturgico: links.filter(l => l.song_id === r.id && tagById[l.tag_id]?.tipo === 'liturgico').map(l => tagById[l.tag_id].nome),
      tematico: links.filter(l => l.song_id === r.id && tagById[l.tag_id]?.tipo === 'tematico').map(l => tagById[l.tag_id].nome),
      assets: assets.filter(a => a.song_id === r.id).map(a => ({ id: a.id, tipo: a.tipo, etichetta: a.etichetta, path: a.path })),
      updated_at: r.updated_at
    }));
    const maxTs = rows.length ? rows[rows.length - 1].updated_at : since;
    return { songs, deletedIds, meta, maxTs };
  },

  // ----- Eventi (scalette condivise) -----
  async loadEvents() {
    const evs = await this.fetchAll(() => this.sb.from('events').select('*').order('data', { ascending: false, nullsFirst: false }));
    const items = await this.fetchAll(() => this.sb.from('event_songs').select('*').order('posizione'));
    return evs.map(e => {
      const its = items.filter(i => i.event_id === e.id);
      return { id: String(e.id), name: e.nome, date: e.data, note: e.note || '', songs: its.map(i => i.song_id), notes: its.map(i => i.nota || '') };
    });
  },
  async saveEvent(ev) {
    const row = { nome: ev.name, data: ev.date || null, note: ev.note || '' };
    let id = /^\d+$/.test(ev.id) ? +ev.id : null;
    if (id) { const { error } = await this.sb.from('events').update(row).eq('id', id); if (error) throw error; }
    else { const { data, error } = await this.sb.from('events').insert(row).select().single(); if (error) throw error; id = data.id; }
    let r = await this.sb.from('event_songs').delete().eq('event_id', id); if (r.error) throw r.error;
    if (ev.songs.length) {
      r = await this.sb.from('event_songs').insert(ev.songs.map((sid, i) => ({ event_id: id, song_id: sid, posizione: i, nota: (ev.notes && ev.notes[i]) || '' })));
      if (r.error) throw r.error;
    }
    return String(id);
  },
  async deleteEvent(id) { const { error } = await this.sb.from('events').delete().eq('id', +id); if (error) throw error; },

  // ----- Amministrazione catalogo -----
  async tagIds(tipo, nomi) {
    const out = [];
    for (const nome of nomi) {
      let { data } = await this.sb.from('tags').select('id').eq('tipo', tipo).eq('nome', nome).maybeSingle();
      if (!data) { const r = await this.sb.from('tags').insert({ tipo, nome }).select().single(); if (r.error) throw r.error; data = r.data; }
      out.push(data.id);
    }
    return out;
  },
  async saveSong(s) {
    const row = { num: s.num || null, titolo: s.title, autore: s.author || '', altro_titolo: s.altTitle || '', chordpro: s.chordpro || '', youtube: s.youtube || '', deleted: false };
    let id = s.cloud ? s.id : null;
    if (id) { const { error } = await this.sb.from('songs').update(row).eq('id', id); if (error) throw error; }
    else { const { data, error } = await this.sb.from('songs').insert(row).select().single(); if (error) throw error; id = data.id; }
    await this.sb.from('song_tags').delete().eq('song_id', id);
    const tids = [...await this.tagIds('liturgico', s.liturgico || []), ...await this.tagIds('tematico', s.tematico || [])];
    if (tids.length) { const { error } = await this.sb.from('song_tags').insert(tids.map(t => ({ song_id: id, tag_id: t }))); if (error) throw error; }
    return id;
  },
  async deleteSong(id) { const { error } = await this.sb.from('songs').update({ deleted: true }).eq('id', id); if (error) throw error; },
  async touchSong(id) { await this.sb.from('songs').update({ deleted: false }).eq('id', id); },

  async uploadAsset(songId, tipo, etichetta, file) {
    const safe = file.name.replace(/[^\w.\-]+/g, '_');
    const path = `${songId}/${Date.now()}_${safe}`;
    let r = await this.sb.storage.from('song-assets').upload(path, file, { contentType: file.type || undefined });
    if (r.error) throw r.error;
    r = await this.sb.from('song_assets').insert({ song_id: songId, tipo, etichetta, path });
    if (r.error) throw r.error;
    await this.touchSong(songId);
  },
  async deleteAsset(asset, songId) {
    await this.sb.storage.from('song-assets').remove([asset.path]);
    const { error } = await this.sb.from('song_assets').delete().eq('id', asset.id); if (error) throw error;
    await this.touchSong(songId);
  },
  async signedUrl(path) {
    const { data, error } = await this.sb.storage.from('song-assets').createSignedUrl(path, 3600);
    if (error) throw error; return data.signedUrl;
  },

  // ----- Utenti -----
  async listProfiles() { const { data, error } = await this.sb.from('profiles').select('*').order('created_at', { ascending: false }); if (error) throw error; return data; },
  async updateProfile(id, patch) { const { error } = await this.sb.from('profiles').update(patch).eq('id', id); if (error) throw error; },
  async deleteProfile(id) { const { error } = await this.sb.from('profiles').delete().eq('id', id); if (error) throw error; }
};
