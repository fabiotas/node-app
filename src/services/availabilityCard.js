const { readFile } = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { UPLOAD_DIR } = require('../config/upload');
const { fullDate } = require('./weekendAvailability');

const width = 1080;
const height = 1350;
const escapeSvg = value => String(value).replace(/[\u0000-\u001f]/g, ' ').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
}[char]));

function photoPath(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    const match = url.pathname.match(/^\/uploads\/areas\/([a-f0-9-]{36}\.(?:jpe?g|png|webp|gif))$/i);
    const origins = [process.env.BASE_URL, ...(process.env.FRONTEND_URL || '').split(','), 'https://api.areahub.com.br']
      .filter(Boolean).map(origin => new URL(origin.trim()).origin);
    return origins.includes(url.origin) && match ? path.join(UPLOAD_DIR, 'areas', match[1]) : null;
  } catch {
    return null;
  }
}

async function backgroundFor(url) {
  const file = photoPath(url);
  if (!file) return null;
  try {
    return await sharp(await readFile(file), { limitInputPixels: 32_000_000 })
      .rotate().resize(width, height, { fit: 'cover' }).removeAlpha().toBuffer();
  } catch {
    return null;
  }
}

async function availabilityCard({ areaName, shareImage, firstDay, lastDay }) {
  const photo = await backgroundFor(shareImage);
  const label = firstDay === lastDay ? fullDate(firstDay) : fullDate(firstDay) + ' a ' + fullDate(lastDay);
  const name = areaName.trim();
  const lines = [];
  for (const word of name.split(/\s+/)) {
    const last = lines.at(-1);
    if (last && (last + ' ' + word).length <= 26) lines[lines.length - 1] += ' ' + word;
    else lines.push(word.slice(0, 26));
  }
  const display = lines.length <= 2 ? lines : [lines[0], lines[1].slice(0, 24) + '…'];
  const overlay = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">' +
    '<defs><linearGradient id="shade" x2="0" y2="1"><stop offset="0.35" stop-color="#062921" stop-opacity="0"/>' +
    '<stop offset="1" stop-color="#062921" stop-opacity=".97"/></linearGradient></defs>' +
    '<rect width="1080" height="1350" fill="url(#shade)"/>' +
    '<g font-family="DejaVu Sans" text-anchor="middle" fill="white">' +
    '<rect x="380" y="778" width="320" height="78" rx="38" fill="#00875e"/>' +
    '<text x="540" y="829" font-weight="bold" font-size="35">Disponível</text>' +
    '<text x="540" y="925" font-weight="bold" font-size="45">' + escapeSvg(label) + '</text>' +
    display.map((line, index) => '<text x="540" y="' + (1007 + index * 60) +
      '" font-weight="bold" font-size="52">' + escapeSvg(line) + '</text>').join('') +
    '<text x="540" y="1246" font-size="36" font-weight="bold">ÁreaHub</text></g></svg>'
  );
  return sharp(photo || { create: { width, height, channels: 3, background: '#12634e' } })
    .composite([{ input: overlay }]).jpeg({ quality: 83, mozjpeg: true }).toBuffer();
}

module.exports = { availabilityCard };
