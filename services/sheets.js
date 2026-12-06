/**
 * services/sheets.js
 * Lê os dados da planilha M&P via Google Sheets API
 */

const { google } = require('googleapis');
const { abaterProvisoes, secaoDoTitulo } = require('./provisoes');

// Autenticação via conta de serviço
function getAuth() {
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  return new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
  });
}

const SPREADSHEET_ID = process.env.SPREADSHEET_ID;

/**
 * Lê um intervalo da planilha
 */
async function readRange(range) {
  const auth = await getAuth();
  const sheets = google.sheets({ version: 'v4', auth });
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: SPREADSHEET_ID,
    range,
  });
  return res.data.values || [];
}

/**
 * Retorna o resumo do Dashboard (receita, despesas, balanço por mês)
 */
async function getDashboard() {
  const rows = await readRange('Dashboard!A1:M15');
  if (!rows.length) return null;

  const meses = rows[0].slice(1); // Jan..Dez
  const result = {};

  rows.slice(1).forEach(row => {
    const label = row[0];
    if (!label) return;
    result[label] = {};
    meses.forEach((mes, i) => {
      result[label][mes] = parseBRL(row[i + 1]);
    });
  });

  return result;
}

/**
 * Acha os blocos do Dashboard pelos rótulos da coluna A, e não por linha fixa.
 * Assim, criar uma categoria (que insere linhas no meio da aba) não desloca nada.
 * Ordem na aba: "Provisionado" (categorias) > "Investimentos" > "Objetivos".
 * Os mesmos nomes também aparecem no resumo do topo, por isso a busca é em sequência.
 * Se algum rótulo sumir, cai nas posições antigas.
 */
function localizarBlocos(rows) {
  const nomes = rows.map(r => String((r && r[0]) || '').trim().toLowerCase());
  const achar = (rotulo, desde, padrao) => {
    const i = nomes.indexOf(rotulo, desde);
    return i === -1 ? padrao : i;
  };
  const provisionado  = achar('provisionado', 0, 17);
  const investimentos = achar('investimentos', provisionado + 1, 58);
  const objetivos     = achar('objetivos', investimentos + 1, 67);
  return { provisionado, investimentos, objetivos };
}

async function lerDashboardInteiro() {
  return readRange('Dashboard!A1:M200');
}

function linhasDeCategorias(rows) {
  const { provisionado, investimentos } = localizarBlocos(rows);
  return rows.slice(provisionado + 1, investimentos).filter(r => r && String(r[0] || '').trim());
}

/**
 * Retorna as despesas por categoria (col A = nome, col do mês = valor)
 */
async function getCategorias(mesAtual = 'Mai') {
  const meses = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const colIdx = meses.indexOf(mesAtual) + 1; // col 0 = label, col 1 = Jan, col 5 = Mai, etc.
  const rows = linhasDeCategorias(await lerDashboardInteiro());
  const categorias = {};
  rows.forEach(row => {
    categorias[String(row[0]).trim()] = parseBRL(row[colIdx] || '0');
  });
  return categorias;
}

/**
 * Retorna os investimentos do mês (6 linhas a partir do título "Investimentos")
 */
async function getInvestimentos(mesAtual = 'Mai') {
  const meses = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const colIdx = meses.indexOf(mesAtual) + 1;
  const tudo = await lerDashboardInteiro();
  const inicio = localizarBlocos(tudo).investimentos;
  const rows = tudo.slice(inicio, inicio + 6);

  const parsePct = val => {
    if (!val) return 0;
    return parseFloat(String(val).replace('%', '').replace(',', '.')) || 0;
  };

  return {
    total:       parseBRL(rows[0]?.[colIdx]),
    crescimento: parsePct(rows[1]?.[colIdx]),
    etf:         parseBRL(rows[2]?.[colIdx]),
    rendaFixa:   parseBRL(rows[3]?.[colIdx]),
    cripto:      parseBRL(rows[4]?.[colIdx]),
    medPago:     parseBRL(rows[5]?.[colIdx]),
  };
}

