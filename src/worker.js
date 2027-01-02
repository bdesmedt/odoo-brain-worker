import 'dotenv/config';
import crypto from 'node:crypto';
import http from 'node:http';
import { extractText } from 'unpdf';
import * as XLSX from 'xlsx';
import { createRecords, getOdooUrl, normalizeBase64, postHtmlNote, searchRead, toAbsoluteOdooUrl, writeRecords } from './odoo.js';
import { detectArticleConflict, extractInboxProposal } from './ai.js';
import { renderMobileAppHtml } from './mobile-app.js';

const PORT = Number(process.env.PORT || 3000);
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS || 20_000);

const numEnv = (key) => (process.env[key] ? Number(process.env[key]) : null);
const listEnv = (key) =>
  (process.env[key] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const INBOX_PROJECT_ID = numEnv('ODOO_INBOX_PROJECT_ID');
const STAGES = {
  inbox: numEnv('ODOO_STAGE_INBOX'),
  review: numEnv('ODOO_STAGE_REVIEW'),
  approved: numEnv('ODOO_STAGE_APPROVED'),
  docsOnly: numEnv('ODOO_STAGE_DOCS_ONLY'),
  done: numEnv('ODOO_STAGE_DONE')
};

const ACTION_TAGS = {
  APPEND: numEnv('ODOO_TAG_APPEND'),
  DOCS_ONLY: numEnv('ODOO_TAG_DOCS_ONLY'),
  NEW_ARTICLE: numEnv('ODOO_TAG_NEW_ARTICLE')
};

const FOLLOWUP_TAGS = {
  TASK: numEnv('ODOO_TAG_ACTION_TASK'),
  QUOTE: numEnv('ODOO_TAG_ACTION_QUOTE'),
  REMINDER: numEnv('ODOO_TAG_ACTION_REMINDER')
};

const KNOWLEDGE_INTERNAL_ID = numEnv('ODOO_KNOWLEDGE_INTERNAL_ID');
const KNOWLEDGE_PLAYBOOKS_ID = numEnv('ODOO_KNOWLEDGE_PLAYBOOKS_ID');
const KNOWLEDGE_CLIENTS_ID = numEnv('ODOO_KNOWLEDGE_CLIENTS_ID');
const DOCS_INTERNAL_FOLDER_ID = numEnv('ODOO_DOCS_INTERNAL_FOLDER_ID');
const DOCS_CLIENTS_FOLDER_ID = numEnv('ODOO_DOCS_CLIENTS_FOLDER_ID');

const SOURCE_PROJECT_IDS = listEnv('ODOO_SOURCE_PROJECT_IDS').map(Number).filter(Boolean);
const TAG_TO_BRAIN = numEnv('ODOO_TAG_TO_BRAIN');
const TAG_IN_BRAIN = numEnv('ODOO_TAG_IN_BRAIN');
const SIGNATURE_PATTERNS = listEnv('SIGNATURE_STRIP_PATTERNS').map((p) => p.toLowerCase());

// ---------- HTML & MARKDOWN HELPERS ----------
function escapeHtml(s = '') {
  return String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function htmlToCleanText(html = '') {
  if (!html) return '';
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/gi, '\n## $1\n')
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1')
    .replace(/<tr[^>]*>([\s\S]*?)<\/tr>/gi, '\n$1')
    .replace(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi, ' | $1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|blockquote|table|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&euro;/gi, '€')
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function formatInlineMd(escapedLine) {
  return escapedLine
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/`(.+?)`/g, '<code>$1</code>');
}

const isTableRow = (l) => /^\|.+\|$/.test(l);
const isTableSep = (l) => /^\|[\s:|-]+\|$/.test(l) && l.includes('-');
const parseTableCells = (l) =>
  l
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => formatInlineMd(c.trim()));

function mdToOdooHtml(md = '') {
  const rawLines = escapeHtml(md).split('\n');
  const out = [];
  let listType = null;
  const closeList = () => {
    if (listType) {
      out.push('</ul>');
      listType = null;
    }
  };

  let i = 0;
  while (i < rawLines.length) {
    const line = rawLines[i].trim();
    if (!line) { closeList(); i++; continue; }
    if (/^(-{3,}|\*{3,})$/.test(line)) { closeList(); out.push('<hr/>'); i++; continue; }

    if (isTableRow(line) && i + 1 < rawLines.length && isTableSep(rawLines[i + 1].trim())) {
      closeList();
      const headers = parseTableCells(line);
      i += 2;
      const rows = [];
      while (i < rawLines.length && isTableRow(rawLines[i].trim())) {
        rows.push(parseTableCells(rawLines[i].trim()));
        i++;
      }
      out.push(
        `<table class="table table-bordered"><thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`
      );
      continue;
    }

    const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      closeList();
      const level = hMatch[1].length;
      if (level === 1 && out.length === 0) { i++; continue; }
      const tag = level <= 2 ? 'h3' : 'h4';
      out.push(`<${tag}>${formatInlineMd(hMatch[2].trim())}</${tag}>`);
      i++;
      continue;
    }

    const checkMatch = line.match(/^[-*•]\s+\[([ xX])\]\s+(.+)$/);
    if (checkMatch) {
      if (listType !== 'checklist') { closeList(); out.push('<ul class="o_checklist">'); listType = 'checklist'; }
      const checked = checkMatch[1].toLowerCase() === 'x';
      out.push(`<li${checked ? ' class="o_checked"' : ''}>${formatInlineMd(checkMatch[2])}</li>`);
      i++;
      continue;
    }

    if (/^[-*•]\s+/.test(line)) {
      if (listType !== 'ul') { closeList(); out.push('<ul>'); listType = 'ul'; }
      out.push(`<li>${formatInlineMd(line.replace(/^[-*•]\s+/, ''))}</li>`);
      i++;
      continue;
    }

    closeList();
    out.push(`<p>${formatInlineMd(line)}</p>`);
    i++;
  }
  closeList();
  return out.join('\n');
}

function cleanSubject(subject = '') {
  return String(subject)
    .replace(/^(?:\s*(?:fw|fwd|re|antw|voltooid|completed)\s*:\s*)+/gi, '')
    .trim() || subject;
}

