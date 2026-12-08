// Appointment module: a booking link per vehicle, the public bilingual form, the email to the sales manager,
// the Dealer Admin dashboard (received → confirmed), the link in Facebook captions, and data retention.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-appt-'));
process.env.MEDIA_DIR = mediaDir;
process.env.ALLOW_SIGNUP = '0';
process.env.APP_URL = 'https://app.example';

const { openDb, get, run, MIGRATIONS } = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const { createDealerWithAdmin } = await import('../src/services/setup.js');
const { outbox } = await import('../src/services/mailer.js');
const { runWithTenant } = await import('../src/tenant.js');
const { generatePostVariants } = await import('../src/ai/generator.js');
const { getVehicle } = await import('../src/services/inventory.js');
const { purgeOldAppointments } = await import('../src/services/appointments.js');

let server;
let base;
let admin;
let staff;
let dealer;
let other;
before(async () => {
  openDb(':memory:');
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const created = createDealerWithAdmin({ name: 'Volkswagen Moncton', adminEmail: 'gm@vw.example', profile: { timezone: 'America/Moncton', phone: '506-555-0100' } });
  dealer = created.dealership;
  admin = client();
  await admin('POST', `/api/auth/invite/${tokenOf(created.invite_url)}/accept`, { name: 'Sales Manager', password: 'Showroom-Floor-26' });
  const inv = await admin('POST', '/api/team/invites', { email: 'rep@vw.example', role: 'staff' });
  staff = client();
  await staff('POST', `/api/auth/invite/${tokenOf(inv.data.invite_url)}/accept`, { name: 'Rep', password: 'Sales-Desk-2026' });
  const second = createDealerWithAdmin({ name: 'Other Motors', adminEmail: 'boss@other.example' });
  other = client();
  await other('POST', `/api/auth/invite/${tokenOf(second.invite_url)}/accept`, { name: 'Other', password: 'Another-Store-99' });
});
after(() => {
  server.close();
  fs.rmSync(mediaDir, { recursive: true, force: true });
});
beforeEach(() => {
  run('DELETE FROM login_attempts'); // every test starts with a fresh request limit
  outbox.length = 0;
});

function client() {
  let cookie = '';
  return async (method, p, body) => {
    const res = await fetch(base + p, {
      method,
      redirect: 'manual',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch', ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data };
  };
}
const tokenOf = (url) => new URL(url).searchParams.get('token');
const publicClient = client();
const linkToken = (url) => new URL(url).pathname.split('/').pop();

/** A wall-clock time in Moncton `days` from now, as the form sends it. */
function monctonInput(days, hour = 14) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Moncton', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date(Date.now() + days * 86_400_000))
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${String(hour).padStart(2, '0')}:30`;
}

let seq = 0;
async function addVehicle(fields = {}) {
  seq++;
  const r = await admin('POST', '/api/vehicles', { year: 2022, make: 'Acura', model: 'TLX', trim: 'Premium', price: 24523, mileage: 63683, stock_number: `80020${seq}V`, ...fields });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data;
}
const form = (over = {}) => ({
  name: 'Marie Leblanc',
  phone: '(506) 555-0199',
  email: `marie${++seq}@client.example`,
  preferred_at: monctonInput(2),
  consent_contact: true,
  consent_marketing: false,
  language: 'fr',
  source: 'facebook',
  ...over,
});

test('every vehicle, even one typed in by hand, gets its own booking link', async () => {
  const a = await addVehicle();
  const b = await addVehicle();
  assert.match(a.booking_url, /^https:\/\/app\.example\/rdv\/[\w-]{12,}$/);
  assert.notEqual(a.booking_url, b.booking_url);
  const page = await publicClient('GET', new URL(a.booking_url).pathname);
  assert.equal(page.status, 200);
  assert.match(page.data, /rdv\.js/);
  assert.equal((await publicClient('GET', '/rdv/not-a-real-token-123')).status, 200, 'page loads, then says the link is not valid');
  assert.equal((await publicClient('GET', '/api/public/booking/not-a-real-token-123')).status, 404);
});

test('vehicles that existed before this update get a link too (migration)', () => {
  const db = new DatabaseSync(':memory:');
  for (const sql of MIGRATIONS.slice(0, 9)) db.exec(sql);
  db.exec(`INSERT INTO dealerships (name) VALUES ('Old'); INSERT INTO vehicles (dealership_id, make, model) VALUES (1, 'VW', 'Golf'), (1, 'VW', 'Jetta');`);
  db.exec(MIGRATIONS[9]);
  const tokens = db.prepare('SELECT booking_token FROM vehicles').all().map((r) => r.booking_token);
  assert.equal(new Set(tokens).size, 2);
  assert.ok(tokens.every((t) => /^[0-9a-f]{24}$/.test(t)));
});

test('the public page shows the vehicle and dealership only, in French and English', async () => {
  const v = await addVehicle({ vin: '19UDE2F79NA800205', photos: ['https://img.example/tlx.jpg'] });
  const info = (await publicClient('GET', `/api/public/booking/${linkToken(v.booking_url)}`)).data;
  assert.equal(info.vehicle.title, '2022 Acura TLX Premium');
  assert.equal(info.vehicle.stock_number, v.stock_number);
  assert.equal(info.vehicle.price, 24523);
  assert.equal(info.vehicle.available, true);
  assert.equal(info.dealership.name, 'Volkswagen Moncton');
  assert.match(info.consent.fr.contact, /Volkswagen Moncton peut me contacter/);
  assert.match(info.consent.en.contact, /Volkswagen Moncton may contact me/);
  const json = JSON.stringify(info);
  for (const secret of ['19UDE2F79NA800205', 'gm@vw.example', 'dealership_id', 'booking_token']) assert.ok(!json.includes(secret), `${secret} not exposed`);
});

test('a request is saved with the vehicle, emailed to the sales manager, and shown as "received"', async () => {
  await admin('PUT', '/api/dealership', { appointment_emails: 'sales.manager@vw.example, bdc@vw.example' });
  const v = await addVehicle();
  const sent = await publicClient('POST', `/api/public/booking/${linkToken(v.booking_url)}`, form({ consent_marketing: true }));
  assert.equal(sent.status, 201, JSON.stringify(sent.data));
  assert.deepEqual(sent.data, { ok: true });

  assert.deepEqual(outbox.map((m) => m.to).sort(), ['bdc@vw.example', 'sales.manager@vw.example']);
  assert.match(outbox[0].subject, new RegExp(`#${v.stock_number}`));
  assert.match(outbox[0].text, /Marie Leblanc/);
  assert.match(outbox[0].text, /\(506\) 555-0199/);
  assert.match(outbox[0].text, /2022 Acura TLX Premium/);

  const list = (await admin('GET', '/api/appointments?status=received')).data;
  const r = list.find((x) => x.vehicle_id === v.id);
  assert.equal(r.status, 'received');
  assert.equal(r.stock_number, v.stock_number);
  assert.equal(r.source, 'facebook');
  assert.equal(r.consent_contact, true);
  assert.equal(r.consent_marketing, true);
  assert.match(r.consent_text, /Volkswagen Moncton peut me contacter/);
  // 14:30 in Moncton (UTC−4 or −3) is 17:30 or 18:30 UTC.
  assert.match(r.preferred_at, /T1[78]:30:00\.000Z$/);
});

