// Inject007 Remote Control server — zero dependencies, Node >= 18
// Run: node server.js   (env: PORT, ADMIN_USER, ADMIN_PASS, DATA_FILE,
//   UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, UPSTASH_REDIS_KEY)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'change-me-now';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');

const UPSTASH_URL = String(process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const UPSTASH_KEY = process.env.UPSTASH_REDIS_KEY || 'inject007:container:state:v1';
const USE_REDIS = !!(UPSTASH_URL && UPSTASH_TOKEN);

let db = { users: {}, sessions: {} };
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) {}
function normalizeDb() {
  db = db && typeof db === 'object' ? db : {};
  db.users = db.users || {}; db.sessions = db.sessions || {};
  db.settings = db.settings || {};
  db.settings.maintenance = db.settings.maintenance || { on: false, message: 'التطبيق في وضع الصيانة، جرّب بعد شوية.' };
  db.settings.update = db.settings.update || { latestVersionCode: 0, apkUrl: '', message: '', force: false };
  db.settings.welcome = db.settings.welcome || { id: 0, text: '' };
  db.appUpdate = db.appUpdate || null;
  db.rooms = db.rooms || {};
  db.transfers = db.transfers || {};
}
normalizeDb();
function userControl(u) {
  const c = (u && u.control) || {};
  return {
    maxCopies: Math.max(0, parseInt(c.maxCopies, 10) || 0),
    lockedCopies: Array.isArray(c.lockedCopies) ? c.lockedCopies : [],
    message: c.message && c.message.text ? c.message : { id: 0, text: '' }
  };
}
function updateMeta(u, currentVersionCode) {
  const a = db.appUpdate;
  const current = parseInt(currentVersionCode, 10) || 0;
  if (a && u && (a.target === 'all' || a.target === u.username) &&
      ((current > 0 && current >= (a.versionCode || 0)) || u.updateDoneId === a.id)) {
    // Already installed: suppress forever for this user; clear targeted update.
    u.updateDoneId = a.id;
    if (a.target === u.username) db.appUpdate = null;
    return { latestVersionCode: 0, apkUrl: '', message: '', force: false };
  }
  if (a && a.dataBase64 && u && (a.target === 'all' || a.target === u.username)) {
    if (u.updateSeenId !== a.id) { u.updateSeenId = a.id; u.updateSeenAt = Date.now(); }
    return { id: a.id, target: a.target, latestVersionCode: a.versionCode, packageName: a.packageName || '',
      versionName: a.versionName || '', message: a.message || '', force: !!a.force,
      filename: a.filename || 'update.apk', size: a.size || 0, sha256: a.sha256 || '',
      createdAt: a.createdAt || null, download: true };
  }
  return db.settings.update;
}
function appInfo(u, currentVersionCode) {
  const seen = (u && u.filesSeenAt) || 0;
  const upd = updateMeta(u, currentVersionCode);
  const ctl = userControl(u);
  const newFiles = u ? (u.files || []).filter(f => (f.uploaded || 0) > seen) : [];
  const notifications = [];
  if (newFiles.length) notifications.push({ id: 'files-' + Math.max(...newFiles.map(f => f.uploaded || 0)), type: 'files', title: 'ملف جديد', text: 'فيه ' + newFiles.length + ' ملف جديد في سحابتك' });
  if (ctl.message && ctl.message.text) notifications.push({ id: 'msg-' + (ctl.message.id || 0), type: 'message', title: 'رسالة من المسؤول', text: ctl.message.text });
  if (upd && upd.latestVersionCode > 0) notifications.push({ id: 'upd-' + (upd.id || upd.latestVersionCode), type: 'update', title: 'تحديث جديد', text: upd.message || ('وصل تحديث ' + (upd.versionName || upd.latestVersionCode)) });
  return {
    maintenance: db.settings.maintenance,
    update: upd,
    newFiles: newFiles.length,
    notifications,
    welcome: db.settings.welcome || { id: 0, text: '' },
    control: ctl,
    subscription: u ? subscriptionInfo(u) : null,
    expires: u ? (u.expires || null) : null
  };
}
function updateStatusFor(u) {
  const a = db.appUpdate;
  if (!a || !(a.target === 'all' || a.target === u.username)) return { state: 'none', text: 'مفيش تحديث مرسل' };
  const base = { versionCode: a.versionCode, versionName: a.versionName || '', packageName: a.packageName || '',
    force: !!a.force, seenAt: u.updateSeenId === a.id ? (u.updateSeenAt || null) : null,
    downloadedAt: u.updateDownloadedId === a.id ? (u.updateDownloadedAt || null) : null };
  if (u.updateDoneId === a.id || (u.appVersionCode || 0) >= (a.versionCode || 0))
    return Object.assign(base, { state: 'installed', text: '✅ ثبّت التحديث ' + (a.versionName || a.versionCode) });
  if (u.updateDownloadedId === a.id)
    return Object.assign(base, { state: 'downloaded', text: '📥 نزّل التحديث ' + (a.versionName || a.versionCode) + ' ولسه ما ثبّتوش (على v' + (u.appVersionCode || 0) + ')' });
  if (u.updateSeenId === a.id || (u.lastSeen || 0) >= (a.createdAt || 0))
    return Object.assign(base, { state: 'received', text: '📩 وصله التحديث ' + (a.versionName || a.versionCode) + ' ولسه ما ثبّتوش (على v' + (u.appVersionCode || 0) + ')' });
  return Object.assign(base, { state: 'old', text: '⏳ لسه على القديم v' + (u.appVersionCode || 0) + ' والتحديث ما وصلوش' });
}
// Whole-state persistence: Upstash Redis REST when configured (survives
// Render free-tier restarts/redeploys), local data.json mirror/fallback.
// Saves are serialized through a queue so concurrent mutations cannot
// overwrite each other out of order; each save carries the full state,
// so a failed save self-heals on the next one.
let saveQueue = Promise.resolve();
async function redisCmd(pathSuffix, options) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch(UPSTASH_URL + pathSuffix, Object.assign({
      headers: { Authorization: 'Bearer ' + UPSTASH_TOKEN },
      signal: ctrl.signal
    }, options || {}));
    if (!r.ok) throw new Error('upstash http ' + r.status);
    return await r.json();
  } finally { clearTimeout(timer); }
}
function save() {
  const snapshot = JSON.stringify(db);
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2)); }
  catch (e) { console.error('save file', e); }
  if (!USE_REDIS) return Promise.resolve();
  saveQueue = saveQueue.then(async () => {
    await redisCmd('/set/' + encodeURIComponent(UPSTASH_KEY),
      { method: 'POST', body: snapshot });
  }).catch(e => console.error('save upstash', e && e.message || e));
  return saveQueue;
}
async function initPersistence() {
  if (!USE_REDIS) { console.log('persistence: data.json file'); return; }
  try {
    const out = await redisCmd('/get/' + encodeURIComponent(UPSTASH_KEY));
    if (out && typeof out.result === 'string' && out.result) {
      db = JSON.parse(out.result);
      normalizeDb();
      console.log('persistence: upstash redis (state loaded)');
    } else {
      console.log('persistence: upstash redis (empty, migrating local state)');
      await save();
    }
  } catch (e) {
    console.error('persistence: upstash load failed, using data.json fallback', e && e.message || e);
  }
}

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


