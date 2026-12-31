/**
 * services/previsao.js
 * As contas do Dindin: para onde o mês vai, o limite da semana, o fôlego do VR, as saídas
 * quando o mês sai da rota e o que o histórico ensina. Só funções puras: recebem dados e
 * devolvem números, sem banco nem planilha, para dar para testar uma por uma.
 */

const { somarDias, diasEntre, somarMeses, limitesDoMes } = require('./ciclo');

const PARCELA = /\s+\d{1,2}\s*\/\s*\d{1,2}$/;
const arred = v => Math.round(v * 100) / 100;
const soma = (lista, f = x => x) => lista.reduce((s, x) => s + f(x), 0);

// Compra do dia a dia: tem data e não é parcela de compra antiga.
const doDiaADia = t => Boolean(t.data) && t.secao === 'lancado' && !PARCELA.test(String(t.descricao || '').trim());
const categoriaDe = t => String(t.categoria || '').trim() || 'Sem categoria';
// O provisionado é o que se vai comprar no mês. Então só sai dele a compra feita no mês: à vista ou a primeira parcela.
// Da segunda parcela em diante é compra antiga: conta no mês, por fora. O seguro é conta fixa, também fica por fora.
const compradaAgora = t => /\s+0?1\s*\/\s*\d{1,2}$/.test(String(t.descricao || '').trim()) && !/\bseguro\b/i.test(t.descricao);
const usaProvisao = t => doDiaADia(t) || (Boolean(t.data) && t.secao === 'lancado' && compradaAgora(t));

// ─── Provisões ────────────────────────────────────────────
// A provisão é dinheiro reservado: a compra real da mesma categoria sai dela primeiro.
// Devolve as linhas do mês com cada provisão já reduzida ao que ainda não foi usado, e em cada item quais compras a usaram.
function aplicarProvisoes(transacoes) {
  const provisao = new Map(), usado = new Map(), compras = new Map();
  transacoes.forEach(t => {
    const cat = categoriaDe(t);
    if (t.secao === 'provisionados') provisao.set(cat, (provisao.get(cat) || 0) + t.valor);
    else if (usaProvisao(t)) { usado.set(cat, (usado.get(cat) || 0) + t.valor); compras.set(cat, [...(compras.get(cat) || []), t.id]); }
  });
  const itens = [...provisao].map(([categoria, p]) => {
    const u = Math.max(0, usado.get(categoria) || 0);
    const abatido = Math.min(p, u);
    return { categoria, provisao: arred(p), usado: arred(u), abatido: arred(abatido), sobra: arred(p - abatido), compras: compras.get(categoria) || [] };
  }).sort((a, b) => b.provisao - a.provisao);
  const sobraDe = new Map(itens.map(i => [i.categoria, i.provisao > 0 ? i.sobra / i.provisao : 0]));
  const linhas = transacoes.map(t => (t.secao === 'provisionados'
    ? { ...t, reservado: t.valor, valor: arred(t.valor * sobraDe.get(categoriaDe(t))) } : t));
  return { itens, linhas, totalAbatido: arred(soma(itens, i => i.abatido)) };
}

const totalDe = transacoes => arred(soma(aplicarProvisoes(transacoes).linhas, t => t.valor));

/**
 * O que ainda falta comprar de uma categoria provisionada, item por item, pelo preço cheio.
 * Um item foi comprado quando o nome dele aparece em uma compra do mês, ou quando eles marcam (marcados: { id: true ou false }).
 * A compra que não diz de qual item é sai do item que segue a média ou, na falta dele, do único da categoria.
 */
function faltaComprar({ categoria, sobra, compras }, transacoes, marcados = {}) {
  const limpo = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/);
  const itens = transacoes.filter(t => t.secao === 'provisionados' && categoriaDe(t) === categoria && t.valor > 0);
  const nomes = new Set(transacoes.filter(t => t.id && compras.includes(t.id)).flatMap(t => limpo(t.descricao)));
  const solto = itens.find(t => t.media) || (itens.length === 1 ? itens[0] : null);
  const foiComprado = t => marcados[t.recorrenteId] ?? limpo(t.nome).filter(p => p.length > 3).slice(0, 1).some(p => nomes.has(p));
  const comprados = itens.filter(t => t !== solto && foiComprado(t)), faltam = itens.filter(t => t !== solto && !comprados.includes(t));
  const resto = arred(sobra - soma(faltam, t => t.valor));
  const linha = (t, valor = t.valor) => ({ id: t.recorrenteId, nome: t.nome, valor });
  return {
    falta: [...faltam.sort((a, b) => b.valor - a.valor).map(t => linha(t)), ...(solto && resto > 0 ? [{ ...linha(solto, resto), solto: true }] : [])],
    comprados: comprados.map(t => linha(t)),
  };
}

