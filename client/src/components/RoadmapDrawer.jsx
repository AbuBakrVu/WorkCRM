import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp, CheckCircle2, ChevronUp, Circle, Link2, Pencil, Plus, Send, Trash2, X } from 'lucide-react';
import { useApp } from '../lib/store';
import { api } from '../lib/api';
import { fmtDate, timeAgo, todayStr } from '../lib/format';
import { ROADMAP_STATUS as STATUS, ROADMAP_PRIORITY as PRIORITY } from '../lib/constants';
import { Avatar, Button, ConfirmButton, Drawer, IconButton, Select, cx } from './ui';
import { MessageText, useMentions } from './Mentions';

export function VoteButton({ item, onVote, large }) {
  return (
    <button onClick={() => onVote(item)} aria-pressed={!!item.voted} title={item.voted ? 'Убрать голос' : 'Проголосовать за функцию'} aria-label={`${item.voted ? 'Убрать голос' : 'Проголосовать'}: ${item.title}. Голосов: ${item.votes}`}
      className={cx('inline-flex items-center gap-1 rounded-full border font-medium tabular transition-colors', large ? 'h-9 px-3.5 text-[13px]' : 'h-6 px-2 text-[12px]', item.voted ? 'border-brand bg-brand text-white' : 'border-line-strong bg-panel text-ink-2 hover:border-brand hover:text-brand')}>
      <ChevronUp size={large ? 16 : 13} strokeWidth={2.5} />{large && (item.voted ? 'Вы за' : 'Я за')} {item.votes}
    </button>
  );
}

// Карточка функции, модуля или предложения
export default function RoadmapDrawer({ item, map, modules, userId, onClose, onOpen, onStatus, onVote, onChanged, onEdit, onAccept }) {
  const { toast } = useApp();
  if (!item) return null;
  const isFn = !!item.parent_id, canEdit = map.can_edit;
  const module = modules.find((m) => m.id === (item.parent_id || item.id));
  const act = async (fn, msg) => { try { await fn(); if (msg) toast(msg); onChanged(); return true; } catch (e) { toast(e.message, 'error'); return false; } };
  const remove = async () => { if (await act(() => api.del(`/roadmap-items/${item.id}`), 'Удалено в корзину')) onClose(); };
  const move = (dir) => act(() => api.post(`/roadmap-items/${item.id}/move`, { dir }));
  const late = item.status !== 'done' && item.due_date && item.due_date < todayStr();
  const meta = [['Приоритет', PRIORITY[item.priority]], ['Версия или этап', item.version], ['Ответственный', item.assignee_name],
    ['Плановый срок', item.due_date && <span key="due" className={cx(late && 'text-red-600')}>{fmtDate(item.due_date, true)}{late && ', просрочен'}</span>],
    ...(item.done_at ? [['Сделано', fmtDate(item.done_at, true)]] : [])];
  return (
    <Drawer open onClose={onClose} width={580} title={item.proposed ? 'Предложение' : isFn ? module?.title : 'Модуль'} actions={canEdit && !item.proposed && <Button size="sm" icon={Pencil} onClick={() => onEdit(item)}>Изменить</Button>}>
      <div className="p-6 space-y-6">
        <div>
          <h2 className="text-[21px] leading-tight font-bold tracking-[-0.01em]">{item.title}</h2>
          {!!item.proposed && <p className="text-[13px] text-ink-3 mt-1">Предлагает {item.created_by_name || 'сотрудник'}, {timeAgo(item.created_at)}</p>}
          {item.body && <p className="text-[14.5px] leading-relaxed whitespace-pre-line mt-3">{item.body}</p>}
        </div>

        {isFn && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Статус функции">
            {Object.entries(STATUS).map(([k, s]) => (
              <button key={k} aria-pressed={item.status === k} onClick={() => onStatus(item, k)} className={cx('inline-flex items-center gap-2 h-9 px-3.5 rounded-full border-[1.5px] text-[13px] font-medium transition-colors', item.status === k ? 'text-ink' : 'border-line text-ink-2 hover:bg-canvas')}
                style={item.status === k ? { borderColor: s.color, background: `color-mix(in srgb, ${s.color} 20%, var(--color-panel))` } : undefined}>
                <span className="size-2.5 rounded-full" style={{ background: s.color }} />{s.label}
              </button>
            ))}
          </div>
        )}
        {(isFn || !!item.proposed) && <div className="flex flex-wrap gap-2"><VoteButton item={item} onVote={onVote} large />
          {!!item.proposed && canEdit && <><Button variant="primary" onClick={() => onAccept(item)}>Принять</Button><ConfirmButton size="md" onConfirm={remove}>Отклонить</ConfirmButton></>}</div>}

        {isFn && <dl className="grid grid-cols-2 gap-x-6 gap-y-3">{meta.map(([k, v]) => <div key={k}><dt className="text-[12px] text-ink-3">{k}</dt><dd className="text-[13.5px] font-medium">{v || <span className="text-ink-3 font-normal">Не указано</span>}</dd></div>)}</dl>}
        {isFn && <LinkedTasks item={item} map={map} onChanged={onChanged} onStatus={onStatus} />}

        {!isFn && !item.proposed && (
          <div>
            <h3 className="text-[13.5px] font-semibold mb-1">Функции модуля</h3>
            {module?.items.map((i) => <button key={i.id} onClick={() => onOpen(i)} className="w-full flex items-center gap-2.5 py-2 border-b border-line last:border-0 text-left text-[13.5px] hover:text-violet"><span className="size-2.5 rounded-full shrink-0" style={{ background: STATUS[i.status].color }} /><span className="flex-1">{i.title}</span><span className="text-[12px] text-ink-3">{STATUS[i.status].label}</span></button>)}
            {canEdit && <Button size="sm" icon={Plus} className="mt-3" onClick={() => onEdit({ parent_id: item.id })}>Добавить функцию</Button>}
          </div>
        )}

        <Discussion item={item} canEdit={canEdit} userId={userId} onChanged={onChanged} />

        {canEdit && !item.proposed && (
          <div className="flex items-center gap-2 pt-4 border-t border-line">
            <IconButton icon={ArrowUp} size={32} title="Переместить выше" onClick={() => move(-1)} /><IconButton icon={ArrowDown} size={32} title="Переместить ниже" onClick={() => move(1)} />
            <div className="ml-auto"><ConfirmButton onConfirm={remove}>{isFn ? 'Удалить функцию' : 'Удалить модуль с функциями'}</ConfirmButton></div>
          </div>
        )}
      </div>
    </Drawer>
  );
}

