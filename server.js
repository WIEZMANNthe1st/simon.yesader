/*
 * מערכת סידור עבודה — שרת
 * אין תלויות חיצוניות: Node.js בלבד (גרסה 18 ומעלה)
 * הרצה:  node server.js
 *
 * הכול מתנהל ברמה חודשית: עובדים מגישים זמינות לחודש,
 * והמנהל יוצר, עורך ומפרסם סידור עבודה לחודש שלם.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
// DATA_DIR ניתן לקביעה במשתנה סביבה — למשל דיסק קבוע ב-Render: DATA_DIR=/var/data
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const SHIFT_TYPES = ['day', 'night']; // 07:00–19:00, 19:00–07:00
const SLOTS_PER_SHIFT = 2;            // שני עובדים בכל משמרת

/* כללי המערכת */
const MAX_SHIFTS_PER_WEEK = 4;          // עובד לא עובד יותר מ-4 משמרות בשבוע קלנדרי (ראשון–שבת)
const MAX_BLOCKED_DAYS_PER_MONTH = 8;   // עובד יכול לחסום עד 8 ימים בחודש
const MIN_CODE_LENGTH = 4;

const DAY_NAMES = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const HEB_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];

/* ---------- עזרי תאריכים (מפתח תאריך: 'YYYY-MM-DD') ---------- */
const pad = n => String(n).padStart(2, '0');
const dateKeyOf = dt => `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;

function parseDate(dk) {
  const [y, m, d] = dk.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function monthDates(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const n = new Date(y, m, 0).getDate();
  return Array.from({ length: n }, (_, i) => `${monthKey}-${pad(i + 1)}`);
}

function addDays(dk, n) {
  const dt = parseDate(dk);
  dt.setDate(dt.getDate() + n);
  return dateKeyOf(dt);
}

/* יום ראשון של השבוע שהתאריך שייך אליו */
function weekKeyOf(dk) {
  const dt = parseDate(dk);
  dt.setDate(dt.getDate() - dt.getDay());
  return dateKeyOf(dt);
}

function shiftMonth(monthKey, n) {
  const [y, m] = monthKey.split('-').map(Number);
  const dt = new Date(y, m - 1 + n, 1);
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}`;
}

const fmtDate = dk => {
  const [y, m, d] = dk.split('-').map(Number);
  return `${d}.${m}.${y}`;
};
const fmtShort = dk => {
  const [, m, d] = dk.split('-').map(Number);
  return `${d}.${m}`;
};
const dayName = dk => DAY_NAMES[parseDate(dk).getDay()];

/* ---------- מסד נתונים (קובץ JSON + סנכרון ענן אופציונלי) ---------- */
let db;

function loadDb() {
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch {
    db = {
      settings: { adminPassword: process.env.ADMIN_PASSWORD || '1234' },
      employees: [],
      months: {}
    };
    saveDb();
  }
  if (!db.settings) db.settings = { adminPassword: '1234' };
  if (!db.employees) db.employees = [];
  if (!db.months) db.months = {};
  // חודש: { constraints: { empId: { blocked, note } }, schedule, published, deadline }
}

function writeLocal() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
}

function saveDb() {
  writeLocal();
  cloudSave();
}

/* ---------- סנכרון לענן (Supabase) ----------
 * ב-Render החינמי הדיסק נמחק בכל הפעלה מחדש, לכן הנתונים נשמרים גם
 * בטבלת kv ב-Supabase (חינמי). מופעל רק אם מוגדרים משתני הסביבה:
 *   SUPABASE_URL  — כתובת הפרויקט (https://xxxx.supabase.co)
 *   SUPABASE_KEY  — מפתח service_role (סודי, נשמר רק בשרת)
 * טבלה נדרשת (פעם אחת, ב-SQL Editor של Supabase):
 *   create table kv (id text primary key, data jsonb);
 */
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';
const cloudEnabled = !!(SUPABASE_URL && SUPABASE_KEY);
let cloudStatus = { enabled: cloudEnabled, lastSync: null, lastError: null };

