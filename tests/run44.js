// Recepción: Reservas fuera (enlace + acceso bloqueado) y Eventos con control
// de cobros y observaciones. HTTP + sqlite directo contra una temporada temporal.
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const PORT = 3494;
const dir = path.join(process.env.HOME, 'workspace', 'liga-padel');
const DATA = '/tmp/test-data44';
const META = path.join(DATA, 'meta.db');
const env = { ...process.env, PORT: String(PORT), SESSION_SECRET: 't', DATA_DIR: DATA };
fs.rmSync(DATA, { recursive: true, force: true });

let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.log('FALLO:', n)); };

function makeClient() {
  let cookie = '';
  const req = (m, p, d, extra) => new Promise((res, rej) => {
    let b = null; const h = { ...(extra || {}) };
    if (d) {
      const u = new URLSearchParams();
      for (const k in d) [].concat(d[k]).forEach(v => u.append(k, v));
      b = u.toString(); h['Content-Type'] = 'application/x-www-form-urlencoded';
    }
    if (cookie) h['Cookie'] = cookie;
    const r = http.request({ port: PORT, path: p, method: m, headers: h }, (rs) => {
      let t = ''; rs.on('data', c => t += c); rs.on('end', () => {
        const sc = rs.headers['set-cookie']; if (sc && sc.length) cookie = sc.map(c => c.split(';')[0]).join('; ');
        res({ statusCode: rs.statusCode, location: rs.headers.location || '', text: t });
      });
    });
    r.on('error', rej); if (b) r.write(b); r.end();
  });
  return { req };
}
const { DatabaseSync } = require('node:sqlite');
const mdb = (sql, ...p) => { const d = new DatabaseSync(META); try { return d.prepare(sql).all(...p); } finally { d.close(); } };
const mrun = (sql, ...p) => { const d = new DatabaseSync(META); try { return d.prepare(sql).run(...p); } finally { d.close(); } };

