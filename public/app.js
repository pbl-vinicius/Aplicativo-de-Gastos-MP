const DIA = 86400000;
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const CURTOS = MESES.map(m => m.slice(0, 3));
const fmt = n => Number(n || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt0 = n => Math.round(Number(n || 0)).toLocaleString('pt-BR');
const brl = n => (n < 0 ? '-' : '') + 'R$\u00a0' + fmt(Math.abs(n));
const brl0 = n => (Math.round(n) < 0 ? '-' : '') + 'R$\u00a0' + fmt0(Math.abs(n));
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const $ = id => document.getElementById(id);
const dm = iso => Number(iso.slice(8, 10)) + ' ' + CURTOS[Number(iso.slice(5, 7)) - 1];
const nomeMes = chave => MESES[Number(chave.slice(5, 7)) - 1];
const mesAno = chave => nomeMes(chave) + ' de ' + chave.slice(0, 4);
const somarMeses = (chave, n) => new Date(Date.UTC(+chave.slice(0, 4), +chave.slice(5, 7) - 1 + n, 1)).toISOString().slice(0, 7);
const hojeISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const plural = (n, um, varios) => n + ' ' + (n === 1 ? um : varios);
// "1.234,50", "1234,5" e "1.234" viram número; vazio vira null.
function lerValor(txt) {
  let s = String(txt == null ? '' : txt).replace(/[^\d.,]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}
const paraCampo = n => (n == null ? '' : Number(n).toLocaleString('pt-BR', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }));

let dados = null;          // resposta de /api/dashboard
let calc = null;           // números para os gráficos do mês atual
let doMes = null;          // lançamentos do mês atual, prontos para mostrar
let vista = null;          // mês aberto na aba Gastos (o atual ou um passado)
let limites = {};
let categoriasLista = [];
let abaAtual = 'home';
let telaAtual = null;      // tela interna aberta: { id, titulo, arg, antes }
let atualizando = false;
const porId = new Map();   // lançamentos já mostrados, para abrir a edição

async function api(caminho, metodo = 'GET', corpo) {
  let res;
  try { res = await fetch('/api' + caminho, { method: metodo, ...(corpo ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) } : {}) }); }
  catch { throw new Error('Sem conexão. Tente de novo.'); }
  const r = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(r.error || 'Não deu certo. Tente de novo.');
  return r;
}

// ── Ícones ───────────────────────────────────────────
const ic = nome => `<svg class="ic" aria-hidden="true"><use href="/icones.svg#i-${nome}"/></svg>`;
const SETA = ic('caret-right');
const APARENCIA = {
  'moradia': 'house-line', 'serviços básicos': 'lightning', 'casa': 'armchair',
  'comida fora': 'fork-knife', 'mercado': 'shopping-cart-simple',
  'carro (gasolina/estac/pedágio)': 'gas-pump', 'transporte por app': 'taxi', 'viagens': 'airplane-tilt',
  'médicos': 'first-aid-kit', 'remédios': 'pill', 'beleza': 'scissors', 'academia': 'barbell',
  'presentes': 'gift', 'ajuda ong': 'hand-heart', 'ajuda família': 'users-three', 'pets': 'paw-print',
  'assinaturas': 'arrows-clockwise', 'estudos': 'graduation-cap', 'trabalho': 'briefcase',
  'compra varejo': 'tote-simple', 'lazer': 'confetti',
  'outros': 'dots-three', 'outras': 'dots-three', 'sem categoria': 'question',
};
const aparencia = categoria => APARENCIA[String(categoria || 'sem categoria').toLowerCase()] || 'tag';
const bola = (icone, extra = '') => `<span class="bola">${extra}${ic(icone)}</span>`;
// Anel fino em volta do ícone: quanto já foi.
const anel = pct => `<svg class="anel" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22.75" pathLength="100" stroke-dasharray="${Math.max(0, Math.min(100, pct))} 200"/></svg>`;
// "Carro (gasolina/estac/pedágio)" cabe na tela como "Carro".
const curta = nome => String(nome || '').replace(/ \(.*\)$/, '');
function aparenciaDoBem(b) {
  const n = b.nome.toLowerCase(), tem = r => r.test(n);
  if (b.tipo === 'reserva') return 'umbrella-simple';
  if (tem(/casa|apart|im[oó]vel/)) return 'house-simple';
  if (tem(/carro|moto/)) return 'car-profile';
  if (tem(/coinbase|bitcoin|cripto/)) return 'currency-btc';
  if (tem(/caixinha|cofrinho|poupan/)) return 'piggy-bank';
  if (tem(/etf|a[cç][oõ]es|fundo/)) return 'chart-line-up';
  if (b.tipo === 'investimento') return tem(/pago|cdb|renda/) ? 'hand-coins' : 'coins';
  return 'flag';
}

// ── Navegação ────────────────────────────────────────────────
const TELAS = {
  home: () => renderHome(), gastos: () => renderGastos(), metas: () => renderMetas(), investir: () => renderInvestir(),
  lista: () => renderLista(), caixa: () => renderCaixa(), plano: () => renderPlano(), limites: () => renderLimites(), analise: () => renderAnalise(), contas: () => renderContas(), bem: () => renderBem(), ajustes: () => renderAjustes(),
  categorias: () => carregarCategorias(), pendencias: () => atualizarSino(),
};
function mostrar(id) {
  document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === 'view-' + id));
  $('view-' + id).scrollTop = 0;
  document.querySelector('.app').dataset.tela = id;
  desenharTopo();
}
function goMain(id) {
  if (id === abaAtual && !telaAtual && dados) return $('view-' + id).scrollTo({ top: 0, behavior: 'smooth' }); // tocar de novo volta ao começo
  abaAtual = id; telaAtual = null;
  document.querySelectorAll('.tab').forEach(b => { b.classList.toggle('on', b.dataset.tab === id); b.setAttribute('aria-current', b.dataset.tab === id ? 'page' : 'false'); });
  mostrar(id);
  desenhar();
}
function openSub(id, titulo, arg) {
  telaAtual = { id, titulo, arg, antes: telaAtual, rolagem: document.querySelector('.panel.active').scrollTop };
  mostrar(id);
  desenhar();
}
// Volta para o mesmo ponto da tela de onde saiu.
async function goBack() {
  const { antes, rolagem } = telaAtual, id = antes ? antes.id : abaAtual;
  telaAtual = antes;
  mostrar(id);
  await desenhar();
  $('view-' + id).scrollTop = rolagem;
}
function desenharTopo() {
  const sub = Boolean(telaAtual);
  $('topo-esq').innerHTML = sub ? `<button class="redondo" onclick="goBack()" aria-label="Voltar">${ic('arrow-left')}</button>`
    : `<button class="foto" onclick="openSub('mais','Mais')" aria-label="Mais: chat, simulação, categorias e ajustes"><img src="/icons/fotos.png" alt=""/></button>`;
  $('topo-dir').innerHTML = sub ? '' : `<button class="redondo leve${atualizando ? ' gira' : ''}" id="atualizar" onclick="atualizar()" aria-label="Atualizar">${ic('arrows-clockwise')}</button><button class="redondo" onclick="openSub('pendencias','Para conferir')" aria-label="Para conferir">${ic('bell')}${nPend + nAvisos ? '<i></i>' : ''}</button>`;
}

// Desenha a tela aberta. "de novo" busca os números outra vez, sem apagar o que está na tela.
async function desenhar(deNovo) {
  const id = telaAtual ? telaAtual.id : abaAtual, alvo = $(id + '-body');
  if (!dados && alvo) alvo.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  try {
    const primeira = !dados;
    await buscarDados(deNovo);
    if (primeira || deNovo) conferir();
    lembrarContas();
    if (TELAS[id] && (telaAtual ? telaAtual.id : abaAtual) === id) await TELAS[id]();
  } catch (e) {
    if (alvo) alvo.innerHTML = `<div class="loading"><span class="erro">${esc(e.message)}</span><button class="chip" onclick="desenhar(true)">Tentar de novo</button></div>`;
  }
}


let toastTimer;
function toast(msg, desfazer) {
  const t = $('toast');
  t.textContent = msg;
  if (desfazer) {
    const b = document.createElement('button');
    b.textContent = 'Desfazer';
    b.onclick = async () => { t.classList.remove('on'); try { await desfazer(); await desenhar(true); toast('Desfeito'); } catch (e) { toast(e.message); } };
    t.append(b);
  }
  t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), desfazer ? 7000 : 3500);
}

// ── Dados ────────────────────────────────────────────────────
let carregando = null;
function buscarDados(deNovo) {
  if (dados && !deNovo) return Promise.resolve(dados);
  if (!carregando || deNovo) {
    const pedido = (async () => {
      const [d, m, r] = await Promise.all([api('/dashboard'), api('/metas').catch(() => limites), api('/recorrentes')]);
      dados = d; limites = m; recorrentes = r.itens;
      calc = calcular(d);
      doMes = montarVista({ mes: d.mesChave, transacoes: d.transacoes, vr: d.comprasVR, total: d.totalGasto }, true);
      if (!vista || vista.atual) vista = doMes;
      return dados;
    })();
    carregando = pedido;
    pedido.catch(() => {}).finally(() => { if (carregando === pedido) carregando = null; });
  }
  return carregando;
}
async function categorias() {
  if (!categoriasLista.length) categoriasLista = (await api('/categorias')).categorias || [];
  return categoriasLista;
}
const opcoesCategoria = (atual, vazio) => `<option value="">${vazio}</option>` + categoriasLista.map(c => `<option value="${esc(c)}"${c === atual ? ' selected' : ''}>${esc(c)}</option>`).join('');

// Um mês pronto para a aba Gastos.
function montarVista({ mes, transacoes, vr, total }, atual) {
  // "quando" é o dia da compra ou, nos fixos e assinaturas, o dia da cobrança.
  const pronto = t => ({ ...t, quando: t.data || t.cobrado || '' }), tx = transacoes.filter(t => t.valor).map(t => ({ ...pronto(t), categoria: String(t.categoria || '').trim() || 'Sem categoria' }));
  // Do mais novo para o mais antigo; depois o que ainda vai cair e o que não tem dia marcado.
  const hoje = hojeISO(), ordem = t => (!t.quando ? 2 : t.quando > hoje ? 1 : 0);
  const emOrdem = l => l.sort((a, b) => ordem(a) - ordem(b) || (ordem(a) === 1 ? a.quando.localeCompare(b.quando) : b.quando.localeCompare(a.quando)) || (b.id || 0) - (a.id || 0));
  // O vale é outro dinheiro: as compras dele têm a sua própria parte e não se misturam ao extrato.
  const lista = emOrdem([...tx]), vale = emOrdem(vr.map(pronto));
  [...lista, ...vale].forEach(t => { if (t.id) porId.set(t.id, t); });
  const soma = {}, eventos = {};
  tx.forEach(t => { soma[t.categoria] = (soma[t.categoria] || 0) + t.valor; if (t.evento) eventos[t.evento] = (eventos[t.evento] || 0) + t.valor; });
  const ordenado = Object.entries(soma).map(([nome, valor]) => ({ nome, valor })).sort((a, b) => b.valor - a.valor);
  const cats = ordenado.filter(c => c.valor > 0);
  return {
    mes, atual, total, tx, lista, vale, cats, positivos: cats.reduce((s, c) => s + c.valor, 0),
    eventos: Object.entries(eventos).map(([nome, valor]) => ({ nome, valor })).sort((a, b) => b.valor - a.valor),
  };
}

// ── Peças das telas ──────────────────────────────────────────
const maiuscula = t => /^i[A-Z]/.test(t) ? t : t.charAt(0).toUpperCase() + t.slice(1); // iCloud e iPhone ficam como são
const selo = (texto, tipo = '') => `<span class="selo ${tipo}">${texto}</span>`;
// Título, o número que manda na tela e uma linha de explicação.
const heroi = (titulo, valor, legenda = '', classe = valor.length > 9 ? 'longo' : '') => `<header class="heroi"><h1>${titulo}</h1><div class="heroi-v ${classe}">${valor}</div>${legenda ? `<p class="heroi-l">${legenda}</p>` : ''}</header>`;
// A capa branca abre a tela com o número; abaixo dela o fundo é cinza e cada assunto fica em um cartão branco.
const capa = html => `<div class="capa">${html}</div>`;
const cartao = html => `<section class="cartao">${html}</section>`;
const bloco = (titulo, corpo, lado = '', acao = '', tipo = 'cartao') => `<section class="bloco ${tipo}">${acao ? `<button class="bloco-t" onclick="${acao}"><h2 class="bloco-t" style="margin:0;width:auto">${titulo}</h2>${SETA}</button>` : `<h2 class="bloco-t">${titulo}${lado}</h2>`}${corpo}</section>`;
const aoLado = texto => `<span class="lado">${texto}</span>`;
const mais = (acao, rotulo) => `<button class="lado" onclick="${acao}" aria-label="${rotulo}">${ic('plus')}</button>`;
const medidor = (pct, tipo = '') => `<span class="medidor" style="display:block" role="img" aria-label="${Math.round(pct)}%"><i class="${tipo}" style="width:${Math.max(0, Math.min(100, pct))}%${pct > 0 ? '' : ';min-width:0'}"></i></span>`;
// Linha de lista: ícone, nome, detalhe e valor. Com ação vira botão.
function linha({ cara, extra = '', nome, sub, valor = '', abaixo, acao, seta, classe = '', solto }) {
  const s = solto ? ' solto' : '';
  const corpo = `${!cara ? '' : cara.startsWith('<') ? cara : bola(cara, extra)}<div class="meio"><div class="n${s}">${nome}</div>${sub ? `<div class="s${s}">${sub}</div>` : ''}</div>${valor === '' ? '' : `<div class="v">${valor}${abaixo ? `<small>${abaixo}</small>` : ''}</div>`}${seta ? SETA : ''}`;
  return acao ? `<button class="linha ${classe}" onclick="${acao}">${corpo}</button>` : `<div class="linha ${classe}">${corpo}</div>`;
}
const conta = (nome, valor, sub, classe = '') => linha({ nome, valor, sub, classe: 'curta ' + classe, solto: true });
function linhaGasto(t, comDia = true) {
  const dia = comDia && t.quando ? nomeDoDia(t.quando, true) : '', assinatura = /^assinatura/i.test(t.categoria);
  const sub = [t.meio === 'vr' ? 'Pago com o vale' : curta(t.categoria), dia === 'hoje' ? '' : dia, t.quem === 'Mariana' ? t.quem : '', t.evento].filter(Boolean).map(esc).join(', ');
  return linha({ cara: assinatura ? rosto(t.descricao) : aparencia(t.categoria), nome: esc(maiuscula(String(t.descricao || ''))), sub, valor: brl(t.valor), acao: t.id ? `abrirEdicao(${t.id})` : `abrirRecorrente(${t.recorrenteId})` });
}
// Compras separadas por dia.
const SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
function nomeDoDia(iso, curto) {
  if (!iso) return 'Fixos, assinaturas e provisionados';
  if (iso > hojeISO()) return curto ? dm(iso) : 'Ainda vai cair';
  const dif = Math.round((Date.parse(hojeISO()) - Date.parse(iso)) / DIA);
  if (dif < 2) return maiuscula(['hoje', 'ontem'][dif]).replace(/^./, c => curto ? c.toLowerCase() : c);
  return curto ? dm(iso) : `${maiuscula(SEMANA[new Date(iso + 'T00:00:00Z').getUTCDay()])}, ${dm(iso)}`;
}
function porDia(itens) {
  const grupos = [];
  itens.forEach(t => { const dia = nomeDoDia(t.quando); if (!grupos.length || grupos.at(-1).dia !== dia) grupos.push({ dia, itens: [] }); grupos.at(-1).itens.push(t); });
  return grupos.map(g => `<h3 class="dia">${g.dia}</h3>${cartao(g.itens.map(t => linhaGasto(t, g.dia === 'Ainda vai cair')).join(''))}`).join('');
}

