// File de préparation Prenot@Mi. Tout reste dans ce navigateur : aucune requête réseau,
// aucune soumission, aucune connexion au portail.
'use strict';

const KEY = 'prenotami-file-v1';
const DEFAULT_TZ = 'Africa/Tunis';
const HOUR = 3600000;

const PREREQS = {
  account: 'Compte Prenot@Mi : connexion testée à la main',
  passport: 'Passeport en cours de validité',
  diploma: 'Diplôme et relevés de notes réunis',
  translation: 'Traductions et légalisations prêtes',
  form: 'Formulaire et justificatifs du consulat prêts',
};

const RESULTS = {
  Tentative: ['Aucun créneau', 'Créneau réservé', 'Session expirée', 'Erreur du site', 'Autre'],
  Vérification: ['Conforme', 'À corriger'],
};
const BOOKED = 'Créneau réservé';

// ---------- Temps (fonctions pures, testées dans app.test.js) ----------

const resolveTz = (tz) => (tz === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : tz);

function validTz(tz) {
  if (tz === 'local') return true;
  try { return typeof tz === 'string' && !!new Intl.DateTimeFormat('fr', { timeZone: tz }); } catch { return false; }
}

const dateFormats = new Map();
/** Date civile AAAA-MM-JJ de l'instant `ts` dans le fuseau. */
function localDate(ts, tz) {
  const zone = resolveTz(tz);
  if (!dateFormats.has(zone)) {
    dateFormats.set(zone, new Intl.DateTimeFormat('en-US', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    }));
  }
  const p = Object.fromEntries(dateFormats.get(zone).formatToParts(ts).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

// Premier instant de ]lo, hi] où `test` devient vrai. Chercher le changement de date, plutôt que
// d'ajouter 24 h, reste juste les jours de changement d'heure (23 h, 25 h, ou 00:00 inexistant).
function firstInstant(lo, hi, test) {
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (test(mid)) hi = mid; else lo = mid;
  }
  return hi;
}

function nextMidnight(now, tz) {
  const today = localDate(now, tz);
  return firstInstant(now, now + 26 * HOUR, (t) => localDate(t, tz) > today);
}

function lastMidnight(now, tz) {
  const today = localDate(now, tz);
  return firstInstant(now - 26 * HOUR, now, (t) => localDate(t, tz) >= today);
}

function formatDuration(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, '0')).join(':');
}

// ---------- Modèle ----------

const newId = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const time = (v) => (Number.isFinite(v) && Math.abs(v) < 8e15 ? v : null);

/** Reconstruit une fiche champ par champ : rien d'inattendu ne passe d'un fichier importé. */
function cleanFiche(raw) {
  const f = raw && typeof raw === 'object' ? raw : {};
  const date = /^\d{4}-\d{2}-\d{2}$/.test(f.targetDate) ? f.targetDate : '';
  return {
    id: text(f.id, 80) || newId(),
    passport: text(f.passport, 20).replace(/\s/g, '').toUpperCase(),
    extra: text(f.extra, 500),
    checks: Object.fromEntries(Object.keys(PREREQS).map((k) => [k, f.checks?.[k] === true])),
    anyDate: f.anyDate !== false || !date,
    targetDate: date,
    armed: f.armed !== false,
    done: f.done === true,
    readyAt: time(f.readyAt),
    history: (Array.isArray(f.history) ? f.history : [])
      .filter((h) => h && time(h.at) !== null)
      .map((h) => ({ at: h.at, kind: text(h.kind, 40), result: text(h.result, 80), note: text(h.note, 300) })),
  };
}

function cleanState(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    tz: validTz(s.tz) ? s.tz : DEFAULT_TZ,
    target: time(s.target),       // prochain 00:00 attendu ; s'il est dépassé au réveil, on rattrape
    lastFired: time(s.lastFired),
    fiches: (Array.isArray(s.fiches) ? s.fiches : []).map(cleanFiche),
  };
}

