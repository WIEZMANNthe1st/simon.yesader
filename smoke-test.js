/* בדיקת עשן מקצה לקצה — מריצים על מסד נתונים נקי:  node smoke-test.js */
const BASE = process.env.BASE || 'http://localhost:3000';
let failures = 0;

function assert(cond, msg) {
  console.log((cond ? '  ✓ ' : '  ✗ FAIL: ') + msg);
  if (!cond) failures++;
}

async function call(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json() };
}

const pad = n => String(n).padStart(2, '0');
function weekKeyOf(dk) {
  const [y, m, d] = dk.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() - dt.getDay());
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}
function monthDateKeys(mk) {
  const [y, m] = mk.split('-').map(Number);
  const n = new Date(y, m, 0).getDate();
  return Array.from({ length: n }, (_, i) => `${mk}-${pad(i + 1)}`);
}

(async () => {
  /* ===== כניסות ===== */
  let r = await call('/api/admin/login', { method: 'POST', body: { password: 'wrong' } });
  assert(r.status === 401, 'סיסמת מנהל שגויה נדחית');
  r = await call('/api/admin/login', { method: 'POST', body: { password: '1234' } });
  assert(r.status === 200 && r.data.token, 'כניסת מנהל מצליחה');
  const admin = r.data.token;

  const emps = [];
  for (const name of ['דנה', 'יוסי', 'מיכל', 'אבי', 'נועה', 'רון', 'תמר', 'גיל']) {
    r = await call('/api/admin/employee', { method: 'POST', token: admin, body: { name, code: '1111' } });
    assert(r.status === 200 && r.data.id, `הוספת עובד: ${name}`);
    emps.push(r.data);
  }

  r = await call('/api/names');
  assert(r.data.length >= 8, 'רשימת שמות לכניסה');

  r = await call('/api/login', { method: 'POST', body: { empId: emps[0].id, code: 'bad' } });
  assert(r.status === 401, 'קוד שגוי נדחה');
  r = await call('/api/login', { method: 'POST', body: { empId: emps[0].id, code: '1111' } });
  assert(r.status === 200 && r.data.token, 'כניסת עובד מצליחה');
  let dana = r.data.token;

  /* ===== שינוי קוד אישי על ידי העובד ===== */
  r = await call('/api/my/code', { method: 'POST', token: dana, body: { code: '22' } });
  assert(r.status === 400, 'קוד קצר מדי — נדחה');
  r = await call('/api/my/code', { method: 'POST', token: dana, body: { code: '9876' } });
  assert(r.status === 200, 'שינוי קוד אישי מצליח');
  r = await call('/api/login', { method: 'POST', body: { empId: emps[0].id, code: '1111' } });
  assert(r.status === 401, 'הקוד הישן לא עובד יותר');
  r = await call('/api/login', { method: 'POST', body: { empId: emps[0].id, code: '9876' } });
  assert(r.status === 200, 'כניסה עם הקוד החדש מצליחה');
  dana = r.data.token;
  r = await call('/api/my/code', { method: 'POST', body: { code: '5555' } });
  assert(r.status === 401, 'אורח לא יכול לשנות קוד');

  /* ===== הגשת זמינות חודשית ===== */
  const month = '2026-07';
  const danaBlocked = ['2026-07-14-day', '2026-07-14-night', '2026-07-15-day', '2026-07-15-night'];
  r = await call('/api/month', { method: 'POST', token: dana, body: { month, blocked: danaBlocked, note: 'בבקשה בלי אמצע החודש' } });
  assert(r.status === 200, 'שמירת זמינות חודשית');
  r = await call('/api/month?month=' + month, { token: dana });
  assert(JSON.stringify(r.data.blocked.sort()) === JSON.stringify(danaBlocked.sort()), 'הזמינות נשמרה ונקראה');
  assert(r.data.schedule === null && r.data.published === false, 'סידור לא מפורסם — מוסתר מהעובד');

  r = await call('/api/month', { method: 'POST', token: dana, body: { month, blocked: [...danaBlocked, '2026-08-01-day', 'junk'], note: 'בבקשה בלי אמצע החודש' } });
  assert(r.status === 200, 'שמירה עם מפתחות זרים מתקבלת');
  r = await call('/api/month?month=' + month, { token: dana });
  assert(!r.data.blocked.includes('2026-08-01-day') && !r.data.blocked.includes('junk'), 'תאריך מחוץ לחודש וערך זבל סוננו');

  /* ===== כלל: עד 8 ימים חסומים בחודש ===== */
  r = await call('/api/login', { method: 'POST', body: { empId: emps[1].id, code: '1111' } });
  const yossi = r.data.token;
  const nineDays = [];
  for (let d = 20; d <= 28; d++) nineDays.push(`2026-07-${d}-day`);
  r = await call('/api/month', { method: 'POST', token: yossi, body: { month, blocked: nineDays } });
  assert(r.status === 400, '9 ימים חסומים בחודש — נדחה');
  r = await call('/api/month', { method: 'POST', token: yossi, body: { month, blocked: nineDays.slice(0, 4) } });
  assert(r.status === 200, '4 ימים חסומים בחודש — מותר');
  const doubled = nineDays.slice(0, 8).flatMap(k => [k, k.replace('-day', '-night')]);
  r = await call('/api/month', { method: 'POST', token: yossi, body: { month, blocked: doubled.slice(0, 8) } });
  assert(r.status === 200, 'יום עם שתי משמרות חסומות נספר כיום אחד');
  r = await call('/api/month', { method: 'POST', token: yossi, body: { month: '2026-09', blocked: ['2026-09-05-day'] } });
  assert(r.status === 200, 'חסימה בחודש אחר — מכסה נפרדת');
  // משאירים ליוסי 4 ימים חסומים ביולי
  r = await call('/api/month', { method: 'POST', token: yossi, body: { month, blocked: nineDays.slice(0, 4) } });

  /* ===== תאריך יעד ===== */
  r = await call('/api/admin/deadline', { method: 'POST', token: admin, body: { month: '2026-09', deadline: '2026-06-01' } });
  assert(r.status === 200, 'קביעת תאריך יעד');
  r = await call('/api/month', { method: 'POST', token: dana, body: { month: '2026-09', blocked: ['2026-09-10-day'] } });
  assert(r.status === 400, 'הגשה אחרי תאריך היעד — נדחית');
  r = await call('/api/month?month=2026-09', { token: dana });
  assert(r.data.locked === true && r.data.deadline === '2026-06-01', 'העובד רואה שהחודש נעול');
  const today = new Date();
  const todayKey = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  r = await call('/api/admin/deadline', { method: 'POST', token: admin, body: { month: '2026-09', deadline: todayKey } });
  r = await call('/api/month', { method: 'POST', token: dana, body: { month: '2026-09', blocked: ['2026-09-10-day'] } });
  assert(r.status === 200, 'יום היעד עצמו עדיין פתוח להגשה');
  r = await call('/api/admin/deadline', { method: 'POST', token: admin, body: { month: '2026-09', deadline: '' } });
  assert(r.status === 200 && r.data.deadline === null, 'הסרת תאריך יעד');
  r = await call('/api/admin/deadlines', { token: admin });
  assert(r.status === 200, 'רשימת תאריכי היעד למנהל');
  r = await call('/api/admin/deadline', { method: 'POST', token: dana, body: { month, deadline: '2026-06-01' } });
  assert(r.status === 401, 'עובד לא יכול לקבוע תאריך יעד');

  /* ===== יצירת סידור חודשי אוטומטי ===== */
  r = await call('/api/admin/generate', { method: 'POST', token: admin, body: { month } });
  assert(r.status === 200, 'יצירת סידור חודשי אוטומטי');
  const sched = r.data.schedule;
  const dates = monthDateKeys(month);
  assert(Object.keys(sched).length === dates.length * 2, `${dates.length * 2} משמרות בסידור החודשי`);
  assert(r.data.unfilled.length === 0, 'כל המשבצות מאוישות (8 עובדים)');

  assert(danaBlocked.every(k => !sched[k].includes(emps[0].id)), 'האילוצים של דנה מכובדים');
  assert(nineDays.slice(0, 4).every(k => !sched[k].includes(emps[1].id)), 'האילוצים של יוסי מכובדים');

  // עד 4 משמרות בשבוע קלנדרי
  const weekCounts = {};
  for (const [key, ids] of Object.entries(sched)) {
    const wk = weekKeyOf(key.slice(0, 10));
    for (const id of ids) {
      if (!id) continue;
      weekCounts[id] = weekCounts[id] || {};
      weekCounts[id][wk] = (weekCounts[id][wk] || 0) + 1;
    }
  }
  const maxWeekly = Math.max(...Object.values(weekCounts).flatMap(w => Object.values(w)));
  assert(maxWeekly <= 4, `אף עובד לא עובר 4 משמרות בשבוע קלנדרי (מקסימום בפועל: ${maxWeekly})`);

  // בלי משמרות רצופות
  let sameDay = 0, dayAfterNight = 0;
  dates.forEach((dk, i) => {
    for (const id of sched[`${dk}-day`] || []) {
      if (id && (sched[`${dk}-night`] || []).includes(id)) sameDay++;
      if (id && i > 0 && (sched[`${dates[i - 1]}-night`] || []).includes(id)) dayAfterNight++;
    }
  });
  assert(sameDay === 0, 'אף עובד לא משובץ לשתי משמרות באותו יום');
  assert(dayAfterNight === 0, 'אין משמרת יום מיד אחרי לילה');

  // הוגנות חודשית
  const totals = {};
  Object.values(sched).flat().forEach(id => { if (id) totals[id] = (totals[id] || 0) + 1; });
  const vals = Object.values(totals);
  assert(Math.max(...vals) - Math.min(...vals) <= 3, `חלוקה הוגנת (טווח: ${Math.min(...vals)}–${Math.max(...vals)} משמרות בחודש)`);

  // המנהל רואה את הזמינות והסטטוס
  r = await call('/api/admin/month?month=' + month, { token: admin });
  assert(r.data.constraints[emps[0].id] && r.data.constraints[emps[0].id].note === 'בבקשה בלי אמצע החודש', 'המנהל רואה זמינות והערות');
  assert(r.data.constraints[emps[2].id] === undefined, 'עובד שלא הגיש — מסומן כ"טרם הגיש"');
  assert(r.data.adjacent && Array.isArray(r.data.adjacent.prevNight), 'הקשר חודשים שכנים מוחזר למנהל');

  /* ===== עריכה ידנית שמפרה כללים — נדחית ===== */
  const ids = emps.map(e => e.id);
  const emptySched = () => {
    const s = {};
    for (const dk of dates) { s[`${dk}-day`] = [null, null]; s[`${dk}-night`] = [null, null]; }
    return s;
  };
  // 5 משמרות באותו שבוע קלנדרי (5–9.7 = ראשון–חמישי)
  let bad = emptySched();
  for (let d = 5; d <= 9; d++) bad[`2026-07-${pad(d)}-day`] = [ids[2], null];
  r = await call('/api/admin/schedule', { method: 'POST', token: admin, body: { month, schedule: bad } });
  assert(r.status === 400, 'סידור עם 5 משמרות בשבוע קלנדרי — נדחה');
  bad = emptySched();
  bad['2026-07-10-day'] = [ids[2], null]; bad['2026-07-10-night'] = [ids[2], null];
  r = await call('/api/admin/schedule', { method: 'POST', token: admin, body: { month, schedule: bad } });
  assert(r.status === 400, 'שתי משמרות באותו יום — נדחה');
  bad = emptySched();
  bad['2026-07-10-night'] = [ids[2], null]; bad['2026-07-11-day'] = [ids[2], null];
  r = await call('/api/admin/schedule', { method: 'POST', token: admin, body: { month, schedule: bad } });
  assert(r.status === 400, 'לילה ומיד יום למחרת — נדחה');
  bad = emptySched();
  bad['2026-07-10-day'] = [ids[2], ids[2]];
  r = await call('/api/admin/schedule', { method: 'POST', token: admin, body: { month, schedule: bad } });
  assert(r.status === 400, 'אותו עובד פעמיים באותה משמרת — נדחה');
  r = await call('/api/admin/schedule', { method: 'POST', token: admin, body: { month, schedule: sched } });
  assert(r.status === 200, 'הסידור החוקי של יולי נשמר');

  /* ===== כללים בגבול שבין חודשים ===== */
  const julyLastNight = sched['2026-07-31-night'].filter(Boolean);
  const augDates = monthDateKeys('2026-08');
  const augEmpty = {};
  for (const dk of augDates) { augEmpty[`${dk}-day`] = [null, null]; augEmpty[`${dk}-night`] = [null, null]; }
  const augBad = { ...augEmpty, '2026-08-01-day': [julyLastNight[0], null] };
  r = await call('/api/admin/schedule', { method: 'POST', token: admin, body: { month: '2026-08', schedule: augBad } });
  assert(r.status === 400, 'לילה אחרון של יולי → יום ראשון של אוגוסט — נדחה (רצף בין חודשים)');

  r = await call('/api/admin/generate', { method: 'POST', token: admin, body: { month: '2026-08' } });
  assert(r.status === 200, 'יצירת סידור לאוגוסט');
  const augSched = r.data.schedule;
  const aug1Day = augSched['2026-08-01-day'] || [];
  assert(julyLastNight.every(id => !aug1Day.includes(id)), 'הגנרטור נמנע מרצף בגבול יולי-אוגוסט');
  // השבוע 26.7–1.8 משותף לשני החודשים — בודקים שהסכום המשולב לא עובר 4
  const boundaryWeek = '2026-07-26';
  const combined = {};
  for (const s of [sched, augSched]) {
    for (const [key, ids2] of Object.entries(s)) {
      if (weekKeyOf(key.slice(0, 10)) !== boundaryWeek) continue;
      ids2.forEach(id => { if (id) combined[id] = (combined[id] || 0) + 1; });
    }
  }
  const maxBoundary = Math.max(...Object.values(combined));
  assert(maxBoundary <= 4, `בשבוע המשותף ליולי ואוגוסט אף עובד לא עובר 4 משמרות (מקסימום: ${maxBoundary})`);

  /* ===== פרסום והרשאות ===== */
  r = await call('/api/admin/publish', { method: 'POST', token: admin, body: { month, published: true } });
  assert(r.status === 200, 'פרסום סידור יולי');
  r = await call('/api/month?month=' + month, { token: dana });
  assert(r.data.published && r.data.schedule && Object.keys(r.data.schedule).length === dates.length * 2, 'העובד רואה את הסידור החודשי אחרי פרסום');
  r = await call('/api/month?month=2026-08', { token: dana });
  assert(r.data.schedule === null, 'סידור אוגוסט (טיוטה) מוסתר מהעובד');

  r = await call('/api/admin/month?month=' + month, { token: dana });
  assert(r.status === 401, 'עובד חסום מ-API של מנהל');
  r = await call('/api/admin/month?month=' + month, {});
  assert(r.status === 401, 'אורח חסום מ-API של מנהל');

  /* ===== גיבוי ושחזור ===== */
  let raw = await fetch(BASE + '/api/admin/backup', { headers: { Authorization: 'Bearer ' + admin } });
  assert(raw.status === 200 && (raw.headers.get('content-disposition') || '').includes('attachment'), 'הורדת גיבוי כקובץ');
  const backup = await raw.json();
  assert(Array.isArray(backup.employees) && backup.employees.length === 8 && backup.months['2026-07'], 'הגיבוי מכיל את כל הנתונים');

  r = await call('/api/admin/restore', { method: 'POST', token: admin, body: { db: { bad: true } } });
  assert(r.status === 400, 'שחזור מקובץ לא תקין — נדחה');
  r = await call('/api/admin/restore', { method: 'POST', token: admin, body: { db: backup } });
  assert(r.status === 200 && r.data.employees === 8, 'שחזור מגיבוי מצליח');
  r = await call('/api/month?month=' + month, { token: dana });
  assert(r.data.published && r.data.blocked.length === danaBlocked.length, 'הנתונים שלמים אחרי שחזור');
  raw = await fetch(BASE + '/api/admin/backup');
  assert(raw.status === 401, 'אורח חסום מגיבוי');

  console.log(failures === 0 ? '\n=== כל הבדיקות עברו ===' : `\n=== ${failures} בדיקות נכשלו ===`);
  process.exitCode = failures === 0 ? 0 : 1;
})().catch(e => { console.error('שגיאה:', e.message); process.exitCode = 1; });