const sbHeaders = () => ({
  'apikey': SUPABASE_KEY,
  'Authorization': 'Bearer ' + SUPABASE_KEY,
  'Content-Type': 'application/json'
});

async function cloudLoad() {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/kv?id=eq.main&select=data`, { headers: sbHeaders() });
  if (!res.ok) throw new Error(`טעינה מהענן נכשלה (${res.status}): ${await res.text()}`);
  const rows = await res.json();
  return rows.length ? rows[0].data : null;
}

async function cloudPush() {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/kv`, {
    method: 'POST',
    headers: { ...sbHeaders(), 'Prefer': 'resolution=merge-duplicates' },
    body: JSON.stringify([{ id: 'main', data: db }])
  });
  if (!res.ok) throw new Error(`שמירה לענן נכשלה (${res.status}): ${await res.text()}`);
}

/* שמירות צפופות מאוחדות לדחיפה אחת */
let cloudSaveTimer = null;
function cloudSave() {
  if (!cloudEnabled) return;
  clearTimeout(cloudSaveTimer);
  cloudSaveTimer = setTimeout(async () => {
    try {
      await cloudPush();
      cloudStatus.lastSync = new Date().toISOString();
      cloudStatus.lastError = null;
    } catch (e) {
      cloudStatus.lastError = e.message;
      console.error('✗', e.message);
    }
  }, 500);
}

/* בעליית השרת: הענן הוא מקור האמת */
async function initCloud() {
  if (!cloudEnabled) {
    console.log('ℹ סנכרון ענן כבוי (לא הוגדרו SUPABASE_URL / SUPABASE_KEY) — הנתונים נשמרים בקובץ מקומי בלבד');
    return;
  }
  try {
    const cloudDb = await cloudLoad();
    if (cloudDb && cloudDb.settings) {
      db = cloudDb;
      writeLocal();
      cloudStatus.lastSync = new Date().toISOString();
      console.log('✓ הנתונים נטענו מהענן (Supabase)');
    } else {
      await cloudPush();
      cloudStatus.lastSync = new Date().toISOString();
      console.log('✓ חיבור לענן הוקם — הנתונים הנוכחיים הועלו אליו');
    }
  } catch (e) {
    cloudStatus.lastError = e.message;
    console.error('✗ אתחול הענן נכשל — ממשיכים עם הנתונים המקומיים:', e.message);
  }
}

function getMonth(monthKey) {
  if (!db.months[monthKey]) {
    db.months[monthKey] = { constraints: {}, schedule: {}, published: false };
  }
  const m = db.months[monthKey];
  if (!m.constraints) m.constraints = {};
  if (!m.schedule) m.schedule = {};
  return m;
}

/* האם עבר תאריך היעד להגשת זמינות לחודש (יום היעד עצמו עדיין פתוח) */
function isMonthLocked(monthKey) {
  const m = db.months[monthKey];
  if (!m || !m.deadline) return false;
  return new Date() >= parseDate(addDays(m.deadline, 1));
}

/* ---------- אימות ---------- */
const tokens = new Map(); // token -> { role: 'employee'|'admin', empId? }

function newToken(payload) {
  const t = crypto.randomBytes(24).toString('hex');
  tokens.set(t, payload);
  return t;
}

function getAuth(req) {
  const h = req.headers['authorization'] || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : null;
  return t ? tokens.get(t) : null;
}

