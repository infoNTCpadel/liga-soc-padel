// Pruebas: módulo de partidos abiertos SIN reservas (fase 1b) —
// tablas propias, crear/listar/unirse/salir/gestionar, enlace para compartir,
// puerta por flag partidos_public (off = solo admin).
const DATA = '/tmp/test-v9k/data42';
process.env.DATA_DIR = DATA;
require('fs').rmSync(DATA, { recursive: true, force: true });
const P = require('../src/lib/partidos');
const B = require('../src/lib/bookings');
const { metaDb } = require('../src/db');
const ejs = require('ejs'), fs = require('fs');
let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.log('FALLO:', n)); };

const dayStr = (off) => { const d = new Date(Date.now() + off * 86400000); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const TOM = dayStr(1), DAT = dayStr(2);
const bookingsCount = () => metaDb.prepare('SELECT COUNT(*) c FROM bookings').get().c;
// Socios en el directorio del club (sin pasar por reservas).
const mk = (no, name, phone, level, pin) => {
  B.upsertMember(no, name, phone); B.setLevel(no, level); B.setPin(no, pin);
};
mk('M01', 'Ana Lopez', '600000901', 4, '1111');
mk('M02', 'Beto Mar', '600000902', 4.5, '2222');
mk('M03', 'Celia Ruiz', '600000903', 6, '3333');
mk('M04', 'Dani Gil', '600000904', 4, '4444');
// Pistas en la BD principal (la etiqueta de pista se lee de ahí).
{
  const { DatabaseSync } = require('node:sqlite');
  const sdb = new DatabaseSync(DATA + '/season-1.db');
  try { sdb.prepare("INSERT INTO courts(name, active) VALUES('Pista 1', 1), ('Pista 2', 1)").run(); } catch (e) { /* ya existen */ }
  sdb.close();
}

// ---- 1. flag por defecto apagado ----
ok(P.partidosPublic() === false, 'flag partidos_public: apagado por defecto');

// ---- 2. crear: sin reserva de pista ----
const nb0 = bookingsCount();
let r = P.createPartido({ date: TOM, start_min: 1140, duration_min: 75, court_name: 'Pista 1', organizer_member_no: 'M01', players: [] });
ok(r.id && r.share_code && r.share_code.length === 6, 'crear: devuelve id y código para compartir');
ok(bookingsCount() === nb0, 'crear: NO crea ninguna reserva de pista');
const openId = r.id;
let p = P.getPartido(openId);
ok(p.status === 'open' && p.spots === 3 && p.players.length === 1, 'crear: abierto con 3 plazas, organizadora sola');
ok(p.fecha.includes('de ') && p.weekday.length > 3, 'fecha bonita con día de la semana');
ok(P.fmtFecha('2026-12-25').includes('25 de diciembre'), 'fmtFecha: 25 de diciembre');
ok(P.getPartido(r.share_code).id === openId, 'detalle: se resuelve por código para compartir');
// Validaciones.
r = P.createPartido({ date: TOM, start_min: 1140, duration_min: 75, court_name: 'Pista 1', organizer_member_no: 'M01', players: [] });
ok(r.error && r.error.includes('ese día'), 'crear: 1 partido por día (organizadora)');
r = P.createPartido({ date: TOM, start_min: 420, duration_min: 75, court_name: 'Pista 1', organizer_member_no: 'M02', players: [] });
ok(r.error, 'crear: fuera de horario → error');
r = P.createPartido({ date: TOM, start_min: 1140, duration_min: 45, court_name: 'Pista 1', organizer_member_no: 'M02', players: [] });
ok(r.error, 'crear: duración no válida → error');
r = P.createPartido({ date: dayStr(40), start_min: 1140, duration_min: 75, court_name: 'Pista 1', organizer_member_no: 'M02', players: [] });
ok(r.error, 'crear: más de 30 días → error');

// ---- 3. lista y nivel: ver es para todos; el nivel solo limita apuntarse ----
let list = P.listPartidos(null);
ok(list.some(x => x.id === openId), 'lista pública: ve el partido');
list = P.listPartidos({ member_no: 'M03', level: 6 });
ok(list.some(x => x.id === openId), 'lista: nivel 6 también lo ve (ver es para todos)');
list = P.listPartidos({ member_no: 'M02', level: 4.5 });
ok(list.some(x => x.id === openId), 'lista: nivel 4.5 sí lo ve');

// ---- 4. unirse / salir / lleno ----
r = P.joinPartido(openId, P.getMember('M02'));
ok(r.ok && P.getPartido(openId).spots === 2, 'unirse: Beto se apunta, 2 plazas');
r = P.joinPartido(openId, P.getMember('M02'));
ok(r.error && r.error.includes('Ya estás apuntado'), 'unirse: dos veces → error');
r = P.joinPartido(openId, P.getMember('M03'));
ok(r.error && r.error.includes('nivel'), 'unirse: nivel 6 fuera de rango → error');
r = P.leavePartido(openId, P.getMember('M02'));
ok(r.ok && P.getPartido(openId).spots === 3, 'salir: la plaza vuelve a abrirse');
r = P.leavePartido(openId, P.getMember('M01'));
ok(r.error && r.error.includes('organizador'), 'salir: la organizadora no puede salirse');
r = P.joinPartido(openId, P.getMember('M02'));
ok(r.ok, 'unirse de nuevo');
r = P.joinPartido(openId, P.getMember('M04'));
ok(r.ok && P.getPartido(openId).status === 'open', 'unirse: 3 jugadores, sigue abierto');
r = P.createPartido({ date: DAT, start_min: 1140, duration_min: 75, court_name: 'Pista 2', organizer_member_no: 'M04', players: [] });
ok(r.id, 'crear: partido de M04 para el día siguiente');
const datId = r.id;
r = P.createPartido({ date: DAT, start_min: 1200, duration_min: 60, court_name: 'Pista 2', organizer_member_no: 'M03', players: [{ name: 'Dani Gil', member_no: 'M04' }] });
ok(r.error && r.error.includes('ese día'), 'crear con jugador que ya juega ese día → error');
P.cancelPartido(datId, 'M04');
// Completar el partido: 4º jugador (invitado).
r = P.addPlayer(openId, 'M01', { name: 'Invitado Uno', member_no: '' });
ok(r.ok && P.getPartido(openId).status === 'full', 'añadir: al 4º se completa');
r = P.joinPartido(openId, P.getMember('M03'));
ok(r.error && r.error.includes('completo'), 'unirse a completo → error');
r = P.removePlayer(openId, 'M01', P.getPartido(openId).players.find(x => x.name === 'Invitado Uno').id);
ok(r.ok && P.getPartido(openId).status === 'open', 'quitar: vuelve a abrirse');
r = P.removePlayer(openId, 'M02', P.getPartido(openId).players[0].id);
ok(r.error && r.error.includes('organizador'), 'quitar: solo el organizador');
r = P.cancelPartido(openId, 'M02');
ok(r.error && r.error.includes('organizador'), 'anular: solo el organizador');
r = P.cancelPartido(openId, 'M01');
ok(r.ok && P.getPartido(openId).status === 'cancelled', 'anular: la organizadora lo anula');
ok(!P.listPartidos(null).some(x => x.id === openId), 'anular: ya no sale en la lista');

// ---- 4b. listas negras mutuas (tabla member_blocks, la de «Mis datos») ----
const blk = P.createPartido({ date: TOM, start_min: 1200, duration_min: 60, court_name: 'Pista 2', organizer_member_no: 'M01', players: [] });
ok(blk.id, 'bloqueo: partido de M01 para probar');
metaDb.prepare('INSERT INTO member_blocks(blocker_member_no, blocked_member_no) VALUES(?, ?)').run('M01', 'M03');
ok(P.isBlockedBetween('M01', 'M03') && P.isBlockedBetween('M03', 'M01'), 'bloqueo: mutuo en los dos sentidos');
ok(!P.listPartidos({ member_no: 'M03', level: 6 }).some(x => x.id === blk.id), 'bloqueo: M03 no ve el partido de M01');
ok(P.listPartidos({ member_no: 'M01', level: 4 }).some(x => x.id === blk.id), 'bloqueo: M01 sí ve el suyo');
r = P.joinPartido(blk.id, P.getMember('M03'));
ok(r.error && r.error.includes('No puedes apuntarte'), 'bloqueo: unirse denegado');
r = P.addPlayer(blk.id, 'M01', { name: 'Celia Ruiz', member_no: 'M03' });
ok(r.error, 'bloqueo: añadir denegado');
const blk2 = P.createPartido({ date: TOM, start_min: 1140, duration_min: 75, court_name: 'Pista 1', organizer_member_no: 'M02', players: [] });
ok(blk2.id, 'bloqueo: partido de M02 para probar el otro sentido');
metaDb.prepare('INSERT INTO member_blocks(blocker_member_no, blocked_member_no) VALUES(?, ?)').run('M02', 'M01');
ok(!P.listPartidos({ member_no: 'M01', level: 4 }).some(x => x.id === blk2.id), 'bloqueo: M01 no ve el de M02 (lo bloqueó él)');
ok(P.listPartidos({ member_no: 'M02', level: 4.5 }).some(x => x.id === blk2.id), 'bloqueo: M02 sí ve el suyo');
P.cancelPartido(blk.id, 'M01'); P.cancelPartido(blk2.id, 'M02');

// ---- 5. vistas ----
const p2 = P.createPartido({ date: TOM, start_min: 1140, duration_min: 75, court_name: 'Pista 1', organizer_member_no: 'M01', players: [{ name: 'Beto Mar', member_no: 'M02' }] });
const listForView = P.listPartidos(null);
const daysForView = [];
for (const x of listForView) {
  let d = daysForView.find(y => y.date === x.date);
  if (!d) { d = { date: x.date, fecha: x.fecha, weekday: x.weekday, matches: [] }; daysForView.push(d); }
  d.matches.push(x);
}
const listaHtml = ejs.render(fs.readFileSync('src/views/partidos/lista.ejs', 'utf8'), {
  list: listForView, days: daysForView, mine: P.myPartidos('M01'), dia: 'semana',
  member: P.getMember('M01'), error: null, info: null,
  filename: 'src/views/partidos/lista.ejs',
});
ok(listaHtml.includes('🎾 Partidos abiertos') && listaHtml.includes('📅') && listaHtml.includes('🕐'), 'lista: calendario con emojis');
ok(listaHtml.includes('<details') && listaHtml.includes('Mis partidos'), 'lista: Mis partidos oculto en desplegable');
ok(listaHtml.includes('Cambiar de socio') && listaHtml.includes('/reservar/entrar?next=/partidos'), 'lista: cambiar de socio visible');
ok(!listaHtml.includes('pcard'), 'lista: sin tarjetas grandes, filas compactas');
ok(listaHtml.includes('toolbar') && !listaHtml.includes('Entrado como'), 'lista: parte superior compacta (sesión y avisos en una barra)');
ok(listaHtml.includes('Los ves todos; para apuntarte, tu nivel a ±1'), 'lista: texto de nivel correcto (ver es para todos)');
ok(listaHtml.includes('/partidos/' + p2.share_code), 'lista: enlaza por código para compartir');
const nuevoHtml = ejs.render(fs.readFileSync('src/views/partidos/nuevo.ejs', 'utf8'), {
  member: P.getMember('M01'), courts: [{ id: 1, name: 'Pista 1' }], date: TOM, durations: P.DURATIONS,
  error: null, filename: 'src/views/partidos/nuevo.ejs',
});
ok(nuevoHtml.includes('type="time"') && nuevoHtml.includes('Publicar partido abierto'), 'nuevo: hora libre, sin parrilla');
ok(!nuevoHtml.includes('reservar/socios/buscar') && nuevoHtml.includes('partidos/socios/buscar'), 'nuevo: buscador propio, no de reservas');
const det = P.getPartido(p2.id);
const detHtml = ejs.render(fs.readFileSync('src/views/partidos/detalle.ejs', 'utf8'), {
  p: det, member: P.getMember('M02'), mine: false, already: true,
  levelOk: true,
  shareUrl: 'http://x/partidos/' + det.share_code,
  waUrl: 'https://wa.me/?text=hola',
  error: null, info: null, filename: 'src/views/partidos/detalle.ejs',
});
ok(detHtml.includes('Copiar enlace') && detHtml.includes('wa.me') && detHtml.includes('Salir del partido'), 'detalle: compartir + WhatsApp + salir');
ok(detHtml.includes('http://x/partidos/' + det.share_code), 'detalle: campo con el enlace para compartir');
const detHtmlNoLevel = ejs.render(fs.readFileSync('src/views/partidos/detalle.ejs', 'utf8'), {
  p: det, member: P.getMember('M03'), mine: false, already: false,
  levelOk: false,
  shareUrl: 'http://x/partidos/' + det.share_code,
  waUrl: 'https://wa.me/?text=hola',
  error: null, info: null, filename: 'src/views/partidos/detalle.ejs',
});
ok(!detHtmlNoLevel.includes('Apuntarme') && detHtmlNoLevel.includes('no te puedes apuntar'), 'detalle: fuera de nivel → aviso en vez de botón');

// ---- 6. HTTP: puerta y flujos ----
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const PORT = 3467;
const dir = path.join(process.env.HOME, 'workspace', 'liga-padel');
const env = { ...process.env, PORT: String(PORT), SESSION_SECRET: 't', DATA_DIR: DATA };
function makeClient() {
  let cookie = '';
  const req = (method, pth, data, headers) => new Promise((resolve, reject) => {
    const body = data ? new URLSearchParams(data).toString() : null;
    const rq = http.request({ port: PORT, path: pth, method,
      headers: { ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } : {}),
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
(async () => {
  await new Promise(rst => setTimeout(rst, 1800));
  const nb1 = bookingsCount();
  // flag off: socio sin admin → fuera
  const socio = makeClient();
  let h = await socio.req('POST', '/reservar/entrar', { member_no: 'M02', pin: '2222', next: '/reservar/mis' });
  ok(h.statusCode === 302, 'login socio');
  h = await socio.req('GET', '/partidos');
  ok(h.statusCode === 302 && h.location === '/reservar', 'puerta off: socio redirigido');
  // flag off: admin sí entra
  const admin = makeClient();
  h = await admin.req('POST', '/admin/setup', { password: 'test1234' });
  ok(h.statusCode === 302, 'setup admin');
  h = await admin.req('GET', '/partidos');
  ok(h.statusCode === 200 && h.text.includes('Partidos abiertos'), 'puerta off: admin ve la lista');
  // admin enciende el flag
  h = await admin.req('POST', '/admin/reservas/config', { open: '09:00', close: '22:00', slot_durations: '75,60', days_ahead: '7', hold_min: '10', cancel_limit_h: '6', max_active_bookings: '2', guest_price: '', charge_presets: '', reminders_enabled: '0', reminder_hours: '3', partidos_public: '1' });
  ok(h.statusCode === 200 && P.partidosPublic() === true, 'admin: enciende partidos_public');
  h = await socio.req('GET', '/partidos');
  ok(h.statusCode === 200 && h.text.includes('Partidos abiertos'), 'puerta on: socio ve la lista');
  ok(h.text.includes('Cambiar de socio') && h.text.includes('<details'), 'lista HTTP: cambiar de socio + Mis partidos oculto');
  // detalle bloqueado: M03 no puede abrir el partido de M01 (M01 la bloqueó)
  const socio3 = makeClient();
  await socio3.req('POST', '/reservar/entrar', { member_no: 'M03', pin: '3333', next: '/reservar/mis' });
  h = await socio3.req('GET', '/partidos/' + p2.share_code);
  ok(h.statusCode === 302 && h.location === '/partidos', 'detalle HTTP: bloqueado → a la lista');
  // cambiar de socio: entrar estando dentro ya no rebota
  h = await socio.req('GET', '/reservar/entrar?next=/partidos');
  ok(h.statusCode === 200 && h.text.includes('Sesión actual'), 'entrar estando dentro: muestra el formulario con aviso');
  h = await socio.req('POST', '/reservar/entrar', { member_no: 'M04', pin: '4444', next: '/partidos' });
  ok(h.statusCode === 302 && h.location === '/partidos', 'cambiar de socio: entrar con otro código');
  h = await socio.req('GET', '/partidos');
  ok(h.text.includes('<strong>Dani Gil</strong> (M04)'), 'cambiar de socio: ya es Dani');
  h = await socio.req('GET', '/reservar/salir?next=/partidos');
  ok(h.statusCode === 302 && h.location === '/reservar/entrar?next=%2Fpartidos', 'salir con next: va al login con vuelta a partidos');
  // volver a entrar como M02 para seguir
  await socio.req('POST', '/reservar/entrar', { member_no: 'M02', pin: '2222', next: '/reservar/mis' });
  // crear partido abierto como socio (M02, libre ese día DAT)
  h = await socio.req('POST', '/partidos/nuevo', { date: DAT, start: '19:00', duration_min: '75', court_name: 'Pista 1' });
  ok(h.statusCode === 302 && /^\/partidos\/[A-Z0-9]{6}$/.test(h.location), 'crear: redirige al detalle por código');
  ok(bookingsCount() === nb1, 'crear HTTP: sigue sin crear reservas');
  const code = h.location.split('/')[2];
  h = await socio.req('GET', '/partidos/' + code);
  ok(h.statusCode === 200 && h.text.includes('Copiar enlace') && h.text.includes('wa.me'), 'detalle HTTP: compartir + WhatsApp');
  // unirse y salirse por el enlace
  const socio2 = makeClient();
  await socio2.req('POST', '/reservar/entrar', { member_no: 'M04', pin: '4444', next: '/reservar/mis' });
  const pid = P.getPartido(code).id;
  h = await socio2.req('POST', '/partidos/' + pid + '/unirse', {});
  ok(h.statusCode === 302 && h.location.startsWith('/partidos/'), 'unirse por enlace');
  ok(P.getPartido(pid).players.length === 2, 'unirse: 2 jugadores');
  h = await socio2.req('POST', '/partidos/' + pid + '/salir', {});
  ok(h.statusCode === 302 && h.location.startsWith('/partidos?'), 'salir: vuelve a la lista');
  ok(P.getPartido(pid).players.length === 1, 'salir: vuelve a 1 jugador');
  srv.kill();
  console.log(fail === 0 ? `OK run42: ${pass} pruebas` : `FALLOS run42: ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FALLO:', e.message); srv.kill(); process.exit(1); });
