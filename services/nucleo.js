/**
 * services/nucleo.js
 * O mês no banco: junta fixos, renda, gastos, VR, plano e patrimônio num só resumo, no mesmo
 * formato que o app, o chat e os avisos do Telegram já usavam com a planilha.
 */

const { q, lerConfig, gravarConfig, cent, real } = require('./db');
const { analisar } = require('./analise');
const { contasAPagar, COMECO, SEM_AVISO, PRINCIPAL } = require('./contas');
const { hojeISO, mesAtual, somarMeses, distanciaMeses, limitesDoMes, diaNoCiclo, nomeCurto, diasEntre } = require('./ciclo');
const P = require('./previsao');

const HISTORICO = 12;

// ─── Fixos, assinaturas, provisões, parcelas e renda ──────

const emDezenas = v => Math.round(v / 10) * 10; // é uma estimativa: centavos dariam uma precisão que não existe
const valeNoMes = (r, mes) => r.inicio <= mes && (!r.fim || r.fim >= mes);
const parcelaNoMes = (r, mes) => (r.parcelas ? r.parcela_inicial + distanciaMeses(r.inicio, mes) : null);

function linhasRecorrentes(recorrentes, ajustes, mes) {
  return recorrentes.filter(r => valeNoMes(r, mes)).map(r => {
    const n = parcelaNoMes(r, mes);
    const ajuste = ajustes.get(`${r.id}|${mes}`);
    return {
      recorrenteId: r.id, data: '', secao: r.tipo, tipo: r.tipo === 'fixos' ? 'Despesas fixas' : 'Despesas Extras',
      nome: r.descricao, descricao: n ? `${r.descricao} ${n}/${r.parcelas}` : r.descricao,
      valor: real(ajuste === undefined ? r.valor_c : ajuste), categoria: r.categoria, ajustado: ajuste !== undefined,
      // Dia em que a cobrança cai. Fica fora de "data", que é só das compras: isto já está na conta do mês.
      cobrado: r.dia ? diaNoCiclo(r.dia, mes) : null, avisar: r.avisar, cancelar: r.cancelar, acaba: r.fim === mes, ...(r.media ? { media: true } : {}),
    };
  });
}

async function carregar(mes) {
  const desde = somarMeses(mes, -(HISTORICO - 1));
  const [recorrentes, ajustes, gastos, metas] = await Promise.all([
    q('SELECT * FROM recorrentes ORDER BY id'),
    q('SELECT * FROM recorrentes_mes'),
    q('SELECT * FROM gastos WHERE mes BETWEEN $1 AND $2 AND apagado_em IS NULL ORDER BY data NULLS FIRST, id', [desde, mes]),
    q('SELECT * FROM metas_mes'),
  ]);
  const mapaAjustes = new Map(ajustes.map(a => [`${a.recorrente_id}|${a.mes}`, a.valor_c]));
  const despesas = recorrentes.filter(r => r.tipo !== 'renda'), rendas = recorrentes.filter(r => r.tipo === 'renda');
  const meses = Array.from({ length: HISTORICO }, (_, i) => somarMeses(desde, i));
  const porMes = new Map(meses.map(m => [m, []]));
  const vr = [];
  gastos.forEach(g => {
    const t = {
      id: Number(g.id), data: g.data || '', descricao: g.descricao, valor: real(g.valor_c), categoria: g.categoria, secao: g.secao,
      quem: g.quem, origem: g.origem, meio: g.meio, evento: g.evento, tipo: g.secao === 'fixos' ? 'Despesas fixas' : 'Despesas Extras',
    };
    if (g.meio === 'vr') vr.push({ ...t, mes: g.mes, criado: new Date(g.criado_em).getTime() });
    else porMes.get(g.mes).push(t);
  });
  const metaDe = new Map(metas.map(m => [m.mes, real(m.valor_c)]));
  const aberto = mesAtual(), fechados = meses.filter(m => m < aberto).map(m => ({ mes: m, transacoes: [...linhasRecorrentes(despesas, mapaAjustes, m), ...porMes.get(m)] }));
  let guardadas;
  const medias = () => (guardadas === undefined ? guardadas = P.mediasPorCategoria(fechados, linhasRecorrentes(despesas, mapaAjustes, aberto)) : guardadas);
  // O que falta provisionar para a categoria chegar à média, já contando os itens dela que têm valor fixo. Vale o preço
  // normal deles: o item zerado neste mês, porque já foi comprado antes, diminui o total em vez de virar outra compra.
  const pelaMedia = (r, m) => {
    const media = medias();
    if (!media) return null;
    const irmaos = despesas.filter(x => x.tipo === 'provisionados' && x.id !== r.id && x.categoria === r.categoria && valeNoMes(x, m));
    const fixo = P.soma(irmaos.filter(x => !x.media), x => real(x.valor_c));
    return Math.max(0, (media.por[r.categoria] || 0) - fixo) / (1 + irmaos.filter(x => x.media).length);
  };
  // Mês fechado: o provisionado que sobrou não foi gasto, então sai da conta. Do mês aberto em diante, vale a média.
  const fixosDe = m => {
    if (m < aberto) return linhasRecorrentes(despesas, mapaAjustes, m).filter(t => t.secao !== 'provisionados');
    const comMedia = new Map(mapaAjustes);
    despesas.filter(r => r.media && !mapaAjustes.has(`${r.id}|${m}`)).forEach(r => { const v = pelaMedia(r, m); if (v !== null) comMedia.set(`${r.id}|${m}`, cent(emDezenas(v))); });
    return linhasRecorrentes(despesas, comMedia, m);
  };
  return {
    meses, vr, fixosDe,
    transacoes: m => [...fixosDe(m), ...porMes.get(m)],
    media: r => { const v = pelaMedia(r, mes); return v === null ? null : { valor: emDezenas(v), categoria: medias().por[r.categoria] || 0, meses: medias().meses }; },
    rendas: m => linhasRecorrentes(rendas, mapaAjustes, m),
    receita: m => P.arred(P.soma(linhasRecorrentes(rendas, mapaAjustes, m), r => r.valor)),
    meta: (m, padrao) => (metaDe.has(m) ? metaDe.get(m) : padrao),
  };
}

function porCategoria(linhas) {
  const r = {};
  linhas.forEach(t => { if (t.valor) { const c = P.categoriaDe(t); r[c] = P.arred((r[c] || 0) + t.valor); } });
  return r;
}

