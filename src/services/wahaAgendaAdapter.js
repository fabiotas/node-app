const agenda = require('./whatsappAgendaService');

const reasons = { locacao: 'rental', manutencao: 'maintenance', particular: 'personal' };
const help = [
  'Comandos da agenda do ÁreaHub:',
  'ÁREAS',
  'AGENDA CODIGO AAAA-MM-DD [AAAA-MM-DD]',
  'OCUPAR CODIGO AAAA-MM-DD [AAAA-MM-DD] locação|manutenção|particular',
  'LIBERAR CODIGO AAAA-MM-DD [AAAA-MM-DD]',
  'Use o código exibido em ÁREAS. O último dia do intervalo é incluído.'
].join('\n');

const normalize = value => value.normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase();
const date = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '');

function proposal(action) {
  const verb = action.operation === 'release' ? 'liberar' : 'ocupar';
  const period = action.firstDay === action.lastDay ? action.firstDay : action.firstDay + ' a ' + action.lastDay;
  return 'Confirma ' + verb + ' ' + action.areaName + ' em ' + period + ', dia inteiro?\n' +
    'Responda CONFIRMAR ' + action.id + ' para aplicar. O pedido expira em 15 minutos.';
}

async function reply({ sender, id, text }) {
  const [rawCommand, ...args] = text.trim().split(/\s+/);
  const command = normalize(rawCommand);
  if (command === 'vincular') {
    if (args.length !== 1) return null;
    try {
      await agenda.link(sender, id, args[0]);
      return 'WhatsApp verificado no ÁreaHub. Envie ÁREAS para consultar suas áreas.';
    } catch (error) {
      if (error.silent || [400, 404, 409].includes(error.status)) return null;
      throw error;
    }
  }

  try {
    const areas = await agenda.listAreas(sender);
    if (!areas.length) return null;
    if (command === 'areas') return areas.map(area => area.id.slice(-8) + ' · ' + area.name).join('\n');
    if (command === 'confirmar' && args.length === 1) {
      const action = await agenda.confirm(sender, id, args[0]);
      return action.operation === 'release' ? 'Ocupação liberada na agenda do ÁreaHub.' : 'Período ocupado na agenda do ÁreaHub.';
    }
    if (!['agenda', 'ocupar', 'liberar'].includes(command)) return help;
    const areaCode = args.shift()?.toLowerCase();
    const matches = /^[0-9a-f]{8}$/.test(areaCode || '') ? areas.filter(area => area.id.endsWith(areaCode)) : [];
    if (matches.length !== 1) return 'Envie ÁREAS para ver os códigos das suas áreas.';
    const [area] = matches;
    const firstDay = args.shift();
    const lastDay = date(args[0]) ? args.shift() : firstDay;
    if (!date(firstDay)) return help;
    const input = { areaId: area.id, firstDay, lastDay };
    if (command === 'ocupar') {
      const reason = args.length === 1 && reasons[normalize(args[0])];
      if (!reason) return help;
      return proposal(await agenda.propose(sender, id, { ...input, reason, operation: 'occupy' }));
    }
    if (args.length !== 0) return help;
    if (command === 'agenda') {
      const result = await agenda.availability(sender, area.id, firstDay, lastDay);
      return area.name + (result.available ? ' está disponível nesse período.' : ' tem ocupação nesse período.');
    }
    const entries = await agenda.listOccupancies(sender, area.id, firstDay, lastDay);
    const entry = entries.length === 1 && entries[0];
    if (!entry || entry.firstDay !== firstDay || entry.lastDay !== lastDay) {
      return 'Informe exatamente o período completo de uma ocupação cadastrada em Minhas Áreas → Agenda.';
    }
    return proposal(await agenda.propose(sender, id, { ...input, entryId: entry.id, operation: 'release' }));
  } catch (error) {
    if (error.silent) return null;
    if (error.status) return error.message;
    throw error;
  }
}

module.exports = { reply };
