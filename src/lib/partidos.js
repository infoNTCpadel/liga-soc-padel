// Módulo de partidos abiertos — SIN vínculo con el módulo de reservas.
// Un partido es solo: día, hora, duración, pista (etiqueta, no reserva),
// organizador y jugadores (máx. 4). No crea reserva ni mira la
// disponibilidad de pistas. Los avisos (al completarse, al darse de baja)
// llegan en fases posteriores (push/email/WhatsApp).
//
// Tablas en meta.db (la BD del club, no la de la temporada):
// - partidos: el partido (organizador, nivel, estado, código para compartir).
// - partido_players: jugadores (socio o invitado; el organizador es el 1º).
// El directorio de socios (club_members) se lee directamente, sin pasar
// por el módulo de reservas.

const crypto = require('crypto');
const { metaDb } = require('../db');

const pdb = metaDb;
pdb.exec(`
CREATE TABLE IF NOT EXISTS partidos(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  start_min INTEGER NOT NULL,
  duration_min INTEGER NOT NULL,
  court_name TEXT NOT NULL DEFAULT 'A concretar',
  organizer_member_no TEXT NOT NULL,
  organizer_name TEXT NOT NULL,
  level REAL,
  status TEXT NOT NULL DEFAULT 'open',
  share_code TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS partido_players(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  partido_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  member_no TEXT NOT NULL DEFAULT '',
  is_guest INTEGER NOT NULL DEFAULT 0
);`);
// cascade_done: 1 cuando la cascada ya no tiene a quién avisar (o el partido
// se completó/empezó); se resetea al reabrirse una plaza.
for (const sql of [
  'ALTER TABLE partidos ADD COLUMN cascade_done INTEGER NOT NULL DEFAULT 0',
]) {
  try { pdb.exec(sql); } catch (e) { /* ya existe */ }
}

// Reglas propias del módulo (no dependen de la config de reservas).
const OPEN_MIN = 480;    // 08:00
const CLOSE_MIN = 1380;  // 23:00
const DURATIONS = [60, 75, 90];
const DAYS_AHEAD = 30;
const CANCEL_LIMIT_H = 6; // hasta cuántas horas antes se puede salir/anular online
const MAX_PLAYERS = 4;
const SHARE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sin 0/O/1/I/L

// ---- utilidades de fecha/hora ----
function minToStr(m) {
  const h = Math.floor(m / 60), mm = m % 60;
  return String(h).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
}
function strToMin(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec((s || '').trim());
  if (!m) return null;
  const v = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  return v >= 0 && v <= 1440 ? v : null;
}
function todayStr(d = new Date()) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + n);
  return todayStr(dt);
}
const WD_ES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MONTH_ES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
function weekdayName(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
  if (!m) return '';
  return WD_ES[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()];
}
// "sábado 29 de noviembre" (con el día de la semana, para la tarjeta).
function fmtFecha(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
  if (!m) return dateStr;
  return `${weekdayName(dateStr)} ${parseInt(m[3], 10)} de ${MONTH_ES[+m[2] - 1]}`;
}
const fmtLevel = n => String(Math.round(n * 100) / 100);
function levelRangeText(level) {
  if (level === null || level === undefined) return null;
  return fmtLevel(level - 1) + '–' + fmtLevel(level + 1);
}

// ---- socios (directorio del club) ----
function getMember(no) {
  no = (no || '').trim();
  if (!no) return null;
  return pdb.prepare('SELECT * FROM club_members WHERE member_no = ?').get(no) || null;
}
function searchMembers(q) {
  q = (q || '').trim();
  if (q.length < 2) return [];
  const like = '%' + q.replace(/[%_]/g, '') + '%';
  return pdb.prepare(
    `SELECT member_no, name, phone, level FROM club_members
     WHERE active = 1 AND (name LIKE ? OR member_no LIKE ? OR phone LIKE ?)
     ORDER BY name LIMIT 10`).all(like, like, like);
}