// ─── Média por categoria ──────────────────────────────────

/**
 * Compras sem data que vieram da planilha no meio dos fixos: valem como dia a dia se o nome só aparece em um mês,
 * ou mais de uma vez no mesmo mês, porque conta fixa vem uma vez só.
 * meses: os anteriores, com { transacoes }. atuais: as linhas do mês aberto, cujos fixos são fixos de verdade.
 * Com comParcelas entra também a primeira parcela, se a compra não aparece em outros meses (aí estava nos parcelados).
 */
function comprasSemData(meses, atuais = [], comParcelas = false) {
  const chamar = t => String(t.nome || t.descricao).trim().replace(PARCELA, ' n/m').toLowerCase(), mesesDe = {};
  meses.forEach(m => new Set(m.transacoes.filter(t => t.secao !== 'lancado').map(chamar)).forEach(n => { mesesDe[n] = (mesesDe[n] || 0) + 1; }));
  atuais.filter(t => t.secao !== 'lancado').forEach(t => { mesesDe[chamar(t)] = 2; });
  return m => {
    const soltas = m.transacoes.filter(t => t.secao === 'fixos' && !t.data && t.valor > 0), vezes = {};
    soltas.forEach(t => { vezes[chamar(t)] = (vezes[chamar(t)] || 0) + 1; });
    return soltas.filter(t => !t.evento && (mesesDe[chamar(t)] < 2 || vezes[chamar(t)] > 1) && !/\(\d+[./]\d+\)$/.test(t.descricao) && (!PARCELA.test(t.descricao) || (comParcelas && compradaAgora(t))));
  };
}

/**
 * Quanto cada categoria leva por mês, pela média dos últimos três meses fechados, sem viagem nem festa. Conta as mesmas
 * compras que depois saem do provisionado, para as duas pontas baterem.
 * Mês com poucas compras não serve de referência. Sem nenhum mês que sirva, devolve null.
 */
function mediasPorCategoria(anteriores, atuais) {
  const semData = comprasSemData(anteriores, atuais, true);
  const meses = anteriores.slice(-3).map(m => ({ mes: m.mes, compras: [...m.transacoes.filter(t => usaProvisao(t) && !t.evento), ...semData(m)] })).filter(m => m.compras.length >= MINIMO_DE_COMPRAS);
  if (!meses.length) return null;
  const por = {};
  meses.forEach(m => m.compras.forEach(t => { const c = categoriaDe(t); por[c] = (por[c] || 0) + t.valor; }));
  return { meses: meses.map(m => m.mes), por: Object.fromEntries(Object.entries(por).map(([c, v]) => [c, Math.max(0, arred(v / meses.length))])) };
}

// ─── Ritmo e previsão ─────────────────────────────────────

const DIAS_DE_CONFIANCA = 7; // com 7 dias de ciclo, o mês atual pesa igual ao histórico
const MINIMO_DE_COMPRAS = 20; // mês com menos compras que isso não serve de referência

function mediana(valores) {
  const v = [...valores].sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : 0;
}

// Gasto médio por dia em cada categoria, sem o que não se repete: compras grandes e
// pontuais e tudo que foi marcado como evento (viagem, festa).
function ritmoPorCategoria(compras, dias, corte) {
  const r = {};
  compras.filter(t => !t.evento && t.valor < corte).forEach(t => {
    const c = categoriaDe(t);
    r[c] = (r[c] || 0) + t.valor / dias;
  });
  return r;
}

// Os meses fechados que servem de referência, do mais antigo ao mais novo, e o peso de cada um:
// o mais recente pesa mais.
function mesesDeReferencia(anteriores) {
  const uteis = anteriores
    .map(m => {
      const l = limitesDoMes(m.mes);
      return { mes: m.mes, inicio: l.inicio, compras: m.transacoes.filter(doDiaADia), dias: diasEntre(l.inicio, l.fim) + 1 };
    })
    .filter(m => m.compras.length >= MINIMO_DE_COMPRAS);
  return uteis.map((m, i) => ({ ...m, peso: (i + 1) / (uteis.length * (uteis.length + 1) / 2) }));
}

/**
 * Quanto já se gastou no dia a dia até hoje e quanto se tinha gastado na mesma altura dos últimos
 * meses. Contas fixas, parcelas, viagem e festa ficam fora dos dois lados, para a conta ser justa.
 * Cada lista tem o acumulado no fim de cada dia do ciclo; "media" é a média simples dos meses.
 */
