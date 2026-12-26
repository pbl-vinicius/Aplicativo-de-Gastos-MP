/**
 * services/importar.js
 * Traz a planilha de 2026 para o banco, uma vez só, na primeira vez que o app sobe com
 * DATABASE_URL. A planilha não é alterada.
 *
 * O que não está na planilha (renda do ano novo, VR, reserva, casa) vem da variável
 * SEMENTE_2027, em JSON, para nenhum dado pessoal ficar no código. Formato em montarImportacao.
 */

const { q, lerConfig, gravarConfig, cent } = require('./db');
const { MESES, somarMeses } = require('./ciclo');
const { extrairCategorias } = require('./inbox');
const { secaoDoTitulo } = require('./provisoes');

const PARCELA = /^(.*?)\s*\(?(\d{1,2})\s*\/\s*(\d{1,2})\)?\s*$/;
const REPETICOES_DEMAIS = 5; // o mesmo gasto mais vezes que isso no mesmo dia é defeito do script antigo

function numero(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let s = String(v == null ? '' : v).replace(/R\$|\s|\u00a0/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// Data como a API entrega: número de série do Google, "2026-11-25" ou "25/11[/2026]".
function lerData(v, bloco, ano) {
  if (typeof v === 'number' && v > 40000 && v < 60000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
  const s = String(v == null ? '' : v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return m[0];
  m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(s);
  if (!m) return null;
  const mes = Number(m[2]);
  const a = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : bloco === 0 && mes >= 11 ? ano - 1 : ano;
  const d = `${a}-${String(mes).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return Number.isNaN(Date.parse(d)) ? null : d;
}

/**
 * Transforma a planilha em linhas do banco. Função pura.
 *   extrato, dashboard, limites: matrizes de valores das abas (com a linha de título)
 *   semente: {
 *     meta, metaPara: { nome, valor }, pular: ["Natal"],
 *     rendas: [{ descricao, valor, fim }], vr: { valor, dia, excecoes },
 *     bens: [{ tipo, nome, valor, alvo, parcelaDe, atualizadoEm, extra: { total, chaves, cronograma } }],
 *     eventos: [{ nome, de, ate, incluir: ["Loja"], exceto: ["Outra"], itens: [["2026-12-08", "Loja"]] }]
 *   }
 */
function montarImportacao({ extrato, dashboard, limites = [] }, semente = {}, ano = 2026) {
  const novo = `${ano + 1}-01`;
  const gastos = [], recorrentes = [];
  const pular = new Set((semente.pular || []).map(s => s.toLowerCase()));
  const categorias = extrairCategorias(dashboard.map(r => r && r[0]));
  const categoria = v => { const c = String(v == null ? '' : v).trim(); return categorias.includes(c) ? c : ''; };
  const colunas = ((extrato[1] || []).map((v, i) => (String(v || '').trim().toLowerCase() === 'data da despesa' ? i : -1))).filter(i => i >= 0);

  colunas.forEach((col, bloco) => {
    let secao = 'fixos';
    const vistos = new Map(), linhas = [];
    extrato.slice(2).forEach((r, i) => {
      if (!r) return;
      const titulo = secaoDoTitulo(r[col]) || secaoDoTitulo(r[col + 1]);
      if (titulo) { secao = titulo; return; }
      const descricao = String(r[col + 1] == null ? '' : r[col + 1]).replace(/\s+/g, ' ').trim();
      const valor = numero(r[col + 2]);
      if (!descricao || !valor) return;
      linhas.push({ linha: i + 3, data: lerData(r[col], bloco, ano), descricao, valor, categoria: categoria(r[col + 4]), secao });
    });
    const chave = l => `${l.data}|${l.descricao}|${l.valor}`;
    linhas.forEach(l => vistos.set(chave(l), (vistos.get(chave(l)) || 0) + 1));
    const jaEntrou = new Set();
    linhas.forEach(l => {
      if (l.data && vistos.get(chave(l)) > REPETICOES_DEMAIS) {
        if (jaEntrou.has(chave(l))) return;
        jaEntrou.add(chave(l));
      }
      // Os blocos de Jan a Mar já receberam as parcelas do ano novo.
      const doAnoNovo = l.data && l.data >= `${ano}-12-20` && bloco < 11;
      const mes = `${doAnoNovo ? ano + 1 : ano}-${String(bloco + 1).padStart(2, '0')}`;
      gastos.push({
        ref: `planilha-${MESES[bloco]}-${l.linha}`, mes, data: l.data, descricao: l.descricao, valor: l.valor, categoria: l.categoria,
        // Fixos e provisões de 2026 entram como estavam, sem descontar de novo as provisões.
        secao: l.data ? 'lancado' : 'fixos', origem: doAnoNovo ? 'planilha' : 'importado',
      });
      // As linhas sem data de dezembro são o molde do ano novo.
      if (bloco !== 11 || l.data || l.valor < 0 || pular.has(l.descricao.toLowerCase())) return;
      const p = PARCELA.exec(l.descricao);
      if (p && Number(p[2]) >= Number(p[3])) return; // terminou em dezembro
      const n = p ? Number(p[2]) + 1 : null, total = p ? Number(p[3]) : null;
      recorrentes.push({
        ref: `planilha-dez-${l.linha}`, tipo: ['assinaturas', 'provisionados', 'parcelado'].includes(l.secao) ? l.secao : 'fixos',
        descricao: p ? p[1].trim() : l.descricao, valor: l.valor, categoria: l.categoria, inicio: novo,
        fim: p ? somarMeses(novo, total - n) : null, parcelaInicial: n, parcelas: total,
      });
    });
  });

  // Parcelas com data em dezembro que ainda não tinham sido lançadas nos meses seguintes.
  const seguinte = new Set(gastos.filter(g => g.mes > `${ano}-12`).map(g => { const p = PARCELA.exec(g.descricao); return p ? `${p[1].trim().toLowerCase()}|${p[3]}` : ''; }));
  gastos.filter(g => g.mes === `${ano}-12` && g.data).forEach(g => {
    const p = PARCELA.exec(g.descricao);
    if (!p || Number(p[2]) >= Number(p[3]) || seguinte.has(`${p[1].trim().toLowerCase()}|${p[3]}`)) return;
    for (let n = Number(p[2]) + 1; n <= Number(p[3]); n += 1) {
      const k = n - Number(p[2]);
      gastos.push({ ...g, ref: `${g.ref}#${n}`, mes: somarMeses(g.mes, k), data: `${somarMeses(g.data.slice(0, 7), k)}-${g.data.slice(8) > '28' ? '28' : g.data.slice(8)}`, descricao: `${p[1].trim()} ${n}/${p[3]}`, origem: 'planilha' });
    }
  });

  // Renda e metas mês a mês, das linhas do Dashboard.
  const cabecalho = (dashboard[0] || []).map(v => String(v || '').trim());
  const linhaDe = nome => dashboard.find(r => r && String(r[0] || '').trim().toLowerCase() === nome) || [];
  const metas = [];
  MESES.forEach((m, i) => {
    const c = cabecalho.indexOf(m), mes = `${ano}-${String(i + 1).padStart(2, '0')}`;
    if (c < 1) return;
    const receita = numero(linhaDe('receita')[c]), meta = numero(linhaDe('quanto queremos economizar')[c]);
    if (receita > 0) recorrentes.push({ ref: `planilha-renda-${m}`, tipo: 'renda', descricao: 'Receita', valor: receita, categoria: '', inicio: mes, fim: mes });
    if (meta !== null) metas.push({ mes, valor: meta });
  });
  (semente.rendas || []).forEach((r, i) => recorrentes.push({ ref: `semente-renda-${i}`, tipo: 'renda', descricao: r.descricao, valor: r.valor, categoria: '', inicio: r.inicio || novo, fim: r.fim || null }));

  // Viagens e festas que o casal já separou.
  (semente.eventos || []).forEach(e => {
    const nomes = lista => (lista || []).map(s => s.toLowerCase());
    const incluir = nomes(e.incluir), exceto = nomes(e.exceto), itens = (e.itens || []).map(([d, n]) => `${d}|${n.toLowerCase()}`);
    gastos.filter(g => g.data).forEach(g => {
      const d = g.descricao.toLowerCase();
      const noPeriodo = e.de && g.data >= e.de && g.data <= e.ate && !exceto.some(x => d.includes(x));
      if (noPeriodo || (g.mes === e.mes && incluir.includes(d)) || itens.includes(`${g.data}|${d}`)) g.evento = e.nome;
    });
  });

  return {
    gastos, recorrentes, metas, categorias,
    limites: limites.map(r => ({ categoria: String((r && r[0]) || '').trim(), valor: numero(r && r[1]) })).filter(l => categorias.includes(l.categoria) && l.valor > 0),
    bens: semente.bens || [],
    ajustes: { meta: semente.meta || 0, metaPara: semente.metaPara || null, vr: semente.vr || null },
  };
}

// Insere em blocos. Repetir não duplica: cada linha tem uma ref própria.
async function inserir(tabela, colunas, linhas, conflito) {
  for (let i = 0; i < linhas.length; i += 200) {
    const parte = linhas.slice(i, i + 200);
    const marcas = parte.map((_, l) => `(${colunas.map((__, c) => `$${l * colunas.length + c + 1}`).join(', ')})`).join(', ');
    await q(`INSERT INTO ${tabela} (${colunas.join(', ')}) VALUES ${marcas} ON CONFLICT (${conflito}) DO NOTHING`, parte.flat());
  }
}

async function gravarImportacao(d) {
  await inserir('categorias', ['nome'], d.categorias.map(c => [c]), 'nome');
  await inserir('recorrentes', ['ref', 'tipo', 'descricao', 'valor_c', 'categoria', 'inicio', 'fim', 'parcela_inicial', 'parcelas'],
    d.recorrentes.map(r => [r.ref, r.tipo, r.descricao, cent(r.valor), r.categoria, r.inicio, r.fim, r.parcelaInicial || null, r.parcelas || null]), 'ref');
  await inserir('gastos', ['ref', 'mes', 'data', 'descricao', 'valor_c', 'categoria', 'secao', 'origem', 'evento'],
    d.gastos.map(g => [g.ref, g.mes, g.data, g.descricao, cent(g.valor), g.categoria, g.secao, g.origem, g.evento || '']), 'ref');
  await inserir('metas_mes', ['mes', 'valor_c'], d.metas.map(m => [m.mes, cent(m.valor)]), 'mes');
  await inserir('limites', ['categoria', 'valor'], d.limites.map(l => [l.categoria, Math.round(l.valor)]), 'categoria');
  await inserir('bens', ['tipo', 'nome', 'valor_c', 'alvo_c', 'parcela_de', 'atualizado_em', 'extra'],
    d.bens.map(b => [b.tipo, b.nome, b.valor == null ? null : cent(b.valor), b.alvo == null ? null : cent(b.alvo), b.parcelaDe || '', b.atualizadoEm || null, JSON.stringify(b.extra || {})]), 'nome');
  if (!(await lerConfig('ajustes'))) await gravarConfig('ajustes', d.ajustes);
}

async function lerPlanilha() {
  const { google } = require('googleapis');
  const auth = new google.auth.GoogleAuth({
    credentials: JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON), scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
  });
  const res = await google.sheets({ version: 'v4', auth }).spreadsheets.values.batchGet({
    spreadsheetId: process.env.SPREADSHEET_ID, ranges: ['Extrato!A1:EC5000', 'Dashboard!A1:M200', 'Metas!A1:B200'],
    valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER',
  });
  const [extrato, dashboard, limites] = res.data.valueRanges.map(v => v.values || []);
  return { extrato, dashboard, limites };
}

