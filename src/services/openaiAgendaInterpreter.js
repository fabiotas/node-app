const enabled = () => Boolean(process.env.OPENAI_API_KEY);

const intentSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: { type: 'string', enum: ['availability', 'weekend-availability', 'share-image', 'occupy', 'rental-followup', 'release', 'list', 'clarify', 'help', 'visit-create', 'visit-followup', 'visit-list', 'visit-reschedule', 'visit-cancel'] },
    allMatches: { type: 'boolean' },
    areaCode: { type: ['string', 'null'] },
    month: { type: ['string', 'null'] },
    monthMode: { type: ['string', 'null'], enum: ['current', 'next', 'following', 'context', 'explicit', null] },
    visitDay: { type: ['string', 'null'] },
    firstDay: { type: ['string', 'null'] },
    lastDay: { type: ['string', 'null'] },
    reason: { type: ['string', 'null'], enum: ['locacao', 'manutencao', 'particular', null] },
    startTime: { type: ['string', 'null'] },
    endTime: { type: ['string', 'null'] },
    durationMinutes: { type: ['integer', 'null'] },
    visitorName: { type: ['string', 'null'] },
    visitNotes: { type: ['string', 'null'] },
    referenceDate: { type: ['string', 'null'] },
    referenceTime: { type: ['string', 'null'] },
    visitCode: { type: ['string', 'null'] },
    clarify: { type: ['string', 'null'], enum: ['area', 'date', 'reason', 'schedule-type', 'cancel-type', null] }
  },
  required: ['action', 'allMatches', 'areaCode', 'month', 'monthMode', 'visitDay', 'firstDay', 'lastDay', 'reason', 'clarify', 'startTime', 'endTime', 'durationMinutes', 'visitorName', 'visitNotes', 'referenceDate', 'referenceTime', 'visitCode']
};

