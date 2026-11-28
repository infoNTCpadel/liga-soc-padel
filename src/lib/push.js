// Avisos push de partidos abiertos (fase 2) — PWA, sin app de tienda.
// - Suscripciones web push por socio (tabla push_subscriptions, en meta.db).
// - Claves VAPID auto-generadas y guardadas en booking_config.
// - Cascada: cuando un partido tiene plazas, se avisa de uno en uno (un
//   candidato por plaza) a socios de nivel ±1 con avisos activados; cada
//   aviso caduca a los `push_wait_min` minutos y se avisa al siguiente.
//   Se para cuando el partido se completa, se anula o empieza.
// - La cascada solo corre con partidos_public = '1' y push_enabled = '1'.
// - Las listas negras mutuas y la regla 1 partido/día se respetan al elegir
//   candidatos. El envío real es web-push; `__setSender` lo sustituye en tests.
const webpush = require('web-push');
const { metaDb } = require('../db');
const P = require('./partidos');

const pdb = metaDb;
pdb.exec(`
CREATE TABLE IF NOT EXISTS push_subscriptions(
  member_no TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(member_no, endpoint)
);
CREATE TABLE IF NOT EXISTS push_queue(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  partido_id INTEGER NOT NULL,
  member_no TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent',
  sent_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  UNIQUE(partido_id, member_no)
);`);

