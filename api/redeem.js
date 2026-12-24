import crypto from 'node:crypto';

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; }
  catch { return false; }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Only POST allowed.' });
  if (!sameOrigin(req)) return res.status(403).json({ error: 'Forbidden.' });

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  return res.status(410).json({ error: 'The BRAINSPARK99 promotional trial has ended. Pro access is currently unavailable.' });
  const code = typeof body?.code === 'string' ? body.code.trim().toUpperCase() : '';
  const expectedCode = process.env.PROMO_CODE;
  const secret = process.env.PROMO_TOKEN_SECRET;
  if (!expectedCode || !secret) return res.status(503).json({ error: 'Promo redemption is not configured on the server.' });
  if (!code || code.length > 40 || code !== expectedCode) {
    return res.status(400).json({ error: 'That promo code is invalid.' });
  }

  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({ type: 'promo', iat: now, exp: now + 7 * 24 * 60 * 60 })).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return res.status(200).json({ token: payload + '.' + signature, expiresAt: (now + 7 * 24 * 60 * 60) * 1000, durationDays: 7 });
};