/**
 * Retorna os objetivos (Casa, Carro, Viagem) com valor e % concluída (7 linhas a partir do título "Objetivos")
 */
async function getObjetivos(mesAtual = 'Mai') {
  const meses = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const colIdx = meses.indexOf(mesAtual) + 1;
  const tudo = await lerDashboardInteiro();
  const inicio = localizarBlocos(tudo).objetivos;
  const rows = tudo.slice(inicio, inicio + 7);

  const parsePct = val => {
    if (!val) return 0;
    return parseFloat(String(val).replace('%', '').replace(',', '.')) || 0;
  };

  return [
    { nome: 'Casa',   valor: parseBRL(rows[1]?.[colIdx]), pct: parsePct(rows[2]?.[colIdx]) },
    { nome: 'Carro',  valor: parseBRL(rows[3]?.[colIdx]), pct: parsePct(rows[4]?.[colIdx]) },
    { nome: 'Viagem', valor: parseBRL(rows[5]?.[colIdx]), pct: parsePct(rows[6]?.[colIdx]) },
  ];
}

/**
 * Retorna despesas por categoria para todos os meses do ano
 * Returns { "Alimentação": { "Jan": 450, "Fev": 380, ... }, ... }
 */
async function getCategoriasHistorico() {
  const meses = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const rows = linhasDeCategorias(await lerDashboardInteiro());
  const historico = {};
  rows.forEach(row => {
    const nome = String(row[0]).trim();
    historico[nome] = {};
    meses.forEach((mes, i) => {
      historico[nome][mes] = parseBRL(row[i + 1] || '0');
    });
  });
  return historico;
}

/**
 * Retorna as transações do mês especificado
 * mesIndex: 0=Jan, 1=Fev, ..., 4=Mai, etc.
 */
async function getExtrato(mesIndex = 4) {
  // Cada mês ocupa 11 colunas no Extrato; offset base = mesIndex * 11
  const colStart = mesIndex * 11;
  const colEnd = colStart + 10;
  const colLetterStart = colIndexToLetter(colStart + 2); // +2 pois col A,B são fixas no Jan
  const colLetterEnd = colIndexToLetter(colStart + 9);

  // Ajuste: o extrato começa na coluna B para Jan (col 1)
  // Estrutura: Data | Descrição | Valor | Tipo | Categoria | Descrição | Investimento | Valor
  // Os lançamentos do bot ficam bem abaixo no bloco do mês, por isso lemos até a linha 3000.
  const range = `Extrato!${colLetterStart}2:${colLetterEnd}3000`;
  const rows = await readRange(range);

  const transacoes = [];
  let secao = 'fixos';
  rows.forEach(row => {
    const titulo = secaoDoTitulo(row[0]);
    if (titulo) { secao = titulo; return; }
    const data      = row[0]; // BF — data (vazia para despesas fixas)
    const descricao = row[1]; // BG — descrição
    const valor     = parseBRL(row[2]); // BH — valor
    const tipo      = row[3]; // BI
    const categoria = row[4]; // BJ

    if (descricao && valor) { // data pode ser vazia (despesas fixas não têm data)
      transacoes.push({ data, descricao, valor, tipo, categoria, secao: data ? 'lancado' : secao });
    }
  });

  return transacoes;
}

/**
 * Retorna um resumo rico do mês atual para o contexto da IA
 */
