import { PLATFORMS, POST_TYPES, POST_STATUSES } from '../config.js';
import { all, get, run, updateRow, parseJson, logActivity, nowIso } from '../db.js';
import { httpError } from './errors.js';
import { isAutopilot, getDealership } from './dealership.js';
import { unverifiedClaims } from '../ai/claims.js';
import { hasTenant } from '../tenant.js';

const factDealer = () => (hasTenant() ? getDealership() || {} : {});
import { tenantId } from '../tenant.js';

export function presentPost(row) {
  if (!row) return row;
  const post = {
    ...row,
    hashtags: parseJson(row.hashtags, []),
    media: parseJson(row.media, []),
    metrics: parseJson(row.metrics, {}),
    brief: parseJson(row.brief, {}),
    design: parseJson(row.design, {}),
    publish_check: parseJson(row.publish_check, {}),
  };
  post.warnings = validatePost(post);
  return post;
}

/** Final text sent to the network: body + hashtags that are not already in it. */
export function composeText(post) {
  const tags = (post.hashtags || []).map((t) => (t.startsWith('#') ? t : `#${t}`));
  const missing = tags.filter((t) => !post.content.toLowerCase().includes(t.toLowerCase()));
  return missing.length ? `${post.content.trim()}\n\n${missing.join(' ')}` : post.content.trim();
}

export function validatePost(post) {
  const rules = PLATFORMS[post.platform];
  const warnings = [];
  if (!rules) return [`Unknown platform ${post.platform}`];
  const text = composeText(post);
  if (!post.content.trim()) warnings.push('Post has no text');
  if (text.length > rules.maxChars) warnings.push(`${text.length}/${rules.maxChars} characters — too long for ${rules.label}`);
  if (rules.requiresMedia && !(post.media || []).length) warnings.push(`${rules.label} requires a photo or video`);
  // Prices, discounts and financing must come from the vehicle data or the offer typed in (approvers see this).
  if (post.brief?.details && Object.keys(post.brief.details).length) {
    for (const p of unverifiedClaims(post.content, post.brief.details, factDealer())) warnings.push(`Check the facts: the text ${p}`);
  }
  if ((post.hashtags || []).length > rules.maxHashtags && rules.maxHashtags >= 0) {
    warnings.push(`${post.hashtags.length} hashtags — ${rules.label} works best with ${rules.maxHashtags} or fewer`);
  }
  return warnings;
}

export function listPosts({ status, platform, from, to, vehicle_id, batch_id, limit = 500 } = {}) {
  const where = ['dealership_id = ?'];
  const params = [tenantId()];
  if (status) {
    const statuses = String(status).split(',');
    where.push(`status IN (${statuses.map(() => '?').join(',')})`);
    params.push(...statuses);
  }
  if (platform) {
    where.push('platform = ?');
    params.push(platform);
  }
  if (vehicle_id) {
    where.push('vehicle_id = ?');
    params.push(Number(vehicle_id));
  }
  if (batch_id) {
    where.push('batch_id = ?');
    params.push(batch_id);
  }
  if (from) {
    where.push('COALESCE(published_at, scheduled_at, created_at) >= ?');
    params.push(from);
  }
  if (to) {
    where.push('COALESCE(published_at, scheduled_at, created_at) <= ?');
    params.push(to);
  }
  return all(
    `SELECT * FROM posts WHERE ${where.join(' AND ')}
     ORDER BY COALESCE(scheduled_at, published_at, created_at) DESC, id DESC LIMIT ?`,
    ...params,
    Number(limit),
  ).map(presentPost);
}

export function getPost(id) {
  return presentPost(get('SELECT * FROM posts WHERE id = ? AND dealership_id = ?', id, tenantId()));
}

function requirePost(id) {
  const post = getPost(id);
  if (!post) throw httpError(404, `Post ${id} not found`);
  return post;
}

function checkDate(value) {
  if (value == null || value === '') return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw httpError(400, `Invalid date "${value}"`);
  return d.toISOString();
}

function checkVehicle(vehicleId) {
  if (vehicleId && !get('SELECT id FROM vehicles WHERE id = ? AND dealership_id = ?', vehicleId, tenantId())) {
    throw httpError(400, `Vehicle ${vehicleId} not found`);
  }
}

