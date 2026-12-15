// Pruebas Equipación Equipos Federados KNB (igual que en la Academia):
// tallas en la ficha, prendas por jugador, tandas «Pedido N», estados
// pendiente → en producción → listo → entregado, resumen de tallas y
// acceso de recepción y admin. Servidor contra una copia en /tmp.
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const PORT = 3468;
const DATA = '/tmp/test-kit48/data';
const META = path.join(DATA, 'meta.db');
const dir = path.join(process.env.HOME, 'workspace', 'liga-padel');
const env = { ...process.env, PORT: String(PORT), SESSION_SECRET: 't', DATA_DIR: DATA };
fs.rmSync(DATA, { recursive: true, force: true });

let pass = 0, fail = 0;
const ok = (cond, name) => { cond ? pass++ : (fail++, console.log('FALLO:', name)); };

function makeClient() {
  let cookie = '';
  const req = (method, pth, data) => new Promise((resolve, reject) => {
    const body = data ? (typeof data === 'string' ? data : new URLSearchParams(data).toString()) : null;
    const r = http.request({ port: PORT, path: pth, method,
      headers: { ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } : {}),
        ...(cookie ? { Cookie: cookie } : {}) } }, (res) => {
      let t = ''; res.on('data', c => t += c); res.on('end', () => {
        const sc = res.headers['set-cookie'];
        if (sc && sc.length) cookie = sc.map(c => c.split(';')[0]).join('; ');
        resolve({ statusCode: res.statusCode, location: res.headers.location || '', text: t });
      });
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
  return { req };
}
const mdb = (sql, ...p) => {
  const d = new DatabaseSync(META);
  try { return d.prepare(sql).all(...p); } finally { d.close(); }
};
const mrun = (sql, ...p) => {
  const d = new DatabaseSync(META);
  try { return d.prepare(sql).run(...p); } finally { d.close(); }
};

const srv = spawn('node', ['src/index.js'], { cwd: dir, env, stdio: 'ignore' });
srv.on('error', e => { console.log('FALLO: no arranca', e.message); process.exit(1); });

(async () => {
  await new Promise(r => setTimeout(r, 1500));
  const admin = makeClient(), recep = makeClient(), pub = makeClient();

  mrun(`INSERT INTO club_members(member_no, name, phone, phone_norm, email, active)
        VALUES('100', 'Ana García', '600111222', '600111222', 'ana@example.com', 1)`);
  mrun(`INSERT INTO club_members(member_no, name, phone, phone_norm, email, active)
        VALUES('200', 'Bruno Díaz', '600333444', '600333444', 'bruno@example.com', 1)`);
  const femA = mdb("SELECT id FROM teams WHERE slug = 'femenino-a'")[0].id;
  const vetA = mdb("SELECT id FROM teams WHERE slug = 'veteranos-a'")[0].id;

  let r = await pub.req('POST', '/equipos/inscripcion', { name: 'Ana García', member_no: '100', phone: '600111222',
    email: 'ana@example.com', modality: 'absoluto', team_id: String(femA), level: '4', consent: '1' });
  ok(r.location.includes('ok=1'), 'Ana inscrita');
  r = await pub.req('POST', '/equipos/inscripcion', { name: 'Bruno Díaz', member_no: '200', phone: '600333444',
    email: 'bruno@example.com', modality: 'veteranos', team_id: String(vetA), level: '5', consent: '1' });
  ok(r.location.includes('ok=1'), 'Bruno inscrito');
  const anaId = mdb("SELECT id FROM team_registrations WHERE member_no = '100'")[0].id;
  const brunoId = mdb("SELECT id FROM team_registrations WHERE member_no = '200'")[0].id;

  // Acceso: sin sesión no se entra; recepción y admin sí.
  r = await pub.req('GET', '/recepcion/equipos/equipacion');
  ok(r.statusCode === 302 && r.location.includes('/recepcion/login'), 'equipación recepción exige login');
  r = await pub.req('GET', '/admin/equipos/equipacion');
  ok(r.statusCode === 302 && r.location.includes('/admin/'), 'equipación admin exige login');
  await admin.req('POST', '/admin/setup', { password: 'admin12345' });
  await admin.req('POST', '/admin/ajustes/recepcion-password', { password: 'recep123' });
  r = await recep.req('POST', '/recepcion/login', { password: 'recep123' });
  ok(r.statusCode === 302, 'login recepción');
  const base = '/recepcion/equipos/equipacion';
  r = await recep.req('GET', base + '?tab=anadir');
  ok(r.statusCode === 200 && r.text.includes('Ana García') && r.text.includes('sin talla'), 'añadir lista jugadores sin talla');

  // Sin talla no se puede añadir prenda.
  r = await recep.req('POST', base + '/anadir', { registration_id: String(anaId), garment: 'camiseta' });
  ok(r.location.includes('error='), 'añadir sin talla da error');
  ok(mdb('SELECT COUNT(*) c FROM team_kit_items')[0].c === 0, 'sin talla no crea prenda');

  // Tallas en la ficha + añadir prendas.
  r = await recep.req('POST', `${base}/tallas/${anaId}`, { shirt_size: 'M', pants_size: 'falda-M', hoodie_size: 'L' });
  ok(!r.location.includes('error='), 'guardar tallas de Ana');
  r = await recep.req('POST', `${base}/tallas/${anaId}`, { shirt_size: 'XXS', pants_size: '', hoodie_size: '' });
  ok(r.location.includes('error='), 'talla no válida da error');
  await recep.req('POST', base + '/anadir', { registration_id: String(anaId), garment: 'camiseta' });
  r = await recep.req('POST', base + '/anadir', { registration_id: String(anaId), garment: 'camiseta' });
  ok(r.location.includes('error='), 'segunda camiseta abierta da error');
  await recep.req('POST', base + '/anadir', { registration_id: String(anaId), garment: 'pantalon' });
  await recep.req('POST', `${base}/tallas/${brunoId}`, { shirt_size: 'M', pants_size: '', hoodie_size: '' });
  await recep.req('POST', base + '/anadir', { registration_id: String(brunoId), garment: 'camiseta' });
  ok(mdb("SELECT COUNT(*) c FROM team_kit_items WHERE status = 'pendiente'")[0].c === 3, '3 prendas pendientes');

  // Resumen de tallas en pendientes.
  r = await recep.req('GET', base + '?tab=pendientes');
  ok(r.text.includes('Camiseta: M ×2') && r.text.includes('Pantalón: falda-M ×1'), 'resumen de tallas pendientes');

  // Enviar tanda con 2 de las 3 prendas.
  const anaCam = mdb("SELECT id FROM team_kit_items WHERE registration_id = ? AND garment = 'camiseta'", anaId)[0].id;
  const anaPan = mdb("SELECT id FROM team_kit_items WHERE registration_id = ? AND garment = 'pantalon'", anaId)[0].id;
  const bruCam = mdb("SELECT id FROM team_kit_items WHERE registration_id = ? AND garment = 'camiseta'", brunoId)[0].id;
  r = await recep.req('POST', base + '/enviar', `itemId=${anaCam}&itemId=${bruCam}`);
  ok(r.location.includes('tab=en_produccion') && !r.location.includes('error='), 'enviar tanda redirige a en producción');
  ok(mdb("SELECT COUNT(*) c FROM team_kit_items WHERE status = 'en_produccion'")[0].c === 2, 'tanda enviada: 2 en producción');
  ok(mdb("SELECT COUNT(*) c FROM team_kit_items WHERE status = 'pendiente'")[0].c === 1, 'el pantalón sigue pendiente');
  const order = mdb('SELECT * FROM team_kit_orders')[0];
  ok(order && order.label.startsWith('Pedido 1 · '), 'pedido con etiqueta Pedido 1 · fecha');
  r = await recep.req('GET', base + '?tab=en_produccion');
  ok(r.text.includes('Pedido 1') && r.text.includes('Pedido recibido'), 'en producción agrupado por pedido');

  // De pendiente no se avanza de una en una; borrar solo pendientes.
  r = await recep.req('POST', `${base}/prenda/${anaPan}/avanzar`, { tab: 'pendientes' });
  ok(r.location.includes('error='), 'avanzar pendiente da error');
  r = await recep.req('POST', `${base}/prenda/${anaCam}/borrar`, {});
  ok(r.location.includes('error='), 'borrar en producción da error');
  r = await recep.req('POST', `${base}/prenda/${anaPan}/borrar`, {});
  ok(!r.location.includes('error=') && mdb('SELECT COUNT(*) c FROM team_kit_items WHERE id = ?', anaPan)[0].c === 0, 'borrar pendiente funciona');

  // Recibir pedido → listos; entregar; retroceder y volver a entregar.
  r = await recep.req('POST', `${base}/pedido/${order.id}/recibido`, {});
  ok(mdb("SELECT COUNT(*) c FROM team_kit_items WHERE status = 'listo'")[0].c === 2, 'pedido recibido: 2 listos');
  await recep.req('POST', `${base}/prenda/${anaCam}/avanzar`, { tab: 'listos' });
  ok(mdb('SELECT status FROM team_kit_items WHERE id = ?', anaCam)[0].status === 'entregado', 'camiseta de Ana entregada');
  await recep.req('POST', `${base}/prenda/${anaCam}/retroceder`, { tab: 'entregados' });
  ok(mdb('SELECT status FROM team_kit_items WHERE id = ?', anaCam)[0].status === 'listo', 'retroceder a listo');
  await recep.req('POST', `${base}/prenda/${anaCam}/avanzar`, { tab: 'listos' });
  ok(mdb('SELECT status FROM team_kit_items WHERE id = ?', anaCam)[0].status === 'entregado', 'entregada de nuevo');

  // Tras entregar se puede pedir otra; la talla del pedido queda congelada.
  r = await recep.req('GET', base + '?tab=anadir');
  ok(r.text.includes('ya entregada una'), 'añadir muestra prenda ya entregada');
  await recep.req('POST', `${base}/tallas/${anaId}`, { shirt_size: 'L', pants_size: 'falda-M', hoodie_size: 'L' });
  await recep.req('POST', base + '/anadir', { registration_id: String(anaId), garment: 'camiseta' });
  const nueva = mdb("SELECT * FROM team_kit_items WHERE registration_id = ? AND garment = 'camiseta' AND status = 'pendiente'", anaId)[0];
  ok(nueva && nueva.size === 'L', 'nueva camiseta con la talla actual');
  ok(mdb('SELECT size FROM team_kit_items WHERE id = ?', anaCam)[0].size === 'M', 'la entregada conserva su talla');

  // Admin también entra y ve los contadores.
  r = await admin.req('GET', '/admin/equipos/equipacion?tab=entregados');
  ok(r.statusCode === 200 && r.text.includes('Ana García'), 'admin ve entregados');
  r = await admin.req('GET', '/admin/equipos');
  ok(r.text.includes('/admin/equipos/equipacion'), 'lista admin enlaza a equipación');
  r = await recep.req('GET', '/recepcion/equipos');
  ok(r.text.includes('/recepcion/equipos/equipacion'), 'recepción enlaza a equipación');

  console.log(`\nrun48: ${pass} OK, ${fail} FALLOS`);
  srv.kill(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); srv.kill(); process.exit(1); });
