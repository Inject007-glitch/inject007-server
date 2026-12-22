// Inject007 Remote Control server — zero dependencies, Node >= 18
// Run: node server.js   (env: PORT, ADMIN_USER, ADMIN_PASS, DATA_FILE)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'change-me-now';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');

let db = { users: {}, sessions: {} };
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) {}
db.users = db.users || {}; db.sessions = db.sessions || {};
db.settings = db.settings || {};
db.settings.maintenance = db.settings.maintenance || { on: false, message: 'التطبيق في وضع الصيانة، جرّب بعد شوية.' };
db.settings.update = db.settings.update || { latestVersionCode: 0, apkUrl: '', message: '', force: false };
function appInfo(u) {
  const seen = (u && u.filesSeenAt) || 0;
  return {
    maintenance: db.settings.maintenance,
    update: db.settings.update,
    newFiles: u ? (u.files || []).filter(f => (f.uploaded || 0) > seen).length : 0
  };
}
function save() { try { fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2)); } catch (e) { console.error('save', e); } }

function hashPass(pass, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(String(pass), salt, 32).toString('hex');
  return salt + ':' + h;
}
function checkPass(pass, stored) {
  try {
    const [salt, h] = String(stored).split(':');
    const calc = crypto.scryptSync(String(pass), salt, 32);
    return crypto.timingSafeEqual(calc, Buffer.from(h, 'hex'));
  } catch (e) { return false; }
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

// basic rate limit: 30 req/min/IP on auth endpoints
const hits = {};
function rateLimited(ip) {
  const now = Date.now();
  hits[ip] = (hits[ip] || []).filter(t => now - t < 60000);
  hits[ip].push(now);
  return hits[ip].length > 30;
}

function readBody(req) {
  return new Promise(resolve => {
    let b = '';
    req.on('data', c => { b += c; if (b.length > 9000000) req.destroy(); });
    req.on('end', () => {
      const ct = req.headers['content-type'] || '';
      try {
        if (ct.includes('application/json')) resolve(JSON.parse(b || '{}'));
        else resolve(Object.fromEntries(new URLSearchParams(b)));
      } catch (e) { resolve({}); }
    });
  });
}
function json(res, code, obj) {
  const s = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(s);
}
function html(res, body) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(body);
}
function redirect(res, to) { res.writeHead(302, { Location: to }); res.end(); }

const adminSessions = new Set();
function isAdmin(req) {
  const cookie = req.headers.cookie || '';
  const m = cookie.match(/admin=([a-f0-9]+)/);
  return m && adminSessions.has(m[1]);
}


function publicUser(u){return {username:u.username,enabled:!!u.enabled,expires:u.expires||null,created:u.created||null,lastLogin:u.lastLogin||null,device:u.device||'',boundDevice:u.boundDeviceId?{name:u.boundDeviceName||u.device||'',at:u.boundDeviceAt||null}:null};}
function deviceCheck(u,deviceId,deviceName){const id=String(deviceId||'').trim().slice(0,80);if(!id)return{ok:false,message:'حدّث التطبيق عشان الحساب يرتبط بجهاز واحد'};if(u.boundDeviceId&&u.boundDeviceId!==id)return{ok:false,message:'الحساب مرتبط بجهاز تاني'};if(!u.boundDeviceId){u.boundDeviceId=id;u.boundDeviceName=String(deviceName||'').slice(0,120);u.boundDeviceAt=Date.now();}return{ok:true,id};}
function killSessions(name){for(const t of Object.keys(db.sessions)) if(db.sessions[t].username===name) delete db.sessions[t];}
function isAdminApi(req){
  const h=req.headers['authorization']||'';
  const m=h.match(/^Bearer\s+([a-f0-9]+)$/i);
  const t=(m&&m[1])||req.headers['x-admin-token']||'';
  return !!t && adminSessions.has(String(t));
}