test('without an appointment email, every Dealer Admin is notified', async () => {
  await admin('PUT', '/api/dealership', { appointment_emails: '' });
  const v = await addVehicle();
  await publicClient('POST', `/api/public/booking/${linkToken(v.booking_url)}`, form());
  assert.deepEqual(outbox.map((m) => m.to), ['gm@vw.example']);
});

test('the form refuses incomplete or impossible requests, and robots', async () => {
  const v = await addVehicle();
  const url = `/api/public/booking/${linkToken(v.booking_url)}`;
  const before = get('SELECT COUNT(*) AS n FROM appointment_requests').n;
  for (const [over, message] of [
    [{ consent_contact: false }, /agree to be contacted/],
    [{ name: '' }, /Enter your name/],
    [{ phone: '555-01' }, /area code/],
    [{ email: 'not-an-email' }, /valid email/],
    [{ preferred_at: monctonInput(-1) }, /in the future/],
    [{ preferred_at: monctonInput(90) }, /within the next 60 days/],
    [{ preferred_at: 'tomorrow' }, /date and time/],
  ]) {
    const r = await publicClient('POST', url, form(over));
    assert.equal(r.status, 400, JSON.stringify(over));
    assert.match(r.data.error, message);
  }
  const robot = await publicClient('POST', url, form({ company: 'Spam Inc' }));
  assert.equal(robot.status, 201, 'robots are told it worked…');
  assert.equal(get('SELECT COUNT(*) AS n FROM appointment_requests').n, before, '…but nothing is saved');
  assert.equal(outbox.length, 0, 'and nobody is emailed');
});

test('sending twice by mistake makes one request and one email', async () => {
  const v = await addVehicle();
  const url = `/api/public/booking/${linkToken(v.booking_url)}`;
  const body = form();
  await publicClient('POST', url, body);
  await publicClient('POST', url, body);
  assert.equal(get('SELECT COUNT(*) AS n FROM appointment_requests WHERE vehicle_id = ?', v.id).n, 1);
  assert.equal(outbox.length, 1);
});

