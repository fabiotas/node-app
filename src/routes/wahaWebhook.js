const { createHmac, timingSafeEqual } = require('node:crypto');
const express = require('express');
const Receipt = require('../models/WahaReceipt');
const { reply } = require('../services/wahaAgendaAdapter');
const limits = require('../services/usageLimits');
const { listAreas } = require('../services/whatsappAgendaService');
const { isAudio, transcribe } = require('../services/wahaAudioTranscription');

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
    redirect: 'error',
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

async function claimReceipt(id) {
  try {
    await Receipt.create({ _id: id, expiresAt: new Date(Date.now() + dedupWindow) });
    return true;
  } catch (error) {
    if (error.code === 11000) return false;
    throw error;
  }
}

async function audioReply(payload, sender, session, id) {
  try {
    if (!(await listAreas(sender)).length) return null;
  } catch (error) {
    if (error.silent) return null;
    throw error;
  }
  if (!await claimReceipt(id)) return null;
  let transcript;
  try {
    await limits.audio(sender);
    await limits.modelAudio();
    transcript = await transcribe(payload, session, waha);
  } catch (error) {
    if (error.status === 429) return error.message;
    console.error('WAHA audio transcription failed:', error.name, error.message);
    return 'Não consegui transcrever o áudio. Envie um áudio curto ou escreva o pedido.';
  }
  return reply({ sender, id, text: transcript, audio: true });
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
      !/^[!-~]{1,235}$/.test(payload.id)) {
    return res.status(204).end();
  }

  const audio = isAudio(payload);
  if (!audio && (payload.hasMedia || typeof payload.body !== 'string' ||
      !payload.body.trim() || payload.body.length > 3000)) return res.status(204).end();

  const id = 'waha:' + payload.id;
  try {
    if (await Receipt.exists({ _id: id })) return res.status(204).end();
    const sender = await resolveSender(payload.from, WAHA_SESSION);
    if (!sender) return res.status(204).end();
    const result = audio
      ? await audioReply(payload, sender, WAHA_SESSION, id)
      : await reply({ sender, text: payload.body, id });
    if (!result || (!audio && !await claimReceipt(id))) return res.status(204).end();

    try {
      const target = { chatId: payload.from, session: WAHA_SESSION };
      const isImage = Buffer.isBuffer(result.image);
      const sent = isImage
        ? await waha('/api/sendImage', {
          ...target, file: { mimetype: 'image/jpeg', filename: 'disponibilidade-areahub.jpg', data: result.image.toString('base64') },
          caption: result.caption
        })
        : await waha('/api/sendText', { ...target, text: result });
      if (!sent.ok) {
        console.error('WAHA rejected reply:', sent.status);
        if (isImage && sent.status >= 400 && sent.status < 500) {
          await waha('/api/sendText', { ...target, text: 'O WhatsApp recusou o envio da imagem.\n' + result.caption });
        }
      }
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