// ─── Patrimônio ───────────────────────────────────────────

// Pagamentos combinados de uma compra (o apartamento na planta), um por data. No cadastro, uma
// parcela que se repete vem como { nome, valor, em, vezes }.
function abrirCronograma(cronograma = []) {
  return cronograma.flatMap(c => Array.from({ length: c.vezes || 1 }, (_, i) => ({
    data: somarMeses(c.em.slice(0, 7), i) + c.em.slice(7), nome: c.nome, valor: c.valor, mensal: (c.vezes || 1) > 1, pagaCom: c.pagaCom || '',
  }))).sort((a, b) => a.data.localeCompare(b.data));
}

// A construtora corrige o saldo pelo INCC até as chaves. Taxa dos 12 meses até setembro de 2026.
const INCC_ANUAL = 0.066;

/**
 * O dinheiro já separado para uma compra com cronograma, em dois bolsos: as próximas parcelas e
 * o que vai abater o saldo nas chaves. Um bolso pode ser parte de um investimento já cadastrado
 * ("onde"), e aí não soma de novo no patrimônio. O FGTS fica à parte, porque está preso até lá.
 */
function lerGuardado(guardado = {}, datas, nomes, hoje) {
  const bolso = (b, usado = 0) => b && { valor: P.arred(Math.max(0, b.valor - usado)), onde: nomes.has(b.onde) ? b.onde : null, lugar: nomes.get(b.onde) || '', em: b.em };
  // Parcela grande que venceu depois da anotação já saiu desse dinheiro.
  const usado = guardado.parcelas ? P.soma(datas.filter(c => !c.mensal && c.data > guardado.parcelas.em && c.data < hoje), c => c.valor) : 0;
  return { parcelas: bolso(guardado.parcelas, usado) || null, chaves: bolso(guardado.chaves) || null, fgts: guardado.fgts ? guardado.fgts.valor : null };
}

async function patrimonio(mes = mesAtual()) {
  const hoje = hojeISO();
  const [bens, recorrentes, historico] = await Promise.all([
    q('SELECT * FROM bens ORDER BY id'), q("SELECT * FROM recorrentes WHERE tipo <> 'renda'"),
    q('SELECT * FROM bens_historico ORDER BY data'),
  ]);
  const nomes = new Map(bens.filter(b => b.tipo === 'investimento').map(b => [b.id, b.nome]));
  // A reserva pode estar dividida em vários lugares: aí o valor dela é a soma deles.
  const naReserva = bens.filter(b => b.tipo === 'investimento' && b.na_reserva), reserva = bens.find(b => b.tipo === 'reserva');
  if (reserva && naReserva.length) {
    reserva.valor_c = P.soma(naReserva, b => Number(b.valor_c || 0));
    reserva.atualizado_em = naReserva.map(b => b.atualizado_em || '').sort().at(-1) || null;
  }
  const itens = bens.map(b => {
    const item = {
      id: b.id, tipo: b.tipo, nome: b.nome, valor: real(b.valor_c), alvo: real(b.alvo_c), atualizadoEm: b.atualizado_em,
      historico: historico.filter(h => h.bem_id === b.id).map(h => ({ data: h.data, valor: real(h.valor_c) })),
    };
    if (b.tipo === 'investimento') { item.rende = b.rende; item.onde = b.onde; item.naReserva = Boolean(reserva && b.na_reserva); }
    if (b === reserva && naReserva.length) item.dividida = true;
    // Compra parcelada: a entrada está em "valor" e as parcelas pagas vêm dos fixos.
    const partes = b.parcela_de ? recorrentes.filter(r => r.descricao === b.parcela_de && r.parcelas).sort((x, y) => x.inicio.localeCompare(y.inicio)) : [];
    if (partes.length) {
      const total = partes[0].parcelas;
      let pagas = partes[0].parcela_inicial - 1;
      let valor = pagas * real(partes[0].valor_c);
      partes.forEach(r => {
        const ate = r.fim && r.fim < mes ? r.fim : somarMeses(mes, -1);
        const n = Math.max(0, distanciaMeses(r.inicio, ate) + 1);
        pagas += n; valor += n * real(r.valor_c);
      });
      pagas = Math.min(pagas, total);
      const ultima = partes[partes.length - 1];
      item.entrada = item.valor || 0;
      item.parcelas = { pagas, total, valor: real(ultima.valor_c), ultima: ultima.fim };
      item.valor = P.arred(item.entrada + valor);
      if (!item.alvo) item.alvo = P.arred(item.valor + (total - pagas) * real(ultima.valor_c));
    }
    // Compra com cronograma: o que venceu depois da última atualização conta como pago.
    const extra = JSON.parse(b.extra || '{}');
    if (extra.cronograma) {
      const datas = abrirCronograma(extra.cronograma);
      const vencidas = datas.filter(c => c.data > (item.atualizadoEm || '') && c.data < hoje);
      item.valor = P.arred((item.valor || 0) + P.soma(vencidas, c => c.valor));
      item.contadas = vencidas.length;
      item.total = extra.total || null;
      item.recentes = datas.filter(c => c.data < hoje && c.data >= COMECO);
      item.guardado = lerGuardado(extra.guardado, datas, nomes, hoje);
      const { parcelas, chaves, fgts } = item.guardado;
      // O que está guardado cobre as parcelas grandes na ordem em que vencem.
      let resta = parcelas ? parcelas.valor : 0;
      item.proximos = datas.filter(c => c.data >= hoje).map(c => {
        const coberto = c.mensal ? 0 : Math.min(resta, c.valor);
        resta = P.arred(resta - coberto);
        return { ...c, coberto };
      });
      item.chaves = null;
      if (extra.chaves) {
        const correcao = P.arred(extra.chaves.valor * (Math.pow(1 + INCC_ANUAL, Math.max(0, diasEntre(hoje, extra.chaves.em)) / 365) - 1));
        const abate = (chaves ? chaves.valor : 0) + (fgts || 0);
        item.chaves = { ...extra.chaves, correcao, aFinanciar: P.arred(Math.max(0, extra.chaves.valor + correcao - abate)) };
      }
    }
    item.pct = item.alvo > 0 && item.valor != null ? Math.min(100, Math.round(item.valor / item.alvo * 100)) : null;
    item.dias = item.atualizadoEm ? diasEntre(item.atualizadoEm, hoje) : null;
    return item;
  });
  const bolsos = itens.flatMap(b => (b.guardado ? [b.guardado.parcelas, b.guardado.chaves] : [])).filter(Boolean);
  itens.filter(b => b.tipo === 'investimento').forEach(b => { b.separado = P.arred(P.soma(bolsos.filter(x => x.onde === b.id), x => x.valor)); });
  return itens;
}

