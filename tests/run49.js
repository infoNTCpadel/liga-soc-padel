// Eventos: PDF del orden de juego (subida en admin, botón de descarga en la
// ficha pública, quitar, validación). HTTP + sqlite contra temporada temporal.
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const PORT = 3499;
const dir = path.join(process.env.HOME, 'workspace', 'liga-padel');
const DATA = '/tmp/test-data49';
const META = path.join(DATA, 'meta.db');
const env = { ...process.env, PORT: String(PORT), SESSION_SECRET: 't', DATA_DIR: DATA };
fs.rmSync(DATA, { recursive: true, force: true });

let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.log('FALLO:', n)); };

function makeClient() {
  let cookie = '';
  const req = (m, p, body, headers) => new Promise((res, rej) => {
    const h = { ...(headers || {}) };
    let b = null;
    if (body && Buffer.isBuffer(body)) { b = body; }
    else if (body) {
      const u = new URLSearchParams();
      for (const k in body) [].concat(body[k]).forEach(v => u.append(k, v));
      b = u.toString(); h['Content-Type'] = 'application/x-www-form-urlencoded';
    }
    if (cookie) h['Cookie'] = cookie;
    const r = http.request({ port: PORT, path: p, method: m, headers: h }, (rs) => {
      const chunks = [];
      rs.on('data', c => chunks.push(c));
      rs.on('end', () => {
        const sc = rs.headers['set-cookie']; if (sc && sc.length) cookie = sc.map(c => c.split(';')[0]).join('; ');
        const buf = Buffer.concat(chunks);
        res({ statusCode: rs.statusCode, location: rs.headers.location || '', headers: rs.headers, buf, text: buf.toString('utf8') });
      });
    });
    r.on('error', rej); if (b) r.write(b); r.end();
  });
  return { req };
}
function multipart(file) {
  const boundary = '----testboundarypdf';
  const parts = [
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\nContent-Type: ${file.type}\r\n\r\n`),
    file.data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ];
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}
const fakePdf = (size) => {
  const b = Buffer.alloc(size, 0x41);
  b.write('%PDF-1.4', 0, 'latin1');
  return b;
};
const { DatabaseSync } = require('node:sqlite');
const mrun = (sql, ...p) => { const d = new DatabaseSync(META); try { return d.prepare(sql).run(...p); } finally { d.close(); } };
const mget = (sql, ...p) => { const d = new DatabaseSync(META); try { return d.prepare(sql).get(...p); } finally { d.close(); } };

const srv = spawn('node', ['src/index.js'], { cwd: dir, env, stdio: 'ignore' });
(async () => {
  await new Promise(r => setTimeout(r, 4000));
  const admin = makeClient(), pub = makeClient();
  await admin.req('POST', '/admin/setup', { password: 'admin12345' });
  const evId = Number(mrun("INSERT INTO events(slug, name, description, event_date, event_time, format, price_cents, price_nonmember_cents, max_players, inscription_mode, status) VALUES('panera-test', 'Panera Test', '', '2026-12-20', '09:00', 'americana', 1000, 1500, 0, 'pairs', 'abierta')").lastInsertRowid);

  // --- 1. sin PDF: sin botón y 404 ---
  let ficha = (await pub.req('GET', '/eventos/panera-test')).text;
  ok(!ficha.includes('Orden de juego (PDF)'), 'ficha sin PDF: sin botón');
  ok((await pub.req('GET', '/eventos/panera-test/pdf')).statusCode === 404, 'sin PDF: la descarga da 404');

  // --- 2. subir PDF desde el admin ---
  let mp = multipart({ field: 'pdf', filename: 'Orden de juego.pdf', type: 'application/pdf', data: fakePdf(50000) });
  let r = await admin.req('POST', `/admin/eventos/${evId}/pdf`, mp.body, { 'Content-Type': mp.contentType });
  ok(r.statusCode === 302 && !r.location.includes('error'), 'admin: PDF subido sin error');
  let ev = mget('SELECT pdf_file, pdf_name FROM events WHERE id = ?', evId);
  ok(ev.pdf_file.endsWith('.pdf') && ev.pdf_name === 'Orden de juego.pdf', 'BD: pdf_file y nombre original guardados');

  // --- 3. botón visible y descarga pública ---
  ficha = (await pub.req('GET', '/eventos/panera-test')).text;
  ok(ficha.includes('📄 Orden de juego (PDF)') && ficha.includes(`/eventos/panera-test/pdf?v=${ev.pdf_file}`), 'ficha: botón de descarga visible');
  const dl = await pub.req('GET', '/eventos/panera-test/pdf');
  ok(dl.statusCode === 200 && dl.headers['content-type'] === 'application/pdf', 'descarga: 200 y application/pdf');
  ok(dl.buf.subarray(0, 4).toString('latin1') === '%PDF' && dl.buf.length === 50000, 'descarga: bytes del PDF');
  ok(String(dl.headers['content-disposition']).includes('Orden de juego.pdf'), 'descarga: nombre original en la cabecera');

  // --- 4. validación: no-PDF y demasiado grande ---
  mp = multipart({ field: 'pdf', filename: 'falso.pdf', type: 'application/pdf', data: Buffer.from('esto no es un pdf') });
  r = await admin.req('POST', `/admin/eventos/${evId}/pdf`, mp.body, { 'Content-Type': mp.contentType });
  ok(r.location.includes('error='), 'admin: un no-PDF se rechaza');
  mp = multipart({ field: 'pdf', filename: 'grande.pdf', type: 'application/pdf', data: fakePdf(5 * 1024 * 1024 + 1) });
  r = await admin.req('POST', `/admin/eventos/${evId}/pdf`, mp.body, { 'Content-Type': mp.contentType });
  ok(r.location.includes('error='), 'admin: un PDF de más de 5 MB se rechaza');
  ok(mget('SELECT pdf_file FROM events WHERE id = ?', evId).pdf_file === ev.pdf_file, 'admin: el PDF bueno no se toca con los fallos');

  // --- 5. sustituir: nombre versionado y un solo archivo en disco ---
  const oldFile = ev.pdf_file;
  mp = multipart({ field: 'pdf', filename: 'Orden v2.pdf', type: 'application/pdf', data: fakePdf(60000) });
  r = await admin.req('POST', `/admin/eventos/${evId}/pdf`, mp.body, { 'Content-Type': mp.contentType });
  ev = mget('SELECT pdf_file, pdf_name FROM events WHERE id = ?', evId);
  ok(ev.pdf_file !== oldFile && ev.pdf_name === 'Orden v2.pdf', 'admin: sustituir cambia el archivo');
  const files = fs.readdirSync(path.join(DATA, 'event-pdfs')).filter(f => f.startsWith(evId + '-'));
  ok(files.length === 1 && files[0] === ev.pdf_file, 'disco: solo queda la versión actual');

  // --- 6. quitar: fuera botón y 404 ---
  r = await admin.req('POST', `/admin/eventos/${evId}/pdf/quitar`, {});
  ok(r.statusCode === 302, 'admin: quitar PDF');
  ficha = (await pub.req('GET', '/eventos/panera-test')).text;
  ok(!ficha.includes('Orden de juego (PDF)'), 'ficha tras quitar: sin botón');
  ok((await pub.req('GET', '/eventos/panera-test/pdf')).statusCode === 404, 'tras quitar: la descarga da 404');

  // --- 7. evento oculto con PDF: no se sirve ---
  mp = multipart({ field: 'pdf', filename: 'Orden.pdf', type: 'application/pdf', data: fakePdf(10000) });
  await admin.req('POST', `/admin/eventos/${evId}/pdf`, mp.body, { 'Content-Type': mp.contentType });
  mrun("UPDATE events SET status = 'oculta' WHERE id = ?", evId);
  ok((await pub.req('GET', '/eventos/panera-test/pdf')).statusCode === 404, 'evento oculto: el PDF no se sirve');

  console.log(`\nrun49: ${pass} OK, ${fail} FALLOS`);
  srv.kill(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); srv.kill(); process.exit(1); });
