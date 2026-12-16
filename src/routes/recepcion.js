// Recepción: acceso limitado a la verificación de nº de socio, al control de cobros
// (liga, equipos y eventos) y a las observaciones de eventos.
// No puede entrar a /admin ni a ninguna otra sección.
const express = require('express');
const bcrypt = require('bcryptjs');
const { db, getSetting, getReceptionHash } = require('../db');
const L = require('../lib/league');
const T = require('../lib/teams');
const E = require('../lib/events');

const router = express.Router();

function requireReception(req, res, next) {
  res.locals.section = 'recepcion';
  if (req.session.reception || req.session.admin) return next();
  if (req.path === '/login') return next();
  return res.redirect('/recepcion/login');
}
router.use(requireReception);

router.get('/login', (req, res) => {
  if (req.session.reception || req.session.admin) return res.redirect('/recepcion');
  const noPass = !getReceptionHash();
  res.renderPage('recepcion/login', {
    error: noPass ? 'Aún no hay contraseña de recepción: pídele a la organización que la configure en Ajustes.' : null,
    noPass,
  });
});
router.post('/login', (req, res) => {
  const hash = getReceptionHash();
  if (hash && bcrypt.compareSync(req.body.password || '', hash)) {
    req.session.reception = true;
    return res.redirect('/recepcion');
  }
  res.renderPage('recepcion/login', {
    error: hash ? 'Contraseña incorrecta.' : 'Aún no hay contraseña de recepción configurada.',
    noPass: !hash,
  });
});
router.post('/logout', (req, res) => {
  req.session.reception = null;
  res.redirect('/recepcion/login');
});

// Listado de jugadores pendientes de verificar (o ya verificados para revisar).
router.get('/', (req, res) => {
  const f = req.query.f === 'verificados' ? 'verificados' : 'pendientes';
  const q = (req.query.q || '').trim();
  const want = f === 'pendientes' ? 0 : 1;
  let sql = `SELECT pl.id, pl.name, pl.phone, pl.member_no, p.code, p.category, p.created_at
             FROM players pl JOIN pairs p ON pl.id = p.player1_id OR pl.id = p.player2_id
             WHERE p.status IN ('pending', 'active') AND COALESCE(pl.member_verified, 0) = ?`;
  const params = [want];
  if (q) { sql += ' AND (pl.name LIKE ? OR pl.member_no LIKE ?)'; params.push(`%${q}%`, `%${q}%`); }
  sql += ' ORDER BY p.created_at DESC';
  const rows = db.prepare(sql).all(...params);
  const pendingCount = db.prepare(
    `SELECT COUNT(*) c FROM players pl JOIN pairs p ON pl.id = p.player1_id OR pl.id = p.player2_id
     WHERE p.status IN ('pending', 'active') AND COALESCE(pl.member_verified, 0) = 0`).get().c;
  res.renderPage('recepcion/home', { rows, f, q, pendingCount });
});

router.post('/verificar', (req, res) => {
  const playerId = parseInt(req.body.player_id, 10);
  const v = req.body.verified === '1' ? 1 : 0;
  const okRow = db.prepare(
    `SELECT 1 FROM players pl JOIN pairs p ON pl.id = p.player1_id OR pl.id = p.player2_id
     WHERE pl.id = ? AND p.status IN ('pending', 'active')`).get(playerId);
  // La verificación es de la persona (su nº de socio): se propaga a todas
  // sus filas con el mismo número.
  if (okRow) L.setMemberVerified(db, playerId, v);
  const f = req.body.f === 'verificados' ? 'verificados' : 'pendientes';
  res.redirect('/recepcion?f=' + f + (req.body.q ? '&q=' + encodeURIComponent(req.body.q) : ''));
});

// ---- Cobros: una fila por persona con lo que debe pagar y el estado ----
router.get('/cobros', (req, res) => {
  const f = req.query.f === 'todos' ? 'todos' : 'pendientes';
  const q = (req.query.q || '').trim();
  const ql = q.toLowerCase();
  const rows = db.prepare(
    `SELECT pl.id, pl.name, pl.phone, pl.member_no, pl.member_verified, pl.paid, p.category, p.code
     FROM players pl JOIN pairs p ON pl.id = p.player1_id OR pl.id = p.player2_id
     WHERE p.status IN ('pending', 'active')`).all();
  const byPhone = new Map();
  for (const r of rows) {
    const ph = L.normPhone(r.phone);
    if (ph.length < 6) continue;
    if (!byPhone.has(ph)) byPhone.set(ph, { phone: r.phone, name: r.name, members: new Set(), cats: new Set(), paid: [], verified: [], codes: new Map() });
    const g = byPhone.get(ph);
    if (r.member_no && r.member_no.trim()) g.members.add(r.member_no.trim());
    g.cats.add(r.category);
    g.paid.push(r.paid);
    g.verified.push(r.member_verified);
    if (r.code) g.codes.set(r.code, r.category);
  }
  const eur = (v) => Number(v || 0).toFixed(2).replace('.', ',') + ' €';
  let people = [...byPhone.values()].map(g => {
    const cats = [...g.cats];
    return {
      phone: g.phone,
      name: g.name,
      members: [...g.members].join(', ') || '—',
      verified: g.verified.length > 0 && g.verified.every(v => v),
      cats: cats.map(c => L.catName(c)).join(' + '),
      codes: [...g.codes.entries()].map(([code, category]) => ({ code, cat: L.catName(category) })),
      expected: eur(L.priceForModalities(getSetting, cats.length)),
      paid: g.paid.length > 0 && g.paid.every(v => v),
    };
  });
  if (ql) people = people.filter(p => p.name.toLowerCase().includes(ql) || p.phone.includes(q));
  people.sort((a, b) => a.name.localeCompare(b.name, 'es'));
  const pendingCount = people.filter(p => !p.paid).length;
  if (f === 'pendientes') people = people.filter(p => !p.paid);
  res.renderPage('recepcion/cobros', { people, f, q, pendingCount });
});

