/* Import a Brewlog backup file (Settings → Export backup) into the server.
 *
 *   node import.mjs --email you@example.com backup.json [--owner <old-user-id>] [--dry-run]
 *
 * Built for moving off Supabase. A backup holds the exporting account's own
 * rows plus any shared rows it had cached from other members, each tagged
 * with its Supabase user id. The account's own id is kept (so photo paths and
 * ownership carry over unchanged) and tied to --email. By default the owner
 * is the user id with the most rows in the file; pass --owner to choose.
 * Rows owned by anyone else are skipped: they come in with that member's own
 * backup.
 *
 * Rows already on the server win if they are newer. Photos are written to
 * the images folder at the path each row expects.
 */
import fs from 'node:fs';
import path from 'node:path';
import { db, stamp } from './server.mjs';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : ''; };
const email = opt('--email').trim().toLowerCase();
let owner = opt('--owner').trim();
const dry = args.includes('--dry-run') && args.splice(args.indexOf('--dry-run'), 1);
const file = args[0];
if (!email || !file) {
  console.error('usage: node import.mjs --email you@example.com backup.json [--owner <id>] [--dry-run]');
  process.exit(2);
}

const IMG_DIR = path.join(process.env.DATA_DIR || '/data', 'images');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
if (data?.app !== 'brewlog') throw new Error('Not a Brewlog backup file');

const TABLES = ['beans', 'cafes', 'brews'];
const counts = new Map();
for (const t of TABLES) for (const r of data[t] || []) {
  if (r?.user_id) counts.set(r.user_id, (counts.get(r.user_id) || 0) + 1);
}
console.log('Rows per account in this file:');
for (const [id, n] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`  ${id}  ${n}`);
if (!owner) owner = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
if (!/^[0-9a-f-]{36}$/.test(owner)) throw new Error('Could not tell whose backup this is; pass --owner');
console.log(`Importing rows of ${owner} as ${email}${dry ? ' (dry run)' : ''}`);

/* ---- the account ---- */
const byEmail = db.prepare('select * from users where email = ?').get(email);
const byId = db.prepare('select * from users where id = ?').get(owner);
if (byId && byId.email !== email) throw new Error(`${owner} already belongs to ${byId.email}`);
if (byEmail && byEmail.id !== owner) {
  const has = db.prepare('select count(*) n from rows where user_id = ?').get(byEmail.id).n;
  if (has) throw new Error(`${email} already has ${has} rows under another id (${byEmail.id}); not merging automatically`);
}

/* The bucket-relative path inside an old image_url (path, or a full Supabase URL). */
function storagePath(src) {
  let s = String(src || '').split('?')[0].split('#')[0];
  const m = /\/storage\/v1\/object\/(?:public\/|sign\/|authenticated\/)?bag-images\//.exec(s);
  if (m) s = s.slice(m.index + m[0].length);
  else if (/^https?:\/\//i.test(s)) return '';
  try { s = decodeURIComponent(s); } catch {}
  return /^[0-9a-f-]{36}\/[A-Za-z0-9._-]+$/.test(s) ? s : '';
}

const blobs = new Map((data.blobs || []).map(b => [b.key, b]));
const v = Date.now().toString(36);
const put = db.prepare(`insert into rows (tbl, id, user_id, updated_at, data) values (?, ?, ?, ?, ?)
  on conflict (tbl, id) do update set user_id = excluded.user_id, updated_at = excluded.updated_at, data = excluded.data`);
const existing = db.prepare('select data from rows where tbl = ? and id = ?');
const files = [];
const result = { rows: 0, newer_on_server: 0, others: 0, photos: 0 };

db.exec('begin immediate');
try {
  if (!byId) {
    const now = stamp();
    if (byEmail) {
      db.prepare('update users set id = ? where email = ?').run(owner, email);
      db.prepare('update profiles set user_id = ? where user_id = ?').run(owner, byEmail.id);
    } else {
      db.prepare('insert into users (id, email, created_at) values (?, ?, ?)').run(owner, email, now);
    }
    const anyAdmin = db.prepare('select 1 from profiles where is_admin = 1').get();
    db.prepare(`insert or ignore into profiles (user_id, display_name, share_log, approved, is_admin, created_at, updated_at)
      values (?, '', 0, 1, ?, ?, ?)`).run(owner, anyAdmin ? 0 : 1, now, now);
  }

  for (const t of TABLES) {
    for (const raw of data[t] || []) {
      if (!raw?.id) continue;
      if (raw.user_id && raw.user_id !== owner) { result.others++; continue; }
      const row = Object.fromEntries(Object.entries(raw).filter(([k]) => !k.startsWith('_')));
      const cur = existing.get(t, row.id);
      if (cur && (JSON.parse(cur.data).updated_at || '') > new Date(row.updated_at || 0).toISOString()) {
        result.newer_on_server++; continue;
      }
      row.user_id = owner;

      const photo = (key, field, name) => {
        const b = blobs.get(key);
        const rel = storagePath(row[field]) || `${owner}/${name}`;
        if (b?.data) {
          files.push({ rel, buf: Buffer.from(b.data, 'base64') });
          row[field] = `${rel}?v=${v}`;
          result.photos++;
        } else if (row[field]) {
          row[field] = storagePath(row[field]) ? `${storagePath(row[field])}?v=${v}` : row[field];
        }
      };
      if (t === 'beans') photo(`bean:${row.id}:studio`, 'image_url', `${row.id}.jpg`);
      if (t === 'brews') {
        photo(`brew:${row.id}:thumb`, 'thumb_url', `brew-${row.id}-t.jpg`);
        photo(`brew:${row.id}:full`, 'image_url', `brew-${row.id}.jpg`);
      }

      const at = stamp();
      row.created_at = row.created_at || at;
      row.updated_at = at;
      put.run(t, row.id, owner, at, JSON.stringify(row));
      result.rows++;
    }
  }
  if (dry) throw Object.assign(new Error('dry run'), { dry: true });
  db.exec('commit');
} catch (err) {
  db.exec('rollback');
  if (!err.dry) throw err;
}

if (!dry) {
  for (const f of files) {
    const dest = path.join(IMG_DIR, f.rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, f.buf);
  }
}
console.log(result);
