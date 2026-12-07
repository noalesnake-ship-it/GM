'use strict';
// Relais Supabase pour GM. Parle UNIQUEMENT aux 3 fonctions SQL de phone/supabase.sql (gm_get / gm_set / gm_push).
// Il reproduit l'interface « Firebase REST + flux SSE » utilisée par RemoteService et par la page téléphone :
//   - createFetch(...)       : un `fetch` qui comprend GET/PUT/POST/DELETE sur <url>/rooms/<salon>/<chemin>.json et le flux « text/event-stream »
//   - createEventSource(...) : un `EventSource` équivalent (interrogation régulière), pour le navigateur
// Partagé tel quel par le PC, le relais de réveil et l'application téléphone.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GMStore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const ROOM_PATH = /^\/rooms\/([A-Za-z0-9_-]{32,64})(?:\/(.*))?\.json$/;
  const SAFE_SUB = /^(?:|status|relay|cmd|out|(?:cmd|out)\/[A-Za-z0-9_-]{1,40})$/;

  function headers(anonKey) {
    const h = { 'content-type': 'application/json', apikey: anonKey };
    if (/^eyJ/.test(anonKey)) h.authorization = 'Bearer ' + anonKey; // clé « anon » = JWT ; une clé « publishable » ne se met que dans apikey
    return h;
  }
  /** Table plate { 'cmd/ID': {...}, 'status': {...} } → arbre { cmd: { ID: {...} }, status: {...} } */
  function toTree(flat) {
    const t = {};
    for (const [k, v] of Object.entries(flat || {})) {
      const [a, b] = k.split('/');
      if (b === undefined) t[a] = v; else { if (!t[a] || typeof t[a] !== 'object') t[a] = {}; t[a][b] = v; }
    }
    return t;
  }
  const pick = (tree, sub) => (sub ? (tree[sub.split('/')[0]] === undefined ? null : sub.includes('/') ? (tree[sub.split('/')[0]] || {})[sub.split('/')[1]] ?? null : tree[sub]) : tree);

  function client({ url, anonKey, fetch: realFetch = globalThis.fetch, timeoutMs = 10000 }) {
    const base = String(url).replace(/\/+$/, '');
    async function rpc(fn, args, signal) {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), timeoutMs);
      if (signal) signal.addEventListener('abort', () => ac.abort(), { once: true });
      try {
        const res = await realFetch(`${base}/rest/v1/rpc/${fn}`, { method: 'POST', headers: headers(anonKey), body: JSON.stringify(args), signal: ac.signal });
        const txt = await res.text();
        let data = null; if (txt) { try { data = JSON.parse(txt); } catch { data = null; } }
        return { ok: res.ok, status: res.status, data };
      } finally { clearTimeout(t); }
    }
    return { rpc, base };
  }
  const mkRes = (status, body) => new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  /** Flux d'évènements « put » simulé par interrogation : n'émet que lorsque le contenu change (+ « keep-alive »). */
  function sseResponse(c, room, sub, signal, { pollMs, keepAliveMs }) {
    const enc = new TextEncoder();
    let last = null, lastSent = 0, stopped = false;
    const stream = new ReadableStream({
      async start(ctrl) {
        const stop = () => { stopped = true; try { ctrl.close(); } catch { /* */ } };
        if (signal) signal.addEventListener('abort', stop, { once: true });
        while (!stopped) {
          try {
            const r = await c.rpc('gm_get', { p_room: room }, signal);
            if (stopped) return;
            if (!r.ok) { ctrl.error(Object.assign(new Error('HTTP ' + r.status), { status: r.status })); return; }
            const data = pick(toTree(r.data), sub);
            const sig = JSON.stringify(data);
            if (sig !== last) { last = sig; ctrl.enqueue(enc.encode(`event: put\ndata: ${JSON.stringify({ path: '/', data })}\n\n`)); lastSent = Date.now(); }
            else if (Date.now() - lastSent > keepAliveMs) { ctrl.enqueue(enc.encode('event: keep-alive\ndata: null\n\n')); lastSent = Date.now(); }
          } catch (e) { if (!stopped) { ctrl.error(e); } return; }
          await new Promise((res) => { const t = setTimeout(res, pollMs); if (signal) signal.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true }); });
        }
      },
      cancel() { stopped = true; },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }

  /** @returns {(input:string, init?:object)=>Promise<Response>} un fetch « façon Firebase » au-dessus de Supabase */
  function createFetch(o) {
    const c = client(o);
    const pollMs = o.pollMs || 2000, keepAliveMs = o.keepAliveMs || 20000;
    return async function sbFetch(input, init = {}) {
      const u = new URL(String(input));
      const m = ROOM_PATH.exec(u.pathname);
      if (!m) return mkRes(400, { error: 'chemin invalide' });
      const room = m[1], sub = (m[2] || '').replace(/\/+$/, '');
      if (!SAFE_SUB.test(sub)) return mkRes(400, { error: 'chemin invalide' });
      const method = String(init.method || 'GET').toUpperCase();
      const h = init.headers || {};
      const accept = typeof h.get === 'function' ? h.get('Accept') : (h.Accept || h.accept);
      if (method === 'GET' && accept === 'text/event-stream') return sseResponse(c, room, sub, init.signal, { pollMs, keepAliveMs });
      if (method === 'GET') { const r = await c.rpc('gm_get', { p_room: room }, init.signal); return r.ok ? mkRes(200, pick(toTree(r.data), sub)) : mkRes(r.status, r.data); }
      if (method === 'POST') {
        if (sub !== 'cmd') return mkRes(400, { error: 'chemin invalide' });
        const r = await c.rpc('gm_push', { p_room: room, p_data: JSON.parse(init.body) }, init.signal);
        return r.ok ? mkRes(200, { name: r.data }) : mkRes(r.status, r.data);
      }
      if (method === 'PUT' || method === 'DELETE') {
        if (!sub) return mkRes(400, { error: 'chemin invalide' });
        const data = method === 'PUT' ? JSON.parse(init.body) : null;
        const r = await c.rpc('gm_set', { p_room: room, p_path: sub, p_data: data }, init.signal);
        return r.ok ? mkRes(200, data) : mkRes(r.status, r.data);
      }
      return mkRes(405, { error: 'méthode refusée' });
    };
  }

  /** @returns {class} un « EventSource » (put / open / cancel / error) fondé sur l'interrogation — pour le navigateur */
  function createEventSource({ url, anonKey, fetch: realFetch, pollMs = 2000 }) {
    const f = createFetch({ url, anonKey, fetch: realFetch, pollMs });
    return class SbEventSource {
      constructor(u) {
        this.url = u; this.readyState = 0; this.onerror = null; this._l = {}; this._ac = new AbortController(); this._run();
      }
      addEventListener(t, fn) { (this._l[t] = this._l[t] || []).push(fn); }
      _emit(t, ev) { for (const fn of this._l[t] || []) { try { fn(ev); } catch { /* */ } } if (t === 'error' && typeof this.onerror === 'function') { try { this.onerror(ev); } catch { /* */ } } }
      close() { this.readyState = 2; this._ac.abort(); }
      async _run() {
        let wait = 3000;
        while (this.readyState !== 2) {
          try {
            const res = await f(this.url, { headers: { Accept: 'text/event-stream' }, signal: this._ac.signal });
            if (!res.ok) { const e = new Error('HTTP ' + res.status); e.status = res.status; throw e; }
            this.readyState = 1; this._emit('open', {}); wait = 3000;
            const rd = res.body.getReader(), dec = new TextDecoder(); let buf = '';
            for (;;) {
              const { value, done } = await rd.read();
              if (done) break;
              buf += dec.decode(value, { stream: true });
              let i;
              while ((i = buf.indexOf('\n\n')) !== -1) {
                const blk = buf.slice(0, i); buf = buf.slice(i + 2);
                const ev = (/^event: (.+)$/m.exec(blk) || [])[1]; const dt = (/^data: (.*)$/m.exec(blk) || [])[1];
                if (ev === 'put') this._emit('put', { type: 'put', data: dt });
              }
            }
          } catch (e) {
            if (this.readyState === 2) return;
            this.readyState = (e && (e.status === 401 || e.status === 403 || e.status === 404)) ? 2 : 0;
            this._emit('error', { error: e });
            if (this.readyState === 2) { this._emit('cancel', {}); return; }
          }
          await new Promise((r) => setTimeout(r, wait)); wait = Math.min(wait * 2, 30000);
        }
      }
    };
  }

  return { createFetch, createEventSource, toTree, pick };
});
