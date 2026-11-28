// Servidor principal de la app de gestión de liga.
const express = require('express');
const session = require('express-session');
const path = require('path');
const ejs = require('ejs');
const { db, getSetting, getActiveSeason, middayDb } = require('./db');
const { autoValidateExpired } = require('./lib/league');
const { autoValidateMidday } = require('./lib/midday-draw');
const L = require('./lib/league');

const app = express();
const PORT = process.env.PORT || 3000;
// Detrás de Traefik (un solo salto): req.ip es la IP real del visitante.
app.set('trust proxy', 1);

// Cabeceras básicas de seguridad.
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(express.json({ limit: '1mb' }));

app.use(session({
  secret: process.env.SESSION_SECRET || 'liga-padel-secret-cambiar-en-produccion',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 24 * 30 }, // 30 días
}));

// Validación automática de resultados pendientes (>24h) en cada petición.
app.use((req, res, next) => {
  try { autoValidateExpired(db); } catch (e) { console.error('autoValidate:', e.message); }
  try { autoValidateMidday(middayDb); } catch (e) { console.error('autoValidateMidday:', e.message); }
  next();
});

// Datos comunes para las vistas.
app.use((req, res, next) => {
  res.locals.clubName = getSetting('club_name', 'Master Padel League');
  res.locals.seasonName = getSetting('season_name', 'Temporada 2026/27');
  res.locals.activeSeason = getActiveSeason();
  res.locals.isAdmin = !!req.session.admin;
  res.locals.pairId = req.session.pairId || null;
  res.locals.section = 'public';
  res.locals.query = req.query;
  // Helpers globales para las vistas
  res.locals.pairName = (id) => (id ? L.pairName(db, id) : '—');
  res.locals.slotStr = (m) => (m ? L.formatSlot(m.scheduled_at, m.court_name) : '');
  res.locals.scoreStr = (m) => {
    if (!m) return '';
    if (m.unplayed) return 'No jugado';
    if (m.wo_winner_id) return 'W.O.';
    if (m.s1a == null || m.s1b == null) return 'Pendiente';
    let s = `${m.s1a}–${m.s1b} · ${m.s2a}–${m.s2b}`;
    if (m.s3a != null && m.s3b != null) s += ` · ${m.s3a}–${m.s3b} (3er set)`;
    else if (m.stb_a != null && m.stb_b != null) s += ` · ${m.stb_a}–${m.stb_b} (STB)`;
    return s;
  };
  res.locals.valBadge = (m) => {
    if (!m || m.unplayed || m.wo_winner_id) return '';
    switch (m.validation) {
      case 'pending': return 'pendiente';
      case 'disputed': return 'disputado';
      case 'validated': return 'validado';
      case 'auto': return 'auto';
      default: return '';
    }
  };
  res.locals.moveStr = (d) => {
    if (d >= 2) return 'Sube 2 grupos';
    if (d === 1) return 'Sube 1 grupo';
    if (d === 0) return 'Se mantiene';
    if (d === -1) return 'Baja 1 grupo';
    return 'Baja 2 grupos';
  };
  // Nota de sustituto en un partido: "🔄 Sustituto: Nombre" (lado propio/rival)
  res.locals.subNote = (m, myPairId) => {
    if (!m) return '';
    const notes = [];
    const nameOf = (id) => { const r = id ? db.prepare('SELECT name FROM players WHERE id = ?').get(id) : null; return r ? r.name : null; };
    const na = nameOf(m.sub_a_id), nb = nameOf(m.sub_b_id);
    if (myPairId != null) {
      const mine = m.pair_a_id === myPairId ? na : (m.pair_b_id === myPairId ? nb : null);
      const rival = m.pair_a_id === myPairId ? nb : (m.pair_b_id === myPairId ? na : null);
      if (mine) notes.push('🔄 Jugó tu sustituto: ' + mine);
      if (rival) notes.push('🔄 Jugó el sustituto rival: ' + rival);
    } else {
      if (na || nb) notes.push('🔄 Sustituto: ' + [na, nb].filter(Boolean).join(' / '));
    }
    return notes.join(' · ');
  };
  res.locals.bracketName = (code) => L.BRACKET_NAME_BY_CODE[code] || code || '';
  res.locals.playoffOrdinal = (stage) => L.playoffOrdinal(stage);
  res.locals.CATEGORIES = L.CATEGORIES;
  res.locals.catName = L.catName;
  next();
});