function subscriptionInfo(u){const exp=u&&u.expires?Number(u.expires):null;const now=Date.now();return {permanent:!exp,expires:exp,expired:!!(exp&&now>exp),remainingMs:exp?Math.max(0,exp-now):null,remainingDays:exp?Math.max(0,Math.ceil((exp-now)/86400000)):null};}
function computeExpiry(u,b){const mode=String((b&&b.mode)||'').toLowerCase();const now=Date.now();
 if(mode==='permanent'||b.permanent===true||b.expires===null&&mode==='permanent')return null;
 if(mode==='custom'||b.expiresAt){const t=typeof b.expiresAt==='number'?b.expiresAt:Date.parse(String(b.expiresAt||b.customDate||''));if(!t||isNaN(t))throw new Error('اكتب تاريخ انتهاء صحيح');if(t<=now)throw new Error('تاريخ الانتهاء لازم يكون في المستقبل');return t;}
 const months=parseInt(b.months,10)||0;const days=parseInt(b.days,10)||0;
 if(mode==='months'||months>0){if(months<1||months>120)throw new Error('الشهور من 1 لحد 120');const base=(b.extend&&u&&u.expires&&u.expires>now)?new Date(u.expires):new Date(now);base.setMonth(base.getMonth()+months);return base.getTime();}
 if(days>0){if(days>3650)throw new Error('الأيام لحد 3650');const base=(b.extend&&u&&u.expires&&u.expires>now)?u.expires:now;return base+days*86400000;}
 if(mode==='permanent')return null;
 throw new Error('اختار دائم أو مدة بالأيام أو الشهور أو تاريخ مخصص');}
function publicUser(u){return {username:u.username,enabled:!!u.enabled,expires:u.expires||null,created:u.created||null,lastLogin:u.lastLogin||null,device:u.device||'',boundDevice:(u.boundDeviceId||(u.boundDeviceIds&&u.boundDeviceIds.length))?{name:u.boundDeviceName||u.device||'',at:u.boundDeviceAt||null,id:String(u.boundDeviceId||(u.boundDeviceIds||[])[0]||'')}:null,subscription:subscriptionInfo(u),control:userControl(u),lastSeen:u.lastSeen||u.lastLogin||null,online:!!(u.lastSeen&&Date.now()-u.lastSeen<180000),copiesCount:Math.max(u.copiesCount||0,(u.copyFolders||[]).length),copyFolders:u.copyFolders||[],appVersionCode:u.appVersionCode||0,filesCount:(u.files||[]).length,updateInstalled:!!u.updateDoneId,updateStatus:updateStatusFor(u),syncUpdatedAt:(u.sync&&u.sync.updatedAt)||null};}
function boundIds(u){const out=[];if(u&&u.boundDeviceId)out.push(String(u.boundDeviceId));if(u&&Array.isArray(u.boundDeviceIds))for(const x of u.boundDeviceIds)if(x&&!out.includes(String(x)))out.push(String(x));return out;}
function presentedIds(body){const b=(body&&typeof body==='object')?body:{deviceId:body};const raw=[b.deviceId,b.legacyDeviceId].concat(Array.isArray(b.deviceAltIds)?b.deviceAltIds:[]);const out=[];for(const x of raw){const id=String(x||'').trim().slice(0,96);if(id&&!out.includes(id))out.push(id);}return out.slice(0,6);}
function deviceCheck(u,body,deviceName){const ids=presentedIds(body);const id=ids[0]||'';if(!id)return{ok:false,message:'حدّث التطبيق عشان الحساب يرتبط بجهاز واحد'};const bound=boundIds(u);if(bound.length&&!ids.some(x=>bound.includes(x)))return{ok:false,message:'الحساب مرتبط بجهاز تاني'};const merged=[];for(const x of [id].concat(ids,bound))if(x&&!merged.includes(x))merged.push(x);u.boundDeviceId=id;u.boundDeviceIds=merged.slice(0,8);if(!bound.length||bound[0]!==id){u.boundDeviceName=String(deviceName||'').slice(0,120);u.boundDeviceAt=Date.now();}return{ok:true,id};}
function killSessions(name){for(const t of Object.keys(db.sessions)) if(db.sessions[t].username===name) delete db.sessions[t];}
function isAdminApi(req){
  const h=req.headers['authorization']||'';
  const m=h.match(/^Bearer\s+([a-f0-9]+)$/i);
  const t=(m&&m[1])||req.headers['x-admin-token']||'';
  return !!t && adminSessions.has(String(t));
}

const MAX_FILE = 5 * 1024 * 1024;
const MAX_UPDATE_APK = 25 * 1024 * 1024;
const UPDATE_CHUNK = 512 * 1024;
const pendingUpdateUploads = new Map();
function fileMeta(f){return {id:f.id,name:f.name,size:f.size,uploaded:f.uploaded};}
function authUser(req){
  const h=req.headers['authorization']||'';
  const m=h.match(/^Bearer\s+(.+)$/i);
  const t=(m&&m[1])||req.headers['x-user-token']||'';
  const sess=db.sessions[String(t)];
  if(!sess) return null;
  const u=db.users[sess.username];
  if(!u || !userStatus(u).ok) return null;
  const _b=boundIds(u); if(_b.length && !_b.includes(String(sess.deviceId||''))) return null;
  return u;
}
function userStatus(u) {
  if (!u) return { ok: false, message: 'الحساب مش موجود' };
  if (!u.enabled) return { ok: false, message: 'حسابك موقوف. كلم المسؤول.' };
  if (u.expires && Date.now() > u.expires) return { ok: false, expired:true, subscription:subscriptionInfo(u), message: 'اشتراكك انتهى. كلم المسؤول للتجديد.' };
  return { ok: true };
}


