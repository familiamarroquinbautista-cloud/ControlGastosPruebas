// Registro por voz: dictado del navegador + intérprete local. Sin servicios pagos ($0).
import { parse, norm, monto as montoDe, sugerir } from './parser.js?v=12'; // ?v= evita mezclar versiones en caché al publicar
import { crearConsultas } from './consultas.js';
import { parseRecordatorio, crearRecordatorios, TRIGGER } from './recordatorios.js?v=13';

export function initAgente({ db, perfil, cats, fs, refrescar, mostrarMensaje }) {
  const { addDoc, collection, deleteDoc, doc } = fs;
  // Último registro hecho por voz (para "eliminar anterior"). En localStorage: sobrevive a la recarga del iPhone.
  const ULT = 'ultimoRegistroVoz:' + perfil;
  const guardarUltimo = u => { try { localStorage.setItem(ULT, JSON.stringify(u)); } catch {} };
  const leerUltimo = () => { try { return JSON.parse(localStorage.getItem(ULT)); } catch { return null; } };
  const COP = v => '$' + Math.round(v || 0).toLocaleString('es-CO');

  // Orbe: capa base + núcleo recortado que se mueve; al escuchar crece y cicla colores.
  document.head.insertAdjacentHTML('beforeend', `<style>
    .orb{position:fixed;right:14px;bottom:14px;width:84px;height:84px;padding:0;border:0;background:none;cursor:pointer;z-index:9999;
      touch-action:manipulation;-webkit-tap-highlight-color:transparent;transition:transform .35s cubic-bezier(.34,1.56,.64,1);filter:drop-shadow(0 6px 12px #1a1f3a55)}
    .orb img{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;user-select:none}
    .orb .nucleo{clip-path:circle(37% at 50% 50%);transform-origin:50% 50%}
    .orb::before{content:'';position:absolute;inset:8%;border-radius:50%;opacity:0;transition:opacity .3s}
    .orb:active{transform:scale(.94)}
    .orb.on{transform:scale(1.18)}
    .orb.on::before{opacity:1;animation:halo 1.6s ease-in-out infinite}
    .orb.on .nucleo{animation:tono 2s linear infinite,mover 2.6s ease-in-out infinite}
    @keyframes tono{from{filter:hue-rotate(0deg) saturate(1.5) brightness(1.1)}to{filter:hue-rotate(360deg) saturate(1.5) brightness(1.1)}}
    @keyframes mover{0%,100%{transform:rotate(0) scale(1)}25%{transform:rotate(14deg) scale(1.05)}50%{transform:rotate(-8deg) scale(.96)}75%{transform:rotate(10deg) scale(1.04)}}
    @keyframes halo{0%,100%{box-shadow:0 0 0 2px #9aa3ad55,0 0 10px 3px #9aa3ad44}50%{box-shadow:0 0 0 7px #9aa3ad33,0 0 22px 9px #9aa3ad33}}
    @media (prefers-reduced-motion:reduce){.orb.on .nucleo,.orb.on::before{animation-duration:6s}}
  </style>`);
  const mic = Object.assign(document.createElement('button'), { className: 'orb', title: 'Dictar gasto', ariaLabel: 'Dictar gasto' });
  mic.innerHTML = '<img src="img/orb.png" alt=""><img class="nucleo" src="img/orb.png" alt="">';
  const tst = document.createElement('div');
  tst.style.cssText = 'position:fixed;right:18px;bottom:112px;max-width:80vw;padding:10px 14px;border-radius:10px;color:#fff;font:600 15px system-ui;box-shadow:0 4px 14px #0004;z-index:9999;display:none';
  document.body.append(mic, tst);
  let ultimo = null;
  const aviso = (t, tipo = 'exito', ms = 4000) => {
    if (ms) ultimo = [t, tipo, Math.max(ms, 5000)];
    tst.textContent = t; tst.style.background = tipo === 'error' ? '#b3261e' : tipo === 'info' ? '#33475b' : '#1f7a55';
    tst.style.display = 'block'; if (tipo === 'exito') navigator.vibrate?.(120);
    clearTimeout(aviso.h); if (ms) aviso.h = setTimeout(() => (tst.style.display = 'none'), ms);
  };
  // Habla y resuelve al terminar (máx. 15 s). cola=true: espera a que termine lo anterior en vez de cortarlo.
  // Mejor voz en español instalada: prioriza las naturales/neuronales/mejoradas (Edge "Online (Natural)", iPhone "Premium/Mejorada",
  // Google) y evita las robóticas (Eloquence/compactas y voces de novedad de Apple). Latina > España.
  const ROBOT = /compact|eloquence|espeak|eddy|flo\b|grandma|grandpa|reed|rocko|sandy|shelley|abuel|jacques/i;
  const puntaje = x => (/natural|neural|premium|enhanced|mejorad|siri/i.test(x.name + ' ' + x.voiceURI) ? 20 : 0) + (/google/i.test(x.name) ? 8 : 0)
    + (/online/i.test(x.name) ? 6 : 0) + (/^es[-_](co|mx|us|419)/i.test(x.lang) ? 4 : /^es[-_]es/i.test(x.lang) ? 1 : 0)
    + (/paulina|m[oó]nica|dalia|salome|gonzalo|jorge|helena|sabina|juan|diego/i.test(x.name) ? 3 : 0) - (ROBOT.test(x.name) ? 50 : 0);
  let vozCache = null;
  const vozEs = () => vozCache ||= speechSynthesis.getVoices().filter(x => /^es/i.test(x.lang)).sort((a, b) => puntaje(b) - puntaje(a))[0] || null;
  if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = () => { vozCache = null; }; // las voces cargan tarde
  const hablar = (t, cola = false) => new Promise(ok => {
    if (!('speechSynthesis' in window) || !t) return ok(); if (!cola) speechSynthesis.cancel();
    const limpio = t.replace(/[\p{Extended_Pictographic}️]/gu, '').replace(/·/g, ',').replace(/-?\$([\d.]+)/g, '$1 pesos').trim();
    const u = new SpeechSynthesisUtterance(limpio); u.lang = 'es-CO'; const v = vozEs(); if (v) u.voice = v;
    u.onend = u.onerror = ok; setTimeout(ok, 15000); speechSynthesis.speak(u);
  });
  // iPhone/Safari solo dejan hablar si la voz se "activó" dentro de un toque: frase vacía en silencio al primer toque.
  let vozLista = false;
  const activarVoz = () => {
    if (vozLista || !('speechSynthesis' in window)) return; vozLista = true;
    const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u);
  };
  // Aviso en pantalla + lo dice en voz alta
  const decir = (t, tipo, ms, cola) => { aviso(t, tipo, ms); hablar(t, cola); };

  // iPhone (app de acceso directo): el dictado de Apple se bloquea tras un uso. Reseteo (hallado por el usuario):
  // recargar → arrancar y soltar el dictado "en vacío" → recargar; luego el siguiente toque escucha.
  // Se hace solo al terminar cada uso. Fases en sessionStorage 'vozReset': '1' = vacío automático; 'toque' = vacío en el próximo toque
  // (si iOS no deja arrancarlo sin toque o el automático no bastó: queda recordado en localStorage 'vozToque').
  const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const RK = 'vozReset';
  const recargarCon = fase => {
    if (ultimo) sessionStorage.setItem('avisoVoz', JSON.stringify(ultimo));
    fase ? sessionStorage.setItem(RK, fase) : sessionStorage.removeItem(RK);
    location.reload();
  };
  const trasVoz = () => new Promise(ok => { const t0 = Date.now(), f = () => !window.speechSynthesis?.speaking || Date.now() - t0 > 12000 ? ok() : setTimeout(f, 200); setTimeout(f, 300); });
  const resetear = () => trasVoz().then(() => recargarCon(localStorage.getItem('vozToque') === '1' ? 'toque' : '1'));
  const previo = sessionStorage.getItem('avisoVoz');
  if (previo) { sessionStorage.removeItem('avisoVoz'); aviso(...JSON.parse(previo)); }

  const fecha = dias => { const d = new Date(); d.setDate(d.getDate() - dias); return { fecha: d, mes: d.getMonth() + 1, año: d.getFullYear() }; };
  // Confirmación optimista: aviso inmediato, la escritura sigue en segundo plano.
  function guardar(p, txt) {
    const ing = p.tipo === 'ingreso', base = { usuario: perfil, descripcion: (p.desc || txt).slice(0, 120), monto: p.monto, ...fecha(p.dias) };
    const datos = ing ? { ...base, tipoIngreso: p.subcategoria, tipoMov: 'ingreso' }
      : { ...base, categoria: p.categoria, subcategoria: p.subcategoria, metodoPago: p.metodo, tipoMov: 'gasto' };
    aviso(`✅ ${ing ? 'Ingreso' : 'Gasto'} registrado: ${COP(p.monto)} · ${ing ? p.subcategoria : p.categoria + ' - ' + p.subcategoria}`);
    hablar(ing ? `Listo, ingreso de ${COP(p.monto)} por ${p.subcategoria}.`
      : `Listo, gasto de ${COP(p.monto)} en ${p.categoria}, ${p.subcategoria}${p.metodo === 'credito' ? ', a crédito' : ''}.`);
    const col = ing ? 'ingresos' : 'gastos';
    return addDoc(collection(db, col), datos).then(ref => {
      guardarUltimo({ col, id: ref.id, txt: `${ing ? 'ingreso' : 'gasto'} de ${COP(p.monto)} (${ing ? p.subcategoria : p.categoria + ' - ' + p.subcategoria})` });
      consultas.limpiar(); refrescar();
    })
      .catch(e => { decir('❌ No se guardó: ' + (e?.code || e?.message), 'error', 8000); mostrarMensaje('No se guardó el registro', 'error'); });
  }
  // Abono a la tarjeta de crédito (mismo formato que el botón "Abonar"): reduce el saldo de la tarjeta.
  function abonar(m) {
    const datos = { usuario: perfil, categoria: 'Pago Tarjeta', subcategoria: 'Abono', descripcion: 'Abono a tarjeta de crédito', monto: m,
      metodoPago: 'debito', ...fecha(0), tipoMov: 'gasto', tipoAbono: 'tarjeta' };
    aviso(`💳 Abono registrado: ${COP(m)} a la tarjeta`); hablar(`Listo, abono de ${COP(m)} a la tarjeta.`);
    return addDoc(collection(db, 'gastos'), datos).then(ref => {
      guardarUltimo({ col: 'gastos', id: ref.id, txt: `abono de ${COP(m)} a la tarjeta` });
      consultas.limpiar(); refrescar();
    })
      .catch(e => decir('❌ No se guardó el abono: ' + (e?.code || e?.message), 'error', 8000));
  }
  // Borra el último registro hecho por voz (un solo nivel) y, si había marcado un recordatorio como pagado, lo reabre.
  async function deshacer() {
    const u = leerUltimo();
    if (!u) { aviso('No hay un registro reciente por voz para eliminar.', 'error', 6000); return hablar('No hay nada reciente para eliminar.'); }
    try {
      if (u.col && u.id) await deleteDoc(doc(db, u.col, u.id));
      if (u.marca) await recs.restaurar(u.marca);
      try { localStorage.removeItem(ULT); } catch {}
      consultas.limpiar(); recs.limpiar(); refrescar();
      decir(`🗑️ Eliminado: ${u.txt}${u.marca && u.col ? `. ${u.marca.titulo} vuelve a quedar pendiente` : ''}.`, 'exito', 6000);
    } catch (e) { decir('❌ No se pudo eliminar: ' + (e?.code || e?.message), 'error', 8000); }
  }
  const consultas = crearConsultas({ db, perfil, cats, fs });
  const recs = crearRecordatorios({ db, perfil, fs });
  // Sin aviso de pendientes al abrir: ya se ven en rojo en el historial.
  // Al volver a la app (iPhone/Android): recarga completa de la página.
  let oculta = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { oculta = Date.now(); if (ses) { ses.descartar = true; detener(); } return; }
    if (Date.now() - oculta > 1000) location.reload(); // volver a la app (minimizada) = recarga completa
  });
  window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); }); // restaurada desde caché
  const PEND = /pendiente|por pagar|recordatorio|vence|venc|proxim\w* pago|tengo que pagar|que debo/;

  // Orden: pregunta ("dime") → recordatorio (fecha a futuro) → gasto/ingreso → "ya pagué X".
  async function procesar(txt) {
    const p = parse(txt, cats), t = norm(txt);
    // "eliminar anterior" / "borra el último" / "deshacer" → quita lo último registrado por voz
    if (/\b(elimin\w*|borr\w*|quit\w*|deshac\w*|deshaz|anul\w*)\b.*\b(anterior|ultim\w*)\b|\bdeshacer\b/.test(t)) return deshacer();
    if (p.pregunta) { const r = PEND.test(t) ? await recs.listar() : await consultas.responder(txt); aviso(r, 'info', 10000); return hablar(r); }
    // "abonar 100 mil" / "abono a la tarjeta 200 mil" (pero "abono al préstamo" sigue siendo gasto de Finanzas)
    if (/\babon(ar|o|e|a|amos|ale)\b/.test(t) && (!p.ok || /\b(tarjeta|credito|tc)\b/.test(t))) {
      const m = montoDe(t);
      if (m >= 100) return abonar(m);
      aviso('¿Cuánto vas a abonar? Ej: "abonar 100 mil"', 'error', 7000); return hablar('¿Cuánto vas a abonar?');
    }
    const rc = parseRecordatorio(txt);
    if (rc?.falta && !p.ok) { aviso('¿Para qué fecha? Ej: "recuérdame pagar la hipoteca el 27 de noviembre"', 'error', 7000); return hablar('¿Para qué fecha?'); }
    if (rc && !rc.falta) { // aparece en el historial (rojo)
      const m = await recs.crear(rc); guardarUltimo({ col: 'recordatorios', id: recs.tomarUltimoId(), txt: `recordatorio ${rc.titulo}` });
      refrescar(); return decir(m, 'exito', 6000);
    }
    if (p.ok) {
      const [, m] = await Promise.all([guardar(p, txt), recs.marcarSiCoincide(txt).catch(() => null)]);
      const mk = recs.tomarMarca(); if (mk) { const u = leerUltimo(); if (u) guardarUltimo({ ...u, marca: mk }); } // deshacer también reabre el recordatorio
      if (m) { refrescar(); decir(m, 'exito', 5000, true); } return;
    }
    if (/\b(pague|pagado|pagada|ya se pago)\b/.test(t)) {
      const m = await recs.marcarSiCoincide(txt);
      if (m) { const mk = recs.tomarMarca(); if (mk) guardarUltimo({ marca: mk, txt: `pago de ${mk.titulo}` }); refrescar(); return decir(m, 'exito', 5000); }
    }
    // Subcategoría no reconocida → sugerir las más parecidas
    const sug = txt ? sugerir(txt, cats) : [];
    if (sug.length) {
      const ej = `${sug[0][1].toLowerCase()} ${p.monto >= 100 ? COP(p.monto).replace('$', '') : '25 mil'}`;
      aviso(`No reconocí la categoría. ¿Podría ser ${sug.map(([c, s]) => `${s} (${c})`).join(' o ')}? Repite así: "${ej}"`, 'error', 10000);
      return hablar(`No reconocí la categoría. ¿Podría ser ${sug.map(x => x[1]).join(' o ')}?`);
    }
    aviso(txt ? `No entendí "${txt}". Ej: "almuerzo 25 mil"` : 'No te escuché. Toca y habla.', 'error', 6000);
    hablar(txt ? 'No te entendí, ¿puedes repetir?' : 'No te escuché.');
  }

  // Dictado con UNA instancia reutilizable (iOS falla al crear instancias nuevas o usar abort()).
  // Estados: idle → listening → stopping → idle. Un toque durante "stopping" queda en cola.
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let r = null, estado = 'idle', ses = null, enCola = false, tFin;
  const libre = () => { clearTimeout(tFin); estado = 'idle'; ses = null; mic.classList.remove('on'); if (enCola) { enCola = false; empezar(); } };
  function nuevo() {
    const x = new SR(); x.lang = 'es-CO'; x.interimResults = true; x.maxAlternatives = 1; x.continuous = false;
    x.onaudiostart = () => { if (x === r && ses) ses.oye = true; };
    x.onresult = e => { if (x === r && ses) ses.resultado(e); };
    x.onerror = e => { if (x !== r || !ses) return; if (!['no-speech', 'aborted'].includes(e.error)) { ses.descartar = true; aviso('Micrófono: ' + e.error, 'error', 5000); } };
    x.onend = () => { if (x !== r) return; ses?.finalizar(); libre(); };
    return x;
  }
  function detener() {
    const s = ses; if (!s || estado !== 'listening') return;
    s.finalizar(); estado = 'stopping';
    try { r.stop(); } catch {}
    tFin = setTimeout(() => { r = null; libre(); }, 1500); // onend nunca llegó → instancia nueva la próxima vez
  }
  function empezar(esReintento = false) {
    if (estado === 'stopping') { enCola = true; return; }
    if (estado === 'listening') return;
    if (!r) r = nuevo();
    const s = ses = { txt: '', hecho: false, oye: false };
    s.finalizar = () => {
      if (s.hecho) return; s.hecho = true; clearTimeout(s.t); clearTimeout(s.wd); clearTimeout(s.wa);
      const fin = s.descartar ? Promise.resolve() : procesar(s.txt).catch(e => aviso('❌ ' + (e?.code || e?.message), 'error', 6000));
      if (IOS && !s.sinReset) fin.then(resetear);
    };
    s.resultado = e => {
      if (s.hecho) return; s.oye = true;
      // Android a veces repite la frase acumulada en cada resultado: si un trozo contiene lo anterior, lo reemplaza.
      s.txt = [...e.results].reduce((acc, x) => { const v = x[0].transcript.trim(); return norm(v).startsWith(norm(acc)) ? v : (acc + ' ' + v).trim(); }, '');
      aviso('🎧 ' + s.txt, 'info', 0); clearTimeout(s.t);
      if (e.results[e.results.length - 1].isFinal) return detener();
      const p = parse(s.txt, cats);
      if (p.ok && p.monto >= 1000 && !TRIGGER.test(norm(s.txt))) s.t = setTimeout(detener, 900); // frase completa: no esperar el silencio
    };
    s.wd = setTimeout(detener, 20000); // seguro: nunca queda "pegada"
    // Si el micrófono no arranca en 4 s: descartar la instancia y reintentar una vez con una nueva.
    s.wa = setTimeout(() => {
      if (s.oye || s.hecho || ses !== s) return;
      if (IOS) { // el reseteo automático no bastó: desde ahora el vacío se hace con un toque
        s.descartar = s.sinReset = true; s.finalizar(); try { r.abort(); } catch {} r = null; libre();
        localStorage.setItem('vozToque', '1'); aviso('Toca de nuevo y habla 🎤', 'info', 6000); return recargarCon('toque');
      }
      s.descartar = true; s.finalizar(); try { r.abort(); } catch {} r = null; libre();
      if (!esReintento) empezar(true); else aviso('El micrófono no responde. Toca de nuevo.', 'error', 5000);
    }, 4000);
    estado = 'listening'; mic.classList.add('on'); aviso('🎧 Te escucho…', 'info', 0);
    try { r.start(); } catch { try { r = nuevo(); r.start(); } catch { s.descartar = true; s.finalizar(); r = null; libre(); aviso('Micrófono ocupado, toca de nuevo.', 'error', 4000); } }
  }
  // Dictado "en vacío": arranca y suelta una instancia nueva (parte del reseteo de iOS).
  const vacio = listo => {
    let hecho = false; const x = new SR(); x.lang = 'es-CO';
    const fin = ok => { if (hecho) return; hecho = true; try { x.abort(); } catch {} listo(ok); };
    x.onerror = e => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') fin(false); };
    try { x.start(); } catch { return fin(false); }
    setTimeout(() => fin(true), 1200);
  };
  const fase = IOS && SR ? sessionStorage.getItem(RK) : null;
  if (fase === '1') vacio(ok => { if (!ok) localStorage.setItem('vozToque', '1'); recargarCon(ok ? '' : 'toque'); });

  mic.onclick = () => {
    if (fase === 'toque' && sessionStorage.getItem(RK) === 'toque') {
      aviso('🔄 Preparando micrófono…', 'info', 0);
      return vacio(() => { ultimo = ['Listo, toca y habla 🎤', 'info', 6000]; recargarCon(''); });
    }
    if (!SR) return aviso('Este navegador no tiene dictado. Usa Chrome, Edge o Safari.', 'error', 6000);
    if (estado === 'listening') return detener(); // tocar mientras escucha: detener y procesar
    if ('speechSynthesis' in window) speechSynthesis.cancel(); // la voz de una respuesta ocupa el audio
    activarVoz();
    empezar();
  };

  // Atajo de Siri ("Dictar texto" → abrir app.html?perfil=…&voz=<texto>): procesa el texto una sola vez.
  const qVoz = new URLSearchParams(location.search).get('voz');
  if (qVoz) { history.replaceState(null, '', location.pathname); procesar(qVoz).catch(e => aviso('❌ ' + (e?.code || e?.message), 'error', 6000)); }
}