/** Anota quanto já está separado para uma compra: para = 'parcelas', 'chaves' ou 'fgts'. */
async function guardarPara({ id, para, valor, onde }) {
  const v = valor === '' || valor == null ? null : Number(valor);
  if (!['parcelas', 'chaves', 'fgts'].includes(para) || (v !== null && !(v >= 0))) return { ok: false, erro: 'Valor inválido.' };
  const itens = await patrimonio(), bem = itens.find(b => b.id === Number(id));
  if (!bem || !bem.guardado) return { ok: false, erro: 'Item não encontrado.' };
  let lugar = null;
  if (onde && para !== 'fgts') {
    lugar = itens.find(b => b.id === Number(onde) && b.tipo === 'investimento');
    if (!lugar) return { ok: false, erro: 'Investimento não encontrado.' };
    const deAntes = bem.guardado[para], outros = lugar.separado - (deAntes && deAntes.onde === lugar.id ? deAntes.valor : 0);
    const livre = P.arred((lugar.valor || 0) - outros);
    if (v > livre) return { ok: false, erro: `${lugar.nome} tem só ${P.fmt0(Math.max(0, livre))} livres.` };
  }
  const [linha] = await q('SELECT extra FROM bens WHERE id = $1', [bem.id]);
  const extra = JSON.parse(linha.extra || '{}');
  extra.guardado = { ...extra.guardado, [para]: v === null ? undefined : { valor: v, onde: lugar ? lugar.id : null, em: hojeISO() } };
  await q('UPDATE bens SET extra = $2 WHERE id = $1', [bem.id, JSON.stringify(extra)]);
  return { ok: true };
}

/** "rende", "onde" e "naReserva" valem só para investimento; o que não vier no pedido fica como está. */
async function salvarBem({ id, tipo, nome, valor, alvo, rende, onde, naReserva }) {
  const v = valor === '' || valor == null ? null : Number(valor);
  const a = alvo === '' || alvo == null ? null : Number(alvo);
  if ((v !== null && !(v >= 0)) || (a !== null && !(a >= 0))) return { ok: false, erro: 'Valor inválido.' };
  const enxuto = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 40), limpo = enxuto(nome);
  const hoje = hojeISO();
  let bem;
  if (id) {
    [bem] = await q(`UPDATE bens SET nome = COALESCE(NULLIF($2, ''), nome), valor_c = $3, alvo_c = $4, atualizado_em = $5 WHERE id = $1 RETURNING *`,
      [id, limpo, v === null ? null : cent(v), a === null ? null : cent(a), hoje]);
    if (!bem) return { ok: false, erro: 'Item não encontrado.' };
  } else {
    if (!limpo || !['reserva', 'investimento', 'compra'].includes(tipo)) return { ok: false, erro: 'Faltou o nome.' };
    [bem] = await q('INSERT INTO bens (tipo, nome, valor_c, alvo_c, atualizado_em) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (nome) DO NOTHING RETURNING *',
      [tipo, limpo, v === null ? null : cent(v), a === null ? null : cent(a), hoje]);
    if (!bem) return { ok: false, erro: 'Já existe um item com esse nome.' };
  }
  if (bem.tipo === 'investimento') {
    await q('UPDATE bens SET rende = COALESCE($2, rende), na_reserva = COALESCE($3, na_reserva), onde = COALESCE($4, onde) WHERE id = $1',
      [bem.id, rende === undefined ? null : enxuto(rende), typeof naReserva === 'boolean' ? naReserva : null, onde === undefined ? null : enxuto(onde)]);
  }
  if (v !== null) await q('INSERT INTO bens_historico (bem_id, data, valor_c) VALUES ($1, $2, $3) ON CONFLICT (bem_id, data) DO UPDATE SET valor_c = $3', [bem.id, hoje, cent(v)]);
  return { ok: true };
}
async function apagarBem(id) { await q('DELETE FROM bens WHERE id = $1', [id]); return { ok: true }; }

// ─── Resumo do mês ────────────────────────────────────────

