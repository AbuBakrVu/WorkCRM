import { get, run } from './db.js';
import { bad, notFound } from './routes/shared.js';

export function checkMonth(value) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value || '')) throw bad('Выберите месяц');
  return value;
}
const closingContract = `SELECT k.*, COALESCE(k.client_id, p.client_id) owner_client
  FROM support_contracts k LEFT JOIN projects p ON p.id = k.project_id`;

export function assignClosing(id, period, contractId) {
  const invoice = get('SELECT client_id FROM invoices WHERE id = ?', id);
  if (!invoice) throw notFound();
  const month = checkMonth(period);
  const contract = contractId ?? null;
  if (contract !== null && !get(`SELECT 1 FROM (${closingContract}) WHERE id = ? AND owner_client = ?`, contract, invoice.client_id)) {
    throw bad('Выберите договор этого клиента');
  }
  run(`INSERT INTO invoice_closings(invoice_id, month, contract_id) VALUES(?,?,?)
    ON CONFLICT(invoice_id) DO UPDATE SET month = excluded.month, contract_id = excluded.contract_id`, id, month, contract);
}