function mesmaEpoca({ mes, hoje, transacoes, anteriores = [] }) {
  const { inicio, fim } = limitesDoMes(mes), total = diasEntre(inicio, fim) + 1;
  const acumular = (compras, desde, dias) => Array.from({ length: dias }, (_, i) => {
    const ate = somarDias(desde, i);
    return arred(soma(compras.filter(t => !t.evento && t.data <= ate), t => t.valor));
  });
  const compras = transacoes.filter(t => doDiaADia(t) && t.data <= hoje);
  const meses = mesesDeReferencia(anteriores).map(m => ({ mes: m.mes, dias: acumular(m.compras, m.inicio, total) }));
  return {
    atual: acumular(compras, inicio, Math.max(1, Math.min(total, diasEntre(inicio, hoje) + 1))),
    media: meses.length ? meses[0].dias.map((_, i) => arred(soma(meses, m => m.dias[i]) / meses.length)) : null,
    meses, fora: arred(soma(compras.filter(t => t.evento), t => t.valor)),
  };
}

/**
 * Previsão do ciclo.
 *   transacoes: linhas do mês (fixos, provisões e lançados)
 *   anteriores: [{ mes, transacoes }] dos últimos meses fechados
 *   extras: valores que ainda vão sair e não estão no ritmo ({ planejado, vr })
 * No começo do ciclo o ritmo do mês diz pouco, então ele é misturado com o histórico e
 * ganha peso a cada dia. No histórico, o mês mais recente pesa mais. As compras grandes não
 * viram ritmo, mas quase todo mês traz alguma: entram à parte, pela média dos meses.
 */
function preverMes({ mes, hoje, transacoes, anteriores = [], receita, meta, planejado = 0, extraVR = 0 }) {
  const { inicio, fim } = limitesDoMes(mes);
  const totalDias = diasEntre(inicio, fim) + 1;
  const dia = Math.min(totalDias, Math.max(1, diasEntre(inicio, hoje) + 1));
  const faltam = totalDias - dia;

  const compras = transacoes.filter(t => doDiaADia(t) && t.data <= hoje);
  const referencias = mesesDeReferencia(anteriores);

  const corte = Math.max(300, 5 * mediana([...compras, ...referencias.flatMap(m => m.compras)].map(t => t.valor)));
  const atual = ritmoPorCategoria(compras, dia, corte);
  const historico = {};
  referencias.forEach(m => {
    Object.entries(ritmoPorCategoria(m.compras, m.dias, corte)).forEach(([c, v]) => {
      historico[c] = (historico[c] || 0) + v * m.peso;
    });
  });
  const grandesPorDia = soma(referencias.map(m => m.peso * soma(m.compras.filter(t => !t.evento && t.valor >= corte), t => t.valor) / m.dias));
  // Compra grande que já está na lista de planejadas não conta duas vezes.
  const grandes = Math.max(0, grandesPorDia * faltam - planejado);
  const peso = referencias.length ? dia / (dia + DIAS_DE_CONFIANCA) : 1;

  const { itens: provisoes } = aplicarProvisoes(transacoes);
  const sobraProvisao = Object.fromEntries(provisoes.map(p => [p.categoria, p.sobra]));
  const categorias = [...new Set([...Object.keys(atual), ...Object.keys(historico)])].map(nome => {
    const porDia = peso * (atual[nome] || 0) + (1 - peso) * (historico[nome] || 0);
    // O que ainda está reservado cobre a compra: só o que passar da reserva é gasto novo.
    return { nome, porDia: arred(porDia), restante: arred(Math.max(0, porDia * faltam - (sobraProvisao[nome] || 0))) };
  }).sort((a, b) => b.restante - a.restante);

  const total = totalDe(transacoes);
  const restante = soma(categorias, c => c.restante);
  const gastoProjetado = arred(total + restante + grandes + planejado + extraVR);
  const sobraProjetada = arred(receita - gastoProjetado);
  return {
    totalDias, dia, faltam,
    ritmoDia: arred(faltam ? restante / faltam : 0),
    pontuais: arred(soma(compras.filter(t => t.evento || t.valor >= corte), t => t.valor)),
    comHistorico: referencias.length, pesoDoMes: arred(peso),
    categorias, grandes: arred(grandes), planejado: arred(planejado), extraVR: arred(extraVR),
    gastoProjetado, sobraProjetada,
    falta: arred(Math.max(0, meta - sobraProjetada)), folga: arred(Math.max(0, sobraProjetada - meta)),
  };
}

