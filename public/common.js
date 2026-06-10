/* פונקציות משותפות לשני הדפים */

const DAY_NAMES = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const HEB_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const SHIFT_LABELS = { day: 'יום 07:00–19:00', night: 'לילה 19:00–07:00' };
const SHIFT_TYPES = ['day', 'night'];
const MAX_SHIFTS_PER_WEEK = 4;

const pad = n => String(n).padStart(2, '0');

function parseDateKey(dk) {
  const [y, m, d] = dk.split('-').map(Number);
  return new Date(y, m - 1, d);
}

const dateKeyOf = dt => `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;

/* יום ראשון של השבוע שהתאריך שייך אליו */
function weekKeyOf(dk) {
  const dt = parseDateKey(dk);
  dt.setDate(dt.getDate() - dt.getDay());
  return dateKeyOf(dt);
}

/* כל התאריכים של חודש 'YYYY-MM' */
function monthDateKeys(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const n = new Date(y, m, 0).getDate();
  return Array.from({ length: n }, (_, i) => `${monthKey}-${pad(i + 1)}`);
}

const dayNameOf = dk => DAY_NAMES[parseDateKey(dk).getDay()];
const fmtShort = dk => {
  const [, m, d] = dk.split('-').map(Number);
  return `${d}.${m}`;
};

/* החודש המוצג לפי היסט: 0 = החודש הבא */
function shownMonth(offset) {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() + 1 + offset, 1);
}
function monthKeyOfDate(m) {
  return `${m.getFullYear()}-${pad(m.getMonth() + 1)}`;
}

async function api(path, opts = {}) {
  const token = sessionStorage.getItem(TOKEN_KEY);
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { 'Authorization': 'Bearer ' + token } : {})
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.endsWith('/login')) {
    sessionStorage.removeItem(TOKEN_KEY);
    location.reload();
    throw new Error('פג תוקף החיבור');
  }
  if (!res.ok) throw new Error(data.error || 'שגיאה');
  return data;
}

function showMsg(el, text, cls) {
  el.textContent = text;
  el.className = 'msg ' + cls;
  if (cls === 'ok') setTimeout(() => { el.className = 'msg'; }, 3000);
}
