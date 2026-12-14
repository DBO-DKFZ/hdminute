'use strict';
/*
 * Creates demo data so the app can be tried out immediately:
 * two schools (intervention / control), classes, two monthly pools around today, holidays,
 * and a published sample questionnaire with an optional administration.
 * Videos must be uploaded in the operator area (Videos & quizzes) and added to a monthly pool.
 * Usage: npm run seed-demo            (only runs on an empty database)
 */
const { db, now, setSetting } = require('../server/db');
const { localDate, addDays } = require('../server/calendar');
const qn = require('../server/questionnaires');

if (db.prepare('SELECT COUNT(*) n FROM schools').get().n > 0) {
  console.log('The database already contains schools – demo data was not added.');
  process.exit(0);
}
const today = localDate(new Date(), 'Europe/Berlin');
const groups = Object.fromEntries(db.prepare('SELECT kind, id FROM study_groups').all().map((g) => [g.kind, g.id]));

db.transaction(() => {
  const s1 = db.prepare("INSERT INTO schools (name, group_id, weekdays, created_at) VALUES ('Demo-Gymnasium Heidelberg', ?, '1,2,3,4,5', ?)").run(groups.intervention, now()).lastInsertRowid;
  const s2 = db.prepare("INSERT INTO schools (name, group_id, weekdays, created_at) VALUES ('Demo-Realschule (Kontrolle)', ?, '1,2,3,4,5', ?)").run(groups.control, now()).lastInsertRowid;
  const cls = db.prepare('INSERT INTO classes (school_id, name, created_at) VALUES (?,?,?)');
  ['7a', '7b', '8a'].forEach((n) => cls.run(s1, n, now()));
  ['7c', '8b'].forEach((n) => cls.run(s2, n, now()));

  setSetting('pilotStart', addDays(today, -7));
  setSetting('pilotEnd', addDays(today, 60));
  const m = db.prepare('INSERT INTO months (label, start_date, end_date, created_at) VALUES (?,?,?,?)');
  m.run('Monat 1', addDays(today, -7), addDays(today, 23), now());
  m.run('Monat 2', addDays(today, 24), addDays(today, 60), now());
  const y = Number(today.slice(0, 4)) + (today.slice(5, 7) === '12' && today.slice(8) > '23' ? 1 : 0);
  db.prepare('INSERT INTO pauses (school_id, start_date, end_date, label, created_at) VALUES (NULL, ?, ?, ?, ?)')
    .run(`${y}-12-23`, `${y + 1}-01-06`, 'Weihnachtsferien (Beispiel)', now());

  const scale = (labels) => labels.map((l, i) => ({ label: l, code: String(i + 1), value: i + 1 }));
  const agree = ['Stimme gar nicht zu', 'Stimme eher nicht zu', 'Teils/teils', 'Stimme eher zu', 'Stimme voll zu'];
  const { config } = qn.normalizeConfig({
    title: 'Meine Meinung zu Rauchen, Dampfen und Alkohol',
    instructions: 'Hier gibt es keine richtigen oder falschen Antworten. Bitte antworte ehrlich – deine Antworten sind pseudonymisiert.',
    language: 'de', partialSave: true,
    questions: [
      { id: 'qrisk1', code: 'RISK_SMOKE', text: 'Rauchen ist schädlich für die Gesundheit.', type: 'scale5', required: true, options: scale(agree) },
      { id: 'qrisk2', code: 'RISK_VAPE', text: 'E-Zigaretten (Vapes) sind schädlich für die Gesundheit.', type: 'scale5', required: true, options: scale(agree) },
      { id: 'qrisk3', code: 'RISK_ALC', text: 'Alkohol ist für Jugendliche schädlich.', type: 'scale5', required: true, options: scale(agree) },
      { id: 'qvape', code: 'EVER_VAPE', text: 'Hast du schon einmal eine E-Zigarette ausprobiert?', type: 'single', required: false,
        options: [{ label: 'Nein', code: '0', value: null }, { label: 'Ja, einmal', code: '1', value: null }, { label: 'Ja, öfter', code: '2', value: null }, { label: 'Möchte ich nicht sagen', code: '99', value: null }] },
    ],
    scoring: { method: 'mean', questionIds: ['qrisk1', 'qrisk2', 'qrisk3'], missing: 'min_answered', minAnswered: 2 },
  });
  const qid = db.prepare('INSERT INTO questionnaires (draft, published_version, active, created_at, updated_at) VALUES (?, 1, 1, ?, ?)').run(JSON.stringify(config), now(), now()).lastInsertRowid;
  db.prepare("INSERT INTO questionnaire_versions (questionnaire_id, version, config, published_at, published_by, published_role) VALUES (?, 1, ?, ?, 'seed', 'admin')").run(qid, JSON.stringify(config), now());
  db.prepare(`INSERT INTO administrations (questionnaire_id, label, available_from, available_until, active, required, sort, created_at)
    VALUES (?, 'Vorher (Pre)', ?, ?, 1, 0, 1, ?)`).run(qid, addDays(today, -7), addDays(today, 14), now());
})();

console.log(`Demo data created (pilot ${addDays(today, -7)} – ${addDays(today, 60)}).
Next steps in the operator area (/admin):
  1. Videos & quizzes → upload videos, enter the quiz question, publish and activate them.
  2. Monthly pools → add the videos to "Monat 1" / "Monat 2".
  3. Class ranking → choose the method and publish.`);