// ─── Semana ───────────────────────────────────────────────
// O ciclo é dividido em blocos de 7 dias a partir do primeiro dia. O limite é calculado
// com o que havia livre no começo da semana, então ele não encolhe a cada compra.
function limiteDaSemana({ mes, hoje, transacoes, receita, meta, planejado = 0 }) {
  const { inicio, fim } = limitesDoMes(mes);
  const indice = Math.floor(Math.max(0, diasEntre(inicio, hoje)) / 7);
  const de = somarDias(inicio, indice * 7);
  const bruto = somarDias(de, 6);
  const ate = bruto > fim ? fim : bruto;
  const naSemana = t => doDiaADia(t) && t.data >= de && t.data <= ate;

  const total = totalDe(transacoes);
  const antes = totalDe(transacoes.filter(t => !naSemana(t)));
  const livreNoInicio = receita - meta - planejado - antes;
  const dias = diasEntre(de, ate) + 1;
  const limite = Math.max(0, livreNoInicio * dias / (diasEntre(de, fim) + 1));
  const gasto = total - antes; // o que saiu de uma provisão não consome o limite da semana
  const faltam = diasEntre(hoje, ate) + 1;

  // Quanto do limite restava no fim de cada dia da semana, até hoje.
  const saldos = [];
  for (let d = de; d <= ate && d <= hoje; d = somarDias(d, 1)) {
    saldos.push(arred(limite - (totalDe(transacoes.filter(t => !naSemana(t) || t.data <= d)) - antes)));
  }

  const semanas = [];
  for (let d = inicio, i = 0; d <= fim; d = somarDias(d, 7), i += 1) {
    const f = somarDias(d, 6) > fim ? fim : somarDias(d, 6);
    semanas.push({ de: d, ate: f, atual: i === indice, gasto: arred(soma(transacoes.filter(t => doDiaADia(t) && t.data >= d && t.data <= f), t => t.valor)) });
  }
  return { de, ate, dias, faltam, limite: arred(limite), gasto: arred(gasto), resta: arred(limite - gasto), porDia: arred(Math.max(0, limite - gasto) / faltam), saldos, semanas };
}

// ─── VR e VA ──────────────────────────────────────────────

// Crédito que cai em um mês do calendário. "dia" é um número ou 'ultimo-util', e uma exceção
// { valor, data } muda só aquele mês (férias, festas de fim de ano).
function creditoDoMes(cfg, mesCalendario) {
  const [ano, m] = mesCalendario.split('-').map(Number);
  const fim = new Date(Date.UTC(ano, m, 0));
  let n = Math.min(cfg.dia || 1, fim.getUTCDate());
  if (cfg.dia === 'ultimo-util') n = fim.getUTCDate() - ({ 0: 2, 6: 1 }[fim.getUTCDay()] || 0);
  const dia = String(n).padStart(2, '0');
  const excecao = (cfg.excecoes || {})[mesCalendario] || {};
  return { data: excecao.data || `${mesCalendario}-${dia}`, valor: excecao.valor == null ? cfg.valor : excecao.valor, normal: cfg.valor };
}

/**
 * Fôlego do VR. Basta o saldo de vez em quando: o app soma os créditos, desconta as
 * compras marcadas como VR e estima quando acaba.
 *   leituras: [{ data, valor }] em ordem   compras: [{ data, valor }] pagas com VR
 */
