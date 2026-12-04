import { useState } from 'react';
import { todayStr, toDateStr } from '../lib/format';
import { Segmented } from './ui';

// Пресеты периода
function presetRange(p) {
  const d = new Date(); const y = d.getFullYear(), m = d.getMonth();
  if (p === 'month') return [toDateStr(new Date(y, m, 1)), todayStr()];
  if (p === 'prev') return [toDateStr(new Date(y, m - 1, 1)), toDateStr(new Date(y, m, 0))];
  if (p === 'last3' || p === 'last12') return [toDateStr(new Date(y, m - (p === 'last3' ? 2 : 11), 1)), todayStr()];
  if (p === 'quarter') { const q = Math.floor(m / 3) * 3; return [toDateStr(new Date(y, q, 1)), todayStr()]; }
  if (p === 'year') return [toDateStr(new Date(y, 0, 1)), todayStr()];
  return null;
}
export function currentMonthRange() {
  const [from, to] = presetRange('month');
  return { from, to };
}

const fmtRange = ({ from, to }) => [from, to].map((s) => s?.split('-').reverse().join('.')).join(' — ');
export function PeriodPicker({ value, onChange }) {
  const [preset, setPreset] = useState('month');
  const pick = (p) => { setPreset(p); const r = presetRange(p); if (r) onChange({ from: r[0], to: r[1] }); };
  return (
    <div className="flex flex-wrap items-center gap-2" aria-label="Период отчёта">
      <div className="max-w-full overflow-x-auto"><Segmented value={preset} onChange={pick} items={[{ value: 'month', label: 'Этот месяц' }, { value: 'prev', label: 'Прошлый месяц' }, { value: 'quarter', label: 'Текущий квартал' }, { value: 'last3', label: 'Последние 3 месяца' }, { value: 'year', label: 'С начала года' }, { value: 'last12', label: 'Последние 12 месяцев' }, { value: 'custom', label: 'Свои даты' }]} /></div>
      <span className="text-[12px] text-ink-3">{fmtRange(value)}</span>
      {preset === 'custom' && (<>
        <input type="date" aria-label="Начало периода" className="input !w-auto" value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} />
        <span className="text-ink-3">—</span>
        <input type="date" aria-label="Конец периода" className="input !w-auto" value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} />
      </>)}
    </div>
  );
}
