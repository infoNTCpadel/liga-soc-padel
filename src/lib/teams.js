// Equipos Federados KNB — inscripción de socios y reparto por equipos.
// Fase 1: inscripción pública + admin (reparto, equipos, ajustes) + recepción (cobros).
// Las personas viven en el DIRECTORIO ÚNICO (club_members, vía bookings.js):
// la inscripción EXIGE ser socio y que nº de socio + móvil coincidan con la
// misma ficha (misma regla que el reconocimiento de Eventos). Aquí NO se
// crea ni se actualiza ninguna ficha: sin coincidencia, error y fuera.
// Las tablas viven en `meta.db` (como eventos y reservas), no en la BD de la
// temporada: los equipos sobreviven a los cambios de temporada.
// Equipación/ropa: Fase 2 — no se recoge talla aquí; el diseño no lo impide
// (la ropa colgará de team_registrations.member_no + temporada).
const { metaDb } = require('../db');
const B = require('./bookings');
const L = require('./league');

const edb = metaDb;
edb.exec(`
CREATE TABLE IF NOT EXISTS team_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS teams(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  modality TEXT NOT NULL DEFAULT 'absoluto',
  sex TEXT NOT NULL DEFAULT 'M',
  category TEXT NOT NULL DEFAULT '',
  fcp_group TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS team_captains(
  team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  member_no TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'capitan',
  PRIMARY KEY (team_id, member_no)
);
CREATE TABLE IF NOT EXISTS team_registrations(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  season TEXT NOT NULL DEFAULT '2027',
  member_no TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  modality TEXT NOT NULL DEFAULT 'absoluto',
  team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  second_team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  level REAL,
  licence_mode TEXT NOT NULL DEFAULT 'recepcion',
  licence_done INTEGER NOT NULL DEFAULT 0,
  fee_mode TEXT NOT NULL DEFAULT 'efectivo',
  fee_paid INTEGER NOT NULL DEFAULT 0,
  comments TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pendiente',
  assigned_team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  assigned_second_team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  needs_verification INTEGER NOT NULL DEFAULT 0,
  UNIQUE(member_no, season)
);
CREATE INDEX IF NOT EXISTS idx_teamreg_status ON team_registrations(status);
CREATE INDEX IF NOT EXISTS idx_teamreg_team ON team_registrations(assigned_team_id);
`);
// Sin reconocimiento (7-dic-2026): el socio se puede apuntar aunque su móvil
// + nº no coincidan con el directorio; queda pendiente de verificar en admin.
try { edb.exec(`ALTER TABLE team_registrations ADD COLUMN needs_verification INTEGER NOT NULL DEFAULT 0`); } catch (e) { /* ya existe */ }
// Equipación (Fase 2, 15-dic-2026): tallas en la ficha del jugador y control
// por prenda igual que en la Academia (pendiente → en producción → listo →
// entregado, con tandas «Pedido N · fecha» y resumen de tallas).
for (const col of ['shirt_size', 'pants_size', 'hoodie_size']) {
  try { edb.exec(`ALTER TABLE team_registrations ADD COLUMN ${col} TEXT`); } catch (e) { /* ya existe */ }
}
edb.exec(`
CREATE TABLE IF NOT EXISTS team_kit_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL,
  sent_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS team_kit_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  registration_id INTEGER NOT NULL REFERENCES team_registrations(id) ON DELETE CASCADE,
  garment TEXT NOT NULL,
  size TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendiente',
  order_id INTEGER REFERENCES team_kit_orders(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_teamkit_status ON team_kit_items(status);
CREATE INDEX IF NOT EXISTS idx_teamkit_reg ON team_kit_items(registration_id);
`);