// ── Início ───────────────────────────────────────────────────
// Quanto dá para gastar hoje: o que resta da semana, dividido pelos dias que faltam, menos o que já saiu hoje.
function contaDeHoje() {
  const s = dados.semana, n = s.saldos.length;
  const saiu = (n > 1 ? s.saldos[n - 2] : s.limite) - s.saldos[n - 1];
  const livre = Math.max(0, (s.resta + saiu) / s.faltam - saiu), resta = s.resta > 0;
  // Um zero sozinho não ajuda: gasto o de hoje, o número passa a ser o de amanhã.
  if (resta && livre >= 1) return { titulo: 'Pode gastar hoje', valor: livre };
  if (resta && s.faltam > 1) return { titulo: 'Hoje já deu. Amanhã pode gastar', valor: s.resta / (s.faltam - 1) };
  return { titulo: dados.saldoRestante <= 0 ? 'O deste mês já foi gasto' : resta ? 'O de hoje já foi gasto' : 'O desta semana já foi gasto', valor: 0 };
}
const foraDaRota = () => !dados.plano && dados.saidas.opcoes.length > 0;
// Logo abaixo do gráfico, como o mês deve fechar. Fica laranja, com "Ajustar", quando a meta está em risco.
function avisoDoMes() {
  const d = dados, p = d.previsao, sobra = p.sobraProjetada, abre = `onclick="openSub('plano','Plano do mês')"`;
  if (d.plano) return `<button class="aviso" ${abre}><span><b>Plano em curso</b>${d.plano.cortes.length ? `sobram ${brl0(d.plano.sobra)} se seguir` : esc(d.plano.titulo)}</span><em>Ver</em></button>`;
  const meta = !(d.metaEconomia > 0) ? '' : p.falta >= 1 ? `${brl0(p.falta)} abaixo da meta de guardar` : p.folga >= 1 ? `${brl0(p.folga)} além da meta de guardar` : 'na conta da meta de guardar';
  return `<button class="aviso${foraDaRota() ? ' ruim' : ''}" ${abre}><span>Se continuar nesse ritmo<b>${sobra >= 0 ? 'vão sobrar' : 'vão faltar'} ${brl0(Math.abs(sobra))} no mês</b>${meta}</span><em>${foraDaRota() ? 'Ajustar' : 'Ver'}</em></button>`;
}
function estadoDoVale() {
  const v = dados.vr;
  if (!v) return 'quanto cai e quando';
  return { acabou: 'acabou, volta em ' + dm(v.proximoEm), 'acaba-antes': v.acabaEm && 'acaba em ' + dm(v.acabaEm), dura: 'dura até ' + dm(v.proximoEm) }[v.estado] || 'cai em ' + dm(v.proximoEm);
}
function linhaDoVale() {
  const v = dados.vr;
  if (!v) return linha({ cara: 'ticket', nome: 'Vale', sub: estadoDoVale(), valor: '<i class="chip-mini">Cadastrar</i>', acao: "openSub('ajustes','Ajustes')" });
  return linha({ cara: 'ticket', nome: 'Vale', sub: estadoDoVale(), valor: v.saldo === null ? '<i class="chip-mini">Informar</i>' : brl0(v.saldo), acao: v.saldo === null ? 'abrirSaldoVR()' : "abrirParte('vale')" });
}
// Uma categoria nas compras do mês, comparada com o mesmo ponto do mês passado.
function linhaDoGrupo(g, i) {
  const dif = g.antes === null ? null : g.gasto - g.antes, ref = dif === null ? '' : nomeMes(dados.ateAqui.mesAnterior);
  const sub = g.evento ? 'viagem ou festa' : dif === null ? '' : Math.abs(dif) < 20 ? 'igual a ' + ref : `${brl0(Math.abs(dif))} a ${dif > 0 ? 'mais' : 'menos'} que em ${ref}`;
  return linha({ cara: g.evento ? 'confetti' : aparencia(g.nome), nome: esc(g.evento ? g.nome : curta(g.nome)), sub, valor: brl0(g.gasto), acao: `abrirGrupo(${i})` });
}
function abrirGrupo(i) {
  const g = dados.ateAqui.grupos[i];
  vista = doMes;
  openSub('lista', g.evento ? g.nome : curta(g.nome), g.evento ? { evento: g.nome } : { categoria: g.nome, compras: true });
}
function renderHome() {
  const d = dados, s = d.semana, vem = doMes.lista.filter(t => t.quando > hojeISO());
  $('home-body').innerHTML = `${avisoDeContas()}<div class="capa">
    <header class="heroi"><h1 id="curva-t"></h1><div class="heroi-v" id="curva-val"></div><button class="heroi-l" id="curva-lbl" onclick="openSub('plano','Plano do mês')"></button></header>
    <div class="compara" id="compara"></div>
    <div class="curva" id="curva"></div>
    <div class="eixo"><span>${dm(d.cicloInicio)}</span><span>${dm(d.cicloFim)}</span></div>
    ${avisoDoMes()}</div>
    ${cartaoDaAnalise()}
    ${mesmaEpoca()}
    <section class="cartao">
      ${linha({ cara: 'calendar-blank', nome: 'Esta semana', sub: s.resta >= 0 ? 'para gastar até ' + dm(s.ate) : 'passou ' + brl0(-s.resta), valor: brl0(Math.max(0, s.resta)), acao: "abrirParte('extrato')" })}
      ${linhaDasContas()}
      ${linhaDoVale()}
    </section>
    ${d.provisoes.itens.length ? bloco('Provisionado', d.provisoes.itens.map(it => progresso(linhaDaProvisao(it, "abrirParte('provisionados')"))).join(''), '', "abrirParte('provisionados')") : ''}
    ${d.ateAqui.grupos.length ? bloco('Onde mais saiu', d.ateAqui.grupos.slice(0, 4).map(linhaDoGrupo).join(''), '', "abrirParte('categorias')") : ''}
    ${d.aprendizados.length ? bloco('O que notei', `<div class="fila">${d.aprendizados.map(cartaoDaNota).join('')}</div>`, '<button class="lado" onclick="ocultarNotas()">Ocultar</button>', '', 'livre notas') : ''}
    ${vem.length ? bloco('Ainda vai cair', vem.slice(0, 4).map(t => linhaGasto(t)).join(''), aoLado(brl0(vem.reduce((t, x) => t + x.valor, 0)))) : ''}`;
  desenharCurva();
}
// Um achado por cartão: o ícone do assunto e os dois números que ele compara, um embaixo do outro.
const CARA_DA_NOTA = { 'primeira-semana': 'calendar-blank', 'comida-depois-do-15': 'fork-knife', 'fim-de-semana': 'sun-horizon', pequenas: 'coins', 'maior-compra': 'tote-simple', 'ritmo-do-mes': 'gauge' };
function cartaoDaNota(a, i) {
  const maior = Math.max(...a.compara.map(c => c.valor)) || 1;
  return `<article class="dica"><div class="dica-c">${bola(a.categoria ? aparencia(a.categoria) : CARA_DA_NOTA[a.id] || 'lightbulb')}<button class="fechar" onclick="ocultarNota(${i})" aria-label="Ocultar: ${esc(a.titulo)}">${ic('x')}</button></div>
    <h3>${esc(a.titulo)}</h3>
    ${a.compara.map(c => `<div class="dica-l"><span>${esc(c.nome)}</span><b>${esc(c.texto)}</b><i style="--p:${Math.max(3, c.valor / maior * 100)}%"></i></div>`).join('')}</article>`;
}
async function mudarNotas(corpo, msg, volta) {
  try { await api('/notas', 'POST', corpo); await desenhar(true); toast(msg, () => api('/notas', 'POST', volta)); }
  catch (e) { toast(e.message); }
}
function ocultarNota(i) {
  const { chave } = dados.aprendizados[i];
  mudarNotas({ ocultar: chave }, 'Oculto até o fim do mês', { mostrar: chave });
}
const ocultarNotas = () => mudarNotas({ desligado: true }, 'Seção oculta. Ela volta em Ajustes', { desligado: false });
// Quanto um bem mudou desde a atualização anterior.
const mudou = b => b.historico.length < 2 ? 0 : b.historico.at(-1).valor - b.historico.at(-2).valor;

// ── Linha do mês ─────────────────────────────────────────────
// O que já se gastou no dia a dia, somado até hoje, em cima da média dos últimos meses na mesma altura.
const COMECO = 3.75, CHEGADA = 96.25; // % da largura: o primeiro e o último dia ficam alinhados com o texto
function calcular(d) {
  const { atual: real, media } = d.epoca, total = d.previsao.totalDias, hoje = real.length - 1, max = Math.max(1, ...real, ...(media || []));
  return {
    inicio: Date.parse(d.cicloInicio + 'T00:00:00Z'), total, hoje, real, media,
    x: i => total === 1 ? 50 : COMECO + i / (total - 1) * (CHEGADA - COMECO), y: v => 96 - v / max * 90,
  };
}
// Melhor, pior ou igual: menos de 5% ou de R$ 20 de diferença conta como igual.
function comparar(gasto, media) {
  const dif = gasto - media;
  return Math.abs(dif) < Math.max(20, media * 0.05) ? 'Igual aos outros meses' : dif < 0 ? `Melhor: ${brl0(-dif)} a menos que a média` : `Pior: ${brl0(dif)} a mais que a média`;
}
// Quanto se tinha gastado neste mesmo dia do ciclo em cada um dos últimos meses.
function mesmaEpoca() {
  const { atual, meses, fora } = dados.epoca, dia = atual.length;
  if (!meses.length) return '';
  const nome = m => maiuscula(nomeMes(m + '-01').slice(0, 3)), lista = [...meses.map(m => ({ nome: nome(m.mes), valor: m.dias[dia - 1] })), { nome: nome(dados.mesChave), valor: atual.at(-1), agora: true }], max = Math.max(1, ...lista.map(m => m.valor));
  return bloco('Nesta mesma época', `<p class="epoca-s">Gasto ${dia === 1 ? 'no primeiro dia' : `nos primeiros ${dia} dias`} de cada fatura</p>
    <div class="epoca">${lista.map((m, i) => `<div class="${m.agora ? 'agora' : ''}"><b>${brl0(m.valor)}</b><i style="--p:${(Math.max(0, m.valor) / max).toFixed(3)};animation-delay:${i * 40}ms"></i><span>${m.nome}</span></div>`).join('')}</div>
    <p class="nota">Só compras do dia a dia. Contas fixas, parcelas, viagem e festa ficam fora${fora >= 1 ? `, e neste mês foram ${brl0(fora)} em viagem e festa` : ''}.</p>`);
}
// Linha suave que passa por todos os pontos sem inventar picos.
function suave(p) {
  if (p.length < 3) return 'M' + p.map(q => q.map(n => n.toFixed(2)).join(' ')).join('L');
  const inc = p.slice(1).map((q, i) => (q[1] - p[i][1]) / (q[0] - p[i][0]));
  const t = p.map((_, i) => i === 0 ? inc[0] : i === p.length - 1 ? inc.at(-1) : inc[i - 1] * inc[i] <= 0 ? 0 : 2 / (1 / inc[i - 1] + 1 / inc[i]));
  return `M${p[0][0].toFixed(2)} ${p[0][1].toFixed(2)}` + p.slice(1).map((q, i) => {
    const h = (q[0] - p[i][0]) / 3;
    return `C${(p[i][0] + h).toFixed(2)} ${(p[i][1] + t[i] * h).toFixed(2)} ${(q[0] - h).toFixed(2)} ${(q[1] - t[i + 1] * h).toFixed(2)} ${q[0].toFixed(2)} ${q[1].toFixed(2)}`;
  }).join('');
}
let curvaVista = '';
function desenharCurva() {
  const c = calc, reais = [[0, c.y(0)], ...c.real.map((v, i) => [c.x(i), c.y(v)])]; // a linha entra pela borda da tela
  const media = c.media && [[0, c.y(0)], ...c.media.map((v, i) => [c.x(i), c.y(v)]), [100, c.y(c.media.at(-1))]];
  $('curva').innerHTML = `
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Quanto já foi gasto no mês, dia a dia${media ? ', e a média dos meses anteriores' : ''}">
      ${media ? `<path class="media-f" d="${suave(media)}V100H0Z"/><path class="media-l" d="${suave(media)}"/>` : ''}
      <line class="mira" id="mira" y1="0" y2="100"/>
      <path class="real" d="${suave(reais)}"/>
    </svg>
    ${media ? '<i class="ponto-m" id="ponto-m"></i>' : ''}<i class="ponto" id="ponto"></i>`;
  lerCurva(null);
  // A linha se desenha na primeira vez do dia; depois só atualiza.
  const chave = dados.mesChave + c.hoje;
  if (curvaVista !== chave && !matchMedia('(prefers-reduced-motion: reduce)').matches) riscar();
  curvaVista = chave;
}
// O ponto anda pela linha e ela aparece atrás dele.
function riscar() {
  const real = $('curva').querySelector('.real'), ponto = $('ponto'), c = calc, comeco = performance.now(), dura = 700 + 700 * c.hoje / c.total;
  (function quadro(agora) {
    if (!ponto.isConnected) return;
    const t = Math.min(1, Math.max(0, (agora - comeco) / dura)), k = 1 - Math.pow(1 - t, 3), i = k * c.hoje, de = Math.floor(i), ate = Math.min(c.hoje, de + 1), v = c.real[de] + (c.real[ate] - c.real[de]) * (i - de);
    const corte = c.x(i) / (c.x(c.hoje) || 1) * 100; // o recorte conta a partir do traço, não do gráfico
    real.style.clipPath = `polygon(-5% -20%, ${corte}% -20%, ${corte}% 120%, -5% 120%)`;
    if (!$('curva').classList.contains('lendo')) { ponto.style.left = c.x(i) + '%'; ponto.style.top = c.y(v) + '%'; }
    if (t < 1) return requestAnimationFrame(quadro);
    real.style.clipPath = '';
  })(comeco);
}
// Sem toque compara até hoje; com o dedo na linha, compara até aquele dia.
function lerCurva(i) {
  const c = calc, d = dados, lendo = i !== null, dia = lendo ? i : c.hoje, passou = dia <= c.hoje, h = contaDeHoje();
  const quando = dm(new Date(c.inicio + dia * DIA).toISOString()), ate = `para gastar até ${Number(d.cicloFim.slice(8, 10))} de ${nomeMes(d.cicloFim)}`;
  $('curva-t').textContent = h.titulo; $('curva-val').textContent = brl0(h.valor);
  $('curva-lbl').innerHTML = (d.saldoRestante >= 0 ? `${brl0(d.saldoRestante)} ${ate}` : `o mês já passou ${brl0(-d.saldoRestante)} do limite`) + SETA;
  const nomes = d.epoca.meses.map(m => nomeMes(m.mes + '-01').slice(0, 3)), quais = nomes.length > 1 ? nomes.slice(0, -1).join(', ') + ' e ' + nomes.at(-1) : nomes[0];
  $('compara').innerHTML = `<h2>${!c.media ? 'Gasto no mês' : passou ? comparar(c.real[dia], c.media[dia]) : `Média até ${quando}`}</h2>
    <p>${passou ? `<span><i></i>Este mês, até ${lendo && dia !== c.hoje ? quando : 'hoje'}</span><b>${brl0(c.real[dia])}</b>` : '<span><i></i>Este mês</span><b>ainda não chegou</b>'}</p>
    ${c.media ? `<p><span><i class="m"></i>Média de ${quais}</span><b>${brl0(c.media[dia])}</b></p>` : ''}`;
  const ponto = $('ponto'), medio = $('ponto-m'), meu = Math.min(dia, c.hoje);
  ponto.style.left = c.x(meu) + '%'; ponto.style.top = c.y(c.real[meu]) + '%';
  if (medio) { medio.style.left = c.x(dia) + '%'; medio.style.top = c.y(c.media[dia]) + '%'; }
  $('curva').classList.toggle('lendo', lendo);
  $('mira').setAttribute('x1', c.x(dia)); $('mira').setAttribute('x2', c.x(dia));
}
const soltarCurva = () => { if (document.querySelector('.curva.lendo')) lerCurva(null); };
function apontar(e) {
  if (!e.target.closest || !e.target.closest('#curva')) return soltarCurva();
  const r = $('curva').getBoundingClientRect(), pct = (e.clientX - r.left) / r.width * 100;
  lerCurva(Math.max(0, Math.min(calc.total - 1, Math.round((pct - COMECO) / (CHEGADA - COMECO) * (calc.total - 1)))));
}
document.addEventListener('pointerdown', e => { if (e.target.closest('#curva')) apontar(e); });
document.addEventListener('pointermove', apontar);
['pointerup', 'pointercancel'].forEach(tipo => document.addEventListener(tipo, soltarCurva));

// ── Para conferir: sem categoria e possíveis repetidos ───────
let nPend = 0, nAvisos = 0;
const conferir = () => Promise.all([carregarPendentes(), carregarAvisos()]);
function atualizarSino() {
  $('pend-vazio').innerHTML = nPend + nAvisos ? '' : '<p class="vazio fora">Tudo em dia. Nada para categorizar nem conferir.</p>';
  if (!telaAtual) desenharTopo();
}
async function carregarPendentes() {
  const { pendentes = [], categorias: lista = [] } = await api('/pendentes').catch(() => ({}));
  if (lista.length) categoriasLista = lista;
  nPend = pendentes.length; atualizarSino();
  $('pendentes').innerHTML = !nPend ? '' : bloco('Sem categoria', pendentes.map(p => `
    <div class="linha"><div class="meio"><div class="n">${esc(p.texto)}</div><div class="s">${[p.data ? nomeDoDia(p.data, true) : '', p.quem].filter(Boolean).map(esc).join(', ')}</div></div>
      <select class="mini-sel" aria-label="Categoria de ${esc(p.texto)}" onchange="categorizarPendente(${p.linha}, this)">${opcoesCategoria('', 'Escolher')}</select></div>`).join(''), aoLado(nPend));
}
async function categorizarPendente(id, select) {
  if (!select.value) return;
  select.disabled = true;
  try { await api(`/pendentes/${id}/categoria`, 'POST', { categoria: select.value }); toast('Categoria gravada'); desenhar(true); }
  catch (e) { select.disabled = false; select.value = ''; toast(e.message); }
}
function avisosVistos() { try { return JSON.parse(localStorage.getItem('avisosVistos') || '[]'); } catch { return []; } }
let avisosLista = [];
async function carregarAvisos() {
  const { avisos = [] } = await api('/avisos').catch(() => ({}));
  const vistos = avisosVistos();
  avisosLista = avisos.filter(a => !vistos.includes(a.id));
  nAvisos = avisosLista.length; atualizarSino();
  $('avisos').innerHTML = !nAvisos ? '' : bloco('Pode estar repetido', avisosLista.map((a, i) => `
    <div class="linha"><div class="meio"><div class="n solto">${esc(a.titulo)}</div><div class="s solto num">${brl(a.valor)}. ${esc(a.detalhe)}</div></div>
      <button class="chip chip-mini" onclick="marcarAvisoVisto(${i})" aria-label="Já conferi ${esc(a.titulo)}">Já vi</button></div>`).join(''), aoLado(nAvisos));
}
function marcarAvisoVisto(i) {
  try { localStorage.setItem('avisosVistos', JSON.stringify([...avisosVistos(), avisosLista[i].id].slice(-200))); } catch {}
  carregarAvisos();
}