// Helper: renderiza una vista dentro del layout.
const VIEWS = path.join(__dirname, 'views');
function res_render(res, view, data = {}) {
  const full = { ...res.locals, ...data };
  ejs.renderFile(path.join(VIEWS, view + '.ejs'), full, (err, body) => {
    if (err) {
      console.error('render', view, err);
      return res.status(500).send('Error al mostrar la página.');
    }
    if (data.layout === false) return res.send(body);
    ejs.renderFile(path.join(VIEWS, 'layout.ejs'), { ...full, body }, (err2, html) => {
      if (err2) {
        console.error('layout', err2);
        return res.status(500).send('Error al mostrar la página.');
      }
      res.send(html);
    });
  });
};

// Dominio propio para las reservas (p. ej. kanbeplay.padelvalles.com).
const BOOKING_HOST = (process.env.BOOKING_HOST || '').toLowerCase();
// Dominio propio para la competición de mediodía (p. ej. kanbe-mediodia.padelvalles.com).
const MIDDAY_HOST = (process.env.MIDDAY_HOST || '').toLowerCase();
// Dominio propio del portal del club (p. ej. padel.kanbesport.com): en ese
// dominio la portada es el portal KNB; en el resto sigue la portada de la liga.
const PORTAL_HOST = (process.env.PORTAL_HOST || 'padel.kanbesport.com').toLowerCase();

app.use((req, res, next) => {
  res.locals.isBookingHost = BOOKING_HOST !== '' && req.hostname.toLowerCase() === BOOKING_HOST;
  res.locals.isMiddayHost = MIDDAY_HOST !== '' && req.hostname.toLowerCase() === MIDDAY_HOST;
  res.locals.isPortalHost = req.hostname.toLowerCase() === PORTAL_HOST;
  res.locals.bookingMemberNo = req.session.bookingMemberNo || null;
  res.renderPage = (v, d) => res_render(res, v, d); next();
});

// Si BOOKING_HOST está configurado y la petición llega por ese dominio,
// "/" muestra la parrilla de reservas.
if (BOOKING_HOST) {
  app.use((req, res, next) => {
    if (req.hostname.toLowerCase() === BOOKING_HOST && req.path === '/') req.url = '/reservar';
    next();
  });
}

// Si MIDDAY_HOST está configurado, ese dominio sirve la app de MEDIODÍA PADEL
// en la raíz: sus rutas (/inscripcion, /acceso, /mis-partidos, /salir, /)
// tienen prioridad sobre las de la liga social en ese host. El resto de
// rutas (/admin, /admin/mediodia, estáticos…) siguen funcionando igual.
const middayPublicRouter = require('./routes/midday-public');
if (MIDDAY_HOST) {
  app.use((req, res, next) => {
    if (req.hostname.toLowerCase() === MIDDAY_HOST) return middayPublicRouter(req, res, next);
    next();
  });
}

app.use('/', require('./routes/public'));
app.use('/pareja', require('./routes/pair'));
app.use('/admin', require('./routes/admin'));
app.use('/recepcion', require('./routes/recepcion'));
app.use('/reservar', require('./routes/reservas'));
app.use('/partidos', require('./routes/partidos')); // módulo de partidos abiertos (en pruebas)
app.use('/admin/reservas', require('./routes/reservas-admin'));
app.use('/recepcion/reservas', require('./routes/reservas-recepcion'));
app.use('/mediodia', middayPublicRouter); // vista previa desde el dominio principal
app.use('/admin/mediodia', require('./routes/midday-admin'));
app.use('/eventos', require('./routes/eventos'));
app.use('/admin/eventos', require('./routes/eventos-admin'));
app.use('/equipos', require('./routes/teams'));
app.use('/admin/equipos', require('./routes/teams-admin'));

// 404
app.use((req, res) => res.status(404).renderPage('public/404', {}));

// Recordatorios por email de reservas próximas (cada 10 min).
// Requiere BREVO_API_KEY y MAIL_FROM; se activan en Admin → Reservas → Configuración.
if (process.env.BREVO_API_KEY) {
  try {
    const B = require('./lib/bookings');
    const runReminders = () => B.checkReminders().catch(e => console.error('reminders:', e.message));
    setTimeout(runReminders, 30000);
    setInterval(runReminders, 10 * 60 * 1000);
  } catch (e) { console.error('reminders init:', e.message); }
}

app.listen(PORT, () => {
  console.log(`Liga padel escuchando en http://localhost:${PORT}`);
  // Ticker de la cascada de avisos push (partidos): un pase cada minuto.
  try {
    const Push = require('./lib/push');
    setInterval(() => { Push.tick().catch(() => {}); }, 60000);
    setTimeout(() => { Push.tick().catch(() => {}); }, 5000);
  } catch (e) { console.error('push tick init:', e.message); }
});
