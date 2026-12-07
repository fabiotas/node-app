const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { availabilityCard } = require('../src/services/availabilityCard');

test('renders a JPEG card for a missing photo and safely handles special characters', async () => {
  const jpeg = await availabilityCard({
    areaName: 'Chácara do Sol < & >',
    shareImage: 'https://example.com/unavailable.jpg',
    firstDay: '2099-12-19',
    lastDay: '2099-12-20'
  });
  const image = await sharp(jpeg).metadata();
  assert.equal(image.format, 'jpeg');
  assert.equal(image.width, 1080);
  assert.equal(image.height, 1350);
  assert.ok(jpeg.length < 1024 * 1024);
});

test('routes an explicit card request only to an area the sender owns', async t => {
  const agenda = require('../src/services/whatsappAgendaService');
  const limits = require('../src/services/usageLimits');
  const { reply } = require('../src/services/wahaAgendaAdapter');
  const area = { id: '1234567890abcdef87654321', name: 'Boa Vista' };
  t.mock.method(agenda, 'listAreas', async () => [area]);
  t.mock.method(agenda, 'visitDraft', async () => null);
  t.mock.method(limits, 'whatsapp', async () => {});
  const share = t.mock.method(agenda, 'shareAvailability', async () => ({ image: Buffer.from('fake'), caption: 'legenda' }));
  const send = text => reply({ sender: '+5519999991234', id: 'test', text });
  const result = await send('FOTO 87654321 2099-12-19 2099-12-20');
  assert.equal(result.caption, 'legenda');
  assert.deepEqual(share.mock.calls[0].arguments, ['+5519999991234', area.id, '2099-12-19', '2099-12-20']);
  assert.match(await send('FOTO ffffffff 2099-12-19'), /Qual área/);
  assert.equal(share.mock.callCount(), 1);
});
