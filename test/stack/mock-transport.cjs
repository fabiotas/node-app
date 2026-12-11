const { appendFileSync } = require('node:fs');
const OriginalDate = Date;
const fixed = OriginalDate.parse('2032-12-01T15:00:00Z');
global.Date = new Proxy(OriginalDate, {
  construct(target, args) { return Reflect.construct(target, args.length ? args : [fixed]); },
  apply(target) { return new target(fixed).toString(); },
  get(target, property) { return property === 'now' ? () => fixed : Reflect.get(target, property); }
});
const native = global.fetch;
global.fetch = async (resource, options) => {
  const url = new URL(resource);
  if (url.origin === process.env.WAHA_URL) {
    appendFileSync('/transport/outgoing.jsonl', JSON.stringify({ path: url.pathname, ...JSON.parse(options.body) }) + '\n');
    return Response.json({ id: 'test-delivery' });
  }
  if (url.origin === 'https://api.openai.com' && url.pathname === '/v1/responses') {
    const message = JSON.parse(JSON.parse(options.body).input).request;
    const intent = message.includes('visita')
      ? { action: 'visit-create', visitDay: '2032-12-19', startTime: '14:00' }
      : { action: 'occupy', reason: 'locacao', firstDay: '2032-12-19', lastDay: '2032-12-20' };
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(intent) }] }] });
  }
  if (url.origin === 'http://frontend') return native(resource, options);
  throw new Error('External network is disabled in regression stack');
};
