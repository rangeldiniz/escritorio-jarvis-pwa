// app.js — o Escritório no iPhone. Lê o estado cifrado do GitHub, decifra NO
// APARELHO e devolve decisões assinadas. Nada em claro atravessa a rede.
//
// O QUE ESTE APP NÃO SABE: nada sobre o dono. Dono, repositório e token são
// digitados no aparelho e ficam no aparelho. Por isso a página pode ser pública
// sem revelar de quem é o escritório.
//
// v16 (02/12): casca nova, a mesma linguagem do painel do Mac — cinco áreas em abas embaixo
// (Hoje · Frota · Mesa · Sistema · Acessos), cartões arrastáveis e núcleo compacto. A parte de
// cofre, trava, ponte e decisão é a MESMA da v15: só a pele e a arrumação mudaram.
import * as cofre from './cofre.js';
import * as Nucleo from './nucleo.js';

const CFG = 'escritorio.cfg';         // {dono, repo, token} — fica no aparelho
const TRAVA = 'escritorio.trava';     // {erros, ate} — sobrevive a recarregar
const LIMITE_ERROS = 5;               // decisão do dono, 22/09
const ESPERAS_S = [60, 300, 1800];    // 1min, 5min, 30min — nunca trava de vez
const VALIDADE_S = 900;               // decisão do dono, 22/09: 15 min
const OCIOSO_MS = 15 * 60 * 1000;     // a chave some da memória depois disso

let chaves = null;      // {cifra, assina} — SÓ em memória, nunca no disco
let estado = null;      // último snapshot decifrado
let ocioso = null;

const $ = (s, el = document) => el.querySelector(s);
const minutos = (ms) => {
  const s = Math.ceil(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.ceil(s / 60)} min`;
};
const guardar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const lido = (k, p = null) => { try { return JSON.parse(localStorage.getItem(k)) ?? p; } catch { return p; } };

// ── GitHub ────────────────────────────────────────────────────────────────
// Tem de subir JUNTO com o CASCA do sw.js. É este carimbo que aparece na tela:
// serve pra responder "o aparelho está rodando o código novo?" com leitura, não fé.
const VERSAO_APP = 'v20';
const DADO_VELHO_MIN = 60;            // decisão do dono, 02/11: dado com mais de 1h fica vermelho

async function gh(caminho, opcoes = {}) {
  const c = lido(CFG);
  const r = await fetch(`https://api.github.com/repos/${c.dono}/${c.repo}/${caminho}`, {
    ...opcoes,
    headers: { Authorization: `Bearer ${c.token}`, Accept: 'application/vnd.github+json', ...opcoes.headers },
  });
  if (!r.ok) {
    const m = await r.json().catch(() => ({}));
    // Marcado como `github` pra NÃO virar tentativa de senha lá no handler: o
    // app nem chegou a testar senha nenhuma, ele não conseguiu BAIXAR o arquivo.
    // Sem esta marca, um token sem permissão aparece como "senha errada" e leva
    // horas de caça no lugar errado — foi o que aconteceu em 22/09.
    const e = new Error(`GitHub ${r.status} — ${m.message || 'sem detalhe'}`);
    e.github = r.status;
    if (r.status === 401) {
      e.dica = 'O token não foi aceito: ou está digitado errado, ou expirou. '
             + 'Toque em "Trocar repositório ou token" e cole de novo.';
    }
    // 403 e 404 NÃO são o mesmo defeito. Um token fine-grained responde 404 — não 403 —
    // para repositório que ele NÃO ENXERGA, de propósito. Então:
    //   403 = o token VÊ o repositório, mas não tem a permissão certa.
    //   404 = o token NÃO VÊ o repositório (ou o nome abaixo está errado).
    if (r.status === 403) {
      e.dica = 'O token alcança o repositório, mas falta permissão. Em github.com '
             + '→ Settings → Developer settings → Fine-grained tokens, ponha '
             + 'Permissions → Contents em "Read and write" (só Metadata não basta).';
    }
    if (r.status === 404) {
      e.dica = `Este token não enxerga ${c.dono}/${c.repo}. Um token fine-grained `
             + 'responde 404 (e não 403) para repositório fora da lista dele. '
             + 'Confira as DUAS coisas: (1) o nome acima está escrito certo? '
             + '(2) em Repository access, o repositório está selecionado? '
             + 'Toque em "Trocar repositório ou token" para corrigir.';
    }
    throw e;
  }
  return r.json();
}

async function baixar(arquivo, ramo) {
  // cache:'no-store' é essencial: o estado.json muda de minuto em minuto e uma
  // resposta guardada faria o app estampar uma foto velha sem avisar ninguém.
  const d = await gh(`contents/${arquivo}?ref=${ramo}&t=${Date.now()}`, { cache: 'no-store' });
  return JSON.parse(atob(d.content.replace(/\n/g, '')));
}

// ── trava por tentativas ──────────────────────────────────────────────────
function travadoAte() {
  const t = lido(TRAVA, { erros: 0, ate: 0 });
  return t.ate > Date.now() ? t.ate : 0;
}

function contarErro() {
  const t = lido(TRAVA, { erros: 0, ate: 0 });
  t.erros += 1;
  if (t.erros > LIMITE_ERROS) {
    const i = Math.min(t.erros - LIMITE_ERROS - 1, ESPERAS_S.length - 1);
    t.ate = Date.now() + ESPERAS_S[i] * 1000;
  }
  guardar(TRAVA, t);
  return t;
}

const zerarTrava = () => guardar(TRAVA, { erros: 0, ate: 0 });

// ── sessão ────────────────────────────────────────────────────────────────
function adiarTrancamento() {
  clearTimeout(ocioso);
  ocioso = setTimeout(trancar, OCIOSO_MS);
}

function trancar() {
  chaves = null;            // a chave existe só enquanto o app está em uso
  estado = null;
  enviados.clear();
  fecharGaveta();
  $('#confirma').hidden = true;
  mostrar('trava');         // o núcleo para sozinho: deveAnimar() olha o painel
}

function mostrar(tela) {
  for (const t of ['config', 'trava', 'painel']) $('#' + t).hidden = t !== tela;
}

// ── abrir ─────────────────────────────────────────────────────────────────
async function abrir(senha) {
  const ate = travadoAte();
  if (ate) {
    // Marcado como `espera` pra NÃO virar mais um erro lá no handler: tocar em
    // "abrir" durante a espera não testou senha nenhuma.
    const e = new Error(`espere ${minutos(ate - Date.now())} — tentativas erradas demais`);
    e.espera = true;
    throw e;
  }
  const sal = await baixar('sal.json', 'estado');
  const k = await cofre.derivar(senha, cofre.deb64(sal.sal), sal.iter);
  const env = await baixar('estado.json', 'estado');
  // Se a senha estiver errada, é AQUI que estoura: o GCM recusa, não devolve lixo.
  // MAS ele estoura com mensagem VAZIA (o WebCrypto não conta o motivo, de propósito).
  let snap;
  try {
    snap = await cofre.decifrar(env, k.cifra, cofre.AAD_ESTADO);
  } catch (e) {
    throw new Error(e.message || 'senha errada');
  }
  chaves = k;
  estado = snap;
  zerarTrava();
  adiarTrancamento();
  return snap;
}

// ── decidir ───────────────────────────────────────────────────────────────
// v13: o aparelho é MEDIDO, não declarado. O iPad novo se apresenta como Mac — o toque é o que
// o separa.
function aparelho() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iphone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ipad';
  return /Macintosh/.test(ua) ? 'mac' : 'outro';
}

async function decidir(acao, ids, motivo = '', extra = {}) {
  const id = crypto.randomUUID();
  const agora = Math.floor(Date.now() / 1000);
  // `id` de uso único e `vale_ate` são o par que impede repetição: o Mac recusa
  // id já visto E recusa decisão vencida.
  const corpo = { ...extra, id, acao, ids, motivo, feito_em: agora, vale_ate: agora + VALIDADE_S, de: aparelho() };
  const env = await cofre.cifrar(corpo, chaves.cifra, cofre.AAD_DECISAO);
  env.hmac = await cofre.assinar(env, chaves.assina);
  await gh(`contents/decisoes/${id}.json`, {
    method: 'PUT',
    body: JSON.stringify({
      message: `decisão do iPhone — ${acao}`,
      content: cofre.b64(new TextEncoder().encode(JSON.stringify(env))),
      branch: 'decisoes',
    }),
  });
  return id;
}

// ── nomes e tempo ─────────────────────────────────────────────────────────
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PARADO = matchMedia('(prefers-reduced-motion: reduce)').matches;

const SETOR = {
  comercial: 'Comercial', producao: 'Produção — alunos', conteudo: 'Conteúdo',
  financeiro: 'Financeiro', qualidade: 'Qualidade', conhecimento: 'Conhecimento',
  infra: 'Infraestrutura', mercado: 'Mercado', geral: 'Gabinete do CEO',
};
const ORDEM_SETOR = Object.keys(SETOR);
// O nome técnico vem sem acento (é nome de arquivo); a tela devolve o acento.
const ACENTO = {
  trafego: 'Tráfego', midia: 'Mídia', aquisicao: 'Aquisição', aperfeicoamento: 'Aperfeiçoamento',
  jarvis: 'J.A.R.V.I.S.', followup: 'Follow-up', nutricao: 'Nutrição', conteudo: 'Conteúdo', producao: 'Produção',
};
const legivel = (n) => String(n).split('-')
  .map((p) => ACENTO[p] ?? (p.charAt(0).toUpperCase() + p.slice(1)))
  .join(' ');
// Nome do cargo também vem da tabela sem acento ("Diretor de Nutricao").
const cargo = (n) => String(n).split(' ').map((p) => ACENTO[p.toLowerCase()] ?? p).join(' ');
const nomeCargo = (id) => {
  const d = (estado?.escritorio?.diretoria || []).find((x) => x.id === id);
  return d ? cargo(d.nome) : `Setor ${SETOR[id] || legivel(id || '?')}`;
};
const iniciais = (n) => cargo(n).replace(/^Diretor(a)? (d[eoa]s? )?/i, '').replace(/^Setor /, '').slice(0, 2);

const horas = (h) => h == null ? 'sem registro' : h < 1 ? 'há menos de 1h'
  : h < 48 ? `há ${h}h` : `há ${Math.round(h / 24)} dias`;
function ha(seg) {
  if (seg == null || isNaN(seg)) return 'sem registro';
  seg = Math.max(0, seg);
  if (seg < 60) return 'agora';
  const m = Math.round(seg / 60);
  if (m < 60) return `há ${m} min`;
  const h = Math.round(m / 60);
  if (h < 36) return `há ${h} h`;
  return `há ${Math.round(h / 24)} dias`;
}
const agoraS = () => estado?.agora || Date.now() / 1000;
// hora local do Mac, sem fuso: o iPhone está no mesmo
const segDesde = (iso) => Date.now() / 1000 - new Date(iso).getTime() / 1000;
const dur = (s) => (s >= 90 ? `${Math.round(s / 60)} min` : `${s ?? 0} s`);
const ddmm = (iso) => `${String(iso).slice(8, 10)}/${String(iso).slice(5, 7)}`;
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

// v13: idade do DADO na tela, contada do momento em que o Mac publicou. Anda sozinha com o
// painel aberto — um número congelado mentiria justamente quando o Mac para de publicar.
const idadeMin = () => Math.round((Date.now() / 1000 - (estado?.publicado_em || 0)) / 60);

function pintarIdade() {
  if (!estado) return;
  const n = idadeMin();
  const f = $('#idade');
  $('span', f).textContent = n < 2 ? 'dado de agora' : n < 120 ? `dado de ${n} min` : `dado de ${Math.round(n / 60)} h`;
  f.classList.toggle('velho', n > DADO_VELHO_MIN);
}

// ── estado de cada diretor (núcleo, cartões, gaveta) ─────────────────────
// Quem está TRABALHANDO agora: o snapshot não tem esse campo (execução só grava no FIM). O sinal
// vivo é o despacho que ainda não chegou a concluído/falhou. PREMISSA herdada da v15.
const FIM_DESPACHO = new Set(['concluído', 'concluido', 'falhou', 'cancelado', 'recusado']);
const ESTADO_TXT = { vivo: 'trabalhando agora', recente: 'rodou na última hora', mudo: 'mudo além da tolerância', parado: 'em espera', sem: 'sem rodada ainda' };
const CLS_ESTADO = { vivo: 'vivo', recente: 'ok', mudo: 'erro' };

function diretores() {
  const e = estado.escritorio || {};
  const trabalhando = new Set((estado.despachos || []).filter((d) => !FIM_DESPACHO.has(d.estado)).map((d) => d.cargo));
  return (e.diretoria || []).map((d) => {
    const ex = (estado.execucoes || []).find((x) => x.cargo === d.id);
    const desde = ex ? segDesde(ex.quando) : null;
    let st = 'parado';
    if (d.idade_h == null) st = 'sem';
    else if (trabalhando.has(d.id)) st = 'vivo';
    else if (d.mudo === true) st = 'mudo';
    else if (desde != null && desde < 3600) st = 'recente';
    return { id: d.id, nome: cargo(d.nome), estado: st, d };
  });
}

// ── registro de "abrir" (delegação: um listener só, closures renovadas a cada pintura) ──
let abridores = [];
const abrivel = (fn) => abridores.push(fn) - 1;
const linha = ({ av, cls, html, meta, abrir, extra }) => `<li class="lin${abrir != null ? ' clic' : ''}" ${abrir != null ? `data-abrir="${abrir}" tabindex="0"` : ''}>
  <span class="av ${cls || ''}">${esc(av)}</span><span class="txt">${html}${meta ? `<span class="meta">${meta}</span>` : ''}${extra || ''}</span></li>`;
const lista = (itens) => `<ul class="lista">${itens.join('')}</ul>`;
// Lista longa vira parede no celular (a fila real chegou a 62): mostra as primeiras, o resto abre num toque.
const listaCurta = (itens, n = 6) => itens.length <= n + 1 ? lista(itens)
  : `${lista(itens.slice(0, n))}<details class="ver-todos"><summary>Ver todos (${itens.length})</summary>${lista(itens.slice(n))}</details>`;
const vazio = (t) => `<p class="vazio-l">${t}</p>`;
const falta = (t) => `<p class="falta">Sem leitura: ${esc(t)}</p>`;
function chip(id, n, ruim = false) {
  const c = $('#' + id);
  if (!c) return;
  c.textContent = n == null || n === '' || n === 0 ? '' : String(n);
  c.classList.toggle('ruim', !!ruim);
}

