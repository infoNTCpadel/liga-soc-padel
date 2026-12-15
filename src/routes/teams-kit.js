// Equipos Federados KNB — control de equipación (igual que en la Academia).
// Mismo módulo para admin (/admin/equipos/equipacion) y recepción
// (/recepcion/equipos/equipacion): recepción apunta tallas y prendas,
// envía tandas a producir y marca entregas.
const express = require('express');
const T = require('../lib/teams');

function makeKitRouter(base) {
  const router = express.Router();
  const back = (res, tab, msg) => res.redirect(base + '?tab=' + tab + (msg ? '&error=' + encodeURIComponent(msg) : ''));
  const done = (res, tab, r) => back(res, tab, r && r.error);

  router.get('/', (req, res) => {
    const tab = ['pendientes', 'en_produccion', 'listos', 'entregados', 'anadir'].includes(req.query.tab)
      ? req.query.tab : 'pendientes';
    const counts = T.kitCounts();
    const data = {
      base, tab, counts, error: req.query.error || null,
      garments: T.GARMENTS, garmentSizes: T.GARMENT_SIZES, kitStatuses: T.KIT_STATUSES,
      items: [], summary: [], summaryText: '', orders: [], players: [], q: (req.query.q || '').trim(),
    };
    if (tab === 'pendientes') {
      data.items = T.listKitItems('pendiente');
      data.summary = T.kitSummary(data.items);
      data.summaryText = T.kitSummaryText(data.summary, 'Equipación equipos federados — pendientes de pedir');
    } else if (tab === 'en_produccion') {
      data.items = T.listKitItems('en_produccion');
      const byOrder = new Map();
      for (const it of data.items) {
        const key = it.order_id || 0;
        if (!byOrder.has(key)) byOrder.set(key, { id: it.order_id, label: it.orderLabel || 'Sin pedido', items: [] });
        byOrder.get(key).items.push(it);
      }
      data.orders = [...byOrder.values()];
      for (const o of data.orders) o.summaryText = T.kitSummaryText(T.kitSummary(o.items), o.label);
    } else if (tab === 'listos') {
      data.items = T.listKitItems('listo');
    } else if (tab === 'entregados') {
      data.items = T.listKitItems('entregado');
    } else if (tab === 'anadir') {
      data.players = T.kitPlayers(data.q);
    }
    res.renderPage('teams-kit/equipacion', data);
  });

  router.post('/tallas/:regId', (req, res) => {
    done(res, 'anadir', T.setSizes(req.params.regId, req.body));
  });
  router.post('/anadir', (req, res) => {
    done(res, 'anadir', T.addKitItem(req.body.registration_id, req.body.garment));
  });
  router.post('/enviar', (req, res) => {
    const ids = Array.isArray(req.body.itemId) ? req.body.itemId : [req.body.itemId].filter(Boolean);
    const r = T.sendKitOrder(ids);
    back(res, r.error ? 'pendientes' : 'en_produccion', r.error);
  });
  router.post('/pedido/:id/recibido', (req, res) => {
    done(res, 'en_produccion', T.receiveKitOrder(req.params.id));
  });
  router.post('/prenda/:id/avanzar', (req, res) => {
    const tab = req.body.tab || 'listos';
    done(res, tab, T.advanceKitItem(req.params.id));
  });
  router.post('/prenda/:id/retroceder', (req, res) => {
    const tab = req.body.tab || 'pendientes';
    done(res, tab, T.revertKitItem(req.params.id));
  });
  router.post('/prenda/:id/borrar', (req, res) => {
    done(res, 'pendientes', T.deleteKitItem(req.params.id));
  });

  return router;
}

module.exports = makeKitRouter;