const missing = (f) => Object.keys(PREREQS).filter((k) => !f.checks[k]);

function statusOf(f, now, tz) {
  if (f.done) return ['done', 'Terminée'];
  if (f.readyAt !== null) return ['ready', 'PRÊT'];
  if (!f.armed) return ['paused', 'En pause'];
  if (missing(f).length) return ['todo', 'À compléter'];
  if (!f.anyDate && f.targetDate <= localDate(now, tz)) return ['todo', 'Date passée'];
  return ['waiting', 'Attend 00:00'];
}

/** Applique le passage à 00:00. Un seul déclenchement par minuit, même après une longue veille. */
function passMidnight(state, now) {
  const midnight = lastMidnight(now, state.tz);
  const from = localDate(Math.min(state.target ?? midnight, midnight), state.tz);
  const to = localDate(midnight, state.tz);
  state.target = nextMidnight(now, state.tz);
  const out = { midnight, late: now - midnight, ready: [], blocked: [] };
  if (midnight === state.lastFired) return out; // horloge reculée d'une seconde après l'alerte
  state.lastFired = midnight;
  for (const f of state.fiches) {
    const due = f.anyDate || (from <= f.targetDate && f.targetDate <= to);
    if (!f.armed || f.done || !due) continue;
    if (missing(f).length) { out.blocked.push(f.id); continue; }
    f.readyAt = midnight;
    out.ready.push(f.id);
  }
  return out;
}

// ---------- Chiffrement de l'export : PBKDF2-SHA-256 puis AES-256-GCM ----------

const ITERATIONS = 600000;
const toB64 = (bytes) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(passphrase, salt, iterations) {
  if (!globalThis.crypto?.subtle) throw new Error('Chiffrement indisponible : ouvrez la page en https ou sur localhost.');
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function encryptJson(data, passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, ITERATIONS);
  const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(data)));
  return JSON.stringify({
    format: KEY, cipher: 'AES-256-GCM', kdf: 'PBKDF2-SHA-256', iterations: ITERATIONS,
    salt: toB64(salt), iv: toB64(iv), data: toB64(new Uint8Array(box)),
  }, null, 2);
}

async function decryptJson(fileText, passphrase) {
  let salt, iv, data, file;
  try {
    file = JSON.parse(fileText);
    [salt, iv, data] = [file.salt, file.iv, file.data].map(fromB64);
  } catch { throw new Error("Ce fichier n'est pas une sauvegarde de cette application."); }
  const n = file.iterations;
  if (file.format !== KEY || !Number.isInteger(n) || n < 1 || n > 5000000) {
    throw new Error("Ce fichier n'est pas une sauvegarde de cette application.");
  }
  const key = await deriveKey(passphrase, salt, n);
  try {
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data)));
  } catch { throw new Error('Phrase secrète incorrecte ou fichier modifié.'); }
}

// ---------- Interface ----------

