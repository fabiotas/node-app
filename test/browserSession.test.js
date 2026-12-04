const assert = require('node:assert/strict');
const test = require('node:test');

process.env.FRONTEND_URL = 'https://piloto.areahub.com.br';
const { csrf, getCookie } = require('../src/services/browserSession');

function invoke({ method = 'POST', path = '/areas', headers = {} }) {
  const req = { method, path, get: key => headers[key] };
  let status;
  let passed = false;
  const res = {
    status(value) { status = value; return res; },
    json() {}
  };
  csrf(req, res, () => { passed = true; });
  return { status, passed };
}

const cookie = '__Host-areahub_session=header.payload.signature';
const origin = 'https://piloto.areahub.com.br';
const trusted = { Cookie: cookie, Origin: origin, 'X-AreaHub-Request': '1' };

test('blocks ambient cookie writes without the expected browser origin and header', () => {
  assert.equal(invoke({ headers: { Cookie: cookie } }).status, 403);
  assert.equal(invoke({ headers: { ...trusted, Origin: 'https://areahub.com.br' } }).status, 403);
  assert.equal(invoke({ method: 'DELETE', headers: { Cookie: cookie, Origin: origin } }).status, 403);
  assert.equal(invoke({ headers: trusted }).passed, true);
  assert.equal(invoke({ method: 'GET', headers: { Cookie: cookie } }).passed, true);
});

test('protects login, registration and logout before a browser has a cookie', () => {
  for (const path of ['/auth/login/', '/auth/register', '/auth/logout']) {
    assert.equal(invoke({ path }).status, 403);
    assert.equal(invoke({ path, headers: { Origin: origin, 'X-AreaHub-Request': '1' } }).passed, true);
  }
});

test('reads only the configured session cookie', () => {
  const req = { get: () => 'legacy=ignore; ' + cookie + '; another=value' };
  assert.equal(getCookie(req), 'header.payload.signature');
  assert.equal(getCookie({ get: () => '__Host-areahub_session=malformed%20value' }), undefined);
});
