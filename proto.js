'use strict';
// Protocole du pilotage à distance GM (téléphone ⇄ PC), partagé tel quel par le PC et l'application téléphone.
// Chaque message est signé (HMAC-SHA256) avec une clé secrète connue seulement du PC et du téléphone :
// le relais (Firebase) ne voit que des messages qu'il ne peut ni fabriquer ni modifier.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GMProto = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const subtle = () => {
    const c = globalThis.crypto || (typeof require === 'function' ? require('node:crypto').webcrypto : null);
    if (!c || !c.subtle) throw new Error('WebCrypto indisponible');
    return c;
  };
  const enc = new TextEncoder();

  function b64uEncode(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    const b = typeof btoa === 'function' ? btoa(s) : Buffer.from(s, 'binary').toString('base64');
    return b.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function b64uDecode(str) {
    if (typeof str !== 'string' || !/^[A-Za-z0-9_-]*$/.test(str)) throw new Error('base64url invalide');
    const b = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
    const bin = typeof atob === 'function' ? atob(b) : Buffer.from(b, 'base64').toString('binary');
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function randomToken(bytes) {
    const a = new Uint8Array(bytes);
    subtle().getRandomValues(a);
    return b64uEncode(a);
  }

  const ROOM_RE = /^[A-Za-z0-9_-]{32,64}$/;
  const KEY_RE = /^[A-Za-z0-9_-]{43,86}$/;

  function newPairing() { return { room: randomToken(24), key: randomToken(32) }; }
  const validPairing = (p) => !!p && typeof p.room === 'string' && typeof p.key === 'string' && ROOM_RE.test(p.room) && KEY_RE.test(p.key);

  async function hmac(keyStr, message) {
    const c = subtle();
    const k = await c.subtle.importKey('raw', b64uDecode(keyStr), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return b64uEncode(new Uint8Array(await c.subtle.sign('HMAC', k, enc.encode(message))));
  }
  function safeEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    let d = 0;
    for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return d === 0;
  }
  function canon(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  }

  // ---- commandes (téléphone → PC)
  const cmdString = (e) => ['cmd1', e.ts, e.n, e.cf ? 1 : 0, canon(e.act)].join('\n');
  async function buildCommand(pair, act, opts = {}) {
    const env = { v: 1, ts: opts.now == null ? Date.now() : opts.now, n: randomToken(16), cf: opts.confirmed ? 1 : 0, act };
    env.m = await hmac(pair.key, cmdString(env));
    return env;
  }
  /** @returns {{ok:boolean, reason?:string, act?:object, confirmed?:boolean}} reason : shape | mac | clock | replay */
  async function verifyCommand(pair, env, opts = {}) {
    const now = opts.now == null ? Date.now() : opts.now;
    const maxSkew = opts.maxSkewMs == null ? 120000 : opts.maxSkewMs;
    if (!env || typeof env !== 'object' || Array.isArray(env)) return { ok: false, reason: 'shape' };
    if (env.v !== 1 || !Number.isFinite(env.ts) || typeof env.n !== 'string' || typeof env.m !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(env.n) || env.m.length > 100 || !env.act || typeof env.act !== 'object') return { ok: false, reason: 'shape' };
    if (env.cf !== 0 && env.cf !== 1) return { ok: false, reason: 'shape' };
    const good = await hmac(pair.key, cmdString(env));
    if (!safeEqual(good, env.m)) return { ok: false, reason: 'mac' };
    if (Math.abs(now - env.ts) > maxSkew) return { ok: false, reason: 'clock', skewMs: now - env.ts };
    if (opts.seen) {
      if (opts.seen.has(env.n)) return { ok: false, reason: 'replay' };
      opts.seen.set(env.n, env.ts);
    }
    return { ok: true, act: env.act, confirmed: env.cf === 1, nonce: env.n };
  }

  // ---- réponses (PC → téléphone)
  const resString = (id, e) => ['res1', id, e.ts, e.ok ? 1 : 0, e.nc ? 1 : 0, e.text, canon(e.acts || [])].join('\n');
  async function buildResult(pair, id, r, now) {
    const e = { ts: now == null ? Date.now() : now, ok: !!r.ok, nc: r.needConfirm ? 1 : 0, text: String(r.text == null ? '' : r.text).slice(0, 600) };
    if (Array.isArray(r.acts) && r.acts.length) e.acts = r.acts.slice(0, 4);
    e.m = await hmac(pair.key, resString(id, e));
    return e;
  }
  async function verifyResult(pair, id, e) {
    if (!e || typeof e !== 'object' || typeof e.m !== 'string' || typeof e.text !== 'string' || !Number.isFinite(e.ts)) return null;
    const acts = Array.isArray(e.acts) ? e.acts.slice(0, 4) : [];
    const good = await hmac(pair.key, resString(id, { ts: e.ts, ok: e.ok ? 1 : 0, nc: e.nc ? 1 : 0, text: e.text, acts }));
    return safeEqual(good, e.m) ? { ok: !!e.ok, needConfirm: !!e.nc, text: e.text, ts: e.ts, acts } : null;
  }

  // ---- statut (PC → téléphone)
  const statString = (e) => ['sta1', e.ts, e.name, e.title, e.audio ? 1 : 0, e.role].join('\n');
  async function buildStatus(pair, s, now) {
    const e = { ts: now == null ? Date.now() : now, name: String(s.name || 'PC').slice(0, 40), title: String(s.title || '').slice(0, 120), audio: s.audio ? 1 : 0, role: String(s.role || 'pc').slice(0, 10) };
    e.m = await hmac(pair.key, statString(e));
    return e;
  }
  async function verifyStatus(pair, e) {
    if (!e || typeof e !== 'object' || typeof e.m !== 'string' || !Number.isFinite(e.ts)) return null;
    const norm = { ts: e.ts, name: String(e.name || ''), title: String(e.title || ''), audio: e.audio ? 1 : 0, role: String(e.role || '') };
    return safeEqual(await hmac(pair.key, statString(norm)), e.m) ? norm : null;
  }

  // ---- appairage (lien/QR donné au téléphone)
  const DB_RE = /^https:\/\/[a-z0-9][a-z0-9-]{0,60}(?:\.[a-z0-9-]+)?\.(?:firebasedatabase\.app|firebaseio\.com|supabase\.co)\/?$/;
  const validDbUrl = (u) => typeof u === 'string' && DB_RE.test(u.trim());
  // clé publique Supabase (« anon » = JWT, ou « publishable » = sb_publishable_…) : publique par conception, ce n'est PAS le secret de l'appairage
  const ANON_RE = /^(?:sb_publishable_[A-Za-z0-9_-]{16,100}|eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,})$/;
  const validAnonKey = (k) => typeof k === 'string' && k.length <= 600 && ANON_RE.test(k.trim());
  const isSupabase = (u) => typeof u === 'string' && /\.supabase\.co\/?$/.test(u.trim());
  const cleanDbUrl = (u) => String(u).trim().replace(/\/+$/, '');
  function pairingFragment(p) {
    const a = p.anonKey && validAnonKey(p.anonKey) ? `&a=${encodeURIComponent(p.anonKey.trim())}` : '';
    return `#r=${p.room}&k=${p.key}&d=${encodeURIComponent(cleanDbUrl(p.dbUrl))}${a}&n=${encodeURIComponent(String(p.name || 'PC').slice(0, 40))}`;
  }
  function parsePairingFragment(frag) {
    try {
      const q = new URLSearchParams(String(frag || '').replace(/^#/, ''));
      const p = { room: q.get('r') || '', key: q.get('k') || '', dbUrl: q.get('d') || '', anonKey: (q.get('a') || '').trim(), name: (q.get('n') || 'PC').slice(0, 40) };
      if (!validPairing(p) || !validDbUrl(p.dbUrl)) return null;
      if (isSupabase(p.dbUrl) && !validAnonKey(p.anonKey)) return null; // Supabase : la clé publique est obligatoire
      if (!isSupabase(p.dbUrl)) p.anonKey = '';
      return { ...p, dbUrl: cleanDbUrl(p.dbUrl) };
    } catch { return null; }
  }

  return { b64uEncode, b64uDecode, randomToken, newPairing, validPairing, hmac, safeEqual, canon, buildCommand, verifyCommand, buildResult, verifyResult, buildStatus, verifyStatus, validDbUrl, validAnonKey, isSupabase, cleanDbUrl, pairingFragment, parsePairingFragment, ROOM_RE, KEY_RE };
});
