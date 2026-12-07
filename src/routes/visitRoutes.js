const router = require('express').Router();
const { protect } = require('../middlewares/auth');
const { withAreaLock } = require('../services/agendaService');
const visits = require('../services/visitService');

router.use(protect);

function endpoint(run, status = 200) {
  return async (req, res) => {
    try {
      const data = await run(req);
      res.status(status).json({ success: true, data });
    } catch (error) {
      if (!error.status) console.error('Falha na agenda de visitas:', error.name);
      res.status(error.status || 500).json({
        success: false, message: error.status ? error.message : 'Não foi possível acessar a agenda de visitas.'
      });
    }
  };
}

function mutate(operation) {
  return req => withAreaLock(visits.requireId(req.params.areaId), req.user._id, (area, session) =>
    visits.apply(area, operation, { ...req.body, visitId: req.params.visitId }, session));
}

router.get('/', endpoint(req => visits.list(req.user._id, { areaId: req.query.areaId, from: req.query.from, to: req.query.to })));
router.post('/:areaId', endpoint(mutate('visit-create'), 201));
router.patch('/:areaId/:visitId/reschedule', endpoint(mutate('visit-reschedule')));
router.patch('/:areaId/:visitId/cancel', endpoint(mutate('visit-cancel')));

module.exports = router;