function folegoDoVR(cfg, { leituras = [], compras = [], hoje, fimDoCiclo }) {
  if (!cfg || !(cfg.valor > 0)) return null;
  const mesHoje = hoje.slice(0, 7);
  let ultimo = creditoDoMes(cfg, mesHoje), proximo;
  if (ultimo.data > hoje) { proximo = ultimo; ultimo = creditoDoMes(cfg, somarMeses(mesHoje, -1)); }
  else proximo = creditoDoMes(cfg, somarMeses(mesHoje, 1));

  const base = {
    nome: cfg.nome || 'Vale', diaConfirmado: cfg.diaConfirmado !== false && Boolean(cfg.dia), dia: cfg.dia || null,
    credito: ultimo.valor, creditoEm: ultimo.data, proximoEm: proximo.data, proximoValor: proximo.valor, valorNormal: cfg.valor,
    saldo: null, porDia: null, acabaEm: null, diasSem: 0, custoSem: 0, idealPorDia: null, lidoEm: null,
  };
  // Mês com crédito menor: a comida que o VR não cobrir sai do cartão. Conta só a parte
  // do período do crédito que ainda cai neste ciclo.
  const reducoes = [ultimo, proximo].map((c, i) => {
    const ate = i === 0 ? somarDias(proximo.data, -1) : somarDias(creditoDoMes(cfg, somarMeses(proximo.data.slice(0, 7), 1)).data, -1);
    const de = c.data > hoje ? c.data : hoje;
    const f = ate < fimDoCiclo ? ate : fimDoCiclo;
    const dias = Math.max(0, diasEntre(de, f) + 1);
    return { falta: Math.max(0, c.normal - c.valor), noCiclo: Math.max(0, c.normal - c.valor) * dias / (diasEntre(c.data, ate) + 1), valor: c.valor, data: c.data };
  });
  const reducao = reducoes.find(r => r.falta > 0 && r.noCiclo > 0);
  base.reducao = reducao ? { valor: arred(reducao.falta), noCiclo: arred(reducao.noCiclo), credito: reducao.valor, em: reducao.data } : null;

  const lidas = leituras.filter(l => l.data <= hoje);
  if (!lidas.length) return { ...base, estado: 'sem-saldo' };

  const creditosEntre = (de, ate) => { // depois de "de", até "ate"
    let t = 0;
    for (let m = de.slice(0, 7); m <= ate.slice(0, 7); m = somarMeses(m, 1)) {
      const c = creditoDoMes(cfg, m);
      if (c.data > de && c.data <= ate) t += c.valor;
    }
    return t;
  };
  const leitura = lidas[lidas.length - 1];
  const depois = compras.filter(c => (c.data > leitura.data) || (c.data === leitura.data && c.criado > leitura.criado));
  const saldo = Math.max(0, leitura.valor + creditosEntre(leitura.data, hoje) - soma(depois, c => c.valor));

  // Ritmo: quanto saiu desde a leitura mais antiga dos últimos 35 dias. Com uma leitura só,
  // supõe que o VR estava zerado antes do último crédito.
  const primeira = lidas.find(l => l.data >= somarDias(hoje, -35)) || leitura;
  let dias = diasEntre(primeira.data, hoje);
  let consumo = primeira.valor + creditosEntre(primeira.data, hoje) - saldo;
  if (dias < 3 && base.diaConfirmado) { dias = diasEntre(ultimo.data, hoje); consumo = ultimo.valor - saldo; }
  const porDia = dias >= 3 && consumo > 0 ? consumo / dias : null;
  const ateProximo = diasEntre(hoje, proximo.data);

  const r = { ...base, saldo: arred(saldo), lidoEm: leitura.data, idealPorDia: arred(saldo / Math.max(1, ateProximo)) };
  if (saldo <= 0.5) return { ...r, estado: 'acabou', acabaEm: hoje, porDia: porDia && arred(porDia), diasSem: ateProximo, custoSem: arred((porDia || 0) * ateProximo) };
  if (!porDia) return { ...r, estado: 'aprendendo' };
  const acabaEm = somarDias(hoje, Math.floor(saldo / porDia));
  const diasSem = Math.max(0, diasEntre(acabaEm, proximo.data));
  return { ...r, porDia: arred(porDia), acabaEm: diasSem > 0 ? acabaEm : null, diasSem, custoSem: arred(diasSem * porDia), estado: diasSem > 0 ? 'acaba-antes' : 'dura' };
}

// ─── Saídas quando o mês sai da rota ──────────────────────

// Quanto dá para reduzir de cada categoria sem mexer no essencial.
const CORTE_MAXIMO = {
  'Comida fora': 0.5, 'Lazer': 0.7, 'Compra varejo': 0.7, 'Presentes': 0.6, 'Beleza': 0.5,
  'Casa': 0.5, 'Viagens': 0.7, 'Transporte por App': 0.4, 'Outros': 0.4, 'Mercado': 0.15,
};

