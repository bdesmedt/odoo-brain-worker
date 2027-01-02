export function renderMobileAppHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-title" content="Odoo Brain" />
  <meta name="theme-color" content="#0f223d" />
  <title>Odoo Brain — Quick Note</title>
  <style>
    :root { --navy:#0f223d; --accent:#0f766e; --bg:#f6f8fb; --card:#fff; --text:#162032; --muted:#5c6b80; --border:#e2e8f0; --danger:#b91c1c; }
    * { box-sizing: border-box; }
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:var(--bg); color:var(--text); min-height:100dvh; display:flex; flex-direction:column; }
    header { background:var(--navy); color:#fff; padding:18px 20px; display:flex; align-items:center; justify-content:space-between; }
    header h1 { margin:0; font-size:17px; font-weight:650; }
    header small { display:block; font-size:12px; opacity:.75; }
    main { flex:1; max-width:560px; width:100%; margin:0 auto; padding:18px 16px 32px; display:flex; flex-direction:column; gap:14px; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:16px; box-shadow:0 1px 3px rgba(15,34,61,.06); }
    label { display:block; font-size:12.5px; font-weight:600; color:var(--navy); margin-bottom:6px; }
    select, input, textarea { width:100%; font-family:inherit; font-size:16px; padding:11px 12px; border:1px solid #cbd5e1; border-radius:10px; background:#fff; color:var(--text); outline:none; }
    textarea { min-height:140px; resize:vertical; line-height:1.45; }
    select:focus, input:focus, textarea:focus { border-color:var(--accent); box-shadow:0 0 0 3px rgba(15,118,110,.12); }
    .btn { border:none; border-radius:12px; padding:14px 16px; font-size:15.5px; font-weight:650; cursor:pointer; display:inline-flex; align-items:center; justify-content:center; gap:8px; width:100%; }
    .btn-primary { background:var(--navy); color:#fff; }
    .btn-accent { background:var(--accent); color:#fff; }
    .btn-mic.recording { background:var(--danger); animation:pulse 1.2s infinite; }
    .btn-ghost { background:#eef2f7; color:var(--navy); font-size:13px; padding:8px 12px; width:auto; }
    .btn:disabled { opacity:.6; }
    @keyframes pulse { 0%,100%{box-shadow:0 0 0 0 rgba(185,28,28,.35)} 50%{box-shadow:0 0 0 10px rgba(185,28,28,0)} }
    .chips { display:flex; gap:6px; flex-wrap:wrap; margin-top:10px; }
    .chip { border:1px solid var(--border); background:#f8fafc; color:var(--navy); font-size:12px; padding:5px 10px; border-radius:999px; cursor:pointer; }
    .status { font-size:13.5px; padding:12px 14px; border-radius:10px; display:none; }
    .status.ok { display:block; background:#f0fdfa; border:1px solid #99f6e4; color:#115e59; }
    .status.err { display:block; background:#fef2f2; border:1px solid #fecaca; color:var(--danger); }
    .status a { color:inherit; font-weight:650; }
    .muted { font-size:12.5px; color:var(--muted); margin:6px 0 0; }
    .hidden { display:none !important; }
    .upload-box { margin-top:12px; display:flex; flex-direction:column; gap:8px; }
    .upload-row { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
    .upload-label { display:inline-flex; align-items:center; justify-content:center; gap:6px; border:1.5px dashed #94a3b8; border-radius:10px; padding:11px 10px; font-size:13px; font-weight:600; color:var(--navy); background:#f8fafc; cursor:pointer; text-align:center; margin:0; }
    .thumbs { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
    .thumb { position:relative; width:72px; height:72px; border-radius:8px; overflow:hidden; border:1px solid var(--border); }
    .thumb img { width:100%; height:100%; object-fit:cover; }
    .thumb button { position:absolute; top:2px; right:2px; width:20px; height:20px; border:none; border-radius:999px; background:rgba(15,34,61,.85); color:#fff; font-size:12px; line-height:1; cursor:pointer; }
    .file-pill { display:inline-flex; align-items:center; gap:6px; padding:6px 10px; border-radius:8px; border:1px solid var(--border); background:#f8fafc; font-size:12.5px; color:var(--navy); max-width:100%; }
    .file-pill span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:180px; }
    .file-pill button { border:none; background:none; color:var(--danger); font-weight:700; font-size:15px; cursor:pointer; padding:0 2px; line-height:1; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>Odoo Brain Note</h1>
      <small>iOS &amp; Android · Straight to Odoo Inbox</small>
    </div>
    <button type="button" id="toggle-settings" class="btn btn-ghost">Settings</button>
  </header>

  <main>
    <div id="settings-card" class="card">
      <label for="author">Your name (matched against Odoo users)</label>
      <input id="author" type="text" placeholder="e.g. Alex" style="margin-bottom:10px;" />
      <label for="lang">Dictation language</label>
      <select id="lang" style="margin-bottom:10px;">
        <option value="nl-NL">Nederlands (nl-NL)</option>
        <option value="en-US">English (en-US)</option>
      </select>
      <label for="token">Access token (NOTE_API_TOKEN)</label>
      <input id="token" type="password" placeholder="Paste your token once..." autocomplete="off" />
      <button type="button" id="save-settings" class="btn btn-primary" style="margin-top:10px;padding:10px;">Save on this device</button>
      <p class="muted">Stored locally in your browser only.</p>
    </div>

    <div class="card">
      <button type="button" id="mic-btn" class="btn btn-accent btn-mic" style="margin-bottom:12px;">🎙️ Dictate note</button>
      <label for="note-text">Note (mention client, draft quotation, task, or reminder)</label>
      <textarea id="note-text" placeholder="e.g. Client 1001 Acme Corp wants a draft quotation for annual accounts (€ 2,500) and create a task for Alex..."></textarea>
      <div class="chips">
        <button type="button" class="chip" data-prefix="Client ">+ Client</button>
        <button type="button" class="chip" data-prefix="Create draft quotation: ">+ Draft quote</button>
        <button type="button" class="chip" data-prefix="Create task for ">+ Task</button>
        <button type="button" class="chip" data-prefix="Remind me on ">+ Reminder</button>
        <button type="button" class="chip" data-prefix="Playbook / Odoo tip: ">+ Playbook</button>
      </div>
      <div class="upload-box">
        <div class="upload-row">
          <label class="upload-label" for="img-input">📷 Photo / screenshot</label>
          <label class="upload-label" for="file-input">📎 PDF / Excel / file</label>
        </div>
        <input id="img-input" type="file" accept="image/*" multiple class="hidden" />
        <input id="file-input" type="file" accept=".pdf,.xlsx,.xls,.csv,.docx,.doc,.txt,application/pdf,image/*" multiple class="hidden" />
        <div id="thumbs" class="thumbs"></div>
      </div>
      <button type="button" id="send-btn" class="btn btn-primary" style="margin-top:14px;">Send to Odoo Brain</button>
      <p class="muted">Tip: add this page to your Home Screen in Safari or Chrome for 1-tap access.</p>
    </div>

    <div id="status-box" class="status"></div>
  </main>

  <script>
    const $ = (s) => document.querySelector(s);
    const savedToken = localStorage.getItem('odoo_brain_token') || '';
    const savedAuthor = localStorage.getItem('odoo_brain_author') || '';
    const savedLang = localStorage.getItem('odoo_brain_lang') || 'nl-NL';
    $('#token').value = savedToken;
    $('#author').value = savedAuthor;
    $('#lang').value = savedLang;
    if (savedToken && savedAuthor) $('#settings-card').classList.add('hidden');

    $('#toggle-settings').onclick = () => $('#settings-card').classList.toggle('hidden');
    $('#save-settings').onclick = () => {
      localStorage.setItem('odoo_brain_token', $('#token').value.trim());
      localStorage.setItem('odoo_brain_author', $('#author').value.trim() || 'Team');
      localStorage.setItem('odoo_brain_lang', $('#lang').value);
      $('#settings-card').classList.add('hidden');
      showStatus('Settings saved on this device.', 'ok');
    };

    document.querySelectorAll('.chip').forEach((c) => {
      c.onclick = () => {
        const ta = $('#note-text');
        ta.value = (ta.value ? ta.value.trimEnd() + ' ' : '') + c.dataset.prefix;
        ta.focus();
      };
    });

    function showStatus(html, type) {
      const box = $('#status-box');
      box.className = 'status ' + type;
      box.innerHTML = html;
    }

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    let rec = null, recording = false;
    if (!SR) {
      $('#mic-btn').style.display = 'none';
    } else {
      $('#mic-btn').onclick = () => {
        if (recording) { rec.stop(); return; }
        rec = new SR();
        rec.lang = localStorage.getItem('odoo_brain_lang') || $('#lang').value || 'nl-NL';
        rec.continuous = true;
        rec.interimResults = true;
        let base = $('#note-text').value.trim();
        let finalTxt = base ? base + ' ' : '';
        rec.onstart = () => { recording = true; $('#mic-btn').classList.add('recording'); $('#mic-btn').textContent = '⏹️ Stop dictation'; };
        rec.onresult = (e) => {
          let interim = '';
          for (let i = e.resultIndex; i < e.results.length; i++) {
            const t = e.results[i][0].transcript;
            if (e.results[i].isFinal) finalTxt += t + ' '; else interim += t;
          }
          $('#note-text').value = (finalTxt + interim).trim();
        };
        rec.onend = () => { recording = false; $('#mic-btn').classList.remove('recording'); $('#mic-btn').textContent = '🎙️ Dictate note'; };
        rec.onerror = () => { recording = false; $('#mic-btn').classList.remove('recording'); $('#mic-btn').textContent = '🎙️ Dictate note'; };
        rec.start();
      };
    }

    let attachedFiles = [];
    function renderThumbs() {
      const wrap = $('#thumbs');
      wrap.innerHTML = '';
      attachedFiles.forEach((item, idx) => {
        if (item.preview) {
          const div = document.createElement('div');
          div.className = 'thumb';
          div.innerHTML = '<img src="' + item.preview + '" alt="" /><button type="button" aria-label="Remove">×</button>';
          div.querySelector('button').onclick = () => { attachedFiles.splice(idx, 1); renderThumbs(); };
          wrap.appendChild(div);
        } else {
          const pill = document.createElement('div');
          pill.className = 'file-pill';
          const label = document.createElement('span');
          label.textContent = '📄 ' + item.name;
          const del = document.createElement('button');
          del.type = 'button';
          del.textContent = '×';
          del.setAttribute('aria-label', 'Remove');
          del.onclick = () => { attachedFiles.splice(idx, 1); renderThumbs(); };
          pill.appendChild(label);
          pill.appendChild(del);
          wrap.appendChild(pill);
        }
      });
    }

    function compressImageFile(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Could not read image'));
        reader.onload = () => {
          const img = new Image();
          img.onerror = () => reject(new Error('Invalid image'));
          img.onload = () => {
            const maxDim = 1600;
            let w = img.width, h = img.height;
            if (w > maxDim || h > maxDim) {
              const scale = maxDim / Math.max(w, h);
              w = Math.round(w * scale);
              h = Math.round(h * scale);
            }
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            canvas.getContext('2d').drawImage(img, 0, 0, w, h);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
            const baseName = (file.name || 'Screenshot.jpg').replace(/\.[^.]+$/, '') + '.jpg';
            resolve({ name: baseName, mimetype: 'image/jpeg', data: dataUrl.split(',')[1], preview: dataUrl });
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(file);
      });
    }

    function readRawFile(file) {
      return new Promise((resolve, reject) => {
        if (file.size > 10 * 1024 * 1024) return reject(new Error(file.name + ' is larger than 10 MB'));
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Could not read file'));
        reader.onload = () => {
          const res = String(reader.result || '');
          const b64 = res.includes(',') ? res.split(',')[1] : res;
          resolve({ name: file.name || 'File', mimetype: file.type || 'application/octet-stream', data: b64, preview: null });
        };
        reader.readAsDataURL(file);
      });
    }

    async function handleFiles(fileList) {
      const files = Array.from(fileList || []).slice(0, 6 - attachedFiles.length);
      for (const f of files) {
        try {
          if ((f.type || '').startsWith('image/')) attachedFiles.push(await compressImageFile(f));
          else attachedFiles.push(await readRawFile(f));
        } catch (err) {
          showStatus('⚠️ ' + err.message, 'err');
        }
      }
      renderThumbs();
    }

    $('#img-input').onchange = async (e) => { await handleFiles(e.target.files); e.target.value = ''; };
    $('#file-input').onchange = async (e) => { await handleFiles(e.target.files); e.target.value = ''; };
    document.addEventListener('paste', async (e) => {
      const items = Array.from(e.clipboardData?.files || []);
      if (items.length) await handleFiles(items);
    });

    $('#send-btn').onclick = async () => {
      const token = (localStorage.getItem('odoo_brain_token') || $('#token').value).trim();
      const author = (localStorage.getItem('odoo_brain_author') || $('#author').value || 'Team').trim();
      const text = $('#note-text').value.trim();
      if (!token) { $('#settings-card').classList.remove('hidden'); return showStatus('Enter your access token first.', 'err'); }
      if (!text && attachedFiles.length === 0) return showStatus('Dictate/type a note or attach a file first.', 'err');

      const btn = $('#send-btn');
      btn.disabled = true;
      btn.textContent = 'Sending...';
      try {
        const res = await fetch('/note', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-brain-token': token },
          body: JSON.stringify({
            text,
            author,
            attachments: attachedFiles.map(({ name, mimetype, data }) => ({ name, mimetype, data }))
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to send');
        $('#note-text').value = '';
        attachedFiles = [];
        renderThumbs();
        showStatus('✅ ' + data.message + ' <a href="' + data.task_url + '" target="_blank" rel="noopener">Open in Odoo</a>', 'ok');
      } catch (err) {
        showStatus('⚠️ ' + err.message, 'err');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Send to Odoo Brain';
      }
    };
  </script>
</body>
</html>`;
}