const srv = spawn('node', ['src/index.js'], { cwd: dir, env, stdio: 'ignore' });
(async () => {
  await new Promise(r => setTimeout(r, 4000));
  const admin = makeClient(), rec = makeClient();
  await admin.req('POST', '/admin/setup', { password: 'admin12345' });
  await admin.req('GET', '/admin');
  // Contraseña de recepción
  const bcrypt = require(path.join(dir, 'node_modules/bcryptjs'));
  mrun("INSERT INTO meta_settings(key, value) VALUES('reception_password_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    bcrypt.hashSync('rec123', 10));
  const login = await rec.req('POST', '/recepcion/login', { password: 'rec123' });
  ok(login.statusCode === 302 && login.location === '/recepcion', 'login de recepción OK');

  // --- eventos: 2 activos (1-dic en juego, 5-dic abierta), 1 finalizado, 1 oculto ---
  const evCerca = mrun("INSERT INTO events(slug, name, description, event_date, event_time, format, price_cents, price_nonmember_cents, max_players, inscription_mode, status) VALUES('americana-cerca', 'Americana Cerca', '', '2026-12-01', '19:00', 'americana', 1000, 1500, 0, 'individual', 'en_juego')").lastInsertRowid;
  const ev1 = mrun("INSERT INTO events(slug, name, description, event_date, event_time, format, price_cents, price_nonmember_cents, max_players, inscription_mode, status) VALUES('americana-test', 'Americana Test', '', '2026-12-05', '19:00', 'americana', 1000, 1500, 0, 'individual', 'abierta')").lastInsertRowid;
  const evFin = mrun("INSERT INTO events(slug, name, description, event_date, event_time, format, price_cents, price_nonmember_cents, max_players, inscription_mode, status) VALUES('quedada-vieja', 'Quedada Vieja', '', '2026-11-01', '11:00', 'quedada', 500, NULL, 0, 'individual', 'finalizada')").lastInsertRowid;
  const evOculto = mrun("INSERT INTO events(slug, name, description, event_date, event_time, format, price_cents, price_nonmember_cents, max_players, inscription_mode, status) VALUES('evento-oculto', 'Evento Oculto', '', '2026-12-10', '19:00', 'americana', 1000, NULL, 0, 'individual', 'oculta')").lastInsertRowid;
  const i1 = mrun("INSERT INTO event_inscriptions(event_id, member_no, name, phone, level, paid, pair_key, price_cents, is_member) VALUES(?, '000123', 'Ana Socia', '600000001', 3.0, 1, '', 1000, 1)", ev1).lastInsertRowid;
  const i2 = mrun("INSERT INTO event_inscriptions(event_id, member_no, name, phone, level, paid, pair_key, price_cents, is_member) VALUES(?, 'NV-600000002', 'Bea No Socia', '600000002', 2.5, 0, '', 1500, 0)", ev1).lastInsertRowid;
  const insc = (id) => mdb('SELECT * FROM event_inscriptions WHERE id = ?', id)[0];

  // --- 1. Reservas fuera de Recepción ---
  const home = (await rec.req('GET', '/recepcion')).text;
  ok(home.includes('href="/recepcion/eventos"'), 'recepción: enlace a Eventos en el menú');
  ok(!home.includes('href="/recepcion/reservas"'), 'recepción: sin enlace a Reservas');
  let r = await rec.req('GET', '/recepcion/reservas');
  ok(r.statusCode === 302 && r.location === '/recepcion', 'recepción: /reservas redirige a Recepción');
  r = await rec.req('GET', '/recepcion/reservas/parrilla');
  ok(r.statusCode === 302 && r.location === '/recepcion', 'recepción: parrilla de reservas bloqueada');
  r = await rec.req('POST', '/recepcion/reservas/nueva', { date: '2026-12-05' });
  ok(r.statusCode === 302 && r.location === '/recepcion', 'recepción: crear reserva bloqueado');

  // --- 2. lista de eventos: activos por fecha cercana, finalizados al final, ocultos fuera ---
  const list = (await rec.req('GET', '/recepcion/eventos')).text;
  ok(list.indexOf('Americana Cerca') < list.indexOf('Americana Test'), 'eventos: el más cercano primero');
  ok(list.indexOf('Americana Test') < list.indexOf('Quedada Vieja'), 'eventos: finalizados al final');
  ok(list.includes('Finalizados') && list.includes('Finalizado'), 'eventos: finalizados marcados');
  ok(!list.includes('Evento Oculto'), 'eventos: los ocultos no aparecen');
  ok(list.includes('Cobrado:') && list.includes('10,00 €') && list.includes('15,00 €'), 'eventos: totales por evento en la lista');
  r = await rec.req('GET', '/recepcion/eventos/' + evOculto);
  ok(r.statusCode === 302 && r.location === '/recepcion/eventos', 'eventos: detalle de oculto redirige a la lista');

  // --- 3. detalle: cobro, tipo socio/no socio y observación ---
  let det = (await rec.req('GET', '/recepcion/eventos/' + ev1)).text;
  ok(det.includes('Ana Socia') && det.includes('Bea No Socia'), 'detalle: inscritos visibles');
  ok(det.includes('● cobrado') && det.includes('○ pdte.'), 'detalle: estado de cobro por inscrito');
  ok(det.includes('Socio') && det.includes('No socio'), 'detalle: tipo socio/no socio visible');
  ok(det.includes('maxlength="140"') && det.includes('name="notes"'), 'detalle: campo de observación con límite de 140');
  ok(!det.includes('Eliminar') && !det.includes('Editar evento') && !det.includes('Baja'), 'detalle: recepción no puede borrar ni editar');
  ok(det.includes('Cobrado: <strong>10,00 €</strong>') && det.includes('Pendiente: <strong>15,00 €</strong>'), 'detalle: totales cobrado/pendiente');

  // --- 4. marcar pagado ---
  await rec.req('POST', `/recepcion/eventos/${ev1}/inscripcion/${i2}/pagado`, { paid: '1' });
  ok(insc(i2).paid === 1, 'cobro: Bea marcada como pagada');
  det = (await rec.req('GET', '/recepcion/eventos/' + ev1)).text;
  ok(det.includes('Pendiente: <strong>0,00 €</strong>'), 'cobro: pendiente a cero tras cobrar');
  await rec.req('POST', `/recepcion/eventos/${ev1}/inscripcion/${i2}/pagado`, { paid: '0' });
  ok(insc(i2).paid === 0, 'cobro: se puede desmarcar');

  // --- 5. corregir tipo socio/no socio (recalcula el precio) ---
  await rec.req('POST', `/recepcion/eventos/${ev1}/inscripcion/${i2}/tipo`, { member: '1' });
  let row = insc(i2);
  ok(row.is_member === 1 && row.price_cents === 1000, 'tipo: Bea pasa a socia a 10,00 €');
  await rec.req('POST', `/recepcion/eventos/${ev1}/inscripcion/${i2}/tipo`, { member: '0' });
  row = insc(i2);
  ok(row.is_member === 0 && row.price_cents === 1500, 'tipo: Bea vuelve a no socia a 15,00 €');

  // --- 6. observación corta (se recorta a 140) y visible en el admin ---
  const long = 'x'.repeat(200);
  await rec.req('POST', `/recepcion/eventos/${ev1}/inscripcion/${i1}/notas`, { notes: long });
  row = insc(i1);
  ok(row.notes.length === 140, 'notas: se guarda recortada a 140 caracteres');
  det = (await rec.req('GET', '/recepcion/eventos/' + ev1)).text;
  ok(det.includes('x'.repeat(140)), 'notas: la observación se ve en recepción');
  const detAdmin = (await admin.req('GET', '/admin/eventos/' + ev1)).text;
  ok(detAdmin.includes('x'.repeat(140)), 'notas: el admin también la ve en su detalle');
  await rec.req('POST', `/recepcion/eventos/${ev1}/inscripcion/${i1}/notas`, { notes: 'Paga en efectivo en caja' });
  ok(insc(i1).notes === 'Paga en efectivo en caja', 'notas: se puede corregir');

  // --- 7. recepción no entra al admin ---
  r = await rec.req('GET', '/admin/eventos');
  ok(r.statusCode === 302 && r.location === '/admin/login', 'recepción: sin acceso al admin');

  console.log(`\nrun44: ${pass} OK, ${fail} FALLOS`);
  srv.kill(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); srv.kill(); process.exit(1); });