// ── Gastos: o extrato do mês e o que já se sabe que vai sair ──
let parteGastos = 'extrato', verTodos = false;
const nomeDoMes = m => maiuscula(nomeMes(m)) + (m.slice(0, 4) === dados.mesChave.slice(0, 4) ? '' : ' de ' + m.slice(0, 4));
function seletorDeMes(antes = '') {
  const meses = Object.keys(dados.historico).map((_, i, l) => somarMeses(dados.mesChave, i - l.length + 1)).reverse();
  return `<label class="escolha"><span>${antes ? antes + nomeDoMes(vista.mes).toLowerCase() : nomeDoMes(vista.mes)}</span>${ic('caret-down')}<select aria-label="Mês" onchange="trocarMes(this.value)">${meses.map(m => `<option value="${m}"${m === vista.mes ? ' selected' : ''}>${nomeDoMes(m)}</option>`).join('')}</select></label>`;
}
function abrirParte(parte) { if (CAIXAS[parte]) return openSub('caixa', CAIXAS[parte].nome, parte); parteGastos = parte; if (!vista.atual) vista = doMes; if (abaAtual === 'gastos' && !telaAtual) renderGastos(); else goMain('gastos'); }
const abrirFixos = () => abrirParte('fixos');
function renderGastos() {
  verTodos = false;
  $('caixa-body').innerHTML = '';
  $('gastos-body').innerHTML = `<div class="capa" id="parte-heroi"></div>
    ${vista.atual ? atalhosDasCaixas() : ''}
    <div class="filtros"><div class="botoes dentro rola" role="group" aria-label="O que ver">${Object.entries(PARTES).map(([id, p]) => `<button data-parte="${id}" class="chip" onclick="trocarParte('${id}')">${p.nome}</button>`).join('')}</div>
    <div class="dentro" id="parte-topo"></div></div>
    <div id="parte"></div>`;
  trocarParte(parteGastos);
}
const heroiDoMes = () => heroi(seletorDeMes(), brl0(vista.total), vista.atual ? 'gastos ou já comprometidos' : 'gastos no mês');
// Extrato, categorias e as compras do vale são de um mês; o resto olha sempre para o mês atual.
const PARTES = {
  extrato: { nome: 'Extrato', topo: heroiDoMes, corpo: () => renderExtrato() },
  categorias: { nome: 'Categorias', topo: heroiDoMes, corpo: () => renderCategorias() },
  assinaturas: { nome: 'Assinaturas', corpo: () => renderAssinaturas(), topo: () => {
    const total = doTipo('assinaturas').filter(r => !r.futuro && r.fim !== dados.mesChave).reduce((s, r) => s + r.valor, 0);
    return heroi('Assinaturas', brl0(total), `por mês, ${brl0(total * 12)} em um ano`);
  } },
  fixos: { nome: 'Fixos', corpo: () => renderFixos(), topo: () => heroi('Contas fixas e parcelas', brl0(somaDe([...doTipo('fixos'), ...doTipo('parcelado')])), 'em ' + nomeMes(dados.mesChave)) },
};
// Não são filtros do extrato: cada um é um dinheiro separado, com a própria tela.
const CAIXAS = {
  vale: { nome: 'Vale', atalho: 'Vale', corpo: () => renderVale(), topo: () => {
    const v = dados.vr, sabe = v && v.saldo !== null;
    return heroi('Saldo do vale', sabe ? brl0(v.saldo) : 'A informar', v && v.estado === 'acaba-antes' ? 'Nesse ritmo ' + estadoDoVale() : maiuscula(estadoDoVale()));
  } },
  provisionados: { nome: 'Provisionados', atalho: 'Provisionado', corpo: () => renderProvisionados(), topo: () => {
    const p = dados.provisoes.itens, usado = p.some(i => i.abatido > 0);
    return heroi('Provisionado em ' + nomeMes(dados.mesChave), brl0(p.reduce((s, i) => s + i.provisao, 0)), usado ? `restam ${brl0(p.reduce((s, i) => s + i.sobra, 0))} para usar` : 'já fora do que você pode gastar');
  } },
};
function renderCaixa() {
  $('gastos-body').innerHTML = ''; // as duas telas usam os mesmos nomes de peças
  const c = CAIXAS[telaAtual.arg];
  $('caixa-body').innerHTML = `<div class="capa">${c.topo()}<div class="dentro" id="parte-topo"></div></div><div id="parte"></div>`;
  c.corpo();
}
function atalhosDasCaixas() {
  const v = dados.vr, p = dados.provisoes.itens, sobra = p.reduce((s, i) => s + i.sobra, 0), total = p.reduce((s, i) => s + i.provisao, 0);
  const atalho = (id, valor, sub) => `<button class="cartao atalho" onclick="abrirParte('${id}')"><span class="atalho-t">${CAIXAS[id].atalho}${SETA}</span><b>${valor}</b><small>${sub}</small></button>`;
  return `<div class="atalhos">${atalho('provisionados', brl0(sobra), total ? 'restam de ' + brl0(total) : 'nada separado')}${atalho('vale', v && v.saldo !== null ? brl0(v.saldo) : 'A informar', estadoDoVale())}</div>`;
}
function trocarParte(id) {
  parteGastos = id;
  document.querySelectorAll('[data-parte]').forEach(b => {
    const on = b.dataset.parte === id, fila = b.parentElement;
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
    if (on) fila.scrollTo({ left: b.offsetLeft - (fila.clientWidth - b.offsetWidth) / 2, behavior: 'smooth' });
  });
  $('parte-heroi').innerHTML = PARTES[id].topo();
  PARTES[id].corpo();
}
async function trocarMes(mes) {
  try {
    vista = mes === dados.mesChave ? doMes : montarVista(await api('/meses/' + mes), false);
    if (telaAtual) renderCaixa(); else renderGastos();
  } catch (e) { toast(e.message); }
}
function renderExtrato() {
  $('parte-topo').innerHTML = '<input class="busca" style="margin-top:20px" id="busca" type="search" placeholder="Buscar" oninput="listarGastos()" aria-label="Buscar gasto, categoria ou pessoa"/>';
  $('parte').innerHTML = '<div id="lista-gastos"></div>';
  listarGastos();
}
function listarGastos() {
  const termo = ($('busca').value || '').trim().toLowerCase();
  // Na busca o vale entra, para uma compra lançada nele não parecer perdida.
  const todos = (termo ? [...vista.lista, ...vista.vale] : vista.lista).filter(t => !termo || [t.descricao, t.categoria, t.quem, t.evento].join(' ').toLowerCase().includes(termo));
  const mostrados = verTodos || termo ? todos : todos.slice(0, 15);
  $('lista-gastos').innerHTML = (mostrados.length ? porDia(mostrados) : `<p class="vazio fora">${termo ? 'Nada encontrado.' : 'Nenhum gasto neste mês.'}</p>`)
    + (todos.length > mostrados.length ? `<div class="fora"><button class="f-btn sec-b" onclick="verTodos=true;listarGastos()">Ver todos os ${todos.length}</button></div>` : '');
}
// A rosca tem um limite de fatias: as menores se juntam na última.
function emFatias(itens, nome) {
  if (itens.length <= MAX_FATIAS) return itens;
  return [...itens.slice(0, MAX_FATIAS - 1), { nome, valor: itens.slice(MAX_FATIAS - 1).reduce((s, x) => s + x.valor, 0) }];
}
function renderCategorias() {
  const v = vista, semanas = v.atual ? dados.semana.semanas.map(s => ({ rotulo: dm(s.de), nome: `${dm(s.de)} a ${dm(s.ate)}`, valor: s.gasto, atual: s.atual })) : [];
  $('parte-topo').innerHTML = v.cats.length ? '<div id="rosca-cat"></div>' : '';
  if (!v.cats.length) { $('parte').innerHTML = '<p class="vazio fora">Nenhum gasto neste mês.</p>'; return; }
  $('parte').innerHTML = `
    ${cartao(v.cats.map((k, i) => linha({ cara: aparencia(k.nome), nome: esc(curta(k.nome)), sub: Math.max(1, Math.round(k.valor / v.positivos * 100)) + '% do mês', valor: brl0(k.valor), acao: `abrirCategoria(${i})` })).join(''))}
    ${v.eventos.length ? bloco('Viagens e festas', v.eventos.map((e, i) => linha({ cara: 'confetti', nome: esc(e.nome), sub: 'já está no total', valor: brl0(e.valor), acao: `abrirEvento(${i})` })).join('')) : ''}
    ${semanas.length ? bloco('Semana a semana', colunas(semanas, 'sem', 'de')) : ''}`;
  porRosca('rosca-cat', emFatias(v.cats.map((k, i) => ({ nome: curta(k.nome), valor: k.valor, acao: () => abrirCategoria(i) })), 'Outras'), 'Gastos do mês por categoria');
  if (semanas.length) lerColuna('sem', Math.max(0, semanas.findIndex(s => s.atual)));
}

// Colunas mês a mês ou semana a semana, com o valor tocado em cima. valores: [{ rotulo, nome, valor, atual }]
function colunas(valores, id, frase) {
  const max = Math.max(1, ...valores.map(v => Math.abs(v.valor)));
  window['colunas_' + id] = { valores, frase };
  return `<div class="colunas-v" id="${id}-v"></div><div class="colunas-n" id="${id}-q"></div>
    <div class="colunas" id="${id}">${valores.map((v, i) => `<button class="coluna${v.valor < 0 ? ' neg' : ''}" onclick="lerColuna('${id}',${i})" aria-label="${esc(v.nome)}: ${brl0(v.valor)}"><i style="height:${Math.abs(v.valor) / max * 100}%;animation-delay:${i * 40}ms"></i></button>`).join('')}</div>
    <div class="colunas-x" id="${id}-x">${valores.map(v => `<span>${esc(v.rotulo)}</span>`).join('')}</div>`;
}
function lerColuna(id, i) {
  const { valores, frase } = window['colunas_' + id], v = valores[i];
  $(id + '-q').textContent = `${frase} ${v.nome}` + (v.atual ? ', até agora' : '');
  $(id + '-v').textContent = brl0(v.valor);
  for (const alvo of [id, id + '-x']) [...$(alvo).children].forEach((el, j) => el.classList.toggle('on', j === i));
}

// "Dez" vira "dezembro".
const mesDoHistorico = curto => MESES.find(m => m.startsWith(curto.slice(0, 3).toLowerCase())) || curto;
const abrirCategoria = i => openSub('lista', curta(vista.cats[i].nome), { categoria: vista.cats[i].nome });
const abrirEvento = i => openSub('lista', vista.eventos[i].nome, { evento: vista.eventos[i].nome });
// O que já saiu do provisionado de uma categoria, compra por compra, e o que é dela mas fica por fora.
const abrirProvisao = i => openSub('lista', curta(dados.provisoes.itens[i].categoria), { provisao: dados.provisoes.itens[i].categoria });
function renderProvisao() {
  const nome = telaAtual.arg.provisao, it = dados.provisoes.itens.find(i => i.categoria === nome) || { provisao: 0, usado: 0, sobra: 0, compras: [], falta: [], comprados: [] };
  const ids = new Set(it.compras), dela = doMes.lista.filter(t => t.categoria === nome && t.secao !== 'provisionados'), passou = it.usado - it.provisao, emFalta = it.falta.reduce((s, f) => s + f.valor, 0);
  const linhas = l => l.map(t => linha({ nome: esc(maiuscula(t.descricao)), sub: [t.quando ? dm(t.quando) : 'todo mês', t.quem === 'Mariana' ? t.quem : '', t.evento].filter(Boolean).map(esc).join(', '), valor: brl(t.valor), acao: t.id ? `abrirEdicao(${t.id})` : `abrirRecorrente(${t.recorrenteId})` })).join('');
  const sairam = dela.filter(t => ids.has(t.id)), fora = dela.filter(t => !ids.has(t.id));
  $('lista-body').innerHTML = `
    <div class="capa">${heroi(esc(telaAtual.titulo), brl0(it.usado), `de ${brl0(it.provisao)} provisionados, ${passou > 0 ? `passou ${brl0(passou)}` : `restam ${brl0(it.sobra)}`}`)}${medidor(it.provisao > 0 ? it.usado / it.provisao * 100 : 0, passou > 0 ? 'ruim' : '')}</div>
    <div>
      ${it.falta.length ? bloco('Falta comprar', it.falta.map(f => linha({ nome: esc(maiuscula(f.nome)), valor: brl(f.valor), classe: 'curta', acao: f.solto ? `abrirRecorrente(${f.id})` : `abrirFalta(${f.id})` })).join('') + (emFalta - it.sobra > 1 ? `<p class="nota">A lista soma ${brl0(emFalta)}, mas só restam ${brl0(it.sobra)} do provisionado.</p>` : ''), aoLado(brl0(emFalta))) : ''}
      ${bloco('Já comprado', (linhas(sairam) || `<p class="vazio">Nenhuma compra em ${nomeMes(doMes.mes)} ainda.</p>`)
        + (it.comprados.length ? `<button class="nota da-lista" onclick="abrirComprados()">Saiu da lista: ${esc(emLista(it.comprados.map(c => maiuscula(c.nome))))}. <u>Mudar</u></button>` : ''), sairam.length ? aoLado(brl0(it.usado)) : '')}
      ${fora.length ? bloco('Por fora', linhas(fora) + '<p class="nota">Conta fixa e parcela de compra antiga entram no gasto do mês, mas não descontam do provisionado.</p>') : ''}
    </div>`;
}
// A compra que diz o nome do item tira ele da lista sozinha. Quando não diz, eles marcam aqui.
const provisaoAberta = () => dados.provisoes.itens.find(i => i.categoria === telaAtual.arg.provisao);
function abrirFalta(id) {
  const f = provisaoAberta().falta.find(x => x.id === id);
  abrirFolha('Falta comprar', esc(maiuscula(f.nome)), `
    <p class="nota">Separado para ${nomeMes(dados.mesChave)}: <b>${brl(f.valor)}</b>. Se vocês já compraram e a compra apareceu com outro nome, marque aqui. Ele sai da lista e o total não muda.</p>
    <button class="f-btn" onclick="marcarComprado(${id}, true)">Já comprei</button>
    <button class="f-btn sec-b" onclick="abrirRecorrente(${id})">Mudar valor ou nome</button>`);
}
function abrirComprados() {
  abrirFolha('Já comprado', 'Saiu da lista', provisaoAberta().comprados.map(c => linha({ nome: esc(maiuscula(c.nome)), sub: brl(c.valor), valor: '<i class="chip-mini">Ainda falta</i>', acao: `marcarComprado(${c.id}, false)` })).join(''));
}
const marcarComprado = (id, comprado) => gravar(() => api(`/recorrentes/${id}/comprado`, 'POST', { comprado }), comprado ? 'Saiu do que falta comprar' : 'Voltou para o que falta comprar');
function renderLista() {
  if (telaAtual.arg.provisao) return renderProvisao();
  // compras: só o que foi comprado no dia a dia, sem os fixos e as parcelas da categoria.
  const { categoria, evento, compras } = telaAtual.arg;
  const ids = compras && new Set((dados.ateAqui.grupos.find(g => !g.evento && g.nome === categoria) || { ids: [] }).ids);
  const itens = vista.lista.filter(t => (ids ? ids.has(t.id) : categoria ? t.categoria === categoria : t.evento === evento));
  const total = itens.reduce((s, t) => s + t.valor, 0), limite = categoria && !compras && vista.atual ? limites[categoria] || 0 : 0;
  const hist = categoria && !compras && dados.categoriasHistorico[categoria];
  const serie = hist ? Object.keys(dados.historico).map(m => ({ rotulo: m, nome: mesDoHistorico(m), valor: hist[m] || 0, atual: m === dados.mes })).slice(-6) : [];
  const estado = limite <= 0 ? '' : total > limite ? `, ${brl0(total - limite)} acima do limite` : `, restam ${brl0(limite - total)} do limite`;
  $('lista-body').innerHTML = `
    <div class="capa">${heroi(esc(telaAtual.titulo), brl0(total), (compras ? 'em compras de ' : 'em ') + nomeMes(vista.mes) + estado)}
    ${categoria && !compras && vista.atual && categoria !== 'Sem categoria' ? `<div class="botoes dentro"><button class="chip" onclick="abrirLimite(telaAtual.arg.categoria)">${limite > 0 ? 'Mudar limite' : 'Definir limite'}</button></div>` : ''}</div>
    <div>
      ${porDia(itens) || '<p class="vazio fora">Sem gastos.</p>'}
      ${serie.length > 1 ? bloco('Mês a mês', colunas(serie, 'catbar', 'em')) : ''}
    </div>`;
  const mes = serie.findIndex(m => MESES.indexOf(m.nome) === Number(vista.mes.slice(5, 7)) - 1);
  if (serie.length > 1) lerColuna('catbar', mes < 0 ? serie.length - 1 : mes);
}

