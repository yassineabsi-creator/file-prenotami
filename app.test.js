// Lancer : node --test
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('./app.js');

const TUNIS = 'Africa/Tunis';
const at = (iso) => Date.parse(iso);
const iso = (ts) => new Date(ts).toISOString();
const allChecks = Object.fromEntries(Object.keys(app.PREREQS).map((k) => [k, true]));
const fiche = (patch) => ({ passport: 'X123456', checks: allChecks, ...patch });
const stateWith = (now, ...fiches) => {
  const s = app.cleanState({ tz: TUNIS, fiches });
  s.target = app.nextMidnight(now, TUNIS);
  return s;
};

test('prochain 00:00 à Tunis (UTC+1)', () => {
  assert.equal(iso(app.nextMidnight(at('2026-12-22T20:00:00Z'), TUNIS)), '2026-12-22T23:00:00.000Z');
  assert.equal(iso(app.nextMidnight(at('2026-12-22T22:59:59.999Z'), TUNIS)), '2026-12-22T23:00:00.000Z');
  // À 00:00 pile, on vise le lendemain.
  assert.equal(iso(app.nextMidnight(at('2026-12-22T23:00:00Z'), TUNIS)), '2026-12-23T23:00:00.000Z');
  assert.equal(iso(app.lastMidnight(at('2026-12-22T23:00:00Z'), TUNIS)), '2026-12-22T23:00:00.000Z');
});

test("été : minuit à Rome tombe à 23:00 à Tunis", () => {
  assert.equal(iso(app.nextMidnight(at('2026-07-10T12:00:00Z'), 'Europe/Rome')), '2026-07-10T22:00:00.000Z');
});

test("changements d'heure : jours de 23 h, de 25 h, et 00:00 inexistant", () => {
  const day = (start, tz) => (app.nextMidnight(at(start), tz) - at(start)) / 3600000;
  assert.equal(day('2026-03-28T23:00:00Z', 'Europe/Rome'), 23);
  assert.equal(day('2026-10-24T22:00:00Z', 'Europe/Rome'), 25);
  // Le Caire, 24/04/2026 : l'horloge saute de 00:00 à 01:00.
  assert.equal(iso(app.nextMidnight(at('2026-04-23T12:00:00Z'), 'Africa/Cairo')), '2026-04-23T22:00:00.000Z');
});

test('affichage du temps restant', () => {
  assert.equal(app.formatDuration(3661000), '01:01:01');
  assert.equal(app.formatDuration(1), '00:00:01');
  assert.equal(app.formatDuration(-5), '00:00:00');
});

test('à 00:00 : seule une fiche complète et active passe à PRÊT', () => {
  const s = stateWith(at('2026-12-22T20:00:00Z'),
    fiche({ id: 'ok' }), fiche({ id: 'incomplete', checks: {} }), fiche({ id: 'pause', armed: false }), fiche({ id: 'finie', done: true }));
  const r = app.passMidnight(s, s.target);
  assert.deepEqual([r.ready, r.blocked, r.late], [['ok'], ['incomplete'], 0]);
  assert.equal(app.statusOf(s.fiches[0], s.target, TUNIS)[1], 'PRÊT');
  assert.equal(iso(s.target), '2026-12-23T23:00:00.000Z');
});

test('pas de double alerte pour le même 00:00', () => {
  const s = stateWith(at('2026-12-22T20:00:00Z'), fiche({ id: 'a' }));
  const midnight = s.target;
  app.passMidnight(s, midnight);
  assert.equal(app.passMidnight(s, midnight + 500).ready.length, 0);
});

test('veille de plusieurs jours : une alerte, avec le retard, sans expiration', () => {
  const s = stateWith(at('2026-12-22T20:00:00Z'), fiche({ id: 'a' }));
  const r = app.passMidnight(s, at('2026-12-25T07:30:00Z'));
  assert.deepEqual(r.ready, ['a']);
  assert.equal(r.late, 8.5 * 3600000);
  assert.equal(app.passMidnight(s, at('2027-12-25T07:30:00Z')).ready.length, 1);
});

test('fiche datée : son jour seulement, rattrapée si la veille a couvert ce jour', () => {
  const dated = fiche({ id: 'd', anyDate: false, targetDate: '2026-12-24' });
  const s = stateWith(at('2026-12-22T20:00:00Z'), dated);
  assert.equal(app.passMidnight(s, s.target).ready.length, 0);
  assert.deepEqual(app.passMidnight(s, s.target).ready, ['d']);
  const slept = stateWith(at('2026-12-22T20:00:00Z'), dated);
  assert.deepEqual(app.passMidnight(slept, at('2026-12-26T10:00:00Z')).ready, ['d']);
});

test('export chiffré : aller-retour, mauvaise phrase, fichier modifié', async () => {
  const data = { fiches: [fiche({ extra: 'éàü Dichiarazione' })] };
  const file = await app.encryptJson(data, 'une phrase secrète');
  assert.ok(!file.includes('X123456'));
  assert.deepEqual(await app.decryptJson(file, 'une phrase secrète'), data);
  await assert.rejects(app.decryptJson(file, 'autre phrase'), /incorrecte/);
  const altered = JSON.parse(file);
  altered.data = (altered.data[0] === 'A' ? 'B' : 'A') + altered.data.slice(1);
  await assert.rejects(app.decryptJson(JSON.stringify(altered), 'une phrase secrète'), /incorrecte/);
  await assert.rejects(app.decryptJson('{}', 'x'), /sauvegarde/);
});

test('données importées : champs inconnus retirés, valeurs invalides neutralisées', () => {
  const s = app.cleanState({ tz: 'Mars/Base', fiches: [{ passport: ' ab 12345 ', password: 'non', targetDate: 'x', anyDate: false, history: [null, { at: 'x' }] }, null] });
  assert.equal(s.tz, TUNIS);
  assert.equal(s.fiches.length, 2);
  assert.equal(s.fiches[0].passport, 'AB12345');
  assert.equal(s.fiches[0].anyDate, true);
  assert.ok(!('password' in s.fiches[0]));
  assert.deepEqual(s.fiches[0].history, []);
});
