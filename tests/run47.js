// Hub /torneos: tarjetas uniformes sin descripción, fila de estado (ronda /
// torneo / evento abierto), píldora de inscripción (verde clarito abierta,
// rojo clarito cerrada) y botones al final alineados. HTTP contra temporada
// temporal.
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const PORT = 3497;
const dir = path.join(process.env.HOME, 'workspace', 'liga-padel');
const DATA = '/tmp/test-data47';
const env = { ...process.env, PORT: String(PORT), SESSION_SECRET: 't', DATA_DIR: DATA };
fs.rmSync(DATA, { recursive: true, force: true });

let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.log('FALLO:', n)); };

const req = (p) => new Promise((res, rej) => {
  http.get({ port: PORT, path: p }, (rs) => {
    let t = ''; rs.on('data', c => t += c); rs.on('end', () => res(t));
  }).on('error', rej);
});
const { DatabaseSync } = require('node:sqlite');
let SEASON;
const srun = (sql, ...p) => { const d = new DatabaseSync(SEASON); try { return d.prepare(sql).run(...p); } finally { d.close(); } };
const META = path.join(DATA, 'meta.db');
const MID = path.join(DATA, 'midday.db');
const mrun = (sql, ...p) => { const d = new DatabaseSync(META); try { return d.prepare(sql).run(...p); } finally { d.close(); } };
const drun = (sql, ...p) => { const d = new DatabaseSync(MID); try { return d.prepare(sql).run(...p); } finally { d.close(); } };
const dget = (sql, ...p) => { const d = new DatabaseSync(MID); try { return d.prepare(sql).get(...p); } finally { d.close(); } };

const srv = spawn('node', ['src/index.js'], { cwd: dir, env, stdio: 'ignore' });
(async () => {
  await new Promise(r => setTimeout(r, 4000));
  await new Promise((res, rej) => {
    const b = 'password=admin12345';
    const r = http.request({ port: PORT, path: '/admin/setup', method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': b.length } },
      rs => { rs.resume(); rs.on('end', res); });
    r.on('error', rej); r.end(b);
  });
  SEASON = path.join(DATA, fs.readdirSync(DATA).find(f => /^season-\d+\.db$/.test(f)));
  // Liga: R3 en curso, inscripción cerrada.
  srun("INSERT OR REPLACE INTO settings(key, value) VALUES('phase_r3_label', 'Ronda 3 · Fase de Grupos')");
  srun("INSERT OR REPLACE INTO settings(key, value) VALUES('phase_r3_ini', '2026-12-07')");
  srun("INSERT OR REPLACE INTO settings(key, value) VALUES('phase_r3_fin', '2027-01-10')");
  srun("INSERT OR REPLACE INTO settings(key, value) VALUES('registration_closed', '1')");
  // Eventos: uno abierto y uno cerrado.
  mrun("INSERT INTO events(slug, name, description, event_date, event_time, format, price_cents, price_nonmember_cents, max_players, inscription_mode, status) VALUES('americana-test', 'Americana Test', '', '2026-12-19', '19:00', 'americana', 1000, 1500, 0, 'individual', 'abierta')");
  mrun("INSERT INTO events(slug, name, description, event_date, event_time, format, price_cents, price_nonmember_cents, max_players, inscription_mode, status) VALUES('cerrado-test', 'Cerrado Test', '', '2026-12-05', '19:00', 'americana', 1000, 1500, 0, 'individual', 'cerrada')");
  const tid = dget("SELECT id FROM midday_tournaments WHERE status != 'finished' ORDER BY id DESC LIMIT 1").id;

  let hub = await req('/torneos');

  // --- 1. sin descripciones ---
  ok(!hub.includes('Fase de grupos con ascensos y descensos'), 'hub: sin descripción de liga');
  ok(!hub.includes('Competición de mediodía por bombos'), 'hub: sin descripción de mediodía');
  ok(!hub.includes('Americanas, quedadas y torneos exprés'), 'hub: sin descripción de eventos');

  // --- 2. fila de estado: ronda / torneo / evento abierto ---
  ok(hub.includes('Ronda 3 · Fase de Grupos') && hub.includes('Quedan'), 'hub liga: ronda en curso con cuenta atrás');
  ok(hub.includes('Edición 1 · En inscripción'), 'hub mediodía: torneo y estado');
  ok(hub.includes('Americana Test · 19/12/2026'), 'hub eventos: evento abierto con fecha');

  // --- 3. píldora de inscripción (Mediodía nace cerrada por defecto) ---
  ok(hub.includes('<span class="pill-closed">Inscripción cerrada</span>'), 'hub liga: píldora roja cerrada');
  ok((hub.match(/pill-closed/g) || []).length === 2, 'hub: dos píldoras rojas (liga y mediodía)');
  ok((hub.match(/pill-open/g) || []).length === 1, 'hub: una píldora verde (eventos)');
  ok(hub.includes('<a class="pill-open" href="/eventos/americana-test">Inscripción abierta</a>'), 'hub eventos: píldora verde abierta al evento');

  // --- 4. botones al final, tras la píldora ---
  ok(hub.includes('Ver la liga →') && hub.includes('Ir a Mediodía →') && hub.includes('Ver eventos →'), 'hub: los tres botones');
  ok(hub.indexOf('hub-reg') < hub.indexOf('portal-cta'), 'hub: la píldora va antes del botón');

  // --- 5. cambios de estado se reflejan ---
  srun("INSERT OR REPLACE INTO settings(key, value) VALUES('registration_closed', '0')");
  drun("INSERT OR REPLACE INTO midday_settings(tournament_id, key, value) VALUES(?, 'inscription_open', '1')", tid);
  drun("INSERT OR REPLACE INTO midday_settings(tournament_id, key, value) VALUES(?, 'inscription_deadline', '2026-12-31')", tid);
  mrun("UPDATE events SET status = 'cerrada' WHERE slug = 'americana-test'");
  hub = await req('/torneos');
  ok(hub.includes('<a class="pill-open" href="/inscripcion">Inscripción abierta</a>'), 'hub liga: píldora verde al abrir inscripción');
  ok(hub.includes('<a class="pill-open" href="https://kanbe-mediodia.padelvalles.com">Inscripción abierta</a>'), 'hub mediodía: píldora verde al abrir inscripción');
  ok(hub.includes('Sin eventos con inscripción abierta'), 'hub eventos: sin evento abierto');
  ok(!hub.includes('/eventos/americana-test'), 'hub eventos: sin enlace al evento cerrado');

  console.log(`\nrun47: ${pass} OK, ${fail} FALLOS`);
  srv.kill(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); srv.kill(); process.exit(1); });
