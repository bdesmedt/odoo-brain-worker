function parseJsonSafe(raw) {
  if (!raw) return null;
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

async function callOpenAi({ apiKey, system, prompt, images = [], maxTokens = 3500, tool = null }) {
  const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const endpoint = `${baseUrl}/chat/completions`;
  const candidateModels = [process.env.OPENAI_MODEL, 'gpt-4.1', 'gpt-4o'].filter(Boolean);

  const userContent =
    Array.isArray(images) && images.length > 0
      ? [
          ...images.slice(0, 4).map((img) => ({
            type: 'image_url',
            image_url: {
              url: `data:${img.media_type};base64,${img.data}`,
              detail: 'high'
            }
          })),
          { type: 'text', text: prompt }
        ]
      : prompt;

  let lastErr = null;
  for (const model of candidateModels) {
    const useCompletionTokens = baseUrl.includes('api.openai.com') || /^(gpt-5|o[134])/i.test(model);
    const body = {
      model,
      ...(useCompletionTokens ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userContent }
      ]
    };
    if (tool) {
      body.tools = [
        {
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.input_schema
          }
        }
      ];
      body.tool_choice = { type: 'function', function: { name: tool.name } };
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body)
    });

    if (res.ok) {
      const data = await res.json();
      const msg = data.choices?.[0]?.message;
      if (tool) {
        const tc = (msg?.tool_calls || []).find((c) => c.function?.name === tool.name);
        if (tc?.function?.arguments) {
          return typeof tc.function.arguments === 'string'
            ? JSON.parse(tc.function.arguments)
            : tc.function.arguments;
        }
      }
      return msg?.content || '';
    }

    const errText = await res.text();
    lastErr = new Error(`OpenAI API error (${res.status}, ${model}): ${errText.slice(0, 250)}`);
    if (res.status !== 400 && res.status !== 404) throw lastErr;
  }

  throw lastErr || new Error('OpenAI API request failed');
}

export async function callAi({ system, prompt, images = [], maxTokens = 3500, tool = null }) {
  const langdockKey = process.env.LANGDOCK_API_KEY;
  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;
  const preferred = String(process.env.AI_PROVIDER || '').trim().toLowerCase();

  if (!langdockKey && !anthropicKey && !openaiKey) {
    throw new Error('Configure LANGDOCK_API_KEY, ANTHROPIC_API_KEY, or OPENAI_API_KEY in .env');
  }

  if ((preferred === 'openai' && openaiKey) || (!langdockKey && !anthropicKey && openaiKey)) {
    return callOpenAi({ apiKey: openaiKey, system, prompt, images, maxTokens, tool });
  }

  const isLangdock = preferred === 'anthropic' ? false : Boolean(langdockKey);
  const region = process.env.LANGDOCK_REGION || 'eu';
  const endpoint = isLangdock
    ? `https://api.langdock.com/anthropic/${region}/v1/messages`
    : 'https://api.anthropic.com/v1/messages';

  const candidateModels = isLangdock
    ? [process.env.LANGDOCK_MODEL, 'claude-sonnet-4-6', 'claude-sonnet-5-6', 'claude-haiku-4-5'].filter(Boolean)
    : [process.env.ANTHROPIC_MODEL, 'claude-sonnet-4-20250514', 'claude-3-7-sonnet-20250219'].filter(Boolean);

  const userContent =
    Array.isArray(images) && images.length > 0
      ? [
          ...images.slice(0, 4).map((img) => ({
            type: 'image',
            source: {
              type: 'base64',
              media_type: img.media_type,
              data: img.data
            }
          })),
          { type: 'text', text: prompt }
        ]
      : prompt;

  let lastErr = null;
  for (const model of candidateModels) {
    const body = {
      model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: userContent }]
    };
    if (tool) {
      body.tools = [tool];
      body.tool_choice = { type: 'tool', name: tool.name };
    }

    const headers = {
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      ...(isLangdock ? { authorization: `Bearer ${langdockKey}` } : { 'x-api-key': anthropicKey })
    };

    const res = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body) });

    if (res.ok) {
      const data = await res.json();
      if (tool) {
        const toolUse = (data.content || []).find((b) => b.type === 'tool_use' && b.name === tool.name);
        if (toolUse?.input) return toolUse.input;
      }
      const textBlock = (data.content || []).find((b) => b.type === 'text');
      return textBlock?.text || '';
    }

    const errText = await res.text();
    lastErr = new Error(`AI API error (${res.status}, ${model}): ${errText.slice(0, 250)}`);
    if (res.status !== 400 && res.status !== 404) throw lastErr;
  }

  throw lastErr || new Error('AI API request failed');
}

