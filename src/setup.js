import 'dotenv/config';
import { createRecords, getOdooUrl, odooCall, searchRead, writeRecords } from './odoo.js';

async function main() {
  console.log(`Connecting to ${getOdooUrl()}...`);
  const ctx = await odooCall('res.users', 'context_get', {});
  const domains = await searchRead('mail.alias.domain', [], ['id', 'name'], { limit: 1, order: 'id asc' });
  const domainId = domains[0]?.id || false;
  const domainName = domains[0]?.name || 'your-domain';

  // 1. Create private Inbox project
  const existingProj = await searchRead('project.project', [['name', '=', 'Odoo Brain — Inbox']], ['id', 'name', 'alias_id', 'alias_email'], { limit: 1 });
  let projectId;
  let aliasId;
  if (existingProj[0]) {
    projectId = existingProj[0].id;
    aliasId = existingProj[0].alias_id?.[0];
    console.log(`Found existing project "Odoo Brain — Inbox" (#${projectId})`);
  } else {
    const pIds = await createRecords('project.project', {
      name: 'Odoo Brain — Inbox',
      privacy_visibility: 'followers',
      user_id: ctx.uid,
      alias_name: 'brain',
      ...(domainId ? { alias_domain_id: domainId } : {}),
      alias_contact: 'everyone'
    });
    projectId = Array.isArray(pIds) ? pIds[0] : pIds;
    const [p] = await searchRead('project.project', [['id', '=', projectId]], ['alias_id', 'alias_email'], { limit: 1 });
    aliasId = p?.alias_id?.[0];
    console.log(`Created project "Odoo Brain — Inbox" (#${projectId}) with alias ${p?.alias_email || `brain@${domainName}`}`);
  }

  // 2. Create 5 Kanban stages
  const stageSpecs = [
    { env: 'ODOO_STAGE_INBOX', name: '📥 Inbox', sequence: 10, fold: false },
    { env: 'ODOO_STAGE_REVIEW', name: '👀 Review', sequence: 20, fold: false },
    { env: 'ODOO_STAGE_APPROVED', name: '✅ Approved', sequence: 30, fold: false },
    { env: 'ODOO_STAGE_DOCS_ONLY', name: '📁 Documents Only', sequence: 35, fold: false },
    { env: 'ODOO_STAGE_DONE', name: '🏁 Done', sequence: 40, fold: true }
  ];
  const existingStages = await searchRead('project.task.type', [['project_ids', 'in', [projectId]]], ['id', 'name'], { limit: 20 });
  const stageIds = {};
  for (const s of stageSpecs) {
    const found = existingStages.find((e) => e.name === s.name);
    if (found) {
      stageIds[s.env] = found.id;
    } else {
      const ids = await createRecords('project.task.type', { name: s.name, sequence: s.sequence, fold: s.fold, project_ids: [[4, projectId]] });
      stageIds[s.env] = Array.isArray(ids) ? ids[0] : ids;
    }
  }

  // Route incoming alias emails straight into Inbox stage
  if (aliasId) {
    await writeRecords('mail.alias', [aliasId], {
      alias_contact: 'everyone',
      alias_incoming_local: true,
      alias_defaults: `{'project_id': ${projectId}, 'stage_id': ${stageIds.ODOO_STAGE_INBOX}}`
    });
  }

  // 3. Create colored action & routing tags
  const tagSpecs = [
    { env: 'ODOO_TAG_APPEND', name: 'Brain: Append', color: 10 },
    { env: 'ODOO_TAG_DOCS_ONLY', name: 'Brain: Documents Only', color: 4 },
    { env: 'ODOO_TAG_NEW_ARTICLE', name: 'Brain: New Article', color: 5 },
    { env: 'ODOO_TAG_ACTION_TASK', name: 'Action: Create Task', color: 2 },
    { env: 'ODOO_TAG_ACTION_QUOTE', name: 'Action: Draft Quotation', color: 3 },
    { env: 'ODOO_TAG_ACTION_REMINDER', name: 'Action: Reminder', color: 9 },
    { env: 'ODOO_TAG_TO_BRAIN', name: 'To Brain', color: 4 },
    { env: 'ODOO_TAG_IN_BRAIN', name: 'In Brain', color: 10 }
  ];
  const existingTags = await searchRead('project.tags', [['name', 'in', tagSpecs.map((t) => t.name)]], ['id', 'name'], { limit: 20 });
  const tagIds = {};
  for (const t of tagSpecs) {
    const found = existingTags.find((e) => e.name === t.name);
    if (found) {
      tagIds[t.env] = found.id;
    } else {
      const ids = await createRecords('project.tags', { name: t.name, color: t.color });
      tagIds[t.env] = Array.isArray(ids) ? ids[0] : ids;
    }
  }

  console.log('\n✅ Odoo setup complete! Paste these values into your .env:\n');
  console.log(`ODOO_INBOX_PROJECT_ID=${projectId}`);
  for (const [k, v] of Object.entries(stageIds)) console.log(`${k}=${v}`);
  for (const [k, v] of Object.entries(tagIds)) console.log(`${k}=${v}`);
}

main().catch((err) => {
  console.error('Setup failed:', err.message);
  process.exit(1);
});
