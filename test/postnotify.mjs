/* Devices that opt in hear about new posts, once per post, worded like the feed. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-posts-'));
process.env.DATA_DIR = dir;
process.env.BREWLOG_DEV_IDENTITY = '1';
process.env.BREWLOG_POST_NOTIFY_MS = '-1';   // no timers: the test calls notifyPost itself
process.env.BREWLOG_POST_GATHER_MS = '0';    // and sends at once unless a test asks to gather
const { db, server, notifyPost, flushPosts, pushLog, resetPostQuiet } = await import('../server/server.mjs');

let base;
const as = (email) => async (method, p, body) => {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'x-dev-email': email },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : null };
};
const norm = as('norm@example.com'), micah = as('micah@example.com'), quiet = as('quiet@example.com');
let N, M, Q;
const subFor = (tag) => {
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  return { endpoint: `https://push.example.com/${tag}`, keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
};
const fetchImpl = async () => ({ status: 201 });
const sentTo = async (table, id, keepQuiet) => { if (!keepQuiet) resetPostQuiet(); pushLog.length = 0; await notifyPost(table, id, { fetchImpl }); return pushLog.filter(x => x.subs).map(x => x.to); };

before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  N = (await norm('GET', '/auth/v1/user')).body.id;
  M = (await micah('GET', '/auth/v1/user')).body.id;
  Q = (await quiet('GET', '/auth/v1/user')).body.id;
  db.prepare(`update profiles set share_log = 1, approved = 1, display_name = 'Norm' where user_id = ?`).run(N);
  db.prepare(`update profiles set share_log = 1, approved = 1, display_name = 'Micah' where user_id = ?`).run(M);
  db.prepare(`update profiles set share_log = 0, approved = 1, display_name = 'Quiet' where user_id = ?`).run(Q);
});
after(() => { server.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('opting in per device, and the wording of each kind of post', async () => {
  const mSub = subFor('micah'), qSub = subFor('quiet');
  let r = await micah('POST', '/functions/v1/push/subscribe', { sub: mSub });
  assert.equal(r.body.posts, false, 'off unless asked for');
  await norm('POST', '/rest/v1/beans', [{ id: 'b1', name: 'Kenya AA', roaster: 'Ray' }]);
  assert.deepEqual(await sentTo('beans', 'b1'), [], 'not opted in: nothing');

  r = await micah('POST', '/functions/v1/push/subscribe', { sub: mSub, posts: true });
  assert.equal(r.body.posts, true);
  assert.equal((await micah('POST', '/functions/v1/push/subscribe', { sub: mSub })).body.posts, true, 'a plain re-subscribe keeps the choice');
  await quiet('POST', '/functions/v1/push/subscribe', { sub: qSub, posts: true });

  assert.deepEqual((await sentTo('beans', 'b1')).sort(), [M, Q].sort());
  assert.equal(pushLog.find(x => x.to === M).data.body, 'Norm opened a new bag of Kenya AA');
  assert.equal(pushLog.find(x => x.to === M).data.url, '#/post/bean%3Ab1');

  await quiet('POST', '/rest/v1/beans', [{ id: 'bq', name: 'Secret', roaster: 'X' }]);
  assert.deepEqual(await sentTo('beans', 'bq'), [], 'Quiet doesn’t share, and never hears about their own post');

  await norm('POST', '/rest/v1/cafes', [{ id: 'c1', name: 'Ray’s' }, { id: 'c2', name: 'Later Place' }]);
  await norm('POST', '/rest/v1/visits', [{ id: 'v1', cafe_id: 'c1', verdict: 'up' }]);
  assert.equal((await sentTo('visits', 'v1')).length, 2);
  assert.equal(pushLog[0].data.body, 'Norm went to Ray’s');
  assert.deepEqual(await sentTo('cafes', 'c1'), [], 'a café with a visit is the visit’s post');
  await sentTo('cafes', 'c2');
  assert.equal(pushLog[0].data.body, 'Norm wants to go to Later Place');

  const t = (h) => new Date(Date.now() - h * 3600e3).toISOString();
  const photo = { image_url: 'brews/x.jpg', thumb_url: 'brews/x-t.jpg' };
  await norm('POST', '/rest/v1/brews', [
    { id: 'r1', bean_id: 'b1', method: 'Espresso', created_at: t(2) },
    { id: 'r2', bean_id: 'b1', method: 'Espresso', created_at: t(1.5), verdict: 'up' },
    { id: 'r3', bean_id: 'b1', method: 'V60', created_at: t(40), verdict: 'up', ...photo }]);
  assert.deepEqual(await sentTo('brews', 'r1'), [], 'no photo, no thumb: no news');
  assert.deepEqual(await sentTo('brews', 'r2'), [], 'a thumb but no photo: no news');
  await norm('POST', '/rest/v1/brews', [{ id: 'r1', ...photo }]);
  assert.deepEqual(await sentTo('brews', 'r1'), [], 'a photo but no thumb: no news');
  await norm('POST', '/rest/v1/brews', [{ id: 'r1', verdict: 'neutral' }]);
  assert.deepEqual((await sentTo('brews', 'r1')).sort(), [M, Q].sort(), 'photo and thumb: news, once it has both');
  assert.equal(pushLog[0].data.body, 'Norm pulled a shot of Kenya AA');
  assert.equal(pushLog[0].data.url, '#/post/brews%3Ar1');
  await norm('POST', '/rest/v1/brews', [{ id: 'r2', ...photo }]);
  assert.deepEqual(await sentTo('brews', 'r2'), [], 'a second shot in the same post: already news');
  assert.deepEqual(await sentTo('brews', 'r1'), [], 'and never twice');
  assert.deepEqual(await sentTo('brews', 'r3'), [], 'an old brew arriving late is not news');

  // any post: once every 6 hours per poster; a brew: once a day
  await norm('POST', '/rest/v1/beans', [{ id: 'b3', name: 'Colombia', roaster: 'Ray' }, { id: 'b4', name: 'Brazil', roaster: 'Ray' }]);
  assert.equal((await sentTo('beans', 'b3')).length, 2);
  assert.deepEqual(await sentTo('beans', 'b4', true), [], 'too soon after the last one: held');
  pushLog.length = 0;
  assert.equal(await notifyPost('beans', 'b4', { fetchImpl, now: Date.now() + 5.9 * 3600e3 }), 0, 'still within 6 hours');
  assert.ok(await flushPosts({ fetchImpl, now: Date.now() + 6.1 * 3600e3 }) > 0, 'the held post goes out 6 hours on');
  assert.equal(pushLog.find(x => x.to === M).data.body, 'Norm opened a new bag of Brazil');

  resetPostQuiet();
  await norm('POST', '/rest/v1/brews', [
    { id: 'r7', bean_id: 'b3', method: 'Espresso', created_at: t(0.1), verdict: 'up', ...photo },
    { id: 'r8', bean_id: 'b4', method: 'Espresso', created_at: t(0.1), verdict: 'up', ...photo }]);
  assert.ok(await notifyPost('brews', 'r7', { fetchImpl }) > 0);
  assert.equal(await notifyPost('brews', 'r8', { fetchImpl, now: Date.now() + 7 * 3600e3 }), 0, 'a second brew the same day: quiet, even after 6 hours');
  await norm('POST', '/rest/v1/beans', [{ id: 'b5', name: 'Ethiopia', roaster: 'Ray' }]);
  assert.ok(await notifyPost('beans', 'b5', { fetchImpl, now: Date.now() + 7 * 3600e3 }) > 0, 'other posts only wait 6 hours');

  await micah('POST', '/functions/v1/push/subscribe', { sub: mSub, posts: false });
  await norm('POST', '/rest/v1/beans', [{ id: 'b2', name: 'Peru', roaster: 'Ray' }]);
  assert.deepEqual(await sentTo('beans', 'b2'), [Q], 'turned off again');
});

test('a burst is one push headlined by the best post; later posts are held, not dropped', async () => {
  await micah('POST', '/functions/v1/push/subscribe', { sub: subFor('micah-2'), posts: true });
  resetPostQuiet();
  const t0 = Date.now(), G = { fetchImpl, gather: 10 * 60e3 };
  await norm('POST', '/rest/v1/cafes', [{ id: 'dg-w', name: 'Someday Café' }, { id: 'dg-c', name: 'Ray’s Annex' }]);
  await norm('POST', '/rest/v1/beans', [{ id: 'dg-b', name: 'Guji', roaster: 'Ray' }, { id: 'dg-b2', name: 'Huila', roaster: 'Ray' },
    { id: 'dg-b3', name: 'Gone Soon', roaster: 'Ray' }]);
  pushLog.length = 0;
  assert.equal(await notifyPost('cafes', 'dg-w', { ...G, now: t0 }), 0, 'gathering');
  await norm('POST', '/rest/v1/visits', [{ id: 'dg-v', cafe_id: 'dg-c', verdict: 'up' }]);
  assert.equal(await notifyPost('visits', 'dg-v', { ...G, now: t0 + 60e3 }), 0);
  assert.equal(await notifyPost('beans', 'dg-b', { ...G, now: t0 + 120e3 }), 0);
  assert.equal(await notifyPost('beans', 'dg-b', { ...G, now: t0 + 130e3 }), 0, 'the same post twice counts once');
  assert.equal(await flushPosts({ fetchImpl, now: t0 + 9 * 60e3 }), 0, 'not yet');
  await flushPosts({ fetchImpl, now: t0 + 10 * 60e3 });
  const toM = pushLog.filter(x => x.to === M);
  assert.equal(toM.length, 1, 'one push');
  assert.equal(toM[0].data.body, 'Norm opened a new bag of Guji and 2 more', 'a new bag or visit beats a want-to-go; the latest wins a tie');
  assert.equal(toM[0].data.url, '#/post/bean%3Adg-b');

  pushLog.length = 0;
  await notifyPost('beans', 'dg-b2', { ...G, now: t0 + 3600e3 });
  await notifyPost('beans', 'dg-b3', { ...G, now: t0 + 2 * 3600e3 });
  await norm('POST', '/rest/v1/beans', [{ id: 'dg-b3', deleted: true }]);
  assert.equal(await flushPosts({ fetchImpl, now: t0 + 6 * 3600e3 }), 0, 'held until 6 hours after the last push');
  await flushPosts({ fetchImpl, now: t0 + 6.2 * 3600e3 });
  assert.equal(pushLog.find(x => x.to === M).data.body, 'Norm opened a new bag of Huila', 'a deleted post drops out');

  resetPostQuiet();
  pushLog.length = 0;
  await norm('POST', '/rest/v1/cafes', [{ id: 'dg-w2', name: 'Maybe Place' }]);
  await notifyPost('cafes', 'dg-w2', { fetchImpl });
  assert.equal(pushLog.find(x => x.to === M).data.body, 'Norm wants to go to Maybe Place', 'a want-to-go alone still headlines');

  resetPostQuiet();
  pushLog.length = 0;
  await norm('POST', '/rest/v1/cafes', [{ id: 'dg-w3', name: 'Soon Visited' }]);
  await notifyPost('cafes', 'dg-w3', { ...G, now: t0 });
  await norm('POST', '/rest/v1/visits', [{ id: 'dg-v3', cafe_id: 'dg-w3', verdict: 'up' }]);
  await notifyPost('visits', 'dg-v3', { ...G, now: t0 + 60e3 });
  await flushPosts({ fetchImpl, now: t0 + 20 * 60e3 });
  assert.equal(pushLog.find(x => x.to === M).data.body, 'Norm went to Soon Visited', 'a want-to-go visited meanwhile is the visit’s news');
});

test('found by trying to break it: deleted posts, push addresses, huge rows', async () => {
  await norm('POST', '/rest/v1/beans', [{ id: 'gone1', name: 'Gone', roaster: 'R' }]);
  await norm('POST', '/rest/v1/beans', [{ id: 'gone1', deleted: true }]);
  assert.equal((await micah('POST', '/rest/v1/comments', [{ id: 'gc1', card: 'bean:gone1', text: 'hi' }])).status, 400, 'no comment on a deleted post');
  assert.equal((await micah('POST', '/rest/v1/hearts', [{ id: 'gh1', card: 'bean:gone1' }])).status, 400, 'no heart on a deleted post');
  const keys = { p256dh: 'BAAA', auth: 'AAAA' };
  for (const endpoint of ['https://127.0.0.1:9/x', 'https://evil.example.org/x', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'nonsense']) {
    assert.equal((await micah('POST', '/functions/v1/push/subscribe', { sub: { endpoint, keys } })).status, 400, endpoint);
  }
  for (const endpoint of ['https://web.push.apple.com/abc', 'https://fcm.googleapis.com/fcm/send/abc', 'https://wns2-by3p.notify.windows.com/w/?token=x']) {
    assert.equal((await micah('POST', '/functions/v1/push/subscribe', { sub: { endpoint, keys } })).status, 200, endpoint);
  }
  assert.equal((await micah('POST', '/rest/v1/beans', [{ id: 'huge1', name: 'x'.repeat(300 * 1024) }])).status, 413, 'a 300 KB row is refused');
  assert.equal((await micah('POST', '/rest/v1/beans', [{ id: 'fine1', name: 'x'.repeat(20 * 1024) }])).status, 201, 'a 20 KB row is fine');
});
