// Appointment requests ("Book a test drive") from the booking link on each vehicle post.
// The public page shows only the vehicle and the dealership; customer details are stored here, emailed to the
// sales manager, and shown only to Dealer Admins. Two statuses: received → confirmed.
import { config } from '../config.js';
import { all, get, run, logActivity, nowIso } from '../db.js';
import { runWithTenant, tenantId } from '../tenant.js';
import { zonedToDate } from '../time.js';
import { getDealershipById, getDealership } from './dealership.js';
import { vehicleTitle } from './inventory.js';
import { sendEmail } from './mailer.js';
import { throttle } from './auth.js';
import { httpError } from './errors.js';

export const TOKEN_RE = /^[\w-]{12,64}$/;
export const STATUSES = ['received', 'confirmed'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_DAYS_AHEAD = 60;

// Shown on the form and stored with each request, so we can prove what the customer agreed to.
export const CONSENT = {
  fr: {
    contact: '{dealer} peut me contacter par téléphone, courriel ou texto au sujet de cette demande.',
    marketing: 'J’accepte aussi de recevoir des offres de {dealer} par courriel. Je peux me désabonner en tout temps.',
  },
  en: {
    contact: '{dealer} may contact me by phone, email or text about this request.',
    marketing: 'I also agree to receive offers from {dealer} by email. I can unsubscribe at any time.',
  },
};
const fill = (text, dealer) => text.split('{dealer}').join(dealer.name);

function findByToken(token) {
  if (!TOKEN_RE.test(String(token || ''))) return null;
  const vehicle = get('SELECT * FROM vehicles WHERE booking_token = ?', token);
  if (!vehicle) return null;
  const dealer = getDealershipById(vehicle.dealership_id);
  return dealer && { vehicle, dealer };
}

const isAvailable = (v) => !v.removed_at && !['sold'].includes(v.status);

/** What the public booking page shows: the vehicle as entered and the dealership's name, phone and branding. */
export function bookingInfo(token) {
  const found = findByToken(token);
  if (!found) throw httpError(404, 'This booking link is not valid');
  const { vehicle: v, dealer: d } = found;
  const photos = JSON.parse(v.photos || '[]');
  return {
    dealership: { name: d.name, phone: d.phone, website: d.website, logo_url: d.logo_url, brand_color: d.brand_color, timezone: d.timezone, distance_unit: d.distance_unit },
    vehicle: {
      title: vehicleTitle(v),
      stock_number: v.stock_number,
      condition: v.is_demo ? 'demo' : v.condition,
      price: v.price,
      mileage: v.mileage,
      photo: photos[0] || '',
      available: isAvailable(v),
    },
    consent: Object.fromEntries(Object.entries(CONSENT).map(([lang, t]) => [lang, { contact: fill(t.contact, d), marketing: fill(t.marketing, d) }])),
    max_days_ahead: MAX_DAYS_AHEAD,
  };
}

/** "2026-12-10T14:30" in the dealership's time zone → ISO time, if it's a sensible appointment time. */
function parsePreferred(value, timeZone, now = Date.now()) {
  const m = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!m) throw httpError(400, 'Choose a date and time');
  const [year, month, day, hour, minute] = m.slice(1).map(Number);
  const when = zonedToDate({ year, month, day, hour, minute }, timeZone);
  if (Number.isNaN(when.getTime())) throw httpError(400, 'Choose a date and time');
  if (when.getTime() < now + 30 * 60_000) throw httpError(400, 'Choose a time in the future');
  if (when.getTime() > now + MAX_DAYS_AHEAD * 86_400_000) throw httpError(400, `Choose a date within the next ${MAX_DAYS_AHEAD} days`);
  return when.toISOString();
}

function cleanPhone(value) {
  const phone = String(value || '').trim().slice(0, 30);
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) throw httpError(400, 'Enter a phone number with the area code');
  return phone;
}

