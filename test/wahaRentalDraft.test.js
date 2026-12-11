const test = require('node:test');
const assert = require('node:assert/strict');
const { datesIn, isRentalRequest } = require('../src/services/wahaRentalDraft');

const zone = 'America/Sao_Paulo';

test('reads the request from the screenshot as a two-day rental in the area timezone', () => {
  const request = 'desejo gravar uma reserva pro dia 19 e 20 deste mes';
  assert.equal(isRentalRequest(request), true);
  assert.deepEqual(datesIn(request, zone, new Date('2026-12-07T20:00Z')), ['2026-12-19', '2026-12-20']);
  assert.deepEqual(datesIn('dia 19 e 22 deste mes', zone, new Date('2026-12-07T20:00Z')), []);
  assert.deepEqual(datesIn('19/12 e 22/12', zone, new Date('2026-12-07T20:00Z')), []);
  assert.deepEqual(datesIn('19/12 a 22/12', zone, new Date('2026-12-07T20:00Z')), ['2026-12-19', '2026-12-22']);
  assert.deepEqual(datesIn('dia 1 do proximo mes', zone, new Date('2027-01-01T01:00Z')), ['2027-01-01', '2027-01-01']);
});

test('continues a rental with the area only and requires a typed confirmation', async t => {
  const agenda = require('../src/services/whatsappAgendaService');
  const limits = require('../src/services/usageLimits');
  const ai = require('../src/services/openaiAgendaInterpreter');
  const { reply } = require('../src/services/wahaAgendaAdapter');
  const areaId = '1234567890abcdef12345678';
  let draft;
  let pending;
  t.mock.method(agenda, 'listAreas', async () => [
    { id: areaId, name: 'Boa Vista', timeZone: zone },
    { id: '2345678901abcdef12345678', name: 'Chácara Azul', timeZone: zone }
  ]);
  t.mock.method(agenda, 'visitDraft', async () => draft);
  t.mock.method(agenda, 'updateVisitDraft', async (_, id, __, data) => (draft = { ...data, revision: id }));
  t.mock.method(agenda, 'pending', async () => pending);
  t.mock.method(ai, 'enabled', () => true);
  t.mock.method(ai, 'interpret', async () => ({ action: 'occupy', reason: 'locacao', areaCode: areaId.slice(-8) }));
  t.mock.method(limits, 'whatsapp', async () => {});
  t.mock.method(limits, 'modelText', async () => {});
  t.mock.method(agenda, 'availabilityContext', async () => null);
  t.mock.method(agenda, 'propose', async (_, id, proposal) => {
    assert.equal(proposal.areaId, areaId);
    assert.equal(proposal.draftRevision, id);
    assert.equal(proposal.reason, 'rental');
    assert.equal(proposal.name, 'Carlos');
    assert.equal(proposal.renterPhone, '+5519987654321');
    draft = null;
    pending = { ...proposal, renterName: proposal.name, id: areaId, areaName: 'Boa Vista' };
    return pending;
  });
  const confirm = t.mock.method(agenda, 'confirm', async () => pending);
  const send = (id, text, audio = false) => reply({ sender: '+5519999991234', id, text, audio });
  assert.match(await send('first', 'Quero registrar uma reserva de 19/12/2099 a 20/12/2099'), /Em qual área/);
  assert.match(await send('second', 'Boa Vista'), /nome/);
  assert.match(await send('name', 'Carlos'), /telefone ou WhatsApp/);
  assert.match(await send('missing', 'sem telefone'), /contato é obrigatório/);
  assert.match(await send('invalid', '12345678'), /com DDD/);
  assert.equal(agenda.propose.mock.callCount(), 0);
  const summary = await send('contact', 'Carlos 019 98765 4321');
  assert.match(summary, /19\/12\/2099 a 20\/12\/2099/);
  assert.match(summary, /\+5519987654321/);
  assert.match(await send('third', 'Confirmar'), /digite OK ou CONFIRMAR/i);
  assert.match(await send('fourth', 'CONFIRMAR ' + areaId, true), /digite OK ou CONFIRMAR/i);
  assert.equal(confirm.mock.callCount(), 0);
  assert.equal(await send('fifth', 'CONFIRMAR ' + areaId), 'Locação registrada na agenda do ÁreaHub.');
  assert.equal(confirm.mock.callCount(), 1);
});

test('extracts and normalizes spoken Brazilian numbers without forwarding them to the interpreter', () => {
  const { contactFrom } = require('../src/services/wahaVisitAdapter');
  const { requireRenterPhone } = require('../src/services/whatsappAgendaService');
  const examples = [
    'Carlos 019 98765 4321',
    'Carlos, (19) 98765-4321',
    'O telefone dele é zero um nove nove oito sete seis cinco quatro três dois um'
  ];
  for (const text of examples) {
    const contact = contactFrom(text);
    assert.equal(requireRenterPhone(contact.phone), '+5519987654321');
    assert.doesNotMatch(contact.text, /98765|zero um nove/);
  }
});