export function createPost(input, actor = 'user') {
  if (!PLATFORMS[input.platform]) throw httpError(400, `Unknown platform "${input.platform}"`);
  checkVehicle(input.vehicle_id);
  const postType = POST_TYPES[input.post_type] ? input.post_type : 'custom';
  const status = input.status && POST_STATUSES.includes(input.status) ? input.status : 'draft';
  const { lastInsertRowid } = run(
    `INSERT INTO posts (dealership_id, platform, post_type, title, content, hashtags, media, image_idea, vehicle_id, status, source, batch_id, scheduled_at, brief, language)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    tenantId(),
    input.platform,
    postType,
    input.title || '',
    input.content || '',
    JSON.stringify(input.hashtags || []),
    JSON.stringify(input.media || []),
    input.image_idea || '',
    input.vehicle_id || null,
    status,
    input.source || 'manual',
    input.batch_id || null,
    checkDate(input.scheduled_at),
    JSON.stringify(input.brief || {}),
    ['en', 'fr', 'bilingual'].includes(input.language) ? input.language : 'en',
  );
  const post = getPost(Number(lastInsertRowid));
  logActivity(actor, 'post.created', `#${post.id} ${PLATFORMS[post.platform].label} ${post.post_type} (${post.status})`);
  return post;
}

const LOCKED = ['publishing', 'published'];

export function updatePost(id, fields, actor = 'user') {
  const post = requirePost(id);
  if (LOCKED.includes(post.status)) throw httpError(409, `Post is ${post.status} and can no longer be edited`);
  const patch = { ...fields };
  if (patch.hashtags) patch.hashtags = JSON.stringify(patch.hashtags);
  if (patch.media) patch.media = JSON.stringify(patch.media);
  if (patch.design !== undefined) patch.design = JSON.stringify(patch.design && typeof patch.design === 'object' ? patch.design : {});
  if (patch.language !== undefined && !['en', 'fr', 'bilingual'].includes(patch.language)) throw httpError(400, 'Language must be en, fr or bilingual');
  if (patch.scheduled_at !== undefined) patch.scheduled_at = checkDate(patch.scheduled_at);
  if (patch.platform && !PLATFORMS[patch.platform]) throw httpError(400, 'Unknown platform');
  checkVehicle(patch.vehicle_id);
  const EDITABLE = ['platform', 'post_type', 'title', 'content', 'hashtags', 'media', 'image_idea', 'vehicle_id', 'scheduled_at', 'design', 'language'];
  updateRow('posts', id, patch, EDITABLE);
  // Every edit is a new revision: an approval names the revision the Dealer Admin reviewed (see checkRevision).
  if (EDITABLE.some((k) => patch[k] !== undefined)) run('UPDATE posts SET revision = revision + 1 WHERE id = ? AND dealership_id = ?', id, tenantId());
  // The bot editing an approved post sends it back for human review in assist mode.
  if (actor === 'bot' && !isAutopilot() && ['approved', 'scheduled'].includes(post.status)) {
    setStatus(id, 'pending_approval');
  }
  logActivity(actor, 'post.edited', `#${id}`);
  return getPost(id);
}

export function deletePost(id, actor = 'user') {
  const post = requirePost(id);
  if (post.status === 'publishing') throw httpError(409, 'Post is being published right now');
  run('DELETE FROM posts WHERE id = ? AND dealership_id = ?', id, tenantId());
  logActivity(actor, 'post.deleted', `#${id}`);
}

function setStatus(id, status, extra = {}) {
  updateRow('posts', id, { status, ...extra }, [
    'status',
    'scheduled_at',
    'error',
    'published_at',
    'external_id',
    'external_url',
    'metrics',
    'approved_by',
    'approved_by_name',
    'approved_at',
  ]);
}

const NOT_APPROVED = { approved_by: null, approved_by_name: null, approved_at: null };
/** Who approved: recorded on the post so there's a trail of every approval. */
const approval = (approver) => ({
  approved_by: approver?.id ?? null,
  approved_by_name: approver ? approver.name || approver.email : 'Dealer Admin',
  approved_at: nowIso(),
});
/** A post about a vehicle that's sold or no longer in the inventory can't be approved, published or posted. */
export function assertPromotable(post) {
  if (!post.vehicle_id || post.post_type === 'sold_celebration') return;
  const v = get('SELECT year, make, model, status, removed_at FROM vehicles WHERE id = ? AND dealership_id = ?', post.vehicle_id, tenantId());
  if (v && v.status !== 'available') {
    throw httpError(409, `${[v.year, v.make, v.model].filter(Boolean).join(' ')} is no longer available (${v.removed_at ? 'removed from the inventory' : v.status}), so this post can't go out.`);
  }
}

export const isApproved = (post) => !!post.approved_at && ['approved', 'scheduled', 'publishing', 'published'].includes(post.status);

export function submitForApproval(id, actor = 'user') {
  const post = requirePost(id);
  if (!['draft', 'rejected', 'failed'].includes(post.status)) throw httpError(409, `Cannot submit a ${post.status} post`);
  setStatus(id, 'pending_approval', { error: null, ...NOT_APPROVED });
  logActivity(actor, 'post.submitted', `#${id}`);
  return getPost(id);
}

/**
 * A Dealer Admin approves what they saw. When the app says which revision that was and the post has been edited
 * since (for example by a staff member while it waited), the approval is refused so the new text gets reviewed.
 */
export function checkRevision(post, revision) {
  if (revision === undefined || revision === null || revision === '') return;
  if (Number(revision) !== Number(post.revision || 0)) throw httpError(409, 'This post was changed since you opened it. Review the new version, then approve it.');
}

/** Approve a post. If it has a future time it is queued, otherwise it waits in "approved". */
export function approvePost(id, actor = 'user', approver = null, { revision } = {}) {
  const post = requirePost(id);
  if (LOCKED.includes(post.status)) throw httpError(409, `Post is already ${post.status}`);
  checkRevision(post, revision);
  assertPromotable(post);
  const status = post.scheduled_at ? 'scheduled' : 'approved';
  setStatus(id, status, { error: null, ...approval(approver) });
  logActivity(actor, 'post.approved', `#${id}${approver ? ` by ${approver.name || approver.email}` : ''}${post.scheduled_at ? ` for ${post.scheduled_at}` : ''}`);
  return getPost(id);
}

export function rejectPost(id, reason = '', actor = 'user') {
  const post = requirePost(id);
  if (LOCKED.includes(post.status)) throw httpError(409, `Post is already ${post.status}`);
  setStatus(id, 'rejected', { error: reason || null, ...NOT_APPROVED });
  logActivity(actor, 'post.rejected', `#${id} ${reason}`);
  return getPost(id);
}

/**
 * Put a post on the calendar. Humans approve by scheduling; the bot only
 * gets straight to "scheduled" when the dealership runs in autopilot mode.
 */
export function schedulePost(id, scheduledAt, { actor = 'user', autopilot = false, approver = null, revision } = {}) {
  const post = requirePost(id);
  if (LOCKED.includes(post.status)) throw httpError(409, `Post is already ${post.status}`);
  checkRevision(post, revision);
  const when = checkDate(scheduledAt) || nowIso();
  const alreadyApproved = !!post.approved_at && ['approved', 'scheduled'].includes(post.status);
  const approved = actor === 'user' || autopilot || alreadyApproved;
  const stamp = alreadyApproved ? {} : approved ? approval(actor === 'user' ? approver : { name: 'autopilot' }) : NOT_APPROVED;
  setStatus(id, approved ? 'scheduled' : 'pending_approval', { scheduled_at: when, error: null, ...stamp });
  logActivity(actor, approved ? 'post.scheduled' : 'post.submitted', `#${id} for ${when}`);
  return getPost(id);
}

export function unschedulePost(id, actor = 'user') {
  const post = requirePost(id);
  if (!['scheduled', 'approved', 'failed'].includes(post.status)) throw httpError(409, `Cannot unschedule a ${post.status} post`);
  setStatus(id, 'draft', { scheduled_at: null, ...NOT_APPROVED });
  logActivity(actor, 'post.unscheduled', `#${id}`);
  return getPost(id);
}

export function markPublishing(id) {
  // Atomic claim so two workers never publish the same post.
  const res = run(
    `UPDATE posts SET status = 'publishing', updated_at = ? WHERE id = ? AND dealership_id = ? AND status IN ('scheduled', 'approved')`,
    nowIso(),
    id,
    tenantId(),
  );
  return res.changes === 1;
}

export function markPublished(id, { external_id, external_url, metrics }) {
  setStatus(id, 'published', {
    published_at: nowIso(),
    external_id: external_id || null,
    external_url: external_url || null,
    metrics: JSON.stringify(metrics || {}),
    error: null,
  });
}

/**
 * The manager posted it themselves (the network isn't connected to Dealer Social).
 * No external_id is stored, so no engagement numbers are invented for it.
 */
export function markPostedManually(id, { url = '' } = {}, actor = 'user') {
  const post = requirePost(id);
  if (LOCKED.includes(post.status)) throw httpError(409, `Post is already ${post.status}`);
  if (!isApproved(post)) throw httpError(403, 'A Dealer Admin needs to approve this post before it’s posted');
  assertPromotable(post);
  if (url && !/^https?:\/\//i.test(url)) throw httpError(400, 'Link must start with http(s)://');
  setStatus(id, 'published', { published_at: nowIso(), external_id: null, external_url: url || null, metrics: '{}', error: null });
  logActivity(actor, 'post.posted_manually', `#${id} on ${PLATFORMS[post.platform].label}`);
  return getPost(id);
}

export function markFailed(id, error) {
  setStatus(id, 'failed', { error: String(error).slice(0, 500) });
}

export function updateMetrics(id, metrics) {
  run('UPDATE posts SET metrics = ? WHERE id = ? AND dealership_id = ?', JSON.stringify(metrics), id, tenantId());
}

export function duePosts(now = nowIso()) {
  return all(`SELECT id FROM posts WHERE dealership_id = ? AND status = 'scheduled' AND scheduled_at <= ? ORDER BY scheduled_at`, tenantId(), now).map(
    (r) => r.id,
  );
}

/** Dealerships that have posts due, for the worker. */
export function dealershipsWithDuePosts(now = nowIso()) {
  return all(`SELECT DISTINCT dealership_id FROM posts WHERE status = 'scheduled' AND scheduled_at <= ?`, now).map((r) => r.dealership_id);
}

export function statusCounts() {
  const counts = Object.fromEntries(POST_STATUSES.map((s) => [s, 0]));
  for (const row of all('SELECT status, COUNT(*) AS n FROM posts WHERE dealership_id = ? GROUP BY status', tenantId())) counts[row.status] = row.n;
  return counts;
}
