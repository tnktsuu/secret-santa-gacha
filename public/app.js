const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));

// Strictly in-memory session state (zero localStorage / zero sessionStorage / zero URL persistence)
let participantEv = null;   // { code, name, wishlistUrl, total, rolled }
let organizerEv = null;     // { code, name, wishlistUrl, total, rolled, pending }
let organizerKey = '';      // Held only in RAM until refresh or manual lock
let lastCreatedEv = null;   // Temporary reference for one-time key/pass download buttons
let editedRolls = false;

// Ensure no leftover browser storage from older versions ever persists
try {
  localStorage.clear();
  sessionStorage.clear();
} catch {}

const api = async (url, body) => {
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('Server connection error. Make sure the app is opened via http://localhost:3000 (not file://).');
  }
  if (!res.ok) throw new Error(json.error || 'Something went wrong.');
  return json;
};

const note = (el, html, type = 'danger') => {
  el.innerHTML = html ? `<div class="alert alert-${type} py-2 mb-0">${html}</div>` : '';
};

const parseNames = (t) => t.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);

// Snowfall decoration
for (let i = 0; i < 40; i++) {
  const flake = document.createElement('i');
  flake.className = 'flake';
  flake.textContent = '❄';
  flake.style.cssText = `left:${Math.random() * 100}vw;font-size:${8 + Math.random() * 14}px;animation-duration:${6 + Math.random() * 8}s;animation-delay:-${Math.random() * 10}s`;
  document.body.append(flake);
}

// Sync sidebar (Wishlist Gift + Progress Bar) strictly from active unlocked session
function syncSidebar() {
  const activeTab = $('#pillOrg').classList.contains('active') ? 'org' : 'part';
  const current = activeTab === 'org' ? organizerEv : participantEv;

  const giftBtn = $('#gift');
  if (!current) {
    $('#evTitle').textContent = 'Enter your event code or admin key to begin.';
    giftBtn.classList.add('gift-locked');
    giftBtn.disabled = true;
    giftBtn.setAttribute('aria-label', 'Wishlist locked');
    $('#giftHint').textContent = 'Wishlist locked — enter an event code or admin key';
    $('#bar').style.width = '0%';
    $('#barText').textContent = 'Locked — enter your event code to view progress';
    return;
  }

  $('#evTitle').textContent = current.name;
  const pct = current.total ? Math.round((current.rolled / current.total) * 100) : 0;
  $('#bar').style.width = pct + '%';
  $('#barText').textContent = `${current.rolled} of ${current.total} have rolled`;

  if (current.wishlistUrl) {
    giftBtn.classList.remove('gift-locked');
    giftBtn.disabled = false;
    giftBtn.setAttribute('aria-label', 'Open the wishlist document');
    $('#giftHint').textContent = 'Tap the gift to open the wishlists 🎁';
  } else {
    giftBtn.classList.add('gift-locked');
    giftBtn.disabled = true;
    giftBtn.setAttribute('aria-label', 'No wishlist link configured');
    $('#giftHint').textContent = 'No wishlist link set for this event yet.';
  }
}

$('#pillRoll').addEventListener('shown.bs.tab', syncSidebar);
$('#pillOrg').addEventListener('shown.bs.tab', syncSidebar);

// Gift button opens wishlist ONLY when unlocked & present
$('#gift').onclick = () => {
  const activeTab = $('#pillOrg').classList.contains('active') ? 'org' : 'part';
  const current = activeTab === 'org' ? organizerEv : participantEv;
  if (current && current.wishlistUrl) {
    window.open(current.wishlistUrl, '_blank', 'noopener,noreferrer');
  }
};

// ==================== FULL LOCK / WIPE FUNCTIONS ====================
function lockParticipantState() {
  participantEv = null;
  editedRolls = false;
  $('#code').value = '';
  $('#codeFile').value = '';
  $('#myNames').value = '';
  $('#rolls').value = '1';
  $('#result').innerHTML = '';
  note($('#rollMsg'), '');
  $('#partUnlockedBox').classList.add('d-none');
  syncSidebar();
}