// ── Análise ──────────────────────────────────────────────────
// Onde dá para economizar: o que cortar, tirar ou trocar, o que pede atenção e o que fazer de outro jeito.
const PARTES_DA_ANALISE = [['cortar', 'Cortar no dia a dia', 'pago'], ['trocar', 'Trocar assinaturas', 'guardado'], ['tirar', 'Tirar assinaturas', 'meio-termo']];
const economiaDe = itens => itens.reduce((s, i) => s + (i.economia || 0), 0);
// Marcar como "vou fazer" muda a sugestão de lugar, não o quanto dá para economizar.
const somaDaAnalise = parte => economiaDe([...dados.analise[parte], ...dados.analise.fazer.filter(i => i.parte === parte)]);
function cartaoDaAnalise() {
  const a = dados.analise, maiores = [...a.cortar, ...a.trocar, ...a.tirar].sort((x, y) => y.economia - x.economia).slice(0, 3), meu = economiaDe(a.fazer);
  if (!maiores.length && !a.fazer.length) return '';
  return `<button class="cartao analise" onclick="openSub('analise','Análise')">
    <span class="bloco-t">Onde economizar${SETA}</span>
    <span class="analise-v">até ${brl0(a.total)}<small> por mês</small></span>
    ${barraDaAnalise()}
    <span class="analise-s">${a.fazer.length ? `Vocês marcaram ${plural(a.fazer.length, 'coisa', 'coisas')} para fazer${meu ? `, ${brl0(meu)} por mês` : ''}` : `${maiores.length > 1 ? 'Os maiores' : 'O maior'}: ${esc(emLista(maiores.map(i => i.titulo)))}`}</span></button>`;
}
const juntos = texto => esc(texto).replace(/R\$ /g, 'R$\u00a0'); // o valor não se separa do R$ na quebra de linha
const emLista = l => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} e ${l.at(-1)}`);
const barraDaAnalise = () => `<span class="partes fina" role="img" aria-label="${PARTES_DA_ANALISE.map(([p, nome]) => `${nome}: ${brl0(somaDaAnalise(p))}`).join(', ')}">${PARTES_DA_ANALISE.map(([p, , cor]) => (somaDaAnalise(p) > 0 ? `<i class="${cor}" style="flex-grow:${somaDaAnalise(p) / dados.analise.total}"></i>` : '')).join('')}</span>`;
function renderAnalise() {
  const a = dados.analise, cara = i => (i.nome && i.categoria && !servicoDe(i.nome) ? aparencia(i.categoria) : i.nome ? rosto(i.nome) : i.icone || aparencia(i.categoria));
  const itens = parte => a[parte].map((i, n) => linha({ cara: cara(i), nome: esc(maiuscula(i.titulo)), sub: juntos(i.sub), solto: true, valor: i.economia || i.valor ? brl0(i.economia || i.valor) : '', acao: `abrirDica('${parte}', ${n})` })).join('');
  const parte = (id, titulo) => (a[id].length ? bloco(titulo, itens(id), a[id][0].economia ? aoLado(brl0(economiaDe(a[id])) + ' por mês') : '') : '');
  // O círculo é o que a pessoa conclui. O corte não se conclui: o app acompanha o gasto do mês.
  const daLista = (itens, sub, acao, cheio = '') => itens.map(i => linha({ cara: i.parte === 'cortar' ? cara(i) : `<i class="feito${cheio}">${cheio ? ic('check') : ''}</i>`, nome: esc(maiuscula(i.titulo)), sub: juntos(sub(i)), solto: true, valor: i.economia ? brl0(i.economia) : '', acao: `${acao}('${esc(i.chave)}')` })).join('');
  const porMes = l => (economiaDe(l) ? aoLado(brl0(economiaDe(l)) + ' por mês') : '');
  $('analise-body').innerHTML = `
    ${capa(heroi('Dá para economizar até', brl0(a.total), a.base ? `por mês, comparado com ${nomeMes(a.base)}` : 'por mês') + `<div class="dentro da-analise">${barraDaAnalise()}${PARTES_DA_ANALISE.filter(([p]) => somaDaAnalise(p) > 0).map(([p, nome, cor]) => conta(`<i class="cor ${cor}"></i>${nome}`, brl0(somaDaAnalise(p)))).join('')}</div>`)}
    <div>
      ${a.fazer.length ? bloco('Vou fazer', daLista([...a.fazer].sort((x, y) => (x.parte === 'cortar') - (y.parte === 'cortar')), i => (i.parte === 'cortar' ? andamento(i) : i.sub), 'abrirPromessa'), porMes(a.fazer)) : ''}
      ${parte('cortar', 'Dá para cortar')}
      ${parte('tirar', 'Assinaturas para tirar')}
      ${parte('atencao', 'Onde ter atenção')}
      ${parte('trocar', 'Troque de assinatura')}
      ${parte('habitos', 'Faça de outro jeito')}
      ${a.feitas.length ? bloco('Já fiz', daLista([...a.feitas].reverse(), i => 'em ' + dm(i.feitaEm), 'abrirFeita', ' ok'), porMes(a.feitas)) : ''}
      ${a.ocultas ? `<div class="fora"><button class="f-btn sec-b" onclick="mudarAnalise({ tudo: true }, 'Tudo de volta')">Mostrar ${plural(a.ocultas, 'sugestão oculta', 'sugestões ocultas')}</button></div>` : ''}
      <p class="texto-c">A análise se refaz sozinha a cada gasto lançado${a.base ? `. Os hábitos vêm de ${nomeMes(a.base)}, o último mês fechado` : ''}. Os preços das trocas são de ${dm(a.precosDe)}.</p>
    </div>`;
}
const mudarAnalise = (corpo, msg, volta) => gravar(() => api('/analise', 'POST', corpo), msg, volta && (() => api('/analise', 'POST', volta)));
const andamento = i => `${brl0(i.gasto)} de ${brl0(i.teto)} em ${nomeMes(dados.mesChave)}`;
const tituloDaDica = (i, sub) => `<span class="marca">${i.nome ? rosto(i.nome, 'g') : ''}<span>${esc(maiuscula(i.titulo))}${sub ? `<small>${juntos(maiuscula(sub))}</small>` : ''}</span></span>`;
const fonteDaDica = (i, classe) => (i.link ? `<a class="f-btn${classe}" href="${esc(i.link)}" target="_blank" rel="noopener">Ver de onde veio o preço</a>` : '');
const quantoEconomiza = i => (i.economia ? `Economiza ${brl0(i.economia)} por mês${i.parte === 'cortar' ? '' : `, ${brl0(i.economia * 12)} por ano`}` : i.sub);
function abrirDica(parte, n) {
  const i = { ...dados.analise[parte][n], parte }, r = i.assinaturas && i.assinaturas.length === 1 ? recorrentes.find(x => x.id === i.assinaturas[0]) : null, tirar = parte === 'tirar' && r;
  const outra = parte === 'cortar' && i.media ? [`Pôr um limite de ${brl0(i.media)}`, `abrirLimite(dados.analise.cortar[${n}].categoria, ${Math.round(i.media)})`]
    : i.chave.startsWith('atencao:fora') || i.chave.startsWith('atencao:reajuste') ? ['Ver as assinaturas', "fecharFolha();abrirParte('assinaturas')"] : null;
  abrirFolha('', tituloDaDica(i, quantoEconomiza(i)), `
    ${i.detalhe ? `<p class="nota">${juntos(i.detalhe)}</p>` : ''}
    ${tirar ? `<button class="f-btn" onclick="marcarCancelar(${r.id}, true)">Pôr na lista de cancelar</button>` : `<button class="f-btn" onclick="mudarAnalise({ fazer: '${esc(i.chave)}' }, 'Foi para Vou fazer', { desistir: '${esc(i.chave)}' })">Vou fazer</button>`}
    ${outra ? `<button class="f-btn sec-b" onclick="${outra[1]}">${outra[0]}</button>` : ''}
    ${fonteDaDica(i, ' sec-b')}
    <button class="rem" onclick="mudarAnalise({ ocultar: '${esc(i.chave)}' }, '${tirar ? 'Mantida, não sugiro mais' : 'Sugestão escondida'}', { mostrar: '${esc(i.chave)}' })">${tirar ? 'Vou manter' : 'Esconder esta sugestão'}</button>`);
}
// Uma sugestão que já está em "Vou fazer".
function abrirPromessa(chave) {
  const i = dados.analise.fazer.find(x => x.chave === chave), sair = `<button class="rem" onclick="mudarAnalise({ desistir: '${esc(chave)}' }, 'Saiu da lista', { fazer: '${esc(chave)}' })">Não vou mais fazer</button>`;
  if (i.recorrenteId) return abrirAssinatura(recorrentes.find(r => r.id === i.recorrenteId));
  if (i.parte === 'cortar') return abrirFolha('', tituloDaDica(i, andamento(i)), `
    <div class="nota">${medidor(i.gasto / i.teto * 100, i.gasto > i.teto ? 'ruim' : '')}</div>
    <p class="nota">${i.gasto > i.teto ? `Passou ${brl0(i.gasto - i.teto)} do combinado.` : `Ainda cabem ${brl0(i.teto - i.gasto)} até ${dm(dados.cicloFim)}.`} O app acompanha sozinho, sem viagem nem festa.</p>
    ${i.media ? `<button class="f-btn" onclick="abrirLimite('${esc(i.categoria)}', ${Math.round(i.media)})">Pôr um limite de ${brl0(i.media)}</button>` : ''}${sair}`);
  const troca = i.parte === 'trocar' && (i.assinaturas || []).some(id => recorrentes.some(r => r.id === id));
  abrirFolha('', tituloDaDica(i, quantoEconomiza(i)), `
    ${i.detalhe ? `<p class="nota">${juntos(i.detalhe)}</p>` : ''}
    <button class="f-btn" onclick="${troca ? `abrirTroca('${esc(chave)}')` : `mudarAnalise({ feito: '${esc(chave)}' }, 'Feito', { refazer: '${esc(chave)}' })`}">Já fiz</button>
    ${fonteDaDica(i, ' sec-b')}${sair}`);
}
// Trocou de plano ou de serviço: o mês só melhora se o valor novo entrar na lista.
function abrirTroca(chave) {
  const i = dados.analise.fazer.find(x => x.chave === chave), itens = i.assinaturas.map(id => recorrentes.find(r => r.id === id)).filter(Boolean);
  abrirFolha(esc(i.titulo), 'Quanto ficou por mês?', `
    ${itens.map(r => campo('tr-' + r.id, esc(maiuscula(r.descricao)), `inputmode="decimal" placeholder="R$ 0" value="${paraCampo(r.valor)}"`)).join('')}
    <p class="nota">Coloque o valor novo. Com zero, a assinatura sai da lista.</p>
    <button class="f-btn" onclick="salvarTroca('${esc(chave)}')">Salvar</button>`);
}
function salvarTroca(chave) {
  const itens = dados.analise.fazer.find(x => x.chave === chave).assinaturas.map(id => recorrentes.find(r => r.id === id)).filter(Boolean).map(r => ({ r, valor: lerValor($('tr-' + r.id).value) }));
  if (itens.some(x => x.valor === null)) return erroFolha('Faltou um valor. Use zero para a que saiu.');
  gravar(async () => {
    for (const { r, valor } of itens) {
      if (valor === 0) await api('/recorrentes/' + r.id, 'DELETE');
      else if (valor !== r.valor) await api('/recorrentes/' + r.id, 'PATCH', { valor, descricao: r.descricao, categoria: r.categoria, escopo: 'sempre' });
    }
    await api('/analise', 'POST', { feito: chave, economia: Math.round(itens.reduce((s, x) => s + x.r.valor - x.valor, 0) * 100) / 100 });
  }, 'Feito, o valor novo já está na lista');
}
function abrirFeita(chave) {
  const i = dados.analise.feitas.find(x => x.chave === chave);
  abrirFolha('Feito em ' + dm(i.feitaEm), tituloDaDica(i, i.economia ? quantoEconomiza(i) : ''), `
    <button class="rem" onclick="mudarAnalise({ refazer: '${esc(chave)}' }, '${i.recorrenteId ? 'Saiu do registro' : 'Voltou para Vou fazer'}')">${i.recorrenteId ? 'Tirar do registro' : 'Ainda não fiz'}</button>`);
}

// ── Limites por categoria ────────────────────────────────────
let listaLimites = [];
function itensDeLimite() {
  const gasto = Object.fromEntries(doMes.cats.map(c => [c.nome, c.valor])), falta = Object.fromEntries(dados.previsao.categorias.map(c => [c.nome, c.restante]));
  return [...new Set([...Object.keys(gasto), ...Object.keys(limites).filter(n => limites[n] > 0)])].filter(n => n !== 'Sem categoria').map(nome => {
    const g = gasto[nome] || 0, limite = limites[nome] || 0;
    return { nome, gasto: g, limite, previsto: g + (falta[nome] || 0), pct: limite > 0 ? Math.round(g / limite * 100) : 0 };
  }).sort((a, b) => (b.limite > 0) - (a.limite > 0) || (a.limite > 0 ? b.pct - a.pct : b.gasto - a.gasto));
}
// Nome, valor e barra: limites, provisionados e cortes do plano.
function progresso({ cara, nome, valor, pct, ruim, esquerda, direita, acao, seta }) {
  const corpo = `${bola(cara)}<div><div class="cima"><span>${esc(curta(nome))}${seta ? SETA : ''}</span><b>${brl0(valor)}</b></div>${pct === null ? '' : medidor(pct, ruim ? 'ruim' : '')}<div class="pontas"><span>${esquerda}</span><span>${direita}</span></div></div>`;
  return acao ? `<button class="meta-l" onclick="${acao}">${corpo}</button>` : `<div class="meta-l">${corpo}</div>`;
}
function renderLimites() {
  listaLimites = itensDeLimite();
  const com = listaLimites.filter(l => l.limite > 0), sem = listaLimites.filter(l => !l.limite), itens = l => l.map(it => progresso({
    cara: aparencia(it.nome), nome: it.nome, valor: it.gasto, pct: it.limite > 0 ? it.pct : null, ruim: it.pct >= 100,
    esquerda: it.limite > 0 ? 'de ' + brl0(it.limite) : 'sem limite', direita: 'previsto ' + brl0(it.previsto), acao: `abrirLimite(listaLimites[${listaLimites.indexOf(it)}].nome)`,
  })).join('');
  $('limites-body').innerHTML = `<h1 class="titulo-t">Limites</h1><div>
    ${cartao(com.length ? itens(com) : '<p class="vazio">Toque em uma categoria para dizer até quanto ela pode ir no mês.</p>')}
    ${sem.length ? bloco('Sem limite', itens(sem)) : ''}</div>`;
}

// ── Plano do mês ─────────────────────────────────────────────
// Uma frase que diz onde o mês vai parar.
function fraseDaRota() {
  const d = dados, p = d.previsao, meta = d.metaEconomia;
  const maximo = d.receita - d.totalGasto - d.planejado; // o que sobra se não gastar mais nada
  let frase;
  if (d.plano && d.plano.cortes.length) frase = `Seguindo o plano, sobram ${brl0(d.plano.sobra)}. A meta é guardar ${brl0(meta)}.`;
  else if (meta <= 0) frase = p.sobraProjetada >= 0 ? 'Sem meta neste mês.' : 'O gasto previsto passa da receita.';
  else if (p.falta <= 0) frase = `A meta de ${brl0(meta)} fecha com ${brl0(p.folga)} de folga.`;
  else if (d.saidas.situacao === 'ok') frase = `Fica a ${brl0(p.falta)} da meta de ${brl0(meta)}, dentro da margem da previsão.`;
  else if (maximo < meta) frase = `A meta de ${brl0(meta)} já não fecha: mesmo sem gastar mais nada, sobram ${brl0(Math.max(0, maximo))}.`;
  else frase = `Faltam ${brl0(p.falta)} para a meta de ${brl0(meta)}, e ainda há ${plural(p.faltam, 'dia', 'dias')} para ajustar.`;
  if (p.dia < 7 && p.comHistorico) frase += ` O mês mal começou, então a conta usa mais o ritmo dos últimos ${p.comHistorico} meses.`;
  return frase;
}
function saidas() {
  const d = dados, p = d.plano;
  if (p) {
    const corpo = p.cortes.length ? p.cortes.map(c => progresso({
      cara: aparencia(c.categoria), nome: c.categoria, valor: c.gasto, pct: c.teto > 0 ? c.gasto / c.teto * 100 : 100, ruim: c.resta < 0,
      esquerda: `de ${brl0(c.teto)} desde ${dm(p.desde)}`, direita: c.resta >= 0 ? 'restam ' + brl0(c.resta) : 'passou ' + brl0(-c.resta),
    })).join('')
      : (p.compras || []).map(c => conta(esc(c.descricao), brl0(c.valor), 'ficou para ' + nomeMes(somarMeses(d.mesChave, 1)))).join('') || conta('Para guardar neste mês', brl0(p.novaMeta), 'era ' + brl0(p.metaAnterior));
    return bloco(esc(p.titulo), corpo + '<button class="f-btn sec-b" onclick="desfazerPlano(this)">Desfazer plano</button>', aoLado('em curso'));
  }
  if (!d.saidas.opcoes.length) return '';
  return bloco('Jeitos de ajustar', d.saidas.opcoes.map(o => `<article class="opcao">
      <div class="cab"><h3>${esc(o.titulo)}</h3>${selo(o.cobre >= d.saidas.falta - 1 ? 'resolve' : 'cobre ' + brl0(o.cobre))}</div>
      ${o.id === 'cortar' ? `<ul>${o.cortes.slice(0, 4).map(c => `<li><span>${esc(curta(c.categoria))}</span><b>${dePara(brl0(c.semanaAntes), brl0(c.semanaDepois))}</b></li>`).join('')}</ul><p>Por semana${o.cortes.length > 4 ? `, com cortes menores em mais ${o.cortes.length - 4}` : ''}.</p>` : ''}
      ${o.id === 'adiar' ? `<ul>${o.compras.map(c => `<li><span>${esc(c.descricao)}</span><b>${brl0(c.valor)}</b></li>`).join('')}</ul>` : ''}
      ${o.id === 'meta' ? `<p>Guardar ${brl0(o.novaMeta)} em vez de ${brl0(d.metaEconomia)}.${o.faltaPara > 0 ? ` Faltariam ${brl0(o.faltaPara)} para a ${esc(o.paraQue)}, que teriam de sair do que já está guardado.` : ''}</p>` : ''}
      <button class="f-btn" style="margin-top:20px" onclick="escolherPlano('${o.id}', this)">Seguir por aqui</button>
    </article>`).join(''), '', '', 'livre');
}
const dePara = (de, para) => `<span class="de-para">${de}${ic('arrow-right')}${para}</span>`;
function renderPlano() {
  const d = dados, p = d.previsao, diaADia = p.categorias.reduce((s, c) => s + c.restante, 0);
  $('plano-body').innerHTML = `
    ${capa(heroi(p.sobraProjetada >= 0 ? `Sobra de ${nomeMes(d.mesChave)}` : `Falta em ${nomeMes(d.mesChave)}`, brl0(Math.abs(p.sobraProjetada)), fraseDaRota()))}
    <div>
    ${saidas()}
    ${bloco('A conta do mês', `
      ${conta('Receita', brl0(d.receita), d.rendas.length > 1 ? d.rendas.map(r => esc(r.nome)).join(' e ') : '')}
      ${conta('Já gasto ou comprometido', brl0(-d.totalGasto), 'fixos, parcelas, provisionados e compras')}
      ${diaADia > 0 ? conta('Dia a dia até o fim', brl0(-diaADia), `perto de ${brl0(p.ritmoDia)} por dia`) : ''}
      ${p.grandes > 0 ? conta('Compras grandes de costume', brl0(-p.grandes), 'pela média dos últimos meses') : ''}
      ${p.planejado > 0 ? conta('Compras planejadas', brl0(-p.planejado)) : ''}
      ${p.extraVR > 0 ? conta('Comida que o vale não cobre', brl0(-p.extraVR), 'o crédito vem menor') : ''}
      ${conta(p.sobraProjetada >= 0 ? 'Sobra prevista' : 'Falta prevista', brl0(p.sobraProjetada), '', 'total')}`)}
    ${d.provisoes.itens.length ? bloco('Provisionado', d.provisoes.itens.map(it => progresso(linhaDaProvisao(it))).join('')) : ''}</div>`;
}
async function escolherPlano(opcao, botao) {
  botao.disabled = true;
  try { await api('/plano', 'POST', { opcao }); toast('Plano ligado', () => api('/plano', 'DELETE')); await desenhar(true); $('view-plano').scrollTop = 0; }
  catch (e) { botao.disabled = false; toast(e.message); }
}
async function desfazerPlano(botao) {
  botao.disabled = true;
  try { await api('/plano', 'DELETE'); toast('Plano desfeito'); await desenhar(true); }
  catch (e) { botao.disabled = false; toast(e.message); }
}

// ── Metas: o que guardar no mês, reserva, casa e carro ───────
// Ilustração de cada meta, em /ilustras: [/casa/i, 'casa.png']. Enquanto não houver uma, entra o anel de vidro.
// Cada ilustração é uma pilha de camadas, de baixo para cima; o movimento está no ilustras.css.
const camada = (arquivo, classe = '') => `<img class="${classe}" src="/ilustras/${arquivo}.webp" alt=""/>`;
const ILUSTRAS = [
  [/reserva/i, 'reserva', () => `${camada('reserva-sombra', 'sombra')}<span class="grupo">${camada('reserva-corpo', 'corpo')}${camada('reserva-brilho', 'brilho')}</span>`],
  [/^(casa|apart)/i, 'casa', () => `${camada('casa-sombra', 'sombra')}<span class="grupo">${camada('casa-vaso', 'vaso')}<span class="camada predio">${camada('casa-predio')}${camada('casa-janela', 'janela')}</span>${camada('casa-terra', 'terra')}</span>`],
  [/decora/i, 'decorar', () => `${camada('decorar-sombra', 'sombra')}<span class="grupo">${camada('decorar-corpo', 'corpo')}</span>`],
  [/impost|itbi/i, 'impostos', () => `${camada('impostos-sombra', 'sombra')}<span class="grupo">${camada('impostos-corpo', 'corpo')}${[1, 2, 3].map(n => camada('impostos-migalha' + n, 'migalha m' + n)).join('')}</span>`],
  [/^carro/i, 'carro', () => camada('carro-corpo', 'corpo')],
  [/investimentos/i, 'invest', () => `${camada('invest-sombra', 'sombra')}<span class="grupo">${camada('invest-corpo', 'corpo')}${camada('invest-rabiola', 'rabiola')}</span>`],
];
const ilustraDe = b => ILUSTRAS.find(([r]) => r.test(b.nome));
const ilustra = ([, nome, camadas]) => `<span class="ilustra"><span class="il il-${nome}">${camadas()}</span></span>`;
const figura = b => ilustraDe(b) ? ilustra(ilustraDe(b)) : `<span class="ilustra anel-c"><canvas data-anel="${b.pct || 0}"></canvas><b>${b.pct === null ? '' : b.pct + '%'}</b></span>`;
const proximaDe = b => (b.proximos || [])[0];
// Sem parcelas nem cronograma, a meta é juntar dinheiro, e não pagar aos poucos.
const juntando = b => b.tipo === 'compra' && !b.parcelas && !b.proximos;
function cartaoMeta(b) {
  const falta = (b.alvo || 0) - (b.valor || 0), completa = b.alvo && falta <= 0, prox = proximaDe(b);
  const g = b.guardado, separado = g ? (g.parcelas ? g.parcelas.valor : 0) + (g.chaves ? g.chaves.valor : 0) : 0;
  const pe = separado ? `Mais ${brl0(separado)} guardados para ela` : prox ? `Próxima parcela em ${dm(prox.data)}, ${brl0(prox.valor)}` : b.parcelas ? `${b.parcelas.pagas} de ${b.parcelas.total} parcelas pagas` : b.atualizadoEm ? 'Atualizado em ' + dm(b.atualizadoEm) : 'Nunca atualizado';
  return `<button class="meta" onclick="abrirMetaDe(${b.id})">
    <span class="meta-n">${esc(b.nome)}</span><span class="meta-e">${completa ? 'Completa' : b.valor === null ? 'Sem valor ainda' : !b.alvo ? 'Sem alvo' : b.chaves ? b.pct + '% pago até as chaves' : (b.tipo === 'reserva' || juntando(b) ? 'Faltam ' : b.pct + '% pago, faltam ') + brl0(falta)}</span>
    ${figura(b)}
    <span class="meta-v">${brl0(b.valor || 0)}${b.alvo && !completa ? ` <span>/ ${fmt0(b.alvo)}</span>` : ''}</span>${b.pct === null || !ilustraDe(b) ? '' : medidor(b.pct, 'meta-i')}
    <span class="meta-p">${pe}</span>
  </button>`;
}
// Metas é o que já foi pago de cada coisa; o dinheiro guardado fica só na aba Investir.
function renderMetas() {
  const d = dados, metas = d.bens.filter(b => b.tipo === 'compra'), p = d.previsao;
  const serie = Object.keys(d.historico).map(m => ({ rotulo: m, nome: mesDoHistorico(m), valor: d.historico[m].balanco, atual: m === d.mes })).filter(m => !m.atual && d.historico[m.rotulo].receita > 0).slice(-6);
  const estado = p.sobraProjetada >= d.metaEconomia ? `deve fechar, com sobra de ${brl0(p.sobraProjetada)}` : d.saidas.situacao === 'ok' ? `quase fecha, com sobra de ${brl0(p.sobraProjetada)}` : `faltam ${brl0(d.metaEconomia - p.sobraProjetada)} para fechar`;
  $('metas-body').innerHTML = `<div class="capa">
    ${heroi('Guardar em ' + nomeMes(d.mesChave), d.metaEconomia > 0 ? brl0(d.metaEconomia) : 'Sem meta', d.metaEconomia > 0 ? estado : 'diga quanto vocês querem guardar')}
    <div class="botoes dentro"><button class="chip" onclick="abrirMeta()">${d.metaEconomia > 0 ? 'Mudar' : 'Definir'}</button><button class="chip" onclick="openSub('plano','Plano do mês')">Ver plano</button></div></div>
    ${metas.length ? `<div class="fila">${metas.map(cartaoMeta).join('')}</div>` : ''}
    <div><div class="fora"><button class="f-btn sec-b" onclick="abrirBem(null,'compra')">Criar outra meta</button></div>
    ${bloco('Compras planejadas', d.planejadas.length ? d.planejadas.map(c => linha({ cara: 'tote-simple', nome: esc(c.descricao), sub: c.mes === d.mesChave ? 'neste mês, já separado' : 'para ' + mesAno(c.mes), valor: brl0(c.valor), acao: `abrirPlanejada(${c.id})` })).join('')
      : '<p class="vazio">Vai comprar algo maior? Coloque aqui e o valor já sai do que dá para gastar.</p>', mais('abrirPlanejada()', 'Adicionar compra planejada'))}
    ${serie.length > 1 ? bloco('Quanto sobrou', colunas(serie, 'sobra', 'em')) : ''}</div>`;
  if (serie.length > 1) lerColuna('sobra', serie.length - 1);
  pintarAneis();
}
function abrirMetaDe(id) { const b = dados.bens.find(x => x.id === id); openSub('bem', b.nome, { id }); }
function renderBem() {
  const b = dados.bens.find(x => x.id === telaAtual.arg.id);
  if (!b) return goBack();
  if (b.guardado && b.chaves) return renderCasa(b);
  const falta = Math.max(0, (b.alvo || 0) - (b.valor || 0)), linhas = [], mensais = (b.proximos || []).filter(p => p.mensal), grandes = (b.proximos || []).filter(p => !p.mensal);
  if (falta) linhas.push(conta('Falta', brl0(falta)));
  if (b.parcelas) {
    linhas.push(conta('Entrada', brl0(b.entrada)), conta('Parcelas pagas', `${b.parcelas.pagas} de ${b.parcelas.total}`), conta('Cada parcela', brl0(b.parcelas.valor), 'até ' + mesAno(b.parcelas.ultima)));
  }
  if (mensais.length) linhas.push(conta('Parcela do mês', brl0(mensais[0].valor), `${dm(mensais[0].data)}, faltam ${mensais.length}`));
  if (b.total) linhas.push(conta('Preço total', brl0(b.total), `${Math.round(b.valor / b.total * 100)}% pago`));
  $('bem-body').innerHTML = `
    <div class="capa">${heroi(esc(b.nome), brl0(b.valor || 0), b.alvo && falta ? `de ${brl0(b.alvo)}${b.proximos ? ' até as chaves' : ''}` : b.alvo ? 'completa' : 'até agora')}
      ${b.pct === null && !ilustraDe(b) ? '' : `<div class="figura-g">${figura(b)}</div>`}</div>
    <div>
      ${linhas.length ? cartao(linhas.join('')) : ''}
      ${b.dividida ? bloco('Onde está', naReserva().map(x => linhaDoInvestimento(x, b.valor)).join('')) : ''}
      ${grandes.length ? bloco('Parcelas grandes', grandes.map(p => linha({ nome: esc(p.nome), sub: `${dm(p.data)} de ${p.data.slice(0, 4)}${p.pagaCom ? ', com ' + esc(p.pagaCom) : ''}`, valor: brl0(p.valor), solto: true })).join('')) : ''}
      ${b.contadas ? `<p class="texto-c">Já conta ${plural(b.contadas, 'parcela que venceu', 'parcelas que venceram')} depois de ${dm(b.atualizadoEm)}.</p>` : b.atualizadoEm ? `<p class="texto-c">Atualizado em ${dm(b.atualizadoEm)}.</p>` : ''}
      <div class="fora">${b.dividida ? `<button class="f-btn" onclick="abrirValores(true)">Atualizar valores</button><button class="f-btn sec-b" style="margin-top:8px" onclick="abrirBem(${b.id})">Mudar o alvo</button>` : `<button class="f-btn" onclick="abrirBem(${b.id})">Atualizar valor</button>`}</div>
    </div>`;
  pintarAneis();
}

// Apartamento na planta: o que já foi pago, o que está guardado e o que ainda falta, sem misturar.
function renderCasa(b) {
  const { parcelas, chaves, fgts } = b.guardado, p = parcelas ? parcelas.valor : 0, falta = Math.max(0, b.alvo - b.valor - p);
  const mensais = b.proximos.filter(x => x.mensal), grandes = b.proximos.filter(x => !x.mensal);
  const cor = (c, nome) => `<i class="cor ${c}"></i>${nome}`, informar = '<i class="chip-mini">Informar</i>';
  const bolso = (x, vazio) => (!x ? vazio : x.lugar ? 'em ' + esc(x.lugar) : 'anotado em ' + dm(x.em));
  const parte = (v, c) => (v > 0 ? `<i class="${c}" style="flex-grow:${v / b.alvo}"></i>` : '');
  $('bem-body').innerHTML = `
    ${capa(heroi(esc(b.nome), brl0(b.valor), `já pagos, de ${brl0(b.alvo)} até as chaves`) + `<div class="figura-g">${figura(b)}</div>`)}
    <div>
      <section class="cartao"><div class="partes fina" role="img" aria-label="${brl0(b.valor)} pagos, ${brl0(p)} guardados e ${brl0(falta)} a juntar">${parte(b.valor, 'pago')}${parte(p, 'guardado')}${parte(falta, 'falta')}</div>
      ${linha({ nome: cor('pago', 'Já pago'), sub: 'entrada, corretagem e parcelas', valor: brl0(b.valor), acao: `abrirBem(${b.id})` })}
      ${linha({ nome: cor('guardado', 'Guardado para as parcelas'), sub: bolso(parcelas, 'o que já está separado'), valor: parcelas ? brl0(p) : informar, acao: `abrirGuardado(${b.id}, 'parcelas')` })}
      ${linha({ nome: cor('falta', 'Falta juntar'), sub: `até ${mesAno(b.chaves.em)}`, valor: brl0(falta) })}</section>
      ${bloco('Nas chaves', `
        ${linha({ nome: 'Saldo da construtora', sub: 'iria todo para o financiamento', valor: brl0(b.chaves.valor) })}
        ${linha({ nome: 'Correção até lá', sub: 'INCC estimado em 6,6% ao ano', valor: '+ ' + brl0(b.chaves.correcao) })}
        ${linha({ nome: 'Guardado para antecipar', sub: bolso(chaves, 'para financiar menos'), valor: chaves ? '- ' + brl0(chaves.valor) : informar, acao: `abrirGuardado(${b.id}, 'chaves')` })}
        ${linha({ nome: 'FGTS', sub: 'previsto para ' + mesAno(b.chaves.em), valor: fgts === null ? informar : '- ' + brl0(fgts), acao: `abrirGuardado(${b.id}, 'fgts')` })}
        ${linha({ nome: 'Sobra para financiar', valor: brl0(b.chaves.aFinanciar), classe: 'total' })}
        <p class="nota">Fora o ITBI e o registro, que são pagos na mesma época.</p>`, aoLado(mesAno(b.chaves.em)))}
      ${grandes.length ? bloco('Parcelas grandes', grandes.map(x => linha({ nome: esc(x.nome), sub: `${dm(x.data)} de ${x.data.slice(0, 4)}${x.coberto >= x.valor ? ', já guardada' : x.coberto > 0 ? `, ${brl0(x.coberto)} guardados` : x.pagaCom ? ', com ' + esc(x.pagaCom) : ''}`, valor: brl0(x.valor), solto: true })).join('')) : ''}
      ${mensais.length ? bloco('Todo mês', linha({ nome: 'Parcela da construtora', sub: `próxima em ${dm(mensais[0].data)}, faltam ${mensais.length}`, valor: brl0(mensais[0].valor) })) : ''}
      <p class="texto-c">${b.total ? `O apartamento custa ${brl0(b.total)} no total. ` : ''}${b.contadas ? `Já conta ${plural(b.contadas, 'parcela que venceu', 'parcelas que venceram')} depois de ${dm(b.atualizadoEm)}.` : `Valores de ${dm(b.atualizadoEm)}.`}</p>
    </div>`;
}
const GUARDADOS = {
  parcelas: ['Quanto está guardado para as parcelas?', 'É o dinheiro separado para as parcelas grandes que ainda vão vencer. Quando uma vencer, eu desconto daqui.'],
  chaves: ['Quanto está guardado para antecipar?', 'É o que vai abater o saldo nas chaves, para financiar menos.'],
  fgts: ['Quanto deve ter de FGTS nas chaves?', 'O FGTS fica preso até lá, então não conta como guardado.'],
};
function abrirGuardado(id, para) {
  const b = dados.bens.find(x => x.id === id), g = b.guardado[para], valor = para === 'fgts' ? g : g && g.valor;
  const inv = dados.bens.filter(x => x.tipo === 'investimento' && x.valor > 0), [titulo, nota] = GUARDADOS[para];
  abrirFolha(esc(b.nome), titulo, `
    <input class="big-inp" id="gd-valor" inputmode="decimal" placeholder="R$ 0" value="${paraCampo(valor)}" aria-label="${titulo}"/>
    ${para === 'fgts' ? '' : `<label class="f-lbl" for="gd-onde">Onde está esse dinheiro?</label>
    <select class="f-sel" id="gd-onde"><option value="">Em outro lugar</option>${inv.map(x => `<option value="${x.id}"${g && g.onde === x.id ? ' selected' : ''}>${esc(x.nome)} (${brl0(x.valor)})</option>`).join('')}</select>`}
    <p class="nota">${nota}${para === 'fgts' ? '' : ' Se estiver num investimento daqui, não conto duas vezes.'}</p>
    <button class="f-btn" onclick="salvarGuardado(${id}, '${para}')">Salvar</button>`, 'gd-valor');
}
function salvarGuardado(id, para) {
  gravar(() => api(`/bens/${id}/guardado`, 'POST', { para, valor: lerValor($('gd-valor').value), onde: $('gd-onde') ? $('gd-onde').value : '' }), 'Anotado');
}

// ── Investir ─────────────────────────────────────────────────
// Dinheiro guardado para a casa que não está em nenhum investimento cadastrado.
// Tudo é investimento, em dois grupos: o que forma a reserva e o que está livre. A reserva dividida é a soma dos lugares dela.
const naReserva = () => dados.bens.filter(b => b.naReserva).sort((a, b) => (b.valor || 0) - (a.valor || 0));
const livres = () => dados.bens.filter(b => b.tipo === 'investimento' && !b.naReserva).sort((a, b) => (b.valor || 0) - (a.valor || 0));
function investido() {
  const reserva = dados.bens.find(b => b.tipo === 'reserva'), somar = l => l.reduce((s, b) => s + (b.valor || 0), 0), todos = [...naReserva(), ...livres()];
  const guardado = reserva ? reserva.valor || 0 : 0, livre = somar(livres());
  return { reserva, todos, guardado, livre, total: guardado + livre, dif: todos.reduce((s, b) => s + mudou(b), 0), ultima: todos.map(b => b.atualizadoEm || '').sort().at(-1) };
}
function linhaDoInvestimento(b, total) {
  const m = mudou(b), sub = b.separado ? brl0(b.separado) + ' são da casa' : b.rende ? 'rende ' + esc(b.rende) : b.valor ? Math.max(1, Math.round(b.valor / total * 100)) + '% do total' : 'sem valor ainda';
  return linha({ cara: aparenciaDoBem(b), nome: esc(b.nome), sub, valor: b.valor === null ? '<i class="chip-mini">Informar</i>' : brl0(b.valor), abaixo: Math.abs(m) >= 1 ? (m > 0 ? '+' : '-') + brl0(Math.abs(m)) : '', acao: `abrirBem(${b.id})` });
}
function renderInvestir() {
  const { reserva, todos, guardado, livre, total, dif, ultima } = investido(), partes = naReserva(), lugares = livres(), fatias = porLugar();
  $('investir-body').innerHTML = `<div class="capa">
    ${heroi('Total investido', brl0(total), Math.abs(dif) >= 1 ? `${dif > 0 ? '+' : '-'}${brl0(Math.abs(dif))} desde a última vez` : ultima ? 'valores de ' + dm(ultima) : 'informe os valores uma vez por mês')}
    ${fatias.length > 1 ? '<div class="dentro"><div id="rosca-inv"></div></div>' : ''}
    <div class="botoes dentro"><button class="chip" onclick="abrirValores()"${todos.length ? '' : ' disabled'}>Atualizar valores</button><button class="chip" onclick="abrirBem(null,'investimento')">Adicionar</button></div></div>
    ${reserva ? `<div class="fila">${cartaoMeta(reserva)}${cartaoLivre(livre, total, lugares)}</div>` : ''}
    <div>
      ${partes.length ? bloco('Reserva', partes.map(b => linhaDoInvestimento(b, total)).join(''), aoLado(brl0(guardado))) : ''}
      <section class="bloco cartao" id="grupo-livre"><h2 class="bloco-t">Livre${aoLado(brl0(livre))}</h2>${lugares.map(b => linhaDoInvestimento(b, total)).join('') || '<p class="vazio">Nada fora da reserva ainda.</p>'}
      ${todos.some(b => b.valor === null || b.dias > 45) ? '<p class="texto-c">Há valor antigo aqui. Atualizar uma vez por mês já basta.</p>' : ''}</section>
    </div>`;
  if (fatias.length > 1) porRosca('rosca-inv', emFatias(fatias, 'Outros'), 'Total investido, por lugar');
  pintarAneis();
}
// O gráfico soma por lugar: vários cofrinhos do mesmo banco são uma fatia só.
function porLugar() {
  const { reserva, todos, guardado } = investido(), nome = b => b.onde || b.nome, itens = naReserva().length || !guardado ? todos : [reserva, ...todos], grupos = {};
  itens.filter(b => b.valor > 0).forEach(b => { (grupos[nome(b)] ??= []).push(b); });
  return Object.entries(grupos).map(([lugar, dele]) => ({ nome: lugar, valor: dele.reduce((s, b) => s + b.valor, 0), acao: () => dele.length > 1 ? abrirLugar(lugar, dele) : dele[0].tipo === 'reserva' ? abrirMetaDe(dele[0].id) : abrirBem(dele[0].id) })).sort((a, b) => b.valor - a.valor);
}
function abrirLugar(lugar, itens) {
  const soma = itens.reduce((s, b) => s + b.valor, 0);
  abrirFolha(esc(lugar), brl0(soma), itens.sort((a, b) => b.valor - a.valor).map(b => linhaDoInvestimento(b, investido().total)).join(''));
}
function cartaoLivre(livre, total, lugares) {
  return `<button class="meta" onclick="$('grupo-livre').scrollIntoView({ behavior: 'smooth' })">
    <span class="meta-n">Livre</span><span class="meta-e">${lugares.length ? plural(lugares.length, 'investimento', 'investimentos') : 'Nada fora da reserva'}</span>
    ${figura({ nome: 'Investimentos' })}
    <span class="meta-v">${brl0(livre)}</span><span class="meta-p">${total ? Math.round(livre / total * 100) + '% do total' : ''}</span>
  </button>`;
}


// ── Folha de baixo ───────────────────────────────────────────
function abrirFolha(rotulo, titulo, corpo, foco) {
  $('folha-corpo').innerHTML = `<div class="grab"></div>${rotulo ? `<div class="sheet-s">${rotulo}</div>` : ''}<div class="sheet-t">${titulo}</div>${corpo}<div class="f-msg" id="folha-msg" role="alert"></div>`;
  $('folha-corpo').scrollTop = 0;
  $('folha').classList.add('open');
  $('toast').classList.remove('on');
  if (foco) setTimeout(() => { const el = $(foco); if (el) el.focus(); }, 150);
}
function fecharFolha() { $('folha').classList.remove('open'); }
document.addEventListener('keydown', e => { if (e.key === 'Escape') fecharFolha(); });
// O valor grande sempre leva o R$ na frente, inclusive enquanto a pessoa digita.
document.addEventListener('input', e => {
  if (!e.target.classList.contains('big-inp')) return;
  const digitado = e.target.value.replace(/^R?\$?\s*/, '');
  e.target.value = digitado ? 'R$ ' + digitado : '';
}, true);
const erroFolha = msg => { $('folha-msg').textContent = msg; };

// Grava, fecha a folha, avisa e atualiza a tela. O erro aparece na própria folha.
async function gravar(pedido, aviso, desfazer) {
  const botoes = [...document.querySelectorAll('#folha-corpo button')];
  botoes.forEach(b => { b.disabled = true; });
  erroFolha('');
  try { await pedido(); }
  catch (e) { botoes.forEach(b => { b.disabled = false; }); erroFolha(e.message); return; }
  fecharFolha();
  toast(aviso, desfazer);
  await desenhar(true);
}
const campo = (id, rotulo, atributos) => `<label class="f-lbl" for="${id}">${rotulo}</label><input class="f-inp" id="${id}" ${atributos}/>`;
function seg(id, rotulo, opcoes, atual) {
  return `${rotulo ? `<label class="f-lbl">${rotulo}</label>` : ''}<div class="seg" id="${id}" data-valor="${esc(atual)}">${opcoes.map(([v, t]) => `<button type="button" class="${v === atual ? 'on' : ''}" onclick="escolherSeg('${id}','${v}')" data-v="${v}">${t}</button>`).join('')}</div>`;
}
function escolherSeg(id, v) {
  $(id).dataset.valor = v;
  $(id).querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  if (id === 'g-modo' || id === 'g-quando') formularioDoGasto();
  if (id === 'r-media') formularioDaMedia();
}
const valorSeg = id => $(id).dataset.valor;

// ── Lançar e editar gasto ────────────────────────────────────
function quemSalvo() { try { return localStorage.getItem('quem') || 'Pablo'; } catch { return 'Pablo'; } }
const sugestoesEvento = () => `<datalist id="eventos">${[...new Set(['Viagem', 'Natal', 'Aniversário', ...vista.eventos.map(e => e.nome)])].map(e => `<option value="${esc(e)}"></option>`).join('')}</datalist>`;
async function abrirGasto(modo = 'gasto') {
  await categorias().catch(() => {});
  abrirFolha('', seg('g-modo', '', [['gasto', 'Já gastei'], ['prov', 'Provisionado']], modo), `
    <input class="big-inp" id="g-valor" inputmode="decimal" placeholder="R$ 0,00" aria-label="Valor"/>
    ${campo('g-desc', 'O que foi?', 'maxlength="60"')}
    <label class="f-lbl" for="g-cat">Categoria</label>
    <select class="f-sel" id="g-cat">${opcoesCategoria('', 'Escolher depois')}</select>
    <div id="g-prov" hidden>
      ${seg('g-quando', 'Quando', [['mes', 'Só ' + nomeMes(dados.mesChave)], ['sempre', 'Todo mês'], ['outro', 'Outro mês']], 'mes')}
      <div id="g-outro" hidden>${campo('g-mes', 'Qual mês', `type="month" min="${dados.mesChave}" value="${somarMeses(dados.mesChave, 1)}"`)}</div>
      <p class="nota">Já sai do que você pode gastar. Quando a compra cair nessa categoria, ela desconta daqui e não conta duas vezes.</p>
    </div>
    <div id="g-gasto">
    ${seg('g-quem', 'Quem gastou', [['Pablo', 'Pablo'], ['Mariana', 'Mariana']], quemSalvo())}
    ${seg('g-meio', 'Pago com', [['cartao', 'Cartão ou Pix'], ['vr', 'Vale']], 'cartao')}
    <button type="button" class="mais-op" id="g-abre" onclick="$('g-mais').hidden=false;this.hidden=true">Parcelas, data ou viagem</button>
    <div id="g-mais" hidden>
      <div class="duas"><div>${campo('g-parc', 'Parcelas', 'type="number" inputmode="numeric" min="1" max="48" value="1"')}</div><div>${campo('g-data', 'Data', `type="date" value="${hojeISO()}"`)}</div></div>
      <p class="nota">Parcelado: o valor lá em cima é o de cada parcela.</p>
      ${campo('g-evento', 'Viagem ou festa', 'maxlength="40" list="eventos" placeholder="ex: Viagem"')}${sugestoesEvento()}
    </div></div>
    <button class="f-btn" id="g-botao" onclick="salvarGasto()">Lançar</button>`, 'g-valor');
  formularioDoGasto();
}
// O mesmo formulário serve para o que já saiu e para o que ainda vai sair.
function formularioDoGasto() {
  const prov = valorSeg('g-modo') === 'prov';
  $('g-gasto').hidden = prov; $('g-prov').hidden = !prov;
  $('g-outro').hidden = valorSeg('g-quando') !== 'outro';
  $('g-desc').placeholder = prov ? 'ex: presente de aniversário' : 'ex: café';
  document.querySelector('[for=g-desc]').textContent = prov ? 'O que vai ser?' : 'O que foi?';
  $('g-cat').options[0].text = prov ? 'Escolher' : 'Escolher depois';
  $('g-botao').textContent = prov ? 'Provisionar' : 'Lançar';
}
function salvarProvisionado(valor, descricao) {
  const categoria = $('g-cat').value, quando = valorSeg('g-quando'), inicio = quando === 'outro' ? $('g-mes').value : dados.mesChave;
  if (!categoria) return erroFolha('Escolha a categoria: é por ela que a compra desconta.');
  if (!/^\d{4}-\d{2}$/.test(inicio)) return erroFolha('Faltou o mês.');
  gravar(() => api('/recorrentes', 'POST', { tipo: 'provisionados', valor, descricao, categoria, inicio, fim: quando === 'sempre' ? '' : inicio }), `Provisionado: ${brl(valor)} para ${descricao}`);
}
function salvarGasto() {
  const valor = lerValor($('g-valor').value), descricao = $('g-desc').value.trim(), quem = valorSeg('g-quem');
  if (!valor) return erroFolha('Faltou o valor.');
  if (!descricao) return erroFolha('Faltou dizer o que foi.');
  if (valorSeg('g-modo') === 'prov') return salvarProvisionado(valor, descricao);
  try { localStorage.setItem('quem', quem); } catch {}
  const corpo = { valor, descricao, categoria: $('g-cat').value, quem, meio: valorSeg('g-meio'), parcelas: Number($('g-parc').value) || 1, data: $('g-data').value, evento: $('g-evento').value };
  gravar(() => api('/gastos', 'POST', corpo), `Lançado: ${brl(valor)} em ${descricao}`);
}

async function abrirEdicao(id) {
  const t = porId.get(id);
  if (!t) return;
  await categorias().catch(() => {});
  const parcela = / \d+\/\d+$/.test(t.descricao);
  abrirFolha([t.quem, { carteira: 'veio da Carteira', telegram: 'veio do Telegram', app: 'lançado no app', importado: 'veio da planilha', planilha: 'veio da planilha' }[t.origem]].filter(Boolean).map(esc).join(' · '), 'Editar gasto', `
    <input class="big-inp" id="e-valor" inputmode="decimal" value="R$ ${paraCampo(t.valor)}" aria-label="Valor"/>
    ${campo('e-desc', 'O que foi?', `maxlength="120" value="${esc(t.descricao)}"`)}
    <label class="f-lbl" for="e-cat">Categoria</label>
    <select class="f-sel" id="e-cat">${opcoesCategoria(t.categoria, 'Sem categoria')}</select>
    ${t.data ? campo('e-data', 'Data', `type="date" value="${t.data}"`) : ''}
    ${campo('e-evento', 'Viagem ou festa', `maxlength="40" list="eventos" placeholder="nenhuma" value="${esc(t.evento || '')}"`)}${sugestoesEvento()}
    ${seg('e-meio', 'Pago com', [['cartao', 'Cartão ou Pix'], ['vr', 'Vale']], t.meio || 'cartao')}
    ${parcela ? '<p class="nota">Categoria e viagem mudam em todas as parcelas. O resto, só nesta.</p>' : ''}
    <button class="f-btn" onclick="salvarEdicao(${id})">Salvar</button>
    <button class="rem" onclick="apagarGasto(${id})">Apagar ${parcela ? 'esta parcela' : 'gasto'}</button>`);
}
function salvarEdicao(id) {
  const t = porId.get(id), valor = lerValor($('e-valor').value), m = {};
  if (!valor) return erroFolha('Faltou o valor.');
  const novo = { valor, descricao: $('e-desc').value.trim(), categoria: $('e-cat').value, evento: $('e-evento').value.trim(), meio: valorSeg('e-meio'), ...(t.data ? { data: $('e-data').value } : {}) };
  const antes = { ...t, categoria: t.categoria === 'Sem categoria' ? '' : t.categoria, evento: t.evento || '', meio: t.meio || 'cartao' };
  Object.keys(novo).forEach(k => { if (novo[k] !== antes[k]) m[k] = novo[k]; });
  if (!Object.keys(m).length) return fecharFolha();
  gravar(async () => { await api('/gastos/' + id, 'PATCH', m); await reabrirMes(); }, 'Gasto atualizado');
}
function apagarGasto(id) {
  gravar(async () => { await api('/gastos/' + id, 'DELETE'); await reabrirMes(); }, 'Gasto apagado', async () => { await api(`/gastos/${id}/restaurar`, 'POST'); await reabrirMes(); });
}
// Editando um mês passado, ele precisa ser lido de novo.
async function reabrirMes() { if (!vista.atual) vista = montarVista(await api('/meses/' + vista.mes), false); }

// ── Vale ─────────────────────────────────────────────────────
// Quanto tem, até quando dura e as compras pagas com ele.
function renderVale() {
  const v = dados.vr, compras = vista.vale, aberto = v && v.saldo !== null;
  $('parte-topo').innerHTML = v ? botaoDeCima('Atualizar saldo', 'abrirSaldoVR()') : botaoDeCima('Cadastrar o vale', "openSub('ajustes','Ajustes')");
  $('parte').innerHTML = `
    ${v ? cartao(`
      ${v.estado === 'acaba-antes' ? linha({ cara: 'gauge', nome: 'Para durar até ' + dm(v.proximoEm), sub: `o ritmo atual é de ${brl0(v.porDia)} por dia`, valor: brl0(v.idealPorDia), abaixo: 'por dia' }) : ''}
      ${linha({ cara: 'calendar-blank', nome: 'Próximo crédito', sub: v.diaConfirmado ? dm(v.proximoEm) : 'falta dizer o dia em Ajustes', valor: brl0(v.proximoValor) })}`) : ''}
    ${bloco(seletorDeMes('Compras de '), compras.map(t => linhaGasto({ ...t, meio: '' })).join('') || '<p class="vazio">Nenhuma compra com o vale neste mês.</p>', compras.length ? aoLado(brl0(compras.reduce((s, t) => s + t.valor, 0))) : '')}
    ${aberto ? `<p class="texto-c">O saldo parte do que foi informado em ${dm(v.lidoEm)}${v.creditoEm > v.lidoEm ? `, soma o crédito de ${dm(v.creditoEm)}` : ''} e desconta o que for lançado com o vale.</p>` : ''}`;
}
function notaDoVale() {
  const v = dados.vr, notas = [];
  if (v.estado === 'aprendendo') notas.push('Com mais alguns dias de uso eu calculo quando acaba.');
  if (v.estado === 'acaba-antes') notas.push(`Deve acabar em <b>${dm(v.acabaEm)}</b>, ${plural(v.diasSem, 'dia', 'dias')} antes do próximo. Para durar, use até <b>${brl0(v.idealPorDia)}</b> por dia.`);
  if (v.estado === 'dura') notas.push(`No ritmo de ${brl0(v.porDia)} por dia, dura até o próximo crédito.`);
  if (v.estado === 'acabou') notas.push('Até o próximo crédito, mercado e comida saem do cartão.');
  notas.push(v.diaConfirmado ? `O próximo cai em <b>${dm(v.proximoEm)}</b>, com <b>${brl0(v.proximoValor)}</b>${v.reducao && v.reducao.em === v.proximoEm ? `, ${brl0(v.reducao.valor)} a menos que o normal. A previsão do mês já conta com isso` : ''}.` : 'Falta dizer em Ajustes o dia em que ele cai.');
  return notas.join(' ');
}
function abrirSaldoVR() {
  const v = dados.vr;
  abrirFolha('Vale', 'Quanto tem hoje?', `
    <input class="big-inp" id="v-saldo" inputmode="decimal" placeholder="${v && v.saldo !== null ? brl0(v.saldo) : 'R$ 0,00'}" aria-label="Saldo do vale" onkeydown="if(event.key==='Enter')salvarSaldoVR()"/>
    ${v ? `<p class="nota">${notaDoVale()}</p>` : ''}
    <button class="f-btn" onclick="salvarSaldoVR()">Salvar saldo</button>`, 'v-saldo');
}
function salvarSaldoVR() {
  const valor = lerValor($('v-saldo').value);
  if (valor === null) return erroFolha('Digite o saldo. Se acabou, digite 0.');
  gravar(() => api('/vr/saldo', 'POST', { valor }), 'Saldo do vale anotado');
}

// ── Meta de guardar e limites ────────────────────────────────
function abrirMeta() {
  const atual = Math.round(dados.metaEconomia || 0);
  const opcoes = [0, 1000, 2000, 3000, 4000, 5000].filter(v => v !== atual).slice(0, 5);
  abrirFolha('Fatura de ' + nomeMes(dados.mesChave), 'Quanto guardar neste mês', `
    <input class="big-inp" id="m-valor" inputmode="numeric" placeholder="R$ 0" value="${atual ? 'R$ ' + paraCampo(atual) : ''}" aria-label="Meta do mês" oninput="previaMeta()" onkeydown="if(event.key==='Enter')salvarMeta()"/>
    <div class="chips">${opcoes.map(v => `<button class="chip" onclick="$('m-valor').value='R$ ${paraCampo(v)}';previaMeta()">${v ? brl0(v) : 'Sem meta'}</button>`).join('')}</div>
    <p class="nota" id="m-previa"></p>
    <button class="f-btn" onclick="salvarMeta()">Salvar meta</button>`, 'm-valor');
  previaMeta();
}
function previaMeta() {
  const v = lerValor($('m-valor').value), d = dados;
  if (v === null) { $('m-previa').textContent = ''; return; }
  const sobra = d.receita - d.totalGasto - d.planejado - v, p = d.metaPara;
  $('m-previa').textContent = (sobra >= 0
    ? `Com essa meta ainda dá para gastar ${brl0(sobra)}, cerca de ${brl0(sobra / Math.max(1, d.diasRestantes))} por dia.`
    : `Com essa meta o mês já passou ${brl0(-sobra)} do que podia.`)
    + (p && v < p.valor ? ` Ela não cobre a ${p.nome}, de ${brl0(p.valor)}.` : '');
}
function salvarMeta() {
  const valor = lerValor($('m-valor').value);
  if (valor === null) return erroFolha('Digite um valor. Zero deixa o mês sem meta.');
  gravar(() => api('/meta-economia', 'POST', { valor }), valor > 0 ? 'Meta de ' + brl0(valor) + ' gravada' : 'Mês sem meta');
}
let limiteDe = '';
function abrirLimite(categoria, sugerido = '') {
  limiteDe = categoria;
  const sug = (dados.sugestoesMetas || {})[categoria] || 0, atual = limites[categoria] || 0;
  abrirFolha('Limite de gasto no mês', esc(categoria), `
    ${campo('l-valor', 'Valor mensal', `inputmode="numeric" placeholder="R$ 0" value="${atual || sugerido}" onkeydown="if(event.key==='Enter')salvarLimite()"`)}
    ${sug > 0 ? `<p class="nota">A média dos últimos 3 meses é ${brl0(sug)}.</p>` : ''}
    <button class="f-btn" onclick="salvarLimite()">Salvar limite</button>
    ${atual ? '<button class="rem" onclick="salvarLimite(0)">Remover limite</button>' : ''}`, 'l-valor');
}
function salvarLimite(fixo) {
  const valor = fixo === undefined ? lerValor($('l-valor').value) : fixo;
  if (valor === null) return erroFolha('Faltou o valor.');
  gravar(() => api('/metas', 'POST', { categoria: limiteDe, valor: Math.round(valor) }), valor > 0 ? 'Limite gravado' : 'Limite removido');
}

// ── Compras planejadas ───────────────────────────────────────
function abrirPlanejada(id, sugestao = {}) {
  const c = id && dados.planejadas.find(x => x.id === id);
  if (c) {
    const mudar = (acao, texto) => `gravar(() => api('/planejadas/${id}', 'PATCH', { acao: '${acao}' }), '${texto}')`;
    return abrirFolha(c.mes === dados.mesChave ? 'Planejada para este mês' : 'Planejada para ' + mesAno(c.mes), esc(c.descricao), `
      <div class="big" style="margin-top:22px">${brl0(c.valor)}</div>
      <p class="nota">Quando a compra cair no cartão, toque em "Já comprei" para ela não contar duas vezes.</p>
      <button class="f-btn" onclick="${mudar('feita', 'Compra feita')}">Já comprei</button>
      <button class="f-btn sec-b" onclick="${mudar('adiar', 'Ficou para o mês seguinte')}">Deixar para o mês seguinte</button>
      <button class="rem" onclick="${mudar('apagar', 'Compra apagada')}">Apagar</button>`);
  }
  abrirFolha('Compra planejada', 'O que vão comprar?', `
    ${campo('p-desc', 'Descrição', `maxlength="60" placeholder="ex: Presente de aniversário" value="${esc(sugestao.descricao || '')}"`)}
    ${campo('p-valor', 'Valor', `inputmode="decimal" placeholder="R$ 0" value="${paraCampo(sugestao.valor)}"`)}
    <label class="f-lbl" for="p-mes">Quando</label>
    <select class="f-sel" id="p-mes">${[0, 1, 2, 3, 4, 5].map(n => somarMeses(dados.mesChave, n)).map((m, i) => `<option value="${m}">${i ? 'Fatura de ' + mesAno(m) : 'Neste mês'}</option>`).join('')}</select>
    <button class="f-btn" onclick="salvarPlanejada()">Salvar</button>`, sugestao.valor ? '' : 'p-desc');
}
function salvarPlanejada() {
  const descricao = $('p-desc').value.trim(), valor = lerValor($('p-valor').value);
  if (!descricao || !valor) return erroFolha('Faltou a descrição ou o valor.');
  gravar(() => api('/planejadas', 'POST', { descricao, valor, mes: $('p-mes').value }), 'Compra planejada');
}

// ── Editar reserva, investimento ou compra ───────────────────
function abrirBem(id, tipo) {
  const b = id ? dados.bens.find(x => x.id === id) : { tipo, nome: '', valor: null, alvo: null };
  const parcelado = Boolean(b.parcelas);
  const rotulo = { reserva: 'Reserva', investimento: 'Investimento', compra: 'Compra ou meta' }[b.tipo];
  const nomeValor = parcelado ? 'Entrada paga' : juntando(b) ? 'Quanto já juntaram' : b.tipo === 'compra' ? 'Quanto já pagaram' : 'Quanto tem hoje';
  abrirFolha(rotulo, id ? esc(b.nome) : 'Adicionar', `
    ${campo('b-nome', 'Nome', `maxlength="40" value="${esc(b.nome)}" placeholder="${b.tipo === 'investimento' ? 'ex: Tesouro Selic' : 'ex: Viagem de férias'}"`)}
    ${b.dividida ? '' : campo('b-valor', nomeValor, `inputmode="decimal" placeholder="R$ 0" value="${paraCampo(parcelado ? b.entrada : b.valor)}"`)}
    ${b.tipo === 'investimento' ? campo('b-rende', 'Quanto rende (opcional)', `maxlength="40" value="${esc(b.rende || '')}" placeholder="ex: 120% do CDI"`) + campo('b-onde', 'Onde está (opcional)', `maxlength="40" value="${esc(b.onde || '')}" placeholder="ex: Mercado Pago"`) : ''}
    ${b.tipo === 'investimento' && dados.bens.some(x => x.tipo === 'reserva') ? seg('b-reserva', 'Grupo', [['livre', 'Livre'], ['reserva', 'Reserva']], b.naReserva ? 'reserva' : 'livre') : ''}
    ${b.dividida ? '<p class="nota">O valor é a soma dos lugares onde ela está. Mude cada um na tela da reserva.</p>' : ''}
    ${b.tipo === 'investimento' ? '' : campo('b-alvo', b.tipo === 'reserva' ? 'Alvo da reserva' : b.proximos ? 'Total até as chaves' : 'Valor total', `inputmode="decimal" placeholder="${parcelado ? 'calculado pelas parcelas' : 'R$ 0'}" value="${parcelado ? '' : paraCampo(b.alvo)}"`)}
    ${parcelado ? '<p class="nota">As parcelas pagas são contadas sozinhas, pelo que está em Fixos e renda.</p>' : ''}
    ${b.proximos ? '<p class="nota">Use o "Total pago" do extrato da construtora mais a corretagem. As parcelas que vencerem depois de hoje entram sozinhas.</p>' : ''}
    <button class="f-btn" onclick="salvarBem(${id || 'null'}, '${b.tipo}')">Salvar</button>
    ${id ? `<button class="rem" onclick="apagarBem(${id})">Apagar</button>` : ''}`, id ? 'b-valor' : 'b-nome');
}
function salvarBem(id, tipo) {
  const corpo = { tipo, nome: $('b-nome').value.trim(), valor: $('b-valor') ? lerValor($('b-valor').value) : dados.bens.find(b => b.id === id).valor, alvo: $('b-alvo') ? lerValor($('b-alvo').value) : null };
  if ($('b-rende')) corpo.rende = $('b-rende').value;
  if ($('b-onde')) corpo.onde = $('b-onde').value;
  if ($('b-reserva')) corpo.naReserva = $('b-reserva').dataset.valor === 'reserva';
  if (!corpo.nome) return erroFolha('Faltou o nome.');
  gravar(() => api('/bens' + (id ? '/' + id : ''), id ? 'PATCH' : 'POST', corpo), 'Atualizado');
}
// Todos os investimentos em uma folha só; grava apenas os que mudaram.
function abrirValores(soReserva) {
  const inv = [...naReserva(), ...(soReserva ? [] : livres())];
  abrirFolha(soReserva ? 'Reserva' : 'Investimentos', 'Quanto tem em cada um?', inv.map(b => campo('iv-' + b.id, esc(b.nome), `inputmode="decimal" placeholder="R$ 0" value="${paraCampo(b.valor)}"`)).join('') + '<button class="f-btn" onclick="salvarValores()">Salvar</button>');
}
function salvarValores() {
  const mudados = dados.bens.filter(b => b.tipo === 'investimento' && $('iv-' + b.id)).map(b => ({ b, valor: lerValor($('iv-' + b.id).value) })).filter(({ b, valor }) => valor !== null && valor !== b.valor);
  if (!mudados.length) return fecharFolha();
  gravar(async () => { for (const { b, valor } of mudados) await api('/bens/' + b.id, 'PATCH', { tipo: b.tipo, nome: b.nome, valor, alvo: b.alvo }); }, 'Valores atualizados');
}
let apagarBemCerto = null;
function apagarBem(id) {
  if (apagarBemCerto !== id) { apagarBemCerto = id; return erroFolha('O histórico de valores vai junto. Toque de novo em Apagar para confirmar.'); }
  apagarBemCerto = null;
  gravar(() => api('/bens/' + id, 'DELETE'), 'Apagado');
}

// ── Contas a pagar ───────────────────────────────────────────
const quandoVence = iso => `${SEMANA[new Date(iso + 'T00:00:00Z').getUTCDay()]}, ${dm(iso)}`;
const valorDaConta = c => (c.valor === null ? '' : c.certo ? brl(c.valor) : 'cerca de ' + brl0(c.valor));
const urgente = c => c.dias <= 0;
// O prazo é o último dia útil: vencimento em feriado ou fim de semana não espera.
const prazoDaConta = c => (c.atraso ? `${plural(c.atraso, 'dia', 'dias')} de atraso` : c.dias <= 0 ? 'Pague hoje' : c.dias === 1 ? 'Pague até amanhã' : `Faltam ${c.dias} dias`);
function vencimento(c) {
  if (c.atraso) return `Venceu ${quandoVence(c.vence)}`;
  const feriado = { feriado: ', feriado', 'dia sem banco': ', sem banco' }[c.motivo] || '';
  return `Vence ${quandoVence(c.vence)}${feriado}`;
}
function avisoDeContas() {
  const { avisos } = dados.contas, c = avisos[0];
  if (!c) return '';
  // Com prazos diferentes, o título fala da conta mais urgente.
  const qual = avisos.some(x => x.pagarAte !== c.pagarAte) ? `${esc(maiuscula(c.nome))} primeiro. ` : c.dias > 1 ? `Até ${quandoVence(c.pagarAte)}. ` : '';
  return `<section class="capa pagar${urgente(c) ? ' ja' : ''}" aria-label="Contas a pagar">
    <header class="heroi"><h1>${prazoDaConta(c)}${c.dias > 1 ? ' para pagar' : ''}</h1><p class="heroi-l">${qual}${avisos.length > 1 ? 'Toque na que já pagou.' : 'Toque quando pagar.'}</p></header>
    <div class="dentro">${avisos.map(x => `<button class="linha" onclick="abrirConta('${esc(x.chave)}')"><i class="feito"></i><span class="meio"><span class="n">${esc(maiuscula(x.nome))}</span><span class="s">${vencimento(x)}</span></span><span class="v">${x.valor === null ? '' : x.certo ? brl(x.valor) : 'cerca de ' + brl0(x.valor)}</span></button>`).join('')}</div>
  </section>`;
}
// Nas outras abas o aviso vira uma faixa que leva ao grande.
function lembrarContas() {
  const [c, ...resto] = dados.contas.avisos;
  document.querySelectorAll('.faixa').forEach(f => {
    f.innerHTML = !c ? '' : `<button class="pagar-f${urgente(c) ? ' ja' : ''}" onclick="goMain('home')"><span>${resto.length ? plural(resto.length + 1, 'conta', 'contas') + ' para pagar' : esc(c.nome)}</span><b>${prazoDaConta(c)}</b></button>`;
  });
}
function linhaDasContas() {
  const { avisos, proximas } = dados.contas, c = avisos[0] || proximas[0];
  return linha({ cara: 'receipt', nome: 'Contas a pagar', sub: avisos.length > 1 ? avisos.length + ' para pagar agora' : c ? esc(c.nome) + ' em ' + dm(c.pagarAte) : 'nada por agora', valor: c && c.valor !== null && avisos.length < 2 ? brl0(c.valor) : '', acao: "openSub('contas','Contas a pagar')" });
}
function renderContas() {
  const { avisos, proximas, pagas, semDia, cartoes } = dados.contas;
  $('contas-body').innerHTML = `<h1 class="titulo-t">Contas a pagar</h1>${avisoDeContas()}
    ${semDia.length ? bloco('Falta o dia do vencimento', semDia.map(c => linha({ cara: 'calendar-blank', nome: esc(maiuscula(c.nome)), sub: 'sem o dia não dá para avisar', valor: '<i class="chip-mini">Informar</i>', acao: `abrirRecorrente(${c.recorrenteId})` })).join('')) : ''}
    ${bloco('Próximas', proximas.map(c => linha({
      cara: c.cartao ? 'receipt' : c.recorrenteId ? aparencia((recorrentes.find(r => r.id === c.recorrenteId) || {}).categoria) : 'house', nome: esc(maiuscula(c.nome)),
      sub: `${quandoVence(c.vence)}${c.motivo ? ', pague até ' + dm(c.pagarAte) : ''}`, valor: c.aberta ? 'aberta' : c.valor === null ? '' : brl0(c.valor), acao: `abrirConta('${esc(c.chave)}')`,
    })).join('') || '<p class="vazio">Nada nos próximos dias.</p>')}
    ${bloco('Cartões', cartoes.map(c => linha({ cara: 'receipt', nome: esc(c.nome), sub: `vence todo dia ${c.dia}`, seta: true, acao: `abrirCartao('${esc(c.id)}')` })).join(''), mais('abrirCartao()', 'Adicionar cartão'))}
    ${pagas.length ? bloco('Pagas', pagas.map(c => linha({ cara: 'receipt', nome: esc(maiuscula(c.nome)), sub: `paga em ${dm(c.pagaEm)}`, valor: c.valor === null ? '' : brl0(c.valor), acao: `abrirPaga('${esc(c.chave)}')` })).join('')) : ''}
    <div class="fora"><button class="f-btn sec-b" onclick="abrirRecorrente(null, false, 'aviso')">Adicionar conta</button></div>
    <p class="texto-c nota">O aviso grande aparece 3 dias antes do último dia útil e só sai quando alguém toca em Já paguei.</p>`;
}
const acharConta = chave => [...dados.contas.avisos, ...dados.contas.proximas, ...dados.contas.pagas].find(c => c.chave === chave);
function abrirConta(chave) {
  const c = acharConta(chave);
  if (!c) return toast('Essa conta já foi paga.');
  abrirFolha(vencimento(c), esc(c.nome), `
    <input class="big-inp" id="cp-valor" inputmode="decimal" placeholder="R$ 0,00" value="${c.valor === null ? '' : 'R$ ' + paraCampo(c.certo ? c.valor : Math.round(c.valor))}" aria-label="Valor pago"/>
    <p class="nota">${c.recorrenteId ? 'Se veio outro valor, corrija aqui. O mês acompanha.' : c.valor === null ? 'O valor é opcional.' : c.certo ? 'Se veio outro valor, corrija aqui.' : 'O valor é uma estimativa. Corrija se souber o certo.'}</p>
    <button class="f-btn" onclick="pagarConta('${esc(chave)}')">Confirmar que paguei</button>
    <button class="f-btn sec-b" onclick="pagarConta('${esc(chave)}', true)">Ainda não, só salvar o valor</button>
    ${c.cartao ? `<button class="rem" onclick="$('cp-valor').value='R$ 0';pagarConta('${esc(chave)}')">Veio zerada</button>` : ''}`);
}
function pagarConta(chave, corrigir) {
  const valor = lerValor($('cp-valor').value), c = acharConta(chave);
  if (corrigir && valor === null) return erroFolha('Faltou o valor.');
  // A estimativa que ninguém corrigiu continua estimativa.
  const mudou = valor !== null && valor !== (c.valor !== null && !c.certo ? Math.round(c.valor) : c.valor);
  gravar(() => api('/contas/pagar', 'POST', { chave, corrigir: Boolean(corrigir), ...(mudou || corrigir ? { valor } : {}) }), corrigir ? 'Valor salvo' : 'Conta paga', corrigir ? null : () => api('/contas/desfazer', 'POST', { chave }));
}
function abrirPaga(chave) {
  const c = acharConta(chave);
  abrirFolha(`Paga em ${dm(c.pagaEm)}`, esc(c.nome), `
    ${conta('Valor', c.valor === null ? 'não informado' : brl(c.valor))}${conta('Vencimento', quandoVence(c.vence))}
    <button class="rem" onclick="gravar(() => api('/contas/desfazer', 'POST', { chave: '${esc(chave)}' }), 'Voltou para a lista')">Ainda não foi paga</button>`);
}
function abrirCartao(id) {
  const c = dados.contas.cartoes.find(x => x.id === id), principal = id === 'principal';
  abrirFolha('Cartões', c ? esc(c.nome) : 'Adicionar cartão', `
    ${campo('ct-nome', 'Nome', `maxlength="40" placeholder="ex: Fatura do Nubank" value="${esc(c ? c.nome : '')}"`)}
    ${principal ? '<p class="nota">Vence no dia 1. É o cartão que define o mês do app.</p>' : campo('ct-dia', 'Dia do vencimento', `type="number" inputmode="numeric" min="1" max="31" placeholder="ex: 10" value="${c ? c.dia : ''}"`)}
    <button class="f-btn" onclick="salvarCartao(${c ? `'${esc(id)}'` : ''})">Salvar</button>
    ${c && !principal ? `<button class="rem" onclick="gravar(() => api('/contas/cartao', 'POST', { id: '${esc(id)}', tirar: true }), 'Cartão fora da lista')">Tirar da lista</button>` : ''}`, c ? '' : 'ct-nome');
}
const salvarCartao = id => gravar(() => api('/contas/cartao', 'POST', { id, nome: $('ct-nome').value, ...($('ct-dia') ? { dia: $('ct-dia').value } : {}) }), 'Salvo');

// ── Fixos, parcelas e renda ──────────────────────────────────
const TIPOS_FIXOS = [['renda', 'Renda'], ['fixos', 'Contas fixas'], ['assinaturas', 'Assinaturas'], ['parcelado', 'Parcelados'], ['provisionados', 'Provisionados']];
let recorrentes = [];
const valorAtual = r => (r.valorNoMes === null ? r.valor : r.valorNoMes);
const doTipo = tipo => recorrentes.filter(r => r.tipo === tipo).sort((a, b) => valorAtual(b) - valorAtual(a));
const somaDe = itens => itens.filter(r => !r.futuro).reduce((s, r) => s + valorAtual(r), 0);
const botaoDeCima = (texto, acao) => `<button class="f-btn sec-b" style="margin-top:20px" onclick="${acao}">${texto}</button>`;
// Quando a cobrança cai neste mês: "cobrado hoje", "cobrado em 25 dez" ou "cai em 5 jan".
function quandoCobra(r, letra = 'o') {
  if (!r.cobrado || r.futuro) return '';
  return r.cobrado > hojeISO() ? 'cai em ' + dm(r.cobrado) : `cobrad${letra} ` + (r.cobrado === hojeISO() ? 'hoje' : 'em ' + dm(r.cobrado));
}
function renderFixos() {
  $('parte-topo').innerHTML = botaoDeCima('Adicionar', 'abrirRecorrente()');
  $('parte').innerHTML = TIPOS_FIXOS.filter(([tipo]) => !['assinaturas', 'provisionados'].includes(tipo)).map(([tipo, titulo]) => {
    const itens = doTipo(tipo);
    return !itens.length ? '' : bloco(titulo, itens.map(r => linha({
      cara: tipo === 'renda' ? 'coins' : aparencia(r.categoria), nome: esc(maiuscula(r.descricao)), valor: brl0(valorAtual(r)), acao: `abrirRecorrente(${r.id})`,
      sub: [r.parcelas && r.parcela ? `${r.parcela} de ${r.parcelas}` : '', r.futuro ? 'a partir de ' + mesAno(r.inicio) : r.fim ? 'até ' + mesAno(r.fim) : r.parcelas ? '' : curta(r.categoria || ''), quandoCobra(r), r.valorNoMes !== null ? 'valor só deste mês' : ''].filter(Boolean).map(esc).join(', '),
    })).join(''), aoLado(brl0(somaDe(itens))));
  }).join('');
}
const PAGAMENTOS = [['aviso', 'Com aviso'], ['fatura', 'Na fatura'], ['sem', 'Sem aviso']];
const campoAviso = atual => seg('r-avisar', 'Como vocês pagam', PAGAMENTOS, atual) + '<p class="nota">Com aviso: lembra 3 dias antes e só para quando alguém confirma. Na fatura: já cai no cartão.</p>';
let itemAberto = null; // o que está na folha de edição
async function abrirRecorrente(id, comum, avisar = 'fatura') {
  try { await categorias(); } catch (e) { return toast(e.message); }
  if (id) {
    const r = recorrentes.find(x => x.id === id);
    if (!r) return toast('Esse item já foi encerrado.');
    if (r.tipo === 'assinaturas' && !comum) return abrirAssinatura(r);
    abrirFolha(TIPOS_FIXOS.find(t => t[0] === r.tipo)[1], esc(r.descricao), `
      <input class="big-inp" id="r-valor" inputmode="decimal" value="R$ ${paraCampo(valorAtual(r))}" aria-label="Valor"/>
      ${temMedia(r) ? seg('r-media', 'Quanto separar', [['media', 'Pela média'], ['fixo', 'Valor fixo']], r.media && !r.soNesteMes ? 'media' : 'fixo') + `<p class="nota" id="r-media-n">${notaDaMedia(r)}</p>` : ''}
      ${r.futuro ? '' : `<div id="r-caixa-escopo">${seg('r-escopo', 'O valor vale para', [['sempre', 'Daqui para frente'], ['mes', 'Só ' + nomeMes(dados.mesChave)]], r.media && r.soNesteMes ? 'mes' : 'sempre')}</div>`}
      ${campo('r-desc', 'Nome', `maxlength="60" value="${esc(r.descricao)}"`)}
      ${r.tipo === 'renda' ? '' : `<label class="f-lbl" for="r-cat">Categoria</label><select class="f-sel" id="r-cat">${opcoesCategoria(r.categoria, 'Sem categoria')}</select>`}
      <div class="duas">${['fixos', 'assinaturas', 'parcelado'].includes(r.tipo) ? `<div>${campoDia(r.dia)}</div>` : ''}${r.parcelas ? '' : `<div>${campo('r-fim', 'Último mês (opcional)', `type="month" value="${r.fim || ''}"`)}</div>`}</div>
      ${r.tipo === 'fixos' || r.tipo === 'parcelado' ? campoAviso(r.avisar) : ''}
      <button class="f-btn" onclick="salvarRecorrente(${id})">Salvar</button>
      <button class="rem" onclick="encerrar(${id})">${r.tipo === 'provisionados' ? 'Apagar' : 'Encerrar'}</button>`);
    itemAberto = id;
    if ($('r-media')) formularioDaMedia();
    return;
  }
  abrirFolha('Todo mês', 'Adicionar', `
    <input class="big-inp" id="r-valor" inputmode="decimal" placeholder="R$ 0,00" aria-label="Valor"/>
    ${campo('r-desc', 'Nome', 'maxlength="60" placeholder="ex: Internet"')}
    <label class="f-lbl" for="r-tipo">Tipo</label>
    <select class="f-sel" id="r-tipo" onchange="formularioDoTipo()"><option value="fixos">Conta fixa</option><option value="parcelado">Parcelado</option><option value="renda">Renda</option></select>
    <div id="r-caixa-cat"><label class="f-lbl" for="r-cat">Categoria</label><select class="f-sel" id="r-cat">${opcoesCategoria('', 'Sem categoria')}</select></div>
    <div id="r-caixa-parc" hidden><div class="duas"><div>${campo('r-atual', 'Parcela deste mês', 'type="number" inputmode="numeric" min="1" value="1"')}</div><div>${campo('r-total', 'De quantas', 'type="number" inputmode="numeric" min="1"')}</div></div></div>
    <div id="r-caixa-fim" class="duas"><div>${campoDia()}</div><div>${campo('r-fim', 'Último mês (opcional)', 'type="month"')}</div></div>
    <div id="r-caixa-aviso">${campoAviso(avisar)}</div>
    <button class="f-btn" onclick="salvarRecorrente()">Adicionar</button>`, 'r-valor');
}
// Provisionado que acompanha a média da categoria: o valor não se digita, o app refaz todo mês.
const temMedia = r => r.pelaMedia && !r.futuro && r.fim !== dados.mesChave && (r.media || r.pelaMedia.valor > 0);
function notaDaMedia(r) {
  const m = r.pelaMedia, nomes = m.meses.map(x => nomeMes(x)), categoria = curta(r.categoria);
  const outros = m.categoria - m.valor > 10 ? ` Os outros itens da categoria já cobrem uma parte, então este fica em <b>${brl0(m.valor)}</b>.` : '';
  return `Vocês compram <b>${brl0(m.categoria)}</b> por mês em ${esc(categoria)}, pela média de ${emLista(nomes)}. Não entram parcela de compra antiga, viagem nem festa.${outros} O app refaz a conta a cada mês.`;
}
function formularioDaMedia() {
  const media = valorSeg('r-media') === 'media', r = recorrentes.find(x => x.id === itemAberto);
  $('r-media-n').hidden = !media; $('r-caixa-escopo').hidden = media; $('r-valor').readOnly = media;
  $('r-valor').value = 'R$ ' + paraCampo(media ? r.pelaMedia.valor : valorAtual(r));
}
const campoDia = dia => campo('r-dia', 'Dia da cobrança', `type="number" inputmode="numeric" min="1" max="31" placeholder="ex: 10" value="${dia || ''}"`);
// Se a cobrança deste mês já caiu, ela fica na conta e o item só sai no mês que vem.
function encerrar(id) {
  const r = recorrentes.find(x => x.id === id), jaCobrou = r.cobrado && !r.futuro && r.cobrado <= hojeISO();
  gravar(() => api('/recorrentes/' + id, 'DELETE'), `${maiuscula(r.descricao)} sai da conta ${jaCobrou ? 'em ' + nomeMes(somarMeses(dados.mesChave, 1)) : 'deste mês em diante'}`);
}

// ── Provisionados ────────────────────────────────────────────
// Dinheiro que ainda vai sair. A compra da mesma categoria desconta daqui, sem contar duas vezes.
const linhaDaProvisao = (it, acao) => {
  const pct = it.provisao > 0 ? it.usado / it.provisao * 100 : 0;
  return { cara: aparencia(it.categoria), nome: it.categoria, valor: it.usado, pct, ruim: pct > 100, esquerda: 'de ' + brl0(it.provisao), direita: it.usado > it.provisao ? 'passou ' + brl0(it.usado - it.provisao) : 'restam ' + brl0(it.sobra), acao };
};
function renderProvisionados() {
  const itens = doTipo('provisionados'), vem = itens.filter(r => r.futuro), linhaDe = r => linha({
    nome: esc(maiuscula(r.descricao)), valor: brl0(valorAtual(r)), acao: `abrirRecorrente(${r.id})`,
    sub: r.futuro ? (r.fim === r.inicio ? 'só em ' : 'a partir de ') + mesAno(r.inicio) : r.soNesteMes && !r.valorNoMes ? 'já comprado para ' + nomeMes(dados.mesChave) : r.fim === dados.mesChave ? 'só em ' + nomeMes(dados.mesChave) : r.fim ? 'até ' + mesAno(r.fim) : r.media ? (r.soNesteMes ? 'valor só de ' + nomeMes(dados.mesChave) + ', depois volta à média' : r.pelaMedia && r.pelaMedia.meses.length > 1 ? `média dos últimos ${r.pelaMedia.meses.length} meses` : 'média do último mês') : 'todo mês',
  });
  $('parte-topo').innerHTML = botaoDeCima('Adicionar', "abrirGasto('prov')");
  $('parte').innerHTML = dados.provisoes.itens.map((it, i) => {
    const p = { ...linhaDaProvisao(it, `abrirProvisao(${i})`), seta: true };
    return `<section class="cartao">${progresso(p)}<div class="dentro-de">${itens.filter(r => !r.futuro && (r.categoria || 'Sem categoria') === it.categoria).map(linhaDe).join('')}</div></section>`;
  }).join('') + (vem.length ? bloco('Mais para frente', vem.map(linhaDe).join('')) : '')
    || cartao('<p class="vazio">Sabe que um gasto vem aí? Coloque aqui e ele já sai do que dá para gastar.</p>');
}

// ── Assinaturas ──────────────────────────────────────────────
// Logo do serviço; sem logo, a primeira letra do nome.
function rosto(nome, classe = '') {
  const s = servicoDe(nome);
  if (s) return `<span class="bola logo ${classe}"><img src="/logos/${s.logo}.webp" alt="" loading="lazy"></span>`;
  return /segur[oa]\b/i.test(nome) ? bola('umbrella-simple').replace('bola', 'bola ' + classe) : `<span class="bola letra ${classe}">${esc(String(nome).trim().charAt(0).toUpperCase())}</span>`;
}
let avulsas = { mes: '', itens: [] }; // cobranças com cara de assinatura no mês passado, fora da lista
const mesmaCobranca = (a, b) => { const x = servicoDe(a), y = servicoDe(b); return x && y ? x.logo === y.logo : a.toLowerCase() === b.toLowerCase(); };
function renderAssinaturas() {
  const todas = doTipo('assinaturas').filter(r => !r.futuro), saindo = todas.filter(r => r.fim === dados.mesChave), ativas = todas.filter(r => r.fim !== dados.mesChave);
  const marcadas = ativas.filter(r => r.cancelar), ficam = ativas.filter(r => !r.cancelar), linhaDe = r => linha({
    cara: rosto(r.descricao), nome: esc(maiuscula(r.descricao)), valor: brl0(valorAtual(r)), acao: `abrirRecorrente(${r.id}, ${r.fim === dados.mesChave})`,
    sub: r.fim === dados.mesChave ? 'última cobrança em ' + (r.cobrado ? dm(r.cobrado) : nomeMes(dados.mesChave)) : [brl0(r.valor * 12) + ' por ano', quandoCobra(r, 'a')].filter(Boolean).join(', '),
  });
  $('parte-topo').innerHTML = botaoDeCima('Adicionar', 'abrirNovaAssinatura()');
  $('parte').innerHTML = `
    ${marcadas.length ? bloco('Para cancelar', marcadas.map(linhaDe).join('') + `<p class="nota">Sem ${marcadas.length === 1 ? 'ela' : 'elas'}, sobram ${brl0(marcadas.reduce((s, r) => s + r.valor * 12, 0))} em um ano.</p>`, aoLado(brl0(somaDe(marcadas)) + ' por mês')) : ''}
    ${ficam.length ? bloco('Ativas', ficam.map(linhaDe).join(''), aoLado(ficam.length)) : marcadas.length ? '' : cartao('<p class="vazio">Nenhuma assinatura na lista.</p>')}
    <div id="avulsas"></div>
    ${saindo.length ? bloco('Canceladas', saindo.map(linhaDe).join('')) : ''}`;
  mostrarAvulsas();
}
async function mostrarAvulsas() {
  const mes = somarMeses(dados.mesChave, -1);
  if (avulsas.mes !== mes) {
    const { transacoes } = await api('/meses/' + mes).catch(() => ({ transacoes: [] }));
    const itens = [];
    transacoes.filter(t => t.secao === 'lancado' && t.valor > 0 && /^assinatura/i.test(t.categoria || '')).sort((a, b) => b.data.localeCompare(a.data)).forEach(t => {
      if (!itens.some(x => x.descricao.toLowerCase() === t.descricao.toLowerCase())) itens.push(t);
    });
    avulsas = { mes, itens };
  }
  if (!$('avulsas')) return;
  // Já está na lista quando é o mesmo serviço por um valor parecido.
  avulsas.fora = avulsas.itens.filter(t => !doTipo('assinaturas').some(r => mesmaCobranca(r.descricao, t.descricao) && Math.abs(r.valor - t.valor) <= Math.max(r.valor, t.valor) * 0.3));
  $('avulsas').innerHTML = !avulsas.fora.length ? '' : bloco(`Também cobraram em ${nomeMes(mes)}`, avulsas.fora.map((t, i) => linha({
    cara: rosto(t.descricao), nome: esc(maiuscula(t.descricao)), sub: dm(t.data) + ', fora da lista', valor: brl0(t.valor), acao: `abrirNovaAssinatura(${i})`,
  })).join('') + '<p class="nota">Se for todo mês, toque para colocar na lista.</p>');
}
function abrirAssinatura(r) {
  const s = servicoDe(r.descricao), porAno = `${brl0(r.valor)} por mês, ${brl0(r.valor * 12)} por ano`, nome = `<span class="marca">${rosto(r.descricao, 'g')}<span>${esc(maiuscula(r.descricao))}<small>${porAno}</small></span></span>`;
  if (r.cancelar) return abrirFolha('', nome, `
    <p class="nota">Cancele ${s && s.cancelar ? 'na página do serviço' : 'no site ou no app do serviço'}. O DinDin não cancela por vocês: ele só tira da conta depois que você avisar aqui.</p>
    ${s && s.cancelar ? `<a class="f-btn" href="${s.cancelar}" target="_blank" rel="noopener">Ver como cancelar</a>` : ''}
    <button class="f-btn${s && s.cancelar ? ' sec-b' : ''}" onclick="encerrar(${r.id})">Já cancelei</button>
    <button class="rem" onclick="marcarCancelar(${r.id}, false)">Vou manter</button>`);
  abrirFolha('', nome, `
    <input class="big-inp" id="r-valor" inputmode="decimal" value="R$ ${paraCampo(valorAtual(r))}" aria-label="Valor"/>
    ${seg('r-escopo', 'O valor vale para', [['sempre', 'Daqui para frente'], ['mes', 'Só ' + nomeMes(dados.mesChave)]], 'sempre')}
    <div class="duas"><div>${campo('r-desc', 'Nome', `maxlength="60" value="${esc(r.descricao)}"`)}</div><div>${campoDia(r.dia)}</div></div>
    <button class="f-btn" onclick="salvarRecorrente(${r.id})">Salvar</button>
    <button class="f-btn sec-b" onclick="marcarCancelar(${r.id}, true)">Pôr na lista de cancelar</button>`);
}
const marcarCancelar = (id, sim) => gravar(() => api(`/recorrentes/${id}/cancelar`, 'POST', { cancelar: sim }), sim ? 'Foi para a lista de cancelar' : 'Voltou para as ativas');
async function abrirNovaAssinatura(i) {
  await categorias().catch(() => {});
  const t = i === undefined ? null : avulsas.fora[i];
  abrirFolha('', 'Nova assinatura', `
    <input class="big-inp" id="r-valor" inputmode="decimal" placeholder="R$ 0,00" value="${t ? 'R$ ' + paraCampo(t.valor) : ''}" aria-label="Valor por mês"/>
    <div class="duas"><div>${campo('r-desc', 'Nome', `maxlength="60" placeholder="ex: Netflix" value="${t ? esc(maiuscula(t.descricao)) : ''}"`)}</div><div>${campoDia(t ? Number(t.data.slice(8)) : '')}</div></div>
    <input type="hidden" id="r-tipo" value="assinaturas"><input type="hidden" id="r-cat" value="${esc(categoriasLista.find(c => /^assinatura/i.test(c)) || '')}">
    <button class="f-btn" onclick="salvarRecorrente()">Adicionar</button>`, t ? '' : 'r-valor');
}
function formularioDoTipo() {
  const t = $('r-tipo').value;
  $('r-caixa-cat').hidden = t === 'renda'; $('r-caixa-parc').hidden = t !== 'parcelado'; $('r-caixa-fim').hidden = $('r-caixa-aviso').hidden = t !== 'fixos';
}
function salvarRecorrente(id) {
  const valor = lerValor($('r-valor').value), descricao = $('r-desc').value.trim();
  if (valor === null) return erroFolha('Faltou o valor.');
  if (!descricao) return erroFolha('Faltou o nome.');
  const corpo = { valor, descricao, categoria: $('r-cat') ? $('r-cat').value : '', ...($('r-fim') ? { fim: $('r-fim').value } : {}), ...($('r-dia') ? { dia: $('r-dia').value } : {}), ...($('r-avisar') ? { avisar: valorSeg('r-avisar') } : {}), ...($('r-media') ? { media: valorSeg('r-media') === 'media' } : {}) };
  if (id) corpo.escopo = $('r-escopo') ? valorSeg('r-escopo') : 'sempre';
  else { corpo.tipo = $('r-tipo').value; if (corpo.tipo === 'parcelado') { corpo.parcelas = $('r-total').value; corpo.parcelaAtual = $('r-atual').value; delete corpo.fim; } if (corpo.tipo !== 'fixos') delete corpo.avisar; }
  gravar(() => api('/recorrentes' + (id ? '/' + id : ''), id ? 'PATCH' : 'POST', corpo), 'Salvo');
}

// ── Simulação ────────────────────────────────────────────────
let simulada = null;
async function runSim() {
  const valor = lerValor($('sim-val').value), descricao = $('sim-desc').value.trim() || 'Compra';
  if (!valor) return;
  $('sim-result').innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  try {
    const d = await api('/simulate', 'POST', { valor, descricao });
    simulada = { descricao, valor };
    const titulo = { ok: 'Cabe no mês', warning: 'Cabe, mas a meta não fecha', danger: 'Não cabe neste mês' }[d.status];
    $('sim-result').innerHTML = `
      <section class="cartao"><div class="resposta"><h2>${titulo}</h2><p>${d.previstoDepois >= 0 ? 'Sobram' : 'Faltam'} ${brl0(Math.abs(d.previstoDepois))} no fim do mês${d.meta > 0 ? `, com meta de ${brl0(d.meta)}` : ''}.</p></div>
      ${conta('Sobra prevista', dePara(brl0(d.previstoAntes), brl0(d.previstoDepois)))}${conta('Por dia', dePara(brl0(d.limiteAntes), brl0(d.limiteDepois)), `por ${plural(d.diasRestantes, 'dia', 'dias')}`)}
      <button class="f-btn sec-b" onclick="abrirPlanejada(null, simulada)">Planejar essa compra</button></section>
      ${d.topCats.length ? bloco('Para fechar a meta mesmo assim', d.topCats.map(c => linha({ cara: aparencia(c.nome), nome: esc(curta(c.nome)), sub: 'hoje perto de ' + brl0(c.val) + ' por semana', valor: brl0(c.corte) + ' a menos' })).join('')) : ''}`;
  } catch (e) { $('sim-result').innerHTML = `<div class="loading">${esc(e.message)}</div>`; }
}

// ── Chat ─────────────────────────────────────────────────────
const sid = 'web-' + Date.now();
function sendChatMsg() { const inp = $('chat-inp'); const txt = inp.value.trim(); if (!txt) return; inp.value = ''; sendMsg(txt); }
async function sendMsg(txt) {
  $('chat-welcome').style.display = 'none';
  const msgs = $('chat-msgs');
  msgs.style.display = 'flex';
  const tid = 'tid' + Date.now();
  msgs.insertAdjacentHTML('beforeend', `<div class="msg u"><div class="bubble">${esc(txt)}</div></div><div class="msg b" id="${tid}"><div class="bubble"><div class="typing"><i></i><i></i><i></i></div></div></div>`);
  msgs.scrollTop = msgs.scrollHeight;
  const resposta = await api('/chat', 'POST', { message: txt, sessionId: sid }).then(r => r.resposta || 'Sem resposta.', e => e.message);
  $(tid).querySelector('.bubble').textContent = resposta;
  msgs.scrollTop = msgs.scrollHeight;
}
async function clearChat() {
  await api('/chat/clear', 'POST', { sessionId: sid }).catch(() => {});
  $('chat-msgs').innerHTML = ''; $('chat-msgs').style.display = 'none'; $('chat-welcome').style.display = '';
}

// ── Categorias ───────────────────────────────────────────────
function listarCategorias() {
  $('cat-lista').innerHTML = categoriasLista.map(c => linha({ cara: aparencia(c), nome: esc(curta(c)) })).join('') || '<div class="vazio">Nenhuma categoria ainda.</div>';
}
async function carregarCategorias() {
  $('cat-msg').textContent = '';
  categoriasLista = [];
  await categorias();
  listarCategorias();
}
async function criarCategoria() {
  const nome = $('cat-nome').value.trim();
  if (!nome) { $('cat-msg').textContent = 'Faltou o nome.'; return; }
  $('cat-btn').disabled = true; $('cat-msg').textContent = '';
  try {
    const r = await api('/categorias', 'POST', { nome });
    categoriasLista = r.categorias;
    $('cat-nome').value = ''; $('cat-msg').textContent = `Categoria "${r.nome}" criada.`;
    listarCategorias();
  } catch (e) { $('cat-msg').textContent = e.message; }
  $('cat-btn').disabled = false;
}

// ── Ajustes ──────────────────────────────────────────────────
async function renderAjustes() {
  const v = dados.vr || { valorNormal: 0, dia: 'ultimo-util', diaConfirmado: false };
  const mes = v.proximoEm ? v.proximoEm.slice(0, 7) : '';
  $('aj-vr').innerHTML = `
    <h2 class="bloco-t" style="margin-bottom:0">Vale (VA e VR)</h2>
    <div class="duas">
      <div>${campo('aj-valor', 'Valor normal', `inputmode="decimal" value="${paraCampo(v.valorNormal) || ''}" placeholder="R$ 0"`)}</div>
      <div><label class="f-lbl" for="aj-dia">Cai em</label><select class="f-sel" id="aj-dia"><option value="ultimo-util"${v.dia === 'ultimo-util' ? ' selected' : ''}>Último dia útil</option>${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}"${v.dia === i + 1 ? ' selected' : ''}>Dia ${i + 1}</option>`).join('')}</select></div>
    </div>
    ${mes ? `<div class="duas">
      <div>${campo('aj-prox', 'Próximo crédito', `inputmode="decimal" value="${paraCampo(v.proximoValor)}"`)}</div>
      <div>${campo('aj-data', 'Data', `type="date" value="${v.proximoEm}"`)}</div>
    </div>
    <p class="nota">Mude o próximo crédito quando ele fugir da regra, como nas férias.</p>` : ''}
    <button class="f-btn" onclick="salvarVR('${mes}')">Salvar</button>
    <div class="f-msg" id="aj-vr-st"></div>`;
  const quando = iso => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', ' às');
  const { desligado } = dados.notas;
  $('aj-notas').innerHTML = `<h2 class="bloco-t">Início</h2>${linha({ cara: desligado ? 'eye-slash' : 'lightbulb', nome: 'O que notei', sub: desligado ? 'seção oculta' : 'aparece na Início', valor: `<i class="chip-mini">${desligado ? 'Mostrar' : 'Ocultar'}</i>`, acao: `mudarNotas({ desligado: ${!desligado} }, '${desligado ? 'Seção de volta na Início' : 'Seção oculta'}', { desligado: ${desligado} })` })}`;
  const { pessoas } = await api('/carteira');
  $('aj-carteira').innerHTML = `<h2 class="bloco-t">Carteira do iPhone</h2>${pessoas.map(p => {
    const recusada = p.recusada && (!p.ultima || p.recusada > p.ultima);
    const sub = recusada ? `um pagamento chegou com o código errado em ${quando(p.recusada)}` : p.ultima ? `último aviso em ${quando(p.ultima)}` : 'nenhum pagamento ainda';
    return `<div class="linha">${bola('device-mobile')}<div class="meio"><div class="n">${esc(p.nome)}</div><div class="s solto">${sub}</div></div>${recusada ? selo('Recusada', 'ruim') : selo(p.ultima ? 'Funcionando' : 'Sem sinal')}</div>`;
  }).join('')}
    <p class="nota">Se ficar sem sinal depois de uma compra, confira a automação no app Atalhos: gatilho Carteira, com "Executar imediatamente".</p>`;
}
async function salvarVR(mes) {
  const st = $('aj-vr-st'), valor = lerValor($('aj-valor').value);
  if (valor === null) { st.textContent = 'Faltou o valor normal.'; return; }
  const corpo = { valor, dia: $('aj-dia').value };
  // Só manda o próximo crédito se ele foi mexido, para não prender a data antiga.
  const v = dados.vr, prox = mes && lerValor($('aj-prox').value), data = mes && $('aj-data').value;
  if (mes && (prox !== v.proximoValor || data !== v.proximoEm)) Object.assign(corpo, { mes, valorDoMes: prox, dataDoMes: data });
  try { await api('/vr', 'POST', corpo); toast('Vale atualizado'); await desenhar(true); }
  catch (e) { st.textContent = e.message; }
}
async function testTelegram() {
  $('tg-st').textContent = 'Enviando...';
  try { await api('/telegram/test', 'POST'); $('tg-st').textContent = 'Mensagem enviada no grupo.'; }
  catch (e) { $('tg-st').textContent = e.message; }
}

// ── Atualizar ────────────────────────────────────────────────
// Na tela de início do iPhone não há como recarregar a página, então o app busca os números e,
// se foi publicada uma versão nova, recarrega na mesma aba.
const lerVersao = () => api('/versao').then(r => r.versao).catch(() => null);
let versao = null;
async function buscarNovidades() {
  const [nova] = await Promise.all([lerVersao(), desenhar(true)]);
  if (versao && nova && nova !== versao) {
    try { sessionStorage.setItem('aba', abaAtual); } catch {}
    location.reload();
    return true;
  }
  versao = versao || nova;
  return false;
}
async function atualizar() {
  if (atualizando) return;
  atualizando = true;
  desenharTopo();
  const [recarregou] = await Promise.all([buscarNovidades(), new Promise(r => setTimeout(r, 700))]);
  if (recarregou) return;
  atualizando = false;
  desenharTopo();
  toast('Atualizado');
}
// Puxar a tela além do começo e soltar também atualiza.
let puxou = 0;
document.addEventListener('touchstart', () => { puxou = 0; }, { passive: true });
document.addEventListener('scroll', e => { if (e.target.classList && e.target.classList.contains('panel')) puxou = Math.min(puxou, e.target.scrollTop); }, true);
document.addEventListener('touchend', () => { if (puxou < -70 && !telaAtual) atualizar(); puxou = 0; }, { passive: true });
// Voltar para o app depois de um tempo também.
let saiuEm = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) saiuEm = Date.now();
  else if (saiuEm && Date.now() - saiuEm > 60000 && !$('folha').classList.contains('open')) buscarNovidades();
});

// ── Início do app ────────────────────────────────────────────
let abaInicial = 'home';
try { abaInicial = sessionStorage.getItem('aba') || 'home'; sessionStorage.removeItem('aba'); } catch {}
goMain(abaInicial);
lerVersao().then(v => { versao = v; });
