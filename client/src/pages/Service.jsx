import { useState } from 'react';
import { ChevronLeft, ChevronRight, Clock, FileClock, Pencil, Plus, Receipt, Wallet, Wrench } from 'lucide-react';
import { useApp, useLoad } from '../lib/store';
import { fmtMoney, fmtRub, todayStr } from '../lib/format';
import { Button, Card, Empty, PageHeader, Spinner, Stat, StatusDot, cx } from '../components/ui';
import { ContractDrawer, ContractModal, UsageBar, monthLabel, shiftMonth } from '../components/Contracts';
import { InvoiceModal } from './Invoices';

// Состояние месяца по договору: что ещё нужно сделать, чтобы закрыть его
function monthState(row) {
  const invoices = row?.invoices || [];
  if (!invoices.length) return { key: 'bill', label: 'Нужен счёт', color: 'var(--color-st-stuck)' };
  if (invoices.some((i) => i.debt > 0)) return { key: 'pay', label: 'Ждём оплату', color: 'var(--color-st-progress)' };
  if (invoices.some((i) => !i.docs.length)) return { key: 'act', label: 'Нужен акт', color: 'var(--color-st-review)' };
  return { key: 'done', label: 'Закрыт', color: 'var(--color-st-done)' };
}

// Черновик счёта: абонплата и, если есть, часы сверх лимита
function draftInvoice(k, row, month) {
  const items = [{ name: `${k.title || 'Абонентское обслуживание'}, ${monthLabel(month)}`, unit: 'мес', qty: 1, price: k.monthly_fee }];
  if (k.usage.over_amount > 0) items.push({ name: `Работы сверх лимита (${String(k.usage.over_hours).replace('.', ',')} ч), ${monthLabel(month)}`, unit: 'усл', qty: 1, price: k.usage.over_amount });
  // Абонплата фиксированная: НДС выделяется внутри суммы, итог счёта не меняется
  return { client_id: row.client_id, vat_mode: 'included', ...(k.deal_company_id ? { company_id: k.deal_company_id } : {}), closing_month: month, closing_contract_id: k.id, title: `Обслуживание, ${monthLabel(month)}`, items };
}

export default function Service() {
  const { isManager } = useApp();
  const [month, setMonth] = useState(() => todayStr().slice(0, 7));
  const { data: contracts, reload } = useLoad(`/contracts?month=${month}`, [month]);
  const { data: closing, reload: reloadClosing } = useLoad(isManager ? `/closing?month=${month}` : null, [month]);
  const [form, setForm] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [draft, setDraft] = useState(null);
  if (!contracts || (isManager && closing?.month !== month)) return <Spinner />;

  const rowOf = Object.fromEntries((closing?.rows || []).filter((r) => r.contract_id).map((r) => [r.contract_id, r]));
  const inMonth = contracts.filter((k) => (isManager ? rowOf[k.id] : k.active));
  const states = inMonth.map((k) => monthState(rowOf[k.id]).key);
  const invoices = inMonth.flatMap((k) => rowOf[k.id]?.invoices || []);
  const sum = (list, f) => list.reduce((a, x) => a + (f(x) || 0), 0);

  return (
    <div>
      <PageHeader title="Абонентское обслуживание" subtitle="Договоры, часы, счета и оплата за месяц"
        actions={isManager && <Button variant="primary" icon={Plus} onClick={() => setForm({})}>Новый договор</Button>} />
      <div className="flex items-center gap-2 mb-4">
        <button className="chip !px-2.5" title="Предыдущий месяц" onClick={() => setMonth((m) => shiftMonth(m, -1))}><ChevronLeft size={16} /></button>
        <div className="min-w-36 text-center text-[15px] font-semibold capitalize">{monthLabel(month)}</div>
        <button className="chip !px-2.5" title="Следующий месяц" onClick={() => setMonth((m) => shiftMonth(m, 1))}><ChevronRight size={16} /></button>
      </div>
      {isManager && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
          <Stat featured icon={Wrench} label="Абонплата за месяц" value={fmtMoney(sum(inMonth, (k) => k.monthly_fee))} sub={`Договоров: ${inMonth.length}`} />
          <Stat icon={Receipt} label="Нужно выставить счёт" value={states.filter((s) => s === 'bill').length} tone={states.includes('bill') ? 'red' : undefined} sub="договоров без счёта за месяц" />
          <Stat icon={Wallet} label="Ждём оплату" value={fmtMoney(sum(invoices, (i) => i.debt))} sub={`Оплачено: ${fmtMoney(sum(invoices, (i) => i.paid))}`} />
          <Stat icon={Clock} label="Сверх лимита" value={fmtMoney(sum(inMonth, (k) => k.usage.over_amount))} sub="работы для доплаты" />
        </div>
      )}
      {!inMonth.length ? <Card><Empty icon={FileClock} title="За этот месяц договоров нет" text="Добавьте договор: CRM посчитает часы по задачам и заявкам и покажет, кому пора выставить счёт" /></Card> : (
        <Card className="overflow-x-auto">
          <table className="w-full">
            <thead><tr className="bg-canvas/60 border-b border-line">
              <th className="th">Клиент</th><th className="th">Часы за месяц</th>
              {isManager && <><th className="th text-right">Абонплата</th><th className="th text-right">Сверх лимита</th><th className="th">Состояние месяца</th><th className="th" /></>}
            </tr></thead>
            <tbody>
              {inMonth.map((k) => {
                const st = monthState(rowOf[k.id]);
                return (
                  <tr key={k.id} onClick={() => setOpenId(k.id)} className="border-b border-line last:border-0 hover:bg-canvas/50 cursor-pointer">
                    <td className="td"><div className="text-ink font-medium">{k.client_name || k.project_name}</div><div className="text-[11.5px] text-ink-3">{k.title || 'Абонентское обслуживание'}</div></td>
                    <td className="td"><UsageBar usage={k.usage} limit={k.hours_limit} /></td>
                    {isManager && <>
                      <td className="td text-right tabular">{k.monthly_fee ? fmtRub(k.monthly_fee) : '—'}</td>
                      <td className={cx('td text-right tabular', k.usage.over_hours > 0 && 'text-red-600 font-semibold')}>{k.usage.over_hours > 0 ? fmtRub(k.usage.over_amount) : '—'}</td>
                      <td className="td"><StatusDot color={st.color} label={st.label} /></td>
                      <td className="td text-right" onClick={(e) => e.stopPropagation()}>
                        <span className="inline-flex items-center gap-1.5">
                          {st.key === 'bill' && <Button size="sm" variant="primary" onClick={() => setDraft(draftInvoice(k, rowOf[k.id], month))}>Выставить счёт</Button>}
                          <button title="Изменить договор" onClick={() => setForm(k)} className="size-8 grid place-items-center rounded-full hover:bg-canvas text-ink-2"><Pencil size={14} /></button>
                        </span>
                      </td>
                    </>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
      {form && <ContractModal k={form} onClose={() => setForm(null)} onSaved={() => { reload(); reloadClosing?.(); }} />}
      {draft && <InvoiceModal invoice={draft} onClose={() => setDraft(null)} onSaved={() => { reload(); reloadClosing?.(); }} />}
      <ContractDrawer id={openId} month={month} onClose={() => setOpenId(null)} />
    </div>
  );
}
