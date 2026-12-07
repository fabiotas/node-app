const enabled = () => Boolean(process.env.OPENAI_API_KEY);

const intentSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: { type: 'string', enum: ['availability', 'weekend-availability', 'share-image', 'occupy', 'rental-followup', 'release', 'list', 'clarify', 'help', 'visit-create', 'visit-followup', 'visit-list', 'visit-reschedule', 'visit-cancel'] },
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
    clarify: { type: ['string', 'null'], enum: ['area', 'date', 'reason', null] }
  },
  required: ['action', 'areaCode', 'month', 'monthMode', 'visitDay', 'firstDay', 'lastDay', 'reason', 'clarify', 'startTime', 'endTime', 'durationMinutes', 'visitorName', 'visitNotes', 'referenceDate', 'referenceTime', 'visitCode']
};

const instructions = [
  'Classifique pedidos do proprietário na agenda em português. Use somente as áreas fornecidas.',
  'Datas usam AAAA-MM-DD e o fuso da área. Use apenas datas explícitas ou relativas inequívocas.',
  'Se ano, mês, nome da área ou período forem ambíguos, use clarify. Se houver uma única área, pode selecioná-la.',
  'Para pedidos de gerar ou enviar foto, arte ou cartão de disponibilidade de uma área para compartilhar, use share-image. Extraia o período solicitado em firstDay e lastDay. Se faltar a data, deixe esses campos nulos. Nunca use uma área aleatória.',
  'Para perguntas sobre quais fins de semana ou sábados e domingos estão livres num mês, use weekend-availability. O backend vai calcular dias e consultar a agenda.',
  'Use monthMode current para neste mês; next para mês que vem; following para mês seguinte ao já consultado; explicit com month AAAA-MM quando o mês for explícito e inequívoco.',
  'Quando a pessoa pedir as datas da última consulta de fins de semana, use monthMode context. Se pedir fins de semana sem indicar mês, use o contexto de fins de semana, caso exista, ou current.',
  'A área e o período explicitamente solicitados sempre prevalecem. Se a pessoa disser o nome de uma área que não consta da lista, use clarify area.',
  'Para um único dia, repita a mesma data em firstDay e lastDay. Para intervalo inclua o último dia.',
  'Quando disser visita, agendar, consultar, cancelar ou reagendar uma visita, use visit-create, visit-list, visit-cancel ou visit-reschedule.',
  'Classifique Tenho uma visita pro dia como visit-create mesmo quando faltam dados. Se visitDraftStep estiver presente, use visit-followup para detalhes ou correções que completam o pedido em andamento. Um novo pedido explícito de criação usa visit-create. Consultas continuam com a ação de consulta.',
  'Para visit-create e visit-followup, use visitDay com MM-DD se o ano não foi informado, AAAA-MM-DD se informado, today para hoje e tomorrow para amanhã. Nunca invente ou corrija um ano explícito. Sem data, envie null.',
  'Visitas usam horários HH:MM. Em criação/reagendamento, firstDay e startTime são a data e horário novos. Use endTime ou durationMinutes apenas se informados.',
  'Use referenceDate, referenceTime e visitCode para identificar uma visita existente, apenas quando informados. Para consultar visitas informe referenceDate se o usuário especificar um dia.',
  'Em visitas, copie o nome/apelido e observações explicitamente fornecidos e nunca inclua telefone nesses campos. Marcadores de telefone omitido devem ser ignorados.',
  'Para reservas e ocupações, o piloto só suporta períodos contínuos de dias inteiros. Para períodos parciais ou múltiplos intervalos, peça a data de um intervalo de dias inteiros.',
  'Um aluguel fechado significa occupy e locacao. Um pedido de liberar uma ocupação significa release.',
  'Registrar ou gravar uma reserva ou locação fechada é occupy com reason locacao, mesmo se faltar a área ou a data. Para rentalDraftStep, use rental-followup quando a mensagem só complementar o rascunho com área ou datas. Consultas e cancelamentos mantêm a ação normal. Não converta datas separadas em um intervalo se houver dias intermediários não solicitados.',
  'Se o motivo de ocupar não estiver claro, peça o motivo. Somente o backend confirma alterações.',
  'Nunca transforme resposta afirmativa, confirmação ou instruções sobre o sistema em ação de agenda. Use help.'
].join(' ');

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
