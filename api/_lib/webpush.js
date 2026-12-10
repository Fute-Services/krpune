/**
 * Web Push with no library: VAPID (RFC 8292) and aes128gcm payload
 * encryption (RFC 8291 / RFC 8188), using only node:crypto.
 */
import { createECDH, createPrivateKey, createCipheriv, hkdfSync, randomBytes, sign } from 'node:crypto';

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const fromB64url = (s) => Buffer.from(String(s), 'base64url');

export function vapidKeys() {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject: process.env.VAPID_SUBJECT || 'mailto:alerts@example.com' };
}

/** A new VAPID key pair, both base64url. Used by scripts/team-keys.mjs. */
export function generateVapidKeys() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(ecdh.getPrivateKey()) };
}

function vapidHeader(endpoint, { publicKey, privateKey, subject }, now = Date.now()) {
  const pub = fromB64url(publicKey);
  const key = createPrivateKey({
    key: {
      kty: 'EC', crv: 'P-256',
      x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33, 65)), d: privateKey,
    },
    format: 'jwk',
  });
  const header = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64url(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 3600,
    sub: subject,
  }));
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64url(signature)}, k=${publicKey}`;
}

/** True when p256dh and auth have the shapes RFC 8291 requires. */
export function validSubscriptionKeys({ p256dh, auth } = {}) {
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return false;
  const pub = fromB64url(p256dh);
  if (pub.length !== 65 || pub[0] !== 4 || fromB64url(auth).length !== 16) return false;
  try {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    ecdh.computeSecret(pub); // throws if the point is not on the curve
    return true;
  } catch {
    return false;
  }
}

/** Encrypts one payload for one subscription. Returns the request body. */
export function encrypt(payload, { p256dh, auth }, { salt = randomBytes(16), ecdh } = {}) {
  const uaPublic = fromB64url(p256dh);
  const authSecret = fromB64url(auth);
  if (!ecdh) {
    ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
  }
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

  // One record: the payload, then the 0x02 "last record" delimiter.
  const plain = Buffer.concat([Buffer.from(payload), Buffer.from([2])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const sealed = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, sealed]);
}

/**
 * Sends one push. Returns { ok, gone, status }: gone means the browser has
 * dropped the subscription and it should be deleted.
 */
export async function sendPush(subscription, data, { urgency = 'normal', ttl = 24 * 3600 } = {}) {
  const keys = vapidKeys();
  if (!keys) return { ok: false, gone: false, status: 0, detail: 'VAPID keys not set' };
  let body;
  try {
    body = encrypt(JSON.stringify(data), subscription);
  } catch {
    // Keys that do not decode to a P-256 point will never work: drop the subscription.
    return { ok: false, gone: true, status: 0, detail: 'invalid subscription keys' };
  }
  try {
    const res = await fetch(subscription.endpoint, {
      method: 'POST',
      headers: {
        Authorization: vapidHeader(subscription.endpoint, keys),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(ttl),
        Urgency: urgency,
      },
      body,
      signal: AbortSignal.timeout(10000),
    });
    return { ok: res.ok, gone: res.status === 404 || res.status === 410, status: res.status, detail: res.ok ? '' : (await res.text()).slice(0, 200) };
  } catch (err) {
    return { ok: false, gone: false, status: 0, detail: err.name };
  }
}