// ---- ajustes de temporada ----
const DEFAULTS = {
  season: '2027',
  inscription_open: '1',
  open_date: '',
  close_date: '',
  fee_one_cents: '2500',
  fee_two_cents: '3000',
  licence_price_cents: '5600',
  pay_deadline: '2027-02-01',
};
function getSetting(key, fallback = null) {
  if (key in DEFAULTS && fallback === null) fallback = DEFAULTS[key];
  const r = edb.prepare('SELECT value FROM team_settings WHERE key = ?').get(key);
  return r ? r.value : fallback;
}
function setSetting(key, value) {
  edb.prepare(`INSERT INTO team_settings(key, value) VALUES(?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, String(value == null ? '' : value));
}
function getSettings() {
  const out = {};
  for (const k of Object.keys(DEFAULTS)) out[k] = getSetting(k);
  return out;
}
function eur(cents) { return (Number(cents || 0) / 100).toFixed(2).replace('.', ',') + ' €'; }
function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}
// ¿Está abierta la inscripción hoy? (interruptor + ventana de fechas)
function inscriptionOpen() {
  if (getSetting('inscription_open') !== '1') return false;
  const today = new Date().toISOString().slice(0, 10);
  const open = getSetting('open_date'), close = getSetting('close_date');
  if (open && today < open) return false;
  if (close && today > close) return false;
  return true;
}

// ---- equipos ----
const MODALITIES = { absoluto: 'Absoluto', veteranos: 'Veteranos' };
function modalityName(m) { return MODALITIES[m] || m; }
const SEXES = { M: 'Masculino', F: 'Femenino' };
function sexName(s) { return SEXES[s] || s; }

function slugify(name) {
  let s = (name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
  if (!s) s = 'equipo';
  let slug = s, i = 2;
  while (edb.prepare('SELECT 1 FROM teams WHERE slug = ?').get(slug)) slug = s + '-' + (i++);
  return slug;
}
function validateSlug(raw, excludeId = null) {
  const s = (raw || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  if (s.length < 3) return { error: 'La dirección (slug) debe tener al menos 3 caracteres: letras, números y guiones.' };
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s)) return { error: 'La dirección (slug) solo puede llevar letras, números y guiones.' };
  const other = edb.prepare('SELECT id FROM teams WHERE slug = ?').get(s);
  if (other && Number(other.id) !== Number(excludeId)) return { error: 'Esa dirección ya la usa otro equipo.' };
  return { slug: s };
}
function listTeams(activeOnly = false) {
  const sql = activeOnly
    ? 'SELECT * FROM teams WHERE active = 1 ORDER BY modality, sex, name'
    : 'SELECT * FROM teams ORDER BY active DESC, modality, sex, name';
  return edb.prepare(sql).all();
}
function getTeam(id) {
  return edb.prepare('SELECT * FROM teams WHERE id = ?').get(id) || null;
}
function getTeamBySlug(slug) {
  return edb.prepare('SELECT * FROM teams WHERE slug = ?').get(slug) || null;
}
function createTeam({ name, modality, sex, category, fcp_group, slug }) {
  const s = slug ? validateSlug(slug, null) : { slug: slugify(name) };
  if (s.error) return { error: s.error };
  const r = edb.prepare(`INSERT INTO teams(name, slug, modality, sex, category, fcp_group)
    VALUES(?, ?, ?, ?, ?, ?)`).run((name || '').trim(), s.slug, modality, sex, (category || '').trim(), (fcp_group || '').trim());
  return { id: Number(r.lastInsertRowid) };
}
function updateTeam(id, { name, modality, sex, category, fcp_group, slug }) {
  const s = slug ? validateSlug(slug, id) : null;
  if (s && s.error) return { error: s.error };
  edb.prepare(`UPDATE teams SET name = ?, modality = ?, sex = ?, category = ?, fcp_group = ?
    ${s ? ', slug = ?' : ''} WHERE id = ?`)
    .run((name || '').trim(), modality, sex, (category || '').trim(), (fcp_group || '').trim(),
      ...(s ? [s.slug] : []), id);
  return { ok: true };
}
function setTeamActive(id, active) {
  edb.prepare('UPDATE teams SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
}
function deleteTeam(id) {
  const refs = edb.prepare(
    'SELECT COUNT(*) c FROM team_registrations WHERE team_id = ? OR second_team_id = ? OR assigned_team_id = ? OR assigned_second_team_id = ?'
  ).get(id, id, id, id).c;
  if (refs > 0) return { error: 'El equipo tiene inscripciones asociadas: desactívalo en lugar de borrarlo.' };
  edb.prepare('DELETE FROM team_captains WHERE team_id = ?').run(id);
  edb.prepare('DELETE FROM teams WHERE id = ?').run(id);
  return { ok: true };
}
// Equipos iniciales del formulario 2026 (solo si la tabla está vacía).
(function seedTeams() {
  if (edb.prepare('SELECT COUNT(*) c FROM teams').get().c > 0) return;
  const seed = [
    ['Femenino A', 'absoluto', 'F', '3ª'], ['Femenino B', 'absoluto', 'F', '5ª'],
    ['Masculino A', 'absoluto', 'M', '2ª'], ['Masculino B', 'absoluto', 'M', '5ª'],
    ['Masculino C', 'absoluto', 'M', '7ª'], ['Masculino D', 'absoluto', 'M', '7ª'],
    ['Veteranas A', 'veteranos', 'F', '1ª'],
    ['Veteranos A', 'veteranos', 'M', '1ª'], ['Veteranos B', 'veteranos', 'M', '3ª'],
    ['Veteranos C', 'veteranos', 'M', '5ª'],
  ];
  for (const [name, modality, sex, category] of seed) {
    edb.prepare('INSERT INTO teams(name, slug, modality, sex, category) VALUES(?, ?, ?, ?, ?)')
      .run(name, slugify(name), modality, sex, category);
  }
})();

// ---- capitanes / subcapitanes ----
// Una persona puede ser capitana de varios equipos (también de 2).
function listCaptains(teamId) {
  const rows = edb.prepare(
    "SELECT member_no, role FROM team_captains WHERE team_id = ? ORDER BY role = 'subcapitan', member_no"
  ).all(teamId);
  return rows.map(r => ({ ...r, member: B.getMember(r.member_no) || null }));
}
function addCaptain(teamId, memberNo, role) {
  const m = B.getMember((memberNo || '').trim());
  if (!m) return { error: 'Ese nº de socio no existe en el directorio.' };
  if (!['capitan', 'subcapitan'].includes(role)) role = 'capitan';
  edb.prepare(`INSERT INTO team_captains(team_id, member_no, role) VALUES(?, ?, ?)
    ON CONFLICT(team_id, member_no) DO UPDATE SET role = excluded.role`)
    .run(teamId, m.member_no, role);
  return { ok: true };
}
function removeCaptain(teamId, memberNo) {
  edb.prepare('DELETE FROM team_captains WHERE team_id = ? AND member_no = ?').run(teamId, memberNo);
}

// ---- inscripciones ----
// Verificación de socio: nº de socio + móvil deben coincidir con la MISMA
// ficha del directorio (misma regla que /eventos/api/reconocer). Los nº
// NV-* (fichas sin nº real) no valen como clave.
function memberNoMatches(member, given) {
  const real = String((member && member.member_no) || '').trim();
  if (!real || real.startsWith('NV-')) return false;
  return real.toLowerCase() === String(given || '').trim().toLowerCase();
}
function verifyMember(memberNo, phone) {
  const m = B.getMemberByPhone(phone);
  if (!m || !m.active) return { error: 'No consta ningún socio con ese móvil. Revisa el móvil o contacta con recepción.' };
  if (!memberNoMatches(m, memberNo)) return { error: 'El nº de socio no coincide con ese móvil. Revisa los datos o contacta con recepción.' };
  return { member: m };
}

const LICENCE_MODES = {
  recepcion: 'En recepción, en efectivo',
  domiciliada: 'Ya la tengo domiciliada con la FCP',
  tpv: 'La tramito yo en la web de la FCP (TPV)',
};
const FEE_MODES = {
  efectivo: 'En efectivo, en recepción',
  cuota: 'Con la cuota del club',
};
const STATUSES = {
  pendiente: 'Pendiente de asignar',
  asignado: 'Asignado',
  lista_espera: 'Lista de espera',
  rechazado: 'Rechazado',
};
function statusName(s) { return STATUSES[s] || s; }
function feeDueCents(reg) {
  const s = getSettings();
  const two = reg.second_team_id || reg.assigned_second_team_id;
  return Number(two ? s.fee_two_cents : s.fee_one_cents);
}
function teamName(id) {
  if (!id) return '';
  const t = getTeam(id);
  return t ? t.name : '';
}

// Inscribe a un socio. Devuelve {id, waitlist} o {error}.
// Si la inscripción está cerrada, la inscripción entra en lista de espera.
function register(data) {
  const season = getSetting('season');
  const name = (data.name || '').trim();
  const phone = (data.phone || '').trim();
  const memberNo = (data.member_no || '').trim();
  const email = (data.email || '').trim();
  let modality = data.modality === 'veteranos' ? 'veteranos' : 'absoluto';
  const level = parseFloat(data.level);
  if (!name) return { error: 'Falta tu nombre y apellidos.' };
  if (!L.validSpanishMobile(phone)) return { error: 'El teléfono no parece un móvil válido (9 dígitos, empieza por 6 o 7).' };
  if (!memberNo) return { error: 'Falta tu nº de socio.' };
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'El email no parece válido.' };
  if (!(level >= 1 && level <= 7)) return { error: 'Indica tu nivel (de 1 a 7).' };
  if (data.consent !== '1') return { error: 'Tienes que aceptar el tratamiento de tus datos para inscribirte.' };
  // Verificación suave (7-dic-2026): si móvil + nº de socio no coinciden con
  // el directorio, la inscripción se guarda igual con needs_verification = 1
  // y el admin la verifica antes de asignar. No se crea ninguna ficha.
  const v = verifyMember(memberNo, phone);
  const verified = !v.error;
  const effectiveNo = verified ? v.member.member_no : memberNo;
  const teamId = data.team_id ? Number(data.team_id) : null;
  const secondTeamId = data.second_team_id ? Number(data.second_team_id) : null;
  if (teamId) {
    const t = getTeam(teamId);
    if (!t || !t.active) return { error: 'El equipo elegido no existe o no está activo.' };
    // Todos los equipos salen en el desplegable (14-dic-2026): la modalidad
    // de la inscripción es la del equipo elegido. Sin equipo, la del formulario.
    modality = t.modality;
  }
  if (secondTeamId) {
    const t = getTeam(secondTeamId);
    if (!t || !t.active) return { error: 'El segundo equipo elegido no existe o no está activo.' };
    if (secondTeamId === teamId) return { error: 'El segundo equipo tiene que ser distinto del primero.' };
  }
  // La licencia y la cuota ya no se preguntan en el formulario (7-dic-2026):
  // la cuota se paga en recepción y la licencia la tramita cada jugador/a
  // en fcpadel.cat (15-dic-2026); se guardan con los valores por defecto.
  const dup = edb.prepare('SELECT 1 FROM team_registrations WHERE member_no = ? AND season = ?')
    .get(effectiveNo, season);
  if (dup) return { error: 'Ya estás inscrito/a en los equipos federados esta temporada. Si quieres cambiar algo, contacta con recepción.' };
  const waitlist = !inscriptionOpen();
  try {
    const r = edb.prepare(`INSERT INTO team_registrations
      (season, member_no, name, phone, email, modality, team_id, second_team_id, level,
       licence_mode, fee_mode, comments, status, needs_verification)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 'tpv', 'efectivo', ?, ?, ?)`)
      .run(season, effectiveNo, name, phone, email, modality, teamId, secondTeamId,
        Math.round(level * 4) / 4, (data.comments || '').trim(), waitlist ? 'lista_espera' : 'pendiente',
        verified ? 0 : 1);
    return { id: Number(r.lastInsertRowid), waitlist, needsVerification: !verified };
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return { error: 'Ya estás inscrito/a en los equipos federados esta temporada. Si quieres cambiar algo, contacta con recepción.' };
    throw e;
  }
}
function getRegistration(id) {
  return edb.prepare('SELECT * FROM team_registrations WHERE id = ?').get(id) || null;
}
function listRegistrations({ f = 'todos', q = '', modality = '', team = '' } = {}) {
  let sql = 'SELECT * FROM team_registrations WHERE season = ?';
  const params = [getSetting('season')];
  if (f === 'pendientes') sql += " AND status = 'pendiente'";
  if (f === 'sin_equipo') sql += " AND status = 'pendiente' AND assigned_team_id IS NULL";
  if (f === 'sin_licencia') sql += ' AND licence_done = 0';
  if (f === 'sin_pagar') sql += ' AND fee_paid = 0';
  if (f === 'sin_verificar') sql += ' AND needs_verification = 1';
  if (f === 'lista_espera') sql += " AND status = 'lista_espera'";
  if (f === 'asignados') sql += " AND status = 'asignado'";
  if (modality) { sql += ' AND modality = ?'; params.push(modality); }
  if (team) {
    sql += ' AND (team_id = ? OR second_team_id = ? OR assigned_team_id = ? OR assigned_second_team_id = ?)';
    params.push(team, team, team, team);
  }
  if (q) {
    sql += ' AND (name LIKE ? OR member_no LIKE ? OR phone LIKE ?)';
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  sql += ' ORDER BY name';
  return edb.prepare(sql).all(...params).map(r => ({
    ...r,
    teamName: teamName(r.team_id), secondTeamName: teamName(r.second_team_id),
    assignedName: teamName(r.assigned_team_id), assignedSecondName: teamName(r.assigned_second_team_id),
    feeDue: feeDueCents(r),
  }));
}
function counts() {
  const season = getSetting('season');
  const c = (where, p = []) => edb.prepare(
    `SELECT COUNT(*) c FROM team_registrations WHERE season = ? ${where}`).get(season, ...p).c;
  return {
    total: c(''), pendientes: c("AND status = 'pendiente'"),
    asignados: c("AND status = 'asignado'"),
    sinLicencia: c('AND licence_done = 0'), sinPagar: c('AND fee_paid = 0'),
    listaEspera: c("AND status = 'lista_espera'"),
    sinVerificar: c('AND needs_verification = 1'),
  };
}
// Verificación de socio en admin: confirma que el nº + móvil son de un socio
// real (o corrige el error). Sin verificar no se puede asignar a un equipo.
function setMemberVerified(id, done) {
  edb.prepare('UPDATE team_registrations SET needs_verification = ? WHERE id = ?').run(done ? 0 : 1, id);
}
// Reparto (solo Mathius, desde admin): asigna a un equipo (y opcionalmente
// a un segundo) y marca la inscripción como asignada.
function assign(id, teamId, secondTeamId) {
  const reg = getRegistration(id);
  if (!reg) return { error: 'Inscripción no encontrada.' };
  if (reg.needs_verification) return { error: 'Primero verifica el socio en admin (móvil y nº de socio).' };
  const t = teamId ? getTeam(Number(teamId)) : null;
  if (teamId && (!t || !t.active)) return { error: 'El equipo no existe o no está activo.' };
  const t2 = secondTeamId ? getTeam(Number(secondTeamId)) : null;
  if (secondTeamId && (!t2 || !t2.active)) return { error: 'El segundo equipo no existe o no está activo.' };
  if (t2 && t && t2.id === t.id) return { error: 'El segundo equipo tiene que ser distinto del primero.' };
  edb.prepare(`UPDATE team_registrations SET assigned_team_id = ?, assigned_second_team_id = ?,
    status = ? WHERE id = ?`)
    .run(t ? t.id : null, t2 ? t2.id : null, t ? 'asignado' : 'pendiente', id);
  return { ok: true };
}
function setStatus(id, status) {
  if (!STATUSES[status]) return { error: 'Estado no válido.' };
  const reg = getRegistration(id);
  if (!reg) return { error: 'Inscripción no encontrada.' };
  if (status === 'asignado' && reg.needs_verification) {
    return { error: 'Primero verifica el socio en admin (móvil y nº de socio).' };
  }
  // Al rechazar o pasar a lista de espera se quita la asignación.
  if (status === 'rechazado' || status === 'lista_espera') {
    edb.prepare("UPDATE team_registrations SET status = ?, assigned_team_id = NULL, assigned_second_team_id = NULL WHERE id = ?").run(status, id);
  } else if (status === 'pendiente') {
    edb.prepare("UPDATE team_registrations SET status = 'pendiente', assigned_team_id = NULL, assigned_second_team_id = NULL WHERE id = ?").run(id);
  } else {
    edb.prepare('UPDATE team_registrations SET status = ? WHERE id = ?').run(status, id);
  }
  return { ok: true };
}
function setLicence(id, done) {
  edb.prepare('UPDATE team_registrations SET licence_done = ? WHERE id = ?').run(done ? 1 : 0, id);
}
function setFeePaid(id, paid) {
  edb.prepare('UPDATE team_registrations SET fee_paid = ? WHERE id = ?').run(paid ? 1 : 0, id);
}
function removeRegistration(id) {
  edb.prepare('DELETE FROM team_registrations WHERE id = ?').run(id);
}
// Plantilla de un equipo: asignados (equipo principal o segundo).
function roster(teamId) {
  return edb.prepare(`SELECT * FROM team_registrations
    WHERE season = ? AND status = 'asignado' AND (assigned_team_id = ? OR assigned_second_team_id = ?)
    ORDER BY name`).all(getSetting('season'), teamId, teamId);
}
function countAssigned(teamId) {
  return edb.prepare(`SELECT COUNT(*) c FROM team_registrations
    WHERE season = ? AND status = 'asignado' AND (assigned_team_id = ? OR assigned_second_team_id = ?)`)
    .get(getSetting('season'), teamId, teamId).c;
}
// Inscritos aún sin equipo asignado (para la portada pública, junto a los
// equipos). Sin verificar y rechazados no salen.
function unassignedPlayers() {
  return edb.prepare(`SELECT r.name, r.status, r.modality, t.name AS desiredName
    FROM team_registrations r
    LEFT JOIN teams t ON t.id = r.team_id
    WHERE r.season = ? AND r.status IN ('pendiente', 'lista_espera') AND r.needs_verification = 0
    ORDER BY r.name`).all(getSetting('season'));
}

// ---- Equipación (igual que en la Academia) ----
// Una fila por jugador y prenda: pendiente (falta enviar a producir) →
// en_produccion (en una tanda) → listo (hecha, pendiente de entregar) →
// entregado. Solo una prenda abierta por jugador y prenda; la talla se
// congela al pedirla. Las tallas viven en la ficha (team_registrations).
const GARMENTS = { camiseta: 'Camiseta', pantalon: 'Pantalón', sudadera: 'Sudadera' };
const SIZE_OPTIONS = ['4A', '6A', '8A', '10A', '12A', '14A', 'XS', 'S', 'M', 'L', 'XL', 'XXL'];
const GARMENT_SIZES = {
  camiseta: [...SIZE_OPTIONS, 'Sin Mangas XS', 'Sin Mangas S', 'Sin Mangas M', 'Sin Mangas L', 'Sin Mangas XL'],
  pantalon: [...SIZE_OPTIONS, 'falda-S', 'falda-M', 'falda-L'],
  sudadera: SIZE_OPTIONS,
};
const KIT_STATUSES = {
  pendiente: 'Pendiente', en_produccion: 'En producción', listo: 'Listo', entregado: 'Entregado',
};
const KIT_NEXT = { pendiente: 'en_produccion', en_produccion: 'listo', listo: 'entregado', entregado: null };
const KIT_PREV = { pendiente: null, en_produccion: 'pendiente', listo: 'en_produccion', entregado: 'listo' };
const SIZE_COL = { camiseta: 'shirt_size', pantalon: 'pants_size', sudadera: 'hoodie_size' };

function setSizes(regId, { shirt_size, pants_size, hoodie_size }) {
  const reg = getRegistration(regId);
  if (!reg) return { error: 'Inscripción no encontrada.' };
  const vals = { camiseta: shirt_size, pantalon: pants_size, sudadera: hoodie_size };
  for (const g of Object.keys(GARMENTS)) {
    const v = (vals[g] || '').trim();
    if (v && !GARMENT_SIZES[g].includes(v)) return { error: `Talla no válida para ${GARMENTS[g].toLowerCase()}.` };
    vals[g] = v || null;
  }
  edb.prepare('UPDATE team_registrations SET shirt_size = ?, pants_size = ?, hoodie_size = ? WHERE id = ?')
    .run(vals.camiseta, vals.pantalon, vals.sudadera, regId);
  return {};
}
function addKitItem(regId, garment) {
  if (!GARMENTS[garment]) return { error: 'Prenda no válida.' };
  const reg = getRegistration(regId);
  if (!reg) return { error: 'Inscripción no encontrada.' };
  const size = reg[SIZE_COL[garment]];
  if (!size) return { error: `Apunta primero la talla de ${GARMENTS[garment].toLowerCase()} de ${reg.name}.` };
  const open = edb.prepare(
    "SELECT 1 FROM team_kit_items WHERE registration_id = ? AND garment = ? AND status != 'entregado'")
    .get(regId, garment);
  if (open) return { error: `${reg.name} ya tiene una prenda de ${GARMENTS[garment].toLowerCase()} sin entregar.` };
  const r = edb.prepare(
    'INSERT INTO team_kit_items(registration_id, garment, size) VALUES(?, ?, ?)').run(regId, garment, size);
  return { id: Number(r.lastInsertRowid) };
}
function sendKitOrder(ids) {
  const clean = [...new Set((ids || []).map(Number).filter(Boolean))];
  if (!clean.length) return { error: 'Selecciona al menos una prenda pendiente.' };
  const ph = clean.map(() => '?').join(',');
  const items = edb.prepare(
    `SELECT id FROM team_kit_items WHERE id IN (${ph}) AND status = 'pendiente'`).all(...clean);
  if (!items.length) return { error: 'Ninguna de las prendas seleccionadas está pendiente.' };
  const n = edb.prepare('SELECT COUNT(*) c FROM team_kit_orders').get().c + 1;
  const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const hoy = new Date();
  const label = `Pedido ${n} · ${hoy.getDate()} ${meses[hoy.getMonth()]}`;
  edb.exec('BEGIN');
  try {
    const o = edb.prepare('INSERT INTO team_kit_orders(label) VALUES(?)').run(label);
    const orderId = Number(o.lastInsertRowid);
    const upd = edb.prepare(
      "UPDATE team_kit_items SET status = 'en_produccion', order_id = ?, updated_at = datetime('now') WHERE id = ?");
    for (const it of items) upd.run(orderId, it.id);
    edb.exec('COMMIT');
    return { id: orderId, label, count: items.length };
  } catch (e) {
    edb.exec('ROLLBACK');
    throw e;
  }
}
function receiveKitOrder(orderId) {
  edb.prepare(
    "UPDATE team_kit_items SET status = 'listo', updated_at = datetime('now') WHERE order_id = ? AND status = 'en_produccion'")
    .run(orderId);
  return {};
}
function advanceKitItem(id) {
  const it = edb.prepare('SELECT * FROM team_kit_items WHERE id = ?').get(id);
  if (!it) return { error: 'Prenda no encontrada.' };
  if (it.status === 'pendiente') return { error: 'Las prendas pendientes salen en una tanda (Enviar a producir).' };
  const next = KIT_NEXT[it.status];
  if (!next) return { error: 'La prenda ya está entregada.' };
  edb.prepare("UPDATE team_kit_items SET status = ?, updated_at = datetime('now') WHERE id = ?").run(next, id);
  return {};
}
function revertKitItem(id) {
  const it = edb.prepare('SELECT * FROM team_kit_items WHERE id = ?').get(id);
  if (!it) return { error: 'Prenda no encontrada.' };
  const prev = KIT_PREV[it.status];
  if (!prev) return { error: 'La prenda ya está pendiente.' };
  if (prev === 'pendiente') {
    edb.prepare("UPDATE team_kit_items SET status = 'pendiente', order_id = NULL, updated_at = datetime('now') WHERE id = ?").run(id);
  } else {
    edb.prepare("UPDATE team_kit_items SET status = ?, updated_at = datetime('now') WHERE id = ?").run(prev, id);
  }
  return {};
}
function deleteKitItem(id) {
  const r = edb.prepare("DELETE FROM team_kit_items WHERE id = ? AND status = 'pendiente'").run(id);
  if (!r.changes) return { error: 'Solo se puede borrar una prenda pendiente.' };
  return {};
}
function listKitItems(status) {
  return edb.prepare(`SELECT k.*, r.name AS playerName, r.member_no,
      COALESCE(t1.name, t2.name) AS teamName, o.label AS orderLabel
    FROM team_kit_items k
    JOIN team_registrations r ON r.id = k.registration_id
    LEFT JOIN teams t1 ON t1.id = r.assigned_team_id
    LEFT JOIN teams t2 ON t2.id = r.team_id
    LEFT JOIN team_kit_orders o ON o.id = k.order_id
    WHERE r.season = ? AND k.status = ?
    ORDER BY r.name, k.garment`).all(getSetting('season'), status);
}
function kitCounts() {
  const c = (s) => edb.prepare(`SELECT COUNT(*) c FROM team_kit_items k
    JOIN team_registrations r ON r.id = k.registration_id
    WHERE r.season = ? AND k.status = ?`).get(getSetting('season'), s).c;
  return { pendiente: c('pendiente'), en_produccion: c('en_produccion'), listo: c('listo'), entregado: c('entregado') };
}
// Resumen por prenda y talla, en el orden de los desplegables.
function kitSummary(items) {
  const out = [];
  for (const g of Object.keys(GARMENTS)) {
    const mine = items.filter(i => i.garment === g);
    if (!mine.length) continue;
    const counts = new Map();
    for (const i of mine) counts.set(i.size, (counts.get(i.size) || 0) + 1);
    const ordered = [...GARMENT_SIZES[g]];
    for (const s of counts.keys()) if (!ordered.includes(s)) ordered.push(s);
    const sizes = ordered.filter(s => counts.has(s)).map(s => ({ size: s, count: counts.get(s) }));
    if (sizes.length) out.push({ garment: g, label: GARMENTS[g], sizes });
  }
  return out;
}
function kitSummaryText(summary, title) {
  const lines = [title];
  let total = 0;
  for (const g of summary) {
    total += g.sizes.reduce((n, s) => n + s.count, 0);
    lines.push(`${g.label}: ${g.sizes.map(s => `${s.size} ×${s.count}`).join(', ')}`);
  }
  lines.push(`Total: ${total} ${total === 1 ? 'prenda' : 'prendas'}`);
  return lines.join('\n');
}
// Jugadores de la temporada para la pestaña Añadir, con tallas y estado de
// cada prenda (abierta o entregada).
function kitPlayers(q = '') {
  const regs = edb.prepare(`SELECT r.*, COALESCE(t1.name, t2.name) AS teamName
    FROM team_registrations r
    LEFT JOIN teams t1 ON t1.id = r.assigned_team_id
    LEFT JOIN teams t2 ON t2.id = r.team_id
    WHERE r.season = ? AND r.status != 'rechazado'
    ORDER BY r.name`).all(getSetting('season'));
  const items = edb.prepare(`SELECT k.* FROM team_kit_items k
    JOIN team_registrations r ON r.id = k.registration_id WHERE r.season = ?`).all(getSetting('season'));
  const byReg = new Map();
  for (const it of items) {
    if (!byReg.has(it.registration_id)) byReg.set(it.registration_id, []);
    byReg.get(it.registration_id).push(it);
  }
  const query = (q || '').trim().toLowerCase();
  return regs
    .filter(r => !query || r.name.toLowerCase().includes(query) || String(r.member_no).toLowerCase().includes(query))
    .map(r => {
      const mine = byReg.get(r.id) || [];
      const garments = {};
      for (const g of Object.keys(GARMENTS)) {
        const open = mine.find(i => i.garment === g && i.status !== 'entregado');
        const delivered = mine.some(i => i.garment === g && i.status === 'entregado');
        garments[g] = { size: r[SIZE_COL[g]], openStatus: open ? open.status : null, delivered };
      }
      return { ...r, garments };
    });
}

module.exports = {
  getSetting, setSetting, getSettings, eur, fmtDate, inscriptionOpen,
  MODALITIES, modalityName, SEXES, sexName,
  listTeams, getTeam, getTeamBySlug, createTeam, updateTeam, setTeamActive, deleteTeam, validateSlug,
  listCaptains, addCaptain, removeCaptain,
  memberNoMatches, verifyMember,
  LICENCE_MODES, FEE_MODES, STATUSES, statusName, feeDueCents,
  register, getRegistration, listRegistrations, counts, assign, setStatus, setLicence, setFeePaid,
  setMemberVerified, removeRegistration, roster, countAssigned, unassignedPlayers,
  GARMENTS, GARMENT_SIZES, KIT_STATUSES, setSizes, addKitItem, sendKitOrder, receiveKitOrder,
  advanceKitItem, revertKitItem, deleteKitItem, listKitItems, kitCounts, kitSummary,
  kitSummaryText, kitPlayers,
};
