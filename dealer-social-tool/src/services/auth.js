import { config } from '../config.js';
import { all, get, run, nowIso, transaction } from '../db.js';
import { hashPassword, verifyPassword, randomToken, sha256 } from '../crypto.js';
import { runWithTenant } from '../tenant.js';
import { createDealership, getDealershipById } from './dealership.js';
import { requireRoom } from './entitlements.js';
import { sendEmail } from './mailer.js';
import { httpError } from './errors.js';

const SESSION_DAYS = 30;
const MIN_PASSWORD = 10;
const INVITE_DAYS = 7;
export const ROLES = ['admin', 'staff'];
export const ROLE_LABELS = { admin: 'Dealer Admin', staff: 'Dealer Staff' };
// Older builds had owner/manager/staff; both senior roles are now Dealer Admin.
const normaliseRole = (role) => (role === 'owner' || role === 'manager' ? 'admin' : role);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const publicUser = (u) => u && { id: u.id, email: u.email, name: u.name, is_superadmin: isSuperadmin(u) };

export const isSuperadmin = (user) => !!user && config.superadminEmails.includes(String(user.email).toLowerCase());
// Platform-owner emails can only be given an account by the server itself (create-dealer, or the /admin console),
// never by a dealership's own invite or by self-serve signup: the email alone grants the Admin console.
const isReservedEmail = (email) => config.superadminEmails.includes(String(email || '').trim().toLowerCase());
const RESERVED_EMAIL = 'This email is reserved for the platform owner. Ask the platform owner to set it up.';

function checkPassword(password, email = '') {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw httpError(400, `Password must be at least ${MIN_PASSWORD} characters`);
  if (password.length > 200) throw httpError(400, 'Password is too long');
  if (email && password.toLowerCase().includes(String(email).split('@')[0].toLowerCase())) throw httpError(400, "Password can't contain your email name");
}

function checkEmail(email) {
  if (!EMAIL_RE.test(String(email || ''))) throw httpError(400, 'Enter a valid email address');
}

export function getUserByEmail(email) {
  return get('SELECT * FROM users WHERE email = ?', String(email).trim());
}

function createUser({ email, name, password }) {
  checkEmail(email);
  checkPassword(password, email);
  if (getUserByEmail(email)) throw httpError(409, 'An account with this email already exists — log in instead');
  const { lastInsertRowid } = run('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)', email.trim(), (name || '').trim(), hashPassword(password));
  return get('SELECT * FROM users WHERE id = ?', Number(lastInsertRowid));
}

export function createSession(userId, dealershipId = null) {
  const token = randomToken();
  const dealership = dealershipId ?? get('SELECT dealership_id FROM memberships WHERE user_id = ? ORDER BY created_at LIMIT 1', userId)?.dealership_id ?? null;
  run(
    'INSERT INTO sessions (token_hash, user_id, dealership_id, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)',
    sha256(token),
    userId,
    dealership,
    new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString(),
    nowIso(),
  );
  run('UPDATE users SET last_login_at = ? WHERE id = ?', nowIso(), userId);
  // Sign-ins are part of the dealership's activity log (who, when) for the pilot audit trail.
  if (dealership) {
    const u = get('SELECT email FROM users WHERE id = ?', userId);
    run('INSERT INTO activity_log (dealership_id, actor, action, details) VALUES (?, ?, ?, ?)', dealership, 'user', 'auth.login', u?.email || '');
  }
  return token;
}

/** Resolve a session cookie into the user, their current dealership and role. */
export function getSession(token) {
  if (!token) return null;
  const s = get('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?', sha256(token), nowIso());
  if (!s) return null;
  const idleMs = Date.now() - new Date(s.last_seen_at || s.created_at).getTime();
  if (idleMs > config.sessionIdleHours * 3_600_000) {
    run('DELETE FROM sessions WHERE token_hash = ?', s.token_hash);
    return null;
  }
  if (idleMs > 5 * 60_000) run('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', nowIso(), s.token_hash);
  const user = get('SELECT * FROM users WHERE id = ?', s.user_id);
  if (!user) return null;
  let membership = s.dealership_id ? get('SELECT * FROM memberships WHERE user_id = ? AND dealership_id = ?', user.id, s.dealership_id) : null;
  if (!membership && !(isSuperadmin(user) && s.dealership_id)) {
    membership = get('SELECT * FROM memberships WHERE user_id = ? ORDER BY created_at LIMIT 1', user.id) || null;
    run('UPDATE sessions SET dealership_id = ? WHERE token_hash = ?', membership?.dealership_id ?? null, s.token_hash);
  }
  // Superadmins may open any dealership for support.
  const dealershipId = membership?.dealership_id ?? (isSuperadmin(user) ? s.dealership_id : null);
  return { tokenHash: s.token_hash, user: publicUser(user), dealershipId, role: membership?.role || (isSuperadmin(user) && dealershipId ? 'admin' : null) };
}