router.post('/pago', (req, res) => {
  const paid = req.body.paid === '1' ? 1 : 0;
  // El pago es por persona: se aplica a todas sus parejas (mismo teléfono).
  const ids = L.personPlayerIds(db, req.body.phone || '');
  if (ids.length) {
    db.prepare(`UPDATE players SET paid = ? WHERE id IN (${ids.map(() => '?').join(',')})`).run(paid, ...ids);
  }
  const f = req.body.f === 'todos' ? 'todos' : 'pendientes';
  res.redirect('/recepcion/cobros?f=' + f + (req.body.q ? '&q=' + encodeURIComponent(req.body.q) : ''));
});

// ---- Equipos federados: marcar cuota pagada ----
// Solo control de cobros: recepción no asigna equipos ni cambia estados.
// La licencia no se controla (la tramita cada jugador en fcpadel.cat).
// La equipación sí la lleva recepción (tallas, prendas, tandas y entregas).
router.use('/equipos/equipacion', require('./teams-kit')('/recepcion/equipos/equipacion'));
router.get('/equipos', (req, res) => {
  const f = req.query.f === 'todos' ? 'todos' : 'pendientes';
  const q = (req.query.q || '').trim();
  let regs = T.listRegistrations({ f: 'todos', q });
  if (f === 'pendientes') regs = regs.filter(r => !r.fee_paid);
  res.renderPage('recepcion/equipos', {
    regs, f, q, counts: T.counts(), settings: T.getSettings(),
    statusName: T.statusName, eur: T.eur, feeModes: T.FEE_MODES,
  });
});
router.post('/equipos/:id/pago', (req, res) => {
  T.setFeePaid(req.params.id, req.body.paid === '1');
  const f = req.body.f === 'todos' ? 'todos' : 'pendientes';
  res.redirect('/recepcion/equipos?f=' + f + (req.body.q ? '&q=' + encodeURIComponent(req.body.q) : ''));
});
router.post('/equipos/:id/licencia', (req, res) => {
  T.setLicence(req.params.id, req.body.done === '1');
  const f = req.body.f === 'todos' ? 'todos' : 'pendientes';
  res.redirect('/recepcion/equipos?f=' + f + (req.body.q ? '&q=' + encodeURIComponent(req.body.q) : ''));
});

// ---- Eventos: solo control de cobros y observaciones ----
// Recepción no crea, edita ni elimina eventos, ni da de baja inscritos.
// Lista: primero los no finalizados (fecha más cercana), al final los
// finalizados; los ocultos no aparecen.
router.get('/eventos', (req, res) => {
  const { active, finished } = E.listEventsReception();
  const withTotals = (list) => list.map(ev => {
    const insc = E.listInscriptions(ev.id);
    const cobrado = insc.filter(r => r.paid).reduce((s, r) => s + E.inscPrice(ev, r).cents, 0);
    const pendiente = insc.filter(r => !r.paid).reduce((s, r) => s + E.inscPrice(ev, r).cents, 0);
    return { ...ev, inscritos: insc.length, cobrado, pendiente };
  });
  res.renderPage('recepcion/eventos', {
    active: withTotals(active), finished: withTotals(finished),
    statusName: E.statusName, eur: E.eur,
  });
});

router.get('/eventos/:id', (req, res) => {
  const ev = E.getEventById(req.params.id);
  if (!ev || ev.status === 'oculta') return res.redirect('/recepcion/eventos');
  const inscritos = E.inscriptionsWithPairs(ev.id).map(r => ({ ...r, priceInfo: E.inscPrice(ev, r) }));
  const cobrado = inscritos.filter(r => r.paid).reduce((s, r) => s + r.priceInfo.cents, 0);
  const pendiente = inscritos.filter(r => !r.paid).reduce((s, r) => s + r.priceInfo.cents, 0);
  res.renderPage('recepcion/evento', {
    ev, inscritos, cobrado, pendiente, left: E.spotsLeft(ev),
    modeName: E.modeName, statusName: E.statusName, eur: E.eur,
    hasDualPrice: E.hasDualPrice(ev), notesMax: E.NOTES_MAX,
  });
});

router.post('/eventos/:id/inscripcion/:iid/pagado', (req, res) => {
  E.setPaid(req.params.iid, req.body.paid !== '0');
  res.redirect('/recepcion/eventos/' + req.params.id);
});
router.post('/eventos/:id/inscripcion/:iid/tipo', (req, res) => {
  E.setInscriptionMemberType(req.params.id, req.params.iid, req.body.member === '1');
  res.redirect('/recepcion/eventos/' + req.params.id);
});
router.post('/eventos/:id/inscripcion/:iid/notas', (req, res) => {
  E.setNotes(req.params.iid, req.body.notes || '');
  res.redirect('/recepcion/eventos/' + req.params.id);
});

module.exports = router;