// ═════════════════════════════════ HOJE ══════════════════════════════════
function contar(el, alvo) {
  const de = Number(el.dataset.v || 0);
  el.dataset.v = alvo;
  if (PARADO || de === alvo) { el.textContent = alvo.toLocaleString('pt-BR'); return; }
  const t0 = performance.now(), D = 900;
  const passo = (agora) => {
    const k = Math.min(1, (agora - t0) / D), e = 1 - Math.pow(1 - k, 3);
    el.textContent = Math.round(de + (alvo - de) * e).toLocaleString('pt-BR');
    if (k < 1) requestAnimationFrame(passo);
  };
  requestAnimationFrame(passo);
}
function numero(k, n, un, sub, classe) {
  const box = $(`.num[data-k="${k}"]`);
  box.classList.toggle('alerta', classe === 'alerta');
  contar($('.n', box), n);
  const s = $('.val small', box);
  if (s) s.textContent = un || '';
  $('.sub', box).innerHTML = sub;
}

// Semana da frota = soma dos minutos MEDIDOS de cada cargo (só moeda tempo).
function semanaDaFrota() {
  const por = new Map();
  for (const c of estado.escritorio?.diretoria || []) for (const s of c.semanas || []) {
    por.set(s.inicio, (por.get(s.inicio) || 0) + (s.minutos || 0));
  }
  return [...por.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([inicio, min]) => ({ inicio, min }));
}
function faisca(ss) {
  const svg = $('.faisca');
  if (ss.length < 2) { svg.innerHTML = ''; return; }
  const teto = Math.max(...ss.map((s) => s.min), 1);
  const P = ss.map((s, i) => [(i / (ss.length - 1)) * 120, 30 - (s.min / teto) * 26]);
  const d = P.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  const u = P[P.length - 1];
  svg.innerHTML = `<path class="area" d="${d} L120 32 L0 32 Z"/><path class="linha" d="${d}"/><circle cx="${u[0]}" cy="${u[1]}" r="2.6"/>`;
}

const pendentes = () => (estado.acoes || []).filter((a) => a.estado === 'simulada');   // estado REAL: simulada
function esperando() {
  // 02/12: a conta oficial vem do servidor (pendentes_dono) — a MESMA do painel do Mac e do selo do
  // ícone. A conta local fica só de reserva para quando o bloco do servidor faltar.
  const P = estado.pendentes_dono_partes;
  if (P && estado.pendentes_dono != null) return { pend: P.acoes || 0, decis: P.decisoes || 0, tarefas: P.tarefas || 0, treino: P.treino || 0, total: estado.pendentes_dono };
  const pend = pendentes().length;
  const decis = (estado.escritorio?.mesa?.decisoes || []).length;
  const tarefas = (estado.escritorio?.mesa?.tarefas || []).filter((t) => t.depende === 'dono').length;
  const treino = (estado.escritorio?.fila_julgar?.parados || []).length;
  return { pend, decis, tarefas, treino, total: pend + decis + tarefas + treino };
}

function desenharNumeros() {
  const ss = semanaDaFrota();
  const atual = ss[ss.length - 1] || { min: 0, inicio: '' }, ant = ss[ss.length - 2] || { min: 0 };
  // A semana de agora está PELA METADE: zero no começo da semana não vira o maior número da tela
  // (viés de parcial, v15) — mostra a semana inteira anterior, rotulada.
  const dia = atual.inicio ? Math.min(7, Math.floor((Date.now() - Date.parse(atual.inicio + 'T00:00:00')) / 864e5) + 1) : 7;
  if (!ss.length) numero('minutos', 0, 'min', 'Sem leitura das semanas medidas');
  else if (atual.min > 0) numero('minutos', atual.min, 'min', `nesta semana · <b>${ant.min} min</b> na passada · ≈ ${(atual.min / 60).toFixed(1)} h poupadas`);
  else numero('minutos', ant.min, 'min', `na semana passada · esta ainda em ${atual.min} (dia ${dia} de 7)`);
  faisca(ss);

  const w = esperando();
  const partes = [];
  if (w.decis) partes.push(plural(w.decis, 'decisão', 'decisões'));
  if (w.pend) partes.push(plural(w.pend, 'aprovação', 'aprovações'));
  // v20: tarefa e rascunho de treino NÃO são aprovação — resolvem-se no chat; o rótulo diz isso.
  const chat = (w.tarefas || 0) + (w.treino || 0);
  if (chat) partes.push(`${chat} no chat`);
  numero('esperando', w.total, '', partes.join(' · ') || 'nada parado no senhor');

  const al = estado.escritorio?.alarmes?.acesos || [];
  numero('alarmes', al.length, '', al.length ? esc(al.map((a) => a.id.replace(/-/g, ' ')).join(' · ')) : 'tudo apagado', al.length ? 'alerta' : '');

  const ses = estado.sessoes || [];
  const proj = new Set(ses.map((s) => s.projeto));
  numero('sessoes', ses.length, '', `em ${plural(proj.size, 'projeto', 'projetos')}`);
}

// ── "Precisa do senhor": cartões ──────────────────────────────────────────
const enviados = new Map();   // chave → texto: decisão já enviada nesta abertura (o Mac aplica em até 1 min)
let verTodos = false;

function itensPrecisa() {
  const e = estado.escritorio || {};
  const L = [];
  if (idadeMin() > DADO_VELHO_MIN) L.push({
    chave: 'dado-velho', tipo: 'alarme', rotulo: 'Foto velha', titulo: `O Mac não publica há ${idadeMin()} min`,
    det: 'O que está nesta tela pode estar desatualizado. Toque em atualizar; se não mudar, o Mac pode ter parado de publicar.',
    sim: 'Atualizar', nao: null, fazer: () => recarregar(),
  });
  for (const a of pendentes()) L.push({
    chave: `acao:${a.id}`, tipo: 'aprovacao', rotulo: 'Aprovação', titulo: a.titulo,
    det: a.simulado ? `Se aprovar: ${a.simulado}` : '', idade: ha(segDesde(a.quando)), bruto: a,
    sim: 'Aprovar', nao: 'Rejeitar',
  });
  for (const d of e.mesa?.decisoes || []) L.push({
    chave: `mesa:${d.id}`, tipo: 'decisao', rotulo: 'Decisão da mesa', titulo: d.assunto,
    det: d.vencida_dias ? `Prazo vencido há ${d.vencida_dias} dias` : '', opcoes: d.opcoes || [],
    reco: d.recomendacao, bruto: d,
  });
  // v20 (02/12): o que só se resolve no CHAT vem logo depois do que se aprova aqui, com um botão que
  // diz isso — antes vinha depois dos alarmes, escondido no "mostrar mais", e parecia aprovação quebrada.
  const fj = e.fila_julgar;
  if (fj?.parados?.length) {
    const velho = Math.max(...fj.parados.map((p) => p.dias || 0));
    L.push({
      chave: 'fila:treino', tipo: 'fila', rotulo: 'Resolver no chat',
      titulo: `${plural(fj.parados.length, 'rascunho de treino espera', 'rascunhos de treino esperam')} o seu olhar`,
      det: `O mais antigo está parado há ${velho} dias. Não se aprova aqui: o lançamento exige a sua ordem no chat. O que o senhor já decidiu lá sai desta fila sozinho.`,
      bruto: fj, chat: `J.A.R.V.I.S., abre comigo a fila de julgamento do treino (${plural(fj.parados.length, 'rascunho', 'rascunhos')}).`,
      fazer: () => irPara('mesa', 's-julgar'),
    });
  }
  for (const t of (e.mesa?.tarefas || []).filter((x) => x.depende === 'dono')) L.push({
    chave: `tarefa:${t.id}`, tipo: 'tarefa', rotulo: 'Resolver no chat',
    titulo: `Uma tarefa do time de ${SETOR[t.dono] || legivel(t.dono)} depende do senhor`,
    det: `Parada há ${t.dias} dias. Não se aprova aqui: o texto pode citar aluno e fica na mesa.`, bruto: t,
    chat: `J.A.R.V.I.S., resolve comigo a tarefa ${t.id} da mesa.`, fazer: () => irPara('mesa', 's-tarefas'),
  });
  const fc = e.feedback_clinico;
  if (fc?.parados?.length) L.push({
    chave: 'clinico', tipo: 'clinico', rotulo: 'Feedback clínico',
    titulo: `${plural(fc.parados.length, 'feedback clínico pronto', 'feedbacks clínicos prontos')} e sem tratar há mais de 24 h`,
    det: fc.parados.map((p) => `resposta ${p.resposta} (${p.idade_h} h)`).join(', '), bruto: fc,
    sim: 'Ver detalhes', nao: null,
  });
  for (const a of e.alarmes?.acesos || []) L.push({
    chave: `alarme:${a.id}`, tipo: 'alarme', rotulo: 'Alarme aceso', titulo: a.texto.split(' — ')[0],
    det: a.texto.split(' — ').slice(1).join(' — '), idade: `aceso há ${a.idade_h} h`, bruto: a,
    sim: 'Ver a prova', nao: null,
  });
  const U = urgPorChave();
  L.forEach((x) => { const u = U.get(chaveServidor(x.chave)); if (u) { x.urgente = true; x.motivo = u.motivo; } });
  if (foco) {
    if (idadeMin() > DADO_VELHO_MIN) L[0].urgente = true;   // foto velha: tudo o resto pode estar errado
    // no foco entram também os pedidos e rodadas que falharam (urgentes pela regra do servidor).
    // O TEXTO do pedido não vem (pode citar lead — decisão da v15): só quem e o quê aconteceu.
    (estado.foco || []).filter((f) => f.urgente && (f.tipo === 'despacho' || f.tipo === 'execucao')).forEach((f) => {
      const id = f.chave.slice(f.chave.indexOf(':') + 1);
      const d = f.tipo === 'despacho' ? (estado.despachos || []).find((x) => x.id === id) : (estado.execucoes || []).find((x) => x.id === id);
      L.push({
        chave: f.chave, tipo: 'falha', rotulo: f.tipo === 'despacho' ? (d?.estado === 'falhou' ? 'Pedido que falhou' : 'Pedido parado') : 'Rodada que falhou',
        titulo: d?.cargo ? `${nomeCargo(d.cargo)}: ${f.tipo === 'despacho' ? (d.estado === 'falhou' ? 'o pedido não foi concluído' : 'o pedido está parado na fila') : 'a rodada saiu com erro'}` : (f.tipo === 'despacho' ? 'Um pedido à frota precisa de olho' : 'Uma rodada saiu com erro'),
        det: '', idade: d?.quando ? ha(segDesde(d.quando)) : '', bruto: d || {},
        urgente: true, motivo: f.motivo, sim: f.tipo === 'despacho' ? 'Ver o pedido' : 'Ver a rodada', nao: null,
      });
    });
  }
  return foco ? L.filter((x) => x.urgente) : L;
}

const letraDe = (o, i) => (String(o).match(/^\s*([A-Z])\)/) || [, String.fromCharCode(65 + i)])[1];

function cartaoHTML(it) {
  const env = enviados.get(it.chave);
  const topo = `<div class="cartao-topo"><span class="tipo ${it.tipo}"><i></i>${esc(it.rotulo)}</span>
    ${it.urgente ? `<span class="urg">${esc(it.motivo || 'urgente')}</span>` : ''}
    <span class="idade">${esc(env || it.idade || '')}</span></div>`;
  let corpo = `<h3>${esc(it.titulo)}</h3>${it.det ? `<p class="det">${esc(it.det)}</p>` : ''}`;
  if (it.opcoes) {
    corpo += it.opcoes.length ? `<div class="opcoes">${it.opcoes.map((o, i) => {
      const l = letraDe(o, i);
      const rec = it.reco && it.reco.trim().toUpperCase().startsWith(l);
      return `<button class="opcao${rec ? ' reco-sim' : ''}" type="button" data-opcao="${i}"${env ? ' disabled' : ''}><b>${l}</b><span>${esc(String(o).replace(/^\s*[A-Z]\)\s*/, ''))}</span>${rec ? '<small>recomendo</small>' : ''}</button>`;
    }).join('')}</div>` : '<p class="nota">Sem opções legíveis — decida no Mac.</p>';
  } else if (it.chat) {
    corpo += `<div class="botoes"><button class="btn primario" type="button" data-lado="chat">Resolver no chat</button>
      <button class="btn fantasma" type="button" data-lado="ver">Ver na mesa</button></div>`;
  } else {
    corpo += `<div class="botoes"><button class="btn primario" type="button" data-lado="sim"${env ? ' disabled' : ''}>${esc(it.sim || 'Aprovar')}</button>
      ${it.nao ? `<button class="btn fantasma" type="button" data-lado="nao"${env ? ' disabled' : ''}>${esc(it.nao)}</button>` : ''}</div>`;
  }
  return `<article class="cartao vidro${env ? ' enviado' : ''}" data-chave="${esc(it.chave)}">
    <div class="rastro"></div>${topo}${corpo}</article>`;
}

function desenharCartoes() {
  const itens = itensPrecisa();
  chip('n-precisa', itens.length);
  const box = $('#cartoes');
  const LIM = foco ? 99 : 4, mostra = verTodos ? itens : itens.slice(0, LIM);   // lista longa vira parede
  box.innerHTML = itens.length
    ? mostra.map(cartaoHTML).join('') + (itens.length > LIM
      ? `<button class="btn suave mais" type="button">${verTodos ? 'Mostrar menos' : `Mostrar mais ${itens.length - LIM}`}</button>` : '')
    : foco ? '<div class="cartao vidro vazio"><b>Nada urgente agora.</b>O resto continua na fila — saia do foco para ver.</div>'
      : '<div class="cartao vidro vazio"><b>Nada esperando o senhor.</b>A frota segue trabalhando sozinha.</div>';
  const faixa = $('#foco-faixa');
  faixa.hidden = !foco;
  if (foco) faixa.innerHTML = `<span><b>Modo foco</b> · só o urgente: ${itens.length ? plural(itens.length, 'item', 'itens') : 'nada agora'}.</span><button class="btn fantasma" type="button" id="sair-foco">Sair do foco</button>`;
  const sf = $('#sair-foco'); if (sf) sf.addEventListener('click', alternarFoco);
  const mais = $('.mais', box);
  if (mais) mais.addEventListener('click', () => { verTodos = !verTodos; desenharCartoes(); });
  box.querySelectorAll('.cartao[data-chave]').forEach((el) => {
    const it = itens.find((x) => x.chave === el.dataset.chave);
    el.querySelectorAll('[data-lado]').forEach((b) => b.addEventListener('click', () => executar(it, b.dataset.lado, el)));
    el.querySelectorAll('[data-opcao]').forEach((b) => b.addEventListener('click', () => pedirMesa(it.bruto, Number(b.dataset.opcao), el)));
    const h3 = $('h3', el);
    if (h3) h3.addEventListener('click', () => abrirItem(it));
    // v20: só APROVAÇÃO arrasta. Arrastar um cartão que só navega (alarme, tarefa) parecia recusa
    // que não funcionava — era o defeito que o senhor viu.
    if (it.tipo === 'aprovacao' && !enviados.has(it.chave)) arrastavel(el, it);
  });
}

