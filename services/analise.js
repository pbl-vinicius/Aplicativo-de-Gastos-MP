/**
 * services/analise.js
 * Onde dá para economizar: o que cortar no dia a dia, as assinaturas para tirar ou trocar, o que
 * pede atenção e o que fazer de outro jeito. Refeita a cada abertura do app, com base no último mês
 * fechado, porque o mês em curso ainda não mostra o tamanho do hábito. Só funções puras.
 */

const { PARCELA, doDiaADia, categoriaDe, nomeDoMes, arred, soma, fmt0 } = require('./previsao');
const { olharAssinaturas, PRECOS_DE, logoDe, brl } = require('./trocas');

const vezes = n => (n === 1 ? '1 vez' : `${n} vezes`);
const dia = iso => `${Number(iso.slice(8))} de ${nomeDoMes(iso.slice(0, 7))}`;

// Onde cortar não é uma escolha simples, ou o gasto é de época.
const NAO_CORTAR = /rem[eé]dio|m[eé]dic|sa[uú]de|moradia|servi[cç]os b|assinatura|presente|ajuda|estudo|imposto|sem categoria/i;
const ESTACIONAR = /estac|allpark|global ?park|parking|zona azul|barra ?square/i;
const MERCADO = /mercad(?!o ?(livre|pago))|guanabara|zona sul|hortifruti|sacol[aã]o/i;
const ONLINE = /mercado ?livre|shop+ee|tik ?tok|amazon|\btemu\b|ali ?express|\bshein\b|magal/i;
const ENCARGO = /encargo|juros|multa|rotativo|atraso/i;

/**
 * transacoes: as linhas do mês, com fixos e assinaturas; anteriores: [{ mes, transacoes }] fechados, do mais antigo ao mais novo.
 * Devolve listas de { chave, titulo, sub, detalhe, economia ou valor }. Só "cortar", "tirar" e "trocar" entram no
 * total: cada real aparece em um lugar só.
 *
 * fazer: sugestões que a pessoa disse que vai seguir, como estavam no dia. Saem das listas e vão para "fazer", junto
 * com as assinaturas marcadas para cancelar. feitas: as que ela já concluiu, que não voltam a ser sugeridas.
 */
