// nucleo.js — o NÚCLEO do HUD (v15, 02/12): um anel de partículas que é o J.A.R.V.I.S., com um
// fio curvo por agente da frota ligando o nome dele ao anel. Fio aceso = agente rodando.
//
// Projeção 3D feita à mão, sem biblioteca nem CDN: a casca é pública, tem de abrir sem rede,
// e uma lib de 3D custaria mais bateria que o desenho inteiro.
//
// ECONOMIA DE BATERIA (decisão de 02/12, o app vive no bolso):
//   · 30 quadros por segundo no máximo — o olho não pede mais que isso num anel lento;
//   · PARA quando a aba fica oculta, quando o painel está recolhido/trancado e quando o
//     canvas sai da tela (rolou para baixo); volta sozinho quando reaparece;
//   · `prefers-reduced-motion`: desenha UM quadro parado e não anima nada.
//
// Cores: só as do manual de marca (as mesmas do index.html), em rgba quando precisa de
// transparência — tom novo, nunca.
const COR = {
  creme: (a) => `rgba(255,245,228,${a})`,     // --fg
  tech: (a) => `rgba(124,107,255,${a})`,      // --tech
  techSoft: (a) => `rgba(179,168,255,${a})`,  // --tech-soft
  aviso: (a) => `rgba(126,155,186,${a})`,     // --state-warning
  erro: (a) => `rgba(203,135,133,${a})`,      // --state-error
  muted: (a) => `rgba(154,148,138,${a})`,     // --muted
};
const FIO = {
  rodando: COR.techSoft, recente: COR.aviso, mudo: COR.erro, parado: COR.muted,
};

const R = 1, r = 0.36;            // raio do anel e da "câmara" do toro
const NU = 96, NV = 14;           // ~1.300 partículas: leve no iPhone, denso na tela
const INCLINA = -1.02;            // o anel visto de cima, como uma elipse
const QUADRO_MS = 1000 / 30;

let cv = null, ctx = null, podeAnimar = () => false;
let agentes = [], decisoes = 0;
let pontos = null;
let W = 0, H = 0, dpr = 1;
let rodando = false, raf = 0, ultimo = 0, t0 = performance.now(), naTela = true;
const parado = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function semear() {
  // grade (u, v) com tremor fixo: pseudoaleatório determinístico, o desenho não "pisca"
  // entre recargas. `tinta` 0..1 decide quais partículas saem violeta.
  let s = 7;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  pontos = [];
  for (let i = 0; i < NU; i++) for (let j = 0; j < NV; j++) {
    pontos.push({
      u: ((i + rnd() * 0.8) / NU) * Math.PI * 2,
      v: ((j + rnd() * 0.8) / NV) * Math.PI * 2,
      tinta: rnd(), tam: 0.7 + rnd() * 0.9,
    });
  }
}