// O que cada lado faz, por tipo. Só aprovação e decisão GRAVAM (há canal pela ponte); o resto
// navega ou abre a prova — nunca finge que gravou.
function executar(it, lado, el) {
  if (lado === 'chat') return copiarPedido(it.chat);
  if (lado === 'ver') return it.fazer ? it.fazer() : abrirItem(it);
  if (it.tipo === 'falha') return abrirChave(it.chave);
  if (it.tipo === 'aprovacao') return confirmarAcao(it.bruto, lado === 'sim' ? 'aprovar' : 'rejeitar', el, it.chave);
  if (lado !== 'sim') return null;
  if (it.fazer) return it.fazer();
  return abrirItem(it);
}

// "Resolver no chat": copia o pedido pronto (sem nome de aluno — só o número da tarefa).
async function copiarPedido(txt) {
  try { await navigator.clipboard.writeText(txt); avisar(`Pedido copiado — cole numa conversa comigo: “${txt}”`, 'bom', 6500); }
  catch { avisar(`Peça no chat: “${txt}”`, '', 9000); }
}

// arrastar para a direita = ação principal, esquerda = recusa (só quando o cartão tem recusa)
function arrastavel(el, it) {
  let x0 = null, y0 = 0, dx = 0, id = null, horizontal = null;
  const rastro = $('.rastro', el);
  el.addEventListener('pointerdown', (ev) => {
    if (ev.target.closest('button')) return;
    x0 = ev.clientX; y0 = ev.clientY; dx = 0; id = ev.pointerId; horizontal = null;
  });
  el.addEventListener('pointermove', (ev) => {
    if (x0 == null || ev.pointerId !== id) return;
    dx = ev.clientX - x0;
    if (!it.nao && dx < 0) dx = 0;
    if (horizontal == null && (Math.abs(dx) > 8 || Math.abs(ev.clientY - y0) > 8)) {
      horizontal = Math.abs(dx) > Math.abs(ev.clientY - y0);
      if (horizontal) {
        try { el.setPointerCapture(id); } catch { /* ponteiro já solto */ }
        el.classList.add('arrastando');
      }
    }
    if (!horizontal) return;
    el.style.transform = `translateX(${dx}px) rotate(${dx / 40}deg)`;
    rastro.style.opacity = Math.min(1, Math.abs(dx) / 110);
    rastro.style.justifyContent = dx > 0 ? 'flex-start' : 'flex-end';
    rastro.style.color = dx > 0 ? 'var(--ok)' : 'var(--erro)';
    rastro.textContent = dx > 0 ? `${it.sim || 'Aprovar'} →` : `← ${it.nao}`;
    el.classList.toggle('indo-sim', dx > 60); el.classList.toggle('indo-nao', dx < -60);
  });
  const soltar = () => {
    if (x0 == null) return;
    el.classList.remove('arrastando', 'indo-sim', 'indo-nao');
    el.style.transform = ''; rastro.style.opacity = 0;
    if (horizontal && Math.abs(dx) > 110) executar(it, dx > 0 ? 'sim' : 'nao', el);
    x0 = null;
  };
  el.addEventListener('pointerup', soltar);
  el.addEventListener('pointercancel', soltar);
}

// ── confirmação REAL: grava pela ponte (cifrado + assinado) ─────────────
let pendente = null;
function abrirConfirma({ tag, titulo, texto, sim, perigo, motivo, fazer }) {
  pendente = fazer;
  $('#confirma-tag').textContent = tag;
  $('#confirma-t').textContent = titulo;
  $('#confirma-d').textContent = texto;
  $('#confirma-motivo').hidden = !motivo;
  $('#confirma-motivo').value = '';
  $('#confirma-sim').textContent = sim;
  $('#confirma-sim').disabled = false;
  $('#confirma-sim').classList.toggle('perigo', !!perigo);
  $('#confirma').hidden = false;
  (motivo ? $('#confirma-motivo') : $('#confirma-sim')).focus();
}
function fecharConfirma() { $('#confirma').hidden = true; pendente = null; }

function confirmarAcao(a, tipo, el, chave) {
  abrirConfirma({
    tag: 'Vai para o Mac pela ponte cifrada',
    titulo: tipo === 'aprovar' ? 'Aprovar esta ação?' : 'Rejeitar esta ação?',
    texto: tipo === 'aprovar'
      ? `“${a.titulo}”. Ela vira um pedido para a frota e passa pela cerca dos irreversíveis.`
      : `“${a.titulo}”. Ela sai da fila sem ser feita.`,
    sim: tipo === 'aprovar' ? 'Aprovar' : 'Rejeitar', perigo: tipo === 'rejeitar', motivo: tipo === 'rejeitar',
    fazer: async (motivo) => {
      await decidir(tipo, [a.id], motivo);
      enviados.set(chave || `acao:${a.id}`, `${tipo === 'aprovar' ? 'aprovação' : 'rejeição'} enviada`);
      avisar(`${tipo === 'aprovar' ? 'Aprovação' : 'Rejeição'} enviada — o Mac aplica em até 1 min (vale por 15).`, 'bom');
    },
  });
}

// v13: decidir A/B/C. O botão leva só o NÚMERO da opção; o Mac relê o texto na própria mesa e grava
// com `mesa.py decidir` — o app não consegue registrar uma escolha que não estava entre as opções.
function pedirMesa(d, i) {
  const atual = (estado?.escritorio?.mesa?.decisoes || []).find((x) => x.id === d.id);
  if (!atual || !atual.opcoes?.[i]) return avisar('Essa decisão não está mais na foto — toque em atualizar.', 'ruim');
  const l = letraDe(atual.opcoes[i], i);
  abrirConfirma({
    tag: 'Vai para o Mac pela ponte cifrada',
    titulo: `Decidir pela opção ${l}?`,
    texto: `${atual.assunto} — ${String(atual.opcoes[i]).replace(/^\s*[A-Z]\)\s*/, '')}`,
    sim: `Decidir ${l}`,
    fazer: async () => {
      await decidir('mesa_decidir', [], '', { mesa_id: atual.id, opcao: i });
      enviados.set(`mesa:${atual.id}`, `opção ${l} enviada`);
      avisar(`Opção ${l} enviada — o Mac grava na mesa em até 1 min (vale por 15).`, 'bom');
    },
  });
}

let tAviso = null;
function avisar(txt, tipo = '', ms = 4200) {
  const a = $('#aviso');
  a.textContent = txt;
  a.className = `toast on ${tipo}`;
  clearTimeout(tAviso);
  tAviso = setTimeout(() => { a.className = 'toast'; }, ms);
}

// ── "Agora": linguagem humana; rodadas seguidas do mesmo cargo viram UMA linha ──
function desenharFeed() {
  const L = [];
  const grupos = [];
  (estado.execucoes || []).slice(0, 16).forEach((x) => {
    const ult = grupos[grupos.length - 1];
    const ok = x.rc === 0 && !x.timeout;
    if (ult && ult.x.cargo === x.cargo && ult.ok === ok) ult.n++;
    else grupos.push({ x, ok, n: 1 });
  });
  grupos.forEach(({ x, ok, n }) => {
    const o_que = n > 1 ? `terminou ${n} rodadas` : x.de === 'daemon' ? 'terminou uma rodada' : 'terminou um pedido';
    L.push({ t: segDesde(x.quando), av: iniciais(nomeCargo(x.cargo)), cls: ok ? 'ok' : 'erro',
      html: `<b>${esc(nomeCargo(x.cargo))}</b> ${o_que}${x.de === 'daemon' ? ' sozinho' : ''}`,
      meta: `${ha(segDesde(x.quando))} · ${dur(x.dur_s)} · <span class="${ok ? 'bom' : 'ruim'}">${ok ? 'deu certo' : 'falhou'}</span>`,
      abrir: () => abrirRodada(x) });
  });
  (estado.despachos || []).filter((d) => !FIM_DESPACHO.has(d.estado)).forEach((d) => L.push({
    t: segDesde(d.quando), av: iniciais(nomeCargo(d.cargo)), cls: 'vivo',
    html: `<b>${esc(nomeCargo(d.cargo))}</b> está trabalhando num pedido ${d.de === 'sessao' ? 'de uma sessão' : 'da frota'}`,
    meta: `começou ${ha(segDesde(d.quando))}`, abrir: () => abrirDespacho(d) }));
  (estado.despachos || []).filter((d) => d.estado === 'falhou').slice(0, 2).forEach((d) => L.push({
    t: segDesde(d.quando), av: iniciais(nomeCargo(d.cargo)), cls: 'erro',
    html: `Pedido para <b>${esc(nomeCargo(d.cargo))}</b> não foi concluído`, meta: ha(segDesde(d.quando)),
    abrir: () => abrirDespacho(d) }));
  const por = new Map();
  (estado.sessoes || []).forEach((s) => { const g = por.get(s.projeto) || []; g.push(s); por.set(s.projeto, g); });
  por.forEach((ss, proj) => {
    const sinal = Math.max(...ss.map((s) => s.ultimo_sinal));
    L.push({ t: agoraS() - sinal, av: String(proj).replace(/^\./, '').slice(0, 2), cls: agoraS() - sinal < 180 ? 'vivo' : '',
      html: ss.length > 1 ? `<b>${ss.length} sessões</b> trabalhando em ${esc(proj)}` : `<b>Uma sessão</b> trabalhando em ${esc(proj)}`,
      meta: `último sinal ${ha(agoraS() - sinal)}`, abrir: () => abrirSessoes(proj, ss) });
  });
  const top = L.sort((a, b) => a.t - b.t).slice(0, 8);
  $('#feed').innerHTML = top.length ? top.map((x) => linha({ ...x, abrir: abrivel(x.abrir) })).join('') : vazio('Nada aconteceu nas últimas horas.');
}

// ── núcleo compacto ─────────────────────────────────────────────────────
let nucleo = null, ultimaExec = null;
function desenharNucleo() {
  const ag = diretores();
  const vivos = ag.filter((a) => a.estado === 'vivo').length;
  $('#nucleo-leg').textContent = `${plural(ag.length, 'diretor', 'diretores')} · ${vivos ? `${vivos} trabalhando` : 'nenhum rodando'}`;
  nucleo.definir(ag);
  const nova = estado.execucoes?.[0]?.id;
  if (ultimaExec && nova && nova !== ultimaExec) nucleo.pulsar();
  ultimaExec = nova;
}

// ═════════════════════════════════ FROTA ═════════════════════════════════
function rDiretoria() {
  const ags = diretores();
  if (!ags.length) { $('#diretoria').innerHTML = falta('diretoria'); return; }
  $('#diretoria').innerHTML = `<div class="dir-grade">${ags.map((a) => {
    const d = a.d, ss = d.semanas || [];
    const temMin = ss.some((s) => s.minutos);
    const moeda = temMin ? 'minutos' : (ss.flatMap((s) => Object.keys(s.outras || {}))[0] || null);
    const val = (s) => (moeda === 'minutos' ? s.minutos : (s.outras || {})[moeda] || 0);
    const teto = Math.max(1, ...ss.map(val));
    const barras = ss.map((s) => `<i style="height:${Math.max(2, Math.round((val(s) / teto) * 26))}px"></i>`).join('');
    const ult = d.idade_h == null ? 'sem rodada ainda' : d.idade_h < 1 ? 'rodou agora há pouco' : `rodou ${horas(d.idade_h)}`;
    return `<button class="dir-cartao" type="button" data-abrir="${abrivel(() => abrirAgente(a))}">
      <span class="dir-topo"><span class="av ${CLS_ESTADO[a.estado] || ''}">${esc(iniciais(a.nome))}</span>
        <span class="dir-nome"><b>${esc(a.nome)}</b><small>${esc(SETOR[d.dep] || d.dep || '')}</small></span></span>
      <span class="dir-estado"><i class="ponto ${CLS_ESTADO[a.estado] || ''}"></i>${ESTADO_TXT[a.estado]}</span>
      <span class="mini" aria-hidden="true">${barras}</span>
      <span class="dir-meta">${d.rodadas ?? 0} rodadas · ${ult}${d.aguardando ? ` · ${d.aguardando} para julgar` : ''}</span>
    </button>`;
  }).join('')}</div>`;
  const vivos = ags.filter((a) => a.estado === 'vivo').length;
  chip('c-diretoria', vivos ? `${vivos} trabalhando` : ags.length);
}

function rRodadas() {
  const xs = estado.execucoes || [];
  const maxDur = Math.max(1, ...xs.map((x) => x.dur_s || 0));
  const falhas = xs.filter((x) => !(x.rc === 0 && !x.timeout)).length;
  $('#rodadas').innerHTML = xs.length ? listaCurta(xs.slice(0, 20).map((x) => {
    const ok = x.rc === 0 && !x.timeout;
    return linha({ av: iniciais(nomeCargo(x.cargo)), cls: ok ? 'ok' : 'erro',
      html: `<b>${esc(nomeCargo(x.cargo))}</b> ${x.de === 'daemon' ? 'rodou sozinho' : 'atendeu um pedido'}`,
      meta: `${ha(segDesde(x.quando))} · ${dur(x.dur_s || 0)} · <span class="${ok ? 'bom' : 'ruim'}">${ok ? 'deu certo' : 'falhou'}</span>${x.ensaio ? ' · ensaio' : ''}`,
      extra: `<span class="barra-dur" aria-hidden="true"><i style="width:${Math.max(2, Math.round(100 * (x.dur_s || 0) / maxDur))}%"></i></span>`,
      abrir: abrivel(() => abrirRodada(x)) });
  })) : vazio('Sem rodadas no log.');
  chip('c-rodadas', falhas ? plural(falhas, 'falha', 'falhas') : xs.length, falhas);
}

function rSessoes() {
  const ss = estado.sessoes || [];
  $('#sessoes').innerHTML = ss.length ? listaCurta(ss.map((s) => {
    const quieta = agoraS() - s.ultimo_sinal;
    return linha({ av: String(s.projeto || '?').replace(/^\./, '').slice(0, 2), cls: quieta < 180 ? 'vivo' : '',
      html: `Sessão em <b>${esc(s.projeto)}</b>`,
      meta: `aberta ${ha(agoraS() - s.inicio)} · último sinal ${ha(quieta)}${s.deploys ? ` · ${plural(s.deploys, 'deploy', 'deploys')}` : ''}`,
      abrir: abrivel(() => abrirSessoes(s.projeto, [s])) });
  })) : vazio('Nenhuma sessão com sinal nos últimos 45 min.');
  chip('c-sessoes', ss.length);
}

