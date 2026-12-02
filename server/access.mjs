/* Cloudflare Access: who is making this request.
 *
 * brewlog.norm.network sits behind a Cloudflare Access application, so every
 * request that reaches us through the tunnel carries a signed JWT naming the
 * person who logged in. We verify it against the team's public keys and use
 * its email as the identity. No valid token, no identity — fail closed.
 */
import crypto from 'node:crypto';

const TEAM = (process.env.CF_ACCESS_TEAM_DOMAIN || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
const AUD = process.env.CF_ACCESS_AUD || '';
const ISSUER = 'https://' + TEAM;
const CERTS_URL = ISSUER + '/cdn-cgi/access/certs';

/* For local testing only: trust an X-Dev-Email header. Never set in production. */
const DEV = process.env.BREWLOG_DEV_IDENTITY === '1';

export const configured = Boolean(TEAM && AUD);

let keys = new Map();
let keysAt = 0;
async function loadKeys(force) {
  if (!force && keys.size && Date.now() - keysAt < 3600_000) return;
  if (force && Date.now() - keysAt < 60_000) return;
  keysAt = Date.now();
  const r = await fetch(CERTS_URL, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error('certs_http_' + r.status);
  const j = await r.json();
  const next = new Map();
  for (const k of j.keys || []) {
    if (k?.kid && k.kty === 'RSA') next.set(k.kid, crypto.createPublicKey({ key: k, format: 'jwk' }));
  }
  if (!next.size) throw new Error('certs_empty');
  keys = next;
}

const b64json = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

async function verify(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try { header = b64json(parts[0]); payload = b64json(parts[1]); } catch { return null; }
  if (header.alg !== 'RS256' || !header.kid) return null;
  await loadKeys(false);
  if (!keys.has(header.kid)) await loadKeys(true);
  const key = keys.get(header.kid);
  if (!key) return null;
  const ok = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), key,
    Buffer.from(parts[2], 'base64url'));
  if (!ok) return null;
  const now = Math.floor(Date.now() / 1000);
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(AUD) || payload.iss !== ISSUER) return null;
  if (typeof payload.exp !== 'number' || payload.exp < now - 30) return null;
  if (typeof payload.nbf === 'number' && payload.nbf > now + 30) return null;
  return payload;
}

function cookie(req, name) {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie || '');
  return m ? m[1] : '';
}

/** The signed-in email, lower-cased, or null. */
export async function identify(req) {
  if (DEV && req.headers['x-dev-email']) return String(req.headers['x-dev-email']).toLowerCase();
  if (!configured) return null;
  const token = req.headers['cf-access-jwt-assertion'] || cookie(req, 'CF_Authorization');
  if (!token) return null;
  try {
    const p = await verify(token);
    const email = p?.email ? String(p.email).trim().toLowerCase() : '';
    return email || null;
  } catch (err) {
    console.error('[access] could not verify token:', err.message);
    return null;
  }
}
