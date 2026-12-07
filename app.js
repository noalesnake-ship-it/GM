'use strict';
// GM Télécommande : pilote le PC depuis le téléphone (voix, texte, boutons).
// Tout ordre est signé (HMAC) avec la clé de l'appairage ; le PC vérifie, exécute, et répond de façon signée.
(() => {
  const P = window.GMProto, A = window.GMAssistant, SB = window.GMStore;
  const $ = (s) => document.querySelector(s);
  const STORE = 'gm.pair';
  const STALE_MS = 60000;

  let pair = null, net = null, es = null, tree = {}, seen = { status: null, relay: null };
  const waiters = new Map();           // id de commande → résolveur
  let lastVoice = false;

  // ───────── appairage
  function loadPair() {
    const fromHash = P.parsePairingFragment(location.hash);
    if (fromHash) {
      pair = fromHash;
      try { localStorage.setItem(STORE, JSON.stringify(pair)); } catch { /* navigation privée */ }
      history.replaceState(null, '', location.pathname + location.search);
      return;
    }
    try {
      const j = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (j && P.validPairing(j) && P.validDbUrl(j.dbUrl) && (!P.isSupabase(j.dbUrl) || P.validAnonKey(j.anonKey))) pair = j;
    } catch { pair = null; }
  }
  function forget() { try { localStorage.removeItem(STORE); } catch { /* */ } pair = null; if (es) es.close(); location.reload(); }

  // ───────── affichage
  function log(who, text, bad) {
    const d = document.createElement('div');
    d.className = 'm ' + who + (bad ? ' bad' : '');
    d.textContent = text;
    const l = $('#log'); l.appendChild(d); l.scrollTop = l.scrollHeight;
    while (l.children.length > 40) l.removeChild(l.firstChild);
    if (who === 'gm' && lastVoice && 'speechSynthesis' in window && !bad) {
      try { const u = new SpeechSynthesisUtterance(text); u.lang = 'fr-FR'; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch { /* pas de synthèse vocale */ }
    }
  }
  function sheet(title, text, buttons) {
    return new Promise((resolve) => {
      const root = $('#sheet'); root.hidden = false; root.textContent = '';
      const box = document.createElement('div');
      const h = document.createElement('h2'); h.textContent = title;
      const p = document.createElement('p'); p.textContent = text;
      const row = document.createElement('div'); row.className = 'row';
      for (const b of buttons) {
        const el = document.createElement('button'); el.textContent = b.label; if (b.cls) el.className = b.cls;
        el.addEventListener('click', () => { root.hidden = true; root.textContent = ''; resolve(b.value); });
        row.appendChild(el);
      }
      box.append(h, p, row); root.appendChild(box);
      root.onclick = (e) => { if (e.target === root) { root.hidden = true; root.textContent = ''; resolve(null); } };
    });
  }
  const confirmSheet = (label) => sheet(label + ' ?', 'Cette action sera exécutée sur ton PC.', [{ label: 'Annuler', value: false }, { label: 'Confirmer', value: true, cls: 'danger' }]).then((v) => v === true);

  function renderPill() {
    const now = Date.now();
    const alive = (k) => seen[k] && now - seen[k].local < STALE_MS;
    const pill = $('#pill'), off = $('#offline');
    const pcUp = alive('status') && seen.status.role === 'pc';
    const relayUp = alive('relay');
    if (pcUp) { pill.className = 'pill on'; pill.textContent = 'PC allumé'; off.hidden = true; }
    else {
      pill.className = 'pill ' + (relayUp ? 'mid' : 'off');
      pill.textContent = relayUp ? 'PC éteint' : 'PC hors ligne';
      off.hidden = false;
      $('#offtext').textContent = relayUp ? 'Le PC est éteint ou GM est fermé. Le relais de réveil est prêt.' : 'Le PC ne répond pas (éteint, hors ligne ou GM fermé).';
    }
    const t = seen.status && pcUp && seen.status.title;
    if (t) $('#pcname').textContent = `${pair.name} · ♪ ${t}`.slice(0, 60); else $('#pcname').textContent = pair.name;
  }

  // ───────── flux Firebase (SSE) : statut du PC, du relais, et réponses aux ordres
  function setIn(path, data) {
    const ks = path.split('/').filter(Boolean);
    if (!ks.length) { tree = data && typeof data === 'object' ? data : {}; return; }
    let n = tree;
    for (let i = 0; i < ks.length - 1; i++) { if (!n[ks[i]] || typeof n[ks[i]] !== 'object') n[ks[i]] = {}; n = n[ks[i]]; }
    if (data === null) delete n[ks[ks.length - 1]]; else n[ks[ks.length - 1]] = data;
  }
  async function digest() {
    for (const k of ['status', 'relay']) {
      const v = tree[k] ? await P.verifyStatus(pair, tree[k]) : null;
      if (!v) continue;
      if (!seen[k] || seen[k].ts !== v.ts) {
        // 1er instantané : on se fie à l'horloge du PC seulement s'il est récent ; ensuite, seule l'arrivée d'un nouveau battement compte
        const local = !seen[k] ? (Math.abs(Date.now() - v.ts) < STALE_MS ? Date.now() : 0) : Date.now();
        seen[k] = { ...v, local };
      }
      if (v.role === 'off') seen[k].local = 0;
    }
    renderPill();
    const out = tree.out || {};
    for (const [id, w] of waiters) {
      if (!out[id]) continue;
      const r = await P.verifyResult(pair, id, out[id]);
      if (r) { waiters.delete(id); w(r); }
    }
  }
  function connect() {
    if (es) es.close();
    es = new net.EventSource(`${pair.dbUrl}/rooms/${pair.room}.json`);
    const onEvt = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (!m || typeof m.path !== 'string') return;
      if (ev.type === 'patch' && m.data && typeof m.data === 'object') { for (const [k, v] of Object.entries(m.data)) setIn(m.path.replace(/\/$/, '') + '/' + k, v); }
      else setIn(m.path, m.data);
      digest();
    };
    es.addEventListener('put', onEvt);
    es.addEventListener('patch', onEvt);
    es.addEventListener('open', () => { $('#pill').title = ''; });
    es.addEventListener('cancel', () => { log('gm', 'La base refuse la connexion : vérifie la clé publique et que le script SQL a bien été exécuté.', true); });
    es.onerror = () => { if (es.readyState === 2) log('gm', 'Connexion à la base impossible. Vérifie internet, la clé publique et le script SQL.', true); };
  }

  // ───────── envoi d'un ordre
  function waitResult(id, ms) {
    return new Promise((resolve) => {
      const t = setTimeout(() => { waiters.delete(id); resolve(null); }, ms);
      waiters.set(id, (r) => { clearTimeout(t); resolve(r); });
      digest();
    });
  }
  async function send(act, opts = {}) {
    const env = await P.buildCommand(pair, act, { confirmed: !!opts.confirmed });
    const res = await net.fetch(`${pair.dbUrl}/rooms/${pair.room}/cmd.json`, { method: 'POST', body: JSON.stringify(env) });
    if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? 'La base refuse l’accès : vérifie la clé publique et le script SQL.' : res.status === 404 ? 'Fonctions SQL introuvables : exécute le script supabase.sql dans Supabase.' : `Erreur réseau (${res.status})`);
    const { name } = await res.json();
    return waitResult(name, act.a === 'ask' ? 35000 : 22000);
  }

  let undoTimer = null;
  function showUndo(seconds, label) {
    clearInterval(undoTimer);
    const box = $('#undo'); box.hidden = false;
    let left = seconds;
    const upd = () => { $('#undotext').textContent = `${label} dans ${left} s`; };
    upd();
    undoTimer = setInterval(() => { left--; if (left <= 0) { clearInterval(undoTimer); box.hidden = true; } else upd(); }, 1000);
  }

  async function runActs(acts, depth = 0) {
    for (const act of acts) {
      let r;
      try {
        if (A.isDangerous(act)) {
          if (!(await confirmSheet(A.describe(act)))) { log('gm', 'Annulé.'); continue; }
          r = await send(act, { confirmed: true });
        } else r = await send(act);
      } catch (e) { log('gm', e.message || 'Échec de l’envoi.', true); continue; }
      if (!r) {
        log('gm', act.a === 'wake' ? 'Aucun relais de réveil ne répond. Voir le guide (README) : un petit appareil toujours allumé est nécessaire.' : 'Pas de réponse : le PC est éteint, hors ligne, ou GM est fermé.', true);
        continue;
      }
      if (r.needConfirm) { if (await confirmSheet(A.describe(act))) { const r2 = await send(act, { confirmed: true }).catch(() => null); if (r2) log('gm', r2.text, !r2.ok); } continue; }
      if (r.text) log('gm', r.text, !r.ok);
      if ((act.a === 'power.shutdown' || act.a === 'power.restart') && r.ok && act.delay > 0) showUndo(act.delay, act.a === 'power.shutdown' ? 'Extinction' : 'Redémarrage');
      if (act.a === 'power.cancel') { clearInterval(undoTimer); $('#undo').hidden = true; }
      if (r.acts && r.acts.length && depth < 1) await runActs(r.acts.map(A.validateAction).filter(Boolean).filter((x) => x.a !== 'ask'), depth + 1);
    }
  }
  async function handleText(text, voice) {
    const t = String(text || '').trim();
    if (!t) return;
    lastVoice = !!voice;
    log('me', t);
    const p = A.parseText(t);
    await runActs(p ? p.actions : [{ a: 'ask', text: t }]);
  }

  // ───────── boutons, curseur, saisie
  function actFromTile(a) {
    switch (a) {
      case 'power.shutdown': return { a, delay: 15 };
      case 'volume.up': case 'volume.down': return { a, amount: 10 };
      default: return { a };
    }
  }
  function bindUi() {
    document.querySelectorAll('.tile').forEach((b) => b.addEventListener('click', () => { lastVoice = false; const act = A.validateAction(actFromTile(b.dataset.a)); if (act) { log('me', A.describe(act)); runActs([act]); } }));
    $('#wakebtn').addEventListener('click', () => { lastVoice = false; log('me', 'Allumer le PC'); runActs([{ a: 'wake' }]); });
    $('#undobtn').addEventListener('click', () => { log('me', 'Annuler l’extinction'); runActs([{ a: 'power.cancel' }]); });
    const vol = $('#volume');
    vol.addEventListener('input', () => { $('#volout').textContent = vol.value + ' %'; });
    vol.addEventListener('change', () => { lastVoice = false; const act = A.validateAction({ a: 'volume.set', value: vol.value }); log('me', A.describe(act)); runActs([act]); });
    const say = $('#say');
    const go = () => { const v = say.value; say.value = ''; handleText(v, false); };
    $('#send').addEventListener('click', go);
    say.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    $('#menu').addEventListener('click', async () => {
      const r = await sheet(pair.name, 'Ce téléphone est associé à ton PC GM.', [{ label: 'Oublier ce PC', value: 'forget', cls: 'danger' }, { label: 'Recharger', value: 'reload' }, { label: 'Fermer', value: null }]);
      if (r === 'forget') forget(); else if (r === 'reload') location.reload();
    });
    // micro (reconnaissance vocale du navigateur)
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const mic = $('#mic');
    if (!SR) { mic.hidden = true; say.placeholder = 'Écris (ou dicte avec le micro du clavier)…'; return; }
    let rec = null;
    mic.addEventListener('click', () => {
      if (rec) { rec.stop(); return; }
      rec = new SR(); rec.lang = 'fr-FR'; rec.interimResults = false; rec.maxAlternatives = 1; rec.continuous = false;
      rec.onresult = (e) => { const t = e.results[0] && e.results[0][0] && e.results[0][0].transcript; if (t) handleText(t, true); };
      rec.onerror = (e) => { log('gm', e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'Micro refusé : autorise-le dans les réglages du navigateur, ou utilise le clavier.' : e.error === 'no-speech' ? 'Je n’ai rien entendu.' : 'Reconnaissance vocale indisponible : utilise le clavier.', true); };
      rec.onend = () => { mic.classList.remove('live'); rec = null; };
      mic.classList.add('live');
      try { rec.start(); } catch { mic.classList.remove('live'); rec = null; }
    });
  }

  // ───────── mises à jour de l'application téléphone
  function registerSw() {
    if (!('serviceWorker' in navigator) || !/^https:|^http:\/\/localhost/.test(location.href)) return;
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').then((reg) => {
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    }).catch(() => {});
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !reloaded) { reloaded = true; location.reload(); } });
  }

  // ───────── démarrage
  function start() {
    loadPair();
    if (!pair) {
      $('#pair').hidden = false;
      $('#pastego').addEventListener('click', () => {
        let frag = ''; try { frag = new URL($('#paste').value.trim()).hash; } catch { frag = $('#paste').value.trim(); }
        const p = P.parsePairingFragment(frag);
        const err = $('#pairerr');
        if (!p) { err.hidden = false; err.textContent = 'Lien invalide. Copie-le en entier depuis GM.'; return; }
        try { localStorage.setItem(STORE, JSON.stringify(p)); } catch { /* */ }
        location.hash = ''; location.reload();
      });
      return;
    }
    net = P.isSupabase(pair.dbUrl) ? { fetch: SB.createFetch({ url: pair.dbUrl, anonKey: pair.anonKey, fetch: window.fetch.bind(window) }), EventSource: SB.createEventSource({ url: pair.dbUrl, anonKey: pair.anonKey, fetch: window.fetch.bind(window) }) } : { fetch: window.fetch.bind(window), EventSource: window.EventSource };
    $('#remote').hidden = false; $('#bar').hidden = false;
    $('#pcname').textContent = pair.name;
    bindUi();
    connect();
    setInterval(renderPill, 5000);
    log('gm', 'Prêt. Dis ou écris une commande : « baisse le volume », « mets pause », « éteins le PC »…');
    registerSw();
  }
  try {
    const missing = [['GMProto', P], ['GMAssistant', A], ['GMStore', SB]].filter((x) => !x[1]).map((x) => x[0]);
    if (missing.length) throw new Error('fichiers manquants sur GitHub (' + missing.join(', ') + ') : envoie tous les fichiers du dossier phone, à la racine du dépôt');
    start();
  } catch (e) {
    const f = $('#fatal'); f.hidden = false; f.textContent = 'Erreur de chargement : ' + (e && e.message ? e.message : e);
  }
  window.__gmPhone = { handleText, send, get pair() { return pair; }, get tree() { return tree; } };
})();
