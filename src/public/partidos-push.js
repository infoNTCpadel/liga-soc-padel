// Avisos push de partidos (PWA). Botón en /partidos (solo socios).
// El estado lo manda la suscripción DE ESTE APARATO, no solo el servidor:
// al borrar y reinstalar la app la suscripción vieja queda en el servidor
// pero el aparato ya no la tiene; si eso pasa, se limpia sola.
(function () {
  const btn = document.getElementById('pushBtn');
  const hint = document.getElementById('pushHint');
  if (!btn) return;
  const supported = ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window);
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) && !window.MSStream;
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  function b64(s) {
    const p = '='.repeat((4 - s.length % 4) % 4);
    return Uint8Array.from(atob((s + p).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  }
  async function localSub() {
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? reg.pushManager.getSubscription() : null;
  }
  function setBtn(subscribed) {
    btn.textContent = subscribed ? '🔕 Desactivar avisos de partidos' : '🔔 Activar avisos de partidos';
    btn.dataset.sub = subscribed ? '1' : '0';
  }
  async function refresh() {
    if (isIOS && !standalone) {
      btn.style.display = 'none';
      if (hint) hint.textContent = 'En iPhone: añade esta web a la pantalla de inicio (Compartir → Añadir a inicio) y abre los avisos desde ahí.';
      return;
    }
    if (!supported) {
      btn.style.display = 'none';
      if (hint) hint.textContent = 'Tu navegador no admite avisos push.';
      return;
    }
    try {
      const sub = await localSub();
      const st = await (await fetch('/partidos/push/estado')).json();
      // El servidor cree que estás suscrito pero este aparato no tiene
      // suscripción (app borrada y reinstalada): la vieja no vale, se borra.
      if (st.subscribed && !sub) {
        await fetch('/partidos/push/desactivar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
        setBtn(false);
        if (hint) hint.textContent = 'Tu suscripción anterior ya no valía (app reinstalada). Activa los avisos de nuevo.';
        return;
      }
      setBtn(!!sub);
    } catch (e) { btn.style.display = 'none'; }
  }
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      if (btn.dataset.sub === '1') {
        const sub = await localSub();
        // Avisar al servidor SIEMPRE, aunque este aparato ya no tenga
        // suscripción: si no, la vieja queda y el botón vuelve a mentir.
        await fetch('/partidos/push/desactivar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sub ? { endpoint: sub.endpoint } : {}) });
        if (sub) await sub.unsubscribe();
        if (hint) hint.textContent = 'Avisos desactivados.';
      } else {
        const perm = await Notification.requestPermission();
        // Si el permiso ya estaba concedido (p. ej. de la instalación
        // anterior), iOS no vuelve a preguntar: devuelve 'granted' directo.
        // Eso es normal, no un fallo.
        if (perm !== 'granted') {
          if (hint) hint.textContent = 'Activa los avisos en los ajustes del navegador para recibirlos.';
        } else {
          const reg = await navigator.serviceWorker.register('/sw.js');
          const key = await (await fetch('/partidos/push/vapid-key')).json();
          const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key.publicKey) });
          const r = await fetch('/partidos/push/suscribir', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sub.toJSON()) });
          if (!r.ok) throw new Error('la suscripción fue rechazada');
          if (hint) hint.textContent = 'Avisos activados: te avisaremos cuando haya un partido de tu nivel con plazas.';
        }
      }
    } catch (e) {
      if (hint) hint.textContent = 'No se pudieron activar los avisos: ' + e.message;
    } finally {
      btn.disabled = false;
      refresh();
    }
  });
  refresh();
})();
