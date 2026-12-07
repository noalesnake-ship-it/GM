# GM — lanceur de bureau

Jeux (Steam, Xbox), musique, vidéo, applis et utilitaires sur un seul écran, avec des **vagues arc-en-ciel qui suivent tout le son du PC**.
Application Electron autonome : un seul installateur `GM-Setup-x.y.z.exe`, rien d'autre à télécharger.

## Construire l'installateur (sur ton PC Windows)

Prérequis : Node.js 22 (https://nodejs.org).

```
npm install
npm test
npm run dist
```

Résultat dans `dist/` : `GM-Setup-1.1.0.exe` (installateur) et `latest.yml` (utilisé pour les mises à jour).
Cela suffit pour installer sur ton PC. Pour publier via GitHub : pousse une étiquette (`git tag v1.1.0 && git push --tags`) et le workflow
`.github/workflows/build.yml` construit l'installateur sur un Windows et le met dans *Releases*.

> L'installateur n'est pas signé : Windows SmartScreen affichera « Windows a protégé votre ordinateur »
> → *Informations complémentaires* → *Exécuter quand même*. Seul un certificat de signature payant supprime cet écran.

## Installer / désinstaller

- **Installer** : double-clic sur `GM-Setup-x.y.z.exe` (installation pour ton compte, sans droits administrateur, dans `%LOCALAPPDATA%\Programs\GM`).
- **Désinstaller**, au choix :
  1. dans GM : `Ctrl+K` (ou `/`) puis taper **désinstaller GM** + Entrée ;
  2. dans GM : Paramètres → Infos → *Désinstaller GM…* ;
  3. icône GM de la barre des tâches → *Désinstaller GM…* ;
  4. Paramètres Windows → Applications → GM → Désinstaller.
  
  Une confirmation s'affiche, avec la case « Supprimer aussi mes réglages et ma disposition ». Tes jeux, musiques et fichiers ne sont jamais touchés.
  Journal en cas de souci : `%TEMP%\gm-uninstall.log`.

## Utilisation

| Raccourci | Action |
|---|---|
| `Ctrl+Alt+G` | afficher / masquer GM (partout dans Windows) |
| `Ctrl+K` ou `/` | palette de commandes (applis, réglages, « désinstaller GM »…) |
| `Ctrl+E` | modifier le bureau : glisser / redimensionner les bulles, *Annuler* (`Ctrl+Z`), *+ Bulle* |
| `Ctrl+,` | paramètres |

Les **vagues** démarrent avec GM. Paramètres → Vagues : couleurs (arc-en-ciel, unie, dégradé), hauteur, couches, vitesse, position, ou les couper.
Pour revenir au bureau Windows : bouton ⏻ → *Revenir à Windows*, ou désactiver le démarrage automatique dans Paramètres → Bureau.

## Ajouter du contenu sans réinstaller

Deux mécanismes distincts (Paramètres → Mises à jour) :

1. **Contenu** (applis, fonds, thèmes, dispositions) : GM lit un fichier `gm-content.json` hébergé en HTTPS (ex. un fichier dans un dépôt GitHub,
   adresse « raw »). Modèle : `gm-content.example.json`. Augmente `contentVersion` à chaque modification. Le fichier ne contient que des données
   (jamais de code) ; liens et couleurs sont validés. Ce que tu supprimes toi-même dans GM ne revient pas. Un fichier local peut aussi être importé.
2. **Nouvelle version de GM** : publie une nouvelle version dans *Releases* (`GM-Setup-x.y.z.exe` + `latest.yml`) et renseigne l'adresse
   (ex. `https://github.com/TON-COMPTE/TON-DEPOT/releases/latest/download`) dans Paramètres → Mises à jour.

## Assistant IA et télécommande par téléphone (nouveau en 1.1)

GM a sa propre IA : `Ctrl+J` ouvre l'assistant sur le PC, et ton téléphone peut le piloter **à la voix** : éteindre, redémarrer, veille, verrouiller,
volume (+ / − / valeur / muet), lecture / pause / suivant / précédent, lancer une appli, vagues, disposition, et **allumer le PC** (avec un relais, voir plus bas).

**Comment ça marche.** Le téléphone n'est pas relié directement au PC : les deux passent par une base **Supabase** *à toi* (gratuite ; Firebase marche aussi).
Chaque ordre est **signé** (HMAC-SHA256) avec une clé secrète connue uniquement de ton PC et de ton téléphone. Le PC ignore tout ordre non signé,
trop vieux ou rejoué, et n'exécute que des actions d'une **liste fermée** (pas de commande libre, pas de code). Éteindre / redémarrer / veille exigent
une confirmation sur le téléphone (et sont refusés sinon, même si quelqu'un forge un ordre). Après « éteins », un bouton *Annuler* reste actif 15 s.

**Mise en place (une fois, ~10 min)**
1. Sur supabase.com : **New project** (gratuit). Un projet dédié à GM est le plus simple ; de toute façon GM ne crée qu'une seule table, `gm_kv`.
2. **SQL Editor → New query** : colle le contenu de `phone/supabase.sql` (aussi dans GM → Paramètres → Téléphone, bouton *Copier le script SQL*) → **Run**.
   La table est verrouillée : personne ne peut la lire ni l'écrire directement ; seules 3 fonctions fermées y accèdent, et elles exigent ton « salon » secret (32 caractères, généré par GM).
3. **Project Settings → API** : note le **Project URL** (`https://xxxx.supabase.co`) et la clé publique **anon** (ou *publishable*). **Jamais** la clé `service_role` / *secret*.
4. Héberge l'application téléphone sur **GitHub Pages** (HTTPS obligatoire pour le micro) : dépôt public → *Add file → Upload files* → glisse **tous les fichiers** du dossier `phone/` (ils sont tous à plat, sans sous-dossier, exprès) → Commit ; puis Settings → Pages → branche `main`, dossier `/ (root)`.
5. Dans GM → Paramètres → **Téléphone** : colle l'URL Supabase, la clé publique et l'adresse de la page téléphone, active, puis *Créer l'appairage*.
6. Scanne le **QR code** avec le téléphone : la page s'ouvre, mémorise l'appairage et efface la clé de la barre d'adresse. Ajoute-la à l'écran d'accueil.
   *Renouveler l'appairage* (dans GM) change la clé et coupe aussitôt l'ancien téléphone (perte, vol) ; *Oublier ce PC* (menu ⋯ du téléphone) efface l'appairage côté téléphone.

> La clé publique Supabase est **publique par conception** (elle est dans le lien, ce n'est pas le secret). Le secret, c'est le salon + la clé de signature du QR code : ne le partage pas.
> Les projets Supabase gratuits sont **mis en pause après 7 jours sans activité** : tant que GM tourne sur ton PC, le projet reste actif ; si le PC reste éteint plus d'une semaine, réactive le projet depuis le tableau de bord.
> Le téléphone et le PC interrogent la base toutes les ~2 s : les ordres arrivent en 1 à 3 s, pas instantanément.

**IA pour les phrases libres.** Sans IA, GM comprend déjà les ordres simples en français (« baisse le volume », « mets pause », « éteins le PC dans 5 minutes »).
Pour parler librement : Paramètres → Téléphone → *IA de GM* → fournisseur **Google Gemini** (clé gratuite sur aistudio.google.com) ou **Claude**, et ta clé API
(stockée chiffrée par Windows, jamais dans les réglages). **Seules les phrases que GM ne comprend pas lui-même sont envoyées** au fournisseur ; l'IA ne peut
renvoyer que des actions de la liste fermée, validées par GM.

**Allumer le PC éteint.** Un PC éteint ne peut rien écouter : il faut un petit appareil **toujours allumé** sur le même réseau (Raspberry Pi, vieux PC, mini-serveur) :

```
GM_LINK="<lien d'appairage>" GM_MAC="AA:BB:CC:DD:EE:FF" node tools/wake-relay.js
```

(ou `--config wake-relay.json` avec `link`, `mac`, `broadcast`, `port`). Le lien d'appairage est celui du QR code (lien *Copier le lien* sous le QR code dans GM).
Côté PC : **Wake-on-LAN activé dans le BIOS/UEFI**, câble **Ethernet** (le Wi-Fi ne réveille généralement pas), et dans Windows : carte réseau → Gestion de l'alimentation → autoriser le réveil par paquet magique ;
désactiver le « démarrage rapide » si le réveil échoue après une extinction. Trouve la MAC : `ipconfig /all` (« Adresse physique »).

**Mises à jour.** L'application téléphone se met à jour toute seule (service worker : augmente `VERSION` dans `phone/sw.js` à chaque changement, relance `node tools/sync-phone.js`, publie).
GM se met à jour comme avant (Releases). Le fichier `gm-content.json` peut en plus apporter des **commandes vocales personnalisées** (`commands`, voir `gm-content.example.json`) :
une phrase → une liste d'actions de la liste fermée ; les actions dangereuses demandent toujours confirmation.

**Limites à connaître.**
- La reconnaissance vocale vient du navigateur du téléphone : fiable sur Chrome/Android ; sur iPhone elle marche dans Safari mais pas toujours une fois la page ajoutée à l'écran d'accueil → utilise alors le micro du clavier (dictée) dans la zone de texte.
- Hors de la maison, les ordres passent par Internet (Supabase) ; seul le **réveil** dépend du relais local.
- Le relais et le PC doivent avoir l'heure à peu près juste (tolérance ±2 min) ; sinon le PC répond « horloge ».
- Si GM est fermé, le PC ne répond pas (le téléphone l'indique). GM démarre avec Windows, sauf si tu l'as désactivé.

## Tests

- `npm test` : 132 tests automatiques (commandes, Steam, Xbox, config, contenu, désinstallation, assistant, protocole signé, relais, IA simulée, relais de réveil, page téléphone).
- `tools/e2e.js` : test dans un vrai Electron (glisser une bulle, annuler, sauvegarde, « désinstaller GM », assistant, appairage QR).
- `tools/e2e-phone.js` : la vraie page téléphone ↔ base Supabase simulée (HTTPS) ↔ GM, avec commandes système *enregistrées sans être exécutées* (nécessite root pour le port 443 ; voir l'en-tête du fichier).
- `GM_PG_TEST="-h /tmp/pg -p 54329 -U postgres" npm test` : en plus, rejoue `phone/supabase.sql` et toute la chaîne sur un **vrai PostgreSQL** (rôle `anon`) ; ignoré sinon.


## À vérifier une fois sur ton PC (non testable hors Windows)

1. Installer → GM démarre, raccourci Bureau + Menu Démarrer créés.
2. Jouer de la musique (Spotify, YouTube…) → les vagues réagissent (capture « loopback » du son système).
3. Steam / Xbox : tes jeux apparaissent (Paramètres → Bibliothèque → Rescanner).
4. Redémarrer Windows → GM se lance seul (désactivable).
5. Désinstaller par `Ctrl+K` « désinstaller GM » : le dossier, les raccourcis et l'entrée dans *Applications* disparaissent, puis le message « GM a été désinstallé ».
6. Réinstaller par-dessus un GM existant et refaire un cycle installer / désinstaller.
7. Téléphone : `shutdown /s /t 15` réel (puis *Annuler*), volume et lecture / pause réels (touches multimédia), veille, verrouillage.
8. Téléphone : micro sur ton navigateur (Chrome/Android ou Safari/iPhone), avec 4G (hors Wi-Fi maison).
9. Relais de réveil : PC éteint complètement → bouton *Allumer* → le PC démarre.
10. IA : test avec ta clé (Paramètres → Téléphone → *Tester*), puis une phrase libre (« mets un peu moins fort et passe à la suivante »).