function LinkedTasks({ item, map, onChanged, onStatus }) {
  const { toast, version, bump } = useApp();
  const [tasks, setTasks] = useState(null);
  const [mode, setMode] = useState(null); // 'new' | 'link'
  const [title, setTitle] = useState('');
  const [options, setOptions] = useState([]);
  useEffect(() => { api.get(`/roadmap-items/${item.id}/tasks`).then(setTasks).catch(() => setTasks([])); }, [item.id, version]);
  useEffect(() => { if (mode === 'link') api.get(`/tasks?project_id=${map.project_id}`).then(setOptions).catch(() => {}); }, [mode, map.project_id]);
  const run = async (fn) => { try { setTasks(await fn()); setMode(null); onChanged(); } catch (e) { toast(e.message, 'error'); } };
  const link = (id) => run(() => api.post(`/roadmap-items/${item.id}/tasks`, { task_id: Number(id) }));
  const create = async () => {
    if (!title.trim()) return toast('Укажите название задачи', 'error');
    try {
      const t = await api.post('/tasks', { project_id: map.project_id, title: title.trim(), description: item.body || `Функция дорожной карты: ${item.title}`, assignee_id: item.assignee_id, due_date: item.due_date });
      await link(t.id); toast('Задача создана'); bump();
    } catch (e) { toast(e.message, 'error'); }
  };
  if (!tasks || (!tasks.length && !map.can_edit)) return null;
  const done = tasks.filter((t) => t.status === 'done').length;
  return (
    <section>
      <h3 className="text-[13.5px] font-semibold mb-1">Задачи{tasks.length > 0 && <span className="text-ink-3 font-normal"> закрыто {done} из {tasks.length}</span>}</h3>
      {tasks.map((t) => (
        <div key={t.id} className="group flex items-center gap-2.5 py-2 border-b border-line">
          {t.status === 'done' ? <CheckCircle2 size={16} className="text-brand shrink-0" /> : <Circle size={16} className={cx('shrink-0', t.status === 'in_progress' ? 'text-st-progress' : 'text-ink-3')} />}
          <Link to={`/projects?open=${t.project_id}&task=${t.id}`} className="flex-1 min-w-0 text-[13.5px] hover:text-violet hover:underline">{t.title}</Link>
          <span className="text-[12px] text-ink-3">{t.assignee_name}</span>
          {map.can_edit && <button onClick={() => run(() => api.del(`/roadmap-items/${item.id}/tasks/${t.id}`))} title="Отвязать задачу" aria-label={`Отвязать задачу: ${t.title}`} className="text-ink-3 hover:text-ink"><X size={14} /></button>}
        </div>
      ))}
      {tasks.length > 0 && done === tasks.length && item.status !== 'done' && <div className="flex flex-wrap items-center gap-3 mt-3 text-[13px]">Все задачи закрыты.<Button size="sm" onClick={() => onStatus(item, 'done')}>Отметить функцию сделанной</Button></div>}
      {map.can_edit && (!map.project_id ? <p className="text-[12.5px] text-ink-3 mt-1">Чтобы создавать задачи, выберите проект в настройках карты.</p>
        : mode === 'new' ? <div className="flex gap-2 mt-2.5"><input className="input" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} aria-label="Название задачи" /><Button variant="primary" onClick={create}>Создать</Button><Button onClick={() => setMode(null)}>Отмена</Button></div>
        : mode === 'link' ? <div className="flex gap-2 mt-2.5"><div className="flex-1 min-w-0"><Select value={null} onChange={(v) => v && link(v)} placeholder="Выберите задачу проекта" search options={options.filter((o) => !tasks.some((t) => t.id === o.id)).map((o) => ({ value: o.id, label: o.title }))} /></div><Button onClick={() => setMode(null)}>Отмена</Button></div>
        : <div className="flex flex-wrap gap-2 mt-2.5"><Button size="sm" icon={Plus} onClick={() => { setTitle(item.title); setMode('new'); }}>Создать задачу</Button><Button size="sm" icon={Link2} onClick={() => setMode('link')}>Связать с задачей</Button></div>)}
    </section>
  );
}

