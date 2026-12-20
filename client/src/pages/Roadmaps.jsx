import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Search, X, Map as MapIcon, Pencil, MessageSquare, Lock, ListPlus, Lightbulb, CalendarDays, Flag, SquareKanban, Workflow, FolderKanban } from 'lucide-react';
import { useApp, useLoad, useStored } from '../lib/store';
import { api } from '../lib/api';
import { fmtDate, todayStr, plural } from '../lib/format';
import { ROADMAP_STATUS as STATUS, ROADMAP_PRIORITY as PRIORITY } from '../lib/constants';
import { layoutRoadmap } from '../lib/roadmapLayout';
import { Avatar, Button, IconButton, Card, Empty, Spinner, Modal, Field, Segmented, Select, ConfirmButton, PageHeader, Popover, MenuItem, UserPicker, userOptions, cx } from '../components/ui';
import { ProjectSelect } from '../components/ProjectForm';
import RoadmapDrawer, { VoteButton } from '../components/RoadmapDrawer';

const COLUMNS = ['idea', 'planned', 'in_progress', 'done'];
const PRIO_ORDER = { high: 0, normal: 1, low: 2 };
const total = (m) => m.n_done + m.n_in_progress + m.n_planned + m.n_idea;
// Идеи в готовность не входят: их ещё не решили делать
const percent = (m) => { const n = total(m) - m.n_idea; return n ? Math.round((m.n_done / n) * 100) : 0; };
const isLate = (i) => i.status !== 'done' && !!i.due_date && i.due_date < todayStr();
const OUTLINE_SAMPLE = '# Серверы\n[x] Агент для Linux — процессор, память, диски {1.0}\n[~] Агент для Windows {1.1; высокий; 31.01.2027}\n[ ] Агент для macOS\n\n# Оповещения\n[?] Сообщения в Telegram';

