// Pruebas: fase 2 — avisos push PWA con cascada.
// PWA (manifest/SW/iconos), claves VAPID, suscripciones, cascada (candidatos
// ±1, espera por socio, parada al completarse/anularse), config de admin.
const DATA = '/tmp/test-v9k/data43';
process.env.DATA_DIR = DATA;
require('fs').rmSync(DATA, { recursive: true, force: true });
const P = require('../src/lib/partidos');
const B = require('../src/lib/bookings');
const Push = require('../src/lib/push');
const { metaDb } = require('../src/db');
const fs = require('fs');
let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.log('FALLO:', n)); };

const dayStr = (off) => { const d = new Date(Date.now() + off * 86400000); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const TOM = dayStr(1), DAT = dayStr(2), DAT2 = dayStr(3);
const mk = (no, name, phone, level, pin) => {
  B.upsertMember(no, name, phone); B.setLevel(no, level); B.setPin(no, pin);
};
mk('M01', 'Ana Lopez', '600000901', 4, '1111');
mk('M02', 'Beto Mar', '600000902', 4.5, '2222');
mk('M03', 'Celia Ruiz', '600000903', 6, '3333');
mk('M04', 'Dani Gil', '600000904', 4, '4444');
mk('M05', 'Eva Sol', '600000905', 3.5, '5555');
mk('M06', 'Frank Pau', '600000906', 5.5, '6666');
B.setCfg('partidos_public', '1');
B.setCfg('push_enabled', '1');
B.setCfg('push_wait_min', '30');

(async () => {
// ---- 1. VAPID ----
const pub = Push.getVapidPublicKey();
ok(typeof pub === 'string' && pub.length > 50, 'VAPID: clave pública generada');
ok(Push.getVapidPublicKey() === pub, 'VAPID: estable entre llamadas');

// ---- 2. suscripciones ----
const fakeSub = (id) => ({ endpoint: 'https://example.com/push/' + id, keys: { p256dh: 'cDI1NmRoLWZha2U', auth: 'YXV0aC1mYWtl' } });
ok(Push.subscribe('M02', fakeSub('m02')).ok, 'suscribir M02');
ok(Push.subscribe('M04', fakeSub('m04')).ok, 'suscribir M04');
ok(Push.subscribe('M05', fakeSub('m05')).ok, 'suscribir M05');
ok(Push.subscribe('M06', fakeSub('m06')).ok, 'suscribir M06');
ok(Push.subscribe('M02', { endpoint: 'x' }).error, 'suscribir sin claves → error');
ok(Push.hasSubscription('M02') && !Push.hasSubscription('M03'), 'hasSubscription');
ok(Push.countSubscribers() === 4, 'countSubscribers: 4');

// ---- 3. cascada (remitente falso) ----
const sent = [];
Push.__setSender(async (sub, payload) => { sent.push({ endpoint: sub.endpoint, payload }); });
let r = P.createPartido({ date: TOM, start_min: 1140, duration_min: 75, court_name: 'Pista 1', organizer_member_no: 'M01', players: [] });
ok(r.id, 'crear partido con 3 plazas');
const pid = r.id;
let tk = await Push.tick();
ok(tk.sent === 3 && sent.length === 3, 'tick: avisa a 3 candidatos (1 por plaza)');
const eps = sent.map(s => s.endpoint);
ok(eps.includes('https://example.com/push/m04') && eps.includes('https://example.com/push/m02') && eps.includes('https://example.com/push/m05'), 'tick: los de nivel ±1 (M04, M02, M05)');
ok(!eps.includes('https://example.com/push/m06') && !eps.includes('https://example.com/push/m03'), 'tick: fuera de nivel no avisados');
ok(sent[0].payload.url === '/partidos/' + r.share_code, 'payload: url al partido');
ok(sent[0].payload.title.includes('Partido abierto'), 'payload: título');
tk = await Push.tick();
ok(tk.sent === 0 && sent.length === 3, 'tick: sin duplicados mientras esperan');
// M04 se apunta: su aviso queda aceptado; no se avisa a nadie más (2 plazas, 2 activos).
r = P.joinPartido(pid, P.getMember('M04'));
ok(r.ok, 'M04 se apunta');
Push.onAccepted(pid, 'M04');
tk = await Push.tick();
ok(tk.sent === 0, 'tick: tras apuntarse no hay más huecos que cubrir');
// Caduca el aviso de M02: se avisa al siguiente... pero no queda nadie en rango.
metaDb.prepare("UPDATE push_queue SET expires_at = '2000-01-01 00:00:00' WHERE partido_id = ? AND member_no = 'M02'").run(pid);
tk = await Push.tick();
ok(tk.sent === 0 && sent.length === 3, 'tick: caduca M02 sin más candidatos');
// Caduca también M05: sin activos ni candidatos → cascada terminada.
metaDb.prepare("UPDATE push_queue SET expires_at = '2000-01-01 00:00:00' WHERE partido_id = ? AND member_no = 'M05'").run(pid);
tk = await Push.tick();
ok(tk.sent === 0, 'tick: sin candidatos se cierra la cascada');
ok(P.getPartido(pid).cascade_done === 1, 'cascada_done: 1');
// Alguien se sale: se reabre la plaza y la cascada se reactiva, pero a los
// ya avisados para este partido no se les re-avisa (una vez por partido).
r = P.leavePartido(pid, P.getMember('M04'));
ok(r.ok && P.getPartido(pid).cascade_done === 0, 'salir: la cascada se reactiva');
tk = await Push.tick();
ok(tk.sent === 0 && sent.length === 3, 'tick: tras salir no se re-avisa a los ya avisados');
// Pero un socio que se suscribe ahora sí es candidato nuevo.
mk('M07', 'Gina Rey', '600000907', 4.5, '7777');
ok(Push.subscribe('M07', fakeSub('m07')).ok, 'suscribir M07 (tarde)');
tk = await Push.tick();
ok(tk.sent === 1 && sent.length === 4 && sent[3].endpoint === 'https://example.com/push/m07', 'tick: tras salir se avisa al nuevo candidato (M07)');
// Anular: no más avisos.
P.cancelPartido(pid, 'M01');
Push.markDone(pid);
tk = await Push.tick();
ok(tk.sent === 0, 'tick: anulado no avisa');

// ---- 4b. vista de admin: suscriptores y cola ----
const subs = Push.listSubscribers();
ok(subs.length === 5 && subs.some(s => s.member_no === 'M07'), 'admin: 5 suscriptores, incluye M07');
const qrows = Push.listQueue(100);
ok(qrows.some(q => q.member_no === 'M04' && q.status === 'accepted'), 'admin: la cola registra que M04 se apuntó');
ok(qrows.some(q => q.member_no === 'M02' && q.status === 'expired'), 'admin: la cola registra el aviso caducado de M02');
const st = Push.queueStats();
ok(st.accepted >= 1 && st.expired >= 1, 'admin: contadores por estado');

// ---- 4c. reinstalación: re-suscribirse desde cero rearma la cascada ----
mk('M08', 'Hugo Paz', '600000908', 4, '8888');
ok(Push.subscribe('M08', fakeSub('m08')).ok, 'reinstalar: suscribir M08');
const pidR = P.createPartido({ date: DAT, start_min: 1140, duration_min: 60, court_name: 'Pista 1', organizer_member_no: 'M01', players: [] }).id;
let tkR = await Push.tick();
ok(sent.some(s => s.endpoint === 'https://example.com/push/m08'), 'reinstalar: M08 avisado del partido');
ok(Push.listQueue(100).some(q => q.member_no === 'M08'), 'reinstalar: aviso en la cola');
// Un segundo aparato mientras sigue suscrito NO rearma (no duplicar avisos).
ok(Push.subscribe('M08', fakeSub('m08b')).ok, 'reinstalar: segundo aparato');
ok(Push.listQueue(100).some(q => q.member_no === 'M08'), 'reinstalar: con suscripción activa no se rearma');
// La app se borra y se vuelve a crear: la suscripción vieja ya no vale.
Push.unsubscribe('M08');
ok(!Push.hasSubscription('M08'), 'reinstalar: sin suscripción tras borrar la app');
ok(Push.subscribe('M08', fakeSub('m08c')).ok, 'reinstalar: re-suscribir desde cero');
ok(!Push.listQueue(100).some(q => q.member_no === 'M08'), 'reinstalar: al volver de cero se borran sus avisos viejos');
const nBefore = sent.length;
tkR = await Push.tick();
ok(sent.length > nBefore && sent.slice(nBefore).some(s => s.endpoint === 'https://example.com/push/m08c'), 'reinstalar: tras re-suscribirse se le vuelve a avisar');

// ---- 5. bloqueo y partido ese día ----
const pid2 = P.createPartido({ date: DAT2, start_min: 1140, duration_min: 75, court_name: 'Pista 1', organizer_member_no: 'M01', players: [] }).id;
metaDb.prepare('INSERT INTO member_blocks(blocker_member_no, blocked_member_no) VALUES(?, ?)').run('M01', 'M05');
const before = sent.length;
tk = await Push.tick();
const newEps = sent.slice(before).map(s => s.endpoint);
ok(!newEps.includes('https://example.com/push/m05'), 'tick: bloqueada no avisada');
ok(newEps.includes('https://example.com/push/m02') && newEps.includes('https://example.com/push/m04'), 'tick: los demás sí');
// M02 tiene partido ese día (organiza uno): no se le avisa para el de M01.
P.createPartido({ date: DAT2, start_min: 1200, duration_min: 60, court_name: 'Pista 2', organizer_member_no: 'M02', players: [] });
const pid3 = P.createPartido({ date: DAT2, start_min: 1080, duration_min: 60, court_name: 'Pista 1', organizer_member_no: 'M03', players: [] }).id;
const b3 = sent.length;
tk = await Push.tick();
ok(!sent.slice(b3).some(s => s.endpoint === 'https://example.com/push/m02'), 'tick: con partido ese día no se avisa');
// push_enabled off / partidos_public off: silencio.
B.setCfg('push_enabled', '0');
tk = await Push.tick();
ok(tk.sent === 0, 'tick: push_enabled off → silencio');
B.setCfg('push_enabled', '1');
B.setCfg('partidos_public', '0');
tk = await Push.tick();
ok(tk.sent === 0, 'tick: partidos_public off → silencio');
B.setCfg('partidos_public', '1');

// ---- 5. HTTP: PWA + endpoints + admin ----
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const PORT = 3468;
const dir = path.join(process.env.HOME, 'workspace', 'liga-padel');
// El ticker del servidor no debe disparar envíos reales en el test.
B.setCfg('push_enabled', '0');
const env = { ...process.env, PORT: String(PORT), SESSION_SECRET: 't', DATA_DIR: DATA };
function makeClient() {
  let cookie = '';
  const req = (method, pth, data, headers) => new Promise((resolve, reject) => {
    const body = data ? (typeof data === 'string' ? data : new URLSearchParams(data).toString()) : null;
    const isJson = typeof data === 'string';
    const rq = http.request({ port: PORT, path: pth, method,
      headers: { ...(body ? { 'Content-Type': isJson ? 'application/json' : 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } : {}),
        ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}) } }, (res) => {
      let t = ''; res.on('data', c => t += c); res.on('end', () => {
        const sc = res.headers['set-cookie'];
        if (sc && sc.length) cookie = sc.map(c => c.split(';')[0]).join('; ');
        resolve({ statusCode: res.statusCode, location: res.headers.location || '', text: t });
      });
    });
    rq.on('error', reject);
    if (body) rq.write(body);
    rq.end();
  });
  return { req };
}
const srv = spawn('node', ['src/index.js'], { cwd: dir, env, stdio: 'ignore' });
srv.on('error', e => { console.log('FALLO: no arranca', e.message); process.exit(1); });
try {
  await new Promise(rst => setTimeout(rst, 1800));
  const cli = makeClient();
  let h = await cli.req('GET', '/manifest.json');
  ok(h.statusCode === 200 && h.text.includes('Partidos Kanbe'), 'PWA: manifest');
  h = await cli.req('GET', '/sw.js');
  ok(h.statusCode === 200 && h.text.includes('showNotification'), 'PWA: service worker');
  h = await cli.req('GET', '/icon-192.png');
  ok(h.statusCode === 200, 'PWA: icono 192');
  h = await cli.req('GET', '/partidos-push.js');
  ok(h.statusCode === 200 && h.text.includes('pushManager') && h.text.includes('getSubscription'), 'PWA: script del cliente (reconcilia suscripción del aparato)');
  // socio M02: vapid-key, estado, desactivar, suscribir
  await cli.req('POST', '/reservar/entrar', { member_no: 'M02', pin: '2222', next: '/reservar/mis' });
  h = await cli.req('GET', '/partidos/push/vapid-key');
  ok(h.statusCode === 200 && JSON.parse(h.text).publicKey === pub, 'HTTP: vapid-key');
  h = await cli.req('GET', '/partidos/push/estado');
  ok(h.statusCode === 200 && JSON.parse(h.text).subscribed === true, 'HTTP: estado suscrito');
  h = await cli.req('POST', '/partidos/push/desactivar', JSON.stringify({ endpoint: 'https://example.com/push/m02' }));
  ok(h.statusCode === 200, 'HTTP: desactivar');
  h = await cli.req('GET', '/partidos/push/estado');
  ok(JSON.parse(h.text).subscribed === false, 'HTTP: estado ya no suscrito');
  h = await cli.req('POST', '/partidos/push/suscribir', JSON.stringify({ endpoint: 'https://example.com/push/m02b', keys: { p256dh: 'cDI1NmRoLWZha2U', auth: 'YXV0aC1mYWtl' } }));
  ok(h.statusCode === 200, 'HTTP: suscribir');
  h = await cli.req('GET', '/partidos/push/estado');
  ok(JSON.parse(h.text).subscribed === true, 'HTTP: estado suscrito de nuevo');
  // la lista trae el botón de avisos
  h = await cli.req('GET', '/partidos');
  ok(h.statusCode === 200 && h.text.includes('pushBtn') && h.text.includes('/partidos-push.js'), 'HTTP: botón de avisos en la lista');
  // admin: config con los campos push
  const admin = makeClient();
  await admin.req('POST', '/admin/setup', { password: 'test1234' });
  h = await admin.req('GET', '/admin/reservas/config');
  ok(h.statusCode === 200 && h.text.includes('Avisos push'), 'HTTP: config muestra avisos push');
  h = await admin.req('POST', '/admin/reservas/config', { open: '09:00', close: '22:00', slot_durations: '75,60', days_ahead: '7', hold_min: '10', cancel_limit_h: '6', max_active_bookings: '2', guest_price: '', charge_presets: '', reminders_enabled: '0', reminder_hours: '3', partidos_public: '1', push_enabled: '1', push_wait_min: '45' });
  ok(h.statusCode === 200 && B.getConfig().push_wait_min === 45 && B.getConfig().push_enabled === '1', 'HTTP: config guarda push');
  // vista de avisos en admin
  h = await admin.req('GET', '/admin/reservas/avisos');
  ok(h.statusCode === 200 && h.text.includes('Avisos push de partidos'), 'HTTP: vista de avisos');
  ok(h.text.includes('Beto Mar') && h.text.includes('Gina Rey'), 'HTTP: suscriptores en la vista');
  ok(h.text.includes('Se apuntó') && h.text.includes('Caducado'), 'HTTP: estados de la cola en la vista');
  srv.kill();
  console.log(fail === 0 ? `OK run43: ${pass} pruebas` : `FALLOS run43: ${fail}`);
  process.exit(fail ? 1 : 0);
} catch (e) { console.log('FALLO:', e.message); srv.kill(); process.exit(1); }
})();