function Discussion({ item, canEdit, userId, onChanged }) {
  const { users, toast } = useApp();
  const [list, setList] = useState(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);
  const mn = useMentions(users, text, setText, inputRef);
  // Подтягиваем и чужие сообщения, пока карточка открыта
  useEffect(() => {
    const load = () => api.get(`/roadmap-items/${item.id}/comments`).then(setList).catch(() => {});
    load(); const t = setInterval(load, 15000); return () => clearInterval(t);
  }, [item.id, item.status, item.due_date]);
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try { const c = await api.post(`/roadmap-items/${item.id}/comments`, { body: text }); setList((l) => [...(l || []).filter((x) => x.id !== c.id), c]); setText(''); inputRef.current.style.height = 'auto'; onChanged(); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  const remove = async (c) => { try { await api.del(`/roadmap-comments/${c.id}`); setList((l) => l.filter((x) => x.id !== c.id)); onChanged(); } catch (e) { toast(e.message, 'error'); } };
  return (
    <section>
      <h3 className="text-[13.5px] font-semibold mb-3">Обсуждение</h3>
      <div className="space-y-3.5">
        {(list || []).map((c) => c.kind === 'system' ? <p key={c.id} className="text-[12.5px] text-ink-3">{c.user_name || 'Сотрудник'}: {c.body}, {timeAgo(c.created_at)}</p> : (
          <div key={c.id} className="flex gap-2.5">
            <Avatar user={{ name: c.user_name || '?', color: c.user_color }} size={30} ring={false} />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 text-[12.5px]"><span className="font-semibold">{c.user_name || 'Удалённый сотрудник'}</span><span className="text-ink-3">{timeAgo(c.created_at)}</span>
                {(c.user_id === userId || canEdit) && <button onClick={() => remove(c)} title="Удалить сообщение" aria-label="Удалить сообщение" className="ml-auto text-ink-3 hover:text-red-600"><Trash2 size={13} /></button>}</div>
              <div className="text-[14px] leading-relaxed whitespace-pre-wrap break-words"><MessageText text={c.body} users={users} /></div>
            </div>
          </div>
        ))}
        {list && !list.length && <p className="text-[13px] text-ink-3">Комментариев пока нет.</p>}
      </div>
      <div className="relative flex items-end gap-2 mt-4">
        <textarea ref={inputRef} rows={1} className="input !h-auto min-h-10 py-2.5 resize-none" value={text} onChange={mn.onChange} onBlur={mn.closeSoon} placeholder="Комментарий, @ — упомянуть" aria-label="Комментарий"
          onKeyDown={(e) => { if (mn.onKeyDown(e)) return; if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <Button variant="primary" size="lg" icon={Send} disabled={busy || !text.trim()} onClick={send}>Отправить</Button>
        {mn.popup('absolute bottom-full left-0 mb-2')}
      </div>
    </section>
  );
}
