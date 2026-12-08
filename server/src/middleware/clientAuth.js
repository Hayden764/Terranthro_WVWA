/**
 * Client auth middleware — the shared login a client (OWB) uses for its portal.
 * Verifies the JWT in the httpOnly `client_token` cookie and attaches
 * req.clientAccount = { clientId } on success.
 *
 * Signed with PORTAL_JWT_SECRET; the 'client' scope keeps these tokens from
 * being accepted as winery portal sessions and vice versa.
 */
import jwt from 'jsonwebtoken';

const JWT_SECRET = () => {
  const secret = process.env.PORTAL_JWT_SECRET;
  if (!secret) throw new Error('PORTAL_JWT_SECRET env var is required');
  return secret;
};

export const CLIENT_COOKIE = 'client_token';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function signClientToken(clientId) {
  return jwt.sign({ sub: clientId, scope: 'client' }, JWT_SECRET(), { expiresIn: '7d' });
}

export function clientCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    // portal.terranthro.com and api.terranthro.com are same-site, so Lax works.
    sameSite: 'lax',
    maxAge: MAX_AGE_MS,
    path: '/',
  };
}

/**
 * Admin preview: a short-lived, read-only stand-in for a client session, so
 * Terranthro can see the portal exactly as the client does without its
 * password. Set by POST /api/admin/contracts/:id/preview; accepted for GET
 * requests only, so it can't change the client's password or anything else.
 */
export const CLIENT_PREVIEW_COOKIE = 'client_preview_token';
const PREVIEW_MAX_AGE_MS = 60 * 60 * 1000;

export function signClientPreviewToken(clientId, adminId) {
  return jwt.sign({ sub: clientId, admin: adminId, scope: 'client_preview' }, JWT_SECRET(), { expiresIn: '1h' });
}

export function clientPreviewCookieOptions() {
  return { ...clientCookieOptions(), maxAge: PREVIEW_MAX_AGE_MS };
}

function previewAccount(req) {
  const token = req.cookies?.[CLIENT_PREVIEW_COOKIE];
  if (!token) return null;
  try {
    const payload = jwt.verify(token, JWT_SECRET());
    return payload.scope === 'client_preview' ? { clientId: payload.sub, preview: true } : null;
  } catch {
    return null;
  }
}

export function requireClientAuth(req, res, next) {
  const preview = previewAccount(req);
  if (preview) {
    if (req.method !== 'GET') return res.status(403).json({ error: 'Preview is read-only' });
    req.clientAccount = preview;
    return next();
  }
  const token = req.cookies?.[CLIENT_COOKIE];
  if (!token) return res.status(401).json({ error: 'Not authenticated' });
  try {
    const payload = jwt.verify(token, JWT_SECRET());
    if (payload.scope !== 'client') {
      return res.status(403).json({ error: 'Invalid token scope' });
    }
    req.clientAccount = { clientId: payload.sub };
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}
