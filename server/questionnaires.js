'use strict';
const { db, randomId } = require('./db');
const cal = require('./calendar');
const { effectiveGroupId } = require('./delivery');

const QUESTION_TYPES = {
  scale5: 'Single choice – exactly 5 options (e.g. 5-point rating scale)',
  single: 'Single choice – operator-defined number of options',
};
const SCORING_METHODS = { none: 'No overall score', sum: 'Sum of values', mean: 'Mean of values' };
const MISSING_RULES = {
  ignore: 'Ignore missing answers (score from answered items)',
  zero: 'Count missing answers as 0',
  require_all: 'No score if any scored item is missing',
  min_answered: 'No score if fewer than N scored items are answered',
};

function defaultConfig(title = 'New questionnaire') {
  return {
    title, instructions: '', language: 'de', partialSave: true,
    questions: [],
    scoring: { method: 'none', questionIds: [], missing: 'ignore', minAnswered: 1, prorate: false },
  };
}

function newQuestion(type = 'scale5') {
  const labels = ['Stimme gar nicht zu', 'Stimme eher nicht zu', 'Teils/teils', 'Stimme eher zu', 'Stimme voll zu'];
  return {
    id: randomId('q', 6), code: '', text: '', type, required: true,
    options: type === 'scale5'
      ? labels.map((l, i) => ({ label: l, code: String(i + 1), value: i + 1 }))
      : [{ label: 'Ja', code: '1', value: 1 }, { label: 'Nein', code: '0', value: 0 }],
  };
}

/** Normalises an operator-supplied config. Returns { config, errors[] } – errors block publication, not drafts. */
function normalizeConfig(input) {
  const c = defaultConfig();
  const errors = [];
  const warnings = [];
  const src = input && typeof input === 'object' ? input : {};
  c.title = String(src.title ?? '').trim().slice(0, 300);
  c.instructions = String(src.instructions ?? '').slice(0, 5000);
  c.language = String(src.language ?? 'de').trim().slice(0, 10) || 'de';
  c.partialSave = src.partialSave !== false;
  if (!c.title) errors.push('The questionnaire needs a title.');
  const seenIds = new Set();
  const seenCodes = new Set();
  c.questions = (Array.isArray(src.questions) ? src.questions : []).map((q, qi) => {
    const n = qi + 1;
    let id = String(q.id || '').trim();
    if (!id || seenIds.has(id)) id = randomId('q', 6);
    seenIds.add(id);
    const type = QUESTION_TYPES[q.type] ? q.type : 'single';
    const out = {
      id, code: String(q.code ?? '').trim().slice(0, 60), text: String(q.text ?? '').trim().slice(0, 2000),
      type, required: q.required !== false,
      options: (Array.isArray(q.options) ? q.options : []).map((o) => {
        const v = o.value === '' || o.value == null ? null : Number(o.value);
        return { label: String(o.label ?? '').trim().slice(0, 500), code: String(o.code ?? '').trim().slice(0, 60), value: Number.isFinite(v) ? v : null };
      }),
    };
    if (!out.code) out.code = `Q${n}`;
    if (seenCodes.has(out.code)) errors.push(`Question ${n}: variable code "${out.code}" is used more than once.`);
    seenCodes.add(out.code);
    if (!out.text) errors.push(`Question ${n}: question text is empty.`);
    if (type === 'scale5' && out.options.length !== 5) errors.push(`Question ${n}: a 5-option question must have exactly 5 answer options (has ${out.options.length}).`);
    if (type === 'single' && out.options.length < 2) errors.push(`Question ${n}: needs at least 2 answer options.`);
    const codes = new Set();
    out.options.forEach((o, oi) => {
      if (!o.label) errors.push(`Question ${n}, option ${oi + 1}: label is empty.`);
      if (o.code === '') errors.push(`Question ${n}, option ${oi + 1}: response code is empty.`);
      if (codes.has(o.code)) errors.push(`Question ${n}: response code "${o.code}" is used more than once.`);
      codes.add(o.code);
    });
    return out;
  });
  if (!c.questions.length) errors.push('Add at least one question.');
  const s = src.scoring || {};
  c.scoring = {
    method: SCORING_METHODS[s.method] ? s.method : 'none',
    questionIds: (Array.isArray(s.questionIds) ? s.questionIds : []).filter((id) => c.questions.some((q) => q.id === id)),
    missing: MISSING_RULES[s.missing] ? s.missing : 'ignore',
    minAnswered: Math.max(0, parseInt(s.minAnswered, 10) || 0),
    prorate: !!s.prorate,
  };
  if (c.scoring.method !== 'none') {
    if (!c.scoring.questionIds.length) errors.push('Scoring: select at least one question that contributes to the score.');
    for (const id of c.scoring.questionIds) {
      const q = c.questions.find((x) => x.id === id);
      const bad = q.options.filter((o) => o.value == null).length;
      if (bad) warnings.push(`Scoring: question "${q.code}" contributes to the score but ${bad} option(s) have no numeric value (they will count as missing).`);
    }
  }
  return { config: c, errors, warnings };
}

