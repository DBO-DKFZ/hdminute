'use strict';
const { db } = require('./db');

const RANKING_METHODS = {
  total: 'Total class points',
  per_participant: 'Points per eligible participant',
};

/** Computes the class ranking for a config { method, periodStart, periodEnd, denominators }. */
function computeRanking(config, { schoolId } = {}) {
  const cfg = { method: 'total', periodStart: null, periodEnd: null, denominators: {}, ...(config || {}) };
  const classes = db.prepare(`SELECT c.id, c.name, c.school_id, s.name school_name, g.kind kind
      FROM classes c JOIN schools s ON s.id = c.school_id
      LEFT JOIN study_groups g ON g.id = COALESCE(c.group_id, s.group_id)
      WHERE c.archived = 0 AND s.archived = 0 ORDER BY s.name, c.name`).all()
    .filter((c) => c.kind !== 'control'); // only intervention classes compete
  const pts = new Map(db.prepare(`SELECT class_id, SUM(points_awarded) pts FROM activities
      WHERE is_preview = 0 AND points_awarded > 0
        AND (? IS NULL OR answered_day >= ?) AND (? IS NULL OR answered_day <= ?)
      GROUP BY class_id`).all(cfg.periodStart, cfg.periodStart, cfg.periodEnd, cfg.periodEnd).map((r) => [r.class_id, r.pts]));
  const rows = classes.map((c) => {
    const points = pts.get(c.id) || 0;
    let denominator = null;
    let score = points;
    if (cfg.method === 'per_participant') {
      const d = Number(cfg.denominators?.[c.id]);
      denominator = Number.isFinite(d) && d > 0 ? d : null;
      score = denominator ? Math.round((points / denominator) * 1000) / 1000 : null;
    }
    return { schoolId: c.school_id, school: c.school_name, classId: c.id, className: c.name, points, denominator, score };
  });
  rows.sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity) || a.school.localeCompare(b.school) || a.className.localeCompare(b.className));
  let rank = 0;
  rows.forEach((r, i) => {
    if (r.score == null) { r.rank = null; r.tie = false; return; }
    if (i === 0 || rows[i - 1].score !== r.score) rank = i + 1;
    r.rank = rank;
  });
  rows.forEach((r) => { r.tie = r.score != null && rows.some((o) => o !== r && o.score === r.score); });
  return {
    method: cfg.method, methodLabel: RANKING_METHODS[cfg.method], periodStart: cfg.periodStart, periodEnd: cfg.periodEnd,
    rows: schoolId ? rows.filter((r) => r.schoolId === Number(schoolId)) : rows,
  };
}

module.exports = { RANKING_METHODS, computeRanking };
