// Módulo de partidos abiertos — SIN vínculo con el módulo de reservas.
// Un partido es solo día, hora, duración, pista (etiqueta) y jugadores.
// EN PRUEBAS: mientras partidos_public sea '0', solo lo ve el admin.
// Cuando Mathius lo active en Admin → Reservas → Configuración, lo verán los socios.
const express = require('express');
const { db } = require('../db');
const P = require('../lib/partidos');
const Push = require('../lib/push');

const router = express.Router();
router.use((req, res, next) => {
  res.locals.section = 'public'; res.locals.sub = 'partidos';
  res.locals.partidosPublic = P.partidosPublic() || !!req.session.admin;
  next();
});

function activeCourts() {
  try {
    return db.prepare('SELECT id, name FROM courts WHERE active = 1 ORDER BY name').all();
  } catch (e) { return []; }
}
function validDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s || '') ? s : null;
}
function clampDate(s) {
  const today = P.todayStr(), max = P.addDays(today, P.DAYS_AHEAD);
  if (!s || s < today) return today;
  if (s > max) return max;
  return s;
}
function me(req) {
  const no = req.session.bookingMemberNo;
  return no ? P.getMember(no) : null;
}
function requireMember(req, res, next) {
  if (me(req)) return next();
  res.redirect('/reservar/entrar?next=' + encodeURIComponent(req.originalUrl));
}
// Puerta del módulo: público solo si está activado; en pruebas, solo admin.
function gatePartidos(req, res, next) {
  if (res.locals.partidosPublic) return next();
  res.redirect('/reservar');
}
function shareUrl(req, p) {
  return req.protocol + '://' + req.get('host') + '/partidos/' + p.share_code;
}

// ---- avisos push (PWA): suscripción del socio ----
router.get('/push/vapid-key', requireMember, (req, res) => {
  res.json({ publicKey: Push.getVapidPublicKey() });
});
router.get('/push/estado', requireMember, (req, res) => {
  const member = me(req);
  res.json({ subscribed: Push.hasSubscription(member.member_no), enabled: Push.pushEnabled() });
});
router.post('/push/suscribir', requireMember, (req, res) => {
  const member = me(req);
  const r = Push.subscribe(member.member_no, req.body);
  if (r.error) return res.status(400).json(r);
  res.json({ ok: true });
});
router.post('/push/desactivar', requireMember, (req, res) => {
  const member = me(req);
  Push.unsubscribe(member.member_no, req.body && req.body.endpoint);
  res.json({ ok: true });
});

// ---- lista de partidos abiertos ----
router.get('/', gatePartidos, (req, res) => {
  const member = me(req);
  const viewer = member ? { member_no: member.member_no, level: member.level } : null;
  const all = P.listPartidos(viewer);
  const dia = ['hoy', 'manana', 'semana', 'todos'].includes(req.query.dia) ? req.query.dia : 'semana';
  const today = P.todayStr();
  const in7 = P.addDays(today, 7);
  const list = all.filter(p => {
    if (dia === 'hoy') return p.date === today;
    if (dia === 'manana') return p.date === P.addDays(today, 1);
    if (dia === 'todos') return true;
    return p.date <= in7;
  });
  const mine = member ? P.myPartidos(member.member_no) : [];
  // Calendario: partidos agrupados por día, en orden.
  const days = [];
  for (const p of list) {
    let d = days.find(x => x.date === p.date);
    if (!d) { d = { date: p.date, fecha: p.fecha, weekday: p.weekday, matches: [] }; days.push(d); }
    d.matches.push(p);
  }
  res.renderPage('partidos/lista', {
    list, days, mine, dia, member,
    error: req.query.err || null, info: req.query.ok || null,
  });
});

// ---- crear un partido ----
router.get('/nuevo', gatePartidos, requireMember, (req, res) => {
  const member = me(req);
  const courts = activeCourts();
  const date = validDate(req.query.date) ? clampDate(req.query.date) : P.addDays(P.todayStr(), 1);
  res.renderPage('partidos/nuevo', {
    member, courts, date, durations: P.DURATIONS,
    error: req.query.err || null,
  });
});
router.post('/nuevo', gatePartidos, requireMember, (req, res) => {
  const member = me(req);
  const date = clampDate(validDate(req.body.date));
  const fail = (msg) => res.redirect('/partidos/nuevo?date=' + date + '&err=' + encodeURIComponent(msg));
  const start_min = P.strToMin(req.body.start);
  if (start_min === null) return fail('Hora no válida.');
  const duration_min = parseInt(req.body.duration_min, 10);
  const players = [1, 2, 3].map(i => ({
    name: (req.body['p' + i + '_name'] || '').trim(),
    member_no: (req.body['p' + i + '_member'] || '').trim(),
  }));
  const r = P.createPartido({
    date, start_min, duration_min,
    court_name: (req.body.court_name || '').trim() || 'A concretar',
    organizer_member_no: member.member_no, players,
  });
  if (r.error) return fail(r.error);
  Push.kick();
  res.redirect('/partidos/' + r.share_code);
});

