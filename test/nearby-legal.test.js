const test = require('node:test');
const assert = require('node:assert/strict');
const { validationResult } = require('express-validator');
const User = require('../src/models/User');
const auth = require('../src/controllers/authController');
const email = require('../src/services/emailService');
const jwt = require('jsonwebtoken');
const { currentTermsVersion } = require('../src/services/legalTerms');
const { updateAreaValidation } = require('../src/middlewares/validators');

const account = { name: 'Pessoa de teste', email: 'qa@example.test', password: 'Teste#123' };

function response() {
  return {
    set() { return this; },
    cookie() {},
    status(code) { this.code = code; return this; },
    json(data) { this.data = data; return this; }
  };
}

test('cadastro rejeita aceite ausente, implícito ou de outra versão', async t => {
  const create = t.mock.method(User, 'create');
  for (const extra of [{}, { acceptedTerms: 'true', termsVersion: currentTermsVersion }, { acceptedTerms: true, termsVersion: 'anterior' }]) {
    const res = response();
    await auth.register({ body: { ...account, ...extra } }, res);
    assert.equal(res.code, 400);
    assert.match(res.data.message, /Termos de Uso/);
  }
  assert.equal(create.mock.callCount(), 0);
});

test('cadastro guarda versão e horário do aceite gerado pelo servidor', async t => {
  t.mock.method(email, 'validateEmail', async () => ({ valid: true }));
  t.mock.method(email, 'sendWelcomeEmail', async () => ({ success: true }));
  t.mock.method(User, 'findOne', async () => null);
  t.mock.method(jwt, 'sign', () => 'test-session');
  t.mock.method(jwt, 'decode', () => ({ exp: Date.now() / 1000 + 60 }));
  const create = t.mock.method(User, 'create', async () => ({
    email: account.email, toPublicJSON: () => ({ email: account.email })
  }));

  const res = response();
  await auth.register({ body: { ...account, acceptedTerms: true, termsVersion: currentTermsVersion, acceptedAt: '2000-01-01' } }, res);
  assert.equal(res.code, 201);
  const acceptance = create.mock.calls[0].arguments[0].termsAcceptance;
  assert.equal(acceptance.version, currentTermsVersion);
  assert.ok(Math.abs(Date.now() - acceptance.acceptedAt.getTime()) < 10000);
  assert.equal(res.data.data.user.termsAcceptance, undefined);
});

test('coordenadas de uma área aceitam remoção e rejeitam pontos inválidos', async () => {
  for (const [coordinates, valid] of [
    [undefined, true], [null, true], [{ latitude: 0, longitude: 0 }, true],
    [{ latitude: -22.9, longitude: -47.06 }, true], [{ latitude: 90.001, longitude: 0 }, false],
    [{ latitude: '0', longitude: 0 }, false], [{ latitude: 0, longitude: -180.01 }, false],
    [{ latitude: 1 }, false], [[], false]
  ]) {
    const req = { body: { coordinates } };
    await Promise.all(updateAreaValidation.map(chain => chain.run(req)));
    assert.equal(!validationResult(req).array().some(error => error.path === 'coordinates'), valid);
  }
});