const MAX_FILE = 5 * 1024 * 1024;
function fileMeta(f){return {id:f.id,name:f.name,size:f.size,uploaded:f.uploaded};}
function authUser(req){
  const h=req.headers['authorization']||'';
  const m=h.match(/^Bearer\s+(.+)$/i);
  const t=(m&&m[1])||req.headers['x-user-token']||'';
  const sess=db.sessions[String(t)];
  if(!sess) return null;
  const u=db.users[sess.username];
  if(!u || !userStatus(u).ok) return null;
  if(u.boundDeviceId && sess.deviceId!==u.boundDeviceId) return null;
  return u;
}
function userStatus(u) {
  if (!u) return { ok: false, message: 'الحساب مش موجود' };
  if (!u.enabled) return { ok: false, message: 'حسابك موقوف. كلم المسؤول.' };
  if (u.expires && Date.now() > u.expires) return { ok: false, message: 'حسابك انتهى. كلم المسؤول للتجديد.' };
  return { ok: true };
}

const CSS = `body{font-family:system-ui,sans-serif;background:#111;color:#eee;margin:0;padding:16px}
.card{background:#1d1d1d;border:1px solid #333;border-radius:14px;padding:16px;max-width:760px;margin:14px auto}
h1{color:#e8b93c;font-size:22px} input,button{font-size:16px;padding:10px;border-radius:10px;border:1px solid #444;background:#222;color:#eee;margin:4px 0;width:100%;box-sizing:border-box}
button{background:#b8860b;color:#fff;border:0;cursor:pointer;width:auto;padding:9px 16px}
button.red{background:#a33} button.green{background:#2a7} button.gray{background:#444}
table{width:100%;border-collapse:collapse} td,th{padding:8px;border-bottom:1px solid #333;text-align:right;vertical-align:top}
.badge{padding:2px 10px;border-radius:20px;font-size:13px} .on{background:#173;color:#cfc} .off{background:#511;color:#fcc}
form.inline{display:inline} form.inline button{margin:2px} .warn{background:#442;color:#ffd;padding:10px;border-radius:10px}
small{color:#aaa}`;

function page(title, inner) {
  return `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head>
<body><div class="card"><h1>Inject⁰⁰⁷ — لوحة التحكم</h1>${inner}</div></body></html>`;
}

