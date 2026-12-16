// Дорожные карты проектов: разбор списка функций из текста
//
//   # Модуль
//   [x] Функция — описание {1.0; высокий; 31.01.2027}
//   [~] в работе   [ ] запланировано   [?] идея
// В фигурных скобках через «;» — версия, приоритет и срок, в любом порядке и необязательно.
export const ITEM_STATUS = { idea: 'Идея', planned: 'Запланировано', in_progress: 'В работе', done: 'Сделано' };
export const ITEM_PRIORITY = { high: 'Высокий', normal: 'Обычный', low: 'Низкий' };
const MARK = { x: 'done', 'х': 'done', '~': 'in_progress', '?': 'idea', '': 'planned' }; // второй «х» — кириллица
const PRIORITY = Object.fromEntries(Object.entries(ITEM_PRIORITY).map(([k, v]) => [v.toLowerCase(), k]));

export function isDay(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === s; // 31 февраля не пройдёт
}

const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function parseMeta(text) {
  const meta = { version: null, priority: 'normal', due_date: null };
  for (const part of text.split(';').map((s) => s.trim()).filter(Boolean)) {
    const ru = part.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
    const day = ru ? `${ru[3]}-${ru[2]}-${ru[1]}` : part;
    if (isDay(day)) meta.due_date = day;
    else if (PRIORITY[part.toLowerCase()]) meta.priority = PRIORITY[part.toLowerCase()];
    else meta.version = part.slice(0, 40);
  }
  return meta;
}

export function parseOutline(text) {
  const modules = [];
  for (const raw of String(text || '').split('\n')) {
    let line = raw.trim();
    if (!line) continue;
    if (/^#+\s/.test(line)) { modules.push({ title: line.replace(/^#+\s+/, '').slice(0, 120), items: [] }); continue; }
    const bullet = /^[-*•]\s+/.test(line);
    line = line.replace(/^[-*•]\s+/, '');
    const mark = line.match(/^\[\s*([xх~?]?)\s*\]\s*/i);
    if (!bullet && !mark) continue; // обычный текст пропускаем
    if (mark) line = line.slice(mark[0].length);
    let meta = parseMeta('');
    const tail = line.match(/\s*\{([^{}]*)\}\s*$/);
    if (tail) { meta = parseMeta(tail[1]); line = line.slice(0, tail.index); }
    const [title, ...rest] = line.trim().split(/\s+[—–]\s+/);
    if (!title) continue;
    if (!modules.length) modules.push({ title: 'Общее', items: [] });
    modules.at(-1).items.push({ title: title.slice(0, 160), body: capitalize(rest.join(' — ').trim()) || null, status: MARK[(mark?.[1] || '').toLowerCase()], ...meta });
  }
  return modules;
}