function acharSaidas({ previsao, meta, planejadas = [], metaPara = null }) {
  const { falta, faltam, sobraProjetada } = previsao;
  const situacao = falta <= Math.max(50, meta * 0.03) ? 'ok' : sobraProjetada <= 0 || falta > meta * 0.5 ? 'critico' : 'atencao';
  if (situacao === 'ok') return { falta, situacao, opcoes: [] };
  const opcoes = [];

  // 1. Cortar um pouco de cada categoria flexível, na proporção do que cada uma aguenta.
  const flexiveis = previsao.categorias
    .filter(c => CORTE_MAXIMO[c.nome] && c.restante > 0)
    .map(c => ({ ...c, cabe: c.restante * CORTE_MAXIMO[c.nome] }));
  const capacidade = soma(flexiveis, c => c.cabe);
  const aperto = capacidade > 0 ? Math.min(1, falta / capacidade) : 0;
  const cortes = flexiveis
    .map(c => ({ categoria: c.nome, economia: c.cabe * aperto, antes: c.restante, depois: c.restante - c.cabe * aperto }))
    .sort((a, b) => b.economia - a.economia)
    .map(c => ({
      categoria: c.categoria, economia: arred(c.economia), teto: arred(c.depois),
      semanaAntes: arred(c.antes / faltam * 7), semanaDepois: arred(c.depois / faltam * 7),
    }))
    .filter(c => c.economia >= 5);
  const cobreCorte = arred(soma(cortes, c => c.economia));
  if (cobreCorte > 0 && faltam >= 2) {
    opcoes.push({ id: 'cortar', titulo: 'Segurar o dia a dia', cobre: Math.min(cobreCorte, falta), cortes, aperto: arred(aperto) });
  }

  // 2. Deixar uma compra planejada para o mês seguinte: a menor que resolve sozinha ou,
  //    se nenhuma resolver, as maiores até cobrir.
  const abertas = [...planejadas].sort((a, b) => a.valor - b.valor);
  if (abertas.length) {
    const sozinha = abertas.find(p => p.valor >= falta);
    const escolhidas = [];
    if (sozinha) escolhidas.push(sozinha);
    else for (const p of abertas.reverse()) { if (soma(escolhidas, e => e.valor) >= falta) break; escolhidas.push(p); }
    const alivio = soma(escolhidas, e => e.valor);
    opcoes.push({ id: 'adiar', titulo: 'Adiar uma compra', cobre: arred(Math.min(alivio, falta)), compras: escolhidas.map(e => ({ id: e.id, descricao: e.descricao, valor: e.valor })) });
  }

  // 3. Aceitar guardar menos, sabendo o que isso custa.
  const novaMeta = Math.max(0, Math.floor(sobraProjetada / 10) * 10);
  if (novaMeta < meta) {
    const faltaPara = metaPara && metaPara.valor > novaMeta ? arred(metaPara.valor - novaMeta) : 0;
    opcoes.push({ id: 'meta', titulo: 'Guardar menos neste mês', cobre: falta, novaMeta, faltaPara, paraQue: metaPara ? metaPara.nome : '' });
  }
  return { falta, situacao, opcoes };
}

// ─── O que o histórico ensina ─────────────────────────────

const fmt0 = n => 'R$ ' + Math.round(n).toLocaleString('pt-BR');
const NOMES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const nomeDoMes = chave => NOMES[Number(chave.slice(5)) - 1];
const pct = v => Math.round(v * 100) + '%';
const semParenteses = nome => nome.replace(/ \(.*\)$/, '');

// Cada achado traz o assunto (id e, se houver, categoria), a frase inteira em "detalhe" e os dois
// números que a tela põe lado a lado em "compara": { nome, valor, texto }.
const lado = (nome, valor, texto) => ({ nome, valor: arred(valor), texto: texto || fmt0(valor) });