// ---- v26 file transfer via server (container to container, code based) ----
// Generic files only. Sender uploads (auth: user session or admin token),
// gets an 8-char code; receiver (also signed in) enters code, downloads
// each file, then acks -> transfer deleted. Unclaimed transfers expire
// after 30 minutes. Caps keep whole-state persistence sane.
const TRANSFER_TTL = 30 * 60 * 1000;
const TRANSFER_MAX_FILES = 10;
const TRANSFER_MAX_TOTAL = 5 * 1024 * 1024;
const transferHits = {};
function transferRateLimited(ip) {
  const now = Date.now();
  transferHits[ip] = (transferHits[ip] || []).filter(t => now - t < 600000);
  transferHits[ip].push(now);
  return transferHits[ip].length > 30;
}
function cleanTransfers() {
  const now = Date.now(); let changed = false;
  for (const code of Object.keys(db.transfers || {})) {
    if (!db.transfers[code] || db.transfers[code].expires < now) { delete db.transfers[code]; changed = true; }
  }
  return changed;
}
function transferAuth(req) {
  const u = authUser(req);
  if (u) return { who: 'user:' + u.username };
  if (isAdminApi(req)) return { who: 'admin' };
  return null;
}
function newTransferCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let tries = 0; tries < 50; tries++) {
    let code = '';
    const bytes = crypto.randomBytes(8);
    for (let i = 0; i < 8; i++) code += alphabet[bytes[i] % alphabet.length];
    if (!db.transfers[code]) return code;
  }
  return crypto.randomBytes(6).toString('hex').toUpperCase();
}
function normTransferCode(c) { return String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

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


// ---- voice rooms (Inject007 Voice) ----
db.rooms = db.rooms || {};
const GIFTS = { heart:{name:'قلب',emoji:'❤️',cost:10}, rose:{name:'وردة',emoji:'🌹',cost:50},
  crown:{name:'تاج',emoji:'👑',cost:200}, car:{name:'سيارة',emoji:'🚗',cost:1000} };
function roomPublic(r){return {id:r.id,name:r.name,owner:r.owner,created:r.created,
  members:Object.keys(r.members||{}).length,
  seats:(r.seats||[]).map(x=>({user:x.user||null,locked:!!x.locked,mic:!!x.mic}))};}
function newRoom(name,owner){const id=crypto.randomBytes(6).toString('hex');
  const r={id,name:String(name||'غرفة صوتية').slice(0,60),owner,created:Date.now(),
    members:{},seats:Array.from({length:13},()=>({user:null,locked:false,mic:false})),events:[],seq:0};
  db.rooms[id]=r;return r;}
function roomEvent(r,type,data){r.seq=(r.seq||0)+1;const e=Object.assign({seq:r.seq,type,at:Date.now()},data||{});
  r.events.push(e);if(r.events.length>200)r.events=r.events.slice(-200);return e;}
// default room is ensured after persistence load, before listen
const voiceSockets=new Map(); // socket -> {username,roomId}
function wsSend(sock,opcode,payload){try{
  const len=payload.length;let head;
  if(len<126){head=Buffer.from([0x80|opcode,len]);}
  else if(len<65536){head=Buffer.alloc(4);head[0]=0x80|opcode;head[1]=126;head.writeUInt16BE(len,2);}
  else{head=Buffer.alloc(10);head[0]=0x80|opcode;head[1]=127;head.writeBigUInt64BE(BigInt(len),2);}
  sock.write(Buffer.concat([head,payload]));}catch(e){}}
function wsBroadcast(roomId,except,opcode,payload){
  for(const [sock,info] of voiceSockets) if(info.roomId===roomId&&sock!==except) wsSend(sock,opcode,payload);}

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
    if (url.pathname === '/health') return json(res, 200, { ok: true, persistence: USE_REDIS ? 'upstash' : 'file' });

    if (url.pathname === '/api/login' && req.method === 'POST') {
      if (rateLimited(ip)) return json(res, 429, { ok: false, message: 'محاولات كتير، استنى دقيقة' });
      const b = await readBody(req);
      const u = db.users[String(b.username || '').trim()];
      if (!u || !checkPass(b.password || '', u.passHash))
        return json(res, 401, { ok: false, message: 'اسم المستخدم أو كلمة السر غلط' });
      const st = userStatus(u);
      if (!st.ok) return json(res, 403, st);
      const dc = deviceCheck(u, b, b.device);
      if (!dc.ok) return json(res, 403, dc);
      const token = crypto.randomBytes(24).toString('hex');
      db.sessions[token] = { username: u.username, created: Date.now(), deviceId: dc.id };
      u.lastLogin = Date.now(); u.lastSeen = Date.now(); u.copiesCount = parseInt(b.copiesCount,10)||u.copiesCount||0; u.appVersionCode = parseInt(b.versionCode,10)||u.appVersionCode||0; u.device = String(b.device || '').slice(0, 120);
      await save();
      return json(res, 200, Object.assign({ ok: true, token, username: u.username, expires: u.expires || null, message: 'أهلًا بيك' }, appInfo(u, b.versionCode)));
    }
    if (url.pathname === '/api/device-login' && req.method === 'POST') {
      if (rateLimited(ip)) return json(res, 429, { ok: false, message: 'محاولات كتير' });
      const b = await readBody(req);
      const ids = presentedIds(b);
      const u = Object.values(db.users).find(x => boundIds(x).some(id => ids.includes(id)));
      if (!u) return json(res, 401, { ok: false, message: 'الجهاز ده مش مربوط بحساب' });
      const st = userStatus(u);
      if (!st.ok) return json(res, 403, st);
      const dc = deviceCheck(u, b, b.device);
      if (!dc.ok) return json(res, 403, dc);
      const token = crypto.randomBytes(24).toString('hex');
      db.sessions[token] = { username: u.username, created: Date.now(), deviceId: dc.id };
      u.lastLogin = Date.now(); u.lastSeen = Date.now(); u.copiesCount = parseInt(b.copiesCount,10)||u.copiesCount||0; u.appVersionCode = parseInt(b.versionCode,10)||u.appVersionCode||0; u.device = String(b.device || '').slice(0, 120);
      await save();
      return json(res, 200, Object.assign({ ok: true, token, username: u.username, deviceLogin: true, expires: u.expires || null }, appInfo(u, b.versionCode)));
    }
    if (url.pathname === '/api/check' && req.method === 'POST') {
      if (rateLimited(ip)) return json(res, 429, { ok: false, message: 'محاولات كتير' });
      const b = await readBody(req);
      let s = db.sessions[String(b.token || '')];
      const uname = String(b.username || '').trim();
      if (!s || s.username !== uname) {
        // v30: session never disconnects while account is bound to this device.
        const bu = db.users[uname];
        if (bu && boundIds(bu).length && presentedIds(b).some(x=>boundIds(bu).includes(x)) && userStatus(bu).ok) {
          const nt = crypto.randomBytes(24).toString('hex');
          const dc0=deviceCheck(bu,b,b.device); db.sessions[nt] = { username: uname, created: Date.now(), deviceId: dc0.id };
          await save();
          return json(res, 200, Object.assign({ ok: true, token: nt, restored: true, expires: bu.expires || null }, appInfo(bu, b.versionCode)));
        }
        return json(res, 401, { ok: false, message: 'الجلسة انتهت، سجّل دخول تاني' });
      }
      const u = db.users[s.username];
      const st = userStatus(u);
      if (!st.ok) return json(res, 403, st);
      const dc = deviceCheck(u, b, b.device);
      if (!dc.ok) return json(res, 403, dc);
      s.deviceId = dc.id; u.lastSeen = Date.now(); u.copiesCount = parseInt(b.copiesCount,10)||u.copiesCount||0; u.appVersionCode = parseInt(b.versionCode,10)||u.appVersionCode||0; await save();
      return json(res, 200, Object.assign({ ok: true, expires: u.expires || null }, appInfo(u, b.versionCode)));
    }


    // ---- in-app UPDATE download (v24): binary APK, account-targeted ----
    if (url.pathname === '/api/update/download' && req.method === 'GET') {
      const u = authUser(req);
      if (!u) return json(res, 401, { ok: false, message: 'الجلسة انتهت، سجّل دخول تاني' });
      const a = db.appUpdate;
      if (!a || !a.dataBase64 || (a.target !== 'all' && a.target !== u.username))
        return json(res, 404, { ok: false, message: 'مفيش تحديث متاح لحسابك' });
      if (url.searchParams.get('id') && url.searchParams.get('id') !== a.id)
        return json(res, 409, { ok: false, message: 'التحديث اتغير، اقفل وافتح الحاوية تاني' });
      if (u.updateDownloadedId !== a.id) { u.updateDownloadedId = a.id; u.updateDownloadedAt = Date.now(); await save(); }
      const buf = Buffer.from(a.dataBase64, 'base64');
      res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': buf.length,
        'Content-Disposition': 'attachment; filename="update.apk"',
        'X-Update-Id': a.id, 'X-Update-Sha256': a.sha256 || '' });
      return res.end(buf);
    }


    // ---- v26 transfer: send (init/files/complete) + receive by code ----
    if (url.pathname.startsWith('/api/transfer')) {
      const auth = transferAuth(req);
      if (!auth) return json(res, 401, { ok: false, message: 'سجّل دخول الأول عشان تنقل ملفات' });
      if (cleanTransfers()) await save();
      if (url.pathname === '/api/transfer/init' && req.method === 'POST') {
        const code = newTransferCode();
        db.transfers[code] = { code, from: auth.who, files: [], total: 0,
          created: Date.now(), expires: Date.now() + TRANSFER_TTL, ready: false };
        await save();
        return json(res, 200, { ok: true, code, expires: db.transfers[code].expires,
          ttlMinutes: TRANSFER_TTL / 60000, maxFiles: TRANSFER_MAX_FILES, maxTotal: TRANSFER_MAX_TOTAL });
      }
      const tm = url.pathname.match(/^\/api\/transfer\/([A-Za-z0-9-]+)\/(files|complete|receive|done)$/);
      const tdm = url.pathname.match(/^\/api\/transfer\/([A-Za-z0-9-]+)\/files\/(\d+)$/);
      if (url.pathname === '/api/transfer/receive' && req.method === 'POST') {
        if (transferRateLimited(ip)) return json(res, 429, { ok: false, message: 'محاولات كتير، استنى شوية' });
        const b = await readBody(req);
        const t = db.transfers[normTransferCode(b.code)];
        if (!t || !t.ready) return json(res, 404, { ok: false, message: 'الكود غلط أو النقل انتهى أو لسه ما اكتملش' });
        return json(res, 200, { ok: true, code: t.code, from: t.from, expires: t.expires,
          total: t.total, files: t.files.map((f, i) => ({ index: i, name: f.name, size: f.size })) });
      }
      if (tdm && req.method === 'GET') {
        const t = db.transfers[normTransferCode(tdm[1])];
        if (!t || !t.ready) return json(res, 404, { ok: false, message: 'النقل مش موجود أو انتهى' });
        const f = t.files[parseInt(tdm[2], 10)];
        if (!f) return json(res, 404, { ok: false, message: 'الملف مش موجود في النقل ده' });
        return json(res, 200, { ok: true, name: f.name, size: f.size, dataBase64: f.dataBase64 });
      }
      if (tm && req.method === 'POST') {
        const t = db.transfers[normTransferCode(tm[1])];
        if (!t) return json(res, 404, { ok: false, message: 'النقل مش موجود أو انتهى' });
        const act = tm[2];
        if (act === 'done') {
          delete db.transfers[t.code]; await save();
          return json(res, 200, { ok: true, message: 'اتمسح النقل من السيرفر' });
        }
        if (t.from !== auth.who) return json(res, 403, { ok: false, message: 'النقل ده بتاع حساب تاني' });
        if (act === 'complete') {
          if (!t.files.length) return json(res, 400, { ok: false, message: 'مفيش ملفات اترفعت لسه' });
          t.ready = true; t.expires = Date.now() + TRANSFER_TTL; await save();
          return json(res, 200, { ok: true, code: t.code, files: t.files.length,
            total: t.total, expires: t.expires });
        }
        if (act === 'files') {
          if (t.ready) return json(res, 409, { ok: false, message: 'النقل اكتمل خلاص' });
          if (t.files.length >= TRANSFER_MAX_FILES)
            return json(res, 413, { ok: false, message: 'أقصى عدد ملفات في النقل الواحد ' + TRANSFER_MAX_FILES });
          const b = await readBody(req);
          const filename = String(b.filename || b.name || '').split(/[\\/]/).pop().trim().slice(0, 200);
          if (!filename) return json(res, 400, { ok: false, message: 'اسم الملف فاضي' });
          let buf;
          try { buf = Buffer.from(String(b.dataBase64 || ''), 'base64'); } catch (e) { buf = Buffer.alloc(0); }
          if (!buf.length) return json(res, 400, { ok: false, message: 'الملف فاضي' });
          if (t.total + buf.length > TRANSFER_MAX_TOTAL)
            return json(res, 413, { ok: false, message: 'إجمالي النقل أكبر من 5 ميجا' });
          t.files.push({ name: filename, size: buf.length, dataBase64: buf.toString('base64') });
          t.total += buf.length; await save();
          return json(res, 200, { ok: true, files: t.files.length, total: t.total });
        }
      }
      return json(res, 404, { ok: false, message: 'طلب نقل غير معروف' });
    }

    if (url.pathname === '/api/copy-folders' && req.method === 'POST') {
      const u = authUser(req);
      if (!u) return json(res, 401, { ok: false, message: 'الجلسة انتهت' });
      const b = await readBody(req); const copy = parseInt(b.copy, 10);
      if (!(copy >= 0 && copy < 100)) return json(res, 400, { ok: false, message: 'رقم نسخة غير صالح' });
      u.copyFolders = u.copyFolders || [];
      if (!u.copyFolders.includes(copy)) { u.copyFolders.push(copy); u.copyFolders.sort((a,b)=>a-b); }
      u.copiesCount = Math.max(u.copiesCount||0, u.copyFolders.length, copy+1); u.lastSeen = Date.now(); await save();
      return json(res, 200, { ok: true, copyFolders: u.copyFolders });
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
      u.filesSeenAt = Date.now(); await save();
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
      await save();
      return json(res, 200, { ok: true, remaining: u.tombstones.length });
    }


    // ---- cloud sync of copy names/order + container settings (v23) ----
    // Names/order/settings only — never app data or login sessions.
    if (url.pathname === '/api/sync' && req.method === 'GET') {
      const u = authUser(req);
      if (!u) return json(res, 401, { ok: false, message: 'الجلسة انتهت، سجّل دخول تاني' });
      if (!u.sync) return json(res, 404, { ok: false, message: 'مفيش إعدادات محفوظة في السحابة لسه' });
      return json(res, 200, { ok: true, sync: u.sync });
    }
    if (url.pathname === '/api/sync' && req.method === 'POST') {
      const u = authUser(req);
      if (!u) return json(res, 401, { ok: false, message: 'الجلسة انتهت، سجّل دخول تاني' });
      const b = await readBody(req);
      const names = {};
      if (b.cloneNames && typeof b.cloneNames === 'object') {
        for (const [k, v] of Object.entries(b.cloneNames).slice(0, 500)) {
          if (typeof v === 'string') names[String(k).slice(0, 200)] = v.slice(0, 120);
        }
      }
      const order = (Array.isArray(b.copyOrder) ? b.copyOrder : []).slice(0, 500).map(x => ({
        packageName: String((x && x.packageName) || '').slice(0, 200),
        userId: parseInt(x && x.userId, 10) || 0,
        name: String((x && x.name) || '').slice(0, 120)
      })).filter(x => x.packageName);
      const st = (b.settings && typeof b.settings === 'object') ? b.settings : {};
      u.sync = {
        cloneNames: names,
        copyOrder: order,
        settings: {
          focusOn: !!st.focusOn,
          focusKey: String(st.focusKey || '').slice(0, 220),
          focusSilence: st.focusSilence !== false
        },
        updatedAt: Date.now()
      };
      await save();
      return json(res, 200, { ok: true, sync: u.sync, message: 'اترفعت إعداداتك للسحابة' });
    }

    // ---- voice rooms API ----
    if (url.pathname === '/api/voice/register' && req.method === 'POST') {
      if (rateLimited(ip)) return json(res,429,{ok:false,message:'محاولات كتير، استنى دقيقة'});
      const b=await readBody(req); const name=String(b.username||'').trim().slice(0,30);
      if(name.length<3||String(b.password||'').length<4)
        return json(res,400,{ok:false,message:'اسم المستخدم 3 حروف على الأقل وكلمة السر 4 على الأقل'});
      if(db.users[name]) return json(res,409,{ok:false,message:'الحساب موجود، سجّل دخول'});
      db.users[name]={username:name,passHash:hashPass(b.password),enabled:true,expires:null,
        created:Date.now(),lastLogin:null,device:'',files:[],points:1000,voice:true};
      await save(); return json(res,200,{ok:true,message:'تم إنشاء الحساب، سجّل دخول'});
    }
    if (url.pathname.startsWith('/api/voice/')) {
      const u=authUser(req);
      if(!u) return json(res,401,{ok:false,message:'الجلسة انتهت، سجّل دخول تاني'});
      if(u.points==null)u.points=1000;
      if(url.pathname==='/api/voice/me'&&req.method==='GET')
        return json(res,200,{ok:true,username:u.username,points:u.points,gifts:GIFTS});
      if(url.pathname==='/api/voice/rooms'&&req.method==='GET')
        return json(res,200,{ok:true,rooms:Object.values(db.rooms).map(roomPublic)});
      if(url.pathname==='/api/voice/rooms'&&req.method==='POST'){
        const b=await readBody(req); const r=newRoom(b.name,u.username);
        roomEvent(r,'system',{text:'تم إنشاء الغرفة'}); await save();
        return json(res,200,{ok:true,room:roomPublic(r)});}
      const vm=url.pathname.match(/^\/api\/voice\/rooms\/([a-f0-9]+)\/(join|leave|seat|chat|gift|state|mic)$/);
      if(vm){
        const r=db.rooms[vm[1]]; if(!r) return json(res,404,{ok:false,message:'الغرفة مش موجودة'});
        const act=vm[2];
        if(act==='state'&&req.method==='GET'){
          const since=parseInt(url.searchParams.get('since')||'0',10)||0;
          return json(res,200,{ok:true,room:roomPublic(r),points:u.points,seq:r.seq||0,
            events:(r.events||[]).filter(e=>e.seq>since)});}
        const b=await readBody(req);
        if(act==='join'){r.members[u.username]=Date.now();
          roomEvent(r,'join',{user:u.username,text:u.username+' دخل الغرفة'});await save();
          return json(res,200,{ok:true,room:roomPublic(r),seq:r.seq,points:u.points});}
        if(act==='leave'){delete r.members[u.username];
          for(const st of r.seats) if(st.user===u.username){st.user=null;st.mic=false;}
          roomEvent(r,'leave',{user:u.username,text:u.username+' خرج'});await save();
          return json(res,200,{ok:true});}
        if(act==='seat'){const i=parseInt(b.seat,10);
          if(!(i>=0&&i<13)) return json(res,400,{ok:false,message:'مقعد غلط'});
          const st=r.seats[i];
          if(b.action==='lock'||b.action==='unlock'){
            if(r.owner!==u.username) return json(res,403,{ok:false,message:'صاحب الغرفة بس يقفل المقاعد'});
            st.locked=b.action==='lock'; if(st.locked&&st.user&&st.user!==u.username){st.user=null;st.mic=false;}
          } else if(b.action==='take'){
            if(st.locked) return json(res,403,{ok:false,message:'المقعد مقفل'});
            if(st.user&&st.user!==u.username) return json(res,409,{ok:false,message:'المقعد مشغول'});
            for(const x of r.seats) if(x.user===u.username){x.user=null;x.mic=false;}
            st.user=u.username;
          } else if(b.action==='leave'){ if(st.user===u.username){st.user=null;st.mic=false;} }
          roomEvent(r,'seat',{user:u.username,seat:i});await save();
          return json(res,200,{ok:true,room:roomPublic(r)});}
        if(act==='mic'){for(const st of r.seats) if(st.user===u.username) st.mic=!!b.on;
          roomEvent(r,'mic',{user:u.username,on:!!b.on});await save();
          return json(res,200,{ok:true,room:roomPublic(r)});}
        if(act==='chat'){const text=String(b.text||'').trim().slice(0,300);
          if(!text) return json(res,400,{ok:false,message:'اكتب رسالة'});
          const e=roomEvent(r,'chat',{user:u.username,text});await save();
          return json(res,200,{ok:true,event:e});}
        if(act==='gift'){const g=GIFTS[b.gift];
          if(!g) return json(res,400,{ok:false,message:'هدية مش موجودة'});
          if(u.points<g.cost) return json(res,403,{ok:false,message:'نقاطك مش كفاية'});
          u.points-=g.cost;
          const e=roomEvent(r,'gift',{user:u.username,gift:b.gift,emoji:g.emoji,
            giftName:g.name,to:String(b.to||'الغرفة').slice(0,30)});await save();
          return json(res,200,{ok:true,event:e,points:u.points});}
      }
      return json(res,404,{ok:false,message:'not found'});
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

      // ---- admin voice control ----
      if (url.pathname === '/api/admin/voice/overview' && req.method === 'GET') {
        return json(res,200,{ok:true,
          users:Object.values(db.users).map(u=>Object.assign(publicUser(u),{points:u.points||0})),
          rooms:Object.values(db.rooms||{}).map(roomPublic), settings:db.settings, gifts:GIFTS});
      }
      const av=url.pathname.match(/^\/api\/admin\/voice\/(points|rooms\/([a-f0-9]+)\/delete)$/);
      if(av&&req.method==='POST'){
        const b=await readBody(req);
        if(av[1]==='points'){const u=db.users[String(b.username||'')];
          if(!u) return json(res,404,{ok:false,message:'الحساب مش موجود'});
          u.points=Math.max(0,(u.points||0)+(parseInt(b.amount,10)||0));await save();
          return json(res,200,{ok:true,points:u.points,message:'نقاط '+u.username+': '+u.points});}
        const r=(db.rooms||{})[av[2]];
        if(!r) return json(res,404,{ok:false,message:'الغرفة مش موجودة'});
        delete db.rooms[av[2]];await save();
        return json(res,200,{ok:true,message:'تم حذف غرفة '+r.name});
      }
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
        if (b.welcome != null) {
          const wt = String((b.welcome && b.welcome.text) || '').trim().slice(0, 500);
          const prev = db.settings.welcome || { id: 0, text: '' };
          db.settings.welcome = { id: wt && wt !== prev.text ? Date.now() : (prev.id || 0), text: wt };
        }
        if (b.update) {
          db.settings.update = {
            latestVersionCode: parseInt(b.update.latestVersionCode, 10) || 0,
            apkUrl: String(b.update.apkUrl || '').trim().slice(0, 500),
            message: String(b.update.message || '').slice(0, 300),
            force: !!b.update.force
          };
        }
        await save();
        return json(res, 200, { ok: true, settings: db.settings, message: 'تم حفظ الإعدادات' });
      }
      // ---- in-app UPDATE upload (v24): chunked base64, target account/all ----
      // Pending upload lives in memory only; the finished APK is stored in
      // db.appUpdate (persistent state). Cap 25MB APK (~33MB base64 in state).
      if (url.pathname === '/api/admin/update' && req.method === 'GET') {
        const a = db.appUpdate;
        return json(res, 200, { ok: true, update: a ? {
          id: a.id, target: a.target, versionCode: a.versionCode,
          versionName: a.versionName || '', packageName: a.packageName || '', message: a.message || '',
          force: !!a.force, filename: a.filename, size: a.size,
          sha256: a.sha256 || '', createdAt: a.createdAt } : null });
      }
      if (url.pathname === '/api/admin/update' && req.method === 'DELETE') {
        const had = !!db.appUpdate; db.appUpdate = null; await save();
        return json(res, 200, { ok: true, message: had ? 'تم إلغاء التحديث الحالي' : 'مفيش تحديث حالي أصلًا' });
      }
      if (url.pathname === '/api/admin/update/init' && req.method === 'POST') {
        const b = await readBody(req);
        const target = String(b.target || 'all').trim() || 'all';
        const versionCode = parseInt(b.versionCode, 10) || 0;
        const size = parseInt(b.size, 10) || 0;
        const filename = String(b.filename || '').split(/[\\/]/).pop().trim().slice(0, 200);
        if (target !== 'all' && !db.users[target])
          return json(res, 404, { ok: false, message: 'الحساب المستهدف مش موجود: ' + target });
        if (versionCode <= 0) return json(res, 400, { ok: false, message: 'اكتب رقم نسخة التحديث versionCode' });
        if (!filename.toLowerCase().endsWith('.apk'))
          return json(res, 400, { ok: false, message: 'اختار ملف APK للتحديث' });
        if (size <= 0 || size > MAX_UPDATE_APK)
          return json(res, 413, { ok: false, message: 'حجم ملف التحديث لازم يكون لحد 25 ميجا' });
        const uploadId = crypto.randomBytes(12).toString('hex');
        pendingUpdateUploads.set(uploadId, {
          target, versionCode, versionName: String(b.versionName || '').trim().slice(0, 40),
          packageName: String(b.packageName || '').trim().slice(0, 120),
          message: String(b.message || '').trim().slice(0, 500), force: !!b.force,
          filename, size, sha256: String(b.sha256 || '').trim().toLowerCase().slice(0, 64),
          chunks: new Map(), received: 0, createdAt: Date.now()
        });
        return json(res, 200, { ok: true, uploadId, chunkSize: UPDATE_CHUNK,
          message: 'جاهز لرفع التحديث على أجزاء' });
      }
      if (url.pathname === '/api/admin/update/chunk' && req.method === 'POST') {
        const b = await readBody(req);
        const up = pendingUpdateUploads.get(String(b.uploadId || ''));
        if (!up) return json(res, 404, { ok: false, message: 'جلسة رفع التحديث انتهت، ارفع من جديد' });
        const index = parseInt(b.index, 10);
        if (!(index >= 0 && index < 10000)) return json(res, 400, { ok: false, message: 'رقم جزء غلط' });
        let buf;
        try { buf = Buffer.from(String(b.dataBase64 || ''), 'base64'); } catch (e) { buf = Buffer.alloc(0); }
        if (!buf.length || buf.length > UPDATE_CHUNK + 1024)
          return json(res, 400, { ok: false, message: 'جزء التحديث فاضي أو كبير زيادة' });
        if (!up.chunks.has(index)) up.received += buf.length;
        else up.received += buf.length - up.chunks.get(index).length;
        if (up.received > MAX_UPDATE_APK) {
          pendingUpdateUploads.delete(String(b.uploadId));
          return json(res, 413, { ok: false, message: 'ملف التحديث أكبر من 25 ميجا' });
        }
        up.chunks.set(index, buf);
        return json(res, 200, { ok: true, received: up.received, size: up.size });
      }
      if (url.pathname === '/api/admin/update/complete' && req.method === 'POST') {
        const b = await readBody(req);
        const uploadId = String(b.uploadId || '');
        const up = pendingUpdateUploads.get(uploadId);
        if (!up) return json(res, 404, { ok: false, message: 'جلسة رفع التحديث انتهت، ارفع من جديد' });
        const count = up.chunks.size;
        const parts = [];
        for (let i = 0; i < count; i++) {
          if (!up.chunks.has(i)) return json(res, 400, { ok: false, message: 'ناقص جزء رقم ' + (i + 1) + ' من التحديث' });
          parts.push(up.chunks.get(i));
        }
        const buf = Buffer.concat(parts);
        if (buf.length !== up.size) {
          pendingUpdateUploads.delete(uploadId);
          return json(res, 400, { ok: false, message: 'حجم التحديث وصل ناقص (' + buf.length + ' من ' + up.size + ')' });
        }
        if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
          pendingUpdateUploads.delete(uploadId);
          return json(res, 400, { ok: false, message: 'الملف مش APK سليم' });
        }
        const sha = crypto.createHash('sha256').update(buf).digest('hex');
        if (up.sha256 && up.sha256 !== sha) {
          pendingUpdateUploads.delete(uploadId);
          return json(res, 400, { ok: false, message: 'التحديث وصل تالف (بصمة الملف مختلفة)، ارفع من جديد' });
        }
        db.appUpdate = {
          id: crypto.randomBytes(12).toString('hex'), target: up.target,
          versionCode: up.versionCode, versionName: up.versionName,
          packageName: up.packageName || '',
          message: up.message, force: up.force, filename: up.filename,
          size: buf.length, sha256: sha, createdAt: Date.now(),
          dataBase64: buf.toString('base64')
        };
        pendingUpdateUploads.delete(uploadId);
        await save();
        const a = db.appUpdate;
        return json(res, 200, { ok: true, update: { id: a.id, target: a.target,
          versionCode: a.versionCode, versionName: a.versionName, packageName: a.packageName || '', force: a.force,
          filename: a.filename, size: a.size, sha256: a.sha256 },
          message: 'تم إرسال UPDATE ' + (a.versionName || a.versionCode) +
            (a.target === 'all' ? ' للكل' : ' لحساب ' + a.target) +
            (a.force ? ' إجباري' : '') });
      }
      if (url.pathname === '/api/admin/users' && req.method === 'POST') {
        const b = await readBody(req);
        const name = String(b.username || '').trim();
        if (!name || !b.password) return json(res, 400, { ok: false, message: 'اكتب اسم المستخدم وكلمة السر' });
        if (db.users[name]) return json(res, 409, { ok: false, message: 'الحساب موجود أصلًا' });
        let newExpires = null;
        try { newExpires = (b.mode || b.months || b.expiresAt || b.permanent) ? computeExpiry(null, b) : ((parseInt(b.days,10)>0) ? Date.now() + parseInt(b.days,10)*86400000 : null); }
        catch(e){ return json(res,400,{ok:false,message:e.message}); }
        db.users[name] = { username: name, passHash: hashPass(b.password), enabled: true,
          expires: newExpires,
          created: Date.now(), lastLogin: null, device: '', files: [] };
        await save();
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
          u.files.push(f); await save();
          return json(res, 200, { ok: true, file: fileMeta(f), message: 'تم رفع ' + filename + ' لحساب ' + name });
        }
        if (req.method === 'DELETE' && !fm[2]) {
          const fromUser = url.searchParams.get('fromUser') === '1';
          const gone = u.files; const n = gone.length;
          if (fromUser && n) {
            u.tombstones = u.tombstones || [];
            for (const f of gone) u.tombstones.push({ fileId: f.id, filename: f.name, at: Date.now() });
          }
          u.files = []; await save();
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
          await save();
          return json(res, 200, { ok: true, fromUser,
            message: 'تم حذف ' + gone.name + (fromUser ? ' وهيتمسح من عند المستخدم كمان' : ' من السحابة بس') });
        }
        return json(res, 404, { ok: false, message: 'not found' });
      }
      const m = url.pathname.match(/^\/api\/admin\/users\/([^/]+)(\/(toggle|password|unbind-device|control|subscription|renew))?$/);
      if (m) {
        const name = decodeURIComponent(m[1]);
        const action = m[3] || '';
        if (!db.users[name]) return json(res, 404, { ok: false, message: 'الحساب مش موجود' });
        if (req.method === 'DELETE' && !action) {
          delete db.users[name]; killSessions(name); await save();
          return json(res, 200, { ok: true, message: 'تم حذف ' + name });
        }
        const b = await readBody(req);
        if (req.method === 'POST' && (action === 'subscription' || action === 'renew')) {
          try { db.users[name].expires = computeExpiry(db.users[name], b); }
          catch(e){ return json(res,400,{ok:false,message:e.message}); }
          db.users[name].enabled = true; await save();
          const sub = subscriptionInfo(db.users[name]);
          return json(res,200,{ok:true,user:publicUser(db.users[name]),subscription:sub,
            message: sub.permanent ? ('اشتراك '+name+' بقى دائم') : ('تم تجديد اشتراك '+name+'، باقي '+sub.remainingDays+' يوم')});
        }
        if (req.method === 'POST' && action === 'toggle') {
          db.users[name].enabled = (typeof b.enabled === 'boolean') ? b.enabled : !db.users[name].enabled;
          if (!db.users[name].enabled) killSessions(name);
          await save();
          return json(res, 200, { ok: true, user: publicUser(db.users[name]),
            message: (db.users[name].enabled ? 'تم تفعيل ' : 'تم إيقاف ') + name });
        }
        if (req.method === 'POST' && action === 'unbind-device') {
          delete db.users[name].boundDeviceId; delete db.users[name].boundDeviceIds;
          delete db.users[name].boundDeviceName;
          delete db.users[name].boundDeviceAt;
          killSessions(name); await save();
          return json(res, 200, { ok: true, user: publicUser(db.users[name]),
            message: 'تم فك ربط جهاز ' + name + '، أول جهاز يدخل بعد كده هيرتبط بيه الحساب' });
        }
        if (req.method === 'POST' && action === 'control') {
          const target = db.users[name];
          const prev = userControl(target);
          const locked = (Array.isArray(b.lockedCopies) ? b.lockedCopies : []).slice(0, 200).map(x => {
            const item = {
              packageName: String((x && x.packageName) || '').trim().slice(0, 200),
              name: String((x && x.name) || '').trim().slice(0, 120)
            };
            const uid = parseInt(x && x.userId, 10);
            if (Number.isFinite(uid) && uid >= 0) item.userId = uid;
            return item;
          }).filter(x => x.packageName || x.name);
          const text = String(b.message == null ? '' : b.message).trim().slice(0, 500);
          target.control = {
            maxCopies: Math.max(0, Math.min(1000, parseInt(b.maxCopies, 10) || 0)),
            lockedCopies: locked,
            message: text
              ? { id: (prev.message.text === text && prev.message.id) ? prev.message.id : Date.now(), text }
              : { id: 0, text: '' }
          };
          await save();
          return json(res, 200, { ok: true, user: publicUser(target),
            message: 'تم حفظ تحكم نسخ ' + name });
        }
        if (req.method === 'POST' && action === 'password') {
          if (!b.password) return json(res, 400, { ok: false, message: 'اكتب كلمة سر جديدة' });
          db.users[name].passHash = hashPass(b.password); killSessions(name); await save();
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
        await save();
        return redirect(res, '/?msg=' + encodeURIComponent('تمت إضافة حساب ' + name));
      }
      if (url.pathname === '/admin/toggle' && db.users[name]) {
        db.users[name].enabled = !db.users[name].enabled;
        if (!db.users[name].enabled) {
          for (const t of Object.keys(db.sessions))
            if (db.sessions[t].username === name) delete db.sessions[t];
        }
        await save();
        return redirect(res, '/?msg=' + encodeURIComponent((db.users[name].enabled ? 'تم تفعيل ' : 'تم إيقاف ') + name));
      }
      if (url.pathname === '/admin/delete') {
        delete db.users[name];
        for (const t of Object.keys(db.sessions))
          if (db.sessions[t].username === name) delete db.sessions[t];
        await save();
        return redirect(res, '/?msg=' + encodeURIComponent('تم حذف ' + name));
      }
      if (url.pathname === '/admin/reset' && db.users[name] && b.password) {
        db.users[name].passHash = hashPass(b.password);
        for (const t of Object.keys(db.sessions))
          if (db.sessions[t].username === name) delete db.sessions[t];
        await save();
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

// WebSocket PCM voice relay: /ws/voice?token=..&room=..
server.on('upgrade',(req,sock)=>{
  const url=new URL(req.url,'http://x');
  if(url.pathname!=='/ws/voice'){sock.destroy();return;}
  const sess=db.sessions[String(url.searchParams.get('token')||'')];
  const roomId=String(url.searchParams.get('room')||'');
  if(!sess||!db.rooms[roomId]){sock.destroy();return;}
  const key=req.headers['sec-websocket-key']||'';
  const accept=crypto.createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
  voiceSockets.set(sock,{username:sess.username,roomId});
  let buf=Buffer.alloc(0);
  sock.on('data',chunk=>{buf=Buffer.concat([buf,chunk]);
    while(buf.length>=2){const opcode=buf[0]&0x0f;const masked=(buf[1]&0x80)!==0;
      let len=buf[1]&0x7f,off=2;
      if(len===126){if(buf.length<4)return;len=buf.readUInt16BE(2);off=4;}
      else if(len===127){if(buf.length<10)return;len=Number(buf.readBigUInt64BE(2));off=10;}
      if(len>262144){sock.destroy();return;}
      const maskOff=off; if(masked)off+=4;
      if(buf.length<off+len)return;
      let payload=Buffer.from(buf.slice(off,off+len));
      if(masked){const m=buf.slice(maskOff,maskOff+4);
        for(let i=0;i<payload.length;i++)payload[i]^=m[i%4];}
      buf=buf.slice(off+len);
      if(opcode===8){sock.end();return;}
      if(opcode===9){wsSend(sock,10,payload);continue;}
      if(opcode===1||opcode===2) wsBroadcast(roomId,sock,opcode,payload);
    }});
  const bye=()=>voiceSockets.delete(sock);
  sock.on('close',bye);sock.on('error',bye);
});
initPersistence().then(async () => {
  if (!Object.keys(db.rooms).length) { newRoom('غرفة Inject⁰⁰⁷ العامة', 'admin'); await save(); }
  server.listen(PORT, () => console.log('Inject007 remote server on port', PORT));
});