/** Importa se ainda não importou. "ler" pode ser trocado nos testes. */
async function importarSeVazio({ ler = lerPlanilha, semente } = {}) {
  if (await lerConfig('importado')) return null;
  // A importação acontece uma vez só: sem a semente, a renda e os bens ficariam de fora para sempre.
  if (!semente && !process.env.SEMENTE_2027) throw new Error('Falta a variável SEMENTE_2027; nada foi importado.');
  const dados = montarImportacao(await ler(), semente || JSON.parse(process.env.SEMENTE_2027));
  if (!dados.gastos.length || !dados.categorias.length) throw new Error('A planilha veio vazia; nada foi importado.');
  await gravarImportacao(dados);
  await gravarConfig('importado', new Date().toISOString());
  return { gastos: dados.gastos.length, recorrentes: dados.recorrentes.length, dados };
}

/**
 * Durante a troca de versão, um gasto ainda pode cair na planilha pela versão antiga.
 * Relê os blocos e traz só o que for do ano novo e não estiver no banco.
 */
async function buscarAtrasados({ ler = lerPlanilha } = {}) {
  const { gastos } = montarImportacao(await ler());
  const novos = gastos.filter(g => g.origem === 'planilha' && !g.ref.includes('#'));
  const antes = await q("SELECT ref FROM gastos WHERE ref LIKE 'planilha-%'");
  const tem = new Set(antes.map(r => r.ref));
  const faltam = novos.filter(g => !tem.has(g.ref));
  if (faltam.length) await gravarImportacao({ categorias: [], recorrentes: [], metas: [], limites: [], bens: [], gastos: faltam });
  return faltam.length;
}

module.exports = { montarImportacao, gravarImportacao, importarSeVazio, buscarAtrasados, lerData, numero };
