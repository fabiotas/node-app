const { createHmac } = require('node:crypto');
const UsageLimit = require('../models/UsageLimit');

const minute = 60000;
const day = 24 * 60 * minute;

function capped(message, retryAfter) {
  return Object.assign(new Error(message), { status: 429, retryAfter });
}

function configured(name, fallback, maximum) {
  const raw = process.env[name];
  if (!raw || !/^\d+$/.test(raw)) return fallback;
  return Math.min(Number(raw), maximum);
}

async function consume(scope, identity, max, windowMs, alert = false, units = 1) {
  const now = Date.now();
  const bucket = Math.floor(now / windowMs);
  const reset = (bucket + 1) * windowMs;
  const retryAfter = Math.max(1, Math.ceil((reset - now) / 1000));
  if (max < units) throw capped('Limite temporário do assistente atingido. Tente mais tarde.', retryAfter);
  const hashed = createHmac('sha256', process.env.JWT_SECRET).update(String(identity)).digest('hex');
  const _id = scope + ':' + bucket + ':' + hashed;
  let updated;
  try {
    updated = await UsageLimit.findOneAndUpdate(
      { _id, count: { $lte: max - units } },
      { $inc: { count: units }, $setOnInsert: { expiresAt: new Date(reset + windowMs) } },
      { upsert: true, new: true, setDefaultsOnInsert: false }
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
    updated = await UsageLimit.findOneAndUpdate(
      { _id, count: { $lte: max - units } }, { $inc: { count: units } }, { new: true }
    );
  }
  if (!updated) throw capped('Limite temporário atingido. Tente mais tarde.', retryAfter);
  const warning = Math.ceil(max * 0.8);
  if (alert && updated.count >= warning && updated.count - units < warning) {
    console.warn(JSON.stringify({ event: 'ai_quota_warning', scope, count: updated.count, limit: max }));
  }
}

const login = async req => {
  await consume('login-ip', req.ip, 30, 15 * minute);
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : '';
  if (email) await consume('login-user', email, 8, 15 * minute);
};

const signup = req => consume('signup-ip', req.ip, 10, 60 * minute);
const challenge = req => consume('link-code', req.user.id, 5, 15 * minute);
const linking = phone => consume('link-attempt', phone, 8, 15 * minute);
const whatsapp = phone => consume('wa-text', phone, 30, 5 * minute);
const audio = phone => consume('wa-audio', phone, 5, 15 * minute);

function pilotBudget(units) {
  return consume('openai-budget-units', 'pilot', configured('OPENAI_DAILY_BUDGET_UNITS', 200, 20000), day, true, units);
}

async function modelText() {
  await consume('openai-text', 'pilot', configured('OPENAI_TEXT_DAILY_LIMIT', 100, 10000), day, true);
  await pilotBudget(1);
}

async function modelAudio() {
  await consume('openai-audio', 'pilot', configured('OPENAI_AUDIO_DAILY_LIMIT', 20, 2000), day, true);
  await pilotBudget(5);
}

function middleware(limit) {
  return async (req, res, next) => {
    try {
      await limit(req);
      next();
    } catch (error) {
      if (error.status !== 429) return next(error);
      res.set('Retry-After', String(error.retryAfter));
      res.status(429).json({ success: false, message: error.message });
    }
  };
}

module.exports = { login, signup, challenge, linking, whatsapp, audio, modelText, modelAudio, middleware };