/** Who gets the email: the addresses in Settings, otherwise every Dealer Admin. */
function recipients(dealer) {
  const listed = String(dealer.appointment_emails || '')
    .split(/[\s,;]+/)
    .filter((e) => EMAIL_RE.test(e));
  if (listed.length) return listed;
  return all(`SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.dealership_id = ? AND m.role = 'admin'`, dealer.id).map((r) => r.email);
}

const localTime = (iso, dealer, lang = 'fr') =>
  new Date(iso).toLocaleString(lang === 'en' ? 'en-CA' : 'fr-CA', { timeZone: dealer.timezone, weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });

async function notify(request, dealer) {
  const to = recipients(dealer);
  const stock = request.stock_number ? `#${request.stock_number}` : 'sans n° de stock';
  const text = [
    `Nouvelle demande de rendez-vous / New appointment request`,
    `Véhicule / Vehicle: ${request.vehicle_title} (${stock})`,
    `Client: ${request.name}\nTéléphone / Phone: ${request.phone}\nCourriel / Email: ${request.email}`,
    `Moment souhaité / Preferred time: ${localTime(request.preferred_at, dealer)}`,
    `Langue / Language: ${request.language === 'en' ? 'English' : 'Français'} · Source: ${request.source || '—'} · Offres / Offers: ${request.consent_marketing ? 'oui / yes' : 'non / no'}`,
    `Appelez le client pour confirmer, puis marquez la demande « confirmé » dans ${config.productName}.`,
  ].join('\n\n');
  let delivered = 0;
  for (const address of to) {
    const r = await sendEmail({
      to: address,
      subject: `Demande de RDV / Appointment request – ${stock} – ${request.vehicle_title}`,
      text,
      actionUrl: `${config.appUrl}/app#/appointments`,
      actionLabel: 'Ouvrir les rendez-vous / Open appointments',
    }).catch(() => ({ delivered: false }));
    if (r.delivered) delivered++;
  }
  run('UPDATE appointment_requests SET notified = ? WHERE id = ?', delivered, request.id);
  return { recipients: to.length, delivered };
}

/** A customer submits the booking form. Returns { ok: true } (the customer never sees other people's data). */
export async function submitAppointment(token, body = {}, { ip = '' } = {}) {
  const found = findByToken(token);
  if (!found) throw httpError(404, 'This booking link is not valid');
  const { vehicle, dealer } = found;
  if (ip) throttle(`booking:${ip}`, 20); // a showroom shares one IP, so keep it generous
  if (String(body.company || '').trim()) return { ok: true }; // hidden field only robots fill in
  if (!isAvailable(vehicle)) throw httpError(410, 'This vehicle is no longer available');

  const language = body.language === 'en' ? 'en' : 'fr';
  const name = String(body.name || '').trim().slice(0, 100);
  if (name.length < 2) throw httpError(400, 'Enter your name');
  const phone = cleanPhone(body.phone);
  const email = String(body.email || '').trim().slice(0, 200);
  if (!EMAIL_RE.test(email)) throw httpError(400, 'Enter a valid email address');
  const preferredAt = parsePreferred(body.preferred_at, dealer.timezone);
  if (body.consent_contact !== true) throw httpError(400, 'Please agree to be contacted about this request');
  const marketing = body.consent_marketing === true;
  const source = String(body.source || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20);

  // The same person sending twice in a row (double tap, slow network) is one request and one email.
  const duplicate = get(
    `SELECT id FROM appointment_requests WHERE vehicle_id = ? AND (email = ? OR phone = ?) AND created_at > ?`,
    vehicle.id,
    email,
    phone,
    new Date(Date.now() - 10 * 60_000).toISOString(),
  );
  if (duplicate) return { ok: true, duplicate: true };

  const consent = CONSENT[language];
  const consentText = [fill(consent.contact, dealer), marketing ? fill(consent.marketing, dealer) : ''].filter(Boolean).join(' | ');
  const { lastInsertRowid } = run(
    `INSERT INTO appointment_requests (dealership_id, vehicle_id, vehicle_title, stock_number, name, phone, email, preferred_at, language, source, consent_contact, consent_marketing, consent_text, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    dealer.id,
    vehicle.id,
    vehicleTitle(vehicle),
    vehicle.stock_number || '',
    name,
    phone,
    email,
    preferredAt,
    language,
    source,
    marketing ? 1 : 0,
    consentText,
    nowIso(),
  );
  const request = get('SELECT * FROM appointment_requests WHERE id = ?', Number(lastInsertRowid));
  await runWithTenant(dealer.id, async () => {
    logActivity('customer', 'appointment.requested', `#${request.id} for ${request.vehicle_title}${request.stock_number ? ` (#${request.stock_number})` : ''}`);
    await notify(request, dealer);
  });
  return { ok: true };
}