export default function Roadmaps() {
  const { user, isManager, toast } = useApp();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useStored('crm.roadmap.view', 'scheme');
  const [filter, setFilter] = useState({ q: '', version: null, assignee: null });
  const [modal, setModal] = useState(null); // { kind: 'map' | 'item' | 'import' | 'propose' | 'accept', … }
  const { data: list, reload: reloadList } = useLoad('/roadmaps');

  // Карта и функция — в адресе: ссылку можно отправить коллеге
  const mapId = list?.length ? (list.find((m) => m.id === Number(params.get('map'))) || list[0]).id : null;
  const itemId = Number(params.get('item')) || null;
  const go = (next) => setParams((p) => {
    const n = new URLSearchParams(p);
    Object.entries(next).forEach(([k, v]) => (v ? n.set(k, v) : n.delete(k)));
    return n;
  }, { replace: true });

  const { data: loaded, setData: setMap, reload } = useLoad(mapId ? `/roadmaps/${mapId}` : null);
  const map = loaded?.id === mapId ? loaded : null;
  const refresh = () => { reload(); reloadList(); };
  const patch = (it) => setMap((m) => m && { ...m, items: m.items.map((x) => (x.id === it.id ? { ...x, ...it } : x)) });

  const modules = useMemo(() => (map?.items || []).filter((i) => !i.parent_id && !i.proposed).map((m) => ({ ...m, items: map.items.filter((i) => i.parent_id === m.id) })), [map]);
  const functions = useMemo(() => modules.flatMap((m) => m.items.map((i) => ({ ...i, module: m.title }))), [modules]);
  const proposals = (map?.items || []).filter((i) => i.proposed);
  const versions = [...new Set(functions.map((i) => i.version).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru', { numeric: true }));
  const people = [...new Map(functions.filter((i) => i.assignee_id).map((i) => [i.assignee_id, i.assignee_name])).entries()];
  const ql = filter.q.trim().toLowerCase();
  const match = (i) => (!ql || `${i.title} ${i.body || ''}`.toLowerCase().includes(ql)) && (!filter.version || i.version === filter.version) && (!filter.assignee || i.assignee_id === Number(filter.assignee));
  const filtered = !!(ql || filter.version || filter.assignee);
  const shown = functions.filter(match);

  // Меняем сразу на экране, при ошибке возвращаем как было
  const optimistic = async (it, next, send) => {
    patch({ id: it.id, ...next });
    try { patch(await send()); reloadList(); } catch (e) { patch(it); toast(e.message, 'error'); }
  };
  const setStatus = (it, status) => { if (it.status !== status) optimistic(it, { status }, () => api.put(`/roadmap-items/${it.id}/status`, { status })); };
  const vote = (it) => optimistic(it, { voted: it.voted ? 0 : 1, votes: it.votes + (it.voted ? -1 : 1) }, () => api.put(`/roadmap-items/${it.id}/vote`, { on: !it.voted }));

  if (!list) return <Spinner />;
  const cur = list.find((m) => m.id === mapId);
  const counts = map ? Object.fromEntries(COLUMNS.map((s) => [`n_${s}`, functions.filter((i) => i.status === s).length])) : cur;
  const open = (it) => go({ item: it.id });
  return (
    <div>
      <PageHeader title="Дорожные карты" subtitle="Что в проектах уже сделано и что будет дальше"
        actions={isManager && <Button variant={list.length ? 'default' : 'primary'} icon={Plus} onClick={() => setModal({ kind: 'map' })}>Новая карта</Button>} />

      {!cur ? <Card><Empty icon={MapIcon} title="Дорожных карт пока нет" text={isManager ? 'Создайте карту проекта: функции можно внести по одной или вставить списком' : 'Когда вам откроют карту проекта, она появится здесь'} /></Card> : (
        <>
          {list.length > 1 && (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-2 mb-4" role="group" aria-label="Выбор карты">
              {list.map((m) => (
                <button key={m.id} aria-pressed={m.id === mapId} onClick={() => { setFilter({ q: '', version: null, assignee: null }); go({ map: m.id, item: null }); }}
                  className={cx('flex flex-col text-left rounded-2xl border bg-panel px-3.5 pt-2.5 pb-3 transition-colors', m.id === mapId ? 'border-brand ring-1 ring-brand' : 'border-line hover:border-line-strong hover:bg-canvas')}>
                  <span className="flex-1 flex items-start gap-1.5 text-[13.5px] leading-[1.3] font-semibold">{m.title}{m.visibility === 'members' && <Lock size={12} className="mt-[3px] text-ink-3 shrink-0" aria-label="Видна выбранным" />}</span>
                  <span className="w-full flex items-center gap-2 mt-2"><StatusBar counts={m} /><span className="text-[11.5px] text-ink-3 tabular">{percent(m)}%</span></span>
                </button>
              ))}
            </div>
          )}

          <Card className="p-4 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-[20px] leading-tight font-bold tracking-[-0.01em]">{cur.title}</h2>
                  {map?.can_edit && <IconButton icon={Pencil} size={30} title="Настройки карты" onClick={() => setModal({ kind: 'map', map })} />}
                </div>
                {cur.description && <p className="text-[13.5px] text-ink-2 mt-1 max-w-[65ch]">{cur.description}</p>}
                <p className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-3 mt-1.5">
                  {cur.project_name && cur.project_name !== cur.title && <span className="inline-flex items-center gap-1.5"><FolderKanban size={13} />{cur.project_name}</span>}
                  {cur.visibility === 'members' && <span className="inline-flex items-center gap-1.5"><Lock size={13} />Видна выбранным сотрудникам</span>}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {map?.can_edit && <Button icon={ListPlus} onClick={() => setModal({ kind: 'import' })}>Добавить списком</Button>}
                {map?.can_edit ? <Button variant="primary" icon={Plus} onClick={() => setModal(modules.length ? { kind: 'item', item: { parent_id: modules[0].id } } : { kind: 'item', item: {} })}>{modules.length ? 'Функция' : 'Модуль'}</Button>
                  : <Button variant="primary" icon={Lightbulb} onClick={() => setModal({ kind: 'propose' })}>Предложить функцию</Button>}
              </div>
            </div>

            <div className="mt-5">
              <div className="flex items-baseline gap-2 mb-2"><span className="text-[26px] leading-none font-bold tabular">{percent(counts)}%</span><span className="text-[13px] text-ink-2">готово: {counts.n_done} из {total(counts) - counts.n_idea}</span></div>
              <StatusBar counts={counts} tall />
              <div className="flex flex-wrap gap-x-5 gap-y-1 mt-2.5 text-[12.5px] text-ink-2">
                {Object.entries(STATUS).map(([k, s]) => <span key={k} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-full" style={{ background: s.color }} />{s.label} <span className="tabular text-ink-3">{counts[`n_${k}`]}</span></span>)}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 mt-5 mb-6 pt-4 border-t border-line">
              <Segmented value={view} onChange={setView} items={[{ value: 'scheme', label: 'Схема', icon: Workflow }, { value: 'columns', label: 'Колонки', icon: SquareKanban }]} />
              <div className={cx('flex items-center gap-1.5 h-9 px-3 rounded-full border bg-panel', filter.q ? 'border-violet/40' : 'border-line')}>
                <Search size={15} className="text-ink-3" />
                <input value={filter.q} onChange={(e) => setFilter((f) => ({ ...f, q: e.target.value }))} placeholder="Найти функцию" aria-label="Найти функцию" className="outline-none text-[13px] w-36 bg-transparent" />
                {filter.q && <button onClick={() => setFilter((f) => ({ ...f, q: '' }))} aria-label="Очистить поиск"><X size={14} className="text-ink-3" /></button>}
              </div>
              {versions.length > 0 && <div className="w-40"><Select value={filter.version} onChange={(v) => setFilter((f) => ({ ...f, version: v }))} placeholder="Все версии" options={versions.map((v) => ({ value: v, label: v }))} /></div>}
              {people.length > 0 && <div className="w-48"><Select value={filter.assignee} onChange={(v) => setFilter((f) => ({ ...f, assignee: v }))} placeholder="Все ответственные" options={people.map(([value, label]) => ({ value, label }))} /></div>}
              {filtered && <span className="text-[12.5px] text-ink-3">Найдено: {shown.length}</span>}
            </div>

            {proposals.length > 0 && <Proposals items={proposals} canEdit={map.can_edit} onOpen={open} onVote={vote} onAccept={(item) => setModal({ kind: 'accept', item })} />}

            {!map ? <Spinner /> : !modules.length ? (
              <Empty icon={MapIcon} title="В карте пока нет функций" text={map.can_edit ? 'Вставьте готовый список или начните с первого модуля' : 'Предложите первую'}
                action={map.can_edit && <Button icon={ListPlus} onClick={() => setModal({ kind: 'import' })}>Добавить списком</Button>} />
            ) : view === 'scheme' ? <Scheme modules={modules} match={match} onOpen={open} onStatus={setStatus} />
              : <Columns items={shown} onOpen={open} onStatus={setStatus} onVote={vote} />}
            {map?.can_edit && modules.length > 0 && view === 'scheme' && <div className="flex justify-center pt-5"><Button icon={Plus} onClick={() => setModal({ kind: 'item', item: {} })}>Добавить модуль</Button></div>}
          </Card>
        </>
      )}

      {map && itemId && <RoadmapDrawer key={itemId} item={map.items.find((i) => i.id === itemId)} map={map} modules={modules} userId={user.id} onClose={() => go({ item: null })}
        onOpen={open} onStatus={setStatus} onVote={vote} onChanged={refresh} onEdit={(item) => setModal({ kind: 'item', item })} onAccept={(item) => setModal({ kind: 'accept', item })} />}
      {modal?.kind === 'map' && <MapModal map={modal.map} onClose={() => setModal(null)} onSaved={(m) => { setModal(null); if (m && !m.hidden) setMap(m); reloadList(); go({ map: m?.hidden ? null : m?.id, item: null }); }} />}
      {modal?.kind === 'item' && <ItemModal item={modal.item} mapId={mapId} modules={modules} onClose={() => setModal(null)} onSaved={() => { setModal(null); refresh(); }} />}
      {modal?.kind === 'import' && <ImportModal mapId={mapId} onClose={() => setModal(null)} onSaved={() => { setModal(null); refresh(); }} />}
      {modal?.kind === 'propose' && <ProposeModal mapId={mapId} onClose={() => setModal(null)} onSaved={() => { setModal(null); refresh(); }} />}
      {modal?.kind === 'accept' && <AcceptModal item={modal.item} modules={modules} onClose={() => setModal(null)} onSaved={() => { setModal(null); refresh(); }} />}
    </div>
  );
}

function StatusBar({ counts, tall }) {
  const n = total(counts);
  return (
    <span className={cx('flex-1 flex gap-0.5 w-full rounded-full overflow-hidden bg-line', tall ? 'h-2.5' : 'h-1.5')} aria-hidden="true">
      {n > 0 && Object.entries(STATUS).map(([k, s]) => counts[`n_${k}`] > 0 && <span key={k} className="h-full transition-[width] duration-500" style={{ width: `${(counts[`n_${k}`] / n) * 100}%`, background: s.color }} />)}
    </span>
  );
}

/* ---------- схема ---------- */
function Scheme({ modules, match, onOpen, onStatus }) {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  const wide = width >= 780;
  const plan = useMemo(() => (wide ? layoutRoadmap(modules, width) : null), [modules, width, wide]);
  return (
    <div ref={ref}>
      {width > 0 && (wide ? (
        <div className="relative" style={{ height: plan.height }}>
          <svg className="absolute inset-0 pointer-events-none" width={width} height={plan.height} fill="none" aria-hidden="true">
            {plan.lines.map((l) => <path key={l.key} d={l.d} strokeWidth={l.spine ? 3 : 1.6} strokeLinecap="round" strokeDasharray={l.status === 'idea' ? '3 5' : undefined}
              style={{ stroke: l.spine ? 'var(--color-brand)' : `color-mix(in srgb, ${STATUS[l.status].color} 75%, var(--color-ink-3))` }} />)}
          </svg>
          {plan.nodes.map((n) => (
            <div key={n.item.id} className="absolute" style={{ left: n.x, top: n.y, width: n.w, height: n.h }}>
              {n.type === 'module' ? <ModuleNode module={n.item} onOpen={onOpen} /> : <ItemNode item={n.item} dim={!match(n.item)} onOpen={onOpen} onStatus={onStatus} />}
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-5">
          {modules.map((m) => (
            <section key={m.id}>
              <div className="h-12"><ModuleNode module={m} onOpen={onOpen} /></div>
              <div className="ml-5 pl-4 pt-2 border-l-2 border-brand/30 space-y-2">{m.items.map((i) => <div key={i.id} className="h-[46px]"><ItemNode item={i} dim={!match(i)} onOpen={onOpen} onStatus={onStatus} /></div>)}</div>
            </section>
          ))}
        </div>
      ))}
    </div>
  );
}

function ModuleNode({ module, onOpen }) {
  const need = module.items.filter((i) => i.status !== 'idea');
  return (
    <button onClick={() => onOpen(module)} title="Открыть модуль" className="w-full h-full flex items-center gap-2.5 px-4 rounded-xl bg-forest text-white text-left hover:brightness-125 transition">
      <span className="flex-1 min-w-0 text-[13.5px] leading-[1.2] font-semibold line-clamp-2">{module.title}</span>
      <span className="text-[12px] tabular text-mint" title="Сделано из запланированного">{need.filter((i) => i.status === 'done').length}/{need.length}</span>
    </button>
  );
}

function StatusMenu({ item, onStatus, className }) {
  return (
    <Popover width={190} trigger={({ toggle }) => (
      <button onClick={(e) => { e.stopPropagation(); toggle(); }} title={`${STATUS[item.status].label}. Изменить статус`} aria-label={`${item.title}: ${STATUS[item.status].label}. Изменить статус`} className={cx('grid place-items-center', className)}>
        <span className="size-3.5 rounded-full ring-4 ring-transparent hover:ring-ink/10 transition" style={{ background: STATUS[item.status].color }} />
      </button>
    )}>
      {({ close }) => <div onClick={(e) => e.stopPropagation()}>{Object.entries(STATUS).map(([k, s]) => (
        <MenuItem key={k} checked={item.status === k} onClick={() => { close(); onStatus(item, k); }}><span className="inline-flex items-center gap-2"><span className="size-2.5 rounded-full" style={{ background: s.color }} />{s.label}</span></MenuItem>
      ))}</div>}
    </Popover>
  );
}

function ItemNode({ item, dim, onOpen, onStatus }) {
  const c = STATUS[item.status].color;
  return (
    <div className={cx('w-full h-full flex items-center rounded-xl border-[1.5px] transition', item.status === 'idea' && 'border-dashed', dim && 'opacity-20')}
      style={{ borderColor: `color-mix(in srgb, ${c} 70%, var(--color-ink-3))`, background: `color-mix(in srgb, ${c} ${item.status === 'done' ? 16 : item.status === 'idea' ? 0 : 13}%, var(--color-panel))` }}>
      <StatusMenu item={item} onStatus={onStatus} className="h-11 pl-3 pr-2.5" />
      <button onClick={() => onOpen(item)} title={item.body ? `${item.title}\n\n${item.body}` : item.title} className="flex-1 min-w-0 h-full pr-3 flex items-center gap-2 text-left">
        <span className="flex-1 min-w-0 text-[13px] leading-[1.25] font-medium text-ink line-clamp-2">{item.title}</span>
        {item.priority === 'high' && item.status !== 'done' && <Flag size={13} className="text-red-600 shrink-0" aria-label="Высокий приоритет" />}
        {item.comments_count > 0 && <span className="inline-flex items-center gap-1 text-[11.5px] text-ink-2 tabular shrink-0"><MessageSquare size={12} />{item.comments_count}</span>}
      </button>
    </div>
  );
}

/* ---------- колонки ---------- */
function Columns({ items, onOpen, onStatus, onVote }) {
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  const sort = (s) => (a, b) => (s === 'done' ? (b.done_at || '').localeCompare(a.done_at || '') || a.id - b.id : PRIO_ORDER[a.priority] - PRIO_ORDER[b.priority] || b.votes - a.votes || a.id - b.id);
  return (
    <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-3 items-start">
      {COLUMNS.map((s) => {
        const list = items.filter((i) => i.status === s).sort(sort(s));
        return (
          <section key={s} aria-label={STATUS[s].label} onDragOver={(e) => { e.preventDefault(); setOver(s); }} onDrop={() => { if (drag) onStatus(drag, s); setDrag(null); setOver(null); }}
            className={cx('rounded-2xl bg-canvas p-2 min-h-32 transition-shadow', over === s && drag && 'ring-2 ring-brand')}>
            <h3 className="flex items-center gap-2 px-2 pt-1 pb-2.5 text-[13px] font-semibold"><span className="size-2.5 rounded-full" style={{ background: STATUS[s].color }} />{STATUS[s].label}<span className="text-ink-3 font-normal tabular">{list.length}</span></h3>
            <div className="space-y-2">
              {list.map((i) => (
                <div key={i.id} draggable onDragStart={() => setDrag(i)} onDragEnd={() => { setDrag(null); setOver(null); }} className="rounded-xl border border-line bg-panel p-3 hover:border-line-strong">
                  <button onClick={() => onOpen(i)} className="block w-full text-left"><span className="block text-[11.5px] text-ink-3 truncate">{i.module}</span><span className="block text-[13.5px] leading-snug font-medium mt-0.5">{i.title}</span></button>
                  <div className="flex items-center flex-wrap gap-x-3 gap-y-1 mt-2.5 text-[12px] text-ink-3">
                    <VoteButton item={i} onVote={onVote} />
                    {i.priority === 'high' && s !== 'done' && <span className="inline-flex items-center gap-1 text-red-600"><Flag size={12} />Высокий</span>}
                    {i.version && <span>{i.version}</span>}
                    {i.due_date && s !== 'done' && <span className={cx('inline-flex items-center gap-1', isLate(i) && 'text-red-600')}><CalendarDays size={12} />{fmtDate(i.due_date)}</span>}
                    {i.comments_count > 0 && <span className="inline-flex items-center gap-1 tabular"><MessageSquare size={12} />{i.comments_count}</span>}
                    {i.assignee_id && <Avatar user={{ name: i.assignee_name, color: i.assignee_color }} size={22} ring={false} className="ml-auto" />}
                  </div>
                </div>
              ))}
              {!list.length && <p className="px-2 pb-3 text-[12.5px] text-ink-3">Пусто</p>}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function Proposals({ items, canEdit, onOpen, onVote, onAccept }) {
  return (
    <section className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 mb-6">
      <h3 className="flex items-center gap-2 text-[13.5px] font-semibold"><Lightbulb size={15} className="text-amber-600" />{canEdit ? 'Ждут вашего решения' : 'Предложения на рассмотрении'}</h3>
      {items.map((i) => (
        <div key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5 border-t border-amber-300/50 first-of-type:border-0">
          <button onClick={() => onOpen(i)} className="flex-1 min-w-[200px] text-left"><span className="block text-[13.5px] font-medium">{i.title}</span><span className="block text-[12px] text-ink-2">{i.created_by_name || 'Сотрудник'}{i.comments_count > 0 && `, ${i.comments_count} ${plural(i.comments_count, 'комментарий', 'комментария', 'комментариев')}`}</span></button>
          <VoteButton item={i} onVote={onVote} />
          {canEdit && <Button size="sm" onClick={() => onAccept(i)}>Принять</Button>}
        </div>
      ))}
    </section>
  );
}

/* ---------- формы ---------- */
function useForm(initial) {
  const [f, setF] = useState(initial);
  return [f, (k) => (v) => setF((x) => ({ ...x, [k]: v?.target ? v.target.value : v }))];
}
function FormModal({ title, width = 560, submitLabel = 'Сохранить', onClose, onSubmit, extra, children }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const submit = async () => { setBusy(true); try { await onSubmit(); } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); } };
  return (
    <Modal open onClose={onClose} title={title} width={width} footer={<>{extra && <div className="mr-auto">{extra}</div>}<Button onClick={onClose}>Отмена</Button><Button variant="primary" disabled={busy} onClick={submit}>{submitLabel}</Button></>}>
      <div className="grid sm:grid-cols-2 gap-3.5">{children}</div>
    </Modal>
  );
}
const need = (v, text) => { if (!v?.trim()) throw new Error(text); };
const OutlineField = ({ value, onChange }) => (
  <Field label="Список функций" className="sm:col-span-2" hint="«#» — модуль. [x] сделано, [~] в работе, [ ] запланировано, [?] идея. После тире — описание. В скобках {…} — версия, приоритет, срок.">
    <textarea className="input font-mono text-[12.5px]" rows={12} value={value} onChange={onChange} placeholder={OUTLINE_SAMPLE} />
  </Field>
);

function MapModal({ map, onClose, onSaved }) {
  const { users, user, toast } = useApp();
  const [f, set] = useForm({ title: map?.title || '', description: map?.description || '', project_id: map?.project_id || null, visibility: map?.visibility || 'all', member_ids: map?.member_ids || [], outline: '' });
  const save = async () => {
    need(f.title, 'Укажите название карты');
    const { outline, ...body } = { ...f, project_id: f.project_id ? +f.project_id : null };
    const m = map ? await api.put(`/roadmaps/${map.id}`, body) : await api.post('/roadmaps', { ...body, outline });
    toast(map ? 'Карта сохранена' : 'Карта создана'); onSaved(m);
  };
  const remove = async () => { try { await api.del(`/roadmaps/${map.id}`); toast('Карта удалена в корзину'); onSaved(null); } catch (e) { toast(e.message, 'error'); } };
  return (
    <FormModal title={map ? 'Настройки карты' : 'Новая карта'} width={680} onClose={onClose} onSubmit={save} submitLabel={map ? 'Сохранить' : 'Создать карту'} extra={map && <ConfirmButton onConfirm={remove}>Удалить карту</ConfirmButton>}>
      <Field label="Название"><input className="input" autoFocus value={f.title} onChange={set('title')} placeholder="Например: Мониторинг Сентра" /></Field>
      <Field label="Проект в CRM" hint="Нужен, чтобы создавать задачи из функций"><ProjectSelect value={f.project_id} onChange={set('project_id')} placeholder="—" /></Field>
      <Field label="Описание" className="sm:col-span-2"><input className="input" value={f.description} onChange={set('description')} /></Field>
      <div className="sm:col-span-2">
        <span className="block text-[12px] font-medium text-ink-2 mb-1.5">Кто видит карту</span>
        <Segmented size="sm" className="w-fit" value={f.visibility} onChange={set('visibility')} items={[{ value: 'all', label: 'Все сотрудники' }, { value: 'members', label: 'Только выбранные' }]} />
        {f.visibility === 'members' && <div className="mt-2.5"><UserPicker users={users} value={f.member_ids} onChange={set('member_ids')} placeholder="Выберите сотрудников" exclude={[map?.created_by ?? user.id]} /><p className="text-[11.5px] text-ink-3 mt-1">Автор карты и администраторы видят её всегда</p></div>}
      </div>
      {!map && <OutlineField value={f.outline} onChange={set('outline')} />}
    </FormModal>
  );
}

function ItemModal({ item, mapId, modules, onClose, onSaved }) {
  const { users, toast } = useApp();
  const isFn = !!item.parent_id;
  const [f, set] = useForm({ title: item.title || '', body: item.body || '', parent_id: item.parent_id || null, status: item.status || 'planned', priority: item.priority || 'normal', version: item.version || '', assignee_id: item.assignee_id || null, due_date: item.due_date || '' });
  const save = async () => {
    need(f.title, 'Укажите название');
    const body = isFn ? { ...f, parent_id: +f.parent_id, assignee_id: f.assignee_id ? +f.assignee_id : null } : { title: f.title, body: f.body };
    if (item.id) await api.put(`/roadmap-items/${item.id}`, body); else await api.post(`/roadmaps/${mapId}/items`, body);
    toast(isFn ? 'Функция сохранена' : 'Модуль сохранён'); onSaved();
  };
  return (
    <FormModal title={item.id ? (isFn ? 'Изменить функцию' : 'Изменить модуль') : (isFn ? 'Новая функция' : 'Новый модуль')} onClose={onClose} onSubmit={save}>
      <Field label="Название" className="sm:col-span-2"><input className="input" autoFocus maxLength={160} value={f.title} onChange={set('title')} /></Field>
      <Field label="Описание" className="sm:col-span-2"><textarea className="input" rows={4} value={f.body} onChange={set('body')} /></Field>
      {isFn && <>
        <Field label="Модуль"><Select value={f.parent_id} onChange={(v) => v && set('parent_id')(v)} options={modules.map((m) => ({ value: m.id, label: m.title }))} /></Field>
        <Field label="Статус"><Select value={f.status} onChange={set('status')} options={Object.entries(STATUS).map(([value, s]) => ({ value, label: s.label, color: s.color }))} /></Field>
        <Field label="Приоритет"><Select value={f.priority} onChange={set('priority')} options={Object.entries(PRIORITY).map(([value, label]) => ({ value, label }))} /></Field>
        <Field label="Версия или этап"><input className="input" value={f.version} onChange={set('version')} placeholder="Например: 1.0" /></Field>
        <Field label="Ответственный"><Select value={f.assignee_id} onChange={set('assignee_id')} placeholder="—" options={userOptions(users)} /></Field>
        <Field label="Плановый срок"><input type="date" min="2000-01-01" max="2100-12-31" className="input" value={f.due_date} onChange={set('due_date')} /></Field>
      </>}
    </FormModal>
  );
}

function ImportModal({ mapId, onClose, onSaved }) {
  const { toast } = useApp();
  const [f, set] = useForm({ outline: '', bodies_only: false });
  const save = async () => {
    need(f.outline, 'Вставьте список функций');
    const r = await api.post(`/roadmaps/${mapId}/import`, f);
    if (f.bodies_only) {
      if (!r.updated && !r.same) throw new Error(r.missing ? 'Функций с такими названиями в карте нет' : 'В тексте не нашлось ни одного описания');
      toast(`Обновлено описаний: ${r.updated}${r.missing ? `, нет в карте: ${r.missing}` : ''}`);
      return onSaved();
    }
    if (!r.added && !r.skipped) throw new Error('В тексте не нашлось ни одной функции');
    toast(`Добавлено: ${r.added}${r.skipped ? `, уже были в карте: ${r.skipped}` : ''}`); onSaved();
  };
  return (
    <FormModal title="Добавить списком" width={680} submitLabel={f.bodies_only ? 'Обновить описания' : 'Добавить'} onClose={onClose} onSubmit={save}>
      <OutlineField value={f.outline} onChange={set('outline')} />
      <label className="sm:col-span-2 flex items-start gap-2.5 text-[13.5px] cursor-pointer">
        <input type="checkbox" className="mt-1 accent-[var(--color-brand)]" checked={f.bodies_only} onChange={(e) => set('bodies_only')(e.target.checked)} />
        <span>Только обновить описания<span className="block text-[12.5px] text-ink-3">У функций с такими же названиями заменятся описания. Статусы и обсуждение останутся, новые функции не добавятся</span></span>
      </label>
    </FormModal>
  );
}

function ProposeModal({ mapId, onClose, onSaved }) {
  const { toast } = useApp();
  const [f, set] = useForm({ title: '', body: '' });
  const save = async () => { need(f.title, 'Напишите, что предлагаете'); await api.post(`/roadmaps/${mapId}/propose`, f); toast('Предложение отправлено'); onSaved(); };
  return (
    <FormModal title="Предложить функцию" submitLabel="Отправить" onClose={onClose} onSubmit={save}>
      <Field label="Что добавить" className="sm:col-span-2"><input className="input" autoFocus maxLength={160} value={f.title} onChange={set('title')} /></Field>
      <Field label="Зачем это нужно" className="sm:col-span-2"><textarea className="input" rows={4} value={f.body} onChange={set('body')} /></Field>
    </FormModal>
  );
}

function AcceptModal({ item, modules, onClose, onSaved }) {
  const { toast } = useApp();
  const [f, set] = useForm({ parent_id: modules[0]?.id || null, status: 'planned' });
  const save = async () => { if (!f.parent_id) throw new Error('Сначала добавьте в карту модуль'); await api.post(`/roadmap-items/${item.id}/accept`, { ...f, parent_id: +f.parent_id }); toast('Предложение принято'); onSaved(); };
  return (
    <FormModal title={`Принять: ${item.title}`} submitLabel="Принять" onClose={onClose} onSubmit={save}>
      <Field label="Модуль"><Select value={f.parent_id} onChange={(v) => v && set('parent_id')(v)} options={modules.map((m) => ({ value: m.id, label: m.title }))} /></Field>
      <Field label="Статус"><Select value={f.status} onChange={set('status')} options={Object.entries(STATUS).map(([value, s]) => ({ value, label: s.label, color: s.color }))} /></Field>
    </FormModal>
  );
}
