const { agendaError } = require('./agendaService');

const publicArea = {
  active: true,
  $or: [{ approvalStatus: 'approved' }, { approvalStatus: { $exists: false } }]
};

function webImage(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function sharingChanges(input, current, images) {
  const { shareImage, shareImageIndex } = input;
  let index = shareImageIndex;
  if (index === undefined) {
    const previous = current?.images?.[current.shareImageIndex ?? 0];
    index = previous ? Math.max(0, images.indexOf(previous)) : 0;
  } else if (!Number.isInteger(index) || index < 0 || index >= Math.max(1, images.length)) {
    throw agendaError(400, 'Escolha uma foto válida da galeria para compartilhar.');
  }
  if (shareImage !== undefined && shareImage !== null && !webImage(shareImage)) {
    throw agendaError(400, 'Envie uma imagem de compartilhamento válida.');
  }
  return {
    shareImageIndex: index,
    ...(shareImage !== undefined ? { customShareImage: shareImage === null ? null : webImage(shareImage) } : {})
  };
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

function areaMetadata(area, canonical) {
  if (!area) return '<meta name="robots" content="noindex">';
  const image = webImage(area.shareImage);
  const tags = [
    '<link rel="canonical" href="' + escapeHtml(canonical) + '">',
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="ÁreaHub">',
    '<meta property="og:url" content="' + escapeHtml(canonical) + '">',
    '<meta property="og:title" content="' + escapeHtml(area.name) + '">',
    '<meta property="og:description" content="' + escapeHtml((area.description || '').trim().slice(0, 200)) + '">',
    '<meta name="twitter:card" content="' + (image ? 'summary_large_image' : 'summary') + '">'
  ];
  if (image) {
    tags.push('<meta property="og:image" content="' + escapeHtml(image) + '">',
      '<meta name="twitter:image" content="' + escapeHtml(image) + '">');
  }
  return tags.join('\n');
}

module.exports = { publicArea, sharingChanges, areaMetadata };