// ---------- Dealer Admin side (current tenant) ----------

const present = (r) => r && { ...r, consent_contact: !!r.consent_contact, consent_marketing: !!r.consent_marketing };

export function listAppointments({ status } = {}) {
  const where = ['dealership_id = ?'];
  const params = [tenantId()];
  if (STATUSES.includes(status)) {
    where.push('status = ?');
    params.push(status);
  }
  return all(`SELECT * FROM appointment_requests WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 500`, ...params).map(present);
}

export const appointmentCounts = () =>
  Object.fromEntries(STATUSES.map((s) => [s, get('SELECT COUNT(*) AS n FROM appointment_requests WHERE dealership_id = ? AND status = ?', tenantId(), s).n]));

function requireAppointment(id) {
  const r = get('SELECT * FROM appointment_requests WHERE id = ? AND dealership_id = ?', id, tenantId());
  if (!r) throw httpError(404, 'Appointment request not found');
  return r;
}

/** Confirm (after calling the customer) with the agreed time, or set it back to "received". */
export function setAppointmentStatus(id, { status, confirmed_for } = {}, user = null) {
  const r = requireAppointment(id);
  if (!STATUSES.includes(status)) throw httpError(400, 'Status must be received or confirmed');
  if (status === 'confirmed') {
    // The app sends the dealership's local wall-clock time ("2026-12-10T14:30").
    const m = String(confirmed_for || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
    const when = m
      ? zonedToDate({ year: +m[1], month: +m[2], day: +m[3], hour: +m[4], minute: +m[5] }, getDealership().timezone)
      : new Date(confirmed_for || r.preferred_at);
    if (Number.isNaN(when.getTime())) throw httpError(400, 'Enter the confirmed date and time');
    run(
      `UPDATE appointment_requests SET status = 'confirmed', confirmed_for = ?, confirmed_by = ?, confirmed_at = ? WHERE id = ? AND dealership_id = ?`,
      when.toISOString(),
      user?.name || user?.email || '',
      nowIso(),
      id,
      tenantId(),
    );
    logActivity('user', 'appointment.confirmed', `#${id} by ${user?.name || user?.email || ''}`);
  } else {
    run(`UPDATE appointment_requests SET status = 'received', confirmed_for = NULL, confirmed_by = NULL, confirmed_at = NULL WHERE id = ? AND dealership_id = ?`, id, tenantId());
    logActivity('user', 'appointment.reopened', `#${id}`);
  }
  return present(requireAppointment(id));
}

export function deleteAppointment(id) {
  requireAppointment(id);
  run('DELETE FROM appointment_requests WHERE id = ? AND dealership_id = ?', id, tenantId());
  logActivity('user', 'appointment.deleted', `#${id}`);
}

/** Customer details are kept for a limited time (APPOINTMENT_RETENTION_DAYS, default 365), then deleted. */
export function purgeOldAppointments(days = config.appointmentRetentionDays) {
  return run('DELETE FROM appointment_requests WHERE created_at < ?', new Date(Date.now() - days * 86_400_000).toISOString()).changes;
}