function cfg(key, fallback = null) {
  const r = pdb.prepare('SELECT value FROM booking_config WHERE key = ?').get(key);
  return r ? r.value : fallback;
}
function setCfg(key, value) {
  pdb.prepare('INSERT INTO booking_config(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}
function iso(d) { return d.toISOString().slice(0, 19).replace('T', ' '); }
function pushEnabled() { return cfg('push_enabled', '1') === '1'; }
function partidosPublic() { return cfg('partidos_public', '0') === '1'; }
function waitMin() {
  const v = parseInt(cfg('push_wait_min', '30'), 10);
  return Number.isInteger(v) ? Math.min(180, Math.max(5, v)) : 30;
}

// ---- VAPID ----
function getVapidKeys() {
  let pub = cfg('vapid_public'), priv = cfg('vapid_private');
  if (!pub || !priv) {
    const keys = webpush.generateVAPIDKeys();
    setCfg('vapid_public', keys.publicKey);
    setCfg('vapid_private', keys.privateKey);
    pub = keys.publicKey; priv = keys.privateKey;
  }
  return { publicKey: pub, privateKey: priv };
}
function getVapidPublicKey() { return getVapidKeys().publicKey; }
function vapidDetails() {
  const keys = getVapidKeys();
  webpush.setVapidDetails('mailto:info@ntcpadel.com', keys.publicKey, keys.privateKey);
}

// ---- suscripciones ----
function subscribe(member_no, sub) {
  if (!sub || !sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth)
    return { error: 'Suscripción no válida.' };
  const hadNone = !hasSubscription(member_no);
  pdb.prepare(
    'INSERT OR REPLACE INTO push_subscriptions(member_no, endpoint, p256dh, auth) VALUES(?, ?, ?, ?)')
    .run(member_no, sub.endpoint, sub.keys.p256dh, sub.keys.auth);
  if (hadNone) {
    // El socio vuelve de cero (app reinstalada o suscripción caducada):
    // se rearma la cascada para los partidos aún abiertos. Los avisos
    // viejos, enviados a un aparato que ya no existe, no deben bloquear
    // que se le vuelva a avisar de esos mismos partidos.
    pdb.prepare(
      `DELETE FROM push_queue WHERE member_no = ? AND status IN ('sent', 'expired')
       AND partido_id IN (SELECT id FROM partidos WHERE status = 'open')`).run(member_no);
  }
  return { ok: true };
}
function unsubscribe(member_no, endpoint) {
  if (endpoint) pdb.prepare('DELETE FROM push_subscriptions WHERE member_no = ? AND endpoint = ?').run(member_no, endpoint);
  else pdb.prepare('DELETE FROM push_subscriptions WHERE member_no = ?').run(member_no);
  return { ok: true };
}
function hasSubscription(member_no) {
  return !!pdb.prepare('SELECT 1 FROM push_subscriptions WHERE member_no = ? LIMIT 1').get(member_no);
}
function countSubscribers() {
  return pdb.prepare('SELECT COUNT(DISTINCT member_no) c FROM push_subscriptions').get().c;
}
function getSubscriptions(member_no) {
  return pdb.prepare('SELECT * FROM push_subscriptions WHERE member_no = ?').all(member_no);
}

// ---- vista de admin: quién está suscrito y qué avisos se enviaron ----
function listSubscribers() {
  return pdb.prepare(
    `SELECT m.member_no, m.name, m.level, COUNT(s.endpoint) AS devices,
            MIN(s.created_at) AS since
     FROM push_subscriptions s JOIN club_members m ON m.member_no = s.member_no
     GROUP BY m.member_no ORDER BY m.name`).all();
}
function listQueue(limit = 100) {
  const rows = pdb.prepare(
    `SELECT q.*, m.name AS member_name,
            p.date AS p_date, p.start_min AS p_start, p.organizer_name AS p_org
     FROM push_queue q
     JOIN club_members m ON m.member_no = q.member_no
     LEFT JOIN partidos p ON p.id = q.partido_id
     ORDER BY q.sent_at DESC, q.id DESC LIMIT ?`).all(limit);
  return rows.map(r => ({
    ...r,
    p_time: r.p_start == null ? '' : String(Math.floor(r.p_start / 60)).padStart(2, '0') + ':' + String(r.p_start % 60).padStart(2, '0'),
  }));
}
function queueStats() {
  const rows = pdb.prepare("SELECT status, COUNT(*) c FROM push_queue GROUP BY status").all();
  const stats = { sent: 0, accepted: 0, expired: 0, done: 0 };
  for (const r of rows) if (r.status in stats) stats[r.status] = r.c;
  return stats;
}

// ---- envío (con gancho para tests) ----
let sender = null;
function __setSender(fn) { sender = fn; }
async function sendTo(member_no, payload) {
  const subs = getSubscriptions(member_no);
  if (!subs.length) return 0;
  if (!sender) vapidDetails();
  let sent = 0;
  for (const s of subs) {
    const sub = { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } };
    try {
      if (sender) await sender(sub, payload);
      else await webpush.sendNotification(sub, JSON.stringify(payload), { TTL: 3600 });
      sent++;
    } catch (e) {
      // Suscripción caducada o revocada (410/404): se borra y no se reintenta.
      if (e && (e.statusCode === 404 || e.statusCode === 410))
        pdb.prepare('DELETE FROM push_subscriptions WHERE member_no = ? AND endpoint = ?').run(member_no, s.endpoint);
    }
  }
  return sent;
}
function payloadFor(p) {
  return {
    title: '🎾 Partido abierto en Kanbe',
    body: `${p.fecha} a las ${p.start} · ${p.court_name} · quedan ${p.spots} ${p.spots === 1 ? 'plaza' : 'plazas'} (nivel ${p.range || 'abierto'})`,
    url: '/partidos/' + p.share_code,
    tag: 'partido-' + p.id,
  };
}

// ---- cascada ----
function markDone(partido_id) {
  pdb.prepare('UPDATE partidos SET cascade_done = 1 WHERE id = ?').run(partido_id);
  pdb.prepare("UPDATE push_queue SET status = 'done' WHERE partido_id = ? AND status = 'sent'").run(partido_id);
}
function onAccepted(partido_id, member_no) {
  pdb.prepare("UPDATE push_queue SET status = 'accepted' WHERE partido_id = ? AND member_no = ? AND status = 'sent'")
    .run(partido_id, member_no);
}
function candidates(p) {
  const rows = pdb.prepare(
    `SELECT DISTINCT m.member_no, m.name, m.level FROM club_members m
     JOIN push_subscriptions s ON s.member_no = m.member_no
     WHERE m.active = 1 AND m.member_no != ?
       AND (m.level IS NULL OR ? IS NULL OR ABS(m.level - ?) <= 1)
     ORDER BY ABS(COALESCE(m.level, ?) - ?) ASC, m.member_no ASC`)
    .all(p.organizer_member_no, p.level, p.level, p.level, p.level);
  return rows.filter(m => {
    if (p.players.some(x => x.member_no === m.member_no)) return false;
    if (P.memberDayPartido(p.date, m.member_no)) return false;
    if (P.isBlockedBetween(p.organizer_member_no, m.member_no)) return false;
    if (pdb.prepare('SELECT 1 FROM push_queue WHERE partido_id = ? AND member_no = ?').get(p.id, m.member_no)) return false;
    return true;
  });
}
// Un pase de la cascada: avisa a los siguientes candidatos donde falten plazas.
async function tick(now = new Date()) {
  if (!pushEnabled() || !partidosPublic()) return { sent: 0 };
  // Limpieza: partidos que ya no están abiertos no generan más avisos.
  pdb.prepare("UPDATE push_queue SET status = 'done' WHERE status = 'sent' AND partido_id IN (SELECT id FROM partidos WHERE status != 'open')").run();
  let sent = 0;
  const partidos = P.listPartidos(null);
  for (const p of partidos) {
    // Sin atajo por cascade_done: un socio que se suscribe después también
    // es candidato, así que cada pase re-escanea (barato: pocos partidos).
    const start = new Date(p.date + 'T00:00:00');
    start.setMinutes(p.start_min);
    if (start <= now) { markDone(p.id); continue; }
    const nowIso = iso(now);
    pdb.prepare("UPDATE push_queue SET status = 'expired' WHERE partido_id = ? AND status = 'sent' AND expires_at <= ?")
      .run(p.id, nowIso);
    const active = pdb.prepare("SELECT COUNT(*) c FROM push_queue WHERE partido_id = ? AND status = 'sent' AND expires_at > ?")
      .get(p.id, nowIso).c;
    const need = p.spots - active;
    if (need <= 0) continue;
    const cands = candidates(p).slice(0, need);
    if (!cands.length) { if (active === 0) markDone(p.id); continue; }
    const expires = iso(new Date(now.getTime() + waitMin() * 60000));
    for (const c of cands) {
      const n = await sendTo(c.member_no, payloadFor(p));
      if (n > 0) {
        pdb.prepare("INSERT INTO push_queue(partido_id, member_no, status, sent_at, expires_at) VALUES(?, ?, 'sent', ?, ?)")
          .run(p.id, c.member_no, nowIso, expires);
        sent++;
      }
    }
  }
  return { sent };
}
// Disparo tras un cambio en un partido (crear, unirse, salir, anular...):
// un pase inmediato, sin esperar al ticker del minuto.
function kick() {
  tick().catch(() => {});
}

module.exports = {
  getVapidPublicKey, subscribe, unsubscribe, hasSubscription, countSubscribers,
  listSubscribers, listQueue, queueStats,
  sendTo, payloadFor, candidates, tick, kick, onAccepted, markDone,
  pushEnabled, partidosPublic, waitMin, __setSender,
};