function medir() {
  const box = cv.getBoundingClientRect();
  dpr = Math.min(window.devicePixelRatio || 1, 2);   // 3x no iPhone triplicaria o custo à toa
  W = Math.max(box.width, 1); H = Math.max(box.height, 1);
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

// (x, y, z) do toro → tela. `giro` é a rotação em torno do eixo vertical.
function projetar(u, v, giro, escala, cx, cy) {
  const k = R + r * Math.cos(v);
  let x = k * Math.cos(u + giro), y = r * Math.sin(v), z = k * Math.sin(u + giro);
  const c = Math.cos(INCLINA), s = Math.sin(INCLINA);
  const y2 = y * c - z * s, z2 = y * s + z * c;
  const p = 3.6 / (3.6 + z2);                         // perspectiva
  return [cx + x * escala * p, cy + y2 * escala * p, z2, p];
}

function desenhar(agora) {
  if (!ctx) return;
  const t = (agora - t0) / 1000;
  const giro = parado() ? 0.5 : t * 0.12;
  ctx.clearRect(0, 0, W, H);

  const cx = W / 2, cy = H / 2 + 6;
  const escala = Math.min(W * 0.27, H * 0.42);

  // partículas: de trás (z+) para a frente, o brilho segue a profundidade
  for (const q of pontos) {
    const [x, y, z, p] = projetar(q.u, q.v, giro, escala, cx, cy);
    const a = Math.max(0.08, Math.min(0.9, 0.55 - z * 0.45));
    ctx.fillStyle = q.tinta < 0.22 ? COR.techSoft(a) : q.tinta < 0.3 ? COR.tech(a) : COR.creme(a * 0.75);
    const d = q.tam * p * 1.25;
    ctx.fillRect(x - d / 2, y - d / 2, d, d);
  }

  // o nome no centro: o anel É ele
  ctx.textAlign = 'center';
  ctx.fillStyle = COR.creme(0.92);
  ctx.font = '600 11px ui-monospace,Menlo,monospace';
  ctx.fillText('J.A.R.V.I.S.', cx, cy + 2);
  ctx.font = '9px ui-monospace,Menlo,monospace';
  ctx.fillStyle = decisoes ? COR.aviso(0.95) : COR.muted(0.9);
  ctx.fillText(decisoes ? `${decisoes} decisão(ões) na mesa` : 'mesa limpa', cx, cy + 15);

  // fios: metade dos agentes à esquerda, metade à direita, em coluna; cada um preso num
  // ponto do equador do anel — que gira, e o fio acompanha.
  const n = agentes.length;
  if (!n) return;
  const esq = Math.ceil(n / 2);
  const topo = 14, passo = (H - 2 * topo) / Math.max(esq - 1, 1);
  ctx.font = '9px ui-monospace,Menlo,monospace';
  agentes.forEach((ag, i) => {
    const lado = i < esq ? -1 : 1;
    const linha = lado < 0 ? i : i - esq;
    const nLado = lado < 0 ? esq : n - esq;
    const ly = topo + linha * (nLado > 1 ? (H - 2 * topo) / (nLado - 1) : passo);
    const nome = ag.nome.length > 12 ? ag.nome.slice(0, 11) + '…' : ag.nome;
    const larg = ctx.measureText(nome).width;
    const lx = lado < 0 ? 4 + larg + 4 : W - 4 - larg - 4;
    const [ax, ay, az] = projetar((i / n) * Math.PI * 2, 0, giro, escala, cx, cy);
    const aceso = ag.estado === 'rodando';
    const cor = FIO[ag.estado] || FIO.parado;
    const frente = az < 0;
    const alfa = aceso ? 0.9 : ag.estado === 'parado' ? (frente ? 0.22 : 0.1) : (frente ? 0.75 : 0.4);

    const mx = (lx + ax) / 2;
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.quadraticCurveTo(mx, ly, ax, ay);
    ctx.strokeStyle = cor(alfa);
    ctx.lineWidth = aceso ? 1.4 : 0.7;
    ctx.shadowColor = aceso ? COR.tech(0.9) : 'transparent';   // só o aceso brilha
    ctx.shadowBlur = aceso ? 8 : 0;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // ponto de encaixe no anel
    ctx.fillStyle = cor(aceso ? 1 : alfa + 0.15);
    ctx.beginPath(); ctx.arc(ax, ay, aceso ? 2.4 : 1.4, 0, Math.PI * 2); ctx.fill();

    // rodando: um pulso corre do nome até o anel (parado em reduced-motion)
    if (aceso) {
      const f = parado() ? 0.6 : (t * 0.6 + i * 0.13) % 1;
      const px = (1 - f) * (1 - f) * lx + 2 * (1 - f) * f * mx + f * f * ax;
      const py = (1 - f) * (1 - f) * ly + 2 * (1 - f) * f * ly + f * f * ay;
      ctx.fillStyle = COR.creme(0.95);
      ctx.beginPath(); ctx.arc(px, py, 1.8, 0, Math.PI * 2); ctx.fill();
    }

    // nome
    ctx.textAlign = lado < 0 ? 'left' : 'right';
    ctx.fillStyle = aceso ? COR.techSoft(1) : ag.estado === 'mudo' ? COR.erro(1)
      : ag.estado === 'recente' ? COR.aviso(1) : COR.muted(0.85);
    ctx.fillText(nome, lado < 0 ? 4 : W - 4, ly + 3);
  });
}

function laco(agora) {
  if (!rodando) return;
  raf = requestAnimationFrame(laco);
  if (agora - ultimo < QUADRO_MS) return;
  ultimo = agora;
  desenhar(agora);
}

export function retomar() {
  if (!cv) return;
  if (!podeAnimar() || document.hidden) return parar();
  medir();
  if (parado() || !naTela) { parar(); desenhar(performance.now()); return; }
  if (rodando) return;
  rodando = true;
  raf = requestAnimationFrame(laco);
}

export function parar() {
  rodando = false;
  cancelAnimationFrame(raf);
}

export function atualizar(lista, nDecisoes = 0) {
  agentes = lista || [];
  decisoes = nDecisoes;
  if (cv && podeAnimar()) { medir(); desenhar(performance.now()); }
}

export function montar(canvas, deveAnimar) {
  cv = canvas;
  ctx = cv.getContext('2d');
  podeAnimar = deveAnimar;
  semear();
  document.addEventListener('visibilitychange', retomar);
  addEventListener('resize', () => { if (podeAnimar()) { medir(); desenhar(performance.now()); } });
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', retomar);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => { naTela = e.isIntersecting; retomar(); }).observe(cv);
  }
}