/** Tudo sobre o mês da fatura atual. */
async function getContextoCompleto() {
  const mes = mesAtual(), hoje = hojeISO();
  const { fim } = limitesDoMes(mes);
  const [dados, ajustes, planejadas, leituras, plano, bens, notas, daAnalise, daConta, comprados] = await Promise.all([
    carregar(mes), lerConfig('ajustes', {}),
    q("SELECT * FROM planejadas WHERE estado = 'aberta' AND mes >= $1 ORDER BY mes, id", [mes]),
    q('SELECT * FROM vr_saldos ORDER BY data, id'), lerConfig('plano:' + mes), patrimonio(mes), lerNotas(mes), lerConfig('analise', {}), lerConfig('contas', {}), lerConfig('comprados:' + mes, {}),
  ]);
  const metaPadrao = ajustes.meta || 0;
  const brutas = dados.transacoes(mes);
  const { itens: provisoes, linhas, totalAbatido } = P.aplicarProvisoes(brutas);
  const receita = dados.receita(mes), metaEconomia = dados.meta(mes, metaPadrao);
  const totalGasto = P.arred(P.soma(linhas, t => t.valor));
  const compras = planejadas.map(p => ({ id: p.id, descricao: p.descricao, valor: real(p.valor_c), mes: p.mes }));
  const planejado = P.soma(compras.filter(p => p.mes === mes), p => p.valor);

  const vr = P.folegoDoVR(ajustes.vr, {
    hoje, fimDoCiclo: fim,
    leituras: leituras.map(l => ({ data: l.data, valor: real(l.valor_c), criado: new Date(l.criado_em).getTime() })),
    compras: dados.vr.map(c => ({ data: c.data, valor: c.valor, criado: c.criado })),
  });
  const fechados = dados.meses.slice(0, -1).map(m => ({ mes: m, transacoes: dados.transacoes(m) }));
  const previsao = P.preverMes({
    mes, hoje, transacoes: brutas, anteriores: fechados.slice(-3), receita, meta: metaEconomia, planejado,
    extraVR: vr && vr.reducao ? vr.reducao.noCiclo : 0,
  });
  const semana = P.limiteDaSemana({ mes, hoje, transacoes: brutas, receita, meta: metaEconomia, planejado });
  const saidas = P.acharSaidas({ previsao, meta: metaEconomia, planejadas: compras.filter(p => p.mes === mes), metaPara: ajustes.metaPara });

  const ateAqui = P.ateAqui({ mes, hoje, transacoes: brutas, anterior: fechados[fechados.length - 1] });

  const epoca = P.mesmaEpoca({ mes, hoje, transacoes: brutas, anteriores: fechados.slice(-3) });
  // Com a média desenhada na linha do mês, comparar o total só com o mês passado diria outra coisa.
  const achados = [...P.notarMes(ateAqui).filter(a => !epoca.media || a.id !== 'ritmo-do-mes'), ...P.aprender(fechados.slice(-5))]
    .map(a => ({ ...a, chave: a.categoria ? `${a.id}:${a.categoria}` : a.id }));

  const historico = {}, categoriasHistorico = {};
  dados.meses.forEach(m => {
    const l = P.aplicarProvisoes(dados.transacoes(m)).linhas;
    const total = P.arred(P.soma(l, t => t.valor)), rec = dados.receita(m), nome = nomeCurto(m);
    if (!rec && !total) return;
    historico[nome] = { receita: rec, totalGasto: total, balanco: P.arred(rec - total) };
    Object.entries(porCategoria(l)).forEach(([c, v]) => { (categoriasHistorico[c] = categoriasHistorico[c] || {})[nome] = v; });
  });

  const secao = s => P.arred(P.soma(linhas.filter(t => t.secao === s), t => t.valor));
  const saldoRestante = P.arred(receita - metaEconomia - totalGasto - planejado);
  return {
    noBanco: true, mes, mesAtual: nomeCurto(mes), dataConsulta: new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
    receita, rendas: dados.rendas(mes).map(r => ({ nome: r.descricao, valor: r.valor })),
    totalGasto, metaEconomia, metaPara: ajustes.metaPara || null, saldoRestante, balanco: P.arred(receita - totalGasto), planejado: P.arred(planejado),
    despesasFixas: secao('fixos'), despesasEssenciais: P.arred(secao('assinaturas') + secao('parcelado')),
    despesasExtras: P.arred(secao('lancado') + secao('provisionados')),
    provisoes: { itens: provisoes.map(p => ({ ...p, ...P.faltaComprar(p, brutas, comprados) })), totalAbatido, descontadoNaPlanilha: totalAbatido },
    categorias: porCategoria(linhas), categoriasHistorico, historico,
    transacoes: linhas.filter(t => t.valor !== 0),
    previsao, semana, vr, saidas,
    epoca,
    plano: acompanharPlano(plano, brutas, hoje, fim, previsao), planejadas: compras,
    ateAqui, aprendizados: notas.desligado ? [] : achados.filter(a => !notas.ocultas.includes(a.chave)).slice(0, 5), notas, bens,
    analise: analisar({ hoje, transacoes: brutas, anteriores: fechados, vr, ...daAnalise }),
    contas: juntarContas({ hoje, mes, dados, bens, estado: daConta }),
    comprasVR: dados.vr.filter(c => c.mes === mes),
  };
}

/** Lançamentos de um mês "AAAA-MM", para comparar com o atual. */
async function transacoesDoMes(mes) {
  return (await carregar(mes)).transacoes(mes);
}

/** Um mês inteiro para a cópia na planilha: receita, meta, linhas (sem VR) e compras no VR. */
async function mesDoBanco(mes) {
  const [dados, ajustes] = await Promise.all([carregar(mes), lerConfig('ajustes', {})]);
  return { mes, receita: dados.receita(mes), rendas: dados.rendas(mes), meta: dados.meta(mes, ajustes.meta || 0), linhas: dados.transacoes(mes), vr: dados.vr.filter(c => c.mes === mes) };
}

// ─── Plano do mês ─────────────────────────────────────────

// Compara o que foi gasto desde que o plano começou com o teto de cada categoria.
function acompanharPlano(plano, transacoes, hoje, fim, previsao) {
  if (!plano) return null;
  const totalDias = Math.max(1, diasEntre(plano.desde, fim));
  const passados = Math.max(0, diasEntre(plano.desde, hoje));
  const cortes = (plano.cortes || []).map(c => {
    const gasto = P.arred(P.soma(transacoes.filter(t => P.doDiaADia(t) && t.data > plano.desde && P.categoriaDe(t) === c.categoria), t => t.valor));
    const esperado = c.teto * passados / totalDias;
    return { ...c, gasto, resta: P.arred(c.teto - gasto), estado: gasto > c.teto ? 'bad' : gasto > esperado * 1.1 + 20 ? 'warn' : 'ok' };
  });
  // Quanto sobra no fim se cada categoria do plano parar no teto dela.
  const alivio = P.soma(cortes, c => {
    const restante = (previsao.categorias.find(x => x.nome === c.categoria) || { restante: 0 }).restante;
    return Math.max(0, restante - Math.max(0, c.resta));
  });
  return { ...plano, cortes, passados, totalDias, sobra: P.arred(previsao.sobraProjetada + alivio) };
}

/** Aplica uma das saídas sugeridas. Guarda o que mudou para dar para desfazer. */
async function aplicarPlano(opcaoId) {
  const ctx = await getContextoCompleto();
  if (ctx.plano) return { ok: false, erro: 'Já existe um plano neste mês. Desfaça antes de escolher outro.' };
  const opcao = ctx.saidas.opcoes.find(o => o.id === opcaoId);
  if (!opcao) return { ok: false, erro: 'Essa saída não vale mais para o mês. Atualize a tela.' };
  const plano = { opcao: opcaoId, titulo: opcao.titulo, desde: hojeISO(), falta: ctx.saidas.falta, cobre: opcao.cobre };
  if (opcaoId === 'cortar') plano.cortes = opcao.cortes;
  if (opcaoId === 'adiar') {
    plano.compras = opcao.compras;
    for (const c of opcao.compras) await q('UPDATE planejadas SET mes = $2 WHERE id = $1', [c.id, somarMeses(ctx.mes, 1)]);
  }
  if (opcaoId === 'meta') {
    plano.metaAnterior = ctx.metaEconomia; plano.novaMeta = opcao.novaMeta;
    await q('INSERT INTO metas_mes (mes, valor_c) VALUES ($1, $2) ON CONFLICT (mes) DO UPDATE SET valor_c = $2', [ctx.mes, cent(opcao.novaMeta)]);
  }
  await gravarConfig('plano:' + ctx.mes, plano);
  return { ok: true };
}