/** Calculates the overall score. answers: { questionId: optionIndex } */
function scoreConfig(config, answers) {
  const s = config.scoring || { method: 'none' };
  const detail = { method: s.method, missing: s.missing, minAnswered: s.minAnswered, prorate: !!s.prorate, items: 0, answered: 0, missingCount: 0, valid: false };
  if (s.method === 'none') return { score: null, detail };
  const qs = config.questions.filter((q) => s.questionIds.includes(q.id));
  const vals = [];
  for (const q of qs) {
    const idx = answers[q.id];
    const v = idx == null ? null : q.options[idx]?.value;
    if (v == null || !Number.isFinite(v)) detail.missingCount++;
    else { vals.push(v); detail.answered++; }
  }
  detail.items = qs.length;
  if (s.missing === 'zero') for (let i = 0; i < detail.missingCount; i++) vals.push(0);
  let valid = vals.length > 0;
  if (s.missing === 'require_all') valid = detail.missingCount === 0 && qs.length > 0;
  if (s.missing === 'min_answered') valid = detail.answered >= Math.max(1, s.minAnswered);
  detail.valid = valid;
  if (!valid) return { score: null, detail };
  const sum = vals.reduce((a, b) => a + b, 0);
  let score = s.method === 'sum' ? sum : sum / vals.length;
  if (s.method === 'sum' && s.prorate && s.missing !== 'zero') score = (sum / vals.length) * qs.length;
  return { score: Math.round(score * 10000) / 10000, detail };
}

function versionConfig(qid, version) {
  const r = db.prepare('SELECT config FROM questionnaire_versions WHERE questionnaire_id = ? AND version = ?').get(qid, version);
  return r ? JSON.parse(r.config) : null;
}

function targets(admin, p) {
  let t;
  try { t = JSON.parse(admin.target || '{}'); } catch { t = {}; }
  if (!t || t.mode !== 'selected') return true;
  const gid = effectiveGroupId(p);
  return (t.schools || []).includes(p.school_id) || (t.classes || []).includes(p.class_id) || (gid != null && (t.groups || []).includes(gid));
}

/** Administrations currently open to the participant (active, published, within window, targeted, not completed). */
function openAdministrations(p) {
  const day = cal.today();
  const rows = db.prepare(`SELECT a.*, q.published_version FROM administrations a JOIN questionnaires q ON q.id = a.questionnaire_id
    WHERE a.active = 1 AND a.archived = 0 AND q.active = 1 AND q.archived = 0 AND q.published_version > 0
    ORDER BY a.sort, a.id`).all();
  const out = [];
  for (const a of rows) {
    if (a.available_from && day < a.available_from) continue;
    if (a.available_until && day > a.available_until) continue;
    if (!targets(a, p)) continue;
    const rs = db.prepare('SELECT * FROM response_sets WHERE participant_id = ? AND administration_id = ?').get(p.id, a.id);
    if (rs && rs.status === 'completed') continue;
    const cfg = versionConfig(a.questionnaire_id, rs ? rs.version : a.published_version);
    out.push({ administrationId: a.id, questionnaireId: a.questionnaire_id, title: cfg.title, required: !!a.required,
      status: rs ? 'interrupted' : 'new', questionCount: cfg.questions.length, admin: a });
  }
  return out;
}

module.exports = { QUESTION_TYPES, SCORING_METHODS, MISSING_RULES, defaultConfig, newQuestion, normalizeConfig, scoreConfig, versionConfig, openAdministrations, targets };
