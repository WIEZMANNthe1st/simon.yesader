/*
 * בדיקת סנכרון הענן — מדמה Supabase מקומית ומוודאת שהנתונים
 * שורדים "מחיקת דיסק" כמו שקורה ב-Render החינמי.
 * הרצה:  node cloud-test.js
 */
const http = require('http');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const MOCK_PORT = 4001;
const APP_PORT = 4002;
const APP = `http://localhost:${APP_PORT}`;
let failures = 0;

function assert(cond, msg) {
  console.log((cond ? '  ✓ ' : '  ✗ FAIL: ') + msg);
  if (!cond) failures++;
}

/* --- שרת שמדמה את Supabase REST (טבלת kv בזיכרון) --- */
const store = {}; // id -> data
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    if (req.url.startsWith('/rest/v1/kv') && req.method === 'GET') {
      const rows = store.main ? [{ data: store.main }] : [];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(rows));
    }
    if (req.url.startsWith('/rest/v1/kv') && req.method === 'POST') {
      for (const row of JSON.parse(body)) store[row.id] = row.data;
      res.writeHead(201, { 'Content-Type': 'application/json' });
      return res.end('[]');
    }
    res.writeHead(404); res.end();
  });
});

function startApp(dataDir) {
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: {
      ...process.env,
      PORT: APP_PORT,
      DATA_DIR: dataDir,
      SUPABASE_URL: `http://localhost:${MOCK_PORT}`,
      SUPABASE_KEY: 'test-key'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', d => process.stdout.write('    [שרת] ' + d));
  child.stderr.on('data', d => process.stdout.write('    [שרת!] ' + d));
  return child;
}

async function waitForApp() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(APP + '/api/names');
      if (r.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('השרת לא עלה');
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  await new Promise(r => mock.listen(MOCK_PORT, r));
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'shift-data-'));

  /* שלב 1: שרת עם ענן ריק — מעלה את הנתונים ההתחלתיים */
  let app = startApp(dir1);
  await waitForApp();

  let r = await fetch(APP + '/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: '1234' }) });
  const admin = (await r.json()).token;
  r = await fetch(APP + '/api/admin/employee', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + admin }, body: JSON.stringify({ name: 'עובד ענן', code: '7777' }) });
  assert(r.status === 200, 'נוסף עובד בזמן שהסנכרון פעיל');

  await sleep(1200); // ממתינים לדחיפה לענן (debounce 500ms)
  assert(store.main && store.main.employees.some(e => e.name === 'עובד ענן'), 'העובד נדחף לענן אוטומטית');

  r = await fetch(APP + '/api/admin/status', { headers: { Authorization: 'Bearer ' + admin } });
  const status = await r.json();
  assert(status.enabled && status.lastSync && !status.lastError, 'חיווי הסנכרון מדווח תקין');

  /* שלב 2: "מחיקת דיסק" — עוצרים את השרת, מוחקים את תיקיית הנתונים, ומפעילים מחדש */
  app.kill();
  await sleep(500);
  fs.rmSync(dir1, { recursive: true, force: true });
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'shift-data-'));

  app = startApp(dir2);
  await waitForApp();

  r = await fetch(APP + '/api/names');
  const names = await r.json();
  assert(names.some(n => n.name === 'עובד ענן'), 'אחרי מחיקת הדיסק והפעלה מחדש — הנתונים חזרו מהענן');

  r = await fetch(APP + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ empId: names[0].id, code: '7777' }) });
  assert(r.status === 200, 'גם הקוד האישי של העובד שרד');

  app.kill();
  mock.close();
  fs.rmSync(dir2, { recursive: true, force: true });

  console.log(failures === 0 ? '\n=== בדיקת הענן עברה ===' : `\n=== ${failures} בדיקות נכשלו ===`);
  process.exitCode = failures === 0 ? 0 : 1;
})().catch(e => { console.error('שגיאה:', e.message); process.exitCode = 1; });