async function desfazerPlano() {
  const mes = mesAtual(), plano = await lerConfig('plano:' + mes);
  if (!plano) return { ok: true };
  for (const c of plano.compras || []) await q("UPDATE planejadas SET mes = $2 WHERE id = $1 AND estado = 'aberta'", [c.id, mes]);
  if (plano.metaAnterior != null) await q('UPDATE metas_mes SET valor_c = $2 WHERE mes = $1', [mes, cent(plano.metaAnterior)]);
  await gravarConfig('plano:' + mes, null);
  return { ok: true };
}

// ─── Compras planejadas ───────────────────────────────────

async function criarPlanejada({ descricao, valor, mes }) {
  const d = String(descricao || '').replace(/\s+/g, ' ').trim().slice(0, 60), v = Number(valor);
  if (!d || !(v > 0)) return { ok: false, erro: 'Faltou o nome ou o valor.' };
  await q('INSERT INTO planejadas (descricao, valor_c, mes) VALUES ($1, $2, $3)', [d, cent(v), /^\d{4}-\d{2}$/.test(mes || '') && mes >= mesAtual() ? mes : mesAtual()]);
  return { ok: true };
}
async function mudarPlanejada(id, { acao }) {
  if (acao === 'feita') await q("UPDATE planejadas SET estado = 'feita' WHERE id = $1", [id]);
  else if (acao === 'adiar') {
    const [p] = await q('SELECT mes FROM planejadas WHERE id = $1', [id]);
    if (p) await q('UPDATE planejadas SET mes = $2 WHERE id = $1', [id, somarMeses(p.mes, 1)]);
  } else if (acao === 'apagar') await q('DELETE FROM planejadas WHERE id = $1', [id]);
  else return { ok: false, erro: 'Ação desconhecida.' };
  return { ok: true };
}

// ─── O que notei ──────────────────────────────────────────
// O que foi ocultado vale até o fim do mês: no seguinte os números já são outros.

async function lerNotas(mes) {
  const n = await lerConfig('notas', {});
  return { desligado: Boolean(n.desligado), ocultas: n.mes === mes ? n.ocultas : [] };
}
/** { ocultar: chave }, { mostrar: chave } ou { desligado: true | false }, que vale para a seção inteira. */
async function mudarNotas({ ocultar, mostrar, desligado }) {
  const mes = mesAtual(), n = await lerNotas(mes);
  if (typeof desligado === 'boolean') { n.desligado = desligado; if (!desligado) n.ocultas = []; }
  else if (typeof ocultar === 'string' && ocultar && ocultar.length <= 80) n.ocultas = [...new Set([...n.ocultas, ocultar])].slice(-50);
  else if (typeof mostrar === 'string') n.ocultas = n.ocultas.filter(c => c !== mostrar);
  else return { ok: false, erro: 'Pedido inválido.' };
  await gravarConfig('notas', { mes, ...n });
  return { ok: true };
}

// ─── Análise ──────────────────────────────────────────────

/** { ocultar: chave } tira uma sugestão da análise, { mostrar: chave } devolve uma e { tudo: true } devolve todas. */
// ─── Contas a pagar ───────────────────────────────────────

function juntarContas({ hoje, mes, dados, bens, estado }) {
  return contasAPagar({
    hoje, mes, pagas: estado.pagas, valores: estado.valores, cartoes: estado.cartoes, fixosDe: dados.fixosDe,
    // Fora da fatura fica o que se paga por fora; provisionado também, porque a compra dele já é outra linha.
    gastoNoCartao: m => (dados.meses.includes(m) ? P.arred(P.soma(dados.transacoes(m).filter(t => !t.avisar && t.secao !== 'provisionados'), t => t.valor)) : null),
    parcelas: bens.flatMap(b => [...(b.recentes || []), ...(b.proximos || [])].map(c => ({
      chave: `parcela:${b.id}:${c.data}:${c.nome}`, nome: `${b.nome}, ${/^parcela/i.test(c.nome) ? '' : 'parcela '}${c.nome.toLowerCase()}`, vence: c.data, valor: c.valor,
    }))),
  });
}
async function contasAgora() {
  const mes = mesAtual(), [dados, bens, estado] = await Promise.all([carregar(mes), patrimonio(mes), lerConfig('contas', {})]);
  return { estado: { pagas: {}, valores: {}, cartoes: [], ...estado }, contas: juntarContas({ hoje: hojeISO(), mes, dados, bens, estado }) };
}

