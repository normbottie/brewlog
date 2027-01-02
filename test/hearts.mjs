/* Hearts and web push, against the real server module:
     docker run --rm -v "$PWD":/w -w /w node:24-alpine node --test test/hearts.mjs */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-hearts-'));
process.env.DATA_DIR = dir;
process.env.BREWLOG_DEV_IDENTITY = '1';
process.env.BREWLOG_HEART_GATHER_MS = '-1';   // no timers: the test sends with flushHearts
const { db, server, notifyHeart, flushHearts, pushLog } = await import('../server/server.mjs');
const { encrypt, vapidKeys } = await import('../server/push.mjs');

let base;
const as = (email) => async (method, p, body) => {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'x-dev-email': email },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : null };
};
const norm = as('norm@example.com'), micah = as('micah@example.com'), quiet = as('quiet@example.com');
let N, M, Q;

before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  N = (await norm('GET', '/auth/v1/user')).body.id;
  M = (await micah('GET', '/auth/v1/user')).body.id;
  Q = (await quiet('GET', '/auth/v1/user')).body.id;
  db.prepare(`update profiles set share_log = 1, display_name = 'Norm' where user_id = ?`).run(N);
  db.prepare(`update profiles set share_log = 1, display_name = 'Micah' where user_id = ?`).run(M);
  db.prepare(`update profiles set share_log = 0, display_name = 'Quiet' where user_id = ?`).run(Q);
  await norm('POST', '/rest/v1/beans', [{ id: 'bean-n', name: 'Jamaican Blue Mountain', roaster: 'Ray' }]);
  await quiet('POST', '/rest/v1/beans', [{ id: 'bean-q', name: 'Secret' }]);
});
after(() => { server.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('a heart takes its card_owner from the server, and the owner can read it', async () => {
  const r = await micah('POST', '/rest/v1/hearts', [{ id: 'h1', card: 'bean:bean-n', card_owner: M }]);
  assert.equal(r.status, 201);
  const mine = (await norm('GET', '/rest/v1/hearts')).body;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].card_owner, N);
  assert.equal(mine[0].user_id, M);
});

test('no hearts on cards you cannot see, or that do not exist', async () => {
  assert.equal((await micah('POST', '/rest/v1/hearts', [{ id: 'h2', card: 'bean:bean-q' }])).status, 403);
  assert.equal((await micah('POST', '/rest/v1/hearts', [{ id: 'h3', card: 'bean:nope' }])).status, 400);
  assert.equal((await micah('POST', '/rest/v1/hearts', [{ id: 'h4', card: 'evil' }])).status, 400);
});

test('nobody hearts as someone else, or moves a heart to another card', async () => {
  assert.equal((await micah('POST', '/rest/v1/hearts', [{ id: 'h5', card: 'bean:bean-n', user_id: N }])).status, 403);
  await norm('POST', '/rest/v1/hearts', [{ id: 'h6', card: 'bean:bean-n' }]);
  assert.equal((await micah('POST', '/rest/v1/hearts', [{ id: 'h6', deleted: true }])).status, 403);
  await quiet('POST', '/rest/v1/beans', [{ id: 'bean-q2', name: 'Also secret' }]);
  await micah('POST', '/rest/v1/hearts', [{ id: 'h1', card: 'bean:bean-q2' }]);
  const h = (await micah('GET', '/rest/v1/hearts')).body.find(x => x.id === 'h1');
  assert.equal(h.card, 'bean:bean-n');
});

test('a heart on a card you cannot see stays hidden from you', async () => {
  await norm('POST', '/rest/v1/hearts', [{ id: 'h8', card: 'bean:bean-q' }]);   // the admin sees every card
  assert.ok(!(await micah('GET', '/rest/v1/hearts')).body.some(x => x.id === 'h8'));
  assert.ok((await quiet('GET', '/rest/v1/hearts')).body.some(x => x.id === 'h8'), 'the card owner sees it');
});

test('a like notifies the post’s owner only the first time, on any device; own likes never', async () => {
  await norm('POST', '/rest/v1/beans', [{ id: 'bean-l', name: 'Liked once', roaster: 'Ray' }]);
  await flushHearts();   // likes from the tests before
  pushLog.length = 0;
  await micah('POST', '/rest/v1/hearts', [{ id: 'hl1', card: 'bean:bean-l' }]);
  await micah('POST', '/rest/v1/hearts', [{ id: 'hl1', deleted: true }]);
  await micah('POST', '/rest/v1/hearts', [{ id: 'hl1', deleted: false }]);       // liked again: quiet
  await micah('POST', '/rest/v1/hearts', [{ id: 'hl1', deleted: true }]);
  await micah('POST', '/rest/v1/hearts', [{ id: 'hl2', card: 'bean:bean-l' }]);  // again from another device: quiet
  await norm('POST', '/rest/v1/hearts', [{ id: 'hl3', card: 'bean:bean-l' }]);   // own post
  await flushHearts();
  assert.equal(pushLog.length, 1);
  assert.equal(pushLog[0].to, N);
  assert.match(pushLog[0].data.body, /^Micah ❤️ your new bag “Liked once”$/);
});

