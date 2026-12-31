# Odoo Brain Worker

> **Turn your existing Odoo 19 & 20 Knowledge & Documents into an AI-powered company Brain — with zero extra apps and full human-in-the-loop control.**

Built in production by [FID Finance](https://www.fidfinance.nl) as an open-source alternative to buying yet another standalone "AI Knowledge Base" tool when your team already lives in Odoo.

---

## Why this exists

Most company knowledge gets trapped in email threads, PDF contracts, Excel sheets, and people's heads. Instead of forcing colleagues into another standalone AI app, **Odoo Brain Worker** is a lightweight, invisible Node.js background service that bridges **Email & Mobile Voice Notes → Odoo 19 & 20 Knowledge, Documents, Tasks, Draft Quotations & Reminders**.

```mermaid
flowchart LR
    IN1["Forward Email<br/>(PDF / Excel / Screenshots)"] --> INBOX["Odoo Project Kanban<br/>📥 Inbox"]
    IN2["Mobile Note & Photos (/app)<br/>or iPhone Shortcut"] --> INBOX
    IN3["Tag 'To Brain'<br/>in another Project"] --> INBOX

    INBOX --> AI["AI Worker (Claude / OpenAI / Langdock EU)<br/>Reads PDFs, Excels & WhatsApp screenshots,<br/>detects client, checks conflicts, drafts actions"]
    AI --> REV["👀 Review<br/>(nothing written yet!)"]
    REV -->|1-tap approve| APP["✅ Approved / 📁 Documents Only"]
    APP --> OUT1["Odoo Knowledge<br/>(Append newest-first or New Article)"]
    APP --> OUT2["Odoo Documents<br/>(Native Odoo 19 links)"]
    APP --> OUT3["Optional Actions<br/>(Task / Draft Quote / Reminder)"]
```

## Key features

- **No extra tool to learn:** colleagues validate everything right inside an **Odoo Project Kanban** (desktop or mobile).
- **Human-in-the-loop by design:** nothing is ever saved to a client folder, Knowledge article, or Sales Quotation until a human drags/taps **✅ Approved** (or **📁 Documents Only**).
- **Reads real attachments & screenshots (Vision):** extracts text from **PDFs** (`unpdf`), sheets/totals from **Excel & CSV** (`xlsx`), and reads **screenshots & photos** (e.g., WhatsApp chats, receipts, handwritten notes) directly via Claude Vision — while automatically filtering out email signature logos and icons.
- **Prevents Knowledge clutter (3 smart actions):**
  - `Brain: Append` — prepends a clean, dated entry (newest on top) to an existing page (e.g. `90 Decisions & Notes`), keeping client profiles clean.
  - `Brain: Documents Only` (or 1-tap stage `📁 Documents Only`) — archives files in Odoo Documents without touching Knowledge.
  - `Brain: New Article` — creates a dedicated page only for major lasting documents (leases, loan agreements, policies, playbooks).
- **Optional follow-up actions (controlled via colored tags):**
  - 🟠 `Action: Create Task` — creates a task in the active client project (or a personal Odoo To-Do).
  - 🟡 `Action: Draft Quotation` — prepares a `draft` `sale.order` using your Odoo products (never sent automatically).
  - 🩷 `Action: Reminder` — schedules a `mail.activity` (To-Do, Call, Email, Meeting) on the assigned colleague's Odoo clock.
- **Cross-platform mobile capture (`/app` & `POST /note`):** works on **iOS and Android** via a built-in mobile web page (Add to Home Screen) or an Apple Shortcut.
- **EU-ready & provider-flexible:** supports **Langdock EU**, **Anthropic (Claude)**, or **OpenAI** (plus any OpenAI-compatible endpoint via `OPENAI_BASE_URL`) out of the box — all with structured tool calling and Vision for screenshots.

---

## Quick start (5 minutes)

### Prerequisites
- **Odoo 19 or Odoo 20** (Enterprise / Odoo.sh / Online with the modern `/json/2/` Bearer API, Knowledge, and Documents apps — no legacy XML-RPC/JSON-RPC!)
- An **Odoo API Key** (create a dedicated bot user like `AI Assistant` under *My Profile → Account Security → New API Key*; on **Odoo 20**, ensure the **`rpc` scope** is enabled)
- **Node.js 22+**
- Either a **Langdock EU**, **Anthropic**, or **OpenAI API Key**

### 1. Install & configure
```bash
git clone https://github.com/bdesmedt/odoo-brain-worker.git
cd odoo-brain-worker
npm install
cp .env.example .env
```

Fill in `ODOO_URL`, `ODOO_API_KEY`, and one AI provider key (`LANGDOCK_API_KEY`, `ANTHROPIC_API_KEY`, or `OPENAI_API_KEY`) in `.env`.

### 2. Provision the Kanban board & tags in Odoo
```bash
npm run setup
```
This creates the private **Odoo Brain — Inbox** project (with incoming email alias `brain@your-odoo-domain`), the 5 Kanban stages, and the colored tags, then prints the exact `.env` lines to paste.

### 3. Add your Knowledge & Documents root IDs
Open your root folders in Odoo Knowledge and Odoo Documents and add their IDs to `.env` (`ODOO_KNOWLEDGE_INTERNAL_ID`, `ODOO_KNOWLEDGE_CLIENTS_ID`, `ODOO_DOCS_INTERNAL_FOLDER_ID`, `ODOO_DOCS_CLIENTS_FOLDER_ID`, etc.).

### 4. Run locally or deploy to Railway / Docker
```bash
npm start
```
Or deploy the included `Dockerfile` directly on **Railway (EU West)**, DigitalOcean App Platform, Fly.io, or any Docker host.

- `GET /health` — JSON healthcheck & live cycle stats
- `GET /app` — mobile quick-note & screenshot upload page (iOS Safari / Android Chrome → Add to Home Screen)
- `POST /note` — authenticated endpoint (`x-brain-token: <NOTE_API_TOKEN>`) accepting JSON (`{ text, author, attachments }`) or plain text

---

## Mobile capture: iPhone Shortcut (1-tap / Siri) & Android/iOS `/app`

### Option A — Works on both Android & iPhone (zero setup)
Open `https://<your-worker-url>/app` in **Chrome (Android)** or **Safari (iPhone)**, tap **Add to Home Screen**, enter your name and `NOTE_API_TOKEN` once, and dictate/type notes or attach **WhatsApp screenshots / photos** straight into your Odoo Brain Inbox.

### Option B — Native iPhone Shortcut (handsfree with Siri or Action Button)
Dictate notes in 1 second from your Lock Screen, iPhone Action Button, or handsfree in the car (*"Hey Siri, Odoo Brain Note"*):

1. Open the Apple **Shortcuts** app → tap **`+`** → name it **Odoo Brain Note**.
2. Add action **Dictate Text** *(set Stop Listening to **On Tap** so it doesn't cut you off mid-sentence)*.
3. Add action **Get Contents of URL**:
   - Clear the auto-linked variable in the URL field (long-press → **Clear**), then paste `https://<your-worker-url>/note`.
   - Expand options (`>`):
     - **Method:** `POST`
     - **Headers:** add key `x-brain-token` with your `NOTE_API_TOKEN`.
     - **Request Body:** switch from `JSON` to **File** → tap **Choose Variable** → select **Dictated Text** *(plain text is accepted automatically — no JSON fields required!)*.
4. *(Optional)* Add **Get Dictionary Value** (key: `message`) → **Show Notification** (`Dictionary Value`) for instant confirmation.
5. **Fastest ways to trigger:**
   - Say **"Hey Siri, Odoo Brain Note"** (handsfree in the car)
   - Bind to your iPhone **Action Button** (*Settings → Action Button → Shortcut*)
   - Add to your **Lock Screen** or **Home Screen**

---

## Hosting: Self-hosted (Railway / Docker) vs. Managed

You do **not** need to set up or maintain a Linux server. Because the worker connects to Odoo via the official `/json/2` API (works on **Odoo Online, Odoo.sh, and self-hosted Odoo 19 & 20**), you can deploy the included `Dockerfile` directly from GitHub onto **Railway (EU West)**, Render, or Fly.io in ~5 minutes.

Prefer not to manage hosting, API keys, or Odoo Knowledge/Documents setup yourself? [FID Finance](https://www.fidfinance.nl) builds and manages Odoo + AI workflows for growing businesses in the EU.

---

## Security & privacy notes

- **No training on client data:** works cleanly with EU-hosted Langdock, commercial Anthropic API, or OpenAI API terms.
- **Dedicated Odoo user:** recommended to run with a dedicated `AI` user in Odoo so all Knowledge edits, documents, and chatter logs are cleanly attributed.
- **Zero-guess tenant safety:** if the AI cannot confidently match a client, it marks the proposal `UNKNOWN` and refuses to publish until a human fills in the target code.

---

## License

MIT — built and open-sourced by [FID Finance](https://www.fidfinance.nl).