/** Confirma um pagamento ou só corrige o valor. O que foi pago vira o valor do fixo naquele mês. */
async function pagarConta({ chave, valor, corrigir }) {
  const { estado, contas } = await contasAgora();
  const c = [...contas.avisos, ...contas.proximas].find(x => x.chave === chave);
  if (!c) return { ok: false, erro: 'Essa conta já foi paga ou não existe mais.' };
  const v = valor === '' || valor == null ? c.valor : Number(valor);
  if (v !== null && !(Number.isFinite(v) && v >= 0)) return { ok: false, erro: 'Valor inválido.' };
  const paga = { em: hojeISO(), valor: v };
  if (v !== null && v !== c.valor) {
    if (c.recorrenteId) {
      const [antes] = await q('SELECT valor_c FROM recorrentes_mes WHERE recorrente_id = $1 AND mes = $2', [c.recorrenteId, c.mes]);
      paga.antes = antes ? antes.valor_c : null;
      await q('INSERT INTO recorrentes_mes (recorrente_id, mes, valor_c) VALUES ($1, $2, $3) ON CONFLICT (recorrente_id, mes) DO UPDATE SET valor_c = $3', [c.recorrenteId, c.mes, cent(v)]);
    } else {
      paga.antes = chave in estado.valores ? estado.valores[chave] : null;
      estado.valores[chave] = v;
    }
  }
  if (!corrigir) estado.pagas[chave] = paga;
  await gravarConfig('contas', estado);
  return { ok: true };
}
async function desfazerConta({ chave }) {
  const { estado } = await contasAgora(), paga = estado.pagas[chave];
  if (!paga) return { ok: false, erro: 'Essa conta não está paga.' };
  if (paga.antes !== undefined) {
    const [, id, mes] = chave.split(':');
    if (!chave.startsWith('fixo:')) { if (paga.antes === null) delete estado.valores[chave]; else estado.valores[chave] = paga.antes; }
    else if (paga.antes === null) await q('DELETE FROM recorrentes_mes WHERE recorrente_id = $1 AND mes = $2', [id, mes]);
    else await q('UPDATE recorrentes_mes SET valor_c = $3 WHERE recorrente_id = $1 AND mes = $2', [id, mes, paga.antes]);
  }
  delete estado.pagas[chave];
  await gravarConfig('contas', estado);
  return { ok: true };
}
/** Cadastra, muda ou tira um cartão da lista de faturas. O principal só muda de nome: o dia dele é o do ciclo. */
async function salvarCartao({ id, nome, dia, tirar }) {
  const { estado } = await contasAgora(), limpo = String(nome || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const outros = estado.cartoes.filter(c => c.id !== id), antes = estado.cartoes.find(c => c.id === id), n = Number(dia);
  if (id && !antes && id !== PRINCIPAL.id) return { ok: false, erro: 'Cartão não encontrado.' };
  if (tirar) {
    if (id === PRINCIPAL.id) return { ok: false, erro: 'Esse é o cartão do mês e não sai da lista.' };
    estado.cartoes = outros;
  } else {
    if (!limpo) return { ok: false, erro: 'Faltou o nome.' };
    if (id !== PRINCIPAL.id && !(Number.isInteger(n) && n >= 1 && n <= 31)) return { ok: false, erro: 'O dia vai de 1 a 31.' };
    estado.cartoes = id === PRINCIPAL.id ? [{ id, nome: limpo }, ...outros]
      : antes ? estado.cartoes.map(c => (c === antes ? { ...c, nome: limpo, dia: n } : c))
        : [...estado.cartoes, { id: 'c' + Date.now().toString(36), nome: limpo, dia: n, desde: hojeISO() }];
  }
  await gravarConfig('contas', estado);
  return { ok: true };
}
// Mudar o valor "daqui para frente" troca o item por outro: o que já foi pago vai junto.
async function passarPagas(de, para, mes) {
  const estado = await lerConfig('contas', {});
  Object.entries(estado.pagas || {}).forEach(([chave, paga]) => {
    const [tipo, id, m] = chave.split(':');
    if (tipo === 'fixo' && Number(id) === de && m >= mes) { delete estado.pagas[chave]; estado.pagas[`fixo:${para}:${m}`] = { em: paga.em, valor: paga.valor }; }
  });
  await gravarConfig('contas', estado);
}

// Sugestões da análise: esconder, prometer ("vou fazer"), concluir e voltar atrás.
async function mudarAnalise({ ocultar, mostrar, tudo, fazer, desistir, feito, refazer, economia }) {
  const e = { ocultas: [], fazer: [], feitas: [], ...await lerConfig('analise', {}) }, sem = (l, chave) => l.filter(i => i.chave !== chave);
  if (tudo === true) e.ocultas = [];
  else if (typeof ocultar === 'string' && ocultar && ocultar.length <= 120) e.ocultas = [...new Set([...e.ocultas, ocultar])].slice(-100);
  else if (typeof mostrar === 'string') e.ocultas = e.ocultas.filter(c => c !== mostrar);
  else if (typeof fazer === 'string') {
    // Guarda a sugestão como está hoje: o mês que vem muda os números, a promessa não.
    const { analise } = await getContextoCompleto(), parte = ['cortar', 'tirar', 'trocar', 'atencao', 'habitos'].find(p => analise[p].some(i => i.chave === fazer));
    if (!parte) return { ok: false, erro: 'Essa sugestão não está mais na lista.' };
    e.fazer.push({ ...analise[parte].find(i => i.chave === fazer), parte, em: hojeISO() });
  } else if (typeof desistir === 'string') e.fazer = sem(e.fazer, desistir);
  else if (typeof feito === 'string') {
    const item = e.fazer.find(i => i.chave === feito);
    if (!item) return { ok: false, erro: 'Essa sugestão não está na sua lista.' };
    e.fazer = sem(e.fazer, feito);
    e.feitas = [...e.feitas, { ...item, feitaEm: hojeISO(), ...(Number.isFinite(economia) ? { economia: Math.max(0, economia) } : {}) }].slice(-60);
  } else if (typeof refazer === 'string') {
    const item = e.feitas.find(i => i.chave === refazer);
    if (!item) return { ok: false, erro: 'Item não encontrado.' };
    e.feitas = sem(e.feitas, refazer);
    // Assinatura cancelada não volta sozinha: ela só sai do registro.
    if (!item.recorrenteId) { const { feitaEm, ...antes } = item; e.fazer.push(antes); }
  } else return { ok: false, erro: 'Pedido inválido.' };
  await gravarConfig('analise', e);
  return { ok: true };
}
async function anotarCancelada(r) {
  const e = await lerConfig('analise', {});
  e.feitas = [...(e.feitas || []), { chave: 'cancelar:' + r.id, parte: 'tirar', recorrenteId: r.id, nome: r.descricao, titulo: r.descricao, economia: real(r.valor_c), feitaEm: hojeISO() }].slice(-60);
  await gravarConfig('analise', e);
}

// ─── VR ───────────────────────────────────────────────────

async function informarSaldoVR(valor) {
  const v = Number(valor);
  if (!Number.isFinite(v) || v < 0) return { ok: false, erro: 'Valor inválido.' };
  await q('INSERT INTO vr_saldos (data, valor_c) VALUES ($1, $2)', [hojeISO(), cent(v)]);
  return { ok: true };
}
/** Muda o valor e o dia do vale. "mes" com valorDoMes e dataDoMes mexe só no crédito daquele mês. */
async function mudarVR({ valor, dia, mes, valorDoMes, dataDoMes }) {
  const ajustes = await lerConfig('ajustes', {});
  const vr = { nome: 'Vale', excecoes: {}, ...(ajustes.vr || {}) };
  if (valor !== undefined) {
    if (!(Number(valor) >= 0)) return { ok: false, erro: 'Valor inválido.' };
    vr.valor = Number(valor);
  }
  if (dia !== undefined) {
    const d = dia === 'ultimo-util' ? dia : Number(dia);
    if (d !== dia && (!Number.isInteger(d) || d < 1 || d > 31)) return { ok: false, erro: 'O dia vai de 1 a 31.' };
    vr.dia = d; vr.diaConfirmado = true;
  }
  if (/^\d{4}-\d{2}$/.test(mes || '')) {
    const semExcecao = P.creditoDoMes({ ...vr, excecoes: {} }, mes);
    const v = valorDoMes == null || valorDoMes === '' ? semExcecao.valor : Number(valorDoMes);
    const data = dataDoMes || semExcecao.data;
    if (!(v >= 0)) return { ok: false, erro: 'Valor inválido.' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || data.slice(0, 7) !== mes) return { ok: false, erro: 'A data precisa ser do mesmo mês.' };
    vr.excecoes = { ...vr.excecoes };
    if (v === semExcecao.valor && data === semExcecao.data) delete vr.excecoes[mes];
    else vr.excecoes[mes] = { valor: v, data };
  }
  await gravarConfig('ajustes', { ...ajustes, vr });
  return { ok: true };
}

// ─── Fixos e renda ────────────────────────────────────────

async function listarRecorrentes(mes = mesAtual()) {
  const [linhas, ajustes, dados] = await Promise.all([
    q('SELECT * FROM recorrentes WHERE fim IS NULL OR fim >= $1 ORDER BY tipo, inicio, valor_c DESC', [mes]),
    q('SELECT * FROM recorrentes_mes WHERE mes = $1', [mes]), carregar(mes),
  ]);
  const noMes = new Map(dados.fixosDe(mes).map(t => [t.recorrenteId, t.valor]));
  const ajuste = new Map(ajustes.map(a => [a.recorrente_id, a.valor_c]));
  return linhas.map(r => ({
    id: r.id, tipo: r.tipo, descricao: r.descricao, valor: real(r.valor_c), categoria: r.categoria, inicio: r.inicio, fim: r.fim,
    parcela: r.inicio <= mes ? parcelaNoMes(r, mes) : null, parcelas: r.parcelas,
    valorNoMes: ajuste.has(r.id) ? real(ajuste.get(r.id)) : r.media && noMes.has(r.id) ? noMes.get(r.id) : null, futuro: r.inicio > mes,
    dia: r.dia, cobrado: r.dia ? diaNoCiclo(r.dia, r.inicio > mes ? r.inicio : mes) : null, cancelar: r.cancelar,
    ...(r.tipo === 'provisionados' ? { media: r.media, soNesteMes: ajuste.has(r.id), pelaMedia: dados.media(r) } : {}),
    avisar: !r.avisar ? 'fatura' : r.avisar === SEM_AVISO ? 'sem' : 'aviso',
  }));
}

const TIPOS = ['fixos', 'assinaturas', 'provisionados', 'parcelado', 'renda'];

/**
 * Cria ou muda um fixo. Mudar "daqui para frente" encerra o antigo no mês passado e abre
 * outro, para os meses já fechados não mudarem. escopo "mes" vale só para um mês: o atual ou o
 * que vier em "mes", inclusive um já fechado (corrigir a receita de um mês passado, por exemplo).
 */
// Como o item é pago: 'aviso' (na mão, com lembrete), 'sem' (por fora, sem lembrete) ou 'fatura' (cai no cartão).
const comoAvisar = como => (como === 'aviso' ? hojeISO() : como === SEM_AVISO ? SEM_AVISO : null);
async function salvarRecorrente({ id, tipo, descricao, valor, categoria, inicio, fim, dia, avisar, media, escopo, mes: mesPedido, parcelas, parcelaAtual }) {
  const mes = mesAtual(), v = Number(valor);
  if (!Number.isFinite(v) || v < 0) return { ok: false, erro: 'Valor inválido.' };
  const nome = String(descricao || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const ultimo = fim === '' || fim == null ? null : fim;
  const primeiro = /^\d{4}-(0[1-9]|1[0-2])$/.test(inicio || '') && inicio > mes ? inicio : mes;
  if (ultimo && (!/^\d{4}-\d{2}$/.test(ultimo) || ultimo < primeiro)) return { ok: false, erro: 'O último mês precisa ser deste mês em diante.' };
  const noDia = dia === '' || dia == null ? null : Number(dia);
  if (noDia !== null && (!Number.isInteger(noDia) || noDia < 1 || noDia > 31)) return { ok: false, erro: 'O dia vai de 1 a 31.' };
  const cat = String(categoria || '').trim();
  if (cat && !(await q('SELECT 1 FROM categorias WHERE nome = $1', [cat])).length) return { ok: false, erro: 'Categoria não encontrada.' };

  if (id) {
    const [r] = await q('SELECT * FROM recorrentes WHERE id = $1', [id]);
    if (!r) return { ok: false, erro: 'Item não encontrado.' };
    // O aviso vale de hoje em diante: ligar depois do vencimento não cobra o mês que já passou.
    if (avisar !== undefined) r.avisar = avisar === 'aviso' && r.avisar && r.avisar !== SEM_AVISO && r.dia ? r.avisar : comoAvisar(avisar);
    if (dia !== undefined) r.dia = noDia;
    await q('UPDATE recorrentes SET dia = $2, avisar = $3 WHERE id = $1', [id, r.dia, r.avisar]);
    // Parcelado: o fim vem do número de parcelas, não do formulário.
    const novoFim = r.parcelas ? r.fim : fim === undefined ? r.fim : ultimo;
    // Pela média o valor não se digita. Um valor só para este mês continua valendo por cima dela.
    if (r.tipo === 'provisionados' && (media === undefined ? r.media && escopo !== 'mes' : media === true)) {
      if (!(cat || r.categoria)) return { ok: false, erro: 'Escolha a categoria: a média é dela.' };
      await q('UPDATE recorrentes SET descricao = $2, categoria = $3, fim = $4, media = true WHERE id = $1', [id, nome || r.descricao, cat || r.categoria, novoFim]);
      await q('DELETE FROM recorrentes_mes WHERE recorrente_id = $1 AND mes >= $2', [id, mes]);
      return { ok: true };
    }
    if (escopo === 'mes') {
      const alvo = mesPedido || mes;
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(alvo) || !valeNoMes(r, alvo)) return { ok: false, erro: 'Esse item não vale nesse mês.' };
      await q('INSERT INTO recorrentes_mes (recorrente_id, mes, valor_c) VALUES ($1, $2, $3) ON CONFLICT (recorrente_id, mes) DO UPDATE SET valor_c = $3', [id, alvo, cent(v)]);
      return { ok: true };
    }
    if (r.media) await q('UPDATE recorrentes SET media = false WHERE id = $1', [id]);
    if (r.inicio < mes && cent(v) !== r.valor_c) {
      await q('UPDATE recorrentes SET fim = $2 WHERE id = $1', [id, somarMeses(mes, -1)]);
      const [novo] = await q(`INSERT INTO recorrentes (tipo, descricao, valor_c, categoria, inicio, fim, parcela_inicial, parcelas, dia, cancelar, avisar) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [r.tipo, nome || r.descricao, cent(v), cat || r.categoria, mes, novoFim, parcelaNoMes(r, mes), r.parcelas, r.dia, r.cancelar, r.avisar]);
      if (r.avisar) await passarPagas(r.id, novo.id, mes);
    } else {
      await q('UPDATE recorrentes SET descricao = $2, valor_c = $3, categoria = $4, fim = $5 WHERE id = $1', [id, nome || r.descricao, cent(v), cat || r.categoria, novoFim]);
      await q('DELETE FROM recorrentes_mes WHERE recorrente_id = $1 AND mes = $2', [id, mes]);
    }
    if (nome && nome !== r.descricao && r.parcelas) { // o carro e a casa acham as parcelas pelo nome
      await q('UPDATE recorrentes SET descricao = $2 WHERE descricao = $1 AND parcelas = $3', [r.descricao, nome, r.parcelas]);
      await q('UPDATE bens SET parcela_de = $2 WHERE parcela_de = $1', [r.descricao, nome]);
    }
    return { ok: true };
  }

  if (!nome || !TIPOS.includes(tipo)) return { ok: false, erro: 'Faltou o nome.' };
  const total = Number(parcelas) || null, atual = Number(parcelaAtual) || 1;
  if (tipo === 'parcelado' && (!Number.isInteger(total) || total < 1 || total > 420 || atual > total)) return { ok: false, erro: 'Confira o número de parcelas.' };
  const n = tipo === 'parcelado' ? total : null;
  await q('INSERT INTO recorrentes (tipo, descricao, valor_c, categoria, inicio, fim, parcela_inicial, parcelas, dia, avisar) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
    [tipo, nome, cent(v), cat, n ? mes : primeiro, n ? somarMeses(mes, n - atual) : ultimo, n ? atual : null, n, noDia, comoAvisar(avisar)]);
  return { ok: true };
}

/** Marca uma assinatura que eles querem cancelar. Só um lembrete: ela segue na conta até ser encerrada. */
async function marcarCancelar(id, cancelar) {
  const r = await q("UPDATE recorrentes SET cancelar = $2 WHERE id = $1 AND tipo = 'assinaturas' RETURNING id", [id, Boolean(cancelar)]);
  return r.length ? { ok: true } : { ok: false, erro: 'Item não encontrado.' };
}

/** "Já comprei": o item sai do que falta comprar neste mês. O total da categoria não muda, porque quem desconta é a compra. */
async function marcarComprado(id, comprado) {
  if (!(await q("SELECT 1 FROM recorrentes WHERE id = $1 AND tipo = 'provisionados'", [id])).length) return { ok: false, erro: 'Item não encontrado.' };
  const chave = 'comprados:' + mesAtual();
  await gravarConfig(chave, { ...await lerConfig(chave, {}), [id]: Boolean(comprado) });
  return { ok: true };
}

// Encerra no mês passado: os meses fechados continuam como estavam. Se a cobrança deste mês já
// caiu, ela fica na conta e o item só sai no mês que vem.
async function encerrarRecorrente(id) {
  const mes = mesAtual();
  const [r] = await q('SELECT * FROM recorrentes WHERE id = $1', [id]);
  if (!r) return { ok: false, erro: 'Item não encontrado.' };
  if (r.cancelar) await anotarCancelada(r);
  if (r.dia && r.inicio <= mes && diaNoCiclo(r.dia, mes) <= hojeISO()) {
    await q('UPDATE recorrentes SET fim = $2, cancelar = false WHERE id = $1', [id, mes]);
    return { ok: true, ultimoMes: mes };
  }
  if (r.inicio >= mes) await q('DELETE FROM recorrentes WHERE id = $1', [id]);
  else await q('UPDATE recorrentes SET fim = $2 WHERE id = $1', [id, somarMeses(mes, -1)]);
  return { ok: true };
}

// ─── Limites por categoria ────────────────────────────────

async function getMetas() {
  return Object.fromEntries((await q('SELECT * FROM limites')).map(l => [l.categoria, l.valor]));
}
async function setMeta(categoria, valor) {
  if (!(valor > 0)) return deleteMeta(categoria);
  await q('INSERT INTO limites (categoria, valor) VALUES ($1, $2) ON CONFLICT (categoria) DO UPDATE SET valor = $2', [categoria, Math.round(valor)]);
  return getMetas();
}
async function deleteMeta(categoria) {
  await q('DELETE FROM limites WHERE categoria = $1', [categoria]);
  return getMetas();
}

// ─── Sinal de vida da Carteira ────────────────────────────
// Guarda quando cada iPhone chamou o app pela última vez, para saber se a automação parou.
async function anotarCarteira(quem, ok) {
  const nome = ['Pablo', 'Mariana'].find(n => n.toLowerCase() === String(quem || '').trim().toLowerCase());
  if (!nome) return;
  const c = await lerConfig('carteira', {});
  c[nome] = { ...(c[nome] || {}), [ok ? 'ultima' : 'recusada']: new Date().toISOString() };
  await gravarConfig('carteira', c);
}
async function estadoCarteira() {
  const [c, ultimas] = await Promise.all([
    lerConfig('carteira', {}), q("SELECT quem, MAX(data) AS data FROM gastos WHERE origem = 'carteira' AND apagado_em IS NULL GROUP BY quem"),
  ]);
  return ['Pablo', 'Mariana'].map(nome => ({ nome, ...(c[nome] || {}), ultimaCompra: (ultimas.find(u => u.quem === nome) || {}).data || null }));
}

module.exports = {
  getContextoCompleto, transacoesDoMes, mesDoBanco, patrimonio, salvarBem, guardarPara, apagarBem,
  aplicarPlano, desfazerPlano, criarPlanejada, mudarPlanejada, informarSaldoVR, mudarVR, mudarNotas, mudarAnalise, pagarConta, desfazerConta, salvarCartao,
  listarRecorrentes, salvarRecorrente, encerrarRecorrente, marcarCancelar, marcarComprado, getMetas, setMeta, deleteMeta, anotarCarteira, estadoCarteira,
};
