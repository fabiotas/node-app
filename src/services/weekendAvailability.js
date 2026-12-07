const DAY = 86400000;
const ISO_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const weekdayNames = ['sábado', 'domingo'];

function civilToday(timeZone, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  const value = key => parts.find(part => part.type === key).value;
  return [value('year'), value('month'), value('day')].join('-');
}

function shiftMonth(month, delta) {
  const day = new Date(month + '-01T00:00:00Z');
  day.setUTCMonth(day.getUTCMonth() + delta);
  return day.toISOString().slice(0, 7);
}

function resolveMonth(intent, today, context) {
  const current = today.slice(0, 7);
  switch (intent.monthMode) {
    case 'current': return { month: current, upcoming: true };
    case 'next': return { month: shiftMonth(current, 1), upcoming: true };
    case 'following': return context?.kind.startsWith('weekends')
      ? { month: shiftMonth(context.month, 1), upcoming: true } : null;
    case 'context': return context?.kind.startsWith('weekends')
      ? { month: context.month, upcoming: context.kind === 'weekends-upcoming' } : null;
    case 'explicit': return ISO_MONTH.test(intent.month || '') ? { month: intent.month, upcoming: false } : null;
    default: return null;
  }
}

function weekendGroups(month, from) {
  if (!ISO_MONTH.test(month)) throw new Error('Invalid calendar month');
  const start = Date.parse(month + '-01T00:00:00Z');
  const last = Date.parse(shiftMonth(month, 1) + '-01T00:00:00Z');
  const firstWeekday = new Date(start).getUTCDay();
  const offset = firstWeekday === 0 ? -1 : 6 - firstWeekday;
  const groups = [];
  for (let saturday = start + offset * DAY; saturday < last; saturday += 7 * DAY) {
    const dates = [saturday, saturday + DAY].map((value, index) => ({
      date: new Date(value).toISOString().slice(0, 10), weekday: weekdayNames[index]
    })).filter(item => item.date.startsWith(month + '-') && (!from || item.date >= from));
    if (dates.length) groups.push(dates);
  }
  return groups;
}

function shortDate(date) {
  return date.slice(8, 10) + '/' + date.slice(5, 7);
}

function fullDate(date) {
  return shortDate(date) + '/' + date.slice(0, 4);
}

function weekendReply(areaName, month, groups) {
  const label = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(month + '-01T00:00:00Z'));
  const lines = ['*' + areaName + ' · ' + label + '*'];
  if (!groups.length) return lines[0] + '\nNão há sábados ou domingos no período consultado.';
  if (!groups.some(days => days.length === 2 && days.every(day => day.free))) {
    lines.push('Nenhum fim de semana inteiro está livre no período consultado.');
  }
  for (const days of groups) {
    const [first, second] = days;
    if (!second) {
      lines.push('*' + shortDate(first.date) + '* — ' + first.weekday + (first.free ? ' livre' : ' ocupado') + ' (um dia no período)');
    } else {
      const when = '*' + first.date.slice(8) + ' e ' + shortDate(second.date) + '*';
      const free = days.filter(day => day.free);
      const status = free.length === 2 ? 'sábado e domingo livres'
        : free.length === 0 ? 'ambos ocupados' : 'só ' + free[0].weekday + ' livre (' + shortDate(free[0].date) + ')';
      lines.push(when + ' — ' + status);
    }
  }
  return lines.join('\n');
}

module.exports = { civilToday, resolveMonth, weekendGroups, weekendReply, fullDate };
