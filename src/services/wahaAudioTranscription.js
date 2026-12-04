const mimeExtensions = {
  'audio/ogg': 'ogg',
  'audio/opus': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac'
};

const MAX_AUDIO_BYTES = 8 * 1024 * 1024;

function mediaType(media) {
  return typeof media?.mimetype === 'string' ? media.mimetype.split(';')[0].trim().toLowerCase() : '';
}

function isAudio(payload) {
  return payload.hasMedia === true &&
    (mediaType(payload.media).startsWith('audio/') || ['ptt', 'audio'].includes(payload._data?.type));
}

async function readAudio(response) {
  if (!response.ok || !response.body) throw new Error('WAHA audio download failed');
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    if (Number(response.headers.get('content-length')) > MAX_AUDIO_BYTES) throw new Error('Audio exceeds size limit');
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_AUDIO_BYTES) throw new Error('Audio exceeds size limit');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!bytes) throw new Error('Empty audio file');
  return chunks;
}

async function transcribe(payload, session, waha) {
  if (!process.env.OPENAI_API_KEY) throw new Error('OpenAI transcription is not configured');
  let media = payload.media;
  if (!media?.url) {
    const messagePath = [session, 'chats', payload.from, 'messages', payload.id].map(encodeURIComponent).join('/');
    const response = await waha('/api/' + messagePath + '?downloadMedia=true&downloadMediaMimetypes=audio');
    if (!response.ok) throw new Error('WAHA audio lookup failed');
    media = (await response.json()).media;
  }
  const mime = mediaType(media);
  const extension = Object.hasOwn(mimeExtensions, mime) ? mimeExtensions[mime] : null;
  if (!extension || typeof media?.url !== 'string') throw new Error('Unsupported audio format');
  const { pathname } = new URL(media.url, process.env.WAHA_URL);
  if (!/^\/api\/files\/(?:[A-Za-z0-9_.%@-]+\/)*[A-Za-z0-9_.%@-]+$/.test(pathname) ||
      /%(?:2f|5c|2e|25)/i.test(pathname)) throw new Error('Invalid WAHA media path');

  // Use only the path from the webhook, keeping the destination on the configured WAHA host.
  const audio = await readAudio(await waha(pathname));
  const form = new FormData();
  form.append('model', process.env.OPENAI_TRANSCRIPTION_MODEL || 'gpt-transcribe');
  form.append('file', new Blob(audio, { type: mime }), 'voice.' + extension);
  const result = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
    body: form,
    signal: AbortSignal.timeout(18000)
  });
  if (!result.ok) throw new Error('OpenAI transcription failed (' + result.status + ')');
  const { text } = await result.json();
  if (typeof text !== 'string' || !text.trim() || text.length > 3000) throw new Error('Invalid audio transcript');
  return text.trim();
}

module.exports = { isAudio, transcribe };