// anteriores: [{ mes, transacoes }] do mais antigo ao mais novo, só meses fechados.
function aprender(anteriores) {
  const uteis = anteriores
    .map(m => ({ ...m, ...limitesDoMes(m.mes), compras: m.transacoes.filter(t => doDiaADia(t) && !t.evento && t.valor > 0) }))
    .filter(m => m.compras.length >= MINIMO_DE_COMPRAS);
  const recentes = uteis.slice(-3);
  const achados = [];
  if (recentes.length < 2) return achados;
  const todas = recentes.flatMap(m => m.compras);
  const total = soma(todas, t => t.valor);

  // Primeira semana do ciclo. Uma semana "normal" leva 23% do mês.
  const naPrimeira = soma(recentes, m => soma(m.compras.filter(t => t.data <= somarDias(m.inicio, 6)), t => t.valor)) / total;
  if (naPrimeira >= 0.28) {
    achados.push({ id: 'primeira-semana', titulo: 'O mês pesa logo no começo', detalhe: `${pct(naPrimeira)} do dia a dia sai nos 7 primeiros dias do ciclo. Uma semana normal levaria 23%.`, compara: [lado('Nos 7 primeiros dias', naPrimeira, pct(naPrimeira)), lado('Numa semana normal', 0.23, '23%')] });
  }

  // Mercado e comida depois do dia 15, a pista de que o VR acabou.
  const comida = uteis.flatMap(m => m.compras).filter(t => ['Mercado', 'Comida fora'].includes(categoriaDe(t)) && t.valor < 300);
  const porMes = {};
  comida.forEach(t => {
    const m = porMes[t.data.slice(0, 7)] = porMes[t.data.slice(0, 7)] || [0, 0];
    m[Number(t.data.slice(8)) <= 15 ? 0 : 1] += t.valor;
  });
  const primeiroMes = uteis[0].fim.slice(0, 7), ultimoMes = recentes[recentes.length - 1].inicio.slice(0, 7);
  const cheios = Object.entries(porMes).filter(([m]) => m >= primeiroMes && m <= ultimoMes).sort().slice(-4)
    .map(([m, [a, b]]) => ({ m, antes: a / 15, depois: b / (new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 0)).getUTCDate() - 15) }));
  const subiu = cheios.filter(c => c.depois > c.antes * 1.5);
  if (cheios.length >= 3 && subiu.length >= cheios.length - 1) {
    const a = soma(cheios, c => c.antes) / cheios.length, b = soma(cheios, c => c.depois) / cheios.length;
    achados.push({ id: 'comida-depois-do-15', titulo: 'Comida sobe depois do dia 15', detalhe: `Mercado e comida no cartão vão de ${fmt0(a)} para ${fmt0(b)} por dia. É o que se espera quando o vale acaba.`, compara: [lado('Do dia 16 em diante', b, fmt0(b) + ' por dia'), lado('Do dia 1 ao 15', a, fmt0(a) + ' por dia')] });
  }

  // Fim de semana: sexta a domingo são 43% dos dias.
  const fds = soma(todas.filter(t => [0, 5, 6].includes(new Date(t.data + 'T12:00:00Z').getUTCDay())), t => t.valor) / total;
  if (fds >= 0.52) achados.push({ id: 'fim-de-semana', titulo: 'O fim de semana concentra', detalhe: `${pct(fds)} do dia a dia sai entre sexta e domingo, que são 43% dos dias.`, compara: [lado('De sexta a domingo', fds, pct(fds)), lado('Se todo dia fosse igual', 0.43, '43%')] });

  // Categoria que mais subiu no último mês fechado.
  const ultimo = recentes[recentes.length - 1], antes = recentes.slice(0, -1);
  const porCat = m => m.compras.reduce((o, t) => { const c = categoriaDe(t); o[c] = (o[c] || 0) + t.valor; return o; }, {});
  const agora = porCat(ultimo), passados = antes.map(porCat);
  const altas = Object.entries(agora).filter(([c]) => c !== 'Sem categoria')
    .map(([c, v]) => ({ c, v, media: soma(passados, p => p[c] || 0) / passados.length }))
    .filter(x => x.media >= 100 && x.v > x.media * 1.3 && x.v - x.media > 150)
    .sort((x, y) => (y.v - y.media) - (x.v - x.media));
  if (altas.length) achados.push({ id: 'categoria-subiu', categoria: altas[0].c, titulo: `${semParenteses(altas[0].c)} subiu`, detalhe: `Foram ${fmt0(altas[0].v)} em ${nomeDoMes(ultimo.mes)}, contra uma média de ${fmt0(altas[0].media)} nos meses anteriores.`, compara: [lado('Em ' + nomeDoMes(ultimo.mes), altas[0].v), lado('Média dos meses anteriores', altas[0].media)] });

  // Compras pequenas do último mês.
  const pequenas = ultimo.compras.filter(t => t.valor <= 50);
  if (pequenas.length >= 20) {
    const v = soma(pequenas, t => t.valor), n = ultimo.compras.length - pequenas.length;
    achados.push({ id: 'pequenas', titulo: 'Compras pequenas somaram', detalhe: `${pequenas.length} compras de até R$ 50 deram ${fmt0(v)} em ${nomeDoMes(ultimo.mes)}.`, compara: [lado(`${pequenas.length} de até R$ 50 em ${nomeDoMes(ultimo.mes)}`, v), lado(n === 1 ? 'A outra compra' : `As outras ${n} compras`, soma(ultimo.compras, t => t.valor) - v)] });
  }
  return achados;
}

// ─── O mês até aqui ───────────────────────────────────────

const DIAS_PARA_COMPARAR = 5; // antes disso, uma compra só já muda a comparação

/**
 * As compras do dia a dia até hoje, por categoria, ao lado do mesmo ponto do mês passado.
 * Viagem e festa ganham linha própria e ficam fora da comparação, porque não se repetem.
 *   anterior: { mes, transacoes } do último mês fechado
 */