// ---- lectura ----
function withPlayers(row) {
  if (!row) return null;
  const players = pdb.prepare('SELECT * FROM partido_players WHERE partido_id = ? ORDER BY id').all(row.id);
  const spots = Math.max(0, MAX_PLAYERS - players.length);
  return {
    ...row,
    players,
    spots,
    full: spots === 0,
    range: levelRangeText(row.level),
    fecha: fmtFecha(row.date),
    weekday: weekdayName(row.date),
    start: minToStr(row.start_min),
    end: minToStr(row.start_min + row.duration_min),
  };
}
function getPartido(idOrCode) {
  const s = String(idOrCode || '').trim();
  if (!s) return null;
  const row = /^\d+$/.test(s)
    ? pdb.prepare('SELECT * FROM partidos WHERE id = ?').get(parseInt(s, 10))
    : pdb.prepare('SELECT * FROM partidos WHERE share_code = ?').get(s.toUpperCase());
  return withPlayers(row);
}
// ---- listas negras (tabla member_blocks, la misma que en «Mis datos») ----
// Mutua (decisión 23-nov): si uno bloqueó al otro, en ningún sentido se
// ven los partidos del otro ni se pueden apuntar.
function isBlockedBetween(a, b) {
  if (!a || !b || a === b) return false;
  return !!pdb.prepare(
    `SELECT 1 FROM member_blocks
     WHERE (blocker_member_no = ? AND blocked_member_no = ?)
        OR (blocker_member_no = ? AND blocked_member_no = ?)`).get(a, b, b, a);
}
// ¿Puede viewer ver el partido? Todos: anónimos y socios ven todos los
// partidos abiertos. El nivel (±1) y el bloqueo solo limitan APUNTARSE,
// no ver: así el enlace para compartir funciona y no hay incoherencia
// entre entrar y no entrar.
function levelOk(p, viewer) {
  if (!viewer) return true;
  if (viewer.level === null || viewer.level === undefined) return true;
  if (p.level === null || p.level === undefined) return true;
  return Math.abs(p.level - viewer.level) <= 1;
}
function listPartidos(viewer) {
  const rows = pdb.prepare(
    `SELECT * FROM partidos WHERE status = 'open' AND date >= ? ORDER BY date, start_min`).all(todayStr());
  return rows.map(withPlayers)
    .filter(p => !viewer || !isBlockedBetween(p.organizer_member_no, viewer.member_no));
}
function myPartidos(member_no) {
  const rows = pdb.prepare(
    `SELECT DISTINCT p.* FROM partidos p
     LEFT JOIN partido_players pp ON pp.partido_id = p.id
     WHERE p.status != 'cancelled' AND p.date >= ?
       AND (p.organizer_member_no = ? OR pp.member_no = ?)
     ORDER BY p.date, p.start_min`).all(todayStr(), member_no, member_no);
  return rows.map(withPlayers);
}
function memberDayPartido(date, member_no) {
  return pdb.prepare(
    `SELECT p.id FROM partidos p
     LEFT JOIN partido_players pp ON pp.partido_id = p.id
     WHERE p.date = ? AND p.status != 'cancelled'
       AND (p.organizer_member_no = ? OR pp.member_no = ?) LIMIT 1`)
    .get(date, member_no, member_no) || null;
}

