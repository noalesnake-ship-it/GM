'use strict';
// Noyau de l'assistant GM : comprend une phrase (français / anglais), la transforme en ACTIONS
// de la liste blanche ci-dessous, et valide toute action venant d'ailleurs (téléphone, IA).
// Fonctions pures, sans Electron : utilisé tel quel par GM (PC) et par l'application téléphone.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GMAssistant = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // Liste blanche : rien d'autre ne peut jamais être exécuté.
  const ACTIONS = {
    'power.shutdown': { label: 'Éteindre le PC', danger: true },
    'power.restart': { label: 'Redémarrer le PC', danger: true },
    'power.sleep': { label: 'Mettre le PC en veille', danger: true },
    'power.lock': { label: 'Verrouiller la session', danger: false },
    'power.cancel': { label: 'Annuler l’extinction', danger: false },
    'wake': { label: 'Allumer le PC', danger: false },
    'volume.up': { label: 'Monter le volume', danger: false },
    'volume.down': { label: 'Baisser le volume', danger: false },
    'volume.mute': { label: 'Couper / remettre le son', danger: false },
    'volume.set': { label: 'Régler le volume', danger: false },
    'media.playpause': { label: 'Lecture / pause', danger: false },
    'media.play': { label: 'Lecture', danger: false },
    'media.pause': { label: 'Pause', danger: false },
    'media.next': { label: 'Piste suivante', danger: false },
    'media.prev': { label: 'Piste précédente', danger: false },
    'media.stop': { label: 'Arrêter la lecture', danger: false },
    'launch': { label: 'Lancer une appli', danger: false },
    'gm.waves': { label: 'Vagues', danger: false },
    'gm.layout': { label: 'Changer de disposition', danger: false },
    'ask': { label: 'Question à l’assistant', danger: false },
    'status': { label: 'État du PC', danger: false },
    'discord.recap': { label: 'Résumé Discord', danger: false },
    'discord.calls': { label: 'Appels manqués Discord', danger: false },
    'discord.send': { label: 'Envoyer un message Discord', danger: true },     // toujours confirmé
  };
  const MAX_TEXT = 300;
  const MAX_MSG = 400;

  function normalize(input) {
    return String(input == null ? '' : input)
      .normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/[^\p{L}\p{N}\s%]/gu, ' ').replace(/\s+/g, ' ').trim();
  }
  const clampInt = (v, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null; };

  /** Nettoie et valide une action venant de n'importe où. Renvoie null si invalide. */
  function validateAction(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const a = raw.a;
    if (typeof a !== 'string' || !Object.prototype.hasOwnProperty.call(ACTIONS, a)) return null;
    const out = { a };
    switch (a) {
      case 'power.shutdown': case 'power.restart': {
        const d = raw.delay == null ? 15 : clampInt(raw.delay, 0, 600);
        if (d == null) return null;
        out.delay = d; break;
      }
      case 'volume.up': case 'volume.down': {
        const n = raw.amount == null ? 10 : clampInt(raw.amount, 1, 100);
        if (n == null) return null;
        out.amount = n; break;
      }
      case 'volume.set': {
        const n = clampInt(raw.value, 0, 100);
        if (n == null || raw.value === '' || raw.value === null) return null;
        out.value = n; break;
      }
      case 'launch': {
        const n = typeof raw.name === 'string' ? raw.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) : '';
        if (!n) return null;
        out.name = n; break;
      }
      case 'gm.waves': {
        if (raw.value !== 'on' && raw.value !== 'off') return null;
        out.value = raw.value; break;
      }
      case 'gm.layout': {
        const n = clampInt(raw.value, 1, 20);
        if (n == null) return null;
        out.value = n; break;
      }
      case 'discord.send': {
        const to = typeof raw.to === 'string' ? raw.to.trim() : '';
        if (!/^@[\p{L}\p{N}_.\-]{2,32}$/u.test(to) && !/^#[\p{L}\p{N}_\-]{1,60}$/u.test(to)) return null;   // « @pseudo » ou « #salon » : jamais un nom approximatif
        const t = typeof raw.text === 'string' ? raw.text.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_MSG) : '';
        if (!t) return null;
        out.to = to; out.text = t.replace(/@(everyone|here)/gi, '@\u200b$1'); break;
      }
      case 'ask': {
        const t = typeof raw.text === 'string' ? raw.text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_TEXT) : '';
        if (!t) return null;
        out.text = t; break;
      }
      default: break;
    }
    return out;
  }

  const isDangerous = (act) => !!(act && ACTIONS[act.a] && ACTIONS[act.a].danger);

  /** Phrase française décrivant une action (confirmations, réponses). */
  function describe(act) {
    if (!act || !ACTIONS[act.a]) return '';
    switch (act.a) {
      case 'power.shutdown': return act.delay ? `Éteindre le PC dans ${act.delay} s` : 'Éteindre le PC maintenant';
      case 'power.restart': return act.delay ? `Redémarrer le PC dans ${act.delay} s` : 'Redémarrer le PC maintenant';
      case 'volume.up': return `Volume +${act.amount}`;
      case 'volume.down': return `Volume −${act.amount}`;
      case 'volume.set': return `Volume à ${act.value} %`;
      case 'launch': return `Lancer « ${act.name} »`;
      case 'gm.waves': return act.value === 'on' ? 'Activer les vagues' : 'Désactiver les vagues';
      case 'gm.layout': return `Disposition ${act.value}`;
      case 'ask': return act.text;
      case 'discord.send': return `Envoyer à ${act.to} : « ${act.text.length > 120 ? act.text.slice(0, 117) + '…' : act.text} »`;
      default: return ACTIONS[act.a].label;
    }
  }

  // ---------------------------------------------------------------- analyse d'une phrase
  const FILLERS = [
    /^(?:ok|okay|hey|salut|dis|yo)\s+(?:gm|jarvis)\s+/, /^(?:gm|jarvis)\s+/,
    /^(?:s il te plait|stp|svp|please)\s+/, /^(?:peux tu|pourrais tu|tu peux|pouvez vous|pourriez vous|j aimerais que tu|je veux que tu|je voudrais que tu|il faut que tu|can you|could you|please)\s+/,
    /^(?:maintenant|vite|la)\s+/,
  ];
  const TAIL = /\s+(?:s il te plait|stp|svp|please|maintenant|tout de suite|merci|vite)$/;

  function stripFillers(n) {
    let s = n, prev;
    do { prev = s; for (const r of FILLERS) s = s.replace(r, ''); s = s.replace(TAIL, ''); } while (s !== prev);
    return s.trim();
  }

  const PC = '(?:le |la |mon |ma |ce |l |the |my |this )?(?:pc|p c|ordi|ordinateur|computer|machine|laptop)';
  function delayFrom(n) {
    const m = n.match(/\bdans (\d{1,3}) ?(secondes?|sec|s|minutes?|min|m)\b/);
    if (!m) return null;
    const v = Number(m[1]);
    return /^m/.test(m[2]) ? Math.min(600, v * 60) : Math.min(600, v);
  }
  function percentFrom(n) {
    const m = n.match(/\b(\d{1,3}) ?(?:%|pour ?cent|pourcent)?/);
    return m ? Math.min(100, Number(m[1])) : null;
  }

  // « écris à @marie : je suis en retard » · « envoie un message à arobase marie que j arrive » · « écris dans #général salut »
  const SEND_VERB = '(?:ecris|écris|ecrire|écrire|envoie|envoyer|dis|dire|dit|message|mp|texto|poste|poster)';
  const HANDLE = '(?:@|arobase\\s+|arobaz\\s+)([\\p{L}\\p{N}_.\\-]{2,32})';
  const SEP = '\\s*(?:[:,;\\-–—]|que\\b|qu[\'’]|de lui dire)?\\s*';
  const SEND_USER = new RegExp(`^(?:(?:ok|hey|salut)\\s+gm[\\s,]+)?(?:(?:peux|peut|pourrais)[- ]tu\\s+|tu peux\\s+)?${SEND_VERB}\\s+(?:un\\s+(?:message|mp|texto|petit mot)\\s+)?(?:à|a|au|pour)\\s+${HANDLE}${SEP}(.+)$`, 'iu');
  const SEND_CHAN = new RegExp(`^(?:(?:ok|hey|salut)\\s+gm[\\s,]+)?${SEND_VERB}\\s+(?:un\\s+message\\s+)?(?:dans|sur)\\s+(?:le\\s+salon\\s+)?(?:#|diese\\s+)([\\p{L}\\p{N}_\\-]{1,60})${SEP}(.+)$`, 'iu');
  function parseDiscordSend(raw) {
    const t = String(raw).trim();
    let m = SEND_USER.exec(t);
    if (m) return { a: 'discord.send', to: '@' + m[1], text: m[2] };
    m = SEND_CHAN.exec(t);
    if (m) return { a: 'discord.send', to: '#' + m[1], text: m[2] };
    return null;
  }
  /** « écris à marie … » sans @ : on ne devine JAMAIS un destinataire, on explique comment faire. */
  function sendWithoutHandle(raw) {
    const t = String(raw).trim();
    return new RegExp(`^(?:(?:ok|hey|salut)\\s+gm[\\s,]+)?(?:(?:peux|peut|pourrais)[- ]tu\\s+|tu peux\\s+)?${SEND_VERB}\\s+(?:un\\s+(?:message|mp|texto)\\s+)?(?:à|a|au|pour)\\s+(?!@|arobase|arobaz)\\S+`, 'iu').test(t)
      && !/^(?:dis|dire|dit)\s+(?:à|a)\s+(?:gm|jarvis)\b/i.test(t);
  }

  function parseOne(n) {
    if (!n) return null;
    // --- Discord : résumé / appels manqués (la phrase doit parler de discord ou de messages/appels « manqués »)
    if (/\bappels? (?:manques?|rates?)\b/.test(n) || (/\bdiscord\b/.test(n) && /\bappels?\b/.test(n))) return { a: 'discord.calls' };
    if (!/^(?:lance|ouvre|ouvrir|demarre|open|launch|start)\b/.test(n)
      && ((/\bdiscord\b/.test(n) && /\b(?:resume|recap|bilan|messages?|notifications?|mentions?|nouveau|nouveaux|neuf|non lus?)\b/.test(n))
        || /\bmessages? (?:manques?|non lus?)\b/.test(n))) return { a: 'discord.recap' };
    // --- alimentation
    {
      const dl = '(?: dans \\d.*)?';
      if (new RegExp(`^(?:eteins?|eteindre|arrete|arreter|stoppe|stopper|shut ?down|power off|turn off|switch off) ${PC}${dl}$`).test(n)
        || new RegExp(`^(?:shut ?down|power off)${dl}$`).test(n)) { const d = delayFrom(n); return { a: 'power.shutdown', delay: d == null ? 15 : d }; }
    }
    if (new RegExp(`^(?:redemarre|redemarrer|reboot|restart|relance)(?: ${PC})?(?: dans \\d.*)?$`).test(n)) { const d = delayFrom(n); return { a: 'power.restart', delay: d == null ? 15 : d }; }
    if (new RegExp(`^(?:(?:mets?|met|mettre|passe|passer|place|placer|sleep|suspend)(?: ${PC})?(?: en)? ?)?(?:veille|mise en veille|sleep)(?: ${PC})?$`).test(n)) return { a: 'power.sleep' };
    if (new RegExp(`^(?:verrouille|verrouiller|lock|bloque|bloquer)(?: ${PC}| la session| l ecran| ma session)?$`).test(n)) return { a: 'power.lock' };
    if (/^(?:annule|annuler|stop|arrete|cancel)(?: l| la| le)?(?: extinction| arret| redemarrage| shutdown| restart)$/.test(n) || /^(?:annule|annuler|cancel)$/.test(n)) return { a: 'power.cancel' };
    if (new RegExp(`^(?:allume|allumer|reveille|reveiller|demarre|demarrer|rallume|wake|wake up|turn on|power on|boot)(?: ${PC})(?: a distance)?$`).test(n) || /^(?:wake on lan|wol)$/.test(n)) return { a: 'wake' };

    // --- volume
    if (/^(?:coupe|couper|mute|desactive|desactiver)(?: le| tout le)? (?:son|volume|sons)$/.test(n) || /^(?:muet|mute|silence|coupe le son|remets? le son|reactive le son|unmute|demute)$/.test(n)) return { a: 'volume.mute' };
    let m = n.match(/^(?:mets?|met|mettre|regle|regler|passe|passer|monte|baisse|set|put)?(?: le| du| au)? ?(?:volume|son)(?: a| sur| au| to| at)? ?(\d{1,3}) ?(?:%|pour ?cent|pourcent)?$/);
    if (m) return { a: 'volume.set', value: Math.min(100, Number(m[1])) };
    m = n.match(/^(?:mets?|met|mettre)(?: le)? (?:volume|son) (?:a )?(?:fond|max|maximum)$/);
    if (m) return { a: 'volume.set', value: 100 };
    m = n.match(/^(?:mets?|met|mettre)(?: le)? (?:volume|son) (?:a )?(?:moitie|la moitie)$/);
    if (m) return { a: 'volume.set', value: 50 };
    m = n.match(/^(?:baisse|baisser|diminue|diminuer|reduis|reduire|descends?|moins fort|volume down|lower|turn down|decrease)(?: (?:un peu|beaucoup|legerement))?(?: (?:le|du|ce))?(?: (?:volume|son))?(?: (?:de|d|a|of|by))? ?(\d{1,3})? ?(?:%|pour ?cent|pourcent)?$/);
    if (m && /(baisse|diminu|reduis|reduire|descend|moins fort|down|lower|decrease)/.test(n)) {
      const big = /beaucoup/.test(n), small = /(un peu|legerement)/.test(n);
      return { a: 'volume.down', amount: m[1] ? Math.min(100, Number(m[1])) : big ? 30 : small ? 5 : 10 };
    }
    m = n.match(/^(?:monte|monter|augmente|augmenter|plus fort|volume up|raise|turn up|increase|accentue)(?: (?:un peu|beaucoup|legerement))?(?: (?:le|du|ce))?(?: (?:volume|son))?(?: (?:de|d|a|of|by))? ?(\d{1,3})? ?(?:%|pour ?cent|pourcent)?$/);
    if (m && /(monte|augment|plus fort|up|raise|increase|accentue)/.test(n)) {
      const big = /beaucoup/.test(n), small = /(un peu|legerement)/.test(n);
      return { a: 'volume.up', amount: m[1] ? Math.min(100, Number(m[1])) : big ? 30 : small ? 5 : 10 };
    }

    // --- lecture
    if (/^(?:mets?|met|mettre) (?:la |le |de la )?(?:musique|video|lecture|son) en pause$/.test(n)) return { a: 'media.pause' };
    if (/^(?:mets? |met |mettre )?(?:en )?pause(?: la)?(?: musique| video| lecture| son)?$/.test(n) || /^(?:pause|stoppe la musique|arrete la musique|coupe la musique|pause music)$/.test(n)) return { a: 'media.pause' };
    if (/^(?:mets? |met |mettre |remets? |remet |relance |reprends |reprendre |joue |jouer |lance |lancer |demarre )?(?:la |de la |le )?(?:musique|lecture|play|video|son)?(?: play)?$/.test(n) && /(musique|lecture|play|video|reprend|reprends|joue|remet|relance)/.test(n) && !/(volume|son )/.test(n)) return { a: 'media.play' };
    if (/^(?:play|lecture|resume|reprends|reprendre)$/.test(n)) return { a: 'media.play' };
    if (/^(?:play pause|lecture pause|play\/pause)$/.test(n)) return { a: 'media.playpause' };
    if (/^(?:suivant|suivante|prochain|prochaine|next|passe|passer|saute|sauter)(?: la| le| a la| au)?(?: (?:musique|piste|chanson|titre|morceau|son|video))?(?: suivant| suivante| prochain| prochaine)?$/.test(n) && !/^(?:passe|passer|saute|sauter)$/.test(n)) return { a: 'media.next' };
    if (/^(?:musique suivante|piste suivante|chanson suivante|titre suivant|morceau suivant|next track|next song|skip)$/.test(n)) return { a: 'media.next' };
    if (/^(?:precedent|precedente|previous|retour|reviens|revenir|recule|reculer)(?: a la| au| la| le)?(?: (?:musique|piste|chanson|titre|morceau|son))?(?: precedent| precedente)?$/.test(n) || /^(?:musique precedente|piste precedente|chanson precedente|titre precedent|morceau precedent|previous track|previous song)$/.test(n)) return { a: 'media.prev' };
    if (/^(?:stop|arrete|arreter)(?: la)?(?: musique| lecture| video)$/.test(n)) return { a: 'media.stop' };

    // --- GM
    if (/^(?:active|activer|allume|allumer|mets?|remets?) (?:les )?vagues?$/.test(n) || /^vagues? (?:on|oui|activees?)$/.test(n)) return { a: 'gm.waves', value: 'on' };
    if (/^(?:desactive|desactiver|coupe|couper|eteins?|enleve|enlever|retire|retirer|supprime) (?:les )?vagues?$/.test(n) || /^vagues? (?:off|non|desactivees?)$/.test(n)) return { a: 'gm.waves', value: 'off' };
    m = n.match(/^(?:disposition|dispo|layout|bureau|theme) (\d{1,2})$/);
    if (m) return { a: 'gm.layout', value: Number(m[1]) };
    if (/^(?:etat|statut|status)(?: du| de mon)?(?: pc| ordi| ordinateur)?$/.test(n) || /^(?:est ce que )?(?:mon )?(?:pc|ordi) (?:est )?(?:allume|en ligne|en marche)$/.test(n)) return { a: 'status' };

    // --- lancer une appli
    m = n.match(/^(?:lance|lancer|ouvre|ouvrir|demarre|demarrer|open|launch|start|va sur|joue a|jouer a)(?: (?:l|la|le|les|mon|ma|mes|un|une|moi))? ?(?:application |appli |app |jeu )?(.{1,60})$/);
    if (m) {
      const name = m[1].trim();
      if (name && !/^(?:la |de la |le |de l )?(?:musique|lecture|video|son|play|pause)$/.test(name)) return { a: 'launch', name };
    }
    return null;
  }

  /**
   * Comprend une phrase. Renvoie { actions: [...] } ou null si rien de sûr n'est compris
   * (l'appelant peut alors la confier à l'IA conversationnelle).
   * Plusieurs ordres : « baisse le volume et mets pause » — tout ou rien.
   */
  function parseText(input) {
    const raw = String(input == null ? '' : input);
    if (raw.length > 400) return null;
    const ds = parseDiscordSend(raw);          // un message à envoyer est pris tel quel (casse, accents, « et » inclus), jamais découpé
    if (ds) { const v = validateAction(ds); return v ? { actions: [v] } : null; }
    let n = stripFillers(normalize(raw));
    if (!n) return null;
    const parts = n.split(/\s+(?:et|puis|ensuite|and then|then|and)\s+/).map((p) => stripFillers(p)).filter(Boolean);
    if (parts.length > 4) return null;
    const actions = [];
    for (const p of parts) {
      const one = parseOne(p);
      const v = one && validateAction(one);
      if (!v) return null;
      actions.push(v);
    }
    return actions.length ? { actions } : null;
  }

  /** Commandes personnalisées (apportées par gm-content.json) : phrase exacte → actions. */
  function sanitizeCustomCommands(list) {
    const out = [];
    if (!Array.isArray(list)) return out;
    for (const c of list.slice(0, 100)) {
      if (!c || typeof c !== 'object') continue;
      const phrases = (Array.isArray(c.phrases) ? c.phrases : []).map((p) => normalize(String(p).slice(0, 80))).filter(Boolean).slice(0, 10);
      const actions = (Array.isArray(c.actions) ? c.actions : []).slice(0, 5).map(validateAction).filter(Boolean).filter((x) => x.a !== 'ask');
      const id = typeof c.id === 'string' && /^[\w.-]{1,60}$/.test(c.id) ? c.id : null;
      if (!id || !phrases.length || !actions.length) continue;
      out.push({ id, phrases, actions });
    }
    return out;
  }
  function matchCustom(input, customs) {
    const n = stripFillers(normalize(input));
    if (!n || !Array.isArray(customs)) return null;
    for (const c of customs) if (c.phrases.includes(n)) return { actions: c.actions.slice(), custom: c.id };
    return null;
  }

  return { ACTIONS, validateAction, isDangerous, describe, parseText, normalize, sanitizeCustomCommands, matchCustom, sendWithoutHandle, MAX_TEXT, MAX_MSG };
});