/* ---------- הקשר מחודשים שכנים (לכללי שבוע ורצף בגבולות החודש) ---------- */
function adjacentContext(monthKey) {
  const weekCounts = {}; // empId -> { weekKey: count }
  const bump = (id, wk) => {
    if (!weekCounts[id]) weekCounts[id] = {};
    weekCounts[id][wk] = (weekCounts[id][wk] || 0) + 1;
  };
  for (const adj of [shiftMonth(monthKey, -1), shiftMonth(monthKey, 1)]) {
    const sched = (db.months[adj] || {}).schedule || {};
    for (const [key, ids] of Object.entries(sched)) {
      const wk = weekKeyOf(key.slice(0, 10));
      (ids || []).forEach(id => { if (id) bump(id, wk); });
    }
  }
  const dates = monthDates(monthKey);
  const prevSched = (db.months[shiftMonth(monthKey, -1)] || {}).schedule || {};
  const nextSched = (db.months[shiftMonth(monthKey, 1)] || {}).schedule || {};
  return {
    weekCounts,
    prevNight: prevSched[`${addDays(dates[0], -1)}-night`] || [],
    nextDayShift: nextSched[`${addDays(dates[dates.length - 1], 1)}-day`] || []
  };
}

/* ---------- אלגוריתם שיבוץ אוטומטי לחודש ----------
 * כללים קשיחים:
 *   - לא משבצים עובד למשמרת שסימן בה אילוץ.
 *   - מקסימום 4 משמרות בשבוע קלנדרי (כולל שיבוצים מחודשים שכנים).
 *   - בלי שתי משמרות רצופות: לא שתיים באותו יום, ולא לילה ומיד אחריו יום למחרת
 *     (גם בגבול שבין חודשים).
 * הוגנות: מי שעבד הכי מעט החודש משובץ ראשון, עם איזון משני של לילות.
 */
function generateMonthSchedule(monthKey) {
  const m = getMonth(monthKey);
  const employees = db.employees.filter(e => e.active !== false);
  const dates = monthDates(monthKey);
  const ctx = adjacentContext(monthKey);
  const blockedOf = {};
  employees.forEach(e => {
    blockedOf[e.id] = new Set((m.constraints[e.id] || {}).blocked || []);
  });

  function attempt() {
    const schedule = {};
    const total = {}, nights = {}, weekCount = {};
    employees.forEach(e => {
      total[e.id] = 0; nights[e.id] = 0;
      weekCount[e.id] = { ...(ctx.weekCounts[e.id] || {}) };
    });

    dates.forEach((dk, i) => {
      const wk = weekKeyOf(dk);
      for (const type of SHIFT_TYPES) {
        const key = `${dk}-${type}`;
        const prevNightIds = i > 0 ? (schedule[`${dates[i - 1]}-night`] || []) : ctx.prevNight;
        const eligible = employees.filter(e => {
          if (blockedOf[e.id].has(key)) return false;
          if ((weekCount[e.id][wk] || 0) >= MAX_SHIFTS_PER_WEEK) return false;
          const otherType = type === 'day' ? 'night' : 'day';
          if ((schedule[`${dk}-${otherType}`] || []).includes(e.id)) return false;
          if (type === 'day' && prevNightIds.includes(e.id)) return false;
          if (type === 'night' && i === dates.length - 1 && ctx.nextDayShift.includes(e.id)) return false;
          return true;
        });
        // מיון לפי הוגנות: סה"כ משמרות החודש, אחר כך לילות, אחר כך אקראי
        eligible.sort((a, b) =>
          (total[a.id] - total[b.id]) ||
          (type === 'night' ? (nights[a.id] - nights[b.id]) : 0) ||
          (Math.random() - 0.5)
        );
        const picked = eligible.slice(0, SLOTS_PER_SHIFT).map(e => e.id);
        while (picked.length < SLOTS_PER_SHIFT) picked.push(null);
        picked.forEach(id => {
          if (id) {
            total[id]++;
            if (type === 'night') nights[id]++;
            weekCount[id][wk] = (weekCount[id][wk] || 0) + 1;
          }
        });
        schedule[key] = picked;
      }
    });

    const unfilled = Object.entries(schedule)
      .filter(([, ids]) => ids.includes(null)).map(([k]) => k);
    return { schedule, unfilled };
  }

  // כמה ניסיונות אקראיים — נבחרת התוצאה עם הכי מעט משבצות ריקות
  let best = attempt();
  for (let i = 0; i < 60 && best.unfilled.length > 0; i++) {
    const cand = attempt();
    if (cand.unfilled.length < best.unfilled.length) best = cand;
  }
  return best;
}