function lockOrganizerState() {
  organizerEv = null;
  organizerKey = '';
  $('#adminKeyInput').value = '';
  $('#adminKeyInput').type = 'password';
  $('#adminKeyFile').value = '';
  $('#orgWishInput').value = '';
  $('#pendingListBox').innerHTML = '';
  $('#orgDashboard').classList.add('d-none');
  $('#orgLockGate').classList.remove('d-none');
  note($('#adminMsg'), '');
  syncSidebar();
}

function lockEverything() {
  lockParticipantState();
  lockOrganizerState();
  lastCreatedEv = null;
  $('#evName').value = '';
  $('#wish').value = '';
  $('#file').value = '';
  $('#people').value = '';
  note($('#created'), '');
}

$('#wipeSessionBtn').onclick = lockEverything;
$('#partLockBtn').onclick = lockParticipantState;
$('#lockAdminBtn').onclick = lockOrganizerState;

// Reset all inputs on initial page load / refresh
window.addEventListener('pageshow', lockEverything);

// ==================== PARTICIPANT FLOW ====================
async function unlockParticipantEvent(rawCode) {
  const code = String(rawCode || '').trim().toUpperCase();
  $('#result').innerHTML = '';
  if (!code) {
    lockParticipantState();
    return note($('#rollMsg'), 'Enter or upload your event code first.');
  }

  try {
    const data = await api('/api/events/' + encodeURIComponent(code));
    participantEv = data;
    $('#code').value = data.code;
    $('#partEventBadge').textContent = `${data.name} (${data.code})`;
    $('#partUnlockedBox').classList.remove('d-none');
    note($('#rollMsg'), '');
    syncSidebar();
  } catch (err) {
    participantEv = null;
    $('#partUnlockedBox').classList.add('d-none');
    note($('#rollMsg'), esc(err.message));
    syncSidebar();
  }
}

$('#loadBtn').onclick = () => unlockParticipantEvent($('#code').value);
$('#code').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    unlockParticipantEvent($('#code').value);
  }
});

// Upload Participant Event Pass file (.txt or .json)
$('#codeFile').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    let extractedCode = '';
    try {
      const parsed = JSON.parse(text);
      extractedCode = parsed.code || parsed.eventCode || '';
    } catch {
      const match = text.match(/Event\s*Code\s*:\s*([A-Z0-9]{4,12})/i) || text.match(/\b([A-F0-9]{6,12})\b/i);
      extractedCode = match ? match[1] : text.trim();
    }
    if (!extractedCode) throw new Error('Could not find a valid event code inside that file.');
    $('#code').value = extractedCode.toUpperCase();
    await unlockParticipantEvent(extractedCode);
  } catch (err) {
    note($('#rollMsg'), esc(err.message));
  } finally {
    $('#codeFile').value = '';
  }
};

$('#myNames').oninput = () => {
  if (!editedRolls) {
    $('#rolls').value = Math.max(1, parseNames($('#myNames').value).length);
  }
};
$('#rolls').oninput = () => {
  editedRolls = true;
};

$('#rollBtn').onclick = async () => {
  const out = $('#result');
  const msg = $('#rollMsg');
  const btn = $('#rollBtn');
  out.innerHTML = '';
  note(msg, '');

  if (!participantEv) {
    return note(msg, 'Unlock an event with your event code first.');
  }

  const mine = parseNames($('#myNames').value);
  if (!mine.length) return note(msg, 'Enter your name(s) first.');

  btn.disabled = true;
  try {
    out.innerHTML = '<p class="text-center fs-5">Shaking the hat…</p>';
    const rolls = parseInt($('#rolls').value, 10) || mine.length;

    const [res] = await Promise.all([
      api(`/api/events/${encodeURIComponent(participantEv.code)}/roll`, { names: mine, rolls }),
      new Promise((r) => setTimeout(r, 1200))
    ]);

    note(
      msg,
      res.repeat
        ? 'You already rolled. Here are your names again.'
        : 'Shhh… keep it secret! Click <b>Exit Event</b> or refresh when done.',
      'success'
    );

    out.innerHTML = res.receivers
      .map((name, i) => `<div class="pick" style="animation-delay:${i * 0.35}s">🎁 <b>${esc(name)}</b></div>`)
      .join('');

    // Refresh participant progress counts
    const updated = await api('/api/events/' + encodeURIComponent(participantEv.code));
    participantEv = updated;
    syncSidebar();
  } catch (err) {
    out.innerHTML = '';
    note(msg, esc(err.message));
  } finally {
    btn.disabled = false;
  }
};