test('a sold vehicle no longer takes requests', async () => {
  const v = await addVehicle();
  await admin('PATCH', `/api/vehicles/${v.id}`, { status: 'sold' });
  const t = linkToken(v.booking_url);
  assert.equal((await publicClient('GET', `/api/public/booking/${t}`)).data.vehicle.available, false);
  const r = await publicClient('POST', `/api/public/booking/${t}`, form());
  assert.equal(r.status, 410);
  assert.equal(outbox.length, 0);
});

test('a burst of requests from one address is slowed down', async () => {
  const v = await addVehicle();
  const url = `/api/public/booking/${linkToken(v.booking_url)}`;
  const statuses = [];
  for (let i = 0; i < 21; i++) statuses.push((await publicClient('POST', url, form({ consent_contact: false }))).status);
  assert.equal(statuses.at(-1), 429);
});

test('Dealer Admins confirm requests; staff and other dealerships never see customer details', async () => {
  const v = await addVehicle();
  await publicClient('POST', `/api/public/booking/${linkToken(v.booking_url)}`, form({ name: 'Paul Cormier', language: 'en' }));
  const r = (await admin('GET', '/api/appointments')).data.find((x) => x.name === 'Paul Cormier');

  assert.equal((await staff('GET', '/api/appointments')).status, 403);
  assert.equal((await staff('PATCH', `/api/appointments/${r.id}`, { status: 'confirmed' })).status, 403);
  assert.ok(!(await other('GET', '/api/appointments')).data.some((x) => x.id === r.id));
  assert.equal((await other('PATCH', `/api/appointments/${r.id}`, { status: 'confirmed' })).status, 404);

  const confirmed = await admin('PATCH', `/api/appointments/${r.id}`, { status: 'confirmed', confirmed_for: monctonInput(3, 10) });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.data.status, 'confirmed');
  assert.equal(confirmed.data.confirmed_by, 'Sales Manager');
  assert.match(confirmed.data.confirmed_for, /T1[34]:30:00\.000Z$/, '10:30 in Moncton');
  assert.ok((await admin('GET', '/api/appointments?status=confirmed')).data.some((x) => x.id === r.id));
  assert.ok(!(await admin('GET', '/api/appointments?status=received')).data.some((x) => x.id === r.id));

  const back = await admin('PATCH', `/api/appointments/${r.id}`, { status: 'received' });
  assert.deepEqual([back.data.status, back.data.confirmed_for], ['received', null]);
  assert.equal((await admin('PATCH', `/api/appointments/${r.id}`, { status: 'maybe' })).status, 400);

  assert.equal((await admin('DELETE', `/api/appointments/${r.id}`)).status, 204);
  assert.ok(!(await admin('GET', '/api/appointments')).data.some((x) => x.id === r.id));
});

test('Facebook captions get the vehicle’s booking link; Instagram, sold vehicles and "off" do not', async () => {
  const v = await addVehicle();
  const vehicle = runWithTenant(dealer.id, () => getVehicle(v.id));
  const make = (language) =>
    runWithTenant(dealer.id, () => generatePostVariants({ postType: 'vehicle_spotlight', vehicle, platforms: ['facebook', 'instagram'], language }));
  const bilingual = await make('bilingual');
  const fb = bilingual.variants.find((x) => x.platform === 'facebook').content;
  assert.ok(fb.includes(`📅 Prenez rendez-vous / Book a test drive : ${v.booking_url}?src=facebook`), fb);
  assert.ok(!bilingual.variants.find((x) => x.platform === 'instagram').content.includes('/rdv/'));
  assert.ok((await make('fr')).variants[0].content.includes('📅 Prenez rendez-vous pour un essai :'));

  await admin('PUT', '/api/dealership', { booking_links: false });
  assert.ok(!(await make('en')).variants[0].content.includes('/rdv/'));
  await admin('PUT', '/api/dealership', { booking_links: true });

  const sold = { ...vehicle, status: 'sold' };
  const soldPost = await runWithTenant(dealer.id, () => generatePostVariants({ postType: 'sold_celebration', vehicle: sold, platforms: ['facebook'] }));
  assert.ok(!soldPost.variants[0].content.includes('/rdv/'));
});

test('customer details are deleted after the retention period', async () => {
  const v = await addVehicle();
  await publicClient('POST', `/api/public/booking/${linkToken(v.booking_url)}`, form({ name: 'Old Request' }));
  run(`UPDATE appointment_requests SET created_at = '2020-01-01T00:00:00.000Z' WHERE name = 'Old Request'`);
  assert.ok(purgeOldAppointments(365) >= 1);
  assert.equal(get(`SELECT COUNT(*) AS n FROM appointment_requests WHERE name = 'Old Request'`).n, 0);
});

test('appointment requests are part of the data export', async () => {
  const exp = await admin('GET', '/api/export');
  assert.ok(Array.isArray(exp.data.appointment_requests));
});
