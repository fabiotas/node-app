const { createHmac, timingSafeEqual } = require('node:crypto');
const express = require('express');
const Receipt = require('../models/WahaReceipt');
const { reply } = require('../services/wahaAgendaAdapter');

const router = express.Router();
const phoneChat = /^([1-9]\d{7,14})@c\.us$/;
const lidChat = /^\d{1,24}@lid$/;
const dedupWindow = 7 * 24 * 60 * 60 * 1000;

function validSignature(req) {
  const signature = req.get('X-Webhook-Hmac') || '';
  if (!Buffer.isBuffer(req.body) || !/^[0-9a-f]{128}$/i.test(signature)) return false;
  const expected = createHmac('sha512', process.env.WAHA_HOOK_SECRET).update(req.body).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

async function waha(path, body) {
  return fetch(new URL(path, process.env.WAHA_URL), {
    method: body ? 'POST' : 'GET',
    headers: { 'X-Api-Key': process.env.WAHA_API_KEY, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(6000)
  });
}

async function resolveSender(chatId, session) {
  const direct = phoneChat.exec(chatId);
  if (direct) return direct[1];
  if (!lidChat.test(chatId)) return null;
  const response = await waha('/api/' + encodeURIComponent(session) + '/lids/' + encodeURIComponent(chatId));
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('WAHA contact lookup failed');
  const contact = await response.json();
  return phoneChat.exec(contact.pn)?.[1] || null;
}

router.post('/', express.raw({ type: 'application/json', limit: '512kb' }), async (req, res) => {
  const { WAHA_HOOK_SECRET, WAHA_SESSION, WAHA_URL, WAHA_API_KEY } = process.env;
  if (!WAHA_HOOK_SECRET || !WAHA_SESSION || !WAHA_URL || !WAHA_API_KEY) return res.sendStatus(404);
  if (!validSignature(req)) return res.sendStatus(401);
  let event;
  try {
    event = JSON.parse(req.body);
  } catch {
    return res.sendStatus(400);
  }
  const payload = event?.payload;
  if (event?.event !== 'message' || event.session !== WAHA_SESSION || payload?.fromMe !== false ||
      typeof payload.from !== 'string' || typeof payload.id !== 'string' ||
      !/^[!-~]{1,235}$/.test(payload.id) || typeof payload.body !== 'string' ||
      !payload.body.trim() || payload.body.length > 3000 || payload.hasMedia) {
    return res.status(204).end();
  }

  const id = 'waha:' + payload.id;
  try {
    if (await Receipt.exists({ _id: id })) return res.status(204).end();
    const sender = await resolveSender(payload.from, WAHA_SESSION);
    if (!sender) return res.status(204).end();
    const text = await reply({ sender, text: payload.body, id });
    if (!text) return res.status(204).end();

    try {
      await Receipt.create({ _id: id, expiresAt: new Date(Date.now() + dedupWindow) });
    } catch (error) {
      if (error.code === 11000) return res.status(204).end();
      throw error;
    }

    try {
      const sent = await waha('/api/sendText', {
        chatId: payload.from, session: WAHA_SESSION, text
      });
      if (!sent.ok) console.error('WAHA rejected reply:', sent.status);
    } catch (error) {
      // A timeout does not establish whether WAHA sent the message. Avoid duplicate replies.
      console.error('WAHA reply outcome unknown:', error.name);
    }
    return res.status(204).end();
  } catch (error) {
    console.error('WAHA webhook processing failed:', error.name);
    return res.sendStatus(503);
  }
});

module.exports = router;