function adminPage(msg) {
  const rows = Object.values(db.users).map(u => {
    const exp = u.expires ? new Date(u.expires).toLocaleDateString('ar-EG') : 'بدون انتهاء';
    const last = u.lastLogin ? new Date(u.lastLogin).toLocaleString('ar-EG') : '—';
    return `<tr><td><b>${esc(u.username)}</b><br><small>${esc(u.device || '')}</small></td>
<td><span class="badge ${u.enabled ? 'on' : 'off'}">${u.enabled ? 'مفعّل' : 'موقوف'}</span><br><small>انتهاء: ${exp}</small></td>
<td><small>آخر دخول: ${last}</small></td>
<td>
<form class="inline" method="post" action="/admin/toggle"><input type="hidden" name="username" value="${esc(u.username)}">
<button class="${u.enabled ? 'red' : 'green'}">${u.enabled ? 'إيقاف' : 'تفعيل'}</button></form>
<form class="inline" method="post" action="/admin/delete" onsubmit="return confirm('حذف الحساب نهائيًا؟')">
<input type="hidden" name="username" value="${esc(u.username)}"><button class="gray">حذف</button></form>
<form method="post" action="/admin/reset"><input type="hidden" name="username" value="${esc(u.username)}">
<input name="password" placeholder="كلمة سر جديدة" required><button class="gray">تغيير كلمة السر</button></form>
</td></tr>`;
  }).join('');
  return page('لوحة التحكم', `
${ADMIN_PASS === 'change-me-now' ? '<div class="warn">⚠️ كلمة سر الأدمن لسه الافتراضية! غيّر ADMIN_PASS في إعدادات الاستضافة فورًا.</div>' : ''}
${msg ? `<p>${esc(msg)}</p>` : ''}
<h3>إضافة حساب</h3>
<form method="post" action="/admin/add">
<input name="username" placeholder="اسم المستخدم" required>
<input name="password" placeholder="كلمة السر" required>
<input name="days" type="number" min="0" placeholder="مدة الصلاحية بالأيام (فاضي = بدون انتهاء)">
<button>إضافة الحساب</button></form>
<h3>الحسابات</h3>
<table><tr><th>المستخدم</th><th>الحالة</th><th>آخر دخول</th><th>تحكم</th></tr>${rows || '<tr><td colspan="4">مفيش حسابات لسه</td></tr>'}</table>
<p><small>الإيقاف بيمنع فتح التطبيق من أول مرة جاية يفتحه، ولو فاتحه حاليًا هيتقفل خلال دقائق في الفحص الدوري.</small></p>
<form method="post" action="/admin/logout"><button class="gray">خروج</button></form>`);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
  try {
    if (url.pathname === '/' && req.method === 'GET') {
      if (isAdmin(req)) return html(res, adminPage(url.searchParams.get('msg') || ''));
      return html(res, page('دخول الأدمن', `
<form method="post" action="/admin/login">
<input name="username" placeholder="اسم مستخدم الأدمن" required>
<input name="password" type="password" placeholder="كلمة سر الأدمن" required>
<button>دخول لوحة التحكم</button></form>`));
    }
    if (url.pathname === '/health') return json(res, 200, { ok: true });

    if (url.pathname === '/api/login' && req.method === 'POST') {
      if (rateLimited(ip)) return json(res, 429, { ok: false, message: 'محاولات كتير، استنى دقيقة' });
      const b = await readBody(req);
      const u = db.users[String(b.username || '').trim()];
      if (!u || !checkPass(b.password || '', u.passHash))
        return json(res, 401, { ok: false, message: 'اسم المستخدم أو كلمة السر غلط' });
      const st = userStatus(u);
      if (!st.ok) return json(res, 403, st);
      const dc = deviceCheck(u, b.deviceId, b.device);
      if (!dc.ok) return json(res, 403, dc);
      const token = crypto.randomBytes(24).toString('hex');
      db.sessions[token] = { username: u.username, created: Date.now(), deviceId: dc.id };
      u.lastLogin = Date.now(); u.device = String(b.device || '').slice(0, 120);
      save();
      return json(res, 200, Object.assign({ ok: true, token, username: u.username, expires: u.expires || null, message: 'أهلًا بيك' }, appInfo(u)));
    }
    if (url.pathname === '/api/check' && req.method === 'POST') {
      if (rateLimited(ip)) return json(res, 429, { ok: false, message: 'محاولات كتير' });
      const b = await readBody(req);
      const s = db.sessions[String(b.token || '')];
      if (!s || s.username !== String(b.username || '').trim())
        return json(res, 401, { ok: false, message: 'الجلسة انتهت، سجّل دخول تاني' });
      const u = db.users[s.username];
      const st = userStatus(u);
      if (!st.ok) return json(res, 403, st);
      const dc = deviceCheck(u, b.deviceId, b.device);
      if (!dc.ok) return json(res, 403, dc);
      s.deviceId = dc.id; save();
      return json(res, 200, Object.assign({ ok: true, expires: u.expires || null }, appInfo(u)));
    }


    // ---- user cloud files ----
    if (url.pathname === '/api/files' && req.method === 'GET') {
      const u = authUser(req);
      if (!u) return json(res, 401, { ok: false, message: 'الجلسة انتهت، سجّل دخول تاني' });
      return json(res, 200, { ok: true, files: (u.files || []).map(fileMeta) });
    }
    const dl = url.pathname.match(/^\/api\/files\/([a-f0-9]+)\/download$/);
    if (dl && req.method === 'GET') {
      const u = authUser(req);
      if (!u) return json(res, 401, { ok: false, message: 'الجلسة انتهت، سجّل دخول تاني' });
      const f = (u.files || []).find(x => x.id === dl[1]);
      if (!f) return json(res, 404, { ok: false, message: 'الملف مش موجود في حسابك' });
      return json(res, 200, { ok: true, name: f.name, size: f.size, dataBase64: f.dataBase64 });
    }

    if (url.pathname === '/api/files/seen' && req.method === 'POST') {
      const u = authUser(req);
      if (!u) return json(res, 401, { ok: false, message: 'الجلسة انتهت، سجّل دخول تاني' });
      u.filesSeenAt = Date.now(); save();
      return json(res, 200, { ok: true, newFiles: 0 });
    }
    if (url.pathname === '/api/files/deletions' && req.method === 'GET') {
      const u = authUser(req);
      if (!u) return json(res, 401, { ok: false, message: 'الجلسة انتهت، سجّل دخول تاني' });
      return json(res, 200, { ok: true, deletions: u.tombstones || [] });
    }
    if (url.pathname === '/api/files/deletions/ack' && req.method === 'POST') {
      const u = authUser(req);
      if (!u) return json(res, 401, { ok: false, message: 'الجلسة انتهت، سجّل دخول تاني' });
      const b = await readBody(req);
      const ids = Array.isArray(b.ids) ? b.ids.map(String) : [];
      u.tombstones = (u.tombstones || []).filter(t => !ids.includes(t.fileId));
      save();
      return json(res, 200, { ok: true, remaining: u.tombstones.length });
    }

    // ---- admin API (for in-app إدارة الحسابات) ----
    if (url.pathname.startsWith('/api/admin/')) {
      if (url.pathname === '/api/admin/login' && req.method === 'POST') {
        if (rateLimited(ip)) return json(res, 429, { ok: false, message: 'محاولات كتير، استنى دقيقة' });
        const b = await readBody(req);
        if (b.username === ADMIN_USER && b.password === ADMIN_PASS) {
          const t = crypto.randomBytes(24).toString('hex');
          adminSessions.add(t);
          return json(res, 200, { ok: true, token: t, message: 'أهلًا بيك يا مسؤول' });
        }
        return json(res, 401, { ok: false, message: 'بيانات الأدمن غلط' });
      }
      if (!isAdminApi(req)) return json(res, 401, { ok: false, message: 'جلسة الإدارة انتهت، ادخل تاني' });
      if (url.pathname === '/api/admin/users' && req.method === 'GET') {
        return json(res, 200, { ok: true, users: Object.values(db.users).map(publicUser) });
      }
      if (url.pathname === '/api/admin/settings' && req.method === 'GET') {
        return json(res, 200, { ok: true, settings: db.settings });
      }
      if (url.pathname === '/api/admin/settings' && req.method === 'POST') {
        const b = await readBody(req);
        if (b.maintenance) {
          db.settings.maintenance = {
            on: !!b.maintenance.on,
            message: String(b.maintenance.message || '').slice(0, 300) ||
              'التطبيق في وضع الصيانة، جرّب بعد شوية.'
          };
        }
        if (b.update) {
          db.settings.update = {
            latestVersionCode: parseInt(b.update.latestVersionCode, 10) || 0,
            apkUrl: String(b.update.apkUrl || '').trim().slice(0, 500),
            message: String(b.update.message || '').slice(0, 300),
            force: !!b.update.force
          };
        }
        save();
        return json(res, 200, { ok: true, settings: db.settings, message: 'تم حفظ الإعدادات' });
      }
      if (url.pathname === '/api/admin/users' && req.method === 'POST') {
        const b = await readBody(req);
        const name = String(b.username || '').trim();
        if (!name || !b.password) return json(res, 400, { ok: false, message: 'اكتب اسم المستخدم وكلمة السر' });
        if (db.users[name]) return json(res, 409, { ok: false, message: 'الحساب موجود أصلًا' });
        const days = parseInt(b.days, 10);
        db.users[name] = { username: name, passHash: hashPass(b.password), enabled: true,
          expires: days > 0 ? Date.now() + days * 86400000 : null,
          created: Date.now(), lastLogin: null, device: '', files: [] };
        save();
        return json(res, 200, { ok: true, user: publicUser(db.users[name]), message: 'تمت إضافة حساب ' + name });
      }
      const fm = url.pathname.match(/^\/api\/admin\/users\/([^/]+)\/files(?:\/([a-f0-9]+))?$/);
      if (fm) {
        const name = decodeURIComponent(fm[1]);
        const u = db.users[name];
        if (!u) return json(res, 404, { ok: false, message: 'الحساب مش موجود' });
        u.files = u.files || [];
        if (req.method === 'GET' && !fm[2])
          return json(res, 200, { ok: true, files: u.files.map(fileMeta) });
        if (req.method === 'POST' && !fm[2]) {
          const b = await readBody(req);
          const filename = String(b.filename || '').split(/[\\/]/).pop().trim().slice(0, 200);
          const data = String(b.dataBase64 || '');
          if (!filename || !data) return json(res, 400, { ok: false, message: 'اختار ملف الأول' });
          let buf;
          try { buf = Buffer.from(data, 'base64'); } catch (e) { buf = Buffer.alloc(0); }
          if (!buf.length) return json(res, 400, { ok: false, message: 'الملف فاضي أو تالف' });
          if (buf.length > MAX_FILE) return json(res, 413, { ok: false, message: 'الملف أكبر من 5 ميجا' });
          const f = { id: crypto.randomBytes(12).toString('hex'), name: filename,
            size: buf.length, uploaded: Date.now(), dataBase64: buf.toString('base64') };
          u.files.push(f); save();
          return json(res, 200, { ok: true, file: fileMeta(f), message: 'تم رفع ' + filename + ' لحساب ' + name });
        }
        if (req.method === 'DELETE' && !fm[2]) {
          const fromUser = url.searchParams.get('fromUser') === '1';
          const gone = u.files; const n = gone.length;
          if (fromUser && n) {
            u.tombstones = u.tombstones || [];
            for (const f of gone) u.tombstones.push({ fileId: f.id, filename: f.name, at: Date.now() });
          }
          u.files = []; save();
          return json(res, 200, { ok: true, deleted: n, fromUser,
            message: 'تم حذف كل ملفات ' + name + ' (' + n + ')' + (fromUser ? ' وهيتمسحوا من عند المستخدم كمان' : ' من السحابة بس') });
        }
        if (req.method === 'DELETE' && fm[2]) {
          const i = u.files.findIndex(x => x.id === fm[2]);
          if (i < 0) return json(res, 404, { ok: false, message: 'الملف مش موجود' });
          const fromUser = url.searchParams.get('fromUser') === '1';
          const gone = u.files.splice(i, 1)[0];
          if (fromUser) {
            u.tombstones = u.tombstones || [];
            u.tombstones.push({ fileId: gone.id, filename: gone.name, at: Date.now() });
          }
          save();
          return json(res, 200, { ok: true, fromUser,
            message: 'تم حذف ' + gone.name + (fromUser ? ' وهيتمسح من عند المستخدم كمان' : ' من السحابة بس') });
        }
        return json(res, 404, { ok: false, message: 'not found' });
      }
      const m = url.pathname.match(/^\/api\/admin\/users\/([^/]+)(\/(toggle|password|unbind-device))?$/);
      if (m) {
        const name = decodeURIComponent(m[1]);
        const action = m[3] || '';
        if (!db.users[name]) return json(res, 404, { ok: false, message: 'الحساب مش موجود' });
        if (req.method === 'DELETE' && !action) {
          delete db.users[name]; killSessions(name); save();
          return json(res, 200, { ok: true, message: 'تم حذف ' + name });
        }
        const b = await readBody(req);
        if (req.method === 'POST' && action === 'toggle') {
          db.users[name].enabled = (typeof b.enabled === 'boolean') ? b.enabled : !db.users[name].enabled;
          if (!db.users[name].enabled) killSessions(name);
          save();
          return json(res, 200, { ok: true, user: publicUser(db.users[name]),
            message: (db.users[name].enabled ? 'تم تفعيل ' : 'تم إيقاف ') + name });
        }
        if (req.method === 'POST' && action === 'unbind-device') {
          delete db.users[name].boundDeviceId;
          delete db.users[name].boundDeviceName;
          delete db.users[name].boundDeviceAt;
          killSessions(name); save();
          return json(res, 200, { ok: true, user: publicUser(db.users[name]),
            message: 'تم فك ربط جهاز ' + name + '، أول جهاز يدخل بعد كده هيرتبط بيه الحساب' });
        }
        if (req.method === 'POST' && action === 'password') {
          if (!b.password) return json(res, 400, { ok: false, message: 'اكتب كلمة سر جديدة' });
          db.users[name].passHash = hashPass(b.password); killSessions(name); save();
          return json(res, 200, { ok: true, message: 'تم تغيير كلمة سر ' + name });
        }
      }
      return json(res, 404, { ok: false, message: 'not found' });
    }

    // admin actions
    if (url.pathname.startsWith('/admin/')) {
      if (url.pathname === '/admin/login' && req.method === 'POST') {
        if (rateLimited(ip)) return html(res, page('خطأ', '<p>محاولات كتير، استنى دقيقة</p>'));
        const b = await readBody(req);
        if (b.username === ADMIN_USER && b.password === ADMIN_PASS) {
          const t = crypto.randomBytes(24).toString('hex');
          adminSessions.add(t);
          res.writeHead(302, { Location: '/', 'Set-Cookie': `admin=${t}; HttpOnly; Path=/; Max-Age=86400` });
          return res.end();
        }
        return html(res, page('خطأ', '<p>بيانات الأدمن غلط</p><a href="/">رجوع</a>'));
      }
      if (!isAdmin(req)) return redirect(res, '/');
      const b = await readBody(req);
      const name = String(b.username || '').trim();
      if (url.pathname === '/admin/logout') {
        const m = (req.headers.cookie || '').match(/admin=([a-f0-9]+)/);
        if (m) adminSessions.delete(m[1]);
        return redirect(res, '/');
      }
      if (url.pathname === '/admin/add') {
        if (!name || !b.password) return redirect(res, '/?msg=' + encodeURIComponent('اكتب اسم المستخدم وكلمة السر'));
        if (db.users[name]) return redirect(res, '/?msg=' + encodeURIComponent('الحساب موجود أصلًا'));
        const days = parseInt(b.days, 10);
        db.users[name] = {
          username: name, passHash: hashPass(b.password), enabled: true,
          expires: days > 0 ? Date.now() + days * 86400000 : null,
          created: Date.now(), lastLogin: null, device: '', files: []
        };
        save();
        return redirect(res, '/?msg=' + encodeURIComponent('تمت إضافة حساب ' + name));
      }
      if (url.pathname === '/admin/toggle' && db.users[name]) {
        db.users[name].enabled = !db.users[name].enabled;
        if (!db.users[name].enabled) {
          for (const t of Object.keys(db.sessions))
            if (db.sessions[t].username === name) delete db.sessions[t];
        }
        save();
        return redirect(res, '/?msg=' + encodeURIComponent((db.users[name].enabled ? 'تم تفعيل ' : 'تم إيقاف ') + name));
      }
      if (url.pathname === '/admin/delete') {
        delete db.users[name];
        for (const t of Object.keys(db.sessions))
          if (db.sessions[t].username === name) delete db.sessions[t];
        save();
        return redirect(res, '/?msg=' + encodeURIComponent('تم حذف ' + name));
      }
      if (url.pathname === '/admin/reset' && db.users[name] && b.password) {
        db.users[name].passHash = hashPass(b.password);
        for (const t of Object.keys(db.sessions))
          if (db.sessions[t].username === name) delete db.sessions[t];
        save();
        return redirect(res, '/?msg=' + encodeURIComponent('تم تغيير كلمة سر ' + name));
      }
      return redirect(res, '/');
    }
    json(res, 404, { ok: false, message: 'not found' });
  } catch (e) {
    console.error(e);
    json(res, 500, { ok: false, message: 'server error' });
  }
});
server.listen(PORT, () => console.log('Inject007 remote server on port', PORT));
