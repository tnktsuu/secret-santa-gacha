const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = parseInt(process.env.PORT, 10) || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// Prevent browser caching of API responses so refreshes never serve stale session data
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});

app.use(express.static(PUBLIC_DIR, {
  etag: false,
  lastModified: false,
  setHeaders: (res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  }
}));

// Simple in-memory rate limiter for failed code/key lookups (prevents brute-force guessing across groups)
const failedAttempts = new Map();
const MAX_FAILS = 25;
const WINDOW_MS = 5 * 60 * 1000;

function checkRateLimit(req, res) {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const now = Date.now();
  const entry = failedAttempts.get(ip);
  if (entry && now - entry.firstAt < WINDOW_MS && entry.count >= MAX_FAILS) {
    res.status(429).json({ error: 'Too many invalid code or key attempts. Please wait a few minutes and try again.' });
    return false;
  }
  return true;
}

function recordFailure(req) {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const now = Date.now();
  const entry = failedAttempts.get(ip);
  if (!entry || now - entry.firstAt >= WINDOW_MS) {
    failedAttempts.set(ip, { count: 1, firstAt: now });
  } else {
    entry.count += 1;
  }
}

function clearFailures(req) {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  failedAttempts.delete(ip);
}

// Safe atomic JSON storage (kept strictly outside public/ so pairings & keys are never exposed)
function loadData() {
  try {
    if (!fs.existsSync(DATA_FILE)) return {};
    const raw = fs.readFileSync(DATA_FILE, 'utf8').trim();
    return raw ? JSON.parse(raw) : {};
  } catch (err) {
    console.error('Failed to read data.json:', err.message);
    return {};
  }
}

