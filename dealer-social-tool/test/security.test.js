// Fixes from the security review: platform-owner emails, AI assistant roles, private-network guard,
// download and storage limits, approvals tied to the reviewed text, Page locks on reconnect, Meta app-secret proof,
// login limits that survive a restart and per-user AI chats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SUPERADMIN_EMAILS = 'owner@platform.example';
process.env.META_APP_SECRET = 'meta-app-secret';
process.env.MEDIA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-security-'));

const { tenantTest } = await import('./helpers.js');
const { config } = await import('../src/config.js');
const { get, run } = await import('../src/db.js');
const { tenantId } = await import('../src/tenant.js');
const auth = await import('../src/services/auth.js');
const { createPost, updatePost, approvePost, schedulePost, getPost } = await import('../src/services/posts.js');
const { toolDefinitions, executeTool } = await import('../src/ai/tools.js');
const { conversationTranscript } = await import('../src/ai/agent.js');
const net = await import('../src/net.js');
const { savePhoto } = await import('../src/services/media.js');
const { encrypt } = await import('../src/crypto.js');
const { connectOptions } = await import('../src/services/oauth.js');
const { createAccount, getAccountRaw } = await import('../src/services/accounts.js');
const { appSecretProof } = await import('../src/platforms/meta.js');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

tenantTest('a platform-owner email can only be set up by the server, never by a dealership or signup', async ({ dealership, user }) => {
  const dealerAdmin = { id: user.id, email: user.email, name: 'GM', is_superadmin: false };
  await assert.rejects(auth.inviteMember(dealership.id, dealerAdmin, { email: 'Owner@Platform.example' }), /reserved for the platform owner/);
  assert.throws(() => auth.signup({ name: 'x', email: 'owner@platform.example', password: 'Long-enough-pass-1', dealershipName: 'X' }), /reserved/);

  // An invite made by a dealership (e.g. created before this fix) can't create the platform-owner account either.
  const old = auth.createInvite(dealership.id, { email: 'owner@platform.example', invitedBy: user.id });
  assert.throws(() => auth.acceptInvite(new URL(old.invite_url).searchParams.get('token'), { name: 'x', password: 'Another-long-pass-2' }), /reserved/);
  assert.equal(auth.getUserByEmail('owner@platform.example'), undefined);

  // A server-issued invite (create-dealer or the /admin console) works.
  const server = auth.createInvite(dealership.id, { email: 'owner@platform.example' });
  auth.acceptInvite(new URL(server.invite_url).searchParams.get('token'), { name: 'Owner', password: 'Another-long-pass-2' });
  assert.ok(auth.isSuperadmin(auth.getUserByEmail('owner@platform.example')));
});

tenantTest('Dealer Staff using the AI assistant get only what staff can do in the app', async ({ truck }) => {
  const staffTools = toolDefinitions('staff').map((t) => t.name);
  for (const name of ['publish_post_now', 'delete_post', 'update_vehicle', 'schedule_post', 'save_autopilot_rule']) {
    assert.ok(!staffTools.includes(name), `${name} hidden from staff`);
    assert.ok(toolDefinitions('admin').some((t) => t.name === name));
  }
  const post = createPost({ platform: 'facebook', content: 'Approved text', vehicle_id: truck.id });
  approvePost(post.id);
  const del = await executeTool('delete_post', { post_id: post.id }, { role: 'staff' });
  assert.equal(del.ok, false);
  assert.match(del.error, /Dealer Admin/);
  assert.ok(getPost(post.id), 'still there');
  const edit = await executeTool('edit_post', { post_id: post.id, content: 'Changed by staff' }, { role: 'staff' });
  assert.equal(edit.ok, false);
  assert.equal(getPost(post.id).content, 'Approved text');
  assert.equal((await executeTool('update_vehicle', { vehicle_id: truck.id, price: 1 }, { role: 'staff' })).ok, false);
  assert.equal((await executeTool('delete_post', { post_id: post.id }, { role: 'admin' })).ok, true);
});

tenantTest('each AI conversation is only visible to the person who started it', () => {
  run('INSERT INTO chat_messages (dealership_id, conversation_id, user_id, role, content) VALUES (?, ?, ?, ?, ?)', tenantId(), 'c1', 1, 'user', JSON.stringify([{ type: 'text', text: '[time]\nsecret plan' }]));
  assert.equal(conversationTranscript('c1', { userId: 1 }).length, 1);
  assert.equal(conversationTranscript('c1', { userId: 2 }).length, 0);
});