function analisar({ hoje, transacoes, anteriores = [], vr = null, ocultas = [], fazer = [], feitas = [] }) {
  const recentes = anteriores.slice(-3), ultimo = recentes[recentes.length - 1];
  const fixas = transacoes.filter(t => ['fixos', 'assinaturas'].includes(t.secao) && t.valor > 0);
  // A que já foi cancelada pode ainda ter a última cobrança neste mês, e a marcada para cancelar já está decidida.
  const cancelando = fixas.filter(t => t.secao === 'assinaturas' && t.cancelar);
  const assinaturas = fixas.filter(t => t.secao === 'assinaturas' && !t.cancelar && !t.acaba).map(t => ({ id: t.recorrenteId, nome: t.nome || t.descricao, valor: t.valor }));
  const { trocar, tirar, reajustes } = olharAssinaturas(assinaturas);
  const cortar = [], atencao = [], habitos = [];
  if (ultimo) {
    const em = 'em ' + nomeDoMes(ultimo.mes);
    const doMes = m => m.transacoes.filter(t => doDiaADia(t) && !t.evento && t.valor > 0);
    const compras = doMes(ultimo), comidaFora = compras.filter(t => /^comida/i.test(categoriaDe(t)));
    const olhar = (lista, minimo) => (lista.length >= minimo ? { n: lista.length, v: soma(lista, t => t.valor) } : null);

    // ── Dá para cortar ──
    const vagas = olhar(compras.filter(t => ESTACIONAR.test(t.descricao)), 5);
    if (vagas && vagas.v >= 80) cortar.push({ chave: 'cortar:estacionamento', icone: 'car-profile', titulo: 'Estacionamento', sub: `${vezes(vagas.n)} ${em}, ${fmt0(vagas.v)}`, economia: arred(vagas.v / 2), teto: arred(vagas.v / 2), detalhe: `Foram ${vezes(vagas.n)} ${em}, perto de ${fmt0(vagas.v / vagas.n)} em cada uma. A conta aqui é cortar metade: juntar as idas ao shopping num dia só ou ir de aplicativo quando for rápido.` });
    // Nos meses que vieram da planilha há compras sem data no meio dos fixos. Sem elas a média ficaria baixa demais.
    const chamar = t => String(t.nome || t.descricao).toLowerCase(), mesesDe = {};
    anteriores.forEach(m => new Set(m.transacoes.filter(t => t.secao !== 'lancado').map(chamar)).forEach(n => { mesesDe[n] = (mesesDe[n] || 0) + 1; }));
    transacoes.filter(t => t.secao !== 'lancado').forEach(t => { mesesDe[chamar(t)] = 2; });
    const semData = m => m.transacoes.filter(t => t.secao === 'fixos' && !t.data && !t.evento && t.valor > 0 && mesesDe[chamar(t)] < 2 && !PARCELA.test(t.descricao));
    const porCategoria = m => [...doMes(m), ...semData(m)].filter(t => !ESTACIONAR.test(t.descricao)).reduce((o, t) => { const c = categoriaDe(t); o[c] = (o[c] || 0) + t.valor; return o; }, {});
    const meses = recentes.map(porCategoria), agora = meses[meses.length - 1];
    if (meses.length >= 2) Object.entries(agora).filter(([c]) => !NAO_CORTAR.test(c)).forEach(([c, v]) => {
      const media = soma(meses, m => m[c] || 0) / meses.length;
      if (v - media < 60 || v < media * 1.15) return;
      const nome = c.replace(/ \(.*\)$/, '');
      cortar.push({ chave: 'cortar:' + c, categoria: c, titulo: nome, media: arred(media), teto: arred(media), sub: `${fmt0(v)} ${em}, média de ${fmt0(media)}`, economia: arred(v - media), detalhe: `${nome} levou ${fmt0(v)} ${em}. A média dos últimos ${meses.length} meses é ${fmt0(media)}. Voltar para a média já economiza ${fmt0(v - media)}. Viagem e festa ficaram fora da conta.` });
    });

    // ── Onde ter atenção ──
    const encargos = ultimo.transacoes.filter(t => t.secao === 'lancado' && t.valor > 0 && ENCARGO.test(t.descricao)), pago = soma(encargos, t => t.valor);
    if (pago >= 10) {
      atencao.push({ chave: 'atencao:encargos:' + ultimo.mes, icone: 'receipt', titulo: 'Fatura paga com atraso', sub: `juros e multa ${em}`, valor: arred(pago), detalhe: `Foram ${fmt0(pago)} de encargos ${em}, dinheiro que não comprou nada. Com a fatura em débito automático isso não se repete.` });
      habitos.push({ chave: 'habito:fatura', icone: 'calendar-blank', titulo: 'Fatura em débito automático', sub: `em vez de pagar na mão: o atraso custou ${fmt0(pago)} ${em}` });
    }
    const soltas = {};
    ultimo.transacoes.filter(t => t.secao === 'lancado' && t.valor > 0 && /^assinatura/i.test(t.categoria || '')).forEach(t => {
      const quem = logoDe(t.descricao) || t.descricao.toLowerCase(), par = assinaturas.filter(a => (logoDe(a.nome) || a.nome.toLowerCase()) === quem);
      if (par.some(a => Math.abs(a.valor - t.valor) <= Math.max(a.valor, t.valor) * 0.3)) return;
      const s = soltas[quem] = soltas[quem] || { nome: par.length ? par[0].nome : t.descricao, naLista: par.length > 0, v: 0, n: 0 };
      s.v += t.valor; s.n++;
    });
    Object.entries(soltas).filter(([, s]) => s.v >= 15).forEach(([quem, s]) => atencao.push({
      chave: `atencao:fora:${quem}:${ultimo.mes}`, nome: s.nome, titulo: s.naLista ? `${s.nome}, cobrança extra` : `${s.nome} fora da lista`, sub: s.naLista ? `além da assinatura, ${em}` : `cobrado ${em}`, valor: arred(s.v),
      detalhe: s.naLista ? `Além da assinatura da lista, ${s.n === 1 ? 'veio mais uma cobrança' : `vieram mais ${s.n} cobranças`} ${em}, ${fmt0(s.v)} no total. Se for uso extra ou um plano maior que vai continuar, coloque na lista para o mês já contar com isso.`
        : `Essa cobrança apareceu ${em} e não está na lista de assinaturas. Se continua, coloque na lista. Se não usam, é uma a cancelar.`,
    }));
    const base = recentes[0];
    if (recentes.length >= 2) fixas.forEach(t => {
      const nome = t.nome || t.descricao, antes = base.transacoes.find(x => x.secao === t.secao && (x.nome || x.descricao).toLowerCase() === nome.toLowerCase());
      if (!antes || antes.valor <= 0 || t.valor - antes.valor < 20 || t.valor < antes.valor * 1.08) return;
      atencao.push({ chave: `atencao:subiu:${nome.toLowerCase()}`, nome, categoria: t.categoria, titulo: `${nome} subiu`, sub: `de ${fmt0(antes.valor)} para ${fmt0(t.valor)} desde ${nomeDoMes(base.mes)}`, valor: arred(t.valor - antes.valor), detalhe: `Era ${fmt0(antes.valor)} em ${nomeDoMes(base.mes)} e agora está em ${fmt0(t.valor)}. Em um ano, são ${fmt0((t.valor - antes.valor) * 12)} a mais.` });
    });

    // ── Faça diferente ──
    const lanches = olhar(comidaFora.filter(t => t.valor <= 40), 8), idas = olhar(compras.filter(t => MERCADO.test(t.descricao) || /^mercado/i.test(categoriaDe(t))), 8);
    const online = olhar(compras.filter(t => ONLINE.test(t.descricao)), 4), farmacia = olhar(compras.filter(t => /^rem[eé]dio/i.test(categoriaDe(t))), 6);
    if (lanches) habitos.push({ chave: 'habito:lanche', icone: 'fork-knife', titulo: 'Leve o lanche e a água de casa', sub: `em vez de comprar na rua: ${vezes(lanches.n)} ${em}, ${fmt0(lanches.v)}` });
    if (idas) habitos.push({ chave: 'habito:mercado', icone: 'shopping-cart-simple', titulo: 'Uma compra grande por semana', sub: `em vez de ir aos poucos: ${vezes(idas.n)} ao mercado ${em}, ${fmt0(idas.v)}` });
    if (online) habitos.push({ chave: 'habito:online', icone: 'tote-simple', titulo: 'Três dias no carrinho antes de comprar', sub: `em vez de fechar na hora: ${online.n} compras online ${em}, ${fmt0(online.v)}` });
    if (farmacia) habitos.push({ chave: 'habito:farmacia', icone: 'pill', titulo: 'Remédio de uso contínuo de uma vez', sub: `em vez de aos poucos: ${vezes(farmacia.n)} na farmácia ${em}, ${fmt0(farmacia.v)}. Peça o desconto do laboratório` });
  }
  if (vr && vr.reducao && vr.reducao.em >= hoje) atencao.push({ chave: 'atencao:vale:' + vr.reducao.em, icone: 'ticket', titulo: 'O vale vem menor', sub: `cai em ${dia(vr.reducao.em)}, com ${fmt0(vr.reducao.credito)}`, valor: arred(vr.reducao.valor), detalhe: `O próximo crédito é de ${fmt0(vr.reducao.credito)}, ${fmt0(vr.reducao.valor)} a menos que o normal. O que passar disso em mercado e comida sai do cartão.` });
  if (vr && vr.proximoValor > 0) habitos.push({ chave: 'habito:vale', icone: 'ticket', titulo: `Vale dividido: ${fmt0(vr.proximoValor * 7 / 30)} por semana`, sub: 'em vez de usar até acabar e passar o resto no cartão' });
  reajustes.forEach(r => atencao.push({
    chave: `atencao:reajuste:${r.chave}`, nome: r.nome, titulo: r.em > hoje ? `${r.nome} vai subir` : `${r.nome} está com o valor antigo`, sub: r.em > hoje ? `para ${brl(r.novo)} a partir de ${dia(r.em)}` : `na lista ${brl(r.atual)}, hoje custa ${brl(r.novo)}`, valor: arred((r.novo - r.atual) * r.quantas),
    detalhe: r.detalhe,
  }));

  const partes = { cortar, tirar, atencao, trocar, habitos }, vivas = {};
  Object.entries(partes).forEach(([parte, l]) => l.forEach(i => { vivas[i.chave] = { ...i, parte }; }));
  // O corte prometido fica com o alvo do dia em que foi marcado, e o gasto do mês mostra como está indo.
  const gastoDe = i => arred(soma(transacoes.filter(t => doDiaADia(t) && !t.evento && t.valor > 0 && (i.categoria ? categoriaDe(t) === i.categoria && !ESTACIONAR.test(t.descricao) : ESTACIONAR.test(t.descricao))), t => t.valor));
  const lista = [
    ...cancelando.map(t => ({ chave: 'cancelar:' + t.recorrenteId, parte: 'tirar', recorrenteId: t.recorrenteId, nome: t.nome || t.descricao, titulo: t.nome || t.descricao, sub: 'cancelar no site ou no app deles', economia: t.valor })),
    ...fazer.map(f => (f.parte === 'cortar' ? { ...f, gasto: gastoDe(f) } : { ...f, ...vivas[f.chave] })),
  ];

  let escondidas = 0;
  const decididas = new Set([...fazer, ...feitas].map(i => i.chave));
  const visiveis = l => l.filter(i => decididas.has(i.chave) || !ocultas.includes(i.chave) || !++escondidas), maior = campo => (a, b) => b[campo] - a[campo];
  const r = { cortar: visiveis(cortar).sort(maior('economia')).slice(0, 5), tirar: visiveis(tirar).sort(maior('economia')), atencao: visiveis(atencao).sort(maior('valor')).slice(0, 6), trocar: visiveis(trocar).sort(maior('economia')), habitos: visiveis(habitos) };
  // Só depois de limitar o tamanho: marcar uma não pode puxar outra para o lugar e aumentar o total.
  Object.keys(r).forEach(k => { r[k] = r[k].filter(i => !decididas.has(i.chave)); });
  const total = arred(soma([...r.cortar, ...r.tirar, ...r.trocar, ...lista], i => i.economia || 0));
  return { ...r, fazer: lista, feitas, total, base: ultimo ? ultimo.mes : null, precosDe: PRECOS_DE, ocultas: escondidas };
}

module.exports = { analisar };
