'use strict';
// Video delivery: monthly pools, individual playlists, one activity per school day.
const { db, now, settings } = require('./db');
const cal = require('./calendar');

// ---------- Groups ----------
function effectiveGroupId(p) {
  if (p.is_preview && p.preview_group_id) return p.preview_group_id;
  const r = db.prepare('SELECT c.group_id cg, s.group_id sg FROM classes c JOIN schools s ON s.id = c.school_id WHERE c.id = ?').get(p.class_id);
  return r ? (r.cg ?? r.sg ?? null) : null;
}
function groupOf(p) {
  const id = effectiveGroupId(p);
  return id ? db.prepare('SELECT * FROM study_groups WHERE id = ?').get(id) : null;
}
// Participants without an assigned group are treated as intervention participants.
const isIntervention = (p) => { const g = groupOf(p); return !g || g.kind === 'intervention'; };

// ---------- Videos ----------
function publishedVideo(videoId, version) {
  const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId);
  if (!v) return null;
  const ver = version ?? v.published_version;
  if (!ver) return null;
  const row = db.prepare('SELECT * FROM video_versions WHERE video_id = ? AND version = ?').get(videoId, ver);
  return row ? { ...JSON.parse(row.data), version: row.version, videoId } : null;
}
function deliverableIds(monthId) {
  return db.prepare(`SELECT v.id FROM month_pool mp JOIN videos v ON v.id = mp.video_id
    WHERE mp.month_id = ? AND mp.active = 1 AND v.active = 1 AND v.archived = 0 AND v.deleted_at IS NULL AND v.published_version > 0`)
    .all(monthId).map((r) => r.id);
}
const isDeliverable = (videoId, monthId) => deliverableIds(monthId).includes(videoId);
const completedVideoIds = (pid) => new Set(db.prepare(
  "SELECT video_id FROM activities WHERE participant_id = ? AND status = 'completed'").all(pid).map((r) => r.video_id));

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** Published, active and not archived – the precondition for serving a video at all. */
const isUsableVideo = (videoId) => !!db.prepare(
  'SELECT 1 FROM videos WHERE id = ? AND active = 1 AND archived = 0 AND deleted_at IS NULL AND published_version > 0').get(videoId);

// ---------- Playlists ----------
// playlist_items.status: pending (not played yet), done (quiz answered), skipped ("skip" missed-day policy),
// removed (taken out of this participant's list by staff; kept so the pool sync does not add it again).
const itemsOf = (pid, monthId) => db.prepare(
  'SELECT * FROM playlist_items WHERE participant_id = ? AND month_id = ? ORDER BY position').all(pid, monthId);
const openActivity = (pid, monthId) => db.prepare(
  "SELECT * FROM activities WHERE participant_id = ? AND month_id = ? AND status IN ('started','quiz') ORDER BY id DESC LIMIT 1").get(pid, monthId);

/**
 * May this video be served to this participant in this month? Videos in the month's pool are served unless staff
 * removed them from the participant's list; videos added manually by staff are served while they are usable.
 */
function isServable(pid, monthId, videoId) {
  const it = db.prepare('SELECT status, manual FROM playlist_items WHERE participant_id = ? AND month_id = ? AND video_id = ?').get(pid, monthId, videoId);
  if (it && it.status === 'removed') return false;
  if (isDeliverable(videoId, monthId)) return true;
  return !!(it && it.manual && isUsableVideo(videoId));
}

/**
 * Position for a new item among the participant's unplayed ('pending') items.
 * mode 'random': a random gap among the unplayed items (also after the last one); 'next': before all unplayed
 * items; 'end': after everything. An activity that is in progress always stays ahead of the new item.
 * Without unplayed items the new video simply becomes the next one.
 */
function insertPosition(pid, monthId, mode = 'random') {
  const all = itemsOf(pid, monthId);
  const end = (all.length ? all[all.length - 1].position : 0) + 1;
  const pending = all.filter((i) => i.status === 'pending');
  if (mode === 'end' || !pending.length) return end;
  const open = openActivity(pid, monthId);
  const openIdx = open ? pending.findIndex((i) => i.video_id === open.video_id) : -1;
  const minGap = openIdx + 1;
  // Gap g sits before pending[g]; g = pending.length means "after the last unplayed item".
  const g = mode === 'next' ? minGap : minGap + Math.floor(Math.random() * (pending.length + 1 - minGap));
  if (g >= pending.length) return end;
  const hi = pending[g].position;
  const before = all.filter((i) => i.position < hi);
  const lo = before.length ? before[before.length - 1].position : 0;
  return (lo + hi) / 2;
}

/**
 * Creates the participant's random playlist for a month on first access. Later pool additions are
 * inserted at random positions among the *remaining* items without reshuffling them; completed and
 * skipped items keep their place. Removed/deactivated videos are simply not served.
 */