const PROPOSAL_TOOL = {
  name: 'submit_proposal',
  description: 'Submit the structured Odoo Brain validation proposal.',
  input_schema: {
    type: 'object',
    required: [
      'target_code',
      'confidence',
      'match_reason',
      'knowledge_action',
      'knowledge_action_reason',
      'knowledge_target_hint',
      'doc_type',
      'title',
      'summary',
      'content',
      'documents_folder_hint'
    ],
    properties: {
      target_code: { type: 'string', description: 'INTERNAL, PLAYBOOKS, 4-digit client code (e.g. 1001), or UNKNOWN' },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      match_reason: { type: 'string' },
      knowledge_action: { type: 'string', enum: ['APPEND', 'DOCS_ONLY', 'NEW_ARTICLE'] },
      knowledge_action_reason: { type: 'string' },
      knowledge_target_hint: { type: 'string' },
      doc_type: { type: 'string', enum: ['agreement', 'booking_rule', 'contract_summary', 'playbook', 'fiscal_rule', 'meeting_note'] },
      title: { type: 'string', description: 'Short clear title without Fw:/Re: (max 75 chars)' },
      summary: { type: 'string', description: '1-2 concise sentences with key facts, amounts, and dates' },
      content: { type: 'string', description: 'Clean Markdown without top-level # heading; use ##/### headings, Markdown tables, bullets, and - [ ] checkboxes. Do NOT include a redundant Attachments section or an action item to save files to Documents.' },
      valid_until: { type: ['string', 'null'], description: 'YYYY-MM-DD or null' },
      documents_folder_hint: { type: 'string' },
      document_subfolder_name: { type: 'string' },
      followup_actions: {
        type: 'object',
        description: 'Optional follow-up actions — set enabled=true ONLY when the email/note explicitly asks for a task, quotation, or reminder.',
        properties: {
          create_task: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean' },
              title: { type: 'string' },
              description: { type: 'string' },
              assignee_name: { type: 'string' },
              deadline: { type: ['string', 'null'], description: 'YYYY-MM-DD or null' },
              is_personal: { type: 'boolean' }
            }
          },
          create_quotation: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean' },
              summary: { type: 'string' },
              lines: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    product_id: { type: ['number', 'null'] },
                    description: { type: 'string' },
                    qty: { type: 'number' },
                    price_unit: { type: 'number' }
                  }
                }
              }
            }
          },
          create_reminder: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean' },
              activity_type: { type: 'string', enum: ['To-Do', 'Call', 'Email', 'Meeting'] },
              summary: { type: 'string' },
              note: { type: 'string' },
              assignee_name: { type: 'string' },
              date_deadline: { type: 'string', description: 'YYYY-MM-DD' }
            }
          }
        }
      }
    }
  }
};

