const test = require('node:test');
const assert = require('node:assert/strict');
const Area = require('../src/models/Area');
const { areaMetadata, sharingChanges } = require('../src/services/areaSharing');

test('keeps a selected gallery photo when the gallery changes', () => {
  assert.deepEqual(sharingChanges({}, { images: ['A', 'B', 'C'], shareImageIndex: 1 }, ['B', 'C']), { shareImageIndex: 0 });
  assert.deepEqual(sharingChanges({}, { images: ['A', 'B', 'C'], shareImageIndex: 1 }, ['A', 'C']), { shareImageIndex: 0 });
  assert.deepEqual(sharingChanges({}, { images: ['A', 'B', 'C'], shareImageIndex: 1 }, ['C', 'B']), { shareImageIndex: 1 });
  assert.throws(() => sharingChanges({ shareImageIndex: 1 }, null, []), { status: 400 });
  assert.throws(() => sharingChanges({ shareImageIndex: 0.5 }, null, ['A']), { status: 400 });
});

test('persists a custom image distinctly from the gallery and can clear it explicitly', () => {
  const gallery = 'https://example.com/galeria.jpg';
  const custom = 'https://example.com/exclusiva.png';
  const area = new Area({ images: [gallery], ...sharingChanges({ shareImage: custom }, null, [gallery]) });
  assert.equal(area.toJSON().shareImage, custom);
  assert.equal(area.toJSON().customShareImage, custom);
  Object.assign(area, sharingChanges({ shareImage: null }, area, area.images));
  assert.equal(area.toJSON().shareImage, gallery);
  assert.equal(area.toJSON().customShareImage, null);
  assert.throws(() => sharingChanges({ shareImage: 'javascript:alert(1)' }, null, []), { status: 400 });
});

test('produces escaped metadata and keeps private areas out of link previews', () => {
  const html = areaMetadata({
    name: 'Área <script>',
    description: '"Descrição" & mais',
    shareImage: 'https://example.com/foto.jpg?v=1&x=2'
  }, 'https://example.com/areas/abc');
  assert.match(html, /Área &lt;script&gt;/);
  assert.match(html, /&quot;Descrição&quot; &amp; mais/);
  assert.match(html, /og:image" content="https:\/\/example.com\/foto.jpg\?v=1&amp;x=2"/);
  assert.match(html, /twitter:image/);
  assert.doesNotMatch(areaMetadata(null, ''), /og:/);
  assert.doesNotMatch(areaMetadata({ name: 'Área', shareImage: 'data:text/html,test' }, ''), /og:image/);
});