function ensurePlaylist(p, month, day) {
  const deliverable = deliverableIds(month.id);
  const pl = db.prepare('SELECT * FROM playlists WHERE participant_id = ? AND month_id = ?').get(p.id, month.id);
  const insItem = db.prepare('INSERT INTO playlist_items (participant_id, month_id, video_id, position, added_at) VALUES (?,?,?,?,?)');
  if (!pl) {
    db.prepare('INSERT INTO playlists (participant_id, month_id, created_at, created_day) VALUES (?,?,?,?)').run(p.id, month.id, now(), day);
    shuffle([...deliverable]).forEach((vid, i) => insItem.run(p.id, month.id, vid, i + 1, now()));
    return;
  }
  const known = new Set(itemsOf(p.id, month.id).map((i) => i.video_id));
  const fresh = shuffle(deliverable.filter((id) => !known.has(id)));
  for (const vid of fresh) insItem.run(p.id, month.id, vid, insertPosition(p.id, month.id, 'random'), now());
}

/** Inserts newly deliverable pool videos into every existing playlist of the given months right away. */
function syncPlaylists(monthIds) {
  for (const monthId of new Set(monthIds)) {
    const month = db.prepare('SELECT * FROM months WHERE id = ?').get(monthId);
    if (!month) continue;
    const ps = db.prepare('SELECT p.* FROM playlists pl JOIN participants p ON p.id = pl.participant_id WHERE pl.month_id = ?').all(monthId);
    for (const p of ps) ensurePlaylist(p, month, null);
  }
}

function nextItem(p, monthId) {
  const deliverable = new Set(deliverableIds(monthId));
  const done = completedVideoIds(p.id);
  return itemsOf(p.id, monthId).find((i) => i.status === 'pending' && !done.has(i.video_id)
    && (deliverable.has(i.video_id) || (i.manual && isUsableVideo(i.video_id)))) || null;
}

// ---------- Staff edits of a participant's playlist ----------
class PlaylistError extends Error {}

/** Reorders the unplayed items. `order` lists their video IDs; an item in progress keeps its place. */
function reorderPending(pid, monthId, order) {
  const open = openActivity(pid, monthId);
  const movable = itemsOf(pid, monthId).filter((i) => i.status === 'pending' && i.video_id !== open?.video_id);
  const ids = order.map(Number);
  const cur = movable.map((i) => i.video_id);
  if (ids.length !== cur.length || new Set(ids).size !== ids.length || !ids.every((id) => cur.includes(id))) {
    throw new PlaylistError('The list has changed in the meantime. Please reload it.');
  }
  // Reuse the existing slots, so played items keep their positions.
  const upd = db.prepare('UPDATE playlist_items SET position = ? WHERE participant_id = ? AND month_id = ? AND video_id = ?');
  ids.forEach((vid, k) => upd.run(movable[k].position, pid, monthId, vid));
}

function addItem(pid, monthId, videoId, mode) {
  if (!db.prepare('SELECT 1 FROM playlists WHERE participant_id = ? AND month_id = ?').get(pid, monthId)) throw new PlaylistError('Create the playlist first.');
  if (!isUsableVideo(videoId)) throw new PlaylistError('Only published, active videos can be added.');
  const it = db.prepare('SELECT * FROM playlist_items WHERE participant_id = ? AND month_id = ? AND video_id = ?').get(pid, monthId, videoId);
  if (it && it.status !== 'removed') throw new PlaylistError('This video is already in the participant’s list for this month.');
  const pos = insertPosition(pid, monthId, mode);
  if (it) {
    db.prepare("UPDATE playlist_items SET status = 'pending', manual = 1, position = ?, status_at = ? WHERE participant_id = ? AND month_id = ? AND video_id = ?")
      .run(pos, now(), pid, monthId, videoId);
  } else {
    db.prepare('INSERT INTO playlist_items (participant_id, month_id, video_id, position, added_at, manual) VALUES (?,?,?,?,?,1)').run(pid, monthId, videoId, pos, now());
  }
}

function removeItem(pid, monthId, videoId) {
  const it = db.prepare('SELECT * FROM playlist_items WHERE participant_id = ? AND month_id = ? AND video_id = ?').get(pid, monthId, videoId);
  if (!it || it.status !== 'pending') throw new PlaylistError('Only unplayed videos can be removed.');
  if (openActivity(pid, monthId)?.video_id === videoId) throw new PlaylistError('The participant is currently working on this video. It cannot be removed now.');
  db.prepare("UPDATE playlist_items SET status = 'removed', status_at = ? WHERE participant_id = ? AND month_id = ? AND video_id = ?").run(now(), pid, monthId, videoId);
}

// ---------- Class capacity ----------
function classCapacity(classId) {
  const c = db.prepare('SELECT max_participants FROM classes WHERE id = ?').get(classId);
  const count = db.prepare("SELECT COUNT(*) n FROM participants WHERE class_id = ? AND status = 'active' AND is_preview = 0").get(classId).n;
  const max = c?.max_participants ?? null;
  return { max, count, full: max != null && count >= max };
}