let writeQueue = Promise.resolve();
function saveData(data) {
  const payload = JSON.stringify(data, null, 2);
  writeQueue = writeQueue.then(() => {
    const tmpFile = `${DATA_FILE}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmpFile, payload, 'utf8');
    fs.renameSync(tmpFile, DATA_FILE);
  });
  return writeQueue;
}

const normKey = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const groupKey = (p) => (p.group ? 'g:' + normKey(p.group) : 'p:' + normKey(p.name));
const generateEventCode = () => crypto.randomBytes(4).toString('hex').toUpperCase(); // 8-char code
const generateAdminKey = () => 'ADMIN-' + crypto.randomBytes(3).toString('hex').toUpperCase();

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function normalizeUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function findEventByCode(db, rawCode) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code || !Object.prototype.hasOwnProperty.call(db, code)) return null;
  return { code, ev: db[code] };
}

function findEventByAdminKey(db, rawKey) {
  const key = String(rawKey || '').trim();
  if (!key) return null;
  for (const [code, ev] of Object.entries(db)) {
    if (ev && safeEqual(key, ev.adminKey)) {
      return { code, ev };
    }
  }
  return null;
}

function getPendingNames(ev) {
  const rolledSet = new Set(ev.draws.flatMap((d) => d.givers.map(normKey)));
  return ev.people.filter((p) => !rolledSet.has(normKey(p.name))).map((p) => p.name);
}

// 1. Create a new isolated event
app.post('/api/events', async (req, res) => {
  const seen = new Set();
  const people = [];

  for (const p of req.body.people || []) {
    const name = String(p.name || '').trim().replace(/\s+/g, ' ');
    const k = normKey(name);
    if (!name || seen.has(k)) continue;
    seen.add(k);
    people.push({
      name: name.slice(0, 80),
      group: String(p.group || '').trim().replace(/\s+/g, ' ').slice(0, 80)
    });
  }

  if (people.length < 3) {
    return res.status(400).json({ error: 'Add at least 3 different participants.' });
  }

  // Validate that no single family/group is too large to have valid non-family targets
  const groupCounts = {};
  for (const p of people) {
    const g = groupKey(p);
    groupCounts[g] = (groupCounts[g] || 0) + 1;
  }
  for (const [g, count] of Object.entries(groupCounts)) {
    const outsideCount = people.length - count;
    if (outsideCount < count) {
      const label = g.startsWith('g:') ? `family/group "${g.slice(2)}"` : 'a participant';
      return res.status(400).json({
        error: `Impossible draw: ${label} has ${count} member(s), but only ${outsideCount} person(s) exist outside that group.`
      });
    }
  }

  const wishlistUrl = normalizeUrl(req.body.wishlistUrl);
  if (wishlistUrl === null) {
    return res.status(400).json({ error: 'Enter a valid http:// or https:// wishlist link (or leave it blank).' });
  }

  const db = loadData();
  let code = generateEventCode();
  while (Object.prototype.hasOwnProperty.call(db, code)) {
    code = generateEventCode();
  }

  const adminKey = generateAdminKey();
  db[code] = {
    name: String(req.body.name || '').trim().slice(0, 80) || 'Secret Santa',
    wishlistUrl,
    adminKey,
    createdAt: new Date().toISOString(),
    people,
    draws: []
  };

  await saveData(db);
  res.json({
    code,
    adminKey,
    name: db[code].name,
    wishlistUrl: db[code].wishlistUrl,
    total: people.length,
    rolled: 0,
    pending: people.map((p) => p.name)
  });
});

// 2. Participant access: requires valid Event Code to view event name, wishlist link, and progress
app.get('/api/events/:code', (req, res) => {
  if (!checkRateLimit(req, res)) return;
  const found = findEventByCode(loadData(), req.params.code);
  if (!found) {
    recordFailure(req);
    return res.status(404).json({ error: 'Invalid event code. Check the code given by your organizer.' });
  }
  clearFailures(req);

  const { code, ev } = found;
  const rolledCount = new Set(ev.draws.flatMap((x) => x.givers.map(normKey))).size;
  res.json({
    code,
    name: ev.name,
    wishlistUrl: ev.wishlistUrl,
    total: ev.people.length,
    rolled: rolledCount
  });
});

// 3. Participant roll: requires valid Event Code + exact participant name(s)
app.post('/api/events/:code/roll', async (req, res) => {
  if (!checkRateLimit(req, res)) return;
  const db = loadData();
  const found = findEventByCode(db, req.params.code);
  if (!found) {
    recordFailure(req);
    return res.status(404).json({ error: 'Invalid event code. Check the code given by your organizer.' });
  }
  clearFailures(req);

  const { ev } = found;
  const mine = [...new Set((req.body.names || []).map(normKey).filter(Boolean))];
  if (!mine.length) return res.status(400).json({ error: 'Enter your name(s) first.' });

  const byKey = new Map(ev.people.map((p) => [normKey(p.name), p]));
  const unknown = mine.filter((n) => !byKey.has(n));
  if (unknown.length) {
    return res.status(400).json({ error: 'Name not found on this event list: ' + unknown.join(', ') });
  }

  // Check if any or all entered names have already rolled
  const matchingDraws = ev.draws.filter((d) => d.givers.some((g) => mine.includes(normKey(g))));
  if (matchingDraws.length) {
    const alreadyRolledSet = new Set(matchingDraws.flatMap((d) => d.givers.map(normKey)));
    const notYetRolled = mine.filter((k) => !alreadyRolledSet.has(k)).map((k) => byKey.get(k).name);

    if (notYetRolled.length) {
      const doneNames = mine.filter((k) => alreadyRolledSet.has(k)).map((k) => byKey.get(k).name);
      return res.status(400).json({
        error: `${doneNames.join(', ')} already rolled. Roll separately for: ${notYetRolled.join(', ')}.`
      });
    }

    const pastReceivers = matchingDraws.flatMap((d) => d.receivers);
    return res.json({ receivers: pastReceivers, repeat: true });
  }

  const requestedRolls = Number.parseInt(req.body.rolls, 10);
  const n = Number.isFinite(requestedRolls) && requestedRolls >= 1 ? requestedRolls : mine.length;

  const blockedGroups = new Set(mine.map((k) => groupKey(byKey.get(k))));
  const takenReceivers = new Set(ev.draws.flatMap((x) => x.receivers.map(normKey)));
  const free = ev.people.filter((p) => !takenReceivers.has(normKey(p.name)));
  const pool = free.filter((p) => !blockedGroups.has(groupKey(p)));

  if (pool.length < n) {
    return res.status(400).json({ error: `Only ${pool.length} valid name(s) left that you can draw.` });
  }

  // Exact Hall's Marriage Theorem feasibility check so remaining participants are never deadlocked
  const rolledAfterThis = new Set([...ev.draws.flatMap((x) => x.givers.map(normKey)), ...mine]);
  const waitingPeople = ev.people.filter((p) => !rolledAfterThis.has(normKey(p.name)));
  const totalWaiting = waitingPeople.length;

  const waitingByGroup = {};
  for (const p of waitingPeople) {
    const g = groupKey(p);
    waitingByGroup[g] = (waitingByGroup[g] || 0) + 1;
  }

  const isSafeRemainder = (left) => {
    if (left.length < totalWaiting) return false;
    return Object.keys(waitingByGroup).every(
      (g) => left.filter((p) => groupKey(p) !== g).length >= waitingByGroup[g]
    );
  };

  let pick = null;
  for (let i = 0; i < 400 && !pick; i++) {
    const candidate = shuffle(pool).slice(0, n);
    const chosenKeys = new Set(candidate.map((p) => normKey(p.name)));
    const remaining = free.filter((p) => !chosenKeys.has(normKey(p.name)));
    if (isSafeRemainder(remaining)) pick = candidate;
  }

  if (!pick) {
    return res.status(409).json({
      error: 'That roll count would leave another participant without a valid name. Try matching your number of names, or ask the organizer to reset.'
    });
  }

  const receivers = pick.map((p) => p.name);
  ev.draws.push({
    givers: mine.map((k) => byKey.get(k).name),
    receivers
  });

  await saveData(db);
  res.json({ receivers, repeat: false });
});

// 4. Organizer unlock: authenticates strictly via Admin Key (no event code needed, or verifies both if provided)
app.post('/api/admin/unlock', (req, res) => {
  if (!checkRateLimit(req, res)) return;
  const db = loadData();
  const found = findEventByAdminKey(db, req.body.adminKey);
  if (!found) {
    recordFailure(req);
    return res.status(403).json({ error: 'Invalid admin key. Upload or enter the exact key given when the event was created.' });
  }
  clearFailures(req);

  const { code, ev } = found;
  const pending = getPendingNames(ev);
  res.json({
    code,
    name: ev.name,
    wishlistUrl: ev.wishlistUrl,
    total: ev.people.length,
    rolled: ev.people.length - pending.length,
    pending
  });
});

// 5. Organizer actions: authenticated via Admin Key (status check, update wishlist link, reset draws)
app.post('/api/admin/manage', async (req, res) => {
  if (!checkRateLimit(req, res)) return;
  const db = loadData();
  const found = findEventByAdminKey(db, req.body.adminKey);
  if (!found) {
    recordFailure(req);
    return res.status(403).json({ error: 'Invalid admin key. Access denied.' });
  }
  clearFailures(req);

  const { code, ev } = found;

  if (req.body.reset) {
    ev.draws = [];
  }

  if ('wishlistUrl' in req.body) {
    const normalized = normalizeUrl(req.body.wishlistUrl);
    if (normalized === null) {
      return res.status(400).json({ error: 'Enter a valid http:// or https:// wishlist link (or leave it blank).' });
    }
    ev.wishlistUrl = normalized;
  }

  await saveData(db);
  const pending = getPendingNames(ev);
  res.json({
    ok: true,
    code,
    name: ev.name,
    wishlistUrl: ev.wishlistUrl,
    total: ev.people.length,
    rolled: ev.people.length - pending.length,
    pending
  });
});

// Download sample CSV helper
app.get('/sample-participants.csv', (req, res) => {
  const samplePath = path.join(__dirname, 'sample-participants.csv');
  if (fs.existsSync(samplePath)) return res.download(samplePath);
  res.type('text/csv').send('Name,Group\nMaria Santos,Santos\nJose Santos,Santos\nAna Reyes,Reyes\nBen Reyes,Reyes\nCarlo Cruz,\nDina Lim,\n');
});

app.get('/', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

function getLocalNetworkUrls(port) {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const iface of Object.values(nets)) {
    for (const net of iface || []) {
      if (net.family === 'IPv4' && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}

app.listen(PORT, '0.0.0.0', () => {
  console.log('\n🎄 Secret Santa Draw (Privacy-First Multi-Group Edition) is running!');
  console.log(`   Local:   http://localhost:${PORT}`);
  const lanUrls = getLocalNetworkUrls(PORT);
  if (lanUrls.length) {
    console.log(`   Network: ${lanUrls.join(', ')}  (share with family on the same Wi-Fi)`);
  }
  console.log('');
});
