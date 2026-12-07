// Apartado de playoffs: el texto refleja la normativa (tamaños de Ajustes por
// categoría, o reparto automático si están vacíos). HTTP contra una temporada
// temporal.
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const PORT = 3496;
const dir = path.join(process.env.HOME, 'workspace', 'liga-padel');
const DATA = '/tmp/test-data46';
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
  srun("INSERT OR REPLACE INTO settings(key, value) VALUES('playoff_sizes_M', '16,8')");

  // --- 1. categoría con tamaños configurados ---
  const m = await req('/playoffs/M');
  ok(m.includes('Eliminatorias a partido único que deciden los campeones de la temporada.'), 'playoffs M: partido único según normativa');
  ok(m.includes('Playoff de 1ª (16 parejas), playoff de 2ª (8 parejas), por orden de ranking. Las parejas que no entren en los cuadros no juegan el playoff.'), 'playoffs M: tamaños de Ajustes');
  ok(!m.includes('se divide en categorías de 16 parejas'), 'playoffs M: fuera el texto fijo viejo');

  // --- 2. categoría sin tamaños: reparto automático con regla del resto ---
  const f = await req('/playoffs/F');
  ok(f.includes('Reparto automático: bloques de 16 parejas por orden de ranking; si el resto final tiene 8 o más parejas forma su propio cuadro, y si tiene menos esas parejas no juegan el playoff.'), 'playoffs F: reparto automático con resto');
  ok(!f.includes('se divide en categorías de 16 parejas'), 'playoffs F: fuera el texto fijo viejo');

  // --- 3. coherencia con la normativa ---
  const norm = await req('/normativa');
  ok(norm.includes('playoff de 1ª (16 parejas), playoff de 2ª (8 parejas)'), 'normativa: mismos tamaños para M');

  // --- 4. portada y hub: mismo texto por categoría, sin el fijo viejo ---
  const home = await req('/');
  ok(home.includes('Tras 3 rondas, los <strong>playoffs</strong> (eliminatorias a partido único) deciden los campeones de la temporada.'), 'portada: playoffs a partido único');
  ok(home.includes('<strong>Masculina:</strong>') && home.includes('playoff de 1ª (16 parejas), playoff de 2ª (8 parejas), por orden de ranking.'), 'portada: tamaños de M');
  ok(home.includes('<strong>Femenina:</strong>') && home.includes('reparto automático: bloques de 16 parejas por orden de ranking; si el resto final tiene 8 o más parejas forma su propio cuadro'), 'portada: reparto automático de F');
  ok(!home.includes('se divide en <strong>bloques de 16 parejas</strong>'), 'portada: fuera el texto fijo viejo');
  const hub = await req('/torneos');
  ok(hub.includes('playoff de 1ª (16 parejas), playoff de 2ª (8 parejas), por orden de ranking.'), 'hub: tamaños de M');
  ok(!hub.includes('se divide en <strong>bloques de 16 parejas</strong>'), 'hub: fuera el texto fijo viejo');

  console.log(`\nrun46: ${pass} OK, ${fail} FALLOS`);
  srv.kill(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); srv.kill(); process.exit(1); });