// ==================== ORGANIZER FLOW ====================
function switchOrgSubView(mode) {
  if (mode === 'create') {
    $('#orgCreateSection').classList.remove('d-none');
    $('#orgManageSection').classList.add('d-none');
  } else {
    $('#orgManageSection').classList.remove('d-none');
    $('#orgCreateSection').classList.add('d-none');
  }
}
$('#modeManage').onchange = () => switchOrgSubView('manage');
$('#modeCreate').onchange = () => switchOrgSubView('create');

$('#toggleKeyVis').onclick = () => {
  const inp = $('#adminKeyInput');
  inp.type = inp.type === 'password' ? 'text' : 'password';
};

function renderOrganizerDashboard(data) {
  organizerEv = data;
  $('#orgEvName').textContent = data.name;
  $('#orgEvCode').textContent = data.code;
  $('#orgWishInput').value = data.wishlistUrl || '';
  $('#orgProgressText').textContent = `${data.rolled} of ${data.total} rolled`;

  if (!data.pending || !data.pending.length) {
    $('#pendingListBox').innerHTML = '<span class="text-success fw-semibold">Everyone has rolled!</span>';
  } else {
    $('#pendingListBox').innerHTML =
      `<div class="text-muted mb-1">Waiting on (${data.pending.length}):</div>` +
      data.pending.map((n) => `<span class="badge bg-warning text-dark me-1 mb-1">${esc(n)}</span>`).join('');
  }

  $('#orgLockGate').classList.add('d-none');
  $('#orgDashboard').classList.remove('d-none');
  syncSidebar();
}

async function unlockOrganizerWithKey(rawKey) {
  const key = String(rawKey || '').trim();
  note($('#adminMsg'), '');
  if (!key) {
    return note($('#adminMsg'), 'Enter or upload your Admin Key first.');
  }

  try {
    const data = await api('/api/admin/unlock', { adminKey: key });
    organizerKey = key;
    $('#adminKeyInput').value = '';
    renderOrganizerDashboard(data);
  } catch (err) {
    organizerEv = null;
    organizerKey = '';
    note($('#adminMsg'), esc(err.message));
    syncSidebar();
  }
}

$('#unlockAdminBtn').onclick = () => unlockOrganizerWithKey($('#adminKeyInput').value);
$('#adminKeyInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    unlockOrganizerWithKey($('#adminKeyInput').value);
  }
});

// Upload Admin Key File (.json, .key, .txt)
$('#adminKeyFile').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    let extractedKey = '';
    try {
      const parsed = JSON.parse(text);
      extractedKey = parsed.adminKey || '';
    } catch {
      const match = text.match(/(ADMIN-[A-F0-9]{6,32})/i);
      extractedKey = match ? match[1] : text.trim();
    }
    if (!extractedKey) throw new Error('No valid Admin Key found in the uploaded file.');
    await unlockOrganizerWithKey(extractedKey);
  } catch (err) {
    note($('#adminMsg'), esc(err.message));
  } finally {
    $('#adminKeyFile').value = '';
  }
};

async function runOrganizerAction(payload, successText) {
  if (!organizerEv || !organizerKey) {
    lockOrganizerState();
    return note($('#adminMsg'), 'Session locked. Enter or upload your Admin Key.');
  }
  try {
    const res = await api('/api/admin/manage', { adminKey: organizerKey, ...payload });
    renderOrganizerDashboard(res);
    if (successText) note($('#adminMsg'), successText, 'success');
  } catch (err) {
    note($('#adminMsg'), esc(err.message));
  }
}

$('#refreshStatusBtn').onclick = () => runOrganizerAction({}, 'Status updated ✅');
$('#saveWishBtn').onclick = () => runOrganizerAction({ wishlistUrl: $('#orgWishInput').value }, 'Wishlist link saved ✅');
$('#resetBtn').onclick = () => {
  if (confirm('Erase ALL draws for this event? Everyone will have to roll again.')) {
    runOrganizerAction({ reset: true }, 'All draws have been reset ✅');
  }
};