export async function extractInboxProposal({
  rawText,
  subject,
  clientCatalog,
  playbookCategories = [],
  internalDocFolders = [],
  hasAttachments,
  images = [],
  teamMembers = [],
  saleProducts = [],
  defaultAuthor = 'Team'
}) {
  const lang = (process.env.BRAIN_LANGUAGE || 'nl').toLowerCase() === 'en' ? 'English' : 'Dutch';
  const catalogLines = clientCatalog
    .map((c) => `- ${c.code}: ${c.name}${c.docs_name && c.docs_name !== c.name ? ` (Documents: ${c.docs_name})` : ''}`)
    .join('\n');
  const teamLines = teamMembers.map((u) => `- ${u.name} (id ${u.id})`).join('\n');
  const productLines = saleProducts.slice(0, 30).map((p) => `- [${p.id}] ${p.name} (${p.list_price})`).join('\n');
  const playbookList = playbookCategories.map((p) => p.name).join(', ') || 'General';
  const internalFolderList = internalDocFolders.map((f) => f.name).join(', ') || 'General';

  const system = `You are an Odoo knowledge & document assistant. Write all human-readable output in ${lang}.
Analyze the forwarded email or quick note (plus any PDF, Excel, or image/screenshot attachments such as WhatsApp messages, chats, invoices, or notes) and prepare one clean, factual validation proposal for a human reviewer in Odoo.
Strip greetings, signatures, and noise. Never invent facts not present in the source.
When images/screenshots are attached (e.g. a WhatsApp chat print), carefully read ALL text, senders, dates, amounts, decisions, and requested follow-up actions directly from the image(s). A screenshot containing a real client agreement, question, or decision should normally use "APPEND" (not "DOCS_ONLY").

1. Choose "target_code" EXACTLY from the catalog:
   - "INTERNAL" for internal company matters (office lease, company insurance, HR, IT, internal suppliers).
   - "PLAYBOOKS" for company-wide reusable procedures, ERP tips, or tax/regulatory knowledge not tied to one client.
   - A client code from the catalog when clearly about that client.
   - "UNKNOWN" if unsure (never guess a client!).

2. Choose "knowledge_action" carefully to avoid cluttering Odoo Knowledge:
   - "APPEND" (default ~70% for notes & client correspondence): prepend a concise dated entry to an existing Knowledge page (e.g. "90 Decisions & Notes").
   - "DOCS_ONLY" (~20%): archive attachments in Odoo Documents without modifying Knowledge (only when attachments exist or no lasting knowledge is present).
   - "NEW_ARTICLE" (~10%): only for major lasting documents (lease, loan agreement, insurance policy, major playbook).

3. Choose "knowledge_target_hint":
   - For a client: "90 Decisions & Notes" (default) or a matching sub-page topic (e.g. bookkeeping, VAT, payroll, profile).
   - For "PLAYBOOKS": choose one of: ${playbookList}.
   - For "INTERNAL": "Internal".

4. Choose "documents_folder_hint":
   - For "INTERNAL" or "PLAYBOOKS": choose one of: ${internalFolderList}.
   - For a client: choose the most relevant subfolder name (e.g. Correspondence, Contracts, VAT, Annual Accounts, Payroll, Management, Other).

5. "followup_actions": set enabled=true ONLY when the input explicitly requests creating a task, draft quotation, or reminder. Never fabricate unsolicited actions. If the author says "for myself" or "remind me", assign to "${defaultAuthor}".`;

  const resp = await callAi({
    system,
    prompt: `Available targets:\n${catalogLines}\n\nTeam members:\n${teamLines || '- (none)'}\n\nSale products:\n${productLines || '- (none)'}\n\nToday: ${new Date().toISOString().slice(0, 10)}\nAuthor: ${defaultAuthor}\nSubject: ${subject || '(none)'}\nHas attachments: ${hasAttachments ? 'yes' : 'no'}\nAttached images (Vision): ${images.length}\n\nInput:\n${rawText.slice(0, 18000)}`,
    images,
    maxTokens: 3500,
    tool: PROPOSAL_TOOL
  });

  const parsed = typeof resp === 'object' && resp !== null ? resp : parseJsonSafe(resp);
  if (!parsed || !parsed.title) {
    throw new Error('AI did not return a valid structured proposal');
  }

  const allowedActions = new Set(['APPEND', 'DOCS_ONLY', 'NEW_ARTICLE']);
  return {
    target_code: String(parsed.target_code || 'UNKNOWN').trim(),
    confidence: parsed.confidence || 'medium',
    match_reason: parsed.match_reason || '',
    knowledge_action: allowedActions.has(parsed.knowledge_action) ? parsed.knowledge_action : 'APPEND',
    knowledge_action_reason: parsed.knowledge_action_reason || '',
    knowledge_target_hint: parsed.knowledge_target_hint || '90 Decisions & Notes',
    doc_type: parsed.doc_type || 'agreement',
    title: parsed.title,
    summary: parsed.summary || parsed.title,
    content: parsed.content || parsed.summary || '',
    valid_until: parsed.valid_until || null,
    documents_folder_hint: parsed.documents_folder_hint || 'Correspondence',
    document_subfolder_name: (parsed.document_subfolder_name || '').trim(),
    followup_actions: parsed.followup_actions || {}
  };
}

export async function detectArticleConflict({ proposal, existingArticles }) {
  if (!existingArticles || existingArticles.length === 0) {
    return { outcome: 'NEW', related_id: null, rationale: '' };
  }

  const lang = (process.env.BRAIN_LANGUAGE || 'nl').toLowerCase() === 'en' ? 'English' : 'Dutch';
  const system = `Check whether a new knowledge proposal duplicates, supersedes, or conflicts with an existing Odoo Knowledge article for the same target. Reply ONLY with valid JSON:
{"outcome":"NEW | DUPLICATE | UPDATE_SUPERSEDES | CONFLICT","related_id":null,"rationale":"1 short sentence in ${lang}"}`;

  try {
    const resp = await callAi({
      system,
      prompt: `New proposal:\n${JSON.stringify({ title: proposal.title, summary: proposal.summary, content: proposal.content.slice(0, 1000) })}\n\nExisting articles:\n${JSON.stringify(existingArticles.slice(0, 8))}`,
      maxTokens: 300
    });
    const parsed = parseJsonSafe(resp);
    if (parsed && ['NEW', 'DUPLICATE', 'UPDATE_SUPERSEDES', 'CONFLICT'].includes(parsed.outcome)) {
      return {
        outcome: parsed.outcome,
        related_id: parsed.related_id ? Number(parsed.related_id) : null,
        rationale: parsed.rationale || ''
      };
    }
  } catch (err) {
    console.warn('Conflict check skipped:', err.message);
  }
  return { outcome: 'NEW', related_id: null, rationale: '' };
}