// ---- buscador de socios (para añadir jugadores) ----
router.get('/socios/buscar', requireMember, (req, res) => {
  res.json(P.searchMembers(req.query.q || ''));
});

// ---- detalle del partido (por id o por código para compartir) ----
router.get('/:idOrCode', gatePartidos, (req, res) => {
  const member = me(req);
  const p = P.getPartido(req.params.idOrCode);
  if (!p || p.status === 'cancelled') return res.redirect('/partidos');
  // Lista negra mutua: el partido no existe para esa persona.
  if (member && P.isBlockedBetween(p.organizer_member_no, member.member_no))
    return res.redirect('/partidos');
  const viewer = member ? { member_no: member.member_no, level: member.level } : null;
  const mine = member && p.organizer_member_no === member.member_no;
  const already = member && p.players.some(x => x.member_no === member.member_no);
  const url = shareUrl(req, p);
  const waText = '🎾 Partido de pádel el ' + p.fecha + ' a las ' + p.start + ' en Kanbe'
    + (p.court_name !== 'A concretar' ? ' (' + p.court_name + ')' : '')
    + ' — quedan ' + p.spots + (p.spots === 1 ? ' plaza' : ' plazas') + ': ' + url;
  res.renderPage('partidos/detalle', {
    p, member, mine, already,
    levelOk: P.levelOk(p, viewer),
    shareUrl: url,
    waUrl: 'https://wa.me/?text=' + encodeURIComponent(waText),
    error: req.query.err || null, info: req.query.ok || null,
  });
});
router.post('/:id/unirse', gatePartidos, requireMember, (req, res) => {
  const member = me(req);
  const p = P.getPartido(req.params.id);
  if (!p) return res.redirect('/partidos');
  const r = P.joinPartido(p.id, member);
  if (r.error) return res.redirect('/partidos/' + p.share_code + '?err=' + encodeURIComponent(r.error));
  Push.onAccepted(p.id, member.member_no);
  Push.kick();
  res.redirect('/partidos/' + p.share_code + '?ok=' + encodeURIComponent('Te has apuntado al partido.'));
});
router.post('/:id/salir', gatePartidos, requireMember, (req, res) => {
  const member = me(req);
  const p = P.getPartido(req.params.id);
  if (!p) return res.redirect('/partidos');
  const r = P.leavePartido(p.id, member);
  if (r.error) return res.redirect('/partidos/' + p.share_code + '?err=' + encodeURIComponent(r.error));
  Push.kick();
  res.redirect('/partidos?ok=' + encodeURIComponent('Te has salido del partido.'));
});
router.post('/:id/anadir-jugador', gatePartidos, requireMember, (req, res) => {
  const member = me(req);
  const p = P.getPartido(req.params.id);
  if (!p) return res.redirect('/partidos');
  const r = P.addPlayer(p.id, member.member_no, {
    name: (req.body.p_name || '').trim(),
    member_no: (req.body.p_member || '').trim(),
  });
  if (r.error) return res.redirect('/partidos/' + p.share_code + '?err=' + encodeURIComponent(r.error));
  Push.kick();
  res.redirect('/partidos/' + p.share_code + '?ok=' + encodeURIComponent('Jugador añadido.'));
});
router.post('/:id/quitar-jugador', gatePartidos, requireMember, (req, res) => {
  const member = me(req);
  const p = P.getPartido(req.params.id);
  if (!p) return res.redirect('/partidos');
  const r = P.removePlayer(p.id, member.member_no, parseInt(req.body.player_id, 10));
  if (r.error) return res.redirect('/partidos/' + p.share_code + '?err=' + encodeURIComponent(r.error));
  Push.kick();
  res.redirect('/partidos/' + p.share_code + '?ok=' + encodeURIComponent('Jugador quitado.'));
});
router.post('/:id/anular', gatePartidos, requireMember, (req, res) => {
  const member = me(req);
  const p = P.getPartido(req.params.id);
  if (!p) return res.redirect('/partidos');
  const r = P.cancelPartido(p.id, member.member_no);
  if (r.error) return res.redirect('/partidos/' + p.share_code + '?err=' + encodeURIComponent(r.error));
  Push.markDone(p.id);
  res.redirect('/partidos?ok=' + encodeURIComponent('Partido anulado.'));
});

module.exports = router;