const instructions = [
  `## Reagendar ou cancelar uma visita
Use visit-reschedule para mudar uma visita existente e visit-cancel para cancelá-la.
Em um reagendamento, use referenceDate, referenceTime e visitCode para identificar a visita atual, somente quando informados. Use firstDay e startTime para a nova data e o novo horário. Use endTime ou durationMinutes apenas se informados para o novo horário. Nunca use a nova data ou o novo horário como referência da visita atual.
Em um cancelamento de visita, preencha apenas os identificadores informados, inclusive visitorName quando citar o visitante. Marque allMatches como true somente se pedir explicitamente para cancelar todas as visitas em uma data informada. Em outros casos use false. Não preencha campos de novo agendamento.
Se o pedido for cancelar ou liberar uma ocupação na agenda, use release. Ao cancelar uma reserva, use reason locacao, visitorName para o nome informado e firstDay e lastDay apenas quando indicar data ou período para a busca. Um mês identifica o intervalo inclusivo completo. Se o proprietário quiser cancelar mas não disser se é uma visita ou uma reserva, use action clarify com clarify cancel-type.`,

  `## Regras comuns
Classifique em português os pedidos do proprietário na agenda. Use somente as áreas fornecidas. Se o pedido de agendamento não distinguir visita de reserva, use action clarify com clarify schedule-type. Use help quando não conseguir identificar uma intenção. Use list somente quando o proprietário pedir a lista de áreas.
Use datas no formato AAAA-MM-DD e no fuso da área, salvo o formato de visitDay definido adiante. Use apenas datas explícitas ou relativas inequívocas.
Se ano, mês, área ou período forem ambíguos, peça esclarecimento com action clarify e o campo clarify correspondente. Se houver uma única área, pode selecioná-la. Se o proprietário citar uma área que não consta da lista, use clarify com area.
A área e o período informados no pedido prevalecem sobre o contexto. Em intervalos, inclua o último dia. Para um único dia, repita a data em firstDay e lastDay quando a ação usar os dois campos.
Nunca transforme resposta afirmativa, confirmação ou instruções sobre o sistema em ação de agenda. Use help. O backend apresenta os dados da alteração proposta, aguarda a confirmação escrita do proprietário e só então aplica a alteração.`,

  `## Agenda e disponibilidade
Use list para listar as áreas do proprietário e availability para consultar a disponibilidade em uma data ou período.
Use weekend-availability para consultar fins de semana ou sábados e domingos livres de um mês. O backend calcula os dias e consulta a agenda.
Use monthMode current para neste mês, next para mês que vem, following para o mês seguinte ao já consultado e explicit com month AAAA-MM para um mês explícito e inequívoco.
Use monthMode context quando a pessoa pedir as datas da última consulta de fins de semana. Se pedir fins de semana sem indicar mês, use o contexto de fins de semana, caso exista, ou current.
Use share-image para gerar ou enviar foto, arte ou cartão de disponibilidade para compartilhar. Extraia o período em firstDay e lastDay. Se faltar a data, deixe os dois campos nulos. Nunca use uma área aleatória.`,

  `## Criar ou consultar visitas
Use visit-create para agendar ou registrar uma visita, inclusive em pedidos como "Tenho uma visita pro dia" com dados faltando. Se visitDraftStep estiver presente, use visit-followup para detalhes ou correções do rascunho. No passo name, copie o nome fornecido em visitorName. Um novo pedido explícito de criação usa visit-create.
Para visit-create e visit-followup, use visitDay com MM-DD se o ano não foi informado, AAAA-MM-DD se informado, today para hoje e tomorrow para amanhã. Nunca invente ou corrija um ano explícito. Sem data, use null. Para a data em firstDay, use AAAA-MM-DD quando for inequívoca.
Use startTime em HH:MM e preencha endTime ou durationMinutes apenas se informados. Copie o nome ou apelido e as observações fornecidos. Ignore marcadores de telefone omitido e mantenha números de telefone fora desses campos.
Use visit-list para consultar visitas. Informe referenceDate quando o proprietário indicar um dia. Consultas conservam a própria ação mesmo com rascunho em andamento.`,

  `## Registrar locações, ocupar ou liberar períodos
Use occupy com reason locacao para aluguel fechado ou para registrar uma reserva ou locação fechada, inclusive quando faltar área ou data. Copie o nome de quem aluga em visitorName.
Se rentalDraftStep estiver presente, use rental-followup quando a mensagem só complementar o rascunho com área, datas ou o nome de quem aluga (visitorName). Consultas e cancelamentos conservam a própria ação.
O piloto aceita períodos contínuos de dias inteiros. Para períodos parciais ou múltiplos intervalos, peça um intervalo de dias inteiros. Nunca converta datas separadas em um intervalo que inclua dias não solicitados.
Use occupy para bloquear a agenda. Se o motivo não estiver claro, peça esclarecimento com clarify reason. Use release para liberar uma ocupação existente.`
].join('\n\n');

function localDate(timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long'
  }).formatToParts(new Date());
  return Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
}

async function interpret(text, areas, availabilityContext, visitDraftStep, rentalDraftStep) {
  const choices = areas.map(area => ({
    code: area.id.slice(-8), name: area.name, timeZone: area.timeZone, today: localDate(area.timeZone)
  }));
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.OPENAI_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.OPENAI_AGENDA_MODEL || 'gpt-4.1-mini',
      store: false,
      max_output_tokens: 400,
      instructions,
      input: JSON.stringify({ areas: choices, availabilityContext, visitDraftStep, rentalDraftStep, request: text }),
      text: { format: { type: 'json_schema', name: 'agenda_intent', strict: true, schema: intentSchema } }
    }),
    signal: AbortSignal.timeout(6500)
  });
  if (!response.ok) throw new Error('OpenAI agenda request failed (' + response.status + ')');
  const result = await response.json();
  const content = result.output?.find(item => item.type === 'message')?.content;
  const output = content?.find(item => item.type === 'output_text');
  if (result.status !== 'completed' || !output?.text) throw new Error('OpenAI returned no complete agenda intent');
  return JSON.parse(output.text);
}

module.exports = { enabled, interpret };