function startApp() {
  const $ = (id) => document.getElementById(id);
  const form = $('fiche-form');
  let sim = null;   // simulation en cours : { offset, real } ; `real` est l'état réel, intact
  let state = load();
  let editing = null;
  let lastRecalc = 0;
  const openHistory = new Set(); // historiques dépliés, conservés quand la liste est redessinée
  let shownSecond = '';

  const now = () => Date.now() + (sim ? sim.offset : 0);
  const say = (id, message, bad = false) => { $(id).textContent = message; $(id).classList.toggle('bad', bad); };

  function load() {
    try { return cleanState(JSON.parse(localStorage.getItem(KEY))); } catch { return cleanState(null); }
  }
  function save() {
    if (sim) return; // une simulation n'écrit jamais rien
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {
      say('form-msg', "Enregistrement local impossible : exportez vos fiches avant de fermer l'onglet.", true);
    }
  }

  // Tout le texte passe par des nœuds texte : une fiche importée ne peut pas injecter de HTML.
  function h(tag, props = {}, ...children) {
    const el = Object.assign(document.createElement(tag), props);
    el.append(...children.filter((c) => c != null));
    return el;
  }

  const fmt = (ts, opts, tz = state.tz) =>
    new Intl.DateTimeFormat('fr-FR', { timeZone: resolveTz(tz), hourCycle: 'h23', ...opts }).format(ts);
  const HM = { hour: '2-digit', minute: '2-digit' };
  const STAMP = { day: '2-digit', month: '2-digit', year: 'numeric', ...HM };
  const frDate = (iso) => iso.split('-').reverse().join('/');

  // ---- Horloge ----

  function tick() {
    // Le vrai minuit est prioritaire sur une simulation oubliée.
    if (sim && sim.real.target !== null && Date.now() >= sim.real.target) stopSim();
    const t = now();
    if (state.target !== null && t >= state.target) {
      const result = passMidnight(state, t);
      save();
      renderQueue();
      if (result.ready.length || result.blocked.length) raiseAlert(result);
    } else if (state.target === null || Math.abs(t - lastRecalc) > 30000) {
      // Recalcul régulier : horloge corrigée, fuseau de l'appareil changé, etc.
      lastRecalc = t;
      const target = nextMidnight(t, state.tz);
      if (target !== state.target) { state.target = target; save(); renderClockDetails(); }
    }
    const left = formatDuration(state.target - t);
    if (left !== shownSecond) {
      shownSecond = left;
      $('countdown').textContent = left;
      document.title = `${sim ? '[Simulation] ' : ''}${left} · File Prenot@Mi`;
    }
  }

  function renderClockDetails() {
    if (state.target === null) return;
    const t = state.target;
    $('target').textContent = `${fmt(t, { weekday: 'long', day: 'numeric', month: 'long' })}, ${fmt(t, HM)}`;
    $('equiv').textContent = `Au même instant : ${fmt(t, HM, 'Europe/Rome')} à Rome, ${fmt(t, HM, 'local')} sur cet appareil.`;
  }

  function fillTimezones() {
    const all = Intl.supportedValuesOf?.('timeZone') ?? ['Europe/Paris', 'UTC'];
    const top = [['Africa/Tunis', 'Africa/Tunis (Tunis)'], ['Europe/Rome', 'Europe/Rome (Italie)'],
      ['local', `Heure locale (${resolveTz('local')})`]];
    if (!all.includes(state.tz) && !top.some(([v]) => v === state.tz)) all.unshift(state.tz);
    $('tz').replaceChildren(
      h('optgroup', { label: 'Usuels' }, ...top.map(([value, label]) => h('option', { value }, label))),
      h('optgroup', { label: 'Tous les fuseaux' },
        ...all.filter((z) => !top.some(([v]) => v === z)).map((z) => h('option', { value: z }, z))));
    $('tz').value = state.tz;
  }

  // ---- File ----

  function renderQueue() {
    const t = now();
    const list = state.fiches;
    $('empty').hidden = list.length > 0;
    $('count').textContent = list.length ? `${list.length} fiche${list.length > 1 ? 's' : ''}` : '';
    $('queue').replaceChildren(...list.map((f) => card(f, t)));
  }

  function card(f, t) {
    const [code, label] = statusOf(f, t, state.tz);
    const lacks = missing(f);
    const button = (labelText, onclick, className = '') => h('button', { type: 'button', onclick, className }, labelText);
    const update = (patch) => { Object.assign(f, patch); save(); renderQueue(); };

    const result = h('select', { ariaLabel: 'Résultat constaté' }, ...Object.entries(RESULTS).map(([kind, values]) =>
      h('optgroup', { label: kind }, ...values.map((v) => h('option', { value: `${kind}|${v}` }, v)))));
    const note = h('input', { type: 'text', maxLength: 300, placeholder: 'Note (facultatif)', ariaLabel: 'Note' });
    const log = h('form', {
      className: 'log',
      onsubmit: (e) => {
        e.preventDefault();
        const [kind, value] = result.value.split('|');
        f.history.unshift({ at: Date.now(), kind, result: value, note: note.value.trim() });
        // Une tentative consomme l'état PRÊT ; la fiche attend alors le prochain 00:00.
        update(kind === 'Tentative' ? { readyAt: null, done: f.done || value === BOOKED } : {});
      },
    }, result, note, h('button', {}, 'Consigner'));

    const masked = f.passport.slice(0, 2) + '•'.repeat(Math.max(0, f.passport.length - 4)) + f.passport.slice(-2);
    const number = h('button', {
      type: 'button', className: 'number', title: 'Afficher ou masquer', ariaLabel: 'Afficher ou masquer le numéro de passeport',
      onclick: () => { number.textContent = number.textContent === masked ? f.passport : masked; },
    }, masked);

    return h('li', { className: `card ${code}` },
      h('div', { className: 'card-head' }, number, h('span', { className: 'status' }, label)),
      f.extra ? h('p', { className: 'extra' }, f.extra) : null,
      h('p', { className: 'meta' }, f.anyDate ? 'Valable toute date' : `Pour le ${frDate(f.targetDate)}`,
        ` · prérequis ${Object.keys(PREREQS).length - lacks.length}/${Object.keys(PREREQS).length}`),
      lacks.length ? h('p', { className: 'lacks' }, `Reste à vérifier : ${lacks.map((k) => PREREQS[k]).join(' ; ')}`) : null,
      h('div', { className: 'actions' },
        code === 'ready' ? button('Afficher le récapitulatif', () => openReady([f.id], []), 'primary') : null,
        button('Modifier', () => edit(f)),
        f.done || f.readyAt !== null
          ? button('Remettre en attente', () => update({ done: false, readyAt: null, armed: true }))
          : button(f.armed ? 'Mettre en pause' : 'Reprendre', () => update({ armed: !f.armed })),
        button('Supprimer', () => {
          if (!confirm('Supprimer cette fiche et son historique ?')) return;
          state.fiches = state.fiches.filter((x) => x !== f);
          if (editing === f.id) resetForm();
          save(); renderQueue();
        }, 'quiet')),
      h('details', {
        open: openHistory.has(f.id),
        ontoggle: (e) => { if (e.target.open) openHistory.add(f.id); else openHistory.delete(f.id); },
      }, h('summary', {}, `Historique (${f.history.length})`), log,
        h('ul', { className: 'history' }, ...f.history.map((e) =>
          h('li', {}, h('time', {}, fmt(e.at, STAMP)), ` ${e.kind} : ${e.result}${e.note ? ` (${e.note})` : ''}`)))));
  }

  // ---- Formulaire ----

  $('prereqs').append(...Object.entries(PREREQS).map(([k, label]) =>
    h('label', { className: 'check' }, h('input', { type: 'checkbox', name: `check-${k}` }), label)));

  function syncDate() {
    $('date-row').hidden = form.anyDate.checked;
    form.targetDate.required = !form.anyDate.checked;
  }
  function resetForm() {
    editing = null;
    form.reset();
    syncDate();
    $('form-title').textContent = 'Nouvelle fiche';
    $('submit').textContent = 'Ajouter à la file';
    $('cancel').hidden = true;
  }
  function edit(f) {
    editing = f.id;
    form.passport.value = f.passport;
    form.extra.value = f.extra;
    form.anyDate.checked = f.anyDate;
    form.targetDate.value = f.targetDate;
    for (const k of Object.keys(PREREQS)) form[`check-${k}`].checked = f.checks[k];
    syncDate();
    $('form-title').textContent = 'Modifier la fiche';
    $('submit').textContent = 'Enregistrer';
    $('cancel').hidden = false;
    say('form-msg', '');
    form.passport.focus();
  }

  form.anyDate.onchange = syncDate;
  $('cancel').onclick = resetForm;
  form.onsubmit = (e) => {
    e.preventDefault();
    const old = state.fiches.find((f) => f.id === editing);
    const fiche = cleanFiche({
      ...old,
      passport: form.passport.value,
      extra: form.extra.value,
      anyDate: form.anyDate.checked,
      targetDate: form.targetDate.value,
      checks: Object.fromEntries(Object.keys(PREREQS).map((k) => [k, form[`check-${k}`].checked])),
    });
    if (!/^[A-Z0-9]{5,15}$/.test(fiche.passport)) {
      return say('form-msg', 'Numéro de passeport : 5 à 15 lettres ou chiffres.', true);
    }
    if (missing(fiche).length) fiche.readyAt = null;
    if (old) state.fiches[state.fiches.indexOf(old)] = fiche; else state.fiches.push(fiche);
    say('form-msg', old ? 'Fiche enregistrée.' : 'Fiche ajoutée.');
    save(); // après le message : un échec d'écriture doit rester affiché
    resetForm();
    renderQueue();
  };

  // ---- Alerte de 00:00 ----

  let audio = null;
  let alarm = null;

  async function unlockAudio() {
    try { audio ??= new AudioContext(); await audio.resume(); } catch { /* état affiché par renderAlerts */ }
    renderAlerts();
  }
  function stopSound() { alarm?.disconnect(); alarm = null; }
  function playSound(beeps) {
    stopSound();
    if (audio?.state !== 'running') return false;
    // Les bips sont programmés d'avance sur l'horloge audio : ils ne dépendent plus des minuteries.
    alarm = audio.createGain();
    alarm.gain.value = 0.25;
    alarm.connect(audio.destination);
    for (let i = 0; i < beeps; i++) {
      const osc = audio.createOscillator();
      osc.frequency.value = i % 2 ? 660 : 880;
      osc.connect(alarm);
      osc.start(audio.currentTime + i * 0.6);
      osc.stop(audio.currentTime + i * 0.6 + 0.3);
    }
    return true;
  }
  function notify(title, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      const n = new Notification(title, { body, tag: KEY, requireInteraction: true });
      n.onclick = () => { window.focus(); n.close(); };
    } catch { /* Chrome Android exige un service worker : le son et l'écran restent actifs */ }
  }
  function renderAlerts() {
    const sound = audio?.state === 'running';
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    const label = { granted: 'actives', denied: 'bloquées dans le navigateur', default: 'à autoriser', unsupported: 'non prises en charge' }[perm];
    say('alert-state', `Son : ${sound ? 'actif' : 'inactif'} · Notifications : ${label}`, !sound || perm !== 'granted');
  }

  function raiseAlert({ ready, blocked, late }) {
    const n = ready.length;
    const title = n ? `${n} fiche${n > 1 ? 's' : ''} PRÊTE${n > 1 ? 'S' : ''}` : '00:00 : aucune fiche prête';
    // Pas de numéro de passeport dans la notification : elle peut s'afficher sur l'écran verrouillé.
    notify((sim ? '[Simulation] ' : '') + title, n ? 'Ouvrez le récapitulatif.' : 'Des prérequis restent à vérifier.');
    playSound(50);
    openReady(ready, blocked, late);
  }

  function copyButton(label, value) {
    const b = h('button', { type: 'button' }, label);
    b.onclick = async () => {
      try { await navigator.clipboard.writeText(value); b.textContent = 'Copié'; } catch { b.textContent = 'Copie refusée : sélectionnez le texte'; }
      setTimeout(() => { b.textContent = label; }, 1800);
    };
    return b;
  }

  function openReady(ready, blocked, late = 0) {
    const find = (ids) => state.fiches.filter((f) => ids.includes(f.id));
    $('ready-title').textContent = ready.length ? 'PRÊT' : 'Rien de prêt';
    $('ready-dialog').classList.toggle('none', !ready.length);
    $('ready-late').hidden = late < 60000;
    $('ready-late').textContent = `00:00 est passé depuis ${formatDuration(late)} : l'appareil était en veille ou la page fermée.`;
    $('ready-sim').hidden = !sim;
    $('ready-list').replaceChildren(
      ...find(ready).map((f) => h('article', {},
        h('p', { className: 'big' }, f.passport),
        f.extra ? h('p', { className: 'big-extra' }, f.extra) : null,
        h('div', { className: 'actions' },
          copyButton('Copier le passeport', f.passport),
          f.extra ? copyButton('Copier le complément', f.extra) : null,
          f.extra ? copyButton('Copier tout', `${f.passport}\n${f.extra}`) : null))),
      ...find(blocked).map((f) => h('p', { className: 'lacks' },
        `Fiche ${f.passport} non prête. Reste à vérifier : ${missing(f).map((k) => PREREQS[k]).join(' ; ')}`)));
    if (!$('ready-dialog').open) $('ready-dialog').showModal();
  }

  $('ready-close').onclick = () => $('ready-dialog').close();
  $('ready-mute').onclick = stopSound;
  $('ready-dialog').onclose = () => {
    if ($('ready-dialog').open) return; // déjà rouvert par une vraie alerte : ne pas couper son signal
    stopSound();
    if (sim) stopSim();
  };

  $('enable').onclick = async () => {
    await unlockAudio();
    playSound(2);
    if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
    renderAlerts();
  };
  // Les navigateurs exigent un geste avant tout son : le premier clic suffit après un rechargement.
  document.addEventListener('pointerdown', unlockAudio, { once: true });

  // ---- Écran allumé (facultatif) ----

  let lock = null;
  async function syncWakeLock() {
    if (!$('awake').checked) { await lock?.release(); lock = null; return say('awake-msg', ''); }
    if (document.visibilityState !== 'visible' || (lock && !lock.released)) return;
    try { lock = await navigator.wakeLock.request('screen'); say('awake-msg', "Actif tant que cet onglet reste au premier plan."); } catch {
      $('awake').checked = false;
      say('awake-msg', 'Refusé par ce navigateur : réglez la veille dans le système.', true);
    }
  }
  $('awake').onchange = syncWakeLock;

  // ---- Simulation : même code que le vrai minuit, sur une copie et une horloge décalée ----

  function startSim(seconds) {
    if (sim) stopSim();
    tick(); // garantit un objectif à jour
    const real = state;
    state = structuredClone(real);
    if (!state.fiches.some((f) => f.armed && !f.done)) {
      state.fiches.push(cleanFiche({
        passport: 'EXEMPLE00', extra: 'Dichiarazione di Valore (fiche fictive)',
        checks: Object.fromEntries(Object.keys(PREREQS).map((k) => [k, true])),
      }));
    }
    sim = { offset: state.target - seconds * 1000 - Date.now(), real };
    resetForm();
    renderSim(); renderQueue(); tick();
  }
  function stopSim() {
    if (!sim) return;
    state = sim.real;
    sim = null;
    lastRecalc = 0;
    if ($('ready-dialog').open) $('ready-dialog').close();
    renderSim(); renderAll(); tick();
  }
  function renderSim() {
    $('sim-banner').hidden = !sim;
    // Rien n'étant enregistré pendant la simulation, on bloque les modifications.
    for (const id of ['work', 'backup', 'tz']) $(id).inert = !!sim;
  }
  $('sim-10').onclick = () => startSim(10);
  $('sim-now').onclick = () => startSim(0);
  $('sim-stop').onclick = stopSim;

  // ---- Sauvegarde ----

  $('export').onclick = async () => {
    const pass = $('pass').value;
    if (pass.length < 12) return say('backup-msg', 'Choisissez une phrase secrète de 12 caractères ou plus.', true);
    if (pass !== $('pass2').value) return say('backup-msg', 'Les deux phrases secrètes diffèrent.', true);
    say('backup-msg', 'Chiffrement…');
    try {
      const url = URL.createObjectURL(new Blob([await encryptJson({ tz: state.tz, fiches: state.fiches }, pass)], { type: 'application/json' }));
      h('a', { href: url, download: `prenotami-file-${localDate(Date.now(), state.tz)}.json` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      $('pass').value = $('pass2').value = '';
      say('backup-msg', 'Fichier chiffré créé. Sans la phrase secrète, il est irrécupérable.');
    } catch (e) { say('backup-msg', e.message, true); }
  };

  $('import').onclick = async () => {
    const file = $('file').files[0];
    if (!file) return say('backup-msg', 'Choisissez un fichier de sauvegarde.', true);
    if (file.size > 5e6) return say('backup-msg', 'Fichier trop volumineux.', true);
    say('backup-msg', 'Déchiffrement…');
    try {
      const { tz, fiches } = cleanState(await decryptJson(await file.text(), $('pass').value));
      const count = state.fiches.length;
      if (count && !confirm(`Remplacer les ${count} fiche(s) actuelles par les ${fiches.length} du fichier ?`)) {
        return say('backup-msg', 'Import annulé.');
      }
      Object.assign(state, { tz, fiches, target: nextMidnight(Date.now(), tz) });
      $('pass').value = $('pass2').value = $('file').value = '';
      say('backup-msg', `${fiches.length} fiche(s) importée(s).`);
      save(); resetForm(); renderAll();
    } catch (e) { say('backup-msg', e.message, true); }
  };

  $('wipe-word').oninput = () => { $('wipe').disabled = $('wipe-word').value.trim().toUpperCase() !== 'EFFACER'; };
  $('wipe').onclick = () => {
    stopSim(); // sinon la fin de la simulation remettrait les fiches en mémoire
    localStorage.removeItem(KEY);
    state = cleanState(null);
    openHistory.clear();
    lastRecalc = 0;
    for (const id of ['wipe-word', 'pass', 'pass2', 'file']) $(id).value = '';
    $('wipe').disabled = true;
    resetForm(); renderAll();
    say('form-msg', '');
    say('backup-msg', 'Données effacées de ce navigateur. Les fichiers exportés ne sont pas touchés.');
  };

  // ---- Démarrage ----

  function renderAll() { fillTimezones(); renderClockDetails(); renderQueue(); renderAlerts(); }

  $('tz').onchange = () => {
    tick(); // un 00:00 déjà atteint dans l'ancien fuseau n'est pas perdu
    state.tz = $('tz').value;
    state.target = nextMidnight(Date.now(), state.tz);
    save(); renderClockDetails(); renderQueue(); tick();
  };

  // Un autre onglet a modifié ou effacé les données : ne pas réécrire une version périmée.
  addEventListener('storage', (e) => {
    if (e.key !== KEY && e.key !== null) return;
    if (sim) { sim.real = load(); return; }
    state = load();
    renderAll();
  });
  const wake = () => { tick(); syncWakeLock(); };
  document.addEventListener('visibilitychange', wake);
  addEventListener('pageshow', wake);
  addEventListener('focus', wake);

  resetForm();
  renderAll();
  tick();
  setInterval(tick, 1000);
  // Dans un onglet en arrière-plan, setInterval peut être ralenti à une fois par minute ; un worker, non.
  try {
    const src = URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 250)'], { type: 'text/javascript' }));
    new Worker(src).onmessage = tick;
  } catch { /* le setInterval ci-dessus prend le relais */ }
}

if (typeof document !== 'undefined') startApp();
else module.exports = { PREREQS, localDate, nextMidnight, lastMidnight, formatDuration, cleanState, cleanFiche, statusOf, passMidnight, encryptJson, decryptJson };
