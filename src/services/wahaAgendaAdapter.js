const agenda = require('./whatsappAgendaService');
const limits = require('./usageLimits');
const { contactFrom, visitSummary, handleVisit } = require('./wahaVisitAdapter');
const ai = require('./openaiAgendaInterpreter');

const reasons = { locacao: 'rental', manutencao: 'maintenance', particular: 'personal' };
const help = [
  'Comandos da agenda do ÁreaHub:',
  'ÁREAS',
  'VISITAS ou descreva a visita, por exemplo: Agende uma visita amanhã às 14h para Ana.',
  'AGENDA CODIGO AAAA-MM-DD [AAAA-MM-DD]',
  'OCUPAR CODIGO AAAA-MM-DD [AAAA-MM-DD] locação|manutenção|particular',
  'LIBERAR CODIGO AAAA-MM-DD [AAAA-MM-DD]',
  'Use o código exibido em ÁREAS. O último dia do intervalo é incluído.'
].join('\n');

const normalize = value => value.normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase();
const areaCodePattern = /^[0-9a-f]{8}$/i;
const date = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '');

function proposal(action) {
  const verb = action.operation === 'release' ? 'liberar' : 'ocupar';
  const period = action.firstDay === action.lastDay ? action.firstDay : action.firstDay + ' a ' + action.lastDay;
  return 'Confirma ' + verb + ' ' + action.areaName + ' em ' + period + ', dia inteiro?\n' +
    'Responda CONFIRMAR ' + action.id + ' para aplicar. O pedido expira em 15 minutos.';
}

async function reply({ sender, id, text, audio = false }) {
  const [rawCommand, ...args] = text.trim().split(/\s+/);
  let command = normalize(rawCommand);
  if (audio && ['confirmar', 'vincular'].includes(command)) {
    return 'Digite o comando com o código para confirmar ou vincular sua conta.';
  }
  if (command === 'vincular') {
    if (args.length !== 1) return null;
    try {
      await limits.linking(sender);
      await agenda.link(sender, id, args[0]);
      return 'WhatsApp verificado no ÁreaHub. Envie ÁREAS para consultar suas áreas.';
    } catch (error) {
      if (error.silent || [400, 404, 409, 429].includes(error.status)) return null;
      throw error;
    }
  }

  try {
    const areas = await agenda.listAreas(sender);
    if (!areas.length) return null;
    if (!audio) await limits.whatsapp(sender);
    const list = () => areas.map(area => area.id.slice(-8) + ' · ' + area.name).join('\n');
    const contact = contactFrom(text);
    if (contact.phone && !contact.text.replace('[telefone omitido]', '').trim()) {
      const pending = await agenda.pending(sender);
      if (pending?.operation !== 'visit-create') return 'Envie o pedido da visita junto com o WhatsApp do visitante.';
      return visitSummary(await agenda.propose(sender, id, {
        ...pending.visit, areaId: pending.areaId, operation: 'visit-create', phone: contact.phone
      }));
    }
    if (command === 'visitas' && args.length === 0) {
      return handleVisit({ sender, id, intent: { action: 'visit-list' }, areas, contact });
    }
    if (command === 'areas' && args.length === 0) return list();
    if (command === 'confirmar' && args.length === 1) {
      const action = await agenda.confirm(sender, id, args[0]);
      const visitResult = {
        'visit-create': 'Visita agendada.', 'visit-reschedule': 'Visita reagendada.', 'visit-cancel': 'Visita cancelada.'
      }[action.operation];
      if (visitResult) return visitResult;
      return action.operation === 'release' ? 'Ocupação liberada na agenda do ÁreaHub.' : 'Período ocupado na agenda do ÁreaHub.';
    }
    if (!['agenda', 'ocupar', 'liberar'].includes(command) || !areaCodePattern.test(args[0] || '') || !date(args[1])) {
      if (!ai.enabled() || ['ajuda', 'confirmar', 'sim', 'nao'].includes(command)) return help;
      let intent;
      try {
        await limits.modelText();
        intent = await ai.interpret(contact.text, areas);
      } catch (error) {
        if (error.status === 429) return error.message;
        return 'Não consegui interpretar o pedido agora. Envie AJUDA para ver os comandos disponíveis.';
      }
      if (intent.action.startsWith('visit-')) return handleVisit({ sender, id, intent, areas, contact });
      if (intent.action === 'list') return list();
      if (intent.clarify === 'area') return 'Qual área você quer consultar ou alterar? Envie o nome completo.\n' + list();
      if (intent.clarify === 'reason') return 'Qual é o motivo da ocupação: locação, manutenção ou uso particular? Reenvie o pedido completo.';
      if (intent.clarify === 'date') return 'Qual é a data ou o período de dias inteiros? Reenvie o pedido com dia, mês e ano.';
      const mapped = { availability: 'agenda', occupy: 'ocupar', release: 'liberar' }[intent.action];
      if (!['agenda', 'ocupar', 'liberar'].includes(mapped)) return help;
      if (!date(intent.firstDay) || !date(intent.lastDay)) return 'Envie a data completa do período que você quer consultar ou alterar.';
      command = mapped;
      args.splice(0, args.length, intent.areaCode || '', intent.firstDay, intent.lastDay);
      if (command === 'ocupar' && typeof intent.reason === 'string') args.push(intent.reason);
    }
    const areaCode = args.shift()?.toLowerCase();
    const matches = areaCodePattern.test(areaCode || '') ? areas.filter(area => area.id.endsWith(areaCode)) : [];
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