export function destroySession(token) {
  if (token) run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
}

export function switchDealership(session, dealershipId) {
  const allowed =
    get('SELECT 1 FROM memberships WHERE user_id = ? AND dealership_id = ?', session.user.id, dealershipId) ||
    (session.user.is_superadmin && getDealershipById(dealershipId));
  if (!allowed) throw httpError(403, 'You are not a member of that dealership');
  run('UPDATE sessions SET dealership_id = ? WHERE token_hash = ?', dealershipId, session.tokenHash);
}

export function listUserDealerships(userId) {
  return all(`SELECT d.id, d.name, m.role FROM memberships m JOIN dealerships d ON d.id = m.dealership_id WHERE m.user_id = ? ORDER BY d.name`, userId);
}

export function signup({ name, email, password, dealershipName, timezone }) {
  if (!config.allowSignup) throw httpError(403, 'New dealerships are set up by invitation. Ask your dealership admin for an invite.');
  if (!dealershipName?.trim()) throw httpError(400, 'Dealership name is required');
  if (isReservedEmail(email)) throw httpError(403, RESERVED_EMAIL);
  const { user, dealership } = transaction(() => {
    const user = createUser({ email, name, password });
    const dealership = createDealership({ name: dealershipName, timezone });
    run('INSERT INTO memberships (user_id, dealership_id, role) VALUES (?, ?, ?)', user.id, dealership.id, 'admin');
    return { user, dealership };
  });
  sendEmail({
    to: user.email,
    subject: `Welcome to ${config.productName}`,
    text: `Hi ${user.name || 'there'},\n\nYour ${config.trialDays}-day free trial for ${dealership.name} has started. Connect your social accounts, add your inventory, and let the AI do the rest.`,
    actionUrl: `${config.appUrl}/app`,
    actionLabel: 'Open your dashboard',
  }).catch(() => {});
  return { user: publicUser(user), dealership, token: createSession(user.id, dealership.id) };
}

/** Add another rooftop for an existing user (dealer groups). */
export function addDealershipForUser(user, { name, timezone }) {
  if (!config.allowSignup && !user.is_superadmin) throw httpError(403, 'New dealerships are set up by the platform administrator');
  return transaction(() => {
    const dealership = createDealership({ name, timezone });
    run('INSERT INTO memberships (user_id, dealership_id, role) VALUES (?, ?, ?)', user.id, dealership.id, 'admin');
    return dealership;
  });
}

// Brute-force protection per email and per IP, kept in the database so a restart doesn't reset it.
const WINDOW_MS = 15 * 60_000;
export function throttle(key, max = 10) {
  const now = Date.now();
  if (Math.random() < 0.01) run('DELETE FROM login_attempts WHERE reset_at < ?', now);
  const entry = get('SELECT count, reset_at FROM login_attempts WHERE key = ?', key);
  const count = entry && now <= entry.reset_at ? entry.count + 1 : 1;
  const resetAt = entry && now <= entry.reset_at ? entry.reset_at : now + WINDOW_MS;
  run('INSERT OR REPLACE INTO login_attempts (key, count, reset_at) VALUES (?, ?, ?)', key, count, resetAt);
  if (count > max) throw httpError(429, 'Too many attempts. Try again in 15 minutes.');
}
const clearAttempts = (key) => run('DELETE FROM login_attempts WHERE key = ?', key);

