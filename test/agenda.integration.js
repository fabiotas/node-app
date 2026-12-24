const assert = require('node:assert/strict');
const test = require('node:test');
const { createHmac } = require('node:crypto');
const { readFileSync } = require('node:fs');
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('mongoose');

const uri = process.env.TEST_MONGODB_URI;
if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/areahub_regression\?replicaSet=rs0&directConnection=true$/.test(uri)) {
  throw new Error('TEST_MONGODB_URI must point to the disposable areahub_regression replica set on 127.0.0.1');
}

const day = '2032-12-19';
const tomorrow = '2032-12-20';
const WAHA = 'http://127.0.0.1:9';
const sender = '15550000001';
const secret = 'test-webhook-secret';
const paired = Boolean(process.env.TEST_TRANSPORT_DIR);

test('agenda regressions through the signed webhook and authenticated API', async t => {
  Object.assign(process.env, {
    JWT_SECRET: 'local-only-regression-suite-jwt-secret',
    WAHA_URL: WAHA, WAHA_HOOK_SECRET: secret, WAHA_SESSION: 'tests',
    WAHA_API_KEY: 'dummy', OPENAI_API_KEY: 'dummy',
    FRONTEND_URL: 'https://example.test'
  });
  await db.connect(uri, { serverSelectionTimeoutMS: 10000 });
  t.after(async () => { await db.connection.dropDatabase(); await db.disconnect(); });
  const User = require('../src/models/User');
  const Area = require('../src/models/Area');
  const Account = require('../src/models/WhatsAppAccount');
  const Action = require('../src/models/WhatsAppAction');
  const Visit = require('../src/models/Visit');
  const Occupancy = require('../src/models/Occupancy');
  const { csrf } = require('../src/services/browserSession');
  let base = 'http://127.0.0.1:4174';
  if (!paired) {
    const app = express();
    app.use('/internal/waha/webhook', require('../src/routes/wahaWebhook'));
    app.use(express.json());
    app.use('/api', csrf);
    app.use('/api/areas', require('../src/routes/areaRoutes'));
    app.use('/api/visits', require('../src/routes/visitRoutes'));
    app.use('/api/bookings', require('../src/routes/bookingRoutes'));
    const server = await new Promise(resolve => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    base = 'http://127.0.0.1:' + server.address().port;
  }
  await Promise.all(Object.values(db.models).map(model => model.init()));
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2032-12-01T15:00:00Z') });

  const owner = await User.create({ name: 'Owner A', email: 'a@example.test', password: 'synthetic-password', approvalStatus: 'approved' });
  const other = await User.create({ name: 'Owner B', email: 'b@example.test', password: 'synthetic-password', approvalStatus: 'approved' });
  const create = (user, name) => Area.create({ owner: user.id, name, address: 'Test address', description: 'Test description', pricePerDay: 100, approvalStatus: 'approved' });
  const area = await create(owner, 'Boa Vista');
  const foreign = await create(other, 'Other Area');
  await Account.create({ owner: owner.id, phone: '+' + sender, linkedByMessageId: 'link', verifiedAt: new Date() });

  const realFetch = global.fetch;
  const outgoing = [];
  if (!paired) t.mock.method(global, 'fetch', async (resource, options) => {
    const url = new URL(resource);
    if (url.origin === WAHA) {
      outgoing.push({ path: url.pathname, ...JSON.parse(options.body) });
      return Response.json({ id: 'mock-delivery' });
    }
    if (url.origin === 'https://api.openai.com') {
      const message = JSON.parse(JSON.parse(options.body).input).request;
      const intent = message.includes('visita')
        ? { action: 'visit-create', visitDay: day, startTime: '14:00' }
        : { action: 'occupy', reason: 'locacao', firstDay: day, lastDay: tomorrow };
      return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(intent) }] }] });
    }
    throw new Error('Unexpected external request');
  });
  function messages() {
    if (!paired) return outgoing;
    try {
      return readFileSync(process.env.TEST_TRANSPORT_DIR + '/outgoing.jsonl', 'utf8')
        .trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }
  const get = async (path, user) => {
    const headers = user ? { Authorization: 'Bearer ' + jwt.sign({ id: user.id }, process.env.JWT_SECRET) } : {};
    const result = await realFetch(base + '/api' + path, { headers });
    assert.equal(result.status, 200);
    return (await result.json()).data;
  };

  let sequence = 0;
  const deliver = async (text, number = sender, id = 'msg-' + sequence++) => {
    const body = JSON.stringify({ event: 'message', session: 'tests',
      payload: { id, from: number + '@c.us', fromMe: false, hasMedia: false, body: text } });
    const before = messages().length;
    const response = await realFetch(base + '/internal/waha/webhook', {
      method: 'POST', body, headers: { 'Content-Type': 'application/json',
        'X-Webhook-Hmac': createHmac('sha512', secret).update(body).digest('hex') }
    });
    assert.equal(response.status, 204);
    const after = messages();
    return after.length > before ? after.at(-1) : null;
  };
  const code = result => result.text.match(/CONFIRMAR ([a-f0-9]{24})/)[1];
  assert.equal(await deliver('ÁREAS', '15550000002'), null);
  assert.match((await deliver('FOTO ' + foreign.id.slice(-8) + ' ' + day)).text, /Qual área/);
  assert.match((await deliver('Quais datas estão livres?')).text, /Para qual dia ou mês/);
  assert.match((await deliver('Em dezembro de 2032')).text, /só os fins de semana ou todas as datas/);
  // A consulta e o agendamento são conversas independentes neste banco descartável.
  await require('../src/models/UsageLimit').deleteMany({ _id: /^wa-text:/ });
  assert.match((await deliver('Quero marcar 19/12/2032 às 14h')).text, /agendar uma visita ou uma reserva/);
  assert.match((await deliver('Visita')).text, /nome de quem vai visitar/);
  assert.match((await deliver('Paula')).text, /celular/);
  assert.match((await deliver('sem telefone')).text, /celular/);
  const visit = code(await deliver('(19) 98765-4321'));
  assert.match((await deliver('Confirmar')).text, new RegExp(visit));
  assert.equal(await Visit.countDocuments(), 0);
  assert.match((await deliver('CONFIRMAR ' + visit, sender, 'confirm-visit')).text, /Visita agendada/);
  assert.equal(await deliver('CONFIRMAR ' + visit, sender, 'confirm-visit'), null);
  assert.equal(await Visit.countDocuments(), 1);
  assert.equal((await get('/visits?from=' + day + '&to=' + day, owner)).length, 1);
  assert.equal((await get('/visits?from=' + day + '&to=' + day, other)).length, 0);

  assert.match((await deliver('Quero gravar uma reserva de 19/12/2032 a 20/12/2032')).text, /nome/);
  assert.match((await deliver('Cliente')).text, /telefone ou WhatsApp/);
  assert.match((await deliver('sem telefone')).text, /obrigatório/);
  assert.match((await deliver('Cliente 019 98765 4321')).text, /visita/i);
  assert.equal(await Occupancy.countDocuments(), 0);
  const rentalCommand = 'OCUPAR ' + area.id.slice(-8) + ' ' + tomorrow + ' locação 19 98765 4321';
  assert.match((await deliver(rentalCommand)).text, /nome/);
  const expired = code(await deliver('Cliente'));
  await Action.updateOne({ _id: expired }, { expiresAt: new Date(Date.now() - 1) });
  assert.match((await deliver('CONFIRMAR ' + expired)).text, /expirou/);
  assert.match((await deliver(rentalCommand)).text, /nome/);
  const rental = code(await deliver('Cliente'));
  assert.match((await deliver('CONFIRMAR ' + rental)).text, /Locação registrada/);
  assert.equal(await Occupancy.countDocuments(), 1);
  assert.match((await deliver('Quem reservou de 20 a 20/12/2032?')).text, /Cliente · 20\/12\/2032/);
  assert.match((await deliver('Quem reservou 21/12/2032?')).text, /Não encontrei reservas/);
  const monthLookup = await deliver('Me mostre os nomes das pessoas que reservaram em dezembro 2032');
  assert.match(monthLookup.text, /01\/12\/2032 a 31\/12\/2032/);
  assert.match(monthLookup.text, /Cliente · 20\/12\/2032/);
  assert.equal((await deliver('Quais são as locações de dezembro de 2032?')).text, monthLookup.text);
  assert.match((await deliver('Mostre minha agenda de dezembro de 2032')).text, /fins de semana/);
  assert.match((await deliver('Todas')).text, /Datas livres/);
  assert.equal((await deliver('E as reservas?')).text, monthLookup.text);
  assert.equal((await deliver('Quais datas estão alugadas?')).text, monthLookup.text);
  assert.equal((await deliver('No mês de dezembro')).text, monthLookup.text);
  const [calendarRental] = await get('/bookings/owner/calendar-rentals', owner);
  assert.equal(calendarRental.areaId, area.id);
  assert.equal(calendarRental.renterPhone, '+5519987654321');
  assert.ok(Number.isFinite(Date.parse(calendarRental.createdAt)));
  assert.deepEqual(await get('/bookings/owner/calendar-rentals', other), []);
  const publicDate = await get('/areas/' + area.id + '/availability?firstDay=' + tomorrow + '&lastDay=' + tomorrow);
  assert.equal(publicDate.available, false);
  assert.equal(publicDate.renterPhone, undefined);
  const free = await deliver('FOTO ' + area.id.slice(-8) + ' ' + day);
  assert.equal(free?.path, '/api/sendImage');
  assert.equal(Buffer.from(free.file.data, 'base64').readUInt16BE(0), 0xffd8);
  assert.match((await deliver('FOTO ' + area.id.slice(-8) + ' ' + tomorrow)).text, /ocupação/);

  await Area.create({
    owner: other.id, name: 'Boa Vista pendente', description: 'Boa Vista', address: 'Endereço',
    pricePerDay: 100, approvalStatus: 'pending'
  });
  assert.deepEqual((await get('/areas?search=Boa%20Vista')).map(item => item._id), [area.id]);
  assert.deepEqual(await get('/areas?search=' + encodeURIComponent('.*')), []);
  assert.equal((await realFetch(base + '/api/areas?limit=999')).status, 400);

  const Guest = require('../src/models/Guest');
  const Booking = require('../src/models/Booking');
  const legacy = await Guest.create({ name: 'Hóspede anterior', phone: '+5519987654321' });
  const old = await Booking.create({
    area: area.id, guest: legacy.id, guestModel: 'Guest', checkIn: '2032-12-23',
    checkOut: '2032-12-24', totalPrice: 100, guests: 1, status: 'confirmed'
  });
  assert.equal((await get('/bookings/' + old.id, owner)).guest, null);
  const external = async (user, property, name) => {
    const response = await realFetch(base + '/api/bookings/external', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + jwt.sign({ id: user.id }, process.env.JWT_SECRET),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        areaId: property.id, checkIn: '2032-12-26', checkOut: '2032-12-27', guests: 1,
        totalPrice: 100, guest: { name, phone: '+5519987654321', cpf: '11122233344' }
      })
    });
    const payload = await response.json();
    assert.equal(response.status, 201, payload.message);
    return payload.data;
  };
  const bookingA = await external(owner, area, 'Contato A');
  const bookingB = await external(other, foreign, 'Contato B');
  assert.notEqual(bookingA.guest._id, bookingB.guest._id);
  assert.equal((await get('/bookings/' + bookingA._id, owner)).guest.name, 'Contato A');
  assert.equal((await get('/bookings/' + bookingB._id, other)).guest.name, 'Contato B');
  await Booking.deleteMany({ _id: { $in: [old.id, bookingA._id, bookingB._id] } });
  await Guest.deleteMany({ _id: { $in: [legacy.id, bookingA.guest._id, bookingB.guest._id] } });

  if (paired) {
    assert.match(await (await realFetch(base)).text(), /\/assets\/[^"']+\.js/);
    const headers = { Authorization: 'Bearer ' + jwt.sign({ id: owner.id }, process.env.JWT_SECRET) };
    const form = new FormData();
    form.append('file', new Blob([Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64')], { type: 'image/gif' }), 'area.gif');
    const upload = await realFetch(base + '/api/upload?folder=areas', { method: 'POST', headers, body: form });
    assert.equal(upload.status, 201);
    const { url } = await upload.json();
    assert.equal((await realFetch(url)).status, 200);
    const update = await realFetch(base + '/api/areas/' + area.id, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ shareImage: url })
    });
    assert.equal(update.status, 200);
    assert.equal((await update.json()).data.shareImage, url);
    const html = await (await realFetch(base + '/areas/' + area.id)).text();
    assert.ok(html.includes('property="og:image" content="' + url + '"'));
    assert.match(html, /\/assets\/[^"']+\.js/);
    if (process.env.TEST_PLAYWRIGHT_PATH) {
      const { chromium } = require(process.env.TEST_PLAYWRIGHT_PATH);
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ extraHTTPHeaders: headers, baseURL: base });
        await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
        await page.clock.setFixedTime(new Date('2032-12-19T15:00:00Z'));
        await page.goto('/visitas');
        await page.getByText('Boa Vista · 14:00', { exact: false }).or(page.getByText('14:00–14:30', { exact: false })).first().waitFor();
        await page.goto('/bookings');
        await page.getByRole('button', { name: 'Reservas Recebidas (1)' }).click();
        await page.getByText('20/12/2032 · Dia inteiro', { exact: false }).waitFor();

        await page.setViewportSize({ width: 320, height: 568 });
        await page.goto('/');
        const homeNav = page.getByRole('navigation', { name: 'Navegação principal' });
        const bookingsLink = homeNav.getByRole('link', { name: 'Minhas Reservas' });
        await bookingsLink.waitFor();
        assert.ok(await bookingsLink.evaluate(element => element.getBoundingClientRect().right <= document.documentElement.clientWidth));

        await page.goto('/profile');
        await page.getByRole('heading', { name: 'Meu Perfil' }).waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
        await page.getByRole('button', { name: 'Abrir menu' }).click();
        const menu = page.getByRole('navigation', { name: 'Menu do proprietário' });
        const logout = menu.getByRole('button', { name: 'Sair' });
        await logout.scrollIntoViewIfNeeded();
        assert.ok(await logout.evaluate(element => element.getBoundingClientRect().bottom <= window.innerHeight));
      } finally {
        await browser.close();
      }
    }
  }
});
