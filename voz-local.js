// Voz → texto en el propio teléfono (Whisper vía transformers.js). Gratis, privado, sin servidor.
// Se usa en iPhone, donde el reconocimiento de voz del navegador solo funciona una vez por apertura.
const TJS = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3';
let asrP = null;
const OPC = { language: 'spanish', task: 'transcribe', max_new_tokens: 48 }; // frases cortas: decodificación acotada

// Motor: WebGPU (iOS 26+/Safari 26: gráfica del teléfono, varias veces más rápido y codificador sin comprimir = más preciso)
// o, si no hay, WASM en CPU con whisper-base q8 (76 MB). Descarga única; luego queda en caché.
export let motor = '…';
// Progreso de descarga (0-100) para mostrarlo; null = modelo listo.
const arch = {}; let listo = false;
export const progresoCarga = () => { if (listo) return null; const v = Object.values(arch), t = v.reduce((a, f) => a + f.total, 0); return t ? Math.floor(v.reduce((a, f) => a + f.loaded, 0) * 100 / t) : 0; };
const prog = e => { if (e.status === 'progress' && e.total) arch[e.file] = { loaded: e.loaded, total: e.total }; };
const hayGPU = async () => { try { return !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch { return false; } };
export function cargarModelo(progreso) {
  return asrP ??= import(TJS).then(async ({ pipeline, env }) => {
    env.allowLocalModels = false;
    const crear = (device, dtype) => pipeline('automatic-speech-recognition', 'onnx-community/whisper-base', { device, dtype, progress_callback: e => { prog(e); progreso?.(e); } });
    let asr;
    // Guarda anti-cuelgue: si la página murió probando GPU ('gpu?' quedó guardado), se usa CPU para siempre.
    const K = 'vozMotor', st = localStorage.getItem(K);
    if (st === 'gpu?') localStorage.setItem(K, 'cpu');
    if (st !== 'cpu' && st !== 'gpu?' && await hayGPU()) {
      localStorage.setItem(K, 'gpu?');
      try {
        asr = await crear('webgpu', { encoder_model: 'fp32', decoder_model_merged: 'q4' }); motor = 'GPU';
        await asr(new Float32Array(16000), OPC);
        localStorage.setItem(K, 'gpu');
      } catch { asr = null; localStorage.setItem(K, 'cpu'); } // GPU no compatible → CPU
    }
    if (!asr) {
      asr = await crear('wasm', 'q8'); motor = 'CPU';
      await asr(new Float32Array(16000), OPC).catch(() => {}); // calentamiento: la 1.ª inferencia es la lenta
    }
    listo = true;
    return asr;
  }).catch(e => { asrP = null; throw e; });
}

const a16k = (buf, sr) => {
  if (sr === 16000) return buf;
  const r = sr / 16000, n = Math.floor(buf.length / r), o = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = i * r, j = Math.floor(x), f = x - j; o[i] = buf[j] * (1 - f) + (buf[j + 1] || 0) * f; }
  return o;
};
// Frases que Whisper "inventa" con ruido o silencio.
const ALUCINA = /amara\.org|suscr[ií]bete|gracias por ver|subt[ií]tulos/i;

/** Graba hasta detectar silencio tras hablar (o toque), transcribe y entrega el texto. */
export function crearGrabadora({ alEstado, alTexto, alError }) {
  let ctx, stream, src, proc, chunks = [], activo = false, ocupado = false;

  async function iniciar() {
    ctx ??= new (window.AudioContext || window.webkitAudioContext)();
    const reanudar = ctx.resume(); // dentro del toque (requisito iOS)
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    await reanudar;
    src = ctx.createMediaStreamSource(stream);
    proc = ctx.createScriptProcessor(4096, 1, 1);
    chunks = []; activo = true; alEstado('escuchando');
    const t0 = performance.now(); let habla = false, ultimaVoz = 0, voz = 0; // voz = ms acumulados hablando
    let ruido = 0.006; // piso de ruido del ambiente (se adapta mientras no se habla)
    proc.onaudioprocess = e => {
      if (!activo) return;
      const d = e.inputBuffer.getChannelData(0); chunks.push(new Float32Array(d));
      let s = 0; for (let i = 0; i < d.length; i++) s += d[i] * d[i];
      const rms = Math.sqrt(s / d.length), ahora = performance.now();
      const umbral = Math.max(0.012, ruido * 3); // voz = 3× el ruido (el micrófono del iPhone es más bajo que 0,02)
      if (rms > umbral) { if (habla) voz += ahora - ultimaVoz < 300 ? ahora - ultimaVoz : 0; habla = true; ultimaVoz = ahora; }
      else if (!habla) ruido = ruido * 0.9 + rms * 0.1;
      if (habla && ahora - ultimaVoz > (voz < 600 ? 1500 : 1000)) detener(); // 1 s de silencio: no corta pausas como "almuerzo… 25 mil"
      else if (!habla && ahora - t0 > 6000) detener(true);       // no habló
      else if (ahora - t0 > 15000) detener();                    // máximo 15 s
    };
    src.connect(proc); proc.connect(ctx.destination);
  }

  async function detener(sinVoz = false) {
    if (!activo) return; activo = false;
    try { proc.disconnect(); src.disconnect(); } catch {}
    stream?.getTracks().forEach(t => t.stop());
    if (sinVoz || !chunks.length) { alEstado('listo'); return alTexto(''); }
    const total = chunks.reduce((n, c) => n + c.length, 0), buf = new Float32Array(total);
    let o = 0; for (const c of chunks) { buf.set(c, o); o += c.length; }
    ocupado = true; alEstado('procesando');
    try {
      const asr = await cargarModelo();
      const gpu = motor === 'GPU'; if (gpu) localStorage.setItem('vozMotor', 'gpu?'); // si muere aquí, próxima vez CPU
      const { text } = await asr(a16k(buf, ctx.sampleRate), OPC);
      if (gpu) localStorage.setItem('vozMotor', 'gpu');
      alTexto(ALUCINA.test(text) ? '' : text.trim());
    } catch (e) { alError(e); }
    finally { ocupado = false; alEstado('listo'); }
  }

  return {
    alternar() {
      if (ocupado) return;
      if (activo) return detener();
      iniciar().catch(e => { activo = false; alEstado('listo'); alError(e); });
    },
    cancelar() { if (activo) { chunks = []; detener(true); } }
  };
}
