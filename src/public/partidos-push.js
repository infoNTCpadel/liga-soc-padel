// Avisos push de partidos (PWA). Botón en /partidos (solo socios).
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
      const st = await (await fetch('/partidos/push/estado')).json();
      btn.textContent = st.subscribed ? '🔕 Desactivar avisos de partidos' : '🔔 Activar avisos de partidos';
      btn.dataset.sub = st.subscribed ? '1' : '0';
    } catch (e) { btn.style.display = 'none'; }
  }
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      if (btn.dataset.sub === '1') {
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = reg && await reg.pushManager.getSubscription();
        if (sub) {
          await fetch('/partidos/push/desactivar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) });
          await sub.unsubscribe();
        }
        if (hint) hint.textContent = 'Avisos desactivados.';
      } else {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') { if (hint) hint.textContent = 'Activa los avisos en los ajustes del navegador para recibirlos.'; return; }
        const reg = await navigator.serviceWorker.register('/sw.js');
        const key = await (await fetch('/partidos/push/vapid-key')).json();
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key.publicKey) });
        const r = await fetch('/partidos/push/suscribir', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sub.toJSON()) });
        if (!r.ok) throw new Error('la suscripción fue rechazada');
        if (hint) hint.textContent = 'Avisos activados: te avisaremos cuando haya un partido de tu nivel con plazas.';
      }
    } catch (e) {
      if (hint) hint.textContent = 'No se pudieron activar los avisos: ' + e.message;
    }
    btn.disabled = false;
    refresh();
  });
  refresh();
})();
