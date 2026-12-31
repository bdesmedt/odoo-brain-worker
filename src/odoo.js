export function getOdooUrl() {
  const url = process.env.ODOO_URL;
  if (!url) throw new Error('ODOO_URL is required in .env');
  return url.replace(/\/$/, '');
}

export async function odooCall(model, method, body = {}) {
  const apiKey = process.env.ODOO_API_KEY;
  if (!apiKey) {
    throw new Error('ODOO_API_KEY is required in .env');
  }

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`
  };
  if (process.env.ODOO_DB) {
    headers['X-Odoo-Database'] = process.env.ODOO_DB;
  }

  const res = await fetch(`${getOdooUrl()}/json/2/${model}/${method}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });

  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!res.ok) {
    const msg = typeof data === 'object' && data?.message ? data.message : String(data).slice(0, 300);
    const scopeHint =
      res.status === 401 || res.status === 403
        ? ' (On Odoo 20, verify your API key was created with the `rpc` scope enabled.)'
        : '';
    throw new Error(`Odoo API error (${res.status}) on ${model}/${method}: ${msg}${scopeHint}`);
  }
  return data;
}

export function toAbsoluteOdooUrl(urlOrPath) {
  if (!urlOrPath) return getOdooUrl();
  if (/^https?:\/\//i.test(urlOrPath)) return urlOrPath;
  return `${getOdooUrl()}${urlOrPath.startsWith('/') ? '' : '/'}${urlOrPath}`;
}

export function normalizeBase64(val) {
  if (!val) return null;
  if (typeof val === 'string') return val;
  if (typeof val === 'object') {
    return val.data || val.datas || val.base64 || val.raw || null;
  }
  return null;
}

export function searchRead(model, domain = [], fields = ['id', 'name'], { limit = 50, order = 'id desc' } = {}) {
  return odooCall(model, 'search_read', { domain, fields, limit, order });
}

export function createRecords(model, valsList) {
  return odooCall(model, 'create', {
    vals_list: Array.isArray(valsList) ? valsList : [valsList]
  });
}

export function writeRecords(model, ids, vals) {
  return odooCall(model, 'write', {
    ids: Array.isArray(ids) ? ids : [ids],
    vals
  });
}

let cachedNoteSubtypeId = null;
async function getNoteSubtypeId() {
  if (cachedNoteSubtypeId) return cachedNoteSubtypeId;
  const rows = await searchRead('mail.message.subtype', [['name', 'ilike', 'note'], ['internal', '=', true]], ['id', 'name'], { limit: 1, order: 'id asc' });
  cachedNoteSubtypeId = rows[0]?.id || 2;
  return cachedNoteSubtypeId;
}

export async function postHtmlNote(resModel, resId, html) {
  const subtypeId = await getNoteSubtypeId();
  return createRecords('mail.message', {
    model: resModel,
    res_id: Number(resId),
    message_type: 'comment',
    subtype_id: subtypeId,
    body: html
  });
}