// ---- escritura ----
// Interruptor del módulo (clave en booking_config, la gestiona el admin):
// '1' = visible para los socios; '0' o ausente = solo admin (en pruebas).
function partidosPublic() {
  const r = pdb.prepare("SELECT value FROM booking_config WHERE key = 'partidos_public'").get();
  return r ? r.value === '1' : false;
}
function newShareCode() {
  for (let i = 0; i < 5; i++) {
    let code = '';
    const bytes = crypto.randomBytes(6);
    for (const b of bytes) code += SHARE_ALPHABET[b % SHARE_ALPHABET.length];
    const clash = pdb.prepare('SELECT 1 FROM partidos WHERE share_code = ?').get(code);
    if (!clash) return code;
  }
  return null;
}
function normalizePlayers(organizer, extras) {
  // Devuelve la lista completa (organizador primero) o { error }.
  const out = [{ name: organizer.name, member_no: organizer.member_no, is_guest: 0 }];
  const seen = new Set([organizer.member_no, organizer.name.toLowerCase()]);
  for (const p of extras || []) {
    const name = (p.name || '').trim();
    if (!name) continue;
    const mno = (p.member_no || '').trim();
    if (mno) {
      const m = getMember(mno);
      if (!m || !m.active) return { error: 'Nº de socio no válido: ' + mno + '.' };
      if (seen.has(mno)) return { error: 'Ese jugador ya está en el partido.' };
      seen.add(mno); seen.add(m.name.toLowerCase());
      out.push({ name: m.name, member_no: mno, is_guest: 0 });
    } else {
      if (seen.has(name.toLowerCase())) return { error: 'Ese jugador ya está en el partido.' };
      seen.add(name.toLowerCase());
      out.push({ name, member_no: '', is_guest: 1 });
    }
  }
  if (out.length > MAX_PLAYERS) return { error: 'Un partido tiene 4 jugadores como máximo.' };
  return { players: out };
}
function insertPlayers(partido_id, players) {
  const ins = pdb.prepare('INSERT INTO partido_players(partido_id, name, member_no, is_guest) VALUES(?, ?, ?, ?)');
  for (const p of players) ins.run(partido_id, p.name, p.member_no, p.is_guest ? 1 : 0);
}
function refreshStatus(id) {
  const total = pdb.prepare('SELECT COUNT(*) c FROM partido_players WHERE partido_id = ?').get(id).c;
  const st = total >= MAX_PLAYERS ? 'full' : 'open';
  pdb.prepare("UPDATE partidos SET status = ? WHERE id = ? AND status != 'cancelled'").run(st, id);
  if (st === 'open') pdb.prepare('UPDATE partidos SET cascade_done = 0 WHERE id = ?').run(id);
}
function createPartido({ date, start_min, duration_min, court_name, organizer_member_no, players }) {
  const org = getMember(organizer_member_no);
  if (!org || !org.active) return { error: 'Organizador no válido.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return { error: 'Fecha no válida.' };
  const today = todayStr(), max = addDays(today, DAYS_AHEAD);
  if (date < today || date > max) return { error: 'Fecha fuera del periodo (hasta ' + max + ').' };
  if (!Number.isInteger(start_min) || start_min < OPEN_MIN || start_min > CLOSE_MIN)
    return { error: 'Hora fuera del horario del club (08:00–22:00).' };
  if (!DURATIONS.includes(duration_min)) return { error: 'Duración no válida.' };
  if (start_min + duration_min > CLOSE_MIN + 60) return { error: 'El partido se sale del horario del club.' };
  if (date === today && start_min <= new Date().getHours() * 60 + new Date().getMinutes())
    return { error: 'Esa hora ya ha pasado.' };
  const court = (court_name || '').trim().slice(0, 40) || 'A concretar';
  if (memberDayPartido(date, org.member_no))
    return { error: 'Ya tienes un partido ese día: solo se permite uno por día.' };
  const norm = normalizePlayers(org, players);
  if (norm.error) return norm;
  for (const p of norm.players.slice(1)) {
    if (p.member_no && memberDayPartido(date, p.member_no))
      return { error: p.name + ' ya tiene un partido ese día.' };
  }
  const code = newShareCode();
  if (!code) return { error: 'No se pudo generar el enlace para compartir. Inténtalo de nuevo.' };
  const r = pdb.prepare(
    `INSERT INTO partidos(date, start_min, duration_min, court_name, organizer_member_no, organizer_name, level, status, share_code)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    date, start_min, duration_min, court, org.member_no, org.name, org.level,
    norm.players.length >= MAX_PLAYERS ? 'full' : 'open', code);
  const id = Number(r.lastInsertRowid);
  insertPlayers(id, norm.players);
  return { id, share_code: code };
}
// Apuntarse por libre (desde la lista o el enlace): lista negra mutua y nivel ±1.
function joinPartido(id, member) {
  const p = getPartido(id);
  if (!p || p.status === 'cancelled') return { error: 'Ese partido ya no está disponible.' };
  if (p.status !== 'open') return { error: 'Ese partido ya está completo.' };
  if (p.organizer_member_no === member.member_no) return { error: 'Es tu propio partido.' };
  if (isBlockedBetween(p.organizer_member_no, member.member_no)) return { error: 'No puedes apuntarte a este partido.' };
  if (!levelOk(p, member)) return { error: 'Este partido es de otro nivel (±1).' };
  if (p.players.some(x => x.member_no === member.member_no)) return { error: 'Ya estás apuntado en este partido.' };
  if (memberDayPartido(p.date, member.member_no))
    return { error: 'Ya tienes un partido ese día: solo se permite uno por día.' };
  const start = new Date(p.date + 'T00:00:00');
  start.setMinutes(p.start_min);
  if (start <= new Date()) return { error: 'Ese partido ya ha empezado.' };
  pdb.prepare('INSERT INTO partido_players(partido_id, name, member_no, is_guest) VALUES(?, ?, ?, 0)')
    .run(p.id, member.name, member.member_no);
  refreshStatus(p.id);
  return { ok: true };
}
// Salirse (no el organizador): límite 6 h antes, como la anulación.
function leavePartido(id, member) {
  const p = getPartido(id);
  if (!p || p.status === 'cancelled') return { error: 'Ese partido ya no está disponible.' };
  if (p.organizer_member_no === member.member_no)
    return { error: 'Eres el organizador: anula el partido si hace falta.' };
  const row = pdb.prepare('SELECT * FROM partido_players WHERE partido_id = ? AND member_no = ?').get(p.id, member.member_no);
  if (!row) return { error: 'No estás apuntado en este partido.' };
  const start = new Date(p.date + 'T00:00:00');
  start.setMinutes(p.start_min);
  if ((start - new Date()) / 3600000 < CANCEL_LIMIT_H)
    return { error: `Ya no se puede salir online (límite: ${CANCEL_LIMIT_H} h antes). Contacta con recepción.` };
  pdb.prepare('DELETE FROM partido_players WHERE id = ?').run(row.id);
  refreshStatus(p.id);
  return { ok: true };
}
// El organizador añade un jugador (sin mirar nivel: él se responsabiliza).
function addPlayer(id, organizer_member_no, { name, member_no }) {
  const p = getPartido(id);
  if (!p || p.status === 'cancelled') return { error: 'Ese partido ya no está disponible.' };
  if (p.organizer_member_no !== organizer_member_no) return { error: 'Solo el organizador puede añadir jugadores.' };
  if (p.status !== 'open') return { error: 'Ese partido ya está completo.' };
  const extra = (member_no || '').trim()
    ? (() => { const m = getMember(member_no); return m ? { name: m.name, member_no, is_guest: 0 } : { error: 'Nº de socio no válido.' }; })()
    : { name: (name || '').trim(), member_no: '', is_guest: 1 };
  if (extra.error) return extra;
  if (!extra.name) return { error: 'Indica el nombre del jugador.' };
  if (p.players.some(x => x.member_no === extra.member_no && extra.member_no) || p.players.some(x => x.name.toLowerCase() === extra.name.toLowerCase()))
    return { error: 'Ese jugador ya está en el partido.' };
  if (extra.member_no && isBlockedBetween(p.organizer_member_no, extra.member_no))
    return { error: 'No puedes añadir a ese jugador a este partido.' };
  if (extra.member_no && memberDayPartido(p.date, extra.member_no))
    return { error: extra.name + ' ya tiene un partido ese día.' };
  pdb.prepare('INSERT INTO partido_players(partido_id, name, member_no, is_guest) VALUES(?, ?, ?, ?)')
    .run(p.id, extra.name, extra.member_no, extra.is_guest ? 1 : 0);
  refreshStatus(p.id);
  return { ok: true };
}
// El organizador quita a un jugador (no a sí mismo).
function removePlayer(id, organizer_member_no, player_id) {
  const p = getPartido(id);
  if (!p || p.status === 'cancelled') return { error: 'Ese partido ya no está disponible.' };
  if (p.organizer_member_no !== organizer_member_no) return { error: 'Solo el organizador puede quitar jugadores.' };
  const row = pdb.prepare('SELECT * FROM partido_players WHERE id = ? AND partido_id = ?').get(player_id, p.id);
  if (!row) return { error: 'Jugador no encontrado.' };
  if (row.member_no === p.organizer_member_no) return { error: 'El organizador no se puede quitar; anula el partido si hace falta.' };
  pdb.prepare('DELETE FROM partido_players WHERE id = ?').run(player_id);
  refreshStatus(p.id);
  return { ok: true };
}
// El organizador anula todo el partido: límite 6 h antes.
function cancelPartido(id, organizer_member_no) {
  const p = getPartido(id);
  if (!p || p.status === 'cancelled') return { error: 'Ese partido ya no está disponible.' };
  if (p.organizer_member_no !== organizer_member_no) return { error: 'Solo el organizador puede anularlo.' };
  const start = new Date(p.date + 'T00:00:00');
  start.setMinutes(p.start_min);
  if ((start - new Date()) / 3600000 < CANCEL_LIMIT_H)
    return { error: `Ya no se puede anular online (límite: ${CANCEL_LIMIT_H} h antes). Contacta con recepción.` };
  pdb.prepare("UPDATE partidos SET status = 'cancelled' WHERE id = ?").run(p.id);
  return { ok: true };
}

module.exports = {
  minToStr, strToMin, todayStr, addDays, weekdayName, fmtFecha, fmtLevel, levelRangeText,
  getMember, searchMembers, getPartido, levelOk, isBlockedBetween, listPartidos, myPartidos, memberDayPartido,
  createPartido, joinPartido, leavePartido, addPlayer, removePlayer, cancelPartido,
  partidosPublic, DURATIONS, DAYS_AHEAD,
};