function ateAqui({ mes, hoje, transacoes, anterior }) {
  const dia = diasEntre(limitesDoMes(mes).inicio, hoje) + 1;
  const compras = transacoes.filter(t => doDiaADia(t) && t.data <= hoje);
  let antes = null;
  if (anterior && dia >= DIAS_PARA_COMPARAR) {
    const todas = anterior.transacoes.filter(doDiaADia), ate = somarDias(limitesDoMes(anterior.mes).inicio, dia - 1);
    if (todas.length >= MINIMO_DE_COMPRAS) antes = todas.filter(t => !t.evento && t.data <= ate);
  }
  // Com muita compra sem categoria no mês passado, comparar uma por uma daria diferença falsa.
  const semNome = antes ? soma(antes.filter(t => categoriaDe(t) === 'Sem categoria'), t => Math.abs(t.valor)) : 0;
  const porNome = antes && semNome <= 0.2 * soma(antes, t => Math.abs(t.valor));
  const grupos = new Map();
  compras.forEach(t => {
    const nome = t.evento || categoriaDe(t), chave = (t.evento ? 'e:' : 'c:') + nome;
    if (!grupos.has(chave)) grupos.set(chave, { nome, evento: Boolean(t.evento), gasto: 0, antes: null, ids: [] });
    const g = grupos.get(chave);
    g.gasto += t.valor; g.ids.push(t.id);
  });
  grupos.forEach(g => {
    g.gasto = arred(g.gasto);
    if (porNome && !g.evento && g.nome !== 'Sem categoria') g.antes = arred(soma(antes.filter(t => categoriaDe(t) === g.nome), t => t.valor));
  });
  const maior = compras.reduce((m, t) => (!m || t.valor > m.valor ? t : m), null);
  return {
    dia, mesAnterior: antes ? anterior.mes : null,
    total: arred(soma(compras, t => t.valor)),
    gasto: arred(soma(compras.filter(t => !t.evento), t => t.valor)),
    antes: antes ? arred(soma(antes, t => t.valor)) : null,
    grupos: [...grupos.values()].filter(g => g.gasto > 0).sort((a, b) => b.gasto - a.gasto),
    maior: maior && { descricao: maior.descricao, valor: maior.valor },
  };
}

// O que chama atenção no mês em andamento. Recebe o resultado de ateAqui.
function notarMes({ mesAnterior, total, gasto, antes, grupos, maior }) {
  const achados = [];
  if (antes !== null) {
    const ref = nomeDoMes(mesAnterior), dif = gasto - antes;
    if (Math.abs(dif) >= Math.max(100, antes * 0.1)) {
      achados.push({ id: 'ritmo-do-mes', titulo: `Gastando ${dif > 0 ? 'mais' : 'menos'} que em ${ref}`, detalhe: `${fmt0(gasto)} em compras até aqui. Em ${ref}, neste mesmo ponto, eram ${fmt0(antes)}.`, compara: [lado('Neste mês', gasto), lado(`Mesmo ponto de ${ref}`, antes)] });
    }
    const alta = grupos.filter(g => g.antes !== null && g.gasto - g.antes >= 100 && g.gasto > g.antes * 1.3).sort((a, b) => (b.gasto - b.antes) - (a.gasto - a.antes))[0];
    if (alta) achados.push({ id: 'categoria-do-mes', categoria: alta.nome, titulo: `${semParenteses(alta.nome)} acelerou`, detalhe: `${fmt0(alta.gasto)} até aqui, ${fmt0(alta.gasto - alta.antes)} a mais que no mesmo ponto de ${ref}.`, compara: [lado('Neste mês', alta.gasto), lado(`Mesmo ponto de ${ref}`, alta.antes)] });
  }
  if (maior && maior.valor >= 150 && maior.valor >= total * 0.3 && maior.valor < total) {
    achados.push({ id: 'maior-compra', titulo: 'Uma compra pesou', detalhe: `${maior.descricao}, de ${fmt0(maior.valor)}, é ${pct(maior.valor / total)} de tudo que foi comprado no mês.`, compara: [lado(maior.descricao, maior.valor), lado('Todas as outras do mês', total - maior.valor)] });
  }
  return achados;
}

module.exports = {
  PARCELA, arred, soma, fmt0, doDiaADia, categoriaDe, nomeDoMes,
  aplicarProvisoes, totalDe, faltaComprar, comprasSemData, mediasPorCategoria, preverMes, limiteDaSemana, mesmaEpoca, creditoDoMes, folegoDoVR, acharSaidas, aprender, ateAqui, notarMes,
};
