const { timingSafeEqual } = require('node:crypto');
const router = require('express').Router();
const whatsapp = require('../controllers/whatsappController');

router.use((req, res, next) => {
  const token = process.env.WHATSAPP_SERVICE_TOKEN;
  if (!token || token.length < 32) return res.sendStatus(404);
  const expected = Buffer.from('Bearer ' + token);
  const received = Buffer.from(req.get('Authorization') || '');
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return res.sendStatus(401);
  if (!req.is('application/json') || !req.body || Array.isArray(req.body)) return res.sendStatus(400);
  next();
});

router.post('/link', whatsapp.link);
router.post('/areas', whatsapp.listAreas);
router.post('/availability', whatsapp.availability);
router.post('/occupancies', whatsapp.listOccupancies);
router.post('/pending', whatsapp.pending);
router.post('/propose', whatsapp.propose);
router.post('/confirm', whatsapp.confirm);

module.exports = router;