test('the private-network guard catches IPv6-wrapped and other internal addresses', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.0.0.1', '198.18.0.1', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '::127.0.0.1', '::7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001::1', 'fd00::1', 'fe80::1%eth0', 'ff02::1']) {
    assert.equal(net.isPrivateIp(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '151.101.1.1', '2606:4700::1111', '2002:0808:0808::']) assert.equal(net.isPrivateIp(ip), false, ip);
  for (const u of ['http://[::ffff:127.0.0.1]/', 'http://[::ffff:169.254.169.254]/latest', 'http://[64:ff9b::7f00:1]/', 'http://[::127.0.0.1]/', 'http://0x7f000001/', 'http://localhost/']) {
    await assert.rejects(net.assertPublicUrl(u), /private network/, u);
  }
});

test('the connection itself is refused when a name resolves to an internal address (DNS rebinding)', async () => {
  const http = await import('node:http');
  const server = http.createServer((req, res) => res.end('internal')).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const url = `http://localhost:${server.address().port}/`;
    assert.equal(await (await fetch(url)).text(), 'internal', 'reachable without the guard');
    await assert.rejects(fetch(url, { dispatcher: net.publicAgent() }), (err) => /private network/.test(err.cause?.message || ''));
  } finally {
    server.close();
  }
});

test('downloads stop at the size limit even when the server does not say how big they are', async () => {
  const chunk = new Uint8Array(600);
  const stream = new ReadableStream({
    pull(c) {
      c.enqueue(chunk);
    },
  });
  await assert.rejects(net.readLimited(new Response(stream), 1000, 'too big'), /too big/);
  assert.equal((await net.readLimited(new Response('small'), 1000)).toString(), 'small');
});

tenantTest('each dealership has a photo storage limit', () => {
  const before = config.mediaQuotaMb;
  try {
    assert.match(savePhoto(PNG).url, /^\/media\/\d+\//);
    config.mediaQuotaMb = (PNG.length * 1.5) / 1024 / 1024; // room for one photo only
    assert.throws(() => savePhoto(PNG), /storage is full/);
  } finally {
    config.mediaQuotaMb = before;
  }
});

tenantTest('an approval names the version the Dealer Admin reviewed; later edits need a new review', () => {
  const post = createPost({ platform: 'facebook', content: 'Version A' });
  const seen = getPost(post.id).revision;
  updatePost(post.id, { content: 'Version B (changed while waiting)' });
  assert.throws(() => approvePost(post.id, 'user', null, { revision: seen }), /changed since you opened it/);
  assert.throws(() => schedulePost(post.id, new Date(Date.now() + 86_400_000).toISOString(), { revision: seen }), /changed since/);
  assert.equal(approvePost(post.id, 'user', null, { revision: getPost(post.id).revision }).status, 'approved');
});

tenantTest('a practice account that becomes a real Page through Facebook login starts locked', ({ user }) => {
  const practice = createAccount({ platform: 'facebook', display_name: 'Old practice', external_id: 'PAGE_9' });
  run('UPDATE accounts SET publish_allowed = 1 WHERE id = ?', practice.id); // as migration 8 set for practice accounts
  run('INSERT INTO oauth_states (state, dealership_id, user_id, provider, result) VALUES (?, ?, ?, ?, ?)', 'st1', tenantId(), user.id, 'meta',
    encrypt(JSON.stringify([{ platform: 'facebook', external_id: 'PAGE_9', display_name: 'Real Page', access_token: 'PAGE_TOKEN' }])));
  connectOptions('st1', [0]);
  const acct = getAccountRaw(practice.id);
  assert.deepEqual([acct.mode, acct.publish_allowed], ['live', 0]);
});

test('Facebook calls carry the app-secret proof', () => {
  assert.equal(appSecretProof('TOKEN'), crypto.createHmac('sha256', 'meta-app-secret').update('TOKEN').digest('hex'));
});

tenantTest('login limits are kept in the database, so a restart does not reset them', () => {
  for (let i = 0; i < 3; i++) auth.throttle('test:key', 3);
  assert.throws(() => auth.throttle('test:key', 3), /Too many attempts/);
  assert.equal(get('SELECT count FROM login_attempts WHERE key = ?', 'test:key').count, 4);
});