/* בדיקת חוקיות של סידור חודשי (גם לעריכה ידנית) — מחזירה רשימת הפרות בעברית */
function monthViolations(monthKey, schedule) {
  const nameOf = id => (db.employees.find(e => e.id === id) || { name: '?' }).name;
  const msgs = [];
  const dates = monthDates(monthKey);
  const ctx = adjacentContext(monthKey);

  // ספירת משמרות לפי שבוע קלנדרי (כולל חודשים שכנים)
  const weekCount = {};
  const bump = (id, wk) => {
    if (!weekCount[id]) weekCount[id] = { ...(ctx.weekCounts[id] || {}) };
    weekCount[id][wk] = (weekCount[id][wk] || 0) + 1;
  };

  for (const dk of dates) {
    const wk = weekKeyOf(dk);
    for (const type of SHIFT_TYPES) {
      const ids = schedule[`${dk}-${type}`] || [];
      if (ids[0] && ids[0] === ids[1]) {
        msgs.push(`${nameOf(ids[0])} משובץ/ת פעמיים באותה משמרת (${dayName(dk)} ${fmtShort(dk)})`);
      }
      ids.forEach(id => { if (id) bump(id, wk); });
    }
  }

  for (const [id, weeks] of Object.entries(weekCount)) {
    for (const [wk, c] of Object.entries(weeks)) {
      if (c > MAX_SHIFTS_PER_WEEK) {
        msgs.push(`${nameOf(id)} משובץ/ת ל-${c} משמרות בשבוע שמתחיל ב-${fmtShort(wk)} — המקסימום הוא ${MAX_SHIFTS_PER_WEEK}`);
      }
    }
  }

  dates.forEach((dk, i) => {
    const day = schedule[`${dk}-day`] || [];
    const night = schedule[`${dk}-night`] || [];
    for (const id of day) {
      if (id && night.includes(id)) {
        msgs.push(`${nameOf(id)} משובץ/ת לשתי משמרות רצופות ב${dayName(dk)} ${fmtShort(dk)}`);
      }
    }
    const nextDay = i < dates.length - 1 ? (schedule[`${dates[i + 1]}-day`] || []) : ctx.nextDayShift;
    for (const id of night) {
      if (id && nextDay.includes(id)) {
        msgs.push(`${nameOf(id)} משובץ/ת ללילה של ${fmtShort(dk)} ומיד אחריו למשמרת יום — משמרות רצופות`);
      }
    }
  });
  // גבול עם החודש הקודם: לילה אחרון של החודש הקודם → יום ראשון של החודש הזה
  for (const id of schedule[`${dates[0]}-day`] || []) {
    if (id && ctx.prevNight.includes(id)) {
      msgs.push(`${nameOf(id)} משובץ/ת ללילה האחרון של החודש הקודם ומיד למשמרת יום ב-${fmtShort(dates[0])} — משמרות רצופות`);
    }
  }

  return msgs;
}