test('a run of likes is one push; a like taken back before it goes is dropped', async () => {
  await norm('POST', '/rest/v1/beans', [{ id: 'hg1', name: 'One', roaster: 'Ray' }, { id: 'hg2', name: 'Two', roaster: 'Ray' },
    { id: 'hg3', name: 'Three', roaster: 'Ray' }, { id: 'hg4', name: 'Four', roaster: 'Ray' }]);
  pushLog.length = 0;
  for (const n of [1, 2, 3, 4]) await micah('POST', '/rest/v1/hearts', [{ id: `hgh${n}`, card: `bean:hg${n}` }]);
  await micah('POST', '/rest/v1/hearts', [{ id: 'hgh4', deleted: true }]);
  await flushHearts();
  assert.equal(pushLog.length, 1);
  assert.equal(pushLog[0].data.body, 'Micah liked 3 of your posts');
  assert.equal(pushLog[0].data.url, '#/feed');
  pushLog.length = 0;
  await norm('POST', '/rest/v1/beans', [{ id: 'hg5', name: 'Five', roaster: 'Ray' }]);
  await micah('POST', '/rest/v1/hearts', [{ id: 'hgh5', card: 'bean:hg5' }]);
  await micah('POST', '/rest/v1/hearts', [{ id: 'hgh5', deleted: true }]);
  await flushHearts();
  assert.equal(pushLog.length, 0, 'liked and unliked: nothing');
});

test('comments: readable like hearts, text required and fixed once written, delete only', async () => {
  assert.equal((await micah('POST', '/rest/v1/comments', [{ id: 'c1', card: 'bean:bean-n', text: '   ' }])).status, 400);
  assert.equal((await micah('POST', '/rest/v1/comments', [{ id: 'c1', card: 'bean:bean-q', text: 'hi' }])).status, 403);
  assert.equal((await micah('POST', '/rest/v1/comments', [{ id: 'c1', card: 'bean:bean-n', text: '  Looks great  ' }])).status, 201);
  const c = (await norm('GET', '/rest/v1/comments')).body.find(x => x.id === 'c1');
  assert.equal(c.text, 'Looks great');
  assert.equal(c.card_owner, N);
  await micah('POST', '/rest/v1/comments', [{ id: 'c1', text: 'edited', card: 'bean:bean-q2' }]);
  const c2 = (await micah('GET', '/rest/v1/comments')).body.find(x => x.id === 'c1');
  assert.equal(c2.text, 'Looks great');
  assert.equal(c2.card, 'bean:bean-n');
  assert.equal((await quiet('POST', '/rest/v1/comments', [{ id: 'c1', deleted: true }])).status, 403);
  assert.equal((await micah('POST', '/rest/v1/comments', [{ id: 'c1', deleted: true }])).status, 201);
  assert.ok((await norm('GET', '/rest/v1/comments')).body.find(x => x.id === 'c1').deleted);
});

test('a comment notifies the owner and earlier commenters, never the author', async () => {
  await micah('POST', '/rest/v1/comments', [{ id: 'c2', card: 'bean:bean-n', text: 'Where did you get it?' }]);
  pushLog.length = 0;
  await norm('POST', '/rest/v1/comments', [{ id: 'c3', card: 'bean:bean-n', text: "Ray's" }]);
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(pushLog.map(x => x.to), [M]);
  assert.equal(pushLog[0].data.body, 'Norm on their new bag “Jamaican Blue Mountain”: “Ray\'s”');
  pushLog.length = 0;
  await micah('POST', '/rest/v1/comments', [{ id: 'c4', card: 'bean:bean-n', text: 'Thanks!' }]);
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(pushLog.map(x => x.to), [N]);
  assert.match(pushLog[0].data.body, /^Micah on your new bag/);
  assert.equal(pushLog[0].data.url, '#/post/bean%3Abean-n');
});

/* The browser's side of RFC 8291, to check what the server sends decrypts. */
function decrypt(body, uaKeys, auth) {
  const salt = body.subarray(0, 16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  const secret = uaKeys.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaKeys.getPublicKey(), asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', secret, auth, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const out = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(out[out.length - 1], 2);
  return out.subarray(0, -1).toString();
}

test('push: payload decrypts on the device side, VAPID JWT verifies, gone subscriptions are dropped', async () => {
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const auth = crypto.randomBytes(16);
  const sub = { endpoint: 'https://push.example.com/abc', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
  assert.equal(decrypt(encrypt('hello', sub), ua, auth), 'hello');

  assert.equal((await norm('POST', '/functions/v1/push/subscribe', { sub })).status, 200);
  const key = (await norm('GET', '/functions/v1/push/key')).body.key;
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url, init }); return { status: seen.length === 1 ? 201 : 410 }; };
  assert.equal(await notifyHeart(M, { card: 'bean:bean-n' }, { fetchImpl }), 1);
  const { init } = seen[0];
  assert.equal(init.headers['Content-Encoding'], 'aes128gcm');
  const payload = JSON.parse(decrypt(init.body, ua, auth));
  assert.equal(payload.url, '#/post/bean%3Abean-n');
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(init.headers.Authorization);
  assert.equal(k, key);
  const [h, b, s] = jwt.split('.');
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256',
    x: Buffer.from(key, 'base64url').subarray(1, 33).toString('base64url'),
    y: Buffer.from(key, 'base64url').subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${b}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(b, 'base64url')).aud, 'https://push.example.com');

  assert.equal(await notifyHeart(M, { card: 'bean:bean-n' }, { fetchImpl }), 0);   // 410
  assert.equal(db.prepare('select count(*) n from push_subs').get().n, 0);
  assert.equal(vapidKeys(db).publicKey, key, 'the VAPID key is kept');
});