function stripSignatures(text = '') {
  return String(text)
    .split('\n')
    .filter((line) => {
      const t = line.trim();
      if (/^\|[\s|]*$/.test(t)) return false;
      const low = t.toLowerCase();
      if (SIGNATURE_PATTERNS.some((p) => p && low.includes(p))) return false;
      return true;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function prependDatedSection(existingBody = '', newBlockHtml = '') {
  const html = String(existingBody || '').trim();
  if (!html) return newBlockHtml;
  const alertMatch = html.match(/<div[^>]*class="[^"]*alert[^"]*"[^>]*>[\s\S]*?<\/div>/i);
  if (alertMatch && alertMatch.index < 500) {
    const pos = alertMatch.index + alertMatch[0].length;
    return `${html.slice(0, pos)}\n${newBlockHtml}\n${html.slice(pos)}`;
  }
  const hMatch = html.match(/<\/h[12]>/i);
  if (hMatch && hMatch.index < 300) {
    const pos = hMatch.index + hMatch[0].length;
    return `${html.slice(0, pos)}\n${newBlockHtml}\n${html.slice(pos)}`;
  }
  return `${newBlockHtml}\n${html}`;
}

// ---------- ATTACHMENT EXTRACTION (PDF, EXCEL, IMAGES / SCREENSHOTS) ----------
function detectImageMime(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif';
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

function getImageDimensions(buf, mime) {
  if (!buf) return null;
  try {
    if (mime === 'image/png' && buf.length >= 24) {
      return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    }
    if (mime === 'image/gif' && buf.length >= 10) {
      return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    }
    if (mime === 'image/jpeg' && buf.length >= 16) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        if (marker === 0xd9 || marker === 0xda) break;
        const isSof =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
        if (isSof) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
        const len = buf.readUInt16BE(i + 2);
        if (len < 2) break;
        i += 2 + len;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function isSignatureImage(att, buf = null) {
  const name = String(att.name || '').toLowerCase();
  const declaredMime = String(att.mimetype || '').toLowerCase();
  const detectedMime = buf ? detectImageMime(buf) : null;
  const mime = detectedMime || declaredMime;
  if (!mime.startsWith('image/')) return false;

  const size = buf ? buf.length : att.file_size || 0;
  const dims = buf ? getImageDimensions(buf, detectedMime) : null;

  if (/^(outlook-|logo|icon|banner|signature)[\w.-]*\.(png|jpe?g|gif|webp)$/.test(name)) return true;
  if (dims && (dims.w < 140 || dims.h < 100 || (dims.w / dims.h > 4 && dims.h < 180))) return true;

  if (/(screenshot|screen\s*shot|schermafbeelding|whatsapp|photo|foto|pxl_|img_\d)/i.test(name)) {
    return size < 12_000;
  }
  if (/^(image\d*|img\d*)\.(png|jpe?g|gif|webp)$/.test(name)) return size < 60_000;
  if (size < 40_000) return true;
  return false;
}

function isExcelAttachment(att) {
  const name = String(att.name || '').toLowerCase();
  const mime = String(att.mimetype || '').toLowerCase();
  return /\.(xlsx|xls|xlsm|csv|ods)$/.test(name) || /spreadsheet|excel|text\/csv/.test(mime);
}

function extractExcelPreview(buffer, filename) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const parts = [`Excel file: ${filename} (${wb.SheetNames.length} sheet(s): ${wb.SheetNames.join(', ')})`];
  for (const sheetName of wb.SheetNames.slice(0, 5)) {
    const sheet = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    const nonEmpty = rows.filter((r) => r.some((c) => String(c).trim() !== ''));
    const headRows = nonEmpty.slice(0, 25).map((r) => r.slice(0, 12).join(' | '));
    const tailRows = nonEmpty.length > 25 ? nonEmpty.slice(-5).map((r) => r.slice(0, 12).join(' | ')) : [];
    parts.push(
      `[Sheet "${sheetName}" — ${nonEmpty.length} non-empty rows]\n${headRows.join('\n')}${
        tailRows.length ? `\n...\n[Last rows / totals]\n${tailRows.join('\n')}` : ''
      }`
    );
  }
  return parts.join('\n\n').slice(0, 8000);
}

async function fetchTaskAttachments(taskId) {
  const all = await searchRead(
    'ir.attachment',
    [['res_model', '=', 'project.task'], ['res_id', '=', taskId]],
    ['id', 'name', 'datas', 'mimetype', 'file_size'],
    { limit: 30 }
  );
  return all
    .map((att) => ({ ...att, datas: normalizeBase64(att.datas) }))
    .filter((att) => {
      if (!att.datas) return false;
      const isImg = String(att.mimetype || '').toLowerCase().startsWith('image/') || /\.(png|jpe?g|gif|webp)$/i.test(att.name || '');
      const buf = isImg ? Buffer.from(att.datas, 'base64') : null;
      return !isSignatureImage(att, buf);
    });
}

// ---------- DYNAMIC ODOO METADATA CACHES ----------
let metaCache = { ts: 0, data: null };
async function loadOdooMeta(force = false) {
  if (!force && metaCache.data && Date.now() - metaCache.ts < 10 * 60_000) return metaCache.data;

  const [users, products, models, actTypes, playbooks, internalDocs] = await Promise.all([
    searchRead('res.users', [['share', '=', false], ['active', '=', true]], ['id', 'name', 'login'], { limit: 50, order: 'name asc' }),
    searchRead('product.product', [['sale_ok', '=', true], ['active', '=', true]], ['id', 'name', 'list_price'], { limit: 60, order: 'id desc' }),
    searchRead('ir.model', [['model', 'in', ['res.partner', 'project.task']]], ['id', 'model'], { limit: 5 }),
    searchRead('mail.activity.type', [['category', 'in', ['default', 'phonecall', 'meeting']]], ['id', 'name', 'category'], { limit: 15, order: 'id asc' }),
    KNOWLEDGE_PLAYBOOKS_ID
      ? searchRead('knowledge.article', [['parent_id', '=', KNOWLEDGE_PLAYBOOKS_ID], ['active', '=', true]], ['id', 'name'], { limit: 30, order: 'name asc' })
      : Promise.resolve([]),
    DOCS_INTERNAL_FOLDER_ID
      ? searchRead('documents.document', [['folder_id', '=', DOCS_INTERNAL_FOLDER_ID], ['type', '=', 'folder']], ['id', 'name', 'access_internal'], { limit: 30, order: 'name asc' })
      : Promise.resolve([])
  ]);

  const modelIds = Object.fromEntries(models.map((m) => [m.model, m.id]));
  const actTypeByName = {};
  for (const t of actTypes) {
    if (t.category === 'phonecall') actTypeByName.Call = t.id;
    else if (t.category === 'meeting') actTypeByName.Meeting = t.id;
    else if (/email/i.test(t.name)) actTypeByName.Email = t.id;
    else if (/to-?do/i.test(t.name) && !actTypeByName['To-Do']) actTypeByName['To-Do'] = t.id;
  }

  metaCache = {
    ts: Date.now(),
    data: { users, products, modelIds, actTypeByName, playbooks, internalDocs }
  };
  return metaCache.data;
}

let catalogCache = { ts: 0, items: [] };
async function loadClientCatalog(force = false) {
  if (!force && catalogCache.items.length > 0 && Date.now() - catalogCache.ts < 5 * 60_000) {
    return catalogCache.items;
  }

  const byCode = new Map();
  if (KNOWLEDGE_INTERNAL_ID || DOCS_INTERNAL_FOLDER_ID) {
    byCode.set('INTERNAL', {
      code: 'INTERNAL',
      name: 'Internal Company Knowledge',
      knowledge_id: KNOWLEDGE_INTERNAL_ID,
      docs_folder_id: DOCS_INTERNAL_FOLDER_ID,
      docs_name: 'Internal'
    });
  }
  if (KNOWLEDGE_PLAYBOOKS_ID) {
    byCode.set('PLAYBOOKS', {
      code: 'PLAYBOOKS',
      name: 'Shared Playbooks & Procedures',
      knowledge_id: KNOWLEDGE_PLAYBOOKS_ID,
      docs_folder_id: DOCS_INTERNAL_FOLDER_ID,
      docs_name: 'Internal'
    });
  }

  const [kClients, dClients] = await Promise.all([
    KNOWLEDGE_CLIENTS_ID
      ? searchRead('knowledge.article', [['parent_id', '=', KNOWLEDGE_CLIENTS_ID], ['active', '=', true]], ['id', 'name'], { limit: 250, order: 'name asc' })
      : Promise.resolve([]),
    DOCS_CLIENTS_FOLDER_ID
      ? searchRead('documents.document', [['folder_id', '=', DOCS_CLIENTS_FOLDER_ID], ['type', '=', 'folder']], ['id', 'name'], { limit: 250, order: 'name asc' })
      : Promise.resolve([])
  ]);

  for (const k of kClients) {
    const code = String(k.name || '').match(/^(\d{4})\b/)?.[1] || `K${k.id}`;
    byCode.set(code, { code, name: k.name, knowledge_id: k.id, docs_folder_id: null, docs_name: null });
  }
  for (const d of dClients) {
    const code = String(d.name || '').match(/^(\d{4})\b/)?.[1] || null;
    if (!code) continue;
    const entry = byCode.get(code) || { code, name: d.name, knowledge_id: null, docs_folder_id: null, docs_name: null };
    entry.docs_folder_id = d.id;
    entry.docs_name = d.name;
    byCode.set(code, entry);
  }

  catalogCache = { ts: Date.now(), items: [...byCode.values()] };
  return catalogCache.items;
}

function resolveUser(hint, users) {
  const low = String(hint || '').trim().toLowerCase();
  return (
    users.find((u) => u.name.toLowerCase() === low || u.name.toLowerCase().startsWith(low)) ||
    users.find((u) => u.name.toLowerCase().includes(low) || (u.login || '').toLowerCase().includes(low)) ||
    users[0] ||
    null
  );
}

function baseClientName(entry) {
  return String(entry?.name || '')
    .replace(/^\d{4}\s*[·|-]\s*/, '')
    .replace(/\b(b\.?v\.?|inc\.?|ltd\.?|llc|groep|holding|v\.?o\.?f\.?)\b/gi, '')
    .trim();
}

async function findClientPartner(entry) {
  if (!entry || entry.code === 'INTERNAL' || entry.code === 'PLAYBOOKS') return null;
  const name = baseClientName(entry);
  if (!name) return null;
  const rows = await searchRead('res.partner', [['is_company', '=', true], ['name', 'ilike', name]], ['id', 'name'], { limit: 5, order: 'id asc' });
  return rows[0] || null;
}

async function findClientProject(entry, partnerId = null) {
  if (!entry || entry.code === 'INTERNAL' || entry.code === 'PLAYBOOKS') return null;
  const name = baseClientName(entry);
  const candidates = [];
  if (partnerId) {
    candidates.push(
      ...(await searchRead('project.project', [['active', '=', true], ['partner_id', '=', partnerId], ['id', '!=', INBOX_PROJECT_ID]], ['id', 'name'], { limit: 10 }))
    );
  }
  if (name) {
    for (const p of await searchRead('project.project', [['active', '=', true], ['name', 'ilike', name], ['id', '!=', INBOX_PROJECT_ID]], ['id', 'name'], { limit: 10 })) {
      if (!candidates.some((c) => c.id === p.id)) candidates.push(p);
    }
  }
  return candidates.find((p) => !/\[TEST\]|TEMPLATE|SJABLOON|Brain/i.test(p.name || '')) || null;
}

async function resolveTargetKnowledge(entry, hint, meta) {
  if (!entry?.knowledge_id) return null;
  if (entry.code === 'INTERNAL') return { id: entry.knowledge_id, name: entry.name };
  if (entry.code === 'PLAYBOOKS') {
    const low = (hint || '').toLowerCase();
    const match = meta.playbooks.find((p) => p.name.toLowerCase() === low || (low.length >= 4 && p.name.toLowerCase().includes(low)));
    return match ? { id: match.id, name: match.name } : { id: entry.knowledge_id, name: entry.name };
  }

  const subs = await searchRead(
    'knowledge.article',
    [['parent_id', 'child_of', entry.knowledge_id], ['id', '!=', entry.knowledge_id], ['active', '=', true]],
    ['id', 'name'],
    { limit: 30, order: 'name asc' }
  );
  const low = (hint || '').toLowerCase();
  const numPrefix = low.match(/^(\d{2})\b/)?.[1];
  const matched =
    subs.find((a) => low.length > 3 && String(a.name || '').toLowerCase().includes(low)) ||
    (numPrefix ? subs.find((a) => String(a.name || '').trim().startsWith(numPrefix)) : null) ||
    subs.find((a) => /90\b|besluit|decision|notes/i.test(a.name || ''));

  if (matched) return { id: matched.id, name: matched.name };
  return { id: null, name: '90 Decisions & Notes (will be created)' };
}

async function resolveDocumentsFolder(entry, hint, meta) {
  if (!entry?.docs_folder_id) return null;
  const folders =
    entry.code === 'INTERNAL' || entry.code === 'PLAYBOOKS'
      ? meta.internalDocs
      : await searchRead('documents.document', [['folder_id', '=', entry.docs_folder_id], ['type', '=', 'folder']], ['id', 'name', 'access_internal'], { limit: 30, order: 'name asc' });

  const low = (hint || '').toLowerCase();
  const prefix = low.slice(0, 2);
  const chosen =
    folders.find((f) => f.name.toLowerCase() === low) ||
    folders.find((f) => /^\d{2}$/.test(prefix) && f.name.startsWith(prefix)) ||
    folders.find((f) => low.length >= 4 && f.name.toLowerCase().includes(low)) ||
    folders[0];

  if (chosen) {
    return { id: chosen.id, label: `${entry.docs_name || entry.name} › ${chosen.name}`, access: chosen.access_internal || 'edit' };
  }
  return { id: entry.docs_folder_id, label: entry.docs_name || entry.name, access: 'edit' };
}

// ---------- PHASE 0: PULL TAGGED TASKS FROM SOURCE PROJECTS ----------
const failCounts = new Map();

async function pullTaggedTasks() {
  if (!SOURCE_PROJECT_IDS.length || !TAG_TO_BRAIN) return [];
  const tasks = await searchRead(
    'project.task',
    [['project_id', 'in', SOURCE_PROJECT_IDS], ['tag_ids', 'in', [TAG_TO_BRAIN]]],
    ['id', 'name', 'description', 'project_id'],
    { limit: 10, order: 'write_date asc' }
  );
  const pulled = [];
  const odooUrl = getOdooUrl();

  for (const src of tasks) {
    const pid = Array.isArray(src.project_id) ? src.project_id[0] : src.project_id;
    const pname = Array.isArray(src.project_id) ? src.project_id[1] : `Project #${pid}`;
    const newIds = await createRecords('project.task', {
      name: src.name,
      project_id: INBOX_PROJECT_ID,
      stage_id: STAGES.inbox,
      description: `<p><small>From <strong>${escapeHtml(pname)}</strong> (<a href="${odooUrl}/odoo/project/${pid}/tasks/${src.id}">Task #${src.id}</a>)</small></p>${src.description || ''}`
    });
    const newId = Array.isArray(newIds) ? newIds[0] : newIds;

    const atts = await fetchTaskAttachments(src.id);
    for (const att of atts) {
      await createRecords('ir.attachment', {
        name: att.name,
        datas: att.datas,
        mimetype: att.mimetype || 'application/octet-stream',
        res_model: 'project.task',
        res_id: newId
      });
    }

    const tagOps = [[3, TAG_TO_BRAIN]];
    if (TAG_IN_BRAIN) tagOps.push([4, TAG_IN_BRAIN]);
    await writeRecords('project.task', [src.id], { tag_ids: tagOps });
    await postHtmlNote('project.task', src.id, `<p>🧠 Sent to Odoo Brain Inbox: <a href="${odooUrl}/odoo/project/${INBOX_PROJECT_ID}/tasks/${newId}">Task #${newId}</a> (${atts.length} attachment(s)).</p>`);
    pulled.push({ source_task_id: src.id, brain_task_id: newId });
  }
  return pulled;
}

// ---------- PHASE A: INBOX -> REVIEW ----------
async function prepareProposals() {
  const tasks = await searchRead(
    'project.task',
    [['project_id', '=', INBOX_PROJECT_ID], ['stage_id', '=', STAGES.inbox], ['state', 'not in', ['1_done', '1_canceled']]],
    ['id', 'name', 'description', 'create_date'],
    { limit: 15, order: 'create_date asc' }
  );
  if (!tasks.length) return [];

  const [catalog, meta] = await Promise.all([loadClientCatalog(), loadOdooMeta()]);
  const odooUrl = getOdooUrl();
  const prepared = [];

  for (const task of tasks) {
    try {
      let bodyText = htmlToCleanText(task.description || '');
      const authorMatch = bodyText.match(/Quick note[^—\n]*—\s*([A-Za-zÀ-ÿ ]+?)\s*\(/i);
      const defaultAuthor = authorMatch ? authorMatch[1].trim() : (meta.users[0]?.name || 'Team');

      if (bodyText.length < 30) {
        const msgs = await searchRead(
          'mail.message',
          [['model', '=', 'project.task'], ['res_id', '=', task.id], ['message_type', 'in', ['email', 'comment']]],
          ['id', 'body', 'email_from'],
          { limit: 3, order: 'date asc' }
        );
        const combined = msgs.map((m) => `${m.email_from ? `From: ${m.email_from}\n` : ''}${htmlToCleanText(m.body || '')}`).filter(Boolean).join('\n\n');
        if (combined.length > bodyText.length) bodyText = combined;
      }

      const subject = cleanSubject(task.name || '');
      const cleanedBody = stripSignatures(bodyText);
      const attachments = await fetchTaskAttachments(task.id);

      const attSections = [];
      const visionImages = [];
      for (const att of attachments) {
        const buf = Buffer.from(att.datas, 'base64');
        try {
          const detectedImageMime = detectImageMime(buf);
          if (att.mimetype === 'application/pdf' || /\.pdf$/i.test(att.name || '')) {
            const { text: pages } = await extractText(new Uint8Array(buf), { mergePages: false });
            attSections.push(`[PDF: ${att.name}]\n${(Array.isArray(pages) ? pages : [String(pages || '')]).join('\n\n').slice(0, 8000)}`);
          } else if (isExcelAttachment(att)) {
            attSections.push(`[EXCEL: ${att.name}]\n${extractExcelPreview(buf, att.name)}`);
          } else if (detectedImageMime) {
            if (visionImages.length < 4 && buf.length <= 4_500_000) {
              visionImages.push({ name: att.name, media_type: detectedImageMime, data: buf.toString('base64') });
              attSections.push(`[IMAGE / SCREENSHOT: ${att.name} (${detectedImageMime}) — read all text, senders, amounts, dates, and decisions directly from the attached image]`);
            } else {
              attSections.push(`[IMAGE: ${att.name} (${detectedImageMime}, skipped: too large or max 4 images reached)]`);
            }
          } else {
            attSections.push(`[ATTACHMENT: ${att.name}]`);
          }
        } catch (err) {
          attSections.push(`[ATTACHMENT: ${att.name} (unreadable: ${err.message})]`);
        }
      }

      const rawText = [subject, attSections.join('\n\n'), cleanedBody].filter(Boolean).join('\n\n');
      const proposal = await extractInboxProposal({
        rawText,
        subject,
        clientCatalog: catalog,
        playbookCategories: meta.playbooks,
        internalDocFolders: meta.internalDocs,
        hasAttachments: attachments.length > 0,
        images: visionImages,
        teamMembers: meta.users,
        saleProducts: meta.products,
        defaultAuthor
      });

      const targetEntry = catalog.find((c) => c.code === proposal.target_code) || null;
      const resolvedKnowledge = targetEntry ? await resolveTargetKnowledge(targetEntry, proposal.knowledge_target_hint, meta) : null;

      let conflictHtml = '';
      if (targetEntry?.knowledge_id && proposal.knowledge_action !== 'DOCS_ONLY') {
        const existingArts = await searchRead(
          'knowledge.article',
          [['parent_id', 'child_of', targetEntry.knowledge_id], ['id', '!=', targetEntry.knowledge_id], ['active', '=', true]],
          ['id', 'name', 'body'],
          { limit: 20 }
        );
        const comparable = existingArts.filter((a) => a.name).map((a) => ({ id: a.id, title: a.name, summary: htmlToCleanText(a.body || '').slice(0, 400) }));
        const conflict = await detectArticleConflict({ proposal, existingArticles: comparable });
        if (conflict.outcome !== 'NEW' && conflict.related_id) {
          const rel = comparable.find((c) => c.id === conflict.related_id);
          if (rel) {
            conflictHtml = `<div class="alert alert-warning"><p><strong>⚠️ Possible overlap (${escapeHtml(conflict.outcome)}):</strong> ${escapeHtml(conflict.rationale)} — <a href="${odooUrl}/odoo/knowledge/${rel.id}">${escapeHtml(rel.title)}</a></p></div>`;
          }
        }
      }

      const fa = proposal.followup_actions || {};
      const followupTags = [];
      const followupRows = [];
      if (fa.create_task?.enabled && FOLLOWUP_TAGS.TASK) {
        followupTags.push(FOLLOWUP_TAGS.TASK);
        const u = resolveUser(fa.create_task.assignee_name || defaultAuthor, meta.users);
        followupRows.push(`<tr><td><strong>🟠 Task</strong></td><td>${escapeHtml(fa.create_task.title || proposal.title)} · <em>${escapeHtml(u?.name || '')}</em>${fa.create_task.deadline ? ` · due ${escapeHtml(fa.create_task.deadline)}` : ''}</td></tr>`);
      }
      if (fa.create_quotation?.enabled && FOLLOWUP_TAGS.QUOTE) {
        followupTags.push(FOLLOWUP_TAGS.QUOTE);
        followupRows.push(`<tr><td><strong>🟡 Draft quotation</strong></td><td>${escapeHtml(fa.create_quotation.summary || proposal.title)} <em>(draft only)</em></td></tr>`);
      }
      if (fa.create_reminder?.enabled && FOLLOWUP_TAGS.REMINDER) {
        followupTags.push(FOLLOWUP_TAGS.REMINDER);
        const u = resolveUser(fa.create_reminder.assignee_name || defaultAuthor, meta.users);
        followupRows.push(`<tr><td><strong>🩷 Reminder</strong></td><td>[${escapeHtml(fa.create_reminder.activity_type || 'To-Do')}] ${escapeHtml(fa.create_reminder.summary || proposal.title)} · <em>${escapeHtml(u?.name || '')}</em> · ${escapeHtml(fa.create_reminder.date_deadline || '')}</td></tr>`);
      }

      const followupHtml = followupRows.length
        ? `<h3>⚡ Proposed follow-up actions</h3><table class="table table-bordered"><tbody>${followupRows.join('')}</tbody></table><details><summary><small>Action payload</small></summary><pre class="odoo-brain-actions-json">${escapeHtml(JSON.stringify({ ...fa, default_author: defaultAuthor }))}</pre></details>`
        : '';

      const targetCell = resolvedKnowledge ? (resolvedKnowledge.id ? `${resolvedKnowledge.id} · ${resolvedKnowledge.name}` : resolvedKnowledge.name) : '';
      const attListHtml = attachments.length
        ? `<ul>${attachments.map((a) => `<li><code>${escapeHtml(a.name)}</code></li>`).join('')}</ul>`
        : '<p><em>No document attachments.</em></p>';

      const proposalHtml = `
<div class="alert alert-info">
  <p><strong>👀 Review proposal:</strong> drag to <strong>Approved</strong> to publish, or directly to <strong>Documents Only</strong> to archive files without changing Knowledge. Adjust tags or table cells before approving.</p>
</div>
${conflictHtml}
<table class="table table-bordered">
  <tbody>
    <tr><td><strong>Target code</strong></td><td>${escapeHtml(proposal.target_code)}</td></tr>
    <tr><td><strong>Matched target</strong></td><td>${escapeHtml(targetEntry ? targetEntry.name : 'UNKNOWN')} (${escapeHtml(proposal.confidence)} · ${escapeHtml(proposal.match_reason)})</td></tr>
    <tr><td><strong>Knowledge action</strong></td><td>${escapeHtml(proposal.knowledge_action)}</td></tr>
    <tr><td><strong>Target article</strong></td><td>${escapeHtml(targetCell)}</td></tr>
    <tr><td><strong>Documents folder</strong></td><td>${escapeHtml(proposal.documents_folder_hint)}</td></tr>
    <tr><td><strong>Subfolder name</strong></td><td>${escapeHtml(proposal.document_subfolder_name || '')}</td></tr>
    <tr><td><strong>Title</strong></td><td>${escapeHtml(proposal.title)}</td></tr>
    <tr><td><strong>Valid until</strong></td><td>${escapeHtml(proposal.valid_until || '')}</td></tr>
  </tbody>
</table>
${followupHtml}
<h3>Summary</h3>
<p>${escapeHtml(proposal.summary)}</p>
<h3>Proposed content</h3>
<div class="odoo-brain-card-body">${mdToOdooHtml(proposal.content)}</div>
<h3>Attachments</h3>
${attListHtml}`;

      const tags = [ACTION_TAGS[proposal.knowledge_action] || ACTION_TAGS.APPEND, ...followupTags].filter(Boolean);
      await writeRecords('project.task', [task.id], {
        name: `[${proposal.target_code}] ${proposal.title}`,
        stage_id: STAGES.review,
        ...(tags.length ? { tag_ids: [[6, 0, Array.from(new Set(tags))]] } : {}),
        description: proposalHtml
      });

      prepared.push({ task_id: task.id, target_code: proposal.target_code, action: proposal.knowledge_action });
    } catch (err) {
      const tries = (failCounts.get(task.id) || 0) + 1;
      failCounts.set(task.id, tries);
      console.error(`[Odoo Brain] Task #${task.id} attempt ${tries} failed:`, err.message);
      if (tries >= 3) {
        await postHtmlNote('project.task', task.id, `<p>⚠️ Failed after 3 attempts: ${escapeHtml(err.message)}</p>`);
        await writeRecords('project.task', [task.id], { stage_id: STAGES.review });
        failCounts.delete(task.id);
      }
    }
  }
  return prepared;
}

// ---------- PHASE B: APPROVED / DOCS_ONLY -> DONE ----------
function parseProposal(html = '', task = {}) {
  const getField = (label) => {
    const re = new RegExp(`<strong>\\s*${label}\\s*<\\/strong>\\s*<\\/td>\\s*<td[^>]*>([\\s\\S]*?)<\\/td>`, 'i');
    const m = html.match(re);
    return m ? htmlToCleanText(m[1]).trim() : '';
  };

  const stageId = Array.isArray(task.stage_id) ? task.stage_id[0] : task.stage_id;
  const tagIds = Array.isArray(task.tag_ids) ? task.tag_ids : [];

  let action = getField('Knowledge action').split(/\s+/)[0].toUpperCase();
  if (stageId === STAGES.docsOnly || (ACTION_TAGS.DOCS_ONLY && tagIds.includes(ACTION_TAGS.DOCS_ONLY))) action = 'DOCS_ONLY';
  else if (ACTION_TAGS.NEW_ARTICLE && tagIds.includes(ACTION_TAGS.NEW_ARTICLE)) action = 'NEW_ARTICLE';
  else if (ACTION_TAGS.APPEND && tagIds.includes(ACTION_TAGS.APPEND)) action = 'APPEND';
  if (!['APPEND', 'DOCS_ONLY', 'NEW_ARTICLE'].includes(action)) action = 'APPEND';

  const summaryMatch = html.match(/<h3>\s*Summary\s*<\/h3>\s*<p>([\s\S]*?)<\/p>/i);
  const bodyMatch = html.match(/<div class="odoo-brain-card-body">([\s\S]*?)<\/div>/i);
  const actionsMatch = html.match(/<pre[^>]*class="[^"]*odoo-brain-actions-json[^"]*"[^>]*>([\s\S]*?)<\/pre>/i);
  let followupActions = {};
  if (actionsMatch) {
    try { followupActions = JSON.parse(htmlToCleanText(actionsMatch[1])); } catch {}
  }

  const targetArtStr = getField('Target article');
  return {
    target_code: getField('Target code').split(/\s+/)[0] || 'UNKNOWN',
    knowledge_action: action,
    target_article_id: Number(targetArtStr.match(/^(\d+)\b/)?.[1] || 0) || null,
    documents_folder_hint: getField('Documents folder'),
    document_subfolder_name: getField('Subfolder name'),
    title: getField('Title'),
    valid_until: getField('Valid until'),
    summary_html: summaryMatch ? summaryMatch[1].trim() : '',
    card_body_html: bodyMatch ? bodyMatch[1].trim() : '',
    followup_actions: followupActions
  };
}

async function publishApproved() {
  const approvedStages = [STAGES.approved, STAGES.docsOnly].filter(Boolean);
  const tasks = await searchRead(
    'project.task',
    [['project_id', '=', INBOX_PROJECT_ID], ['stage_id', 'in', approvedStages], ['state', 'not in', ['1_done', '1_canceled']]],
    ['id', 'name', 'description', 'stage_id', 'tag_ids'],
    { limit: 15, order: 'write_date asc' }
  );
  if (!tasks.length) return [];

  const [catalog, meta] = await Promise.all([loadClientCatalog(true), loadOdooMeta()]);
  const odooUrl = getOdooUrl();
  const published = [];

  for (const task of tasks) {
    const parsed = parseProposal(task.description || '', task);
    const targetEntry = catalog.find((c) => c.code.toUpperCase() === parsed.target_code.toUpperCase());

    if (!targetEntry) {
      await postHtmlNote('project.task', task.id, `<p>⚠️ Unknown target code <strong>${escapeHtml(parsed.target_code)}</strong>. Set a valid client code, <code>INTERNAL</code>, or <code>PLAYBOOKS</code> and approve again.</p>`);
      await writeRecords('project.task', [task.id], { stage_id: STAGES.review });
      continue;
    }

    // 1. Save attachments to Odoo Documents (using native Odoo 19 access_url)
    const attachments = await fetchTaskAttachments(task.id);
    let savedDocs = null;
    if (attachments.length && targetEntry.docs_folder_id) {
      const folder = await resolveDocumentsFolder(targetEntry, parsed.documents_folder_hint, meta);
      if (folder) {
        let destId = folder.id;
        let destLabel = folder.label;
        if (parsed.document_subfolder_name || attachments.length > 1) {
          const subName = (parsed.document_subfolder_name || parsed.title || 'Documents').slice(0, 75);
          const fIds = await createRecords('documents.document', {
            name: subName,
            type: 'folder',
            folder_id: folder.id,
            access_internal: folder.access
          });
          destId = Array.isArray(fIds) ? fIds[0] : fIds;
          destLabel = `${folder.label} › ${subName}`;
        }

        const files = [];
        for (const att of attachments) {
          const dIds = await createRecords('documents.document', {
            name: att.name,
            type: 'binary',
            folder_id: destId,
            datas: att.datas,
            mimetype: att.mimetype || 'application/octet-stream'
          });
          const docId = Array.isArray(dIds) ? dIds[0] : dIds;
          const [rec] = await searchRead('documents.document', [['id', '=', docId]], ['id', 'access_url'], { limit: 1 });
          files.push({ id: docId, name: att.name, url: toAbsoluteOdooUrl(rec?.access_url || '/odoo/documents') });
        }
        const [fRec] = await searchRead('documents.document', [['id', '=', destId]], ['id', 'access_url'], { limit: 1 });
        savedDocs = { id: destId, label: destLabel, url: toAbsoluteOdooUrl(fRec?.access_url || '/odoo/documents'), files };
      }
    }

    // 2. Knowledge action
    const title = parsed.title || task.name.replace(/^\[[^\]]+\]\s*/, '');
    const today = new Date().toISOString().slice(0, 10);
    const docsHtml = savedDocs
      ? `<p>📎 <strong>Documents:</strong> <a href="${savedDocs.url}">${escapeHtml(savedDocs.label)}</a></p><ul>${savedDocs.files.map((f) => `<li><a href="${f.url}">${escapeHtml(f.name)}</a></li>`).join('')}</ul>`
      : '';

    let knowledgeResult = null;
    if (parsed.knowledge_action === 'NEW_ARTICLE' && targetEntry.knowledge_id) {
      const parentId = targetEntry.code === 'PLAYBOOKS' && parsed.target_article_id ? parsed.target_article_id : targetEntry.knowledge_id;
      const html = `<h2>${escapeHtml(title)}</h2>${parsed.summary_html ? `<div class="alert alert-info"><p><strong>Summary:</strong> ${parsed.summary_html}</p></div>` : ''}${parsed.card_body_html}${docsHtml}<hr/><p><small>Source: Odoo Brain Inbox (task #${task.id})${parsed.valid_until ? ` · Valid until ${escapeHtml(parsed.valid_until)}` : ''}</small></p>`;
      const aIds = await createRecords('knowledge.article', { name: title, parent_id: parentId, internal_permission: 'write', body: html });
      const newId = Array.isArray(aIds) ? aIds[0] : aIds;
      knowledgeResult = { mode: 'New article', id: newId, label: title, url: `${odooUrl}/odoo/knowledge/${newId}` };
    } else if (parsed.knowledge_action === 'APPEND' && targetEntry.knowledge_id) {
      const block = `<hr/><h3>${escapeHtml(today)} — ${escapeHtml(title)}</h3>${parsed.summary_html ? `<p><strong>Summary:</strong> ${parsed.summary_html}</p>` : ''}${parsed.card_body_html}${docsHtml}<p><small>Added via Odoo Brain Inbox (task #${task.id})${parsed.valid_until ? ` · Valid until ${escapeHtml(parsed.valid_until)}` : ''}</small></p>`;

      if (!parsed.target_article_id && targetEntry.code !== 'INTERNAL' && targetEntry.code !== 'PLAYBOOKS') {
        const existing = await searchRead('knowledge.article', [['parent_id', 'child_of', targetEntry.knowledge_id], ['name', 'ilike', '90 '], ['active', '=', true]], ['id', 'name', 'body'], { limit: 1 });
        if (existing[0]) {
          await writeRecords('knowledge.article', [existing[0].id], { body: prependDatedSection(existing[0].body || '', block) });
          knowledgeResult = { mode: 'Prepended', id: existing[0].id, label: existing[0].name, url: `${odooUrl}/odoo/knowledge/${existing[0].id}` };
        } else {
          const intro = `<h2>90 Decisions &amp; Notes</h2><div class="alert alert-info"><p>Chronological log for <strong>${escapeHtml(targetEntry.name)}</strong> (newest on top).</p></div>\n${block}`;
          const cIds = await createRecords('knowledge.article', { name: '90 Decisions & Notes', parent_id: targetEntry.knowledge_id, internal_permission: 'write', body: intro });
          const cId = Array.isArray(cIds) ? cIds[0] : cIds;
          knowledgeResult = { mode: 'Created log page', id: cId, label: '90 Decisions & Notes', url: `${odooUrl}/odoo/knowledge/${cId}` };
        }
      } else {
        const tid = parsed.target_article_id || targetEntry.knowledge_id;
        const [art] = await searchRead('knowledge.article', [['id', '=', tid]], ['id', 'name', 'body'], { limit: 1 });
        if (art) {
          await writeRecords('knowledge.article', [art.id], { body: prependDatedSection(art.body || '', block) });
          knowledgeResult = { mode: 'Prepended', id: art.id, label: art.name, url: `${odooUrl}/odoo/knowledge/${art.id}` };
        }
      }
    }

    // 3. Optional follow-up actions (only when tag is still active)
    const tagIds = Array.isArray(task.tag_ids) ? task.tag_ids : [];
    const fa = parsed.followup_actions || {};
    const partner = await findClientPartner(targetEntry);
    const followupBullets = [];

    if (FOLLOWUP_TAGS.TASK && tagIds.includes(FOLLOWUP_TAGS.TASK)) {
      const cfg = fa.create_task || {};
      const user = resolveUser(cfg.assignee_name || fa.default_author, meta.users);
      const isPersonal = Boolean(cfg.is_personal) || targetEntry.code === 'INTERNAL' || targetEntry.code === 'PLAYBOOKS';
      const proj = isPersonal ? null : await findClientProject(targetEntry, partner?.id || null);
      const vals = {
        name: cfg.title || title,
        ...(user ? { user_ids: [[6, 0, [user.id]]] } : {}),
        ...(proj ? { project_id: proj.id } : {}),
        ...(partner ? { partner_id: partner.id } : {}),
        ...(cfg.deadline && /^\d{4}-\d{2}-\d{2}$/.test(cfg.deadline) ? { date_deadline: cfg.deadline } : {}),
        description: `<p>${escapeHtml(cfg.description || htmlToCleanText(parsed.summary_html || ''))}</p>${knowledgeResult ? `<p>📚 <a href="${knowledgeResult.url}">${escapeHtml(knowledgeResult.label)}</a></p>` : ''}${docsHtml}`
      };
      const tIds = await createRecords('project.task', vals);
      const newTid = Array.isArray(tIds) ? tIds[0] : tIds;
      const tUrl = proj ? `${odooUrl}/odoo/project/${proj.id}/tasks/${newTid}` : `${odooUrl}/odoo/to-do/${newTid}`;
      followupBullets.push(`<li><strong>🟠 Task:</strong> <a href="${tUrl}">${escapeHtml(vals.name)}</a> <em>(${escapeHtml(user?.name || '')} · ${escapeHtml(proj ? proj.name : 'Personal To-Do')})</em></li>`);
    }

    if (FOLLOWUP_TAGS.QUOTE && tagIds.includes(FOLLOWUP_TAGS.QUOTE) && partner) {
      const cfg = fa.create_quotation || {};
      const rawLines = Array.isArray(cfg.lines) && cfg.lines.length ? cfg.lines : [{ product_id: null, description: cfg.summary || title, qty: 1, price_unit: 0 }];
      const orderLines = rawLines.map((l) => [
        0,
        0,
        {
          name: l.description || cfg.summary || title,
          product_uom_qty: Number(l.qty || 1),
          price_unit: Number(l.price_unit || 0),
          ...(l.product_id ? { product_id: Number(l.product_id) } : {})
        }
      ]);
      const soIds = await createRecords('sale.order', {
        partner_id: partner.id,
        note: `<p>Draft quotation prepared via Odoo Brain (task #${task.id})</p>`,
        order_line: orderLines
      });
      const soId = Array.isArray(soIds) ? soIds[0] : soIds;
      const [so] = await searchRead('sale.order', [['id', '=', soId]], ['id', 'name'], { limit: 1 });
      followupBullets.push(`<li><strong>🟡 Draft quotation:</strong> <a href="${odooUrl}/odoo/sales/${soId}">${escapeHtml(so?.name || `#${soId}`)}</a> <em>(${escapeHtml(partner.name)} · draft)</em></li>`);
    }

    if (FOLLOWUP_TAGS.REMINDER && tagIds.includes(FOLLOWUP_TAGS.REMINDER)) {
      const cfg = fa.create_reminder || {};
      const user = resolveUser(cfg.assignee_name || fa.default_author, meta.users);
      const actTypeId = meta.actTypeByName[cfg.activity_type] || meta.actTypeByName['To-Do'] || 4;
      const deadline = cfg.date_deadline && /^\d{4}-\d{2}-\d{2}$/.test(cfg.date_deadline) ? cfg.date_deadline : new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      await createRecords('mail.activity', {
        activity_type_id: actTypeId,
        res_model_id: partner ? meta.modelIds['res.partner'] : meta.modelIds['project.task'],
        res_id: partner ? partner.id : task.id,
        ...(user ? { user_id: user.id } : {}),
        date_deadline: deadline,
        summary: cfg.summary || title,
        note: `<p>${escapeHtml(cfg.note || htmlToCleanText(parsed.summary_html || ''))}</p>`
      });
      followupBullets.push(`<li><strong>🩷 Reminder:</strong> ${escapeHtml(cfg.summary || title)} <em>(${escapeHtml(user?.name || '')} · ${escapeHtml(deadline)})</em></li>`);
    }

    const kBullet = knowledgeResult
      ? `<li><strong>Knowledge (${escapeHtml(knowledgeResult.mode)}):</strong> <a href="${knowledgeResult.url}">${escapeHtml(knowledgeResult.label)}</a></li>`
      : '<li><strong>Knowledge:</strong> skipped (<code>DOCS_ONLY</code>)</li>';
    const dBullet = savedDocs
      ? `<li><strong>Documents:</strong> <a href="${savedDocs.url}">${escapeHtml(savedDocs.label)}</a> (${savedDocs.files.length} file(s))</li>`
      : '<li><strong>Documents:</strong> no attachments</li>';

    await postHtmlNote('project.task', task.id, `<p>✅ <strong>Published to Odoo!</strong></p><ul>${kBullet}${dBullet}${followupBullets.join('')}</ul>`);
    await writeRecords('project.task', [task.id], { stage_id: STAGES.done, state: '1_done' });
    published.push({ task_id: task.id, target_code: targetEntry.code, action: parsed.knowledge_action });
  }

  return published;
}

// ---------- SERVER & POLL LOOP ----------
let busy = false;
let lastCycleAt = null;
let lastError = null;
const stats = { pulled: 0, prepared: 0, published: 0, cycles: 0 };

async function runCycle() {
  if (busy || !INBOX_PROJECT_ID || !STAGES.inbox || !STAGES.review || !STAGES.approved || !STAGES.done) return;
  busy = true;
  try {
    const pulled = await pullTaggedTasks();
    const prepared = await prepareProposals();
    const published = await publishApproved();
    stats.cycles++;
    stats.pulled += pulled.length;
    stats.prepared += prepared.length;
    stats.published += published.length;
    lastCycleAt = new Date().toISOString();
    lastError = null;
    if (pulled.length || prepared.length || published.length) {
      console.log(`[Odoo Brain] pulled=${pulled.length} prepared=${prepared.length} published=${published.length}`);
    }
  } catch (err) {
    lastError = `${new Date().toISOString()}: ${err.message}`;
    console.error('[Odoo Brain] Cycle error:', err.message);
  } finally {
    busy = false;
  }
}

function verifyNoteToken(req) {
  const expected = process.env.NOTE_API_TOKEN;
  if (!expected) return false;
  const auth = String(req.headers['authorization'] || '');
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const provided = bearer || String(req.headers['x-brain-token'] || '').trim();
  if (!provided || provided.length !== expected.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected)); } catch { return false; }
}

function readBodyBuffer(req, maxBytes = 18_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) { req.destroy(); reject(new Error('Body too large (max 18 MB)')); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function inferMimeAndExt(buf, declaredMime = '', filename = '') {
  const imgMime = detectImageMime(buf);
  if (imgMime) {
    const ext = imgMime === 'image/png' ? 'png' : imgMime === 'image/webp' ? 'webp' : imgMime === 'image/gif' ? 'gif' : 'jpg';
    return { mime: imgMime, ext };
  }
  if (buf && buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { mime: 'application/pdf', ext: 'pdf' };
  }
  const lowName = String(filename || '').toLowerCase();
  if (/\.xlsx$/.test(lowName)) return { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' };
  if (/\.xls$/.test(lowName)) return { mime: 'application/vnd.ms-excel', ext: 'xls' };
  if (/\.csv$/.test(lowName)) return { mime: 'text/csv', ext: 'csv' };
  if (/\.docx$/.test(lowName)) return { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: 'docx' };
  if (/\.doc$/.test(lowName)) return { mime: 'application/msword', ext: 'doc' };
  if (/\.txt$/.test(lowName)) return { mime: 'text/plain', ext: 'txt' };
  const cleanDecl = String(declaredMime || '').split(';')[0].trim().toLowerCase();
  const extFromName = lowName.match(/\.([a-z0-9]{2,5})$/)?.[1] || 'bin';
  return { mime: cleanDecl || 'application/octet-stream', ext: extFromName };
}

const server = http.createServer(async (req, res) => {
  const pathname = req.url?.split('?')[0];

  if (req.method === 'GET' && (pathname === '/health' || pathname === '/')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'odoo-brain-worker', note_endpoint_enabled: Boolean(process.env.NOTE_API_TOKEN), last_cycle_at: lastCycleAt, last_error: lastError, stats }));
    return;
  }

  if (req.method === 'GET' && pathname === '/app') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(renderMobileAppHtml());
    return;
  }

  if (req.method === 'POST' && pathname === '/note') {
    if (!verifyNoteToken(req)) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
      return;
    }
    try {
      const rawBuf = await readBodyBuffer(req, 18_000_000);
      let text = '';
      let author = String(req.headers['x-brain-author'] || 'Team').trim() || 'Team';
      let title = '';
      let incomingAttachments = [];
      const rawCt = String(req.headers['content-type'] || '');
      const ct = rawCt.toLowerCase();

      if (ct.includes('multipart/form-data')) {
        const fd = await new Response(rawBuf, { headers: { 'content-type': rawCt } }).formData();
        const textParts = [];
        for (const [key, val] of fd.entries()) {
          if (typeof val === 'string') {
            const k = key.toLowerCase();
            if (k === 'author') author = val.trim() || author;
            else if (k === 'title') title = val.trim();
            else if (val.trim()) textParts.push(val.trim());
          } else if (val && typeof val.arrayBuffer === 'function' && incomingAttachments.length < 6) {
            const fBuf = Buffer.from(await val.arrayBuffer());
            if (fBuf.length > 0) incomingAttachments.push({ name: val.name || '', mimetype: val.type || '', buf: fBuf });
          }
        }
        text = textParts.join('\n').trim();
      } else if (
        ct.startsWith('image/') ||
        ct.startsWith('application/pdf') ||
        ct.includes('spreadsheet') ||
        ct.includes('excel') ||
        ct.includes('wordprocessing') ||
        ct.startsWith('application/octet-stream')
      ) {
        text = String(req.headers['x-brain-text'] || '').trim();
        const hdrName = String(req.headers['x-brain-filename'] || '').trim();
        if (rawBuf.length > 0) incomingAttachments.push({ name: hdrName, mimetype: ct.split(';')[0].trim(), buf: rawBuf });
      } else {
        const rawStr = rawBuf.toString('utf8');
        if (ct.includes('application/json') || rawStr.trim().startsWith('{')) {
          const parsed = JSON.parse(rawStr || '{}');
          text = String(parsed.text || parsed.note || parsed.content || '').trim();
          author = String(parsed.author || author).trim();
          title = String(parsed.title || '').trim();
          if (Array.isArray(parsed.attachments)) {
            for (const a of parsed.attachments.slice(0, 6)) {
              if (!a || typeof a.data !== 'string' || a.data.length <= 20) continue;
              const cleanB64 = String(a.data).replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
              const fBuf = Buffer.from(cleanB64, 'base64');
              if (fBuf.length > 0) incomingAttachments.push({ name: a.name || '', mimetype: a.mimetype || '', buf: fBuf });
            }
          }
        } else {
          text = rawStr.trim();
        }
      }

      if (!text && incomingAttachments.length === 0) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Empty note and no attachment provided' }));
        return;
      }
      const firstFileName = incomingAttachments[0]?.name || 'file';
      const taskTitle =
        title ||
        (text
          ? `Note (${author}): ${text.replace(/\s+/g, ' ').slice(0, 65)}`
          : `Upload (${author}): ${firstFileName.slice(0, 65)}`);
      const ids = await createRecords('project.task', {
        name: taskTitle,
        project_id: INBOX_PROJECT_ID,
        stage_id: STAGES.inbox,
        description: `<p><strong>Quick note</strong> — ${escapeHtml(author)} (${new Date().toISOString().slice(0, 16).replace('T', ' ')})</p>${
          text ? `<p>${escapeHtml(text).replace(/\n/g, '<br/>')}</p>` : '<p><em>File / screenshot attached without extra text.</em></p>'
        }`
      });
      const taskId = Array.isArray(ids) ? ids[0] : ids;
      for (let i = 0; i < incomingAttachments.length; i++) {
        const att = incomingAttachments[i];
        const { mime, ext } = inferMimeAndExt(att.buf, att.mimetype, att.name);
        const fallbackBase = mime.startsWith('image/') ? 'Screenshot' : 'File';
        const rawName = String(att.name || '').trim();
        const safeName = (rawName && rawName !== 'blob' ? rawName : `${fallbackBase}_${Date.now()}_${i + 1}.${ext}`).slice(0, 120);
        await createRecords('ir.attachment', {
          name: safeName,
          datas: att.buf.toString('base64'),
          mimetype: mime,
          res_model: 'project.task',
          res_id: taskId
        });
      }
      setImmediate(() => runCycle());
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, task_id: taskId, task_url: `${getOdooUrl()}/odoo/project/${INBOX_PROJECT_ID}/tasks/${taskId}`, message: `Received (#${taskId}${incomingAttachments.length ? `, ${incomingAttachments.length} attachment(s)` : ''})! Preparing proposal in Odoo.` }));
    } catch (err) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Odoo Brain Worker listening on port ${PORT} (poll every ${POLL_INTERVAL_MS / 1000}s)`);
  runCycle();
  const timer = setInterval(runCycle, POLL_INTERVAL_MS);
  const shutdown = () => { clearInterval(timer); server.close(() => process.exit(0)); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
});