export function login({ email, password, ip = '' }) {
  throttle(`email:${String(email).toLowerCase()}`);
  if (ip) throttle(`ip:${ip}`, 60); // dealerships share one office IP
  const user = getUserByEmail(email || '');
  if (!user || !verifyPassword(String(password || ''), user.password_hash)) throw httpError(401, 'Wrong email or password');
  clearAttempts(`email:${String(email).toLowerCase()}`);
  return { user: publicUser(user), token: createSession(user.id) };
}

export async function requestPasswordReset(email) {
  const user = getUserByEmail(email || '');
  if (!user) return; // don't reveal which emails exist
  const token = randomToken();
  run('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha256(token), user.id, new Date(Date.now() + 3600_000).toISOString());
  await sendEmail({
    to: user.email,
    subject: 'Reset your password',
    text: 'Someone (hopefully you) asked to reset your password. This link works for one hour.',
    actionUrl: `${config.appUrl}/reset?token=${token}`,
    actionLabel: 'Choose a new password',
  });
}

export function resetPassword(token, password) {
  const row = get('SELECT * FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?', sha256(token || ''), nowIso());
  if (!row) throw httpError(400, 'This reset link is invalid or has expired');
  checkPassword(password, get('SELECT email FROM users WHERE id = ?', row.user_id)?.email);
  transaction(() => {
    run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(password), row.user_id);
    run('UPDATE password_resets SET used_at = ? WHERE token_hash = ?', nowIso(), row.token_hash);
    run('DELETE FROM sessions WHERE user_id = ?', row.user_id); // log out everywhere
  });
  return { token: createSession(row.user_id) };
}

export function changePassword(userId, current, next, keepTokenHash) {
  const user = get('SELECT * FROM users WHERE id = ?', userId);
  if (!verifyPassword(String(current || ''), user.password_hash)) throw httpError(400, 'Current password is incorrect');
  checkPassword(next, user.email);
  transaction(() => {
    run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(next), userId);
    run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', userId, keepTokenHash || ''); // sign out other devices
  });
}

// ---- team ----

export function listTeam(dealershipId) {
  const members = all(
    `SELECT u.id, u.email, u.name, m.role, m.created_at, u.last_login_at FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.dealership_id = ? ORDER BY m.created_at`,
    dealershipId,
  );
  const invites = all(
    `SELECT id, email, role, expires_at, created_at FROM invites WHERE dealership_id = ? AND accepted_at IS NULL AND expires_at > ? ORDER BY id DESC`,
    dealershipId,
    nowIso(),
  );
  return { members, invites };
}

/**
 * One-time, single-use invite link (only its hash is stored). Each person gets their own login:
 * they choose their own password when they accept. Re-inviting an email replaces its old link.
 */
export function createInvite(dealershipId, { email, role = 'staff', invitedBy = null, days = INVITE_DAYS }) {
  checkEmail(email);
  role = normaliseRole(role);
  if (!ROLES.includes(role)) throw httpError(400, 'Role must be Dealer Admin or Dealer Staff');
  const token = randomToken();
  transaction(() => {
    run('DELETE FROM invites WHERE dealership_id = ? AND email = ? AND accepted_at IS NULL', dealershipId, email.trim());
    run(
      'INSERT INTO invites (dealership_id, email, role, token_hash, invited_by, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      dealershipId,
      email.trim(),
      role,
      sha256(token),
      invitedBy,
      new Date(Date.now() + days * 86_400_000).toISOString(),
    );
  });
  return { invite_url: `${config.appUrl}/invite?token=${token}`, role, expires_in_days: days };
}

