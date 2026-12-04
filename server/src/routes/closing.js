import { all, get, run } from '../db.js';
import { requireRole } from '../auth.js';
import { api, bad, notFound, wrap, idParam } from './shared.js';
import { CONTRACT_SELECT, contractUsage, INVOICE_SELECT, shapeInvoice } from './invoices.js';

import { assignClosing, checkMonth } from '../closing.js';

const managers = requireRole('admin', 'manager');

api.put('/invoices/:id/closing', managers, wrap((req) => {
  const id = idParam(req);
  assignClosing(id, req.body?.month, req.body?.contract_id);
  return { ok: true };
}));

api.put('/documents/:id/diadoc', managers, wrap((req) => {
  const id = idParam(req);
  if (typeof req.body?.sent !== 'boolean') throw bad('Укажите статус отправки');
  const doc = get("SELECT id FROM documents WHERE id = ? AND kind = 'upd' AND xml_file_id IS NOT NULL", id);
  if (!doc) throw notFound();
  run("UPDATE documents SET diadoc_sent_at = CASE WHEN ? THEN COALESCE(diadoc_sent_at, datetime('now')) END WHERE id = ?", Number(req.body.sent), id);
  return { ok: true };
}));

api.get('/closing', managers, wrap((req) => {
  const month = checkMonth(req.query.month);
  const contracts = all(`${CONTRACT_SELECT} ORDER BY c.name, k.title, k.id`);
  const clientByProject = new Map(all('SELECT id, client_id FROM projects').map((p) => [p.id, p.client_id]));
  const clients = new Map(all('SELECT id, name FROM clients ORDER BY name').map((c) => [c.id, c.name]));
  const options = contracts.map((k) => ({ id: k.id, title: k.title || 'Договор № ' + k.id, client_id: k.client_id || clientByProject.get(k.project_id) }));
  const rows = new Map();
  function addRow(clientId, contract) {
    const key = contract ? 'k' + contract.id : 'c' + (clientId || 0);
    if (!rows.has(key)) {
      const row = { key, client_id: clientId, client: clients.get(clientId) || contract?.project_name || 'Без клиента',
        contract_id: contract?.id, contract: contract && (contract.title || 'Договор № ' + contract.id),
        hours: contractUsage(contract || { client_id: clientId, project_id: null, hours_limit: 0, overage_rate: 0 }, month).used_hours, invoices: [] };
      rows.set(key, row);
    }
    return rows.get(key);
  }
  const covered = new Set();
  for (const k of contracts) {
    if ((!k.active && !k.end_date) || (k.start_date && k.start_date.slice(0,7) > month) || (k.end_date && k.end_date.slice(0,7) < month)) continue;
    const clientId = k.client_id || clientByProject.get(k.project_id);
    covered.add(clientId);
    addRow(clientId, k);
  }
  const docs = all(`SELECT d.id, d.kind, d.number, d.invoice_id, d.xml_file_id, d.pdf_file_id, d.docx_file_id, d.diadoc_sent_at
    FROM documents d JOIN invoices i ON i.id = d.invoice_id AND i.client_id = d.client_id
    LEFT JOIN invoice_closings a ON a.invoice_id = i.id
    WHERE d.kind IN ('act','upd') AND COALESCE(a.month, substr(i.date,1,7)) = ? ORDER BY d.id DESC`, month);
  const byInvoice = Map.groupBy(docs, (doc) => doc.invoice_id);
  const byId = new Map(contracts.map((k) => [k.id, k]));
  for (const invoice of all(`SELECT i.*, a.contract_id closing_contract_id FROM (${INVOICE_SELECT}) i LEFT JOIN invoice_closings a ON a.invoice_id = i.id
    WHERE i.cancelled = 0 AND COALESCE(a.month, substr(i.date,1,7)) = ? ORDER BY i.date, i.id`, month)) {
    const k = byId.get(invoice.closing_contract_id);
    const matches = k && (k.client_id || clientByProject.get(k.project_id)) === invoice.client_id;
    addRow(invoice.client_id, matches ? k : null).invoices.push({ ...shapeInvoice(invoice), docs: byInvoice.get(invoice.id) || [] });
  }
  const activeClients = all(`SELECT DISTINCT e.client_id FROM time_entries e LEFT JOIN tasks t ON t.id = e.task_id
    WHERE e.client_id IS NOT NULL AND e.ended_at IS NOT NULL AND
    substr(COALESCE(t.report_date, e.deleted_task_report_date, datetime(e.started_at, '+3 hours')),1,7) = ?`, month);
  for (const { client_id: id } of activeClients) {
    if (!covered.has(id) && !rows.has('c' + id)) {
      const row = addRow(id, null);
      if (!row.hours) rows.delete(row.key);
    }
  }
  return { month, contracts: options, rows: [...rows.values()].sort((a,b) => a.client.localeCompare(b.client, 'ru')) };
}));