async function getContextoCompleto(mesAtual = 'Mai') {
  const mesesRef = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const mesIndex = mesesRef.indexOf(mesAtual);
  const [dashboard, categoriasHistorico, investimentosDetalhe, objetivosDetalhe, transacoes] = await Promise.all([
    getDashboard(),
    getCategoriasHistorico(),
    getInvestimentos(mesAtual),
    getObjetivos(mesAtual),
    mesIndex >= 0 ? getExtrato(mesIndex) : Promise.resolve([]),
  ]);

  const categorias = {};
  Object.keys(categoriasHistorico).forEach(nome => {
    categorias[nome] = categoriasHistorico[nome][mesAtual] || 0;
  });

  const receita              = dashboard?.['Receita']?.[mesAtual]             ?? 0;
  const despesasFixas        = dashboard?.['Despesas fixas']?.[mesAtual] ?? 0;
  const despesasEssenciais   = dashboard?.['Despesas essenciais']?.[mesAtual] ?? 0;
  const despesasExtras       = dashboard?.['Despesas Extras']?.[mesAtual] ?? 0;
  const despesasInesperadas  = dashboard?.['Despesas inesperadas']?.[mesAtual] ?? 0;
  const torrar               = dashboard?.['Torrar']?.[mesAtual] ?? 0;
  const objetivos            = dashboard?.['Objetivos']?.[mesAtual] ?? 0;
  const investimentos        = dashboard?.['Investimentos']?.[mesAtual] ?? 0;
  const totalGasto           = dashboard?.['Total gasto']?.[mesAtual] ?? 0;
  const balanco              = dashboard?.['Balanço']?.[mesAtual] ?? 0;
  const metaEconomia         = dashboard?.['Quanto queremos economizar']?.[mesAtual] ?? 0;

  // Contexto dos últimos meses para comparação
  const meses = mesesRef;
  const mesIdx = meses.indexOf(mesAtual);
  const historico = {};
  meses.slice(0, mesIdx + 1).forEach(m => {
    historico[m] = {
      receita:             dashboard?.['Receita']?.[m] ?? 0,
      totalGasto:          dashboard?.['Total gasto']?.[m] ?? 0,
      balanco:             dashboard?.['Balanço']?.[m] ?? 0,
      despesasFixas:       dashboard?.['Despesas fixas']?.[m] ?? 0,
      despesasEssenciais:  dashboard?.['Despesas essenciais']?.[m] ?? 0,
      despesasExtras:      dashboard?.['Despesas Extras']?.[m] ?? 0,
      despesasInesperadas: dashboard?.['Despesas inesperadas']?.[m] ?? 0,
      torrar:              dashboard?.['Torrar']?.[m] ?? 0,
      objetivos:           dashboard?.['Objetivos']?.[m] ?? 0,
      investimentos:       dashboard?.['Investimentos']?.[m] ?? 0,
    };
  });

  // Provisões: a própria planilha desconta o que já foi usado, na linha
  // "Provisões já usadas (automático)" do Extrato (valor negativo, com fórmula).
  // O app só lê os totais do Dashboard, então fica igual à planilha. Aqui calculamos
  // o detalhe por categoria para mostrar na tela.
  const provisoes = abaterProvisoes(transacoes);
  provisoes.descontadoNaPlanilha = Math.round(-transacoes
    .filter(t => t.secao === 'provisionados' && t.valor < 0)
    .reduce((s, t) => s + t.valor, 0) * 100) / 100;

  return {
    mesAtual,
    receita,
    despesasFixas,
    despesasEssenciais,
    despesasExtras,
    despesasInesperadas,
    torrar,
    objetivos,
    investimentos,
    totalGasto,
    provisoes,
    balanco,
    metaEconomia,
    saldoRestante: balanco - metaEconomia,
    categorias,
    categoriasHistorico,
    investimentosDetalhe,
    objetivosDetalhe,
    transacoes,
    historico,
    dataConsulta: new Date().toLocaleDateString('pt-BR'),
  };
}

// ─── Helpers ──────────────────────────────────────────────

function parseBRL(str) {
  if (!str || typeof str !== 'string') return 0;
  const clean = str.replace('R$', '').replace(/\./g, '').replace(',', '.').trim();
  const num = parseFloat(clean);
  return isNaN(num) ? 0 : num;
}

function colIndexToLetter(index) {
  let letter = '';
  while (index >= 0) {
    letter = String.fromCharCode((index % 26) + 65) + letter;
    index = Math.floor(index / 26) - 1;
  }
  return letter;
}

module.exports = { localizarBlocos, linhasDeCategorias, getDashboard, getCategorias, getCategoriasHistorico, getInvestimentos, getObjetivos, getExtrato, getContextoCompleto };