export async function inviteMember(dealershipId, inviter, { email, role = 'staff' }) {
  checkEmail(email);
  if (isReservedEmail(email) && !inviter.is_superadmin) throw httpError(403, RESERVED_EMAIL);
  const team = listTeam(dealershipId);
  const pendingOthers = team.invites.filter((i) => i.email.toLowerCase() !== String(email).trim().toLowerCase()).length;
  runWithTenant(dealershipId, () => requireRoom('users', team.members.length + pendingOthers, 'team members'));
  if (team.members.some((m) => m.email.toLowerCase() === email.trim().toLowerCase())) throw httpError(409, 'Already a member');
  const invite = createInvite(dealershipId, { email, role, invitedBy: inviter.id });
  const dealer = getDealershipById(dealershipId);
  const { delivered } = await sendEmail({
    to: email,
    subject: `${inviter.name || inviter.email} invited you to ${dealer.name} on ${config.productName}`,
    text: `You've been invited to ${dealer.name} on ${config.productName} as ${ROLE_LABELS[invite.role]}. Choose your own password when you accept. The invite is valid for ${invite.expires_in_days} days and works once.`,
    actionUrl: invite.invite_url,
    actionLabel: 'Accept invite',
  });
  // The link goes only to the invited address when email works; it is shown to the inviter only when it can't be emailed.
  return delivered ? { emailed: true } : { invite_url: invite.invite_url, emailed: false };
}

export function inviteInfo(token) {
  const invite = get('SELECT * FROM invites WHERE token_hash = ? AND accepted_at IS NULL AND expires_at > ?', sha256(token || ''), nowIso());
  if (!invite) throw httpError(400, 'This invite is invalid or has expired');
  const dealer = getDealershipById(invite.dealership_id);
  return { invite, dealershipName: dealer.name, existingUser: !!getUserByEmail(invite.email) };
}

/** Accept an invite as a new user (name + password) or as the logged-in user with the same email. */
export function acceptInvite(token, { name, password, sessionUser } = {}) {
  const { invite } = inviteInfo(token);
  const user = transaction(() => {
    let user = getUserByEmail(invite.email);
    if (user) {
      const ok = (sessionUser && sessionUser.id === user.id) || (password && verifyPassword(password, user.password_hash));
      if (!ok) throw httpError(401, 'Log in with this email to accept the invite');
    } else {
      // Defence in depth: a reserved email only gets an account from a server-issued invite (or the platform owner's).
      if (isReservedEmail(invite.email)) {
        const inviter = invite.invited_by ? get('SELECT * FROM users WHERE id = ?', invite.invited_by) : null;
        if (invite.invited_by && !isSuperadmin(inviter)) throw httpError(403, RESERVED_EMAIL);
      }
      user = createUser({ email: invite.email, name, password });
    }
    run('INSERT OR IGNORE INTO memberships (user_id, dealership_id, role) VALUES (?, ?, ?)', user.id, invite.dealership_id, invite.role);
    run('UPDATE invites SET accepted_at = ? WHERE id = ?', nowIso(), invite.id);
    return user;
  });
  return { token: createSession(user.id, invite.dealership_id), dealershipId: invite.dealership_id };
}

export function revokeInvite(dealershipId, inviteId) {
  run('DELETE FROM invites WHERE id = ? AND dealership_id = ?', inviteId, dealershipId);
}

function adminCount(dealershipId) {
  return get(`SELECT COUNT(*) AS n FROM memberships WHERE dealership_id = ? AND role = 'admin'`, dealershipId).n;
}

export function changeRole(dealershipId, userId, role) {
  role = normaliseRole(role);
  if (!ROLES.includes(role)) throw httpError(400, 'Role must be Dealer Admin or Dealer Staff');
  const m = get('SELECT * FROM memberships WHERE dealership_id = ? AND user_id = ?', dealershipId, userId);
  if (!m) throw httpError(404, 'Member not found');
  if (m.role === 'admin' && role !== 'admin' && adminCount(dealershipId) === 1) throw httpError(400, 'A dealership needs at least one Dealer Admin');
  run('UPDATE memberships SET role = ? WHERE dealership_id = ? AND user_id = ?', role, dealershipId, userId);
}

export function removeMember(dealershipId, userId) {
  const m = get('SELECT * FROM memberships WHERE dealership_id = ? AND user_id = ?', dealershipId, userId);
  if (!m) throw httpError(404, 'Member not found');
  if (m.role === 'admin' && adminCount(dealershipId) === 1) throw httpError(400, 'A dealership needs at least one Dealer Admin');
  run('DELETE FROM memberships WHERE dealership_id = ? AND user_id = ?', dealershipId, userId);
  // Their open sessions lose access straight away (getSession re-checks membership on every request).
  run('UPDATE sessions SET dealership_id = NULL WHERE user_id = ? AND dealership_id = ?', userId, dealershipId);
}