/** 'skip' policy: one playlist slot per active school day since the playlist was created; missed slots are skipped. */
function applySkips(p, school, month, day, c) {
  if (c.s.missedDays !== 'skip') return;
  const pl = db.prepare('SELECT * FROM playlists WHERE participant_id = ? AND month_id = ?').get(p.id, month.id);
  const from = pl.created_day > month.start_date ? pl.created_day : month.start_date;
  const dayIndex = cal.countActiveDays(school, from, day, c);
  const consumed = db.prepare("SELECT COUNT(*) n FROM playlist_items WHERE participant_id = ? AND month_id = ? AND status IN ('done','skipped')")
    .get(p.id, month.id).n;
  for (let k = consumed; k < dayIndex - 1; k++) {
    const it = nextItem(p, month.id);
    if (!it) break;
    db.prepare("UPDATE playlist_items SET status = 'skipped', status_at = ? WHERE participant_id = ? AND month_id = ? AND video_id = ?")
      .run(now(), p.id, month.id, it.video_id);
  }
}

function cancelActivity(a, reason) {
  db.prepare("UPDATE activities SET status = 'cancelled', cancelled_at = ?, cancelled_reason = ? WHERE id = ?").run(now(), reason, a.id);
}

/**
 * Determines (and with create=true, starts or resumes) the participant's video step for today.
 * Returns { kind: 'video'|'done_today'|'unavailable', ... }.
 */
function videoStep(p, { create = false } = {}) {
  if (!isIntervention(p)) return { kind: 'unavailable', reason: 'control' };
  const c = cal.loadCalendar();
  const day = cal.localDate(new Date(), c.s.timezone);
  const school = db.prepare('SELECT * FROM schools WHERE id = ?').get(p.school_id);
  const preview = !!p.is_preview;
  const st = cal.dayStatus(school, day, c);
  const dayActive = preview || st.active;
  const month = st.month || (preview ? (cal.monthFor(day, c) || c.months[0] || null) : null);
  const nextDate = () => cal.nextActiveDay(school, day, c);

  let open = db.prepare("SELECT * FROM activities WHERE participant_id = ? AND status IN ('started','quiz') ORDER BY id DESC LIMIT 1").get(p.id);
  if (open && !isServable(p.id, open.month_id, open.video_id)) { cancelActivity(open, 'video_removed_from_pool'); open = null; }

  if (open) {
    if (!dayActive && !c.s.resumeDuringPauses) return { kind: 'unavailable', reason: st.reason, nextDate: nextDate(), hasUnfinished: true };
    if (create && st.active && !preview && open.counted_day !== day) {
      // Resuming an interrupted activity on a new school day uses that day's allowance.
      const other = db.prepare("SELECT id FROM activities WHERE participant_id = ? AND counted_day = ? AND status <> 'cancelled' AND is_preview = 0").get(p.id, day);
      if (!other) { db.prepare('UPDATE activities SET counted_day = ? WHERE id = ?').run(day, open.id); open.counted_day = day; }
    }
    return { kind: 'video', mode: 'resume', activity: open };
  }

  if (!dayActive) return { kind: 'unavailable', reason: st.reason, nextDate: nextDate() };
  if (!preview) {
    const done = db.prepare("SELECT * FROM activities WHERE participant_id = ? AND counted_day = ? AND status <> 'cancelled' AND is_preview = 0").get(p.id, day);
    if (done) return { kind: 'done_today', activity: done, nextDate: nextDate() };
  }
  if (!month) return { kind: 'unavailable', reason: 'no_month', nextDate: nextDate() };

  ensurePlaylist(p, month, day);
  if (!preview) applySkips(p, school, month, day, c);
  const item = nextItem(p, month.id);
  if (!item) {
    return { kind: 'unavailable', reason: 'pool_exhausted',
      nextDate: cal.nextActiveDay(school, day, c, (d, s2) => s2.month.id !== month.id) };
  }
  if (!create) return { kind: 'video', mode: 'start', month };

  const ver = db.prepare('SELECT published_version FROM videos WHERE id = ?').get(item.video_id).published_version;
  const info = db.prepare(`INSERT INTO activities (participant_id, school_id, class_id, group_id, month_id, video_id, video_version,
      started_day, counted_day, status, is_preview, started_at) VALUES (?,?,?,?,?,?,?,?,?, 'started', ?, ?)`)
    .run(p.id, p.school_id, p.class_id, effectiveGroupId(p), month.id, item.video_id, ver, day, day, preview ? 1 : 0, now());
  return { kind: 'video', mode: 'start', activity: db.prepare('SELECT * FROM activities WHERE id = ?').get(info.lastInsertRowid) };
}

module.exports = {
  effectiveGroupId, groupOf, isIntervention, publishedVideo, deliverableIds, isDeliverable, isUsableVideo, isServable,
  itemsOf, openActivity, completedVideoIds, ensurePlaylist, syncPlaylists, nextItem, videoStep, cancelActivity,
  PlaylistError, reorderPending, addItem, removeItem, classCapacity,
};
