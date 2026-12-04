const cookieName = process.env.NODE_ENV === 'development' ? 'areahub_session_dev' : '__Host-areahub_session';
const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV !== 'development',
  sameSite: 'lax',
  path: '/'
};

const origins = new Set(
  (process.env.FRONTEND_URL || '').split(',').map(value => value.trim()).filter(Boolean)
);
if (origins.has('https://areahub.com.br') || origins.has('https://www.areahub.com.br') || !origins.size) {
  origins.add('https://areahub.com.br');
  origins.add('https://www.areahub.com.br');
}
if (process.env.NODE_ENV === 'development') {
  for (const port of [3000, 3001, 5173, 5174]) origins.add('http://localhost:' + port);
}

function getCookie(req) {
  const match = (req.get('Cookie') || '').split(';').map(value => value.trim())
    .find(value => value.startsWith(cookieName + '='));
  const token = match?.slice(cookieName.length + 1);
  return token && /^[A-Za-z0-9_.-]+$/.test(token) ? token : undefined;
}

function writeCookie(res, token) {
  const claims = require('jsonwebtoken').decode(token);
  const maxAge = Math.max(0, claims.exp * 1000 - Date.now());
  res.set('Cache-Control', 'no-store').cookie(cookieName, token, { ...cookieOptions, maxAge });
}

function logout(_req, res) {
  res.set('Cache-Control', 'no-store').clearCookie(cookieName, cookieOptions).status(204).end();
}

function requireBrowserOrigin(req, res, next) {
  if (origins.has(req.get('Origin')) && req.get('X-AreaHub-Request') === '1') return next();
  return res.status(403).json({ success: false, message: 'Origem da solicitação não autorizada.' });
}

function csrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (['/auth/login', '/auth/register', '/auth/logout'].includes(req.path.replace(/\/$/, '').toLowerCase()) ||
      getCookie(req)) return requireBrowserOrigin(req, res, next);
  return next();
}

module.exports = { origins, getCookie, writeCookie, logout, csrf };