/* ---------- עזרי HTTP ---------- */
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => {
      data += c;
      if (data.length > 2e6) { reject(new Error('body too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function serveStatic(res, urlPath) {
  let file = urlPath === '/' ? '/index.html' : urlPath;
  if (file === '/admin') file = '/admin.html';
  const full = path.join(PUBLIC_DIR, path.normalize(file));
  if (!full.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end(); return; }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('לא נמצא'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(data);
  });
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;
const BLOCKED_KEY_RE = /^(\d{4}-\d{2}-\d{2})-(day|night)$/;

/* ---------- ראוטר ---------- */
async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;
  const auth = getAuth(req);

  /* --- ציבורי --- */
  if (p === '/api/names' && method === 'GET') {
    return sendJson(res, 200, db.employees.filter(e => e.active !== false)
      .map(e => ({ id: e.id, name: e.name })));
  }

  if (p === '/api/login' && method === 'POST') {
    const { empId, code } = await readBody(req);
    const emp = db.employees.find(e => e.id === empId && e.active !== false);
    if (!emp || String(emp.code) !== String(code || '')) {
      return sendJson(res, 401, { error: 'שם או קוד שגויים' });
    }
    return sendJson(res, 200, { token: newToken({ role: 'employee', empId: emp.id }), name: emp.name });
  }

  if (p === '/api/admin/login' && method === 'POST') {
    const { password } = await readBody(req);
    if (String(password || '') !== String(db.settings.adminPassword)) {
      return sendJson(res, 401, { error: 'סיסמה שגויה' });
    }
    return sendJson(res, 200, { token: newToken({ role: 'admin' }) });
  }

  /* --- עובד מחובר --- */
  if (p === '/api/month' && method === 'GET') {
    if (!auth || auth.role !== 'employee') return sendJson(res, 401, { error: 'לא מחובר' });
    const monthKey = url.searchParams.get('month');
    if (!MONTH_RE.test(monthKey || '')) return sendJson(res, 400, { error: 'חודש לא תקין' });
    const m = getMonth(monthKey);
    const mine = m.constraints[auth.empId] || { blocked: [], note: '' };
    const names = {};
    db.employees.forEach(e => { names[e.id] = e.name; });
    return sendJson(res, 200, {
      blocked: mine.blocked || [],
      note: mine.note || '',
      published: !!m.published,
      schedule: m.published ? m.schedule : null,
      names,
      myId: auth.empId,
      maxBlockedDays: MAX_BLOCKED_DAYS_PER_MONTH,
      deadline: m.deadline || null,
      locked: isMonthLocked(monthKey)
    });
  }

  if (p === '/api/month' && method === 'POST') {
    if (!auth || auth.role !== 'employee') return sendJson(res, 401, { error: 'לא מחובר' });
    const { month: monthKey, blocked, note } = await readBody(req);
    if (!MONTH_RE.test(monthKey || '')) return sendJson(res, 400, { error: 'חודש לא תקין' });

    // אכיפת תאריך היעד
    if (isMonthLocked(monthKey)) {
      return sendJson(res, 400, {
        error: `ההגשה לחודש זה נסגרה — תאריך היעד היה ${fmtDate(db.months[monthKey].deadline)}. לשינויים פנו למנהל.`
      });
    }

    // ניקוי: רק מפתחות תקינים של תאריכים בתוך החודש הזה
    const cleanBlocked = (Array.isArray(blocked) ? blocked : [])
      .filter(k => {
        const mt = typeof k === 'string' && k.match(BLOCKED_KEY_RE);
        return mt && mt[1].startsWith(monthKey + '-');
      })
      .slice(0, 62);

    // אכיפת המגבלה: עד 8 ימים חסומים בחודש (יום נספר פעם אחת)
    const days = new Set(cleanBlocked.map(k => k.slice(0, 10)));
    if (days.size > MAX_BLOCKED_DAYS_PER_MONTH) {
      const mIdx = parseInt(monthKey.slice(5), 10) - 1;
      return sendJson(res, 400, {
        error: `אפשר לחסום עד ${MAX_BLOCKED_DAYS_PER_MONTH} ימים בחודש ${HEB_MONTHS[mIdx]} — סימנתם ${days.size} ימים. הסירו חסימות ונסו שוב.`
      });
    }

    getMonth(monthKey).constraints[auth.empId] = {
      blocked: cleanBlocked,
      note: String(note || '').slice(0, 500),
      updatedAt: new Date().toISOString()
    };
    saveDb();
    return sendJson(res, 200, { ok: true });
  }

  /* שינוי קוד אישי על ידי העובד עצמו */
  if (p === '/api/my/code' && method === 'POST') {
    if (!auth || auth.role !== 'employee') return sendJson(res, 401, { error: 'לא מחובר' });
    const { code } = await readBody(req);
    if (!code || String(code).length < MIN_CODE_LENGTH) {
      return sendJson(res, 400, { error: `הקוד חייב להכיל לפחות ${MIN_CODE_LENGTH} תווים` });
    }
    const emp = db.employees.find(e => e.id === auth.empId);
    if (!emp) return sendJson(res, 404, { error: 'עובד לא נמצא' });
    emp.code = String(code).slice(0, 20);
    saveDb();
    return sendJson(res, 200, { ok: true });
  }

  /* --- מנהל --- */
  if (p.startsWith('/api/admin/')) {
    if (p !== '/api/admin/login') {
      if (!auth || auth.role !== 'admin') return sendJson(res, 401, { error: 'לא מחובר כמנהל' });
    }

    if (p === '/api/admin/month' && method === 'GET') {
      const monthKey = url.searchParams.get('month');
      if (!MONTH_RE.test(monthKey || '')) return sendJson(res, 400, { error: 'חודש לא תקין' });
      const m = getMonth(monthKey);
      return sendJson(res, 200, {
        employees: db.employees,
        constraints: m.constraints,
        schedule: m.schedule,
        published: !!m.published,
        deadline: m.deadline || null,
        adjacent: adjacentContext(monthKey)
      });
    }

    if (p === '/api/admin/employee' && method === 'POST') {
      const { name, code } = await readBody(req);
      if (!name || !String(name).trim()) return sendJson(res, 400, { error: 'חסר שם' });
      const emp = {
        id: crypto.randomUUID(),
        name: String(name).trim().slice(0, 50),
        code: String(code || Math.floor(1000 + Math.random() * 9000)).slice(0, 20),
        active: true
      };
      db.employees.push(emp);
      saveDb();
      return sendJson(res, 200, emp);
    }

    const empMatch = p.match(/^\/api\/admin\/employee\/([\w-]+)$/);
    if (empMatch) {
      const emp = db.employees.find(e => e.id === empMatch[1]);
      if (!emp) return sendJson(res, 404, { error: 'עובד לא נמצא' });
      if (method === 'PUT') {
        const { name, code, active } = await readBody(req);
        if (name !== undefined) emp.name = String(name).trim().slice(0, 50);
        if (code !== undefined) emp.code = String(code).slice(0, 20);
        if (active !== undefined) emp.active = !!active;
        saveDb();
        return sendJson(res, 200, emp);
      }
      if (method === 'DELETE') {
        db.employees = db.employees.filter(e => e.id !== emp.id);
        saveDb();
        return sendJson(res, 200, { ok: true });
      }
    }

    if (p === '/api/admin/generate' && method === 'POST') {
      const { month: monthKey } = await readBody(req);
      if (!MONTH_RE.test(monthKey || '')) return sendJson(res, 400, { error: 'חודש לא תקין' });
      const { schedule, unfilled } = generateMonthSchedule(monthKey);
      getMonth(monthKey).schedule = schedule;
      saveDb();
      return sendJson(res, 200, { schedule, unfilled });
    }

    if (p === '/api/admin/schedule' && method === 'POST') {
      const { month: monthKey, schedule } = await readBody(req);
      if (!MONTH_RE.test(monthKey || '')) return sendJson(res, 400, { error: 'חודש לא תקין' });
      const clean = {};
      for (const dk of monthDates(monthKey)) {
        for (const type of SHIFT_TYPES) {
          const key = `${dk}-${type}`;
          const ids = Array.isArray(schedule && schedule[key]) ? schedule[key] : [];
          clean[key] = [0, 1].map(i =>
            db.employees.some(e => e.id === ids[i]) ? ids[i] : null);
        }
      }
      const violations = monthViolations(monthKey, clean);
      if (violations.length) {
        return sendJson(res, 400, { error: 'הסידור מפר את הכללים: ' + violations.join(' • ') });
      }
      getMonth(monthKey).schedule = clean;
      saveDb();
      return sendJson(res, 200, { ok: true });
    }

    if (p === '/api/admin/publish' && method === 'POST') {
      const { month: monthKey, published } = await readBody(req);
      if (!MONTH_RE.test(monthKey || '')) return sendJson(res, 400, { error: 'חודש לא תקין' });
      getMonth(monthKey).published = !!published;
      saveDb();
      return sendJson(res, 200, { ok: true });
    }

    /* מצב סנכרון הענן */
    if (p === '/api/admin/status' && method === 'GET') {
      return sendJson(res, 200, cloudStatus);
    }

    if (p === '/api/admin/deadlines' && method === 'GET') {
      const deadlines = {};
      for (const [mk, m] of Object.entries(db.months)) {
        if (m.deadline) deadlines[mk] = m.deadline;
      }
      return sendJson(res, 200, deadlines);
    }

    if (p === '/api/admin/deadline' && method === 'POST') {
      const { month: monthKey, deadline } = await readBody(req);
      if (!MONTH_RE.test(monthKey || '')) return sendJson(res, 400, { error: 'חודש לא תקין' });
      const m = getMonth(monthKey);
      if (!deadline) {
        delete m.deadline;
      } else {
        if (!DATE_RE.test(String(deadline))) return sendJson(res, 400, { error: 'תאריך יעד לא תקין' });
        m.deadline = String(deadline);
      }
      saveDb();
      return sendJson(res, 200, { ok: true, deadline: m.deadline || null });
    }

    /* גיבוי: הורדת כל הנתונים כקובץ JSON */
    if (p === '/api/admin/backup' && method === 'GET') {
      const body = JSON.stringify(db, null, 2);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="shift-scheduler-backup-${new Date().toISOString().slice(0, 10)}.json"`,
        'Cache-Control': 'no-store'
      });
      return res.end(body);
    }

    /* שחזור מגיבוי: מחליף את כל הנתונים */
    if (p === '/api/admin/restore' && method === 'POST') {
      const body = await readBody(req);
      const incoming = body && body.db;
      if (!incoming || typeof incoming !== 'object' ||
          !Array.isArray(incoming.employees) ||
          typeof incoming.months !== 'object' ||
          !incoming.settings || !incoming.settings.adminPassword) {
        return sendJson(res, 400, { error: 'קובץ הגיבוי אינו תקין — ודאו שזהו קובץ שהורד מכפתור הגיבוי' });
      }
      db = {
        settings: incoming.settings,
        employees: incoming.employees,
        months: incoming.months
      };
      saveDb();
      return sendJson(res, 200, { ok: true, employees: db.employees.length, months: Object.keys(db.months).length });
    }

    if (p === '/api/admin/password' && method === 'POST') {
      const { password } = await readBody(req);
      if (!password || String(password).length < 4) {
        return sendJson(res, 400, { error: 'סיסמה חייבת להכיל לפחות 4 תווים' });
      }
      db.settings.adminPassword = String(password);
      saveDb();
      return sendJson(res, 200, { ok: true });
    }
  }

  sendJson(res, 404, { error: 'נתיב לא קיים' });
}

/* ---------- שרת ---------- */
(async () => {
  loadDb();
  await initCloud();

  http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    try {
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
      } else {
        serveStatic(res, url.pathname);
      }
    } catch (err) {
      sendJson(res, 500, { error: 'שגיאת שרת: ' + err.message });
    }
  }).listen(PORT, () => {
    console.log(`✓ מערכת סידור עבודה פועלת: http://localhost:${PORT}`);
    console.log(`  דף עובדים:  http://localhost:${PORT}/`);
    console.log(`  דף ניהול:   http://localhost:${PORT}/admin`);
  });
})();