// Parse CSV / Excel into participants textarea
$('#file').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    if (typeof XLSX === 'undefined') {
      throw new Error('Spreadsheet parser did not load. Check your internet connection or paste the list below.');
    }
    const wb = XLSX.read(await file.arrayBuffer());
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, blankrows: false });
    if (rows.length && /^(name|names|participant)/i.test(String(rows[0][0] || '').trim())) {
      rows.shift();
    }
    $('#people').value = rows
      .filter((r) => r && r[0])
      .map((r) => [r[0], r[1]].filter((x) => x !== undefined && String(x).trim() !== '').join(', '))
      .join('\n');
  } catch (err) {
    note($('#created'), esc(err.message));
  }
};

// Download & Copy helpers for generated keys/passes
window.copyText = async (text, btn) => {
  try {
    await navigator.clipboard.writeText(text);
    const old = btn.textContent;
    btn.textContent = 'Copied!';
    setTimeout(() => (btn.textContent = old), 1500);
  } catch {
    prompt('Copy this text:', text);
  }
};

function downloadFile(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 100);
}

window.downloadAdminKeyFile = () => {
  if (!lastCreatedEv) return;
  const { code, adminKey, name } = lastCreatedEv;
  const payload = JSON.stringify(
    {
      type: 'secret-santa-admin-key',
      eventName: name,
      code,
      adminKey,
      note: 'Keep this file private. Upload it in the Organizer tab to manage your event.'
    },
    null,
    2
  );
  downloadFile(`secret-santa-ADMIN-${code}.json`, payload, 'application/json');
};

window.downloadParticipantPassFile = () => {
  if (!lastCreatedEv) return;
  const { code, name } = lastCreatedEv;
  const payload =
    `🎄 SECRET SANTA PARTICIPANT PASS 🎅\n` +
    `Event: ${name}\n` +
    `Event Code: ${code}\n\n` +
    `How to join:\n` +
    `1. Open the Secret Santa website.\n` +
    `2. Enter the Event Code above (or upload this file) and type your full name to roll!\n`;
  downloadFile(`secret-santa-PASS-${code}.txt`, payload, 'text/plain;charset=utf-8');
};

// Create Event
$('#createBtn').onclick = async () => {
  const people = $('#people')
    .value.split('\n')
    .map((line) => {
      const parts = line.includes('\t') ? line.split('\t') : line.split(',');
      const [name, ...groupParts] = parts;
      return { name: name || '', group: groupParts.join(',') };
    })
    .filter((p) => p.name.trim());

  try {
    const r = await api('/api/events', {
      name: $('#evName').value,
      wishlistUrl: $('#wish').value,
      people
    });

    // Save in memory for the current session only (wipes completely on refresh)
    lastCreatedEv = r;
    organizerKey = r.adminKey;
    renderOrganizerDashboard(r);

    note(
      $('#created'),
      `<strong>Event created!</strong> Save both credentials now — refreshing the page clears everything:<br><br>` +
        `<strong>1. Participant Event Code:</strong> <code>${esc(r.code)}</code> ` +
        `<button type="button" class="btn btn-sm btn-outline-dark py-0 ms-1" onclick="copyText('${esc(r.code)}', this)">Copy Code</button> ` +
        `<button type="button" class="btn btn-sm btn-outline-success py-0 ms-1" onclick="downloadParticipantPassFile()">⬇️ Download Pass</button><br><br>` +
        `<strong>2. Private Admin Key:</strong> <code>${esc(r.adminKey)}</code> ` +
        `<button type="button" class="btn btn-sm btn-outline-dark py-0 ms-1" onclick="copyText('${esc(r.adminKey)}', this)">Copy Key</button> ` +
        `<button type="button" class="btn btn-sm btn-outline-danger py-0 ms-1" onclick="downloadAdminKeyFile()">⬇️ Download Admin Key</button>`,
      'success'
    );
  } catch (err) {
    note($('#created'), esc(err.message));
  }
};
