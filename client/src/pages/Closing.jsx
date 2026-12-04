import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp, useLoad } from '../lib/store';
import { api, fileUrl } from '../lib/api';
import { fmtDate, fmtRub, todayStr } from '../lib/format';
import { Button, Card, Field, PageHeader, Spinner } from '../components/ui';
import { InvoiceModal } from './Invoices';

function Assignment({ invoice, row, month, contracts, onClose }) {
  const { toast, bump } = useApp();
  const [period, setPeriod] = useState(month);
  const [contract, setContract] = useState(row.contract_id || '');
  const save = async () => {
    try {
      await api.put('/invoices/' + invoice.id + '/closing', { month: period, contract_id: Number(contract) || null });
      bump(); onClose();
    } catch (e) { toast(e.message, 'error'); }
  };
  return <div className="flex flex-wrap gap-2 items-end mt-2">
    <Field label="Месяц работ"><input className="input" type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>
    <Field label="Договор"><select className="input" value={contract} onChange={(e) => setContract(e.target.value)}>
      <option value="">Без привязки</option>
      {contracts.filter((k) => k.client_id === row.client_id).map((k) => <option key={k.id} value={k.id}>{k.title}</option>)}
    </select></Field>
    <Button size="sm" onClick={save} disabled={!period}>Сохранить</Button><Button size="sm" onClick={onClose}>Отмена</Button>
  </div>;
}

export default function Closing() {
  const [month, setMonth] = useState(todayStr().slice(0,7));
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState(null);
  const { toast, bump } = useApp();
  const { data } = useLoad('/closing?month=' + month);
  const mark = async (doc) => {
    try {
      await api.put('/documents/' + doc.id + '/diadoc', { sent: !doc.diadoc_sent_at });
      bump();
    } catch (e) { toast(e.message, 'error'); }
  };
  const last = new Date(Number(month.slice(0,4)), Number(month.slice(5)), 0).getDate();
  return <div>
    <PageHeader title="Закрытие месяца" subtitle="Работы, счета и закрывающие документы по клиентам и договорам" />
    <Field label="Месяц работ"><input className="input !w-auto mb-4" type="month" value={month} onChange={(e) => {
      if (e.target.value) { setMonth(e.target.value); setEditing(null); }
    }} /></Field>
    <p className="text-sm text-ink-2 mb-4">По умолчанию счёт показан в месяце выставления. Для другого периода или договора нажмите «Указать период и договор».</p>
    {data?.month !== month ? <Spinner /> : !data.rows.length ? <Card className="p-5">За месяц нет договоров, учтённых часов и счетов.</Card> :
      <div className="space-y-3">{data.rows.map((row) => {
        const report = row.contract_id ? `contract=${row.contract_id}&month=${month}` : `client_id=${row.client_id}&from=${month}-01&to=${month}-${last}`;
        return <Card key={row.key} className="p-4">
          <div className="flex flex-wrap items-center gap-3"><strong>{row.client}</strong>
            <span>{row.contract || 'Без привязки к договору'}</span>
            <span className="text-ink-3">{row.contract_id ? 'По договору' : 'Всего по клиенту'} · {row.hours} ч</span>
            {(row.client_id || row.contract_id) && <a className="chip" href={'/report/client?' + report} target="_blank" rel="noreferrer">Отчёт о работах</a>}
            {row.client_id && <Button size="sm" onClick={() => setDraft({ client_id: row.client_id, closing_month: month, closing_contract_id: row.contract_id })}>Выставить счёт</Button>}
          </div>
          {!row.invoices.length && <p className="text-sm text-ink-3 mt-2">Счёт за этот период пока не привязан.</p>}
          {row.invoices.map((i) => <div key={i.id} className="border-t border-line mt-3 pt-3 text-sm">
            <div className="flex flex-wrap items-center gap-3">
              <Link className="text-violet" to={'/finance/invoices?open=' + i.id}>Счёт № {i.number} от {fmtDate(i.date)}</Link>
              <span>{fmtRub(i.total)} · оплачено {fmtRub(i.paid)} · остаток {fmtRub(i.debt)}</span>
              <button className="chip" onClick={() => setEditing(i.id)}>Указать период и договор</button>
            </div>
            {editing === i.id && <Assignment invoice={i} row={row} month={month} contracts={data.contracts} onClose={() => setEditing(null)} />}
            {!i.docs.length && <Link className="text-violet inline-block mt-2" to={'/finance/invoices?open=' + i.id}>Сформировать акт или УПД</Link>}
            {i.docs.map((d) => <div key={d.id} className="flex items-center flex-wrap gap-3 mt-2">
              <span>{d.kind === 'upd' ? 'УПД' : 'Акт'} № {d.number}</span>
              {d.kind === 'act' && (d.pdf_file_id || d.docx_file_id) && <a className="chip" href={fileUrl(d.pdf_file_id || d.docx_file_id)}>Скачать акт</a>}
              {d.xml_file_id && <><a className="chip" href={fileUrl(d.xml_file_id)}>Скачать XML</a>
                {d.diadoc_sent_at && <span>Отправлено в Диадоке · {fmtDate(d.diadoc_sent_at)}</span>}
                <button className="chip" onClick={() => mark(d)}>{d.diadoc_sent_at ? 'Снять отметку' : 'Отметить отправку в Диадоке'}</button></>}
            </div>)}
          </div>)}
        </Card>;
      })}</div>}
    {draft && <InvoiceModal invoice={draft} onClose={() => setDraft(null)} onSaved={() => bump()} />}
  </div>;
}
