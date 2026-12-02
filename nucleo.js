// nucleo.js — o núcleo compacto do app do iPhone (v16, 02/12/2026; porta do painel/nucleo.js).
// Canvas puro, sem lib nem CDN. O anel de partículas é o J.A.R.V.I.S.; cada diretor é um ponto
// fixo em volta, ligado ao anel por um fio. Tocar num ponto chama aoClicar (o app abre a ficha).
// Economia de bateria: para com a aba oculta, fora da tela, trancado ou em outra área (deveAnimar);
// prefers-reduced-motion = um quadro parado.

// cores do manual, em RGB, para montar rgba() com transparência
const COR = {
  tech: '124,107,255',
  soft: '179,168,255',
  fg: '255,245,228',
  muted: '154,148,138',
  erro: '203,135,133',
};
const ESTADO_COR = { vivo: COR.tech, recente: COR.soft, mudo: COR.erro, parado: COR.muted, sem: COR.muted };
const QUADRO_MS = 1000 / 30;   // 30 fps bastam no celular

export function criar(canvas, op = {}) {
  const ctx = canvas.getContext('2d');
  const parado = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const deveAnimar = op.deveAnimar || (() => true);
  let W = 0, H = 0, dpr = 1, cx = 0, cy = 0, raio = 0;
  let agentes = [], nos = [], sobre = -1, ondas = [], t0 = performance.now();
  let naTela = true, rodando = false, ultimo = 0;

  // toro: (u em volta do anel, v em volta do tubo) — 520 partículas: leve no iPhone
  const pts = [];
  for (let i = 0; i < 520; i++) {
    pts.push({ u: Math.random() * Math.PI * 2, v: Math.random() * Math.PI * 2, s: 0.4 + Math.random() * 0.9, f: Math.random() });
  }

  function medir() {
    const r = canvas.getBoundingClientRect();
    dpr = Math.min(devicePixelRatio || 1, 2);
    W = r.width; H = r.height;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cx = W / 2; cy = H / 2;
    raio = Math.min(W * 0.5, H * 0.5) - 18;
    posicionar();
  }

  function posicionar() {
    const n = agentes.length || 1;
    nos = agentes.map((a, i) => {
      const ang = -Math.PI / 2 + (i / n) * Math.PI * 2;
      const rx = Math.max(raio * 0.95, Math.min(W / 2 - 18, raio * 1.6));
      return { a, ang, x: cx + Math.cos(ang) * rx, y: cy + Math.sin(ang) * raio * 0.9 };
    });
  }

  function quadro(agora) {
    const t = (agora - t0) / 1000;
    ctx.clearRect(0, 0, W, H);
    if (raio < 20) return; // canvas ainda sem tamanho (layout não montou)
    const R = raio * 0.66, tubo = raio * 0.12;
    const giro = parado ? 0.6 : t * 0.16, incl = 1.08;
    const ci = Math.cos(incl), si = Math.sin(incl);

    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, raio * 0.7);
    g.addColorStop(0, `rgba(${COR.tech},0.20)`);
    g.addColorStop(1, `rgba(${COR.tech},0)`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);

    nos.forEach((no, i) => {
      const cor = ESTADO_COR[no.a.estado] || COR.muted;
      const forte = i === sobre || no.a.estado === 'vivo';
      const ax = cx + Math.cos(no.ang) * R * 1.05, ay = cy + Math.sin(no.ang) * R * 0.5;
      ctx.strokeStyle = `rgba(${cor},${forte ? 0.55 : 0.16})`;
      ctx.lineWidth = forte ? 1.4 : 1;
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(no.x, no.y); ctx.stroke();
      if (no.a.estado === 'vivo' && !parado) {
        const k = (t * 0.6 + i * 0.13) % 1;   // gota correndo pelo fio: trabalho em andamento
        ctx.fillStyle = `rgba(${COR.soft},${0.9 * (1 - k)})`;
        ctx.beginPath(); ctx.arc(no.x + (ax - no.x) * k, no.y + (ay - no.y) * k, 2.2, 0, 7); ctx.fill();
      }
    });

    const proj = [];
    for (const p of pts) {
      const u = p.u + giro, v = p.v + (parado ? 0 : t * 0.35 * p.s);
      const x = (R + tubo * Math.cos(v)) * Math.cos(u);
      const y = (R + tubo * Math.cos(v)) * Math.sin(u);
      const z = tubo * Math.sin(v);
      const y2 = y * ci - z * si, z2 = y * si + z * ci;
      const esc = 1 / (1 + z2 / (raio * 3.2));
      proj.push({ x: cx + x * esc, y: cy + y2 * esc * 0.92, z: z2, s: p.s, f: p.f });
    }
    proj.sort((a, b) => b.z - a.z);
    for (const q of proj) {
      const prof = 0.5 - q.z / (raio * 1.4);
      const cint = parado ? 0.8 : 0.65 + 0.35 * Math.sin(t * 2 + q.f * 9);
      ctx.fillStyle = `rgba(${q.f > 0.72 ? COR.fg : q.f > 0.35 ? COR.soft : COR.tech},${Math.max(0.12, Math.min(0.95, prof * cint))})`;
      const s = q.s * (0.7 + prof * 0.9);
      ctx.fillRect(q.x - s / 2, q.y - s / 2, s, s);
    }

    ondas = ondas.filter((o) => t - o < 1.6);
    for (const o of ondas) {
      const k = (t - o) / 1.6;
      ctx.strokeStyle = `rgba(${COR.soft},${0.6 * (1 - k)})`;
      ctx.lineWidth = 2 * (1 - k) + 0.5;
      ctx.beginPath(); ctx.ellipse(cx, cy, R * (1 + k * 0.9), R * 0.5 * (1 + k * 0.9), 0, 0, 7); ctx.stroke();
    }

    nos.forEach((no, i) => {
      const cor = ESTADO_COR[no.a.estado] || COR.muted;
      const on = i === sobre;
      const pulso = no.a.estado === 'vivo' && !parado ? 1 + 0.25 * Math.sin(t * 4) : 1;
      if (no.a.estado === 'vivo' || on) {
        const gg = ctx.createRadialGradient(no.x, no.y, 0, no.x, no.y, 16 * pulso);
        gg.addColorStop(0, `rgba(${cor},0.45)`); gg.addColorStop(1, `rgba(${cor},0)`);
        ctx.fillStyle = gg; ctx.beginPath(); ctx.arc(no.x, no.y, 16 * pulso, 0, 7); ctx.fill();
      }
      ctx.fillStyle = `rgba(${cor},${no.a.estado === 'sem' ? 0.45 : 1})`;
      ctx.beginPath(); ctx.arc(no.x, no.y, on ? 5.5 : 4, 0, 7); ctx.fill();
      if (on) {
        ctx.strokeStyle = `rgba(${COR.fg},0.9)`; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.arc(no.x, no.y, 9, 0, 7); ctx.stroke();
      }
    });

    ctx.fillStyle = `rgba(${COR.fg},0.92)`;
    ctx.font = `400 ${Math.round(raio * 0.28)}px 'Bebas Neue', sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('J', cx, cy + 2);
  }

  const pode = () => naTela && !document.hidden && deveAnimar();
  function laco(agora) {
    if (!pode()) { rodando = false; return; }
    if (agora - ultimo >= QUADRO_MS) { ultimo = agora; quadro(agora); }
    requestAnimationFrame(laco);
  }
  function ligar() {
    if (parado) { if (deveAnimar()) quadro(performance.now()); return; }
    if (!rodando && pode()) { rodando = true; requestAnimationFrame(laco); }
  }

  function acertar(ev) {
    const r = canvas.getBoundingClientRect();
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    let melhor = -1, dist = 26;   // dedo é mais grosso que o mouse
    nos.forEach((no, i) => { const d = Math.hypot(no.x - x, no.y - y); if (d < dist) { dist = d; melhor = i; } });
    return melhor;
  }
  canvas.addEventListener('click', (ev) => {
    const i = acertar(ev);
    sobre = i;
    if (parado) quadro(performance.now());
    op.aoPassar && op.aoPassar(i >= 0 ? nos[i].a : null, i >= 0 ? nos[i].x : 0, i >= 0 ? nos[i].y : 0);
    if (i >= 0 && op.aoClicar) op.aoClicar(nos[i].a);
  });

  // ResizeObserver religa: no 1º quadro o canvas pode não ter tamanho ainda (armadilha do protótipo)
  new ResizeObserver(() => { medir(); ligar(); }).observe(canvas);
  new IntersectionObserver((es) => { naTela = es[0].isIntersecting; if (naTela) ligar(); }).observe(canvas);
  document.addEventListener('visibilitychange', ligar);
  medir();

  return {
    definir(lista) { agentes = lista; posicionar(); if (parado) ligar(); },
    pulsar() { ondas.push((performance.now() - t0) / 1000); },
    soltar() { sobre = -1; if (parado) ligar(); },
    ligar() { medir(); ligar(); },
  };
}
