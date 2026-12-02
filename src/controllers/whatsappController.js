const whatsapp = require('../services/whatsappAgendaService');

function respond(handler, status = 200) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const data = await handler(req);
      res.status(status).json({ success: true, data });
    } catch (error) {
      if (!error.status) console.error('Falha na operação do WhatsApp:', error.name);
      res.status(error.status || 500).json({
        success: false,
        message: error.status ? error.message : 'Não foi possível concluir a operação. Tente novamente.'
      });
    }
  };
}

exports.profile = respond(req => whatsapp.profile(req.user._id));
exports.challenge = respond(req => whatsapp.createChallenge(req.user._id), 201);
exports.revoke = respond(async req => {
  await whatsapp.revoke(req.user._id);
  return { linked: false };
});

exports.link = respond(req => whatsapp.link(req.body.sender, req.body.messageId, req.body.code));
exports.listAreas = respond(req => whatsapp.listAreas(req.body.sender));
exports.availability = respond(req => {
  const { sender, areaId, firstDay, lastDay } = req.body;
  return whatsapp.availability(sender, areaId, firstDay, lastDay);
});
exports.listOccupancies = respond(req => {
  const { sender, areaId, firstDay, lastDay } = req.body;
  return whatsapp.listOccupancies(sender, areaId, firstDay, lastDay);
});
exports.pending = respond(req => whatsapp.pending(req.body.sender));
exports.propose = respond(req => whatsapp.propose(req.body.sender, req.body.messageId, req.body), 201);
exports.confirm = respond(req => whatsapp.confirm(req.body.sender, req.body.messageId, req.body.actionId));