// ── organograma (v10–v14, agora na pele nova) ───────────────────────────
// Dono → J.A.R.V.I.S. → setor → cadeira (diretor titular) → equipe. Todo agente ganha cadeira:
// quem não está na tabela aparece no setor que a ficha dele declara, "sem cargo", respondendo ao
// J.A.R.V.I.S. — o desenho não inventa um chefe que a tabela não deu.
function ficha(linhas) {
  return `<dl class="ficha">${linhas.filter(([, v]) => v !== '' && v != null)
    .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
}
function cadeira(titulo, papel, cls = '', corpo = '', selo = '', ponto = '') {
  const cara = `${ponto ? `<i class="ponto ${ponto}"></i>` : ''}<span class="txt"><b>${esc(titulo)}</b><small>${esc(papel)}</small></span>`
    + (selo ? `<span class="selos">${selo}</span>` : '');
  return corpo
    ? `<details class="cadeira ${cls}"><summary>${cara}</summary>${corpo}</details>`
    : `<div class="cadeira so ${cls}">${cara}</div>`;
}
// v12: produção de UM agente. Fraca, para julgar e bloqueada são fatos diferentes.
function producao(p) {
  if (!p) return 'nenhuma rodada registrada em nome dele';
  return [`${p.rodadas} rodada(s)`, `${p.creditadas} creditada(s)`,
    p.fracas && `${p.fracas} fraca(s)`, p.aguardando && `${p.aguardando} para o dono julgar`,
    p.bloqueado && `${p.bloqueado} bloqueada(s) esperando o dono`,
    `última ${horas(p.ult_h)}`].filter(Boolean).join(' · ');
}
function filaDe(tarefas, nomes) {
  const t = tarefas.filter((x) => nomes.includes(x.dono));
  return {
    n: t.length, dono: t.filter((x) => x.depende === 'dono').length,
    txt: t.map((x) => `${x.id} (${x.depende === 'dono' ? 'espera o dono' : 'com o setor'}, ${x.dias ?? '?'} dias)`).join(', '),
  };
}
function poderes(a) {
  if (!a) return '';
  if (a.so_relatorio) return 'só relatório — não altera nada';
  return a.pode_editar ? 'pode editar arquivo' : 'escreve arquivo novo, não edita';
}
// v13: o que a régua MEDIU por semana. Minuto é minuto; as outras moedas numa linha própria.
const BARRA = '▁▂▃▄▅▆▇█';
const UNIDADE = { pessoa: 'pessoa(s)', defeito: 'defeito(s)', dinheiro: 'R$' };
function semanas(ss) {
  if (!ss || !ss.some((s) => s.n)) return { min: 'nenhuma rodada medida nas últimas 6 semanas', outras: '' };
  const teto = Math.max(...ss.map((s) => s.minutos), 1);
  const l = ss.map((s) => BARRA[Math.round((s.minutos / teto) * (BARRA.length - 1))]).join('');
  const min = ss.some((s) => s.minutos)
    ? `${l}  ${ss.map((s) => `${ddmm(s.inicio)}: ${s.minutos}`).join(' · ')} (min)`
    : 'nenhum minuto medido (as medidas deste cargo são em outra moeda)';
  const outras = ss.filter((s) => Object.keys(s.outras || {}).length).map((s) => `${ddmm(s.inicio)}: ${
    Object.entries(s.outras).map(([m, v]) => m === 'dinheiro'
      ? `R$ ${v.toLocaleString('pt-BR')}` : `${v} ${UNIDADE[m] || m}`).join(', ')}`).join(' · ');
  return { min, outras };
}
// v13: fila REAL de rascunhos de treino sem julgamento (linha do placar = julgado).
function filaReal(f) {
  if (!f) return 'SEM LEITURA do placar do treino';
  if (!f.parados.length) return `nenhum — os ${f.aguardando} rascunho(s) entregues já têm linha no placar`;
  return `${f.parados.length} sem linha no placar (de ${f.aguardando} entregues: ${f.julgados} julgados pelo placar`
    + (f.fechados ? `, ${f.fechados} fechados à mão como trocados ou descartados` : '') + ') · '
    + `idades em dias: ${f.parados.map((p) => p.dias ?? '?').join(', ')} · premissa: casamento por tipo `
    + 'e data; versão substituída (v2 trocada pela v3) segue contando como parada';
}

// Devolve o organograma E a lista de alertas (a faixa da v13–v15), que a aba Sistema mostra.
function organograma() {
  const e = estado.escritorio || {};
  const dir = e.diretoria || [];
  const ags = e.agentes || [];
  const mesa = e.mesa || null;               // null = SEM LEITURA, nunca "mesa limpa"
  const tarefas = mesa?.tarefas || [];
  const ficheiro = Object.fromEntries(ags.map((a) => [a.nome, a]));
  // v12: a ficha do agente DECLARA um setor; a tabela o SENTA em outro. Só acusa quando a ficha declarou.
  const divergentes = [];
  const diverge = (x, c) => {
    const a = ficheiro[x];
    if (!a || a.dep_origem !== 'declarado' || !a.dep || a.dep === c.dep) return '';
    divergentes.push(`${legivel(x)} (ficha: ${SETOR[a.dep] || a.dep} · tabela: ${SETOR[c.dep] || c.dep})`);
    return `<span class="pilula erro">ficha diz ${esc(SETOR[a.dep] || a.dep)}</span>`;
  };
  const sentados = new Set();
  const setores = {};
  const setor = (k) => (setores[SETOR[k] ? k : 'geral'] ??= { cargos: [], soltos: [] });
  for (const c of dir) {
    if (c.agente && c.agente !== '-') sentados.add(c.agente);
    for (const x of c.equipe || []) sentados.add(x);
    setor(c.dep).cargos.push(c);
  }
  for (const a of ags) if (!sentados.has(a.nome)) setor(a.dep).soltos.push(a);
  const mudos = dir.filter((c) => c.mudo === true);
  const vagas = dir.filter((c) => !c.agente || c.agente === '-');
  const soltos = Object.values(setores).flatMap((s) => s.soltos);

  let total = 0;
  const html = ORDEM_SETOR.filter((k) => setores[k]).map((k) => {
    const s = setores[k];
    let n = 0, ruim = 0;
    const cargos = s.cargos.map((c) => {
      const vago = !c.agente || c.agente === '-';
      const fila = filaDe(tarefas, [c.id, c.agente, ...(c.equipe || [])]);
      if (c.mudo === true) ruim++;
      n += vago ? 0 : 1;
      const sem = semanas(c.semanas);
      const corpo = ficha([
        ['função', c.funcao],
        ['pode sozinho', c.alcada],
        ['cadência', c.cadencia],
        ['última rodada', horas(c.idade_h) + (c.tol_h ? ` · tolera ${c.tol_h}h` : '')],
        // v11: entrega para o dono julgar não é fraca — um campo, um fato. É HISTÓRICO.
        ['rodadas', `${c.rodadas ?? 0} no total · ${c.fracas ?? 0} fraca(s)`
          + (c.aguardando ? ` · ${c.aguardando} entregue(s) para o dono julgar (histórico)` : '')
          + (c.bloqueado ? ` · ${c.bloqueado} bloqueada(s) esperando o dono decidir` : '')],
        ['para julgar agora', c.id === 'treino' ? filaReal(e.fila_julgar) : ''],
        ['minutos medidos por semana', sem.min],
        ['outras medidas por semana', sem.outras],
        ['o titular', vago ? '' : producao(c.por_agente?.[c.agente])],
        ['na mesa', fila.n ? fila.txt : (mesa ? 'nada aberto' : 'SEM LEITURA da mesa')],
        ['entrega', c.moeda],
        ['equipe', (c.equipe || []).map(legivel).join(', ') || 'nenhuma'],
        ['acesso', poderes(ficheiro[c.agente])],
        ['agente', vago ? '' : c.agente],
      ]);
      const selo = (c.mudo === true ? '<span class="pilula erro">mudo</span>'
        : c.mudo == null && !vago ? '<span class="pilula">sem régua</span>' : '')
        + (fila.dono ? `<span class="pilula aviso">${fila.dono} na mesa do dono</span>`
          : fila.n ? `<span class="pilula">${fila.n} na mesa</span>` : '')
        + (vago ? '' : diverge(c.agente, c));
      const ponto = vago ? 'erro' : c.mudo === true ? 'erro' : c.mudo === false ? 'ok' : '';
      const equipe = (c.equipe || []).map((x) => {
        n++;
        const p = c.por_agente?.[x];
        const fx = filaDe(tarefas, [x]);
        const sx = (p ? '' : '<span class="pilula">sem rodada</span>')
          + (fx.n ? `<span class="pilula${fx.dono ? ' aviso' : ''}">${fx.n} na mesa</span>` : '')
          + diverge(x, c);
        return `<li>${cadeira(legivel(x), 'responde a ' + legivel(c.agente), '', ficha([
          ['chefe', `${legivel(c.agente)} · ${cargo(c.nome)}`],
          ['setor faz', c.funcao],
          ['produção', producao(p)],
          ['na mesa', fx.n ? fx.txt : ''],
          ['acesso', poderes(ficheiro[x])],
          ['agente', x],
        ]), sx)}</li>`;
      }).join('');
      return `<li>${cadeira(cargo(c.nome), (vago ? 'VAGA' : legivel(c.agente)) + ' · responde ao J.A.R.V.I.S.',
        vago ? 'vaga' : '', corpo, selo, ponto)}${equipe ? `<ul>${equipe}</ul>` : ''}</li>`;
    }).join('');
    const sol = s.soltos.map((a) => {
      n++;
      return `<li>${cadeira(legivel(a.nome), 'sem cargo na diretoria · responde ao J.A.R.V.I.S.', 'solto', ficha([
        ['chefe', 'J.A.R.V.I.S. (sem cargo na diretoria)'],
        ['acesso', poderes(a)],
        ['agente', a.nome],
      ]))}</li>`;
    }).join('');
    total += n;
    return `<li><details class="setor"${ruim ? ' open' : ''}><summary>${esc(SETOR[k])}
      <span>${plural(n, 'cadeira', 'cadeiras')}${ruim ? ` · ${ruim} mudo(s)` : ''}</span></summary>
      <ul>${cargos}${sol}</ul></details></li>`;
  }).join('');

  const decis = mesa?.decisoes || [];
  const doDono = tarefas.filter((x) => x.depende === 'dono');
  const fj = e.fila_julgar;                  // null = SEM LEITURA
  const fc = e.feedback_clinico;             // null = SEM LEITURA (cache > 2h ou nunca medido)
  const velho = idadeMin() > DADO_VELHO_MIN;
  const alertas = [
    velho && ['ruim', `<b>Dado de ${idadeMin()} min:</b> o Mac pode ter parado de publicar — o que está aqui é foto velha`],
    fc?.parados?.length && ['ruim', `<b>${plural(fc.parados.length, 'feedback clínico', 'feedbacks clínicos')} com análise pronta e sem tratar há mais de 24 h:</b> `
      + esc(fc.parados.map((p) => `resposta ${p.resposta} (${p.idade_h} h)`).join(', '))],
    !fc && ['', '<b>Sem leitura do feedback clínico</b>'],
    fj?.parados?.length && ['espera', `<b>${plural(fj.parados.length, 'rascunho de treino', 'rascunhos de treino')} sem julgamento no placar</b> · o mais velho há ${esc(Math.max(...fj.parados.map((p) => p.dias || 0)))} dias`],
    !fj && ['', '<b>Sem leitura do placar do treino</b>'],
    (decis.length || doDono.length) && ['espera', `<b>Esperando o senhor decidir:</b> ${[
      decis.length && plural(decis.length, 'decisão na mesa', 'decisões na mesa'),
      doDono.length && plural(doDono.length, 'tarefa que depende do senhor', 'tarefas que dependem do senhor'),
    ].filter(Boolean).join(' · ')}`],
    !mesa && ['', '<b>Sem leitura da mesa de decisões</b>'],
    divergentes.length && ['ruim', `<b>${plural(divergentes.length, 'agente', 'agentes')} com setor divergente:</b> ${esc(divergentes.join('; '))}`],
    mudos.length && ['ruim', `<b>${plural(mudos.length, 'diretor mudo', 'diretores mudos')}:</b> ${esc(mudos.map((c) => legivel(c.agente)).join(', '))}`],
    vagas.length && ['ruim', `<b>${plural(vagas.length, 'cadeira vaga', 'cadeiras vagas')}:</b> ${esc(vagas.map((c) => cargo(c.nome)).join(', '))}`],
    soltos.length && ['', `<b>${plural(soltos.length, 'agente sem cargo', 'agentes sem cargo')}:</b> ${esc(soltos.map((a) => legivel(a.nome)).join(', '))}`],
  ].filter(Boolean);
  if (!mudos.length && !vagas.length) alertas.push(['bom', 'Nenhum diretor mudo, nenhuma cadeira vaga.']);

  const organo = !dir.length && !ags.length ? falta('diretoria') : `<div class="organo">
    ${cadeira('Dono', 'dono da empresa', 'topo')}
    <ul><li>${cadeira('J.A.R.V.I.S.', 'CEO · responde ao dono', 'topo',
      decis.length ? ficha([['decisões paradas', decis.map((d) => `${d.id} · ${d.assunto}`).join(' | ')], ['onde decidir', 'aba Mesa ou cartão na Hoje']]) : '',
      decis.length ? `<span class="pilula aviso">${plural(decis.length, 'decisão parada', 'decisões paradas')}</span>` : '')}
      <ul>${html}</ul></li></ul></div>
    <p class="nota">${plural(total, 'cadeira ocupada', 'cadeiras ocupadas')} · ${plural(ags.length, 'agente', 'agentes')} na frota · toque numa cadeira para ver a ficha.</p>`;
  return { organo, alertas, graves: alertas.filter(([g]) => g === 'ruim').length, total };
}

// ═════════════════════════════════ MESA ══════════════════════════════════
function rAprovacoes() {
  const ps = pendentes();
  $('#aprovacoes').innerHTML = ps.length ? ps.map((a) => {
    const env = enviados.get(`acao:${a.id}`);
    return `<article class="decisao${env ? ' cartao enviado' : ''}" style="padding:12px 0">
      <p class="cartao-topo"><span class="tipo aprovacao"><i></i>${esc(legivel(a.autor || '?'))}${a.cargo ? ` → ${esc(nomeCargo(a.cargo))}` : ''}</span>
        <span class="idade">${esc(env || ha(segDesde(a.quando)))}</span></p>
      <h3 style="font-size:15.5px;font-weight:550;line-height:1.35;overflow-wrap:anywhere">${esc(a.titulo)}</h3>
      ${a.simulado ? `<p class="g-texto"><b>Se aprovar:</b> ${esc(a.simulado)}</p>` : ''}
      ${a.reversao ? `<p class="g-texto"><b>Para desfazer:</b> ${esc(a.reversao)}</p>` : ''}
      <div class="botoes"><button class="btn primario" type="button" data-aprovar="${esc(a.id)}"${env ? ' disabled' : ''}>Aprovar</button>
        <button class="btn fantasma" type="button" data-rejeitar="${esc(a.id)}"${env ? ' disabled' : ''}>Rejeitar</button>
        <button class="btn suave" type="button" data-abrir="${abrivel(() => abrirAprovacao(a))}">Detalhes</button></div>
    </article>`;
  }).join('') : vazio('Nada esperando aprovação.');
  chip('c-aprovacoes', ps.length);
}

function rDecisoes() {
  const ds = estado.escritorio?.mesa?.decisoes;
  if (!ds) { $('#decisoes').innerHTML = falta('mesa'); chip('c-decisoes', '?'); return; }
  $('#decisoes').innerHTML = ds.length ? ds.map((d) => {
    const env = enviados.get(`mesa:${d.id}`);
    return `<article class="decisao${env ? ' cartao enviado' : ''}" style="padding:12px 0" data-mesa="${esc(d.id)}">
      <p class="cartao-topo"><span class="tipo"><i></i>Decisão</span><span class="idade${d.vencida_dias ? ' ruim' : ''}">${esc(env || (d.vencida_dias ? `prazo vencido há ${d.vencida_dias} dias` : ''))}</span></p>
      <h3 style="font-size:15.5px;font-weight:550;overflow-wrap:anywhere">${esc(d.assunto)}</h3>
      ${(d.opcoes || []).length ? `<div class="opcoes">${d.opcoes.map((o, i) => {
        const l = letraDe(o, i);
        const rec = d.recomendacao && d.recomendacao.trim().toUpperCase().startsWith(l);
        return `<button class="opcao${rec ? ' reco-sim' : ''}" type="button" data-opcao="${i}"${env ? ' disabled' : ''}><b>${l}</b><span>${esc(String(o).replace(/^\s*[A-Z]\)\s*/, ''))}</span>${rec ? '<small>recomendo</small>' : ''}</button>`;
      }).join('')}</div>` : '<p class="nota">Sem opções legíveis — decida no Mac.</p>'}
      ${d.recomendacao ? `<p class="nota">Recomendação do J.A.R.V.I.S.: ${esc(d.recomendacao)}</p>` : ''}
    </article>`;
  }).join('') : vazio('Nenhuma decisão aberta na mesa.');
  chip('c-decisoes', ds.length);
}

const TIPO_RASC = { montagem: 'Montagem de treino', ajuste: 'Ajuste de treino', atleta: 'Treino de atleta' };
function rJulgar() {
  const fj = estado.escritorio?.fila_julgar;
  if (!fj) { $('#julgar').innerHTML = falta('fila de julgamento'); chip('c-julgar', '?'); return; }
  const ps = fj.parados || [];
  $('#julgar').innerHTML = (ps.length ? listaCurta(ps.map((p) => linha({
    av: (TIPO_RASC[p.tipo] || p.tipo || '?').slice(0, 2), cls: p.dias > 30 ? 'erro' : '',
    html: `<b>${esc(TIPO_RASC[p.tipo] || p.tipo)}</b> esperando o seu olhar`,
    meta: `parado há ${esc(p.dias)} dias · entregue em ${esc(ddmm(p.quando || '0000-00-00'))}`,
  }))) : vazio('Nenhum rascunho de treino parado.'))
    + `<p class="nota">${filaReal(fj)}. Para julgar ou fechar um rascunho, peça no chat.</p>`;
  chip('c-julgar', ps.length);
}

const DEPENDE = { dono: 'depende do senhor', frota: 'depende da frota' };
function rTarefas() {
  const ts = estado.escritorio?.mesa?.tarefas;
  if (!ts) { $('#tarefas').innerHTML = falta('mesa'); chip('c-tarefas', '?'); return; }
  const doDono = ts.filter((t) => t.depende === 'dono').length;
  $('#tarefas').innerHTML = ts.length ? lista(ts.map((t) => linha({
    av: (SETOR[t.dono] || legivel(t.dono) || '?').slice(0, 2), cls: t.depende === 'dono' ? 'vivo' : '',
    html: `Tarefa do time de <b>${esc(SETOR[t.dono] || legivel(t.dono))}</b> · ${esc(DEPENDE[t.depende] || t.depende)}`,
    meta: `parada há ${esc(t.dias)} dias`,
    abrir: abrivel(() => abrirGaveta(`<p class="g-tipo">Tarefa da mesa</p><h2 class="g-titulo" id="gaveta-titulo">Time de ${esc(SETOR[t.dono] || legivel(t.dono))}</h2>
      <p class="g-funcao">${esc(DEPENDE[t.depende] || t.depende)} · parada há ${esc(t.dias)} dias</p>
      <p class="g-texto">O texto da tarefa fica na mesa do Mac: pode citar aluno, por isso não viaja para o celular.</p>
      <p class="g-sec">Código</p><div class="codigos"><div class="codigo"><span>${esc(t.id)}</span><span>dono ${esc(t.dono)}</span><span>depende ${esc(t.depende)}</span></div></div>`)),
  }))) + '<p class="nota">O texto de cada tarefa fica na mesa: pode citar aluno, por isso não vem para a tela.</p>'
    : vazio('Nenhuma tarefa aberta.');
  chip('c-tarefas', doDono ? `${doDono} com o senhor` : ts.length);
}

// ═════════════════════════════════ SISTEMA ═══════════════════════════════
function rSistema(o) {
  $('#alertas').innerHTML = `<ul class="alertas">${o.alertas.map(([g, h]) => `<li class="${g}">${h}</li>`).join('')}</ul>`;
  chip('c-alertas', o.graves ? plural(o.graves, 'grave', 'graves') : o.alertas.length, o.graves);

  const al = estado.escritorio?.alarmes?.acesos;
  const sinais = estado.escritorio?.sinais || [];
  if (!al) $('#alarmes').innerHTML = falta('alarmes');
  else {
    let h = al.length ? lista(al.map((a) => {
      const it = { tipo: 'alarme', rotulo: 'Alarme aceso', titulo: a.texto.split(' — ')[0], det: a.texto.split(' — ').slice(1).join(' — '), idade: `aceso há ${a.idade_h} h`, bruto: a };
      return linha({ av: '!', cls: a.nivel >= 2 ? 'erro' : 'aviso', html: `<b>${esc(it.titulo)}</b>`,
        meta: `nível ${esc(a.nivel)} · aceso há ${esc(a.idade_h)} h`, abrir: abrivel(() => abrirItem(it)) });
    })) : vazio('Nenhum alarme aceso.');
    if (sinais.length) h += `<p class="sub-t">Sinais do plantão</p>${lista(sinais.map((s) => linha({
      av: s.grau === 'grave' ? '!' : '·', cls: s.grau === 'grave' ? 'erro' : 'aviso',
      html: esc(s.texto || s.curto), meta: esc((s.quem || []).join(' · ')) })))}`;
    $('#alarmes').innerHTML = h;
  }
  chip('c-alarmes', al?.length, al?.length);

  const e = estado.escritorio || {};
  const p = e.placar, c = e.corpo;
  let h = '';
  if (p) {
    const nums = [['agentes', 'agentes'], ['skills', 'skills'], ['rotinas_ativas', 'rotinas'], ['launchd', 'serviços'], ['hooks', 'hooks'], ['producao', 'em produção']];
    h += `<div class="g-nums" style="margin-top:0">${nums.map(([k, r]) => `<div><b>${esc(p[k] ?? '—')}</b><span>${r}</span></div>`).join('')}</div>`;
  } else h += falta('placar');
  if (c) h += `<p class="sub-t">O Mac agora</p><div class="pilulas"><span class="pilula ${c.pico_c > 85 ? 'erro' : ''}">pico ${esc(c.pico_c)} °C</span><span class="pilula">média ${esc(c.media_c)} °C</span><span class="pilula ${c.mem_livre_pct < 15 ? 'erro' : ''}">${esc(c.mem_livre_pct)}% de memória livre</span><span class="pilula">${esc(c.swap_usado_gb)} GB de swap</span></div>`;
  if (e.resumo?.texto) h += `<p class="sub-t">Resumo da casa</p><p class="g-texto" style="margin-top:0">${esc(e.resumo.texto)}</p>`;
  if (e.medido_hhmm) h += `<p class="nota">Medido às ${esc(e.medido_hhmm)}.</p>`;
  $('#casa').innerHTML = h;

  const r = e.rotinas;
  if (!r?.ativas) { $('#rotinas').innerHTML = falta('rotinas'); chip('c-rotinas', '?'); }
  else {
    const ord = [...r.ativas].sort((a, b) => (b.atrasada - a.atrasada) || (b.nunca_rodou - a.nunca_rodou) || ((b.ultima_ts || 0) - (a.ultima_ts || 0)));
    const atras = r.ativas.filter((x) => x.atrasada).length;
    $('#rotinas').innerHTML = listaCurta(ord.map((x) => linha({
      av: x.nome.slice(0, 2), cls: x.atrasada ? 'erro' : x.nunca_rodou ? 'aviso' : 'ok',
      html: `<b>${esc(x.nome)}</b>${x.atrasada ? ` <span class="pilula erro">atrasada ${esc(x.atraso_h)} h</span>` : ''}${x.nunca_rodou ? ' <span class="pilula">nunca rodou</span>' : ''}`,
      meta: `última ${esc(x.ultima || '—')}`,
      abrir: abrivel(() => abrirGaveta(`<p class="g-tipo">Rotina agendada</p><h2 class="g-titulo" id="gaveta-titulo">${esc(x.nome)}</h2>
        <p class="g-funcao">Última rodada ${esc(x.ultima || '—')}${x.atrasada ? ` · atrasada ${esc(x.atraso_h)} h` : ''}</p>
        <p class="g-sec">Código</p><div class="codigos"><div class="codigo"><span>cron ${esc(x.cron)}</span>${x.defasagem_h != null ? `<span>defasagem ${esc(x.defasagem_h)} h</span>` : ''}</div></div>`)),
    })));
    chip('c-rotinas', atras ? `${atras} atrasada${atras > 1 ? 's' : ''}` : r.ativas.length, atras);
  }

  const l = e.launchd;
  if (!l) { $('#launchd').innerHTML = falta('launchd'); chip('c-launchd', '?'); return; }
  const ruim = (x) => (x.permanente ? !x.vivo : (x.exit !== 0 || !!x.estado_falha));
  const ordL = [...l].sort((a, b) => (ruim(b) - ruim(a)) || String(a.nome).localeCompare(b.nome));
  const nRuim = l.filter(ruim).length;
  $('#launchd').innerHTML = listaCurta(ordL.map((x) => {
    const txt = x.permanente ? (x.vivo ? 'de pé' : 'caído') : ruim(x) ? 'última saída com erro' : (x.vivo ? 'rodando agora' : 'última saída ok');
    return linha({ av: (SETOR[x.dep] || x.dep || '?').slice(0, 2), cls: ruim(x) ? 'erro' : x.vivo ? 'vivo' : 'ok',
      html: `<b>${esc(x.nome)}</b> <span class="pilula ${ruim(x) ? 'erro' : ''}">${txt}</span>`,
      meta: `${esc(SETOR[x.dep] || x.dep || '')}${x.permanente ? ' · fica sempre ligado' : ''}`,
      abrir: abrivel(() => abrirGaveta(`<p class="g-tipo">Serviço do Mac · ${esc(SETOR[x.dep] || x.dep || '')}</p>
        <h2 class="g-titulo" id="gaveta-titulo">${esc(x.nome)}</h2><p class="g-funcao">${txt}${x.permanente ? ' · fica sempre ligado' : ''}</p>
        <p class="g-sec">Código</p><div class="codigos"><div class="codigo"><span>${esc(x.nome)}</span><span>${x.vivo ? `PID ${esc(x.pid)}` : 'parado'}</span><span class="${x.exit === 0 ? 'r-ok' : 'r-erro'}">exit ${esc(x.exit)}</span>${x.estado_falha ? `<span class="r-erro">${esc(x.estado_falha)}</span>` : ''}</div></div>`)) });
  }));
  chip('c-launchd', nRuim ? `${nRuim} com problema` : `${l.filter((x) => x.vivo).length} vivos`, nRuim);
}

// ═════════════════════════════════ ACESSOS ═══════════════════════════════
function rAcessos() {
  const cs = estado.capacidades || [];
  const extra = new Map((estado.escritorio?.agentes || []).map((a) => [a.nome, a]));
  const amplos = cs.filter((c) => c.amplo).length;
  $('#capacidades').innerHTML = cs.length ? `<p class="nota" style="margin-top:0">Cada agente nasce sem acesso e só recebe o que precisa. Acesso amplo fica em destaque.</p>` +
    listaCurta(cs.map((c) => {
      const x = extra.get(c.nome) || {};
      return linha({ av: c.nome.slice(0, 2), cls: c.amplo ? 'erro' : 'ok',
        html: `<b>${esc(legivel(c.nome))}</b> ${c.amplo ? '<span class="pilula erro">acesso amplo</span>' : `<span class="pilula">${c.n_tools} ferramentas</span>`}${x.so_relatorio ? ' <span class="pilula">só relatório</span>' : x.pode_editar ? ' <span class="pilula vivo">pode editar</span>' : ''}`,
        meta: `${esc(SETOR[c.dep] || c.dep || '—')}${c.negados?.length ? ` · ${plural(c.negados.length, 'servidor negado', 'servidores negados')}` : ''}`,
        abrir: abrivel(() => abrirGaveta(`<p class="g-tipo">Acesso · ${esc(SETOR[c.dep] || c.dep || '—')}</p>
          <h2 class="g-titulo" id="gaveta-titulo">${esc(legivel(c.nome))}</h2>
          <p class="g-funcao">${c.amplo ? 'Acesso amplo: carrega o catálogo inteiro.' : `${c.n_tools} ferramentas liberadas.`}${x.so_relatorio ? ' Só relatório.' : ''}${x.bash_contorna ? ' O terminal permite contornar a promessa de só relatório.' : ''}</p>
          <p class="g-sec">Ferramentas</p><div class="pilulas">${(c.tools || []).map((t) => `<span class="pilula mono">${esc(t)}</span>`).join('')}</div>
          <p class="g-sec">Código</p><div class="codigos"><div class="codigo"><span>${esc(c.nome)}</span><span>${esc(x.nivel_escrita || '')}</span></div></div>`)) });
    })) : falta('agentes');
  chip('c-capacidades', amplos ? plural(amplos, 'amplo', 'amplos') : cs.length, amplos);
  const cfg = lido(CFG);
  $('#aparelho').textContent = `App ${VERSAO_APP} neste ${aparelho()}, lendo ${cfg ? `${cfg.dono}/${cfg.repo}` : '—'}. `
    + 'Decisões saem cifradas e assinadas; o Mac recusa decisão repetida ou com mais de 15 min.';
}

// ═══════════════════════ AS 8 MELHORIAS (02/12, espelho do painel do Mac 11d8445) ═══════════════════════
// Tudo que GRAVA sai pela mesma ponte cifrada de sempre (`decidir`): ordem, autonomia e visita.
// Nenhum caminho novo, nenhum texto de pedido/dossiê na tela (pode citar aluno ou lead).

// ── selo: o que espera o senhor, no ícone do app, no título e na aba Hoje ──
function desenharSelo() {
  const n = esperando().total;
  document.title = n ? `(${n}) Escritório` : 'Escritório';
  $('#m-hoje').textContent = n ? (n > 99 ? '99+' : String(n)) : '';
  $('#m-hoje').setAttribute('aria-label', n ? `${n} esperando o senhor` : '');
  // Badging API: existe no app instalado na tela de início (iOS 16.4+). Sem ela, fica só o selo da aba.
  try {
    if (n && navigator.setAppBadge) navigator.setAppBadge(n).catch(() => {});
    else if (!n && navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {});
  } catch { /* aparelho sem o recurso */ }
}

// ── "Enquanto o senhor estava fora" ─────────────────────────────────────
// Some no "Entendi" (guardado pelo `desde`: uma ausência nova volta a mostrar).
const FORA_VISTO = 'escritorio.fora.visto';
const nomeQuem = (q) => {
  const dir = estado?.escritorio?.diretoria || [];
  const d = dir.find((x) => x.id === q) || dir.find((x) => x.agente === q);
  return d ? cargo(d.nome) : legivel(q || '?');
};
function desenharFora() {
  const F = estado.enquanto_fora, sec = $('#p-fora');
  const f = F?.feito || {};
  const novidade = F && ((f.execucoes_ok || 0) + (f.acoes_aplicadas || 0) + (F.n_falhou || 0) + (F.n_esperando || 0)) > 0;
  if (!novidade || lido(FORA_VISTO) === F.desde) { sec.hidden = true; sec.innerHTML = ''; return; }
  const quando = new Date(F.desde * 1000);
  const hoje = new Date().toDateString() === quando.toDateString();
  const hora = quando.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const desde = F.origem === 'sem-carimbo'
    ? `nas últimas ${Math.round(F.horas)} h · sem registro da sua última visita`
    : `desde ${hoje ? 'hoje' : quando.toLocaleDateString('pt-BR', { weekday: 'long' })} às ${hora} · ${Math.round(F.horas)} h fora`;
  const item = (x, cls) => linha({
    av: iniciais(nomeQuem(x.quem)) || '?', cls,
    html: `<b>${esc(nomeQuem(x.quem))}</b> ${esc(x.texto === 'despacho falhou' ? 'não concluiu um pedido' : String(x.texto || '').replace(/^saiu com rc=\d+$/, 'teve uma rodada que saiu com erro'))}${x.novo ? ' <span class="pilula vivo">novo</span>' : ''}`,
    meta: `${ha(segDesde(x.quando))} · ${x.tipo === 'despacho' ? 'pedido' : x.tipo === 'execucao' ? 'rodada' : 'aprovação'}`,
    abrir: abrivel(() => abrirChave(`${x.tipo}:${x.id}`)),
  });
  const LIM = 3;
  const porAg = Object.entries(f.por_agente || {}).sort((a, b) => b[1] - a[1]);
  sec.innerHTML = `<div class="secao-topo"><h2 id="t-fora">Enquanto o senhor estava fora</h2></div>
    <p class="fora-desde">${esc(desde)}</p>
    <p class="fora-lead"><b>${f.execucoes_ok || 0}</b> rodada${f.execucoes_ok === 1 ? '' : 's'} terminaram bem${f.acoes_aplicadas ? ` · <b>${f.acoes_aplicadas}</b> aç${f.acoes_aplicadas === 1 ? 'ão aplicada' : 'ões aplicadas'}` : ''}${f.minutos_devolvidos ? ` · <b>${f.minutos_devolvidos} min</b> devolvidos` : ''}${F.n_falhou ? ` · <span class="ruim"><b>${F.n_falhou}</b> falharam</span>` : ''}${F.n_esperando ? ` · <b>${F.n_esperando}</b> esperando o senhor${F.n_esperando_novos ? ` (${F.n_esperando_novos} novas)` : ''}` : ''}.</p>
    ${porAg.length ? `<div class="pilulas fora-quem">${porAg.slice(0, 6).map(([a, n]) => `<span class="pilula">${esc(nomeQuem(a))} · ${n}</span>`).join('')}</div>` : ''}
    ${F.n_falhou ? `<p class="sub-t">O que falhou</p>${lista(F.falhou.slice(0, LIM).map((x) => item(x, 'erro')))}${F.n_falhou > LIM ? `<p class="nota">e mais ${F.n_falhou - LIM} em Frota → Rodadas.</p>` : ''}` : ''}
    ${F.n_esperando ? `<p class="sub-t">Esperando o senhor</p>${lista(F.esperando.slice(0, LIM).map((x) => item(x, 'vivo')))}${F.n_esperando > LIM ? `<p class="nota">e mais ${F.n_esperando - LIM} na Mesa.</p>` : ''}` : ''}
    <div class="botoes"><button class="btn fantasma" type="button" id="fora-ok">Entendi</button></div>`;
  sec.hidden = false;
  $('#fora-ok').addEventListener('click', () => { guardar(FORA_VISTO, F.desde); sec.hidden = true; });
}

// abre o lugar certo a partir de uma chave do servidor ("despacho:P…", "acao:A…", "execucao:P…"…)
function abrirChave(k) {
  const i = k.indexOf(':'), tipo = k.slice(0, i), id = k.slice(i + 1);
  if (tipo === 'despacho') { const d = (estado.despachos || []).find((x) => x.id === id); if (d) return abrirDespacho(d); }
  if (tipo === 'execucao') { const x = (estado.execucoes || []).find((y) => y.id === id); if (x) return abrirRodada(x); }
  if (tipo === 'acao') return irPara('mesa', 's-aprovacoes');
  if (tipo === 'decisao') return irPara('mesa', 's-decisoes');
  if (tipo === 'tarefa') return irPara('mesa', 's-tarefas');
  if (tipo === 'alarme') return irPara('sistema');
  avisar('Esse item já saiu das últimas leituras do escritório.');
}

// ── modo foco: só o urgente (regra do servidor, estado.foco) ─────────────
const FOCO = 'escritorio.foco';
let foco = lido(FOCO) === true;
const urgPorChave = () => new Map((estado?.foco || []).filter((f) => f.urgente).map((f) => [f.chave, f]));
// o cartão da mesa usa "mesa:D…"; o servidor chama a mesma coisa de "decisao:D…"
const chaveServidor = (k) => k.replace(/^mesa:/, 'decisao:');
function aplicarFoco() {
  document.body.classList.toggle('modo-foco', foco);
  const b = $('#b-foco');
  b.setAttribute('aria-pressed', String(foco));
  b.setAttribute('aria-label', foco ? 'Sair do modo foco' : 'Modo foco: mostrar só o urgente');
}
function alternarFoco() {
  foco = !foco;
  guardar(FOCO, foco);
  verTodos = false;
  aplicarFoco();
  if (areaAtual !== 'hoje') irPara('hoje'); else scrollTo(0, 0);
  if (estado) desenharCartoes();
  avisar(foco ? 'Modo foco: só o urgente.' : 'Foco desligado: tudo de volta.', '', 1800);
}

// ── dar uma ordem: pela ponte, com `acao: ordem` (o Mac grava de qual aparelho veio) ──
const enviadasOrdem = [];   // o que saiu NESTA abertura; o Mac aplica em até 1 min
function rOrdem() {
  const f = $('#form-ordem');
  const dir = estado.escritorio?.diretoria || [];
  f.hidden = !dir.length;
  if (!dir.length) return;
  if (document.activeElement !== f.cargo && f.cargo.options.length !== dir.length + 1) {
    const v = f.cargo.value;
    f.cargo.innerHTML = '<option value="">Escolha o diretor…</option>'
      + dir.map((c) => `<option value="${esc(c.id)}">${esc(cargo(c.nome))}</option>`).join('');
    f.cargo.value = v;
  }
  $('#ordens-enviadas').innerHTML = enviadasOrdem.map((o) => linha({
    av: iniciais(nomeCargo(o.cargo)), cls: 'vivo',
    html: `Ordem a <b>${esc(nomeCargo(o.cargo))}</b> enviada`,
    meta: `${o.hora} · o Mac aplica em até 1 min (vale por 15) · depois aparece em Rodadas`,
  })).join('');
}
function prepararOrdem(cargoId) {
  fecharGaveta();
  irPara('frota', 'p-ordem');
  const f = $('#form-ordem');
  if (cargoId) f.cargo.value = cargoId;
}
function confirmarOrdem(cargoId, texto) {
  const d = (estado.escritorio?.diretoria || []).find((x) => x.id === cargoId);
  if (!d) return avisar('Escolha um diretor da lista.', 'ruim');
  texto = String(texto || '').trim();
  if (texto.length < 15) return avisar('Ordem curta demais: escreva ao menos 15 caracteres, para ninguém precisar adivinhar.', 'ruim', 5200);
  const equipe = (d.equipe || []).filter((x) => x && x !== '-');
  abrirConfirma({
    tag: 'Vai executar de verdade · pela ponte cifrada',
    titulo: `Mandar para ${cargo(d.nome)}?`,
    texto: `Quem recebe: ${d.agente}${equipe.length ? ` (com ${equipe.join(', ')})` : ''}. A ordem vira um pedido já aprovado pelo senhor, do iPhone, e passa pela cerca dos irreversíveis antes de rodar.\n\n“${texto}”`,
    sim: 'Mandar a ordem',
    fazer: async () => {
      await decidir('ordem', [], '', { cargo: d.id, texto });
      enviadasOrdem.unshift({ cargo: d.id, hora: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) });
      $('#form-ordem').texto.value = '';
      avisar(`Ordem enviada ao ${cargo(d.nome)} — o Mac aplica em até 1 min (vale por 15).`, 'bom', 5200);
    },
  });
}

// ── placar e autonomia (estado.placar, estado.autonomia) ────────────────
const TIPO_ACAO = { dinheiro: 'dinheiro', destrutivo: 'apagar ou destruir', contato: 'falar com aluno ou lead', infra: 'infraestrutura', conserto: 'conserto', investigacao: 'investigação', outro: 'outros' };
const autoEnviada = new Map();   // "agente|tipo" (ou "geral") → texto: pedido já saiu nesta abertura
// Estado de UM par (agente, tipo). Quem decide é o servidor; a tela só traduz.
function estadoAuto(agente, t) {
  const A = estado.autonomia || {};
  if ((A.revogados || []).some((r) => r.agente === agente && r.tipo === t.tipo)) return { k: 'revogado', txt: 'revogado pelo senhor', cls: 'erro' };
  if (t.automatico) return { k: 'auto', txt: 'automático', cls: 'vivo' };
  const passaria = t.elegivel || (A.pares_que_passariam || []).some((r) => r.agente === agente && r.tipo === t.tipo);
  if (passaria) return { k: 'candidato', txt: A.ligada ? 'candidato' : 'candidato · autonomia desligada', cls: 'ok' };
  return { k: 'manual', txt: A.ligada ? 'manual' : 'desligada', cls: '', porque: t.bloqueio || '' };
}
const placarDe = (nome) => (estado.placar?.agentes || []).find((a) => a.agente === nome);
// quem responde por este agente: o próprio diretor, ou "time do Diretor X"
function chefeDe(ag) {
  const dir = estado.escritorio?.diretoria || [];
  const d = dir.find((x) => x.agente === ag);
  if (d) return cargo(d.nome);
  const t = dir.find((x) => (x.equipe || []).includes(ag));
  return t ? `time do ${cargo(t.nome)}` : '';
}
function rPlacar() {
  const P = estado.placar, A = estado.autonomia;
  if (!P) { $('#placar').innerHTML = falta(estado.extras_erro?.placar || 'placar'); chip('c-placar', '?', true); return; }
  const pr = P.premissas || {};
  const regra = `Só vira automático o par com ${Math.round((pr.corte ?? 0.9) * 100)}% de chance de aceite acima de ${Math.round((pr.base_aceite ?? 0.8) * 100)}%`;
  let cab;
  if (A) {
    const quando = A.ligada_em ? `${ddmm(A.ligada_em)} ${String(A.ligada_em).slice(11, 16)}` : '';
    const nAuto = (A.pares_automaticos || []).length, nPass = (A.pares_que_passariam || []).length;
    const env = autoEnviada.get('geral');
    cab = `<div class="auto-cab">
      <span class="pilula ${A.ligada ? 'vivo' : ''}">autonomia ${A.ligada ? 'ligada' : 'desligada'}</span>
      ${A.ligada ? `<button class="btn fantasma mini-btn" type="button" data-auto="desligar"${env ? ' disabled' : ''}>${env ? esc(env) : 'Desligar'}</button>` : ''}
      <p class="auto-cab-txt">${A.ligada ? `Ligada${quando ? ` em ${esc(quando)}` : ''} pelo terminal do Mac${A.ligada_por ? ` (${esc(String(A.ligada_por).split('@').pop())})` : ''}. ` : ''}${regra}. Nunca: ${(A.nunca || []).map((t) => esc(TIPO_ACAO[t] || t)).join(', ')}. ${nAuto ? `<b>${plural(nAuto, 'par automático', 'pares automáticos')}</b>.` : nPass ? `${plural(nPass, 'par passaria', 'pares passariam')}.` : 'Hoje nenhum par passa.'}</p>
    </div>`;
  } else cab = falta(estado.extras_erro?.autonomia || 'autonomia');
  const ags = [...(P.agentes || [])].sort((a, b) => (b.propostas - a.propostas) || (b.execucoes - a.execucoes));
  const linhas = ags.map((p) => {
    const falhas = (p.falhas_execucao || 0) + (p.falhas_acao || 0);
    const pares = (p.por_tipo || []).map((t) => ({ t, st: estadoAuto(p.agente, t) }));
    const auto = pares.filter((x) => x.st.k === 'auto'), cand = pares.filter((x) => x.st.k === 'candidato');
    const autoTxt = auto.length ? `automático: ${auto.map((x) => TIPO_ACAO[x.t.tipo] || x.t.tipo).join(', ')}`
      : cand.length ? `candidato: ${cand.map((x) => TIPO_ACAO[x.t.tipo] || x.t.tipo).join(', ')}` : '';
    const chefe = chefeDe(p.agente);
    return linha({
      av: legivel(p.agente).slice(0, 2), cls: auto.length ? 'vivo' : cand.length ? 'ok' : falhas ? 'erro' : '',
      html: `<b>${esc(legivel(p.agente))}</b>${chefe ? ` <span class="mudo">· ${esc(chefe)}</span>` : ''}
        <span class="pl-aceite">aceite ${p.aceite ? `<b>${esc(p.aceite.texto)}</b>` : '<span class="mudo">sem julgamento seu ainda</span>'}</span>`,
      meta: `${plural(p.propostas, 'proposta', 'propostas')}${p.automaticas ? ` (${p.automaticas} pela alçada)` : ''} · ${p.minutos_devolvidos || 0} min devolvidos · <span class="${falhas ? 'ruim' : ''}">${plural(falhas, 'falha', 'falhas')}</span> em ${p.execucoes || 0}${autoTxt ? ` · <span class="pilula ${auto.length ? 'vivo' : 'ok'}">${esc(autoTxt)}</span>` : ''}`,
      abrir: abrivel(() => abrirAgenteSolto(p.agente)),
    });
  });
  $('#placar').innerHTML = `${cab}${linhas.length ? listaCurta(linhas, 8) : vazio('Nenhum agente com proposta ou rodada medida.')}
    <p class="nota">Aceite conta só o julgamento do senhor; a faixa diz quanto ainda é incerto. Toque num agente para ver por tipo de ação e revogar. Premissas: base ${Math.round((pr.base_aceite ?? 0.8) * 100)}%, corte ${Math.round((pr.corte ?? 0.9) * 100)}%.</p>`;
  chip('c-placar', ags.length);
}
function blocoPlacar(nomes) {
  if (!estado.placar) return `<p class="g-sec">Placar</p>${falta(estado.extras_erro?.placar || 'placar')}`;
  const ps = nomes.map(placarDe).filter(Boolean);
  if (!ps.length) return '<p class="g-sec">Placar</p><p class="g-texto">Nenhuma proposta nem rodada medida para este time ainda.</p>';
  return `<p class="g-sec">Placar e autonomia</p>${ps.map((p) => {
    const falhas = (p.falhas_execucao || 0) + (p.falhas_acao || 0);
    return `<div class="g-placar">
      <p class="g-placar-t"><b>${esc(legivel(p.agente))}</b></p>
      <p class="g-placar-l">aceite <b>${p.aceite ? esc(p.aceite.texto) : 'sem julgamento seu ainda'}</b> · ${plural(p.propostas, 'proposta', 'propostas')}${p.automaticas ? ` (${p.automaticas} pela alçada)` : ''} · ${p.minutos_devolvidos || 0} min devolvidos · <span class="${falhas ? 'ruim' : ''}">${plural(falhas, 'falha', 'falhas')}</span> em ${p.execucoes || 0} execuções</p>
      ${(p.por_tipo || []).length ? `<ul class="auto-lista">${p.por_tipo.map((t) => {
        const st = estadoAuto(p.agente, t);
        const env = autoEnviada.get(`${p.agente}|${t.tipo}`);
        const bt = env ? `<span class="pilula aviso">${esc(env)}</span>`
          : st.k === 'auto' ? `<button class="btn fantasma mini-btn" type="button" data-auto="revogar" data-ag="${esc(p.agente)}" data-tp="${esc(t.tipo)}">Revogar</button>`
          : st.k === 'revogado' ? `<button class="btn suave mini-btn" type="button" data-auto="restaurar" data-ag="${esc(p.agente)}" data-tp="${esc(t.tipo)}">Desfazer revogação</button>` : '';
        return `<li><span class="auto-tipo">${esc(TIPO_ACAO[t.tipo] || t.tipo)}</span>
          <span class="auto-aceite">${t.aceite ? esc(t.aceite.texto) : `${t.propostas} sem julgamento`}</span>
          <span class="pilula ${st.cls}">${esc(st.txt)}</span>${bt}
          ${st.porque ? `<small class="auto-porque">${esc(st.porque)}</small>` : ''}</li>`;
      }).join('')}</ul>` : ''}
    </div>`;
  }).join('')}`;
}
function confirmarAutonomia(operacao, agente, tipo) {
  const T = TIPO_ACAO[tipo] || tipo, nome = legivel(agente || '');
  const txt = {
    revogar: [`Revogar a autonomia de ${nome} em ${T}?`, 'As próximas propostas desse tipo voltam a esperar o seu julgamento. O que já rodou fica como está.', 'Revogar', true],
    restaurar: [`Desfazer a revogação de ${nome} em ${T}?`, 'O par volta a seguir a régua: só vira automático se continuar passando na conta de aceite.', 'Desfazer', false],
    desligar: ['Desligar a autonomia inteira?', 'Nenhuma proposta passa sozinha; tudo volta a esperar o senhor. Religar só pelo terminal do Mac (gestao.py autonomia ligar) — o app não liga.', 'Desligar', true],
  }[operacao];
  if (!txt) return;
  abrirConfirma({
    tag: 'Grava de verdade · autonomia · pela ponte cifrada', titulo: txt[0], texto: txt[1], sim: txt[2], perigo: txt[3],
    fazer: async () => {
      await decidir('autonomia', [], '', operacao === 'desligar' ? { operacao } : { operacao, agente, tipo });
      const chave = operacao === 'desligar' ? 'geral' : `${agente}|${tipo}`;
      autoEnviada.set(chave, `${operacao === 'revogar' ? 'revogação' : operacao === 'restaurar' ? 'desfazer' : 'desligar'} enviado`);
      avisar('Enviado — o Mac grava em até 1 min (vale por 15).', 'bom');
      if ($('#gaveta').classList.contains('on')) fecharGaveta();
    },
  });
}

// ── dossiês: só o ÍNDICE vem pela ponte (tipo, data, agente). O texto cita aluno: fica no Mac ──
const ROT_DOSSIE = { RENOVACOES: 'Renovações', DIETA: 'Dieta', DIETAS: 'Dietas', BRIEFING: 'Briefing', FEEDBACK: 'Feedback', OUTRO: 'Outro' };
function blocoDossies(nomes) {
  const ds = (estado.dossies || []).filter((x) => nomes.includes(x.agente)).sort((a, b) => String(b.data).localeCompare(String(a.data)));
  if (!ds.length) return '<p class="g-sec">Dossiês</p><p class="g-texto">Nenhum dossiê deste time.</p>';
  return `<p class="g-sec">Dossiês <span class="g-cont">${ds.length}</span></p>
    <p class="nota">Aqui só o título e a data. O conteúdo fica no Mac: pode citar aluno, então não viaja pela ponte. Abra no painel do Mac, na gaveta deste diretor.</p>
    <ul class="lista g-dossies">${ds.slice(0, 12).map((x) => `<li class="lin">
      <span class="av">${esc((ROT_DOSSIE[x.tipo] || x.tipo || '?').slice(0, 2))}</span>
      <span class="txt"><b>${esc(ROT_DOSSIE[x.tipo] || x.tipo)}</b><span class="meta">${esc(ddmm(String(x.data || '0000-00-00')))} · ${esc(legivel(x.agente || ''))}</span></span></li>`).join('')}</ul>
    ${ds.length > 12 ? `<p class="nota">Mostrando os 12 mais novos de ${ds.length}.</p>` : ''}`;
}

// agente fora da diretoria (ex.: analista-cripto) também tem gaveta: placar + dossiês
function abrirAgenteSolto(nome) {
  const dir = (estado.escritorio?.diretoria || []).find((x) => x.agente === nome || (x.equipe || []).includes(nome));
  if (dir) { const ag = diretores().find((a) => a.id === dir.id); if (ag) return abrirAgente(ag); }
  abrirGaveta(`<p class="g-tipo">Agente · fora da diretoria</p><h2 class="g-titulo" id="gaveta-titulo">${esc(legivel(nome))}</h2>
    <p class="g-funcao">Não responde a nenhum diretor: recebe pedido direto pela frota.</p>
    ${blocoPlacar([nome])}${blocoDossies([nome])}`);
}

// ── visita: o app abriu → o Mac carimba (é o "desde" do "enquanto o senhor estava fora") ──
// No máximo uma a cada 10 min (mesma régua de "visita nova" do servidor): cada uma é um commit no ramo.
const VISTO_ULT = 'escritorio.visto.ultimo';
async function avisarVisita() {
  const ult = Number(lido(VISTO_ULT, 0));
  if (Date.now() - ult < 10 * 60 * 1000) return;
  try { await decidir('visto', []); guardar(VISTO_ULT, Date.now()); } catch { /* visita é carimbo, não decisão: falhar não atrapalha o uso */ }
}

// ═════════════════════════════════ GAVETA ════════════════════════════════
function abrirGaveta(html) {
  $('#gaveta-corpo').innerHTML = html;
  $('#veu').hidden = false;
  requestAnimationFrame(() => { $('#veu').classList.add('on'); $('#gaveta').classList.add('on'); });
  $('#gaveta').setAttribute('aria-hidden', 'false');
  $('#gaveta').scrollTop = 0;
  $('#gaveta').focus();
}
function fecharGaveta() {
  $('#veu').classList.remove('on'); $('#gaveta').classList.remove('on');
  $('#gaveta').setAttribute('aria-hidden', 'true');
  nucleo?.soltar();
  $('#dica-nucleo').classList.remove('on');
  setTimeout(() => { $('#veu').hidden = true; }, PARADO ? 0 : 220);
}

function codigoExec(x) {
  const ok = x.rc === 0 && !x.timeout;
  return `<div class="codigo"><span>${esc(x.id)}</span><span>${esc(String(x.quando).replace('T', ' ').slice(0, 16))}</span>
    <span>${esc(x.agente)}</span><span class="${ok ? 'r-ok' : 'r-erro'}">rc ${esc(x.rc)}${x.timeout ? ' timeout' : ''}</span><span>${dur(x.dur_s)} · ${esc(x.via || '')}</span></div>`;
}

function abrirAgente(ag) {
  const d = ag.d;
  const ss = d.semanas || [];
  // barras na moeda que o cargo MEDE: minuto se houver; senão a primeira outra (pessoa, defeito, R$)
  const temMin = ss.some((s) => s.minutos);
  const moeda = temMin ? 'minutos' : (ss.flatMap((s) => Object.keys(s.outras || {}))[0] || null);
  const valor = (s) => (moeda === 'minutos' ? s.minutos : (s.outras || {})[moeda] || 0);
  const teto = Math.max(...ss.map(valor), 1);
  const UN = { minutos: 'Minutos devolvidos', pessoa: 'Pessoas', defeito: 'Defeitos achados', dinheiro: 'Reais' };
  const exs = (estado.execucoes || []).filter((x) => x.cargo === d.id).slice(0, 6);
  const equipe = [d.agente, ...(d.equipe || [])].filter((x) => x && x !== '-').map(legivel).join(', ');
  const fila = filaDe(estado.escritorio?.mesa?.tarefas || [], [d.id, d.agente, ...(d.equipe || [])]);
  abrirGaveta(`
    <p class="g-tipo">Diretor · ${esc(SETOR[d.dep] || d.dep)}</p>
    <h2 class="g-titulo" id="gaveta-titulo">${esc(ag.nome)}</h2>
    <p class="g-funcao">${esc(d.funcao || '')}</p>
    <div class="pilulas">
      <span class="pilula ${CLS_ESTADO[ag.estado] || ''}">${ESTADO_TXT[ag.estado]}</span>
      <span class="pilula">última rodada ${d.idade_h == null ? '—' : d.idade_h < 1 ? 'agora há pouco' : horas(d.idade_h)}</span>
      <span class="pilula">cadência ${esc(d.cadencia || '—')}</span>
      ${fila.dono ? `<span class="pilula aviso">${fila.dono} na mesa do senhor</span>` : ''}
    </div>
    <div class="g-nums">
      <div><b>${d.rodadas ?? 0}</b><span>rodadas</span></div>
      <div><b>${d.aguardando ?? 0}</b><span>entregues p/ julgar</span></div>
      <div><b>${d.fracas ?? 0}</b><span>fracas</span></div>
    </div>
    <p class="g-sec">${moeda ? `${UN[moeda] || moeda} por semana` : 'Medição por semana'}</p>
    ${moeda ? `<div class="barras">${ss.map((s) => `<div><em>${valor(s) || ''}</em><i style="height:${Math.max(3, (valor(s) / teto) * 58)}px"></i><span>${ddmm(s.inicio)}</span></div>`).join('')}</div>`
      : '<p class="g-texto">Nenhuma rodada medida nas últimas 6 semanas.</p>'}
    ${d.id === 'treino' ? `<p class="g-sec">Para julgar agora</p><p class="g-texto">${esc(filaReal(estado.escritorio?.fila_julgar))}</p>` : ''}
    <p class="g-sec">O titular</p><p class="g-texto">${esc(producao(d.por_agente?.[d.agente]))}</p>
    <p class="g-sec">Quem trabalha aqui</p><p class="g-texto">${esc(equipe || 'cadeira vaga')}</p>
    <p class="g-sec">Últimas rodadas</p>
    <div class="codigos">${exs.length ? exs.map(codigoExec).join('') : '<p class="g-texto">Nenhuma nas últimas 40 execuções.</p>'}</div>
    ${blocoPlacar([d.agente, ...(d.equipe || [])])}
    ${blocoDossies([d.agente, ...(d.equipe || [])])}
    <div class="botoes g-rodape-acoes"><button class="btn fantasma" type="button" data-g-ordem="${esc(d.id)}">Dar uma ordem a este diretor</button></div>
    <details class="alcada"><summary>O que este cargo pode e não pode fazer</summary><p>${esc(d.alcada || '—')}</p></details>`);
}
function abrirRodada(x) {
  const ok = x.rc === 0 && !x.timeout;
  abrirGaveta(`<p class="g-tipo">Rodada · ${x.de === 'daemon' ? 'sozinho' : 'a pedido'}</p>
    <h2 class="g-titulo" id="gaveta-titulo">${esc(nomeCargo(x.cargo))}</h2>
    <p class="g-funcao">${esc(legivel(x.agente || ''))} · ${ha(segDesde(x.quando))}</p>
    <div class="pilulas"><span class="pilula ${ok ? 'ok' : 'erro'}">${ok ? 'deu certo' : 'falhou'}</span>
      <span class="pilula">durou ${dur(x.dur_s || 0)}</span>${x.espera_min != null ? `<span class="pilula">esperou ${esc(x.espera_min)} min na fila</span>` : ''}
      ${x.ensaio ? '<span class="pilula">ensaio</span>' : ''}${x.estourou_turnos ? '<span class="pilula erro">estourou os turnos</span>' : ''}</div>
    <p class="g-sec">Código da rodada</p><div class="codigos">${codigoExec(x)}</div>`);
}
// O texto do pedido NÃO vem para o celular (pode citar lead — decisão da v15); só o estado.
function abrirDespacho(d) {
  abrirGaveta(`<p class="g-tipo">Pedido à frota</p><h2 class="g-titulo" id="gaveta-titulo">${esc(nomeCargo(d.cargo))}</h2>
    <p class="g-funcao">${d.de === 'sessao' ? 'Pedido de uma sessão de trabalho' : 'Pedido da frota'} · ${ha(segDesde(d.quando))} · ${esc(d.estado)}</p>
    <p class="g-texto">O texto do pedido e o resultado ficam no painel do Mac: podem citar lead ou aluno.</p>
    <p class="g-sec">Código</p><div class="codigos"><div class="codigo"><span>${esc(d.id)}</span><span>${esc(d.quando)}</span><span>de ${esc(d.de)}</span>${d.por ? `<span>${esc(d.por)}</span>` : ''}</div></div>`);
}
function abrirSessoes(proj, ss) {
  abrirGaveta(`<p class="g-tipo">Sessões</p><h2 class="g-titulo" id="gaveta-titulo">${esc(proj)}</h2>
    <p class="g-funcao">${plural(ss.length, 'sessão', 'sessões')} com sinal nos últimos 45 min.</p>
    <div class="codigos">${ss.map((s) => `<div class="codigo"><span>${esc(s.sid)}</span><span>aberta ${ha(agoraS() - s.inicio)}</span><span>sinal ${ha(agoraS() - s.ultimo_sinal)}</span>${s.deploys ? `<span>${s.deploys} deploy</span>` : ''}</div>`).join('')}</div>`);
}
function abrirAprovacao(b) {
  abrirGaveta(`<p class="g-tipo">Aprovação · de ${esc(legivel(b.autor || '?'))}</p><h2 class="g-titulo" id="gaveta-titulo">${esc(b.titulo)}</h2>
    <p class="g-funcao">${b.cargo ? `Para ${esc(nomeCargo(b.cargo))}` : 'Sem cargo: ninguém assume'} · ${ha(segDesde(b.quando))}</p>
    ${b.tarefa ? `<p class="g-sec">O que a frota vai fazer</p><p class="g-texto">${esc(b.tarefa)}</p>` : ''}
    ${b.simulado ? `<p class="g-sec">Se aprovar</p><p class="g-texto">${esc(b.simulado)}</p>` : ''}
    ${b.reversao ? `<p class="g-sec">Para desfazer</p><p class="g-texto">${esc(b.reversao)}</p>` : ''}
    <div class="codigos"><div class="codigo"><span>${esc(b.id)}</span><span>${esc(b.acao || '')}</span><span>${esc(b.quando || '')}</span></div></div>`);
}
function abrirItem(it) {
  if (it.tipo === 'falha') return abrirChave(it.chave);
  const b = it.bruto || {};
  if (it.tipo === 'aprovacao') return abrirAprovacao(b);
  if (it.tipo === 'alarme' && b.id) {
    return abrirGaveta(`<p class="g-tipo">Alarme aceso · nível ${esc(b.nivel)}</p><h2 class="g-titulo" id="gaveta-titulo">${esc(it.titulo)}</h2>
      <p class="g-funcao">${esc(it.det)}</p><div class="pilulas"><span class="pilula erro">${esc(it.idade)}</span></div>
      <p class="g-texto">O alarme baixa sozinho quando a sonda volta a passar, ou por ordem do senhor no chat.</p>
      <p class="g-sec">Prova</p><div class="codigos"><div class="codigo"><span>${esc(b.id)}</span><span>rc ${esc(b.ultimo_rc)}</span></div></div>
      ${b.prova?.texto ? `<pre class="codigo" style="white-space:pre-wrap;display:block">${esc(b.prova.texto.slice(0, 1200))}</pre>` : ''}`);
  }
  if (it.tipo === 'clinico') {
    return abrirGaveta(`<p class="g-tipo">Feedback clínico</p><h2 class="g-titulo" id="gaveta-titulo">${esc(it.titulo)}</h2>
      <p class="g-funcao">A análise já está pronta; falta o senhor tratar. Abra no painel do aluno.</p>
      <div class="codigos">${(b.parados || []).map((p) => `<div class="codigo"><span>resposta ${esc(p.resposta)}</span><span>${esc(p.idade_h)} h</span></div>`).join('')}</div>`);
  }
  if (it.tipo === 'decisao') return irPara('mesa', 's-decisoes');
  abrirGaveta(`<p class="g-tipo">${esc(it.rotulo)}</p><h2 class="g-titulo" id="gaveta-titulo">${esc(it.titulo)}</h2>
    <p class="g-funcao">${esc(it.det || '')}</p>${b.id ? `<div class="codigos"><div class="codigo"><span>${esc(b.id)}</span></div></div>` : ''}`);
}

// ═════════════════════════════════ ÁREAS ═════════════════════════════════
const AREAS = {
  hoje: null,
  frota: ['Frota', 'Diretoria, organograma, rodadas e sessões.'],
  mesa: ['Mesa', 'O que espera o senhor: aprovações, decisões e tarefas.'],
  sistema: ['Sistema', 'Alertas, alarmes, rotinas e serviços do Mac.'],
  acessos: ['Acessos', 'Quem pode usar o quê, e este aparelho.'],
};
let areaAtual = 'hoje';
function irPara(area, ancora) {
  if (!(area in AREAS)) area = 'hoje';
  areaAtual = area;
  document.querySelectorAll('.tela').forEach((t) => { t.hidden = t.dataset.tela !== area; });
  document.querySelectorAll('.aba').forEach((a) => {
    const on = a.dataset.aba === area;
    a.classList.toggle('ativa', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  desenharTopo();
  fecharGaveta();
  if (area === 'hoje') nucleo?.ligar();
  if (ancora) {
    const alvo = document.getElementById(ancora);
    if (alvo) requestAnimationFrame(() => alvo.scrollIntoView({ behavior: PARADO ? 'auto' : 'smooth', block: 'start' }));
  } else scrollTo(0, 0);
}

function desenharTopo() {
  const d = new Date();
  const h = d.getHours();
  const data = d.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
  const A = AREAS[areaAtual];
  $('#saudacao').textContent = A ? A[0] : `${h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'}, senhor.`;
  $('#data').textContent = A ? A[1] : data.charAt(0).toUpperCase() + data.slice(1);
}

// ═════════════════════════════════ PINTAR ════════════════════════════════
function pintar() {
  abridores = [];
  pintarIdade();
  desenharTopo();
  aplicarFoco();
  desenharSelo();
  desenharFora();
  desenharNumeros();
  desenharCartoes();
  desenharFeed();
  desenharNucleo();
  rOrdem();
  rDiretoria();
  rPlacar();
  const o = organograma();
  $('#organo').innerHTML = o.organo;
  chip('c-organo', o.total);
  rRodadas();
  rSessoes();
  rAprovacoes();
  rDecisoes();
  rJulgar();
  rTarefas();
  rSistema(o);
  rAcessos();
  const w = esperando();
  $('#m-mesa').textContent = w.total ? String(w.total) : '';
  $('#m-sistema').textContent = o.graves ? String(o.graves) : '';
}

async function recarregar() {
  if (!chaves) return trancar();
  adiarTrancamento();
  avisar('Buscando…', '', 8000);
  try {
    estado = await cofre.decifrar(await baixar('estado.json', 'estado'), chaves.cifra, cofre.AAD_ESTADO);
    pintar();
    avisar('Atualizado.', 'bom', 1600);
  } catch (err) { avisar(err.message, 'ruim'); }
}

// ── amarração ─────────────────────────────────────────────────────────────
addEventListener('DOMContentLoaded', () => {
  mostrar(lido(CFG) ? 'trava' : 'config');

  $('#form-config').addEventListener('submit', (ev) => {
    ev.preventDefault();
    guardar(CFG, { dono: $('#dono').value.trim(), repo: $('#repo').value.trim(), token: $('#token').value.trim() });
    zerarTrava();   // saída de emergência de uma espera longa: custa redigitar o token
    $('#token').value = '';
    pintarVersao();
    mostrar('trava');
  });

  const msgTrava = (txt, tipo = '') => { $('#aviso-trava').textContent = txt; $('#aviso-trava').className = `msg ${tipo}`; };
  $('#form-trava').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const campo = $('#senha');
    msgTrava('Abrindo…');
    try {
      await abrir(campo.value);
      campo.value = '';
      $('#medida').hidden = true;
      $('#dica').hidden = true;
      msgTrava('');
      mostrar('painel');
      irPara('hoje');
      pintar();
      nucleo.ligar();
      avisarVisita();   // carimbo da visita: sem await, não segura a tela
    } catch (err) {
      campo.value = '';
      $('#medida').hidden = true;   // a medida é da tentativa ATUAL; velha mente
      // Nem espera nem falha de rede são tentativa de senha: não podem gastar tentativa.
      if (err.espera) return msgTrava(err.message, 'ruim');
      if (err.github) {
        $('#dica').textContent = err.dica || '';
        $('#dica').hidden = !err.dica;
        return msgTrava(err.message, 'ruim');
      }
      const t = contarErro();
      const restam = LIMITE_ERROS - t.erros;
      msgTrava(restam > 0 ? `${err.message} — ${restam} tentativa(s) antes da espera` : err.message, 'ruim');
    }
  });

  // um listener só para tudo que abre gaveta; e os botões da Mesa
  $('#painel').addEventListener('click', (ev) => {
    const ab = ev.target.closest('[data-abrir]');
    if (ab && !ev.target.closest('.gaveta')) return abridores[Number(ab.dataset.abrir)]?.();
    const ap = ev.target.closest('[data-aprovar],[data-rejeitar]');
    if (ap) {
      const id = ap.dataset.aprovar || ap.dataset.rejeitar;
      const a = pendentes().find((x) => x.id === id);
      if (a) confirmarAcao(a, ap.dataset.aprovar ? 'aprovar' : 'rejeitar', ap.closest('article'));
      return;
    }
    const au = ev.target.closest('#placar [data-auto]');
    if (au) return confirmarAutonomia(au.dataset.auto);
    const op = ev.target.closest('#decisoes [data-opcao]');
    if (op) {
      const d = (estado?.escritorio?.mesa?.decisoes || []).find((x) => x.id === op.closest('[data-mesa]').dataset.mesa);
      if (d) pedirMesa(d, Number(op.dataset.opcao));
    }
  });
  $('#painel').addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    const ab = ev.target.closest('.lin[data-abrir]');
    if (ab) abridores[Number(ab.dataset.abrir)]?.();
  });

  // dentro da gaveta (o conteúdo é trocado a cada abertura: ouvinte delegado no corpo)
  $('#gaveta-corpo').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-auto],[data-g-ordem]');
    if (!b) return;
    if (b.dataset.auto) return confirmarAutonomia(b.dataset.auto, b.dataset.ag, b.dataset.tp);
    if (b.dataset.gOrdem) return prepararOrdem(b.dataset.gOrdem);
  });
  $('#b-foco').addEventListener('click', alternarFoco);
  $('#form-ordem').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.currentTarget;
    confirmarOrdem(f.cargo.value, f.texto.value);
  });

  $('#confirma-nao').addEventListener('click', fecharConfirma);
  $('#confirma').addEventListener('click', (ev) => { if (ev.target.id === 'confirma') fecharConfirma(); });
  $('#confirma-sim').addEventListener('click', async () => {
    if (!pendente) return;
    const precisaMotivo = !$('#confirma-motivo').hidden;
    const motivo = $('#confirma-motivo').value.trim();
    if (precisaMotivo && !motivo) { $('#confirma-motivo').focus(); return avisar('Escreva o motivo — o Mac registra isso.', 'ruim'); }
    adiarTrancamento();
    $('#confirma-sim').disabled = true;
    try {
      await pendente(motivo);
      fecharConfirma();
      pintar();
    } catch (err) {
      $('#confirma-sim').disabled = false;
      avisar('Não consegui enviar: ' + err.message, 'ruim', 7000);
    }
  });

  document.querySelectorAll('.aba').forEach((a) => a.addEventListener('click', () => irPara(a.dataset.aba)));
  $('#fechar-gaveta').addEventListener('click', fecharGaveta);
  $('#veu').addEventListener('click', fecharGaveta);
  $('#recarregar').addEventListener('click', recarregar);
  $('#trancar').addEventListener('click', trancar);
  $('#reconfigurar').addEventListener('click', () => mostrar('config'));
  $('#reconfigurar2').addEventListener('click', () => { trancar(); mostrar('config'); });
  for (const ev of ['click', 'keydown', 'pointerdown']) addEventListener(ev, () => chaves && adiarTrancamento());
  setInterval(pintarIdade, 30000);

  const dica = $('#dica-nucleo');
  nucleo = Nucleo.criar($('#nucleo'), {
    deveAnimar: () => !$('#painel').hidden && areaAtual === 'hoje' && !!chaves,
    aoPassar(ag, x, y) {
      if (!ag) { dica.classList.remove('on'); return; }
      dica.innerHTML = `${esc(ag.nome)}<small>${ESTADO_TXT[ag.estado]}${ag.d.idade_h != null ? ` · rodou ${horas(ag.d.idade_h)}` : ''}</small>`;
      dica.style.left = `${Math.min(Math.max(x, 90), dica.parentElement.clientWidth - 90)}px`; dica.style.top = `${y}px`;
      dica.classList.add('on');
    },
    aoClicar(ag) { abrirAgente(ag); },
  });

  // ── o campo que se explica ──────────────────────────────────────────────
  // Só o TAMANHO e a FORMA de chegada, nunca o conteúdo. Um salto de vários caracteres num
  // único evento não é digitação humana: é o iOS preenchendo por cima com a senha guardada.
  const campoSenha = $('#senha');
  const medida = $('#medida');
  let anterior = 0;
  campoSenha.addEventListener('input', () => {
    const n = campoSenha.value.length;
    const salto = n - anterior;
    anterior = n;
    medida.hidden = n === 0;
    medida.textContent = n === 0 ? ''
      : salto > 1 ? `${n} caractere(s) — preenchido de uma vez, não digitado. `
                  + 'Se você não colou, foi o iOS: apague a senha guardada em '
                  + 'Ajustes > Apps > Senhas e digite de novo.'
                  : `${n} caractere(s)`;
  });
  campoSenha.addEventListener('focus', () => { anterior = campoSenha.value.length; });

  function pintarVersao() {
    const c = lido(CFG);
    $('#versao').textContent = c ? `App ${VERSAO_APP} — lendo ${c.dono}/${c.repo}` : `App ${VERSAO_APP}`;
  }
  pintarVersao();

  if ('serviceWorker' in navigator) {
    // Casca nova assumiu → recarrega UMA vez para mostrar a versão nova já nesta abertura.
    // Só com o painel fechado: a chave vive na memória, recarregar com ele aberto obrigaria
    // a digitar a senha de novo no meio de uma decisão.
    const tinha = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (tinha && $('#painel').hidden) location.reload();
    });
    navigator.serviceWorker.register('sw.js').then((r) => r.update()).catch(() => {});
  }
});
