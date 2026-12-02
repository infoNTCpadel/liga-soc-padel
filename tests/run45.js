// Eventos (modo jugadores): parejas inscritas en una sola línea en la ficha
// pública y orden de listas: abiertos primero, cerrados el más reciente arriba.
// El admin no cambia. HTTP + sqlite directo contra una temporada temporal.
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const PORT = 3495;
const dir = path.join(process.env.HOME, 'workspace', 'liga-padel');
const DATA = '/tmp/test-data45';
const META = path.join(DATA, 'meta.db');
const env = { ...process.env, PORT: String(PORT), SESSION_SECRET: 't', DATA_DIR: DATA };
fs.rmSync(DATA, { recursive: true, force: true });

let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.log('FALLO:', n)); };

function makeClient() {
  let cookie = '';
  const req = (m, p, d) => new Promise((res, rej) => {
    let b = null; const h = {};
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
const mrun = (sql, ...p) => { const d = new DatabaseSync(META); try { return d.prepare(sql).run(...p); } finally { d.close(); } };

const srv = spawn('node', ['src/index.js'], { cwd: dir, env, stdio: 'ignore' });
(async () => {
  await new Promise(r => setTimeout(r, 4000));
  const admin = makeClient(), pub = makeClient();
  await admin.req('POST', '/admin/setup', { password: 'admin12345' });
  await admin.req('GET', '/admin');

  // --- eventos: 2 abiertos, 1 en juego, 1 cerrado, 2 finalizados ---
  const ev = (slug, name, date, status, mode) => mrun(
    "INSERT INTO events(slug, name, description, event_date, event_time, format, price_cents, price_nonmember_cents, max_players, inscription_mode, status) VALUES(?, ?, '', ?, '19:00', 'americana', 1000, 1500, 0, ?, ?)",
    slug, name, date, mode || 'individual', status).lastInsertRowid;
  const evAbLejos = ev('abierta-lejos', 'Abierta Lejos', '2026-12-10', 'abierta');
  const evAbCerca = ev('abierta-cerca', 'Abierta Cerca', '2026-12-05', 'abierta', 'pairs');
  const evJuego = ev('en-juego', 'En Juego', '2026-12-01', 'en_juego');
  const evCerrada = ev('cerrada', 'Cerrada', '2026-12-08', 'cerrada');
  const evFinVieja = ev('fin-vieja', 'Fin Vieja', '2026-11-01', 'finalizada');
  const evFinNueva = ev('fin-nueva', 'Fin Nueva', '2026-11-20', 'finalizada');

  // --- inscritos en el evento abierto de parejas: 1 pareja + 1 solo ---
  mrun("INSERT INTO event_inscriptions(event_id, member_no, name, phone, level, paid, pair_key, price_cents, is_member) VALUES(?, '000123', 'Ana Socia', '600000001', 3.0, 1, 'pk1', 1000, 1)", evAbCerca);
  mrun("INSERT INTO event_inscriptions(event_id, member_no, name, phone, level, paid, pair_key, price_cents, is_member) VALUES(?, 'NV-600000002', 'Bea No Socia', '600000002', 2.5, 0, 'pk1', 1500, 0)", evAbCerca);
  mrun("INSERT INTO event_inscriptions(event_id, member_no, name, phone, level, paid, pair_key, price_cents, is_member) VALUES(?, '000456', 'Cris Sola', '600000003', 4.0, 0, '', 1000, 1)", evAbCerca);

  // --- 1. lista pública: abiertos primero (fecha cercana), cerrados el más reciente arriba ---
  const list = (await pub.req('GET', '/eventos')).text;
  ok(list.indexOf('Abierta Cerca') < list.indexOf('Abierta Lejos'), 'lista pública: abiertos por fecha cercana');
  ok(list.indexOf('Abierta Lejos') < list.indexOf('Cerrada'), 'lista pública: abiertos antes que cerrados');
  ok(list.indexOf('Cerrada') < list.indexOf('En Juego'), 'lista pública: cerrados el más reciente arriba');
  ok(list.indexOf('En Juego') < list.indexOf('Fin Nueva'), 'lista pública: finalizados después');
  ok(list.indexOf('Fin Nueva') < list.indexOf('Fin Vieja'), 'lista pública: anteriores el más reciente arriba');

  // --- 2. ficha pública: parejas en una sola línea, solo nombres ---
  const det = (await pub.req('GET', '/eventos/abierta-cerca')).text;
  ok(det.includes('Inscritos'), 'ficha: tarjeta de inscritos');
  ok(det.includes('Ana Socia / Bea No Socia'), 'ficha: la pareja en una sola línea');
  ok(det.includes('Cris Sola'), 'ficha: el inscrito solo en su línea');
  ok(det.split('Ana Socia').length - 1 === 1, 'ficha: cada inscrito aparece una sola vez');
  ok(!det.includes('600000001') && !det.includes('000123') && !det.includes('600000002'), 'ficha: sin teléfonos ni nº de socio');

  // --- 3. evento sin inscritos: sin tarjeta ---
  const detVacio = (await pub.req('GET', '/eventos/abierta-lejos')).text;
  ok(!detVacio.includes('<h3>Inscritos</h3>'), 'ficha: sin inscritos no sale la tarjeta');

  // --- 4. lista de recepción: mismo orden (la sesión admin vale) ---
  const listRec = (await admin.req('GET', '/recepcion/eventos')).text;
  ok(listRec.indexOf('Abierta Cerca') < listRec.indexOf('Abierta Lejos'), 'recepción: abiertos por fecha cercana');
  ok(listRec.indexOf('Abierta Lejos') < listRec.indexOf('Cerrada'), 'recepción: abiertos antes que cerrados');
  ok(listRec.indexOf('Cerrada') < listRec.indexOf('En Juego'), 'recepción: cerrados el más reciente arriba');
  ok(listRec.indexOf('Fin Nueva') < listRec.indexOf('Fin Vieja'), 'recepción: finalizados el más reciente arriba');

  // --- 5. admin: orden sin cambios (fecha descendente) ---
  const listAdmin = (await admin.req('GET', '/admin/eventos')).text;
  ok(listAdmin.indexOf('Abierta Lejos') < listAdmin.indexOf('Abierta Cerca'), 'admin: orden sin cambios (fecha descendente)');

  console.log(`\nrun45: ${pass} OK, ${fail} FALLOS`);
  srv.kill(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); srv.kill(); process.exit(1); });
