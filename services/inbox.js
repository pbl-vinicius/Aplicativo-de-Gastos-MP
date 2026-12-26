/**
 * services/inbox.js
 * Entrada de gastos: grava na aba "Inbox Bot" e lê as categorias do Dashboard.
 *
 * O lançamento no Extrato continua sendo feito pelo Apps Script da planilha
 * ("Atualização inbox"), que roda a cada minuto e processa as linhas com status "new".
 * Aqui só criamos a linha (aguardando categoria) e depois marcamos a categoria.
 *
 * Colunas da aba Inbox Bot (A:O):
 *   A received_at | B message_text | C chat_id | D chat_title | E sender_name | F message_id
 *   G status | H processed_at | I notes | J..L parsed_* | M expense_type | N category | O pending_id
 */

const { google } = require('googleapis');

const SPREADSHEET_ID = process.env.SPREADSHEET_ID;
const INBOX = 'Inbox Bot';
const TIPO_PADRAO = 'Despesas Extras';
const STATUS_AGUARDANDO = 'awaiting_category';
const STATUS_PRONTO = 'new';

function getSheets() {
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  return google.sheets({ version: 'v4', auth });
}

// ─── Categorias ───────────────────────────────────────────

// Extrai a lista de categorias da coluna A do Dashboard.
// O bloco de categorias fica entre a linha "Provisionado" e o título "Investimentos"
// que vem depois dele. Achamos pelos rótulos, não pela posição, para que inserir
// linhas na planilha (por exemplo uma categoria nova) não quebre nada.
function extrairCategorias(colunaA) {
  const nomes = colunaA.map(v => String(v == null ? '' : v).trim());
  const inicio = nomes.findIndex(n => n.toLowerCase() === 'provisionado');
  if (inicio === -1) return [];
  const categorias = [];
  for (let i = inicio + 1; i < nomes.length; i += 1) {
    const nome = nomes[i];
    if (!nome) continue;
    if (nome.toLowerCase() === 'investimentos') break;
    categorias.push(nome);
  }
  return categorias;
}

// Ordem alfabética (sem diferenciar acento ou maiúscula), com "Outros" sempre por último.
// Vale para os botões do Telegram, para o app e para a lista suspensa da planilha.
function ordenarCategorias(nomes) {
  const ehOutros = n => String(n).trim().toLowerCase() === 'outros';
  return [...nomes].sort((x, y) => (ehOutros(x) - ehOutros(y)) || String(x).localeCompare(String(y), 'pt-BR', { sensitivity: 'base' }));
}

let categoriasCache = null;
let categoriasCacheTime = 0;
const CATEGORIAS_TTL = 60 * 1000;

async function getCategorias({ forcar = false } = {}) {
  if (!forcar && categoriasCache && Date.now() - categoriasCacheTime < CATEGORIAS_TTL) {
    return categoriasCache;
  }
  const sheets = getSheets();
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: SPREADSHEET_ID,
    range: 'Dashboard!A1:A300',
  });
  const colunaA = (res.data.values || []).map(linha => linha[0]);
  categoriasCache = ordenarCategorias(extrairCategorias(colunaA));
  categoriasCacheTime = Date.now();
  return categoriasCache;
}

// ─── Texto do gasto ───────────────────────────────────────

// Converte "R$ 1.234,50", "42,9", "42.90" ou 42.9 em número. Retorna null se não der.
function parseValor(valor) {
  if (typeof valor === 'number') return Number.isFinite(valor) && valor > 0 ? valor : null;
  let s = String(valor == null ? '' : valor).replace(/[^\d.,-]/g, '');
  if (!s) return null;
  const virgula = s.lastIndexOf(',');
  const ponto = s.lastIndexOf('.');
  if (virgula > ponto) s = s.replace(/\./g, '').replace(',', '.');   // 1.234,50
  else if (virgula !== -1) s = s.replace(/,/g, '');                  // 1,234.50
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Formato que o Apps Script entende: "42,90" (vírgula decimal, sem separador de milhar).
function formatarValor(n) {
  return n.toFixed(2).replace('.', ',');
}

// Monta a mensagem no mesmo formato que o casal digita no Telegram: "42,90 Padaria".
// O "#" é reservado pelo script para indicar o tipo de despesa, então sai da descrição.
function montarTextoGasto(valor, descricao) {
  const n = parseValor(valor);
  if (n === null) throw new Error('Valor inválido.');
  const desc = String(descricao || '').replace(/#/g, '').replace(/\s+/g, ' ').trim() || 'Compra';
  return `${formatarValor(n)} ${desc}`;
}

// ─── Inbox Bot ────────────────────────────────────────────

let filaDeGravacao = Promise.resolve();

// Linha logo abaixo da última preenchida na coluna A (a API não devolve as vazias do fim).
function proximaLinhaLivre(colunaA) {
  let ultima = 1; // linha 1 é o cabeçalho
  colunaA.forEach((l, i) => {
    if (l && String(l[0] == null ? '' : l[0]).trim()) ultima = i + 1;
  });
  return ultima + 1;
}

// Cria a linha do gasto, já liberada para o script e ainda sem categoria. Retorna o número da linha criada.
async function registrarGasto({ texto, chatId, chatTitle, remetente, messageId, pendingId, data }) {
  const sheets = getSheets();
  const linha = new Array(15).fill('');
  linha[0] = (data instanceof Date ? data : new Date()).toISOString();
  linha[1] = texto;
  linha[2] = chatId == null ? '' : String(chatId);
  linha[3] = chatTitle || '';
  linha[4] = remetente || '';
  linha[5] = messageId == null ? '' : String(messageId);
  linha[6] = STATUS_PRONTO; // já liberado: o script lança no Extrato sem esperar a categoria
  linha[12] = TIPO_PADRAO;
  linha[14] = pendingId || '';

  // Não usamos "append": a aba tem uma linha vazia no meio e o Google passa a tratar
  // outro trecho como a tabela, gravando a linha deslocada para a coluna M.
  // Achamos a última linha preenchida da coluna A e gravamos logo abaixo, sempre em A:O.
  // A fila garante que dois gastos chegando juntos não peguem a mesma linha.
  const gravar = async () => {
    const colA = await sheets.spreadsheets.values.get({
      spreadsheetId: SPREADSHEET_ID,
      range: `'${INBOX}'!A:A`,
    });
    const numeroLinha = proximaLinhaLivre(colA.data.values || []);
    await sheets.spreadsheets.values.update({
      spreadsheetId: SPREADSHEET_ID,
      range: `'${INBOX}'!A${numeroLinha}:O${numeroLinha}`,
      valueInputOption: 'RAW',
      requestBody: { values: [linha] },
    });
    return numeroLinha;
  };
  const resultado = filaDeGravacao.then(gravar, gravar);
  filaDeGravacao = resultado.catch(() => {});
  return resultado;
}

// ─── Texto digitado no grupo ──────────────────────────────

// Entende o que o casal digita e devolve no formato que o script da planilha aceita
// ("[dd/mm ][Nx ]valor,centavos descrição[ #tipo]"), ou null se não for um gasto.
// Aceita o valor com ou sem centavos ("9 café", "9,00 café", "9.5 café", "R$ 9 café")
// e também o valor no fim ("café 9").
function normalizarValor(bruto) {
  let v = String(bruto || '').replace(/^R\$\s*/i, '');
  if (!/^\d[\d.]*(,\d{1,2})?$/.test(v) && !/^\d+\.\d{1,2}$/.test(v)) return null;
  if (/^\d{1,3}(\.\d{3})+$/.test(v)) v = v.replace(/\./g, ''); // 1.234 = mil duzentos e trinta e quatro
  const n = parseValor(v);
  return n === null ? null : formatarValor(n);
}

function lerGasto(textoBruto) {
  let resto = String(textoBruto || '').replace(/\s+/g, ' ').trim();
  if (!resto) return null;
  let tipo = '';
  const cerquilha = resto.indexOf('#');
  if (cerquilha !== -1) {
    tipo = resto.slice(cerquilha + 1).trim();
    resto = resto.slice(0, cerquilha).trim();
  }
  let data = '';
  let parcelas = '';
  let m = /^(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s+(.*)$/.exec(resto);
  if (m) { data = m[1]; resto = m[2]; }
  m = /^(\d{1,2})\s?x\s+(.*)$/i.exec(resto);
  if (m) { parcelas = m[1]; resto = m[2]; }

  let valor = null;
  let descricao = '';
  m = /^((?:R\$\s*)?\d[\d.,]*)\s+(.+)$/i.exec(resto);
  if (m) { valor = normalizarValor(m[1]); descricao = m[2]; }
  if (valor === null) {
    m = /^(.+?)\s+((?:R\$\s*)?\d[\d.,]*)$/i.exec(resto);
    if (m && /\p{L}/u.test(m[1])) { valor = normalizarValor(m[2]); descricao = m[1]; }
  }
  if (valor === null || !/[\p{L}\p{N}]/u.test(descricao)) return null;
  descricao = descricao.trim();

  const texto = [data, parcelas && `${parcelas}x`, valor, descricao, tipo && `#${tipo}`].filter(Boolean).join(' ');
  return { texto, valor: parseValor(valor), descricao, parcelas: parcelas ? Number(parcelas) : 1, data, tipo };
}

// ─── Categoria ────────────────────────────────────────────
//
// O gasto entra na Inbox Bot já liberado (status "new"), sem categoria, e o script
// lança no Extrato em até um minuto. Assim ele conta no mês na hora, mesmo que a
// categoria só seja escolhida depois. Ao escolher:
//   - se o script ainda não lançou, basta gravar a categoria na Inbox Bot (o script
//     leva junto) e conferir depois;
//   - se já lançou, gravamos também na linha do gasto no Extrato.

const TEM_CATEGORIA_PENDENTE = [STATUS_AGUARDANDO, STATUS_PRONTO, 'done'];

function linhaPendente(linha) {
  const status = String(linha[6] || '').trim().toLowerCase();
  // pending_id (coluna O) só existe nas linhas criadas depois que a categoria passou
  // a ser gravada aqui; as antigas ficam de fora.
  return TEM_CATEGORIA_PENDENTE.includes(status) && !String(linha[13] || '').trim() && !!String(linha[14] || '').trim();
}

// Acha no Extrato as células de categoria vazias do gasto. Função pura.
//   cabecalho: linha 2 do Extrato   linhas: valores a partir da linha 3
// Parcelas aparecem como "descrição 2/3", uma por mês, e entram todas.
function acharNoExtrato(cabecalho, linhas, { descricao, valor, desde }) {
  const alvo = String(descricao || '').trim().toLowerCase();
  const achados = [];
  (cabecalho || []).forEach((rotulo, col) => {
    if (String(rotulo || '').trim().toLowerCase() !== 'categoria' || col < 4) return;
    linhas.forEach((l, i) => {
      if (!l || String(l[col] || '').trim()) return;
      const desc = String(l[col - 3] || '').trim().toLowerCase().replace(/\s+\d+\/\d+$/, '');
      if (!alvo || desc !== alvo) return;
      const v = parseValor(l[col - 2]);
      if (v === null || Math.abs(v - valor) > 0.005) return;
      const data = String(l[col - 4] || '').trim();
      if (desde && /^\d{4}-\d{2}-\d{2}$/.test(data) && data < desde) return;
      achados.push({ linha: i + 3, coluna: col });
    });
  });
  return achados;
}

async function aplicarCategoriaNoExtrato(textoDoGasto, categoria, recebidoEm) {
  const gasto = lerGasto(textoDoGasto);
  if (!gasto) return 0;
  const sheets = getSheets();
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range: 'Extrato!2:5000' });
  const [cabecalho, ...linhas] = res.data.values || [];
  // Ignora lançamentos bem anteriores ao gasto (mesma descrição e valor em outro mês).
  const base = new Date(recebidoEm);
  const desde = Number.isNaN(base.getTime()) ? '' : new Date(base.getTime() - 45 * 86400000).toISOString().slice(0, 10);
  const achados = acharNoExtrato(cabecalho, linhas, { descricao: gasto.descricao, valor: gasto.valor, desde });
  if (!achados.length) return 0;
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: SPREADSHEET_ID,
    requestBody: {
      valueInputOption: 'RAW',
      data: achados.map(a => ({ range: `Extrato!${colunaParaLetra(a.coluna)}${a.linha}`, values: [[categoria]] })),
    },
  });
  return achados.length;
}

async function lerLinhaInbox(numeroLinha) {
  const sheets = getSheets();
  const atual = await sheets.spreadsheets.values.get({
    spreadsheetId: SPREADSHEET_ID,
    range: `'${INBOX}'!A${numeroLinha}:O${numeroLinha}`,
  });
  return (atual.data.values || [])[0] || [];
}

// Depois de gravar a categoria em um gasto que o script ainda ia lançar, confere se
// ela chegou ao Extrato (o script pode ter lido a linha um instante antes).
function conferirDepois(numeroLinha, categoria, tentativa = 1) {
  const timer = setTimeout(async () => {
    try {
      const linha = await lerLinhaInbox(numeroLinha);
      const status = String(linha[6] || '').trim().toLowerCase();
      if (status === 'done') await aplicarCategoriaNoExtrato(linha[1], categoria, linha[0]);
      else if (status === STATUS_PRONTO && tentativa < 4) conferirDepois(numeroLinha, categoria, tentativa + 1);
    } catch (err) {
      console.error('[inbox] erro ao conferir categoria no Extrato:', err.message);
    }
  }, 80 * 1000);
  if (timer.unref) timer.unref();
}

// Grava a categoria do gasto. Só mexe em gastos que ainda estão sem categoria: tocar
// duas vezes no botão, ou em uma mensagem antiga, não muda nada.
async function definirCategoria(numeroLinha, categoria) {
  const sheets = getSheets();
  const linha = await lerLinhaInbox(numeroLinha);
  const texto = linha[1] || '';
  const status = String(linha[6] || '').trim().toLowerCase();
  if (!linhaPendente(linha)) {
    return { ok: false, texto, categoria: linha[13] || '', status };
  }
  const dados = [{ range: `'${INBOX}'!N${numeroLinha}`, values: [[categoria]] }];
  if (status === STATUS_AGUARDANDO) {
    // Linha do fluxo antigo, que esperava a categoria para ser lançada.
    dados.push({ range: `'${INBOX}'!I${numeroLinha}`, values: [['Categoria selecionada']] });
    dados.push({ range: `'${INBOX}'!G${numeroLinha}`, values: [[STATUS_PRONTO]] });
  }
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: SPREADSHEET_ID,
    requestBody: { valueInputOption: 'RAW', data: dados },
  });
  if (status === 'done') await aplicarCategoriaNoExtrato(texto, categoria, linha[0]);
  else conferirDepois(numeroLinha, categoria);
  return { ok: true, texto, categoria, status };
}

async function lerInbox() {
  const sheets = getSheets();
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: SPREADSHEET_ID,
    range: `'${INBOX}'!A2:O`,
  });
  return res.data.values || [];
}

// Linha mais recente do chat ainda sem categoria (para quem digita a categoria).
async function ultimaLinhaAguardando(chatId) {
  const linhas = await lerInbox();
  let melhor = null;
  linhas.forEach((l, i) => {
    if (!linhaPendente(l) || String(l[2] || '') !== String(chatId)) return;
    if (!melhor || String(l[0]) >= melhor.data) melhor = { linha: i + 2, data: String(l[0]) };
  });
  return melhor ? melhor.linha : null;
}

// Gastos ainda sem categoria, do mais novo para o mais antigo (para a tela do app).
async function listarPendentes() {
  const linhas = await lerInbox();
  return linhas
    .map((l, i) => ({ l, linha: i + 2 }))
    .filter(({ l }) => linhaPendente(l))
    .map(({ l, linha }) => ({ linha, data: l[0] || '', texto: l[1] || '', quem: l[4] || '', origem: l[3] || '' }))
    .sort((a, b) => String(b.data).localeCompare(String(a.data)));
}

// ─── Meta de economia do mês ──────────────────────────────
// Fica no Dashboard, na linha "Quanto queremos economizar", uma coluna por mês.
// A célula é achada pelo rótulo da linha e pelo nome do mês no cabeçalho, não por posição.
const ROTULO_META = 'quanto queremos economizar';

function acharCelulaMeta(rows, mes) {
  const cabecalho = (rows && rows[0]) || [];
  const coluna = cabecalho.findIndex(c => String(c || '').trim().toLowerCase() === String(mes || '').trim().toLowerCase());
  const linha = (rows || []).findIndex(r => String((r && r[0]) || '').trim().toLowerCase() === ROTULO_META);
  if (coluna < 1 || linha < 1) return null;
  return { linha: linha + 1, coluna, a1: `Dashboard!${colunaParaLetra(coluna)}${linha + 1}`, atual: (rows[linha] || [])[coluna] };
}

// Grava a meta do mês. Devolve { ok, valor } ou { ok: false, erro }.
async function definirMetaEconomia(mes, valorBruto) {
  const valor = Math.round(Number(valorBruto));
  if (!Number.isFinite(valor) || valor < 0 || valor > 1000000) return { ok: false, erro: 'Valor inválido.' };
  const sheets = getSheets();
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: SPREADSHEET_ID, range: 'Dashboard!A1:M40', valueRenderOption: 'FORMULA',
  });
  const celula = acharCelulaMeta(res.data.values || [], mes);
  if (!celula) return { ok: false, erro: 'Não achei a linha da meta na planilha.' };
  // Se alguém pôs uma fórmula ali, não passamos por cima.
  if (String(celula.atual == null ? '' : celula.atual).startsWith('=')) {
    return { ok: false, erro: 'A meta desse mês é uma fórmula na planilha. Mude por lá.' };
  }
  await sheets.spreadsheets.values.update({
    spreadsheetId: SPREADSHEET_ID, range: celula.a1, valueInputOption: 'RAW', requestBody: { values: [[valor]] },
  });
  return { ok: true, valor, celula: celula.a1 };
}

// ─── Nova categoria ───────────────────────────────────────
//
// A lista de categorias do Dashboard é a fonte única. Criar uma categoria é:
//   1. inserir as linhas dela no Dashboard, logo antes da última categoria (em geral
//      "Outros"), com o mesmo formato e as fórmulas de soma de cada mês;
//   2. incluir o nome na lista suspensa da coluna "Categoria" do Extrato, em todas as
//      células que já têm essa lista. Sem isso o script da planilha não consegue lançar
//      o gasto (a validação da célula recusa um nome fora da lista).
// Tudo vai em um único batchUpdate: ou entra tudo, ou não entra nada.

const NOME_MAX = 30;

function colunaParaLetra(indice) {
  let letra = '';
  let i = indice;
  while (i >= 0) {
    letra = String.fromCharCode((i % 26) + 65) + letra;
    i = Math.floor(i / 26) - 1;
  }
  return letra;
}

// Devolve { nome } ou { erro } com um texto que pode ir direto para o Telegram.
function validarNomeCategoria(nomeBruto, existentes = []) {
  const nome = String(nomeBruto == null ? '' : nomeBruto).replace(/\s+/g, ' ').trim();
  if (nome.length < 2) return { erro: 'Faltou o nome. Exemplo: nova categoria Pets' };
  if (nome.length > NOME_MAX) return { erro: `Nome muito longo. Use até ${NOME_MAX} letras.` };
  // Começa com letra ou número (evita virar fórmula na planilha) e não usa aspas,
  // barra vertical nem cerquilha, que têm significado nas fórmulas, nos botões e no script.
  if (!/^[\p{L}\p{N}]/u.test(nome) || /["|#;=]/.test(nome)) {
    return { erro: 'Use só letras, números, espaços e sinais simples no nome.' };
  }
  const repetida = existentes.find(c => c.toLowerCase() === nome.toLowerCase());
  if (repetida) return { erro: `A categoria "${repetida}" já existe.` };
  return { nome };
}

// Como extrairCategorias, mas guardando a linha (1 = primeira linha da aba).
function localizarCategorias(colunaA) {
  const nomes = colunaA.map(v => String(v == null ? '' : v).trim());
  const inicio = nomes.findIndex(n => n.toLowerCase() === 'provisionado');
  if (inicio === -1) return [];
  const categorias = [];
  for (let i = inicio + 1; i < nomes.length; i += 1) {
    if (!nomes[i]) continue;
    if (nomes[i].toLowerCase() === 'investimentos') break;
    categorias.push({ nome: nomes[i], linha: i + 1 });
  }
  return categorias;
}

// Fórmulas da categoria nova, a partir das fórmulas da categoria usada como modelo.
// A primeira linha do modelo soma o Extrato do mês: =SUMIF(Extrato!AY13:AY1056;"Outros";Extrato!AW13:AW1056).
// Reescrevemos com o nome novo e com a coluna inteira a partir da linha 3, porque os
// intervalos do modelo começam em linhas diferentes de mês para mês.
// As outras linhas (o percentual, "=F56/F13") ficam iguais: a categoria nova ocupa
// exatamente as linhas onde o modelo estava antes de ser empurrado para baixo.
function montarFormulasCategoria(nome, nomeModelo, formulasModelo) {
  const somaDoMes = /Extrato!\$?([A-Z]+)\$?\d*:\$?[A-Z]+\$?\d*\s*;\s*"[^"]*"\s*;\s*Extrato!\$?([A-Z]+)\$?\d*:\$?[A-Z]+\$?\d*/i;
  return formulasModelo.map((linha, i) => (linha || []).map(celula => {
    const f = typeof celula === 'string' && celula.startsWith('=') ? celula : '';
    if (!f || i > 0) return f;
    const m = somaDoMes.exec(f);
    if (m) return `=SUMIF(Extrato!${m[1]}3:${m[1]};"${nome}";Extrato!${m[2]}3:${m[2]})`;
    return f.split(`"${nomeModelo}"`).join(`"${nome}"`);
  }));
}

// Junta linhas seguidas em faixas: [3,4,5,9] vira [[3,5],[9,9]].
function agruparFaixas(linhas) {
  const faixas = [];
  [...linhas].sort((a, b) => a - b).forEach(n => {
    const ultima = faixas[faixas.length - 1];
    if (ultima && n === ultima[1] + 1) ultima[1] = n;
    else faixas.push([n, n]);
  });
  return faixas;
}

// Monta os pedidos do batchUpdate. Função pura, para poder testar sem a planilha.
//   dashboard: { sheetId, colunas }   extrato: { sheetId }
//   modelo: { nome, linha } (última categoria)   altura: linhas que cada categoria ocupa
//   formulas: linhas B.. da categoria nova   listaNova: nomes para a lista suspensa
//   validacoes: [{ coluna (índice), faixas: [[linhaIni, linhaFim], ...] }] (linhas 1 = primeira)
function montarPedidosNovaCategoria({ nome, dashboard, extrato, modelo, altura, formulas, listaNova, validacoes }) {
  const ini = modelo.linha - 1; // índice (base 0) onde a categoria nova entra
  const fim = ini + altura;
  const celulaFormula = f => (f ? { userEnteredValue: { formulaValue: f } } : {});
  const pedidos = [
    { insertDimension: {
      range: { sheetId: dashboard.sheetId, dimension: 'ROWS', startIndex: ini, endIndex: fim },
      inheritFromBefore: true,
    } },
    // O modelo foi empurrado para baixo; copia só o formato dele para as linhas novas.
    { copyPaste: {
      source: { sheetId: dashboard.sheetId, startRowIndex: fim, endRowIndex: fim + altura, startColumnIndex: 0, endColumnIndex: dashboard.colunas },
      destination: { sheetId: dashboard.sheetId, startRowIndex: ini, endRowIndex: fim, startColumnIndex: 0, endColumnIndex: dashboard.colunas },
      pasteType: 'PASTE_FORMAT',
    } },
    { updateCells: {
      range: { sheetId: dashboard.sheetId, startRowIndex: ini, endRowIndex: fim, startColumnIndex: 0, endColumnIndex: 1 + Math.max(0, ...formulas.map(l => l.length)) },
      fields: 'userEnteredValue',
      rows: formulas.map((linha, i) => ({
        values: [i === 0 ? { userEnteredValue: { stringValue: nome } } : {}, ...linha.map(celulaFormula)],
      })),
    } },
  ];
  if (altura > 1) {
    pedidos.push({ mergeCells: {
      range: { sheetId: dashboard.sheetId, startRowIndex: ini, endRowIndex: fim, startColumnIndex: 0, endColumnIndex: 1 },
      mergeType: 'MERGE_ALL',
    } });
  }
  const regra = {
    condition: { type: 'ONE_OF_LIST', values: listaNova.map(v => ({ userEnteredValue: v })) },
    strict: true,
    showCustomUi: true,
  };
  validacoes.forEach(({ coluna, faixas }) => faixas.forEach(([de, ate]) => {
    pedidos.push({ setDataValidation: {
      range: { sheetId: extrato.sheetId, startRowIndex: de - 1, endRowIndex: ate, startColumnIndex: coluna, endColumnIndex: coluna + 1 },
      rule: regra,
    } });
  }));
  return pedidos;
}

// Cria a categoria na planilha. Devolve { ok: true, nome } ou { ok: false, erro }.
async function criarCategoria(nomeBruto) {
  const sheets = getSheets();
  const colA = await sheets.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range: 'Dashboard!A1:A300' });
  const categorias = localizarCategorias((colA.data.values || []).map(l => l[0]));
  if (!categorias.length) return { ok: false, erro: 'Não achei a lista de categorias no Dashboard.' };

  const validado = validarNomeCategoria(nomeBruto, categorias.map(c => c.nome));
  if (validado.erro) return { ok: false, erro: validado.erro };
  const { nome } = validado;

  const modelo = categorias[categorias.length - 1];
  const anterior = categorias[categorias.length - 2];
  const altura = anterior ? modelo.linha - anterior.linha : 2;

  const meta = await sheets.spreadsheets.get({
    spreadsheetId: SPREADSHEET_ID,
    fields: 'sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))',
  });
  const aba = titulo => (meta.data.sheets || []).map(s => s.properties).find(p => p.title === titulo);
  const dash = aba('Dashboard');
  const ext = aba('Extrato');
  if (!dash || !ext) return { ok: false, erro: 'Não achei as abas Dashboard e Extrato.' };

  const [formulasRes, cabecalhoRes] = await Promise.all([
    sheets.spreadsheets.values.get({
      spreadsheetId: SPREADSHEET_ID,
      range: `Dashboard!B${modelo.linha}:M${modelo.linha + altura - 1}`,
      valueRenderOption: 'FORMULA',
    }),
    sheets.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range: 'Extrato!2:2' }),
  ]);
  const formulasModelo = formulasRes.data.values || [];
  while (formulasModelo.length < altura) formulasModelo.push([]);
  const formulas = montarFormulasCategoria(nome, modelo.nome, formulasModelo);

  // Colunas "Categoria" do Extrato (uma por mês) e as células delas que têm lista suspensa.
  const colunas = ((cabecalhoRes.data.values || [])[0] || [])
    .map((v, i) => (String(v || '').trim().toLowerCase() === 'categoria' ? i : -1))
    .filter(i => i !== -1);
  const validacoes = [];
  if (colunas.length) {
    const grade = await sheets.spreadsheets.get({
      spreadsheetId: SPREADSHEET_ID,
      ranges: colunas.map(c => `Extrato!${colunaParaLetra(c)}3:${colunaParaLetra(c)}${ext.gridProperties.rowCount}`),
      fields: 'sheets.data(startRow,startColumn,rowData.values.dataValidation.condition.type)',
    });
    const blocos = ((grade.data.sheets || [])[0] || {}).data || [];
    blocos.forEach(bloco => {
      const primeira = (bloco.startRow || 0) + 1;
      const linhas = [];
      (bloco.rowData || []).forEach((r, i) => {
        const tipo = r.values && r.values[0] && r.values[0].dataValidation && r.values[0].dataValidation.condition.type;
        if (tipo === 'ONE_OF_LIST') linhas.push(primeira + i);
      });
      if (linhas.length) validacoes.push({ coluna: bloco.startColumn || 0, faixas: agruparFaixas(linhas) });
    });
  }

  const nomes = categorias.map(c => c.nome);
  const listaNova = ordenarCategorias([...nomes, nome]);
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: SPREADSHEET_ID,
    requestBody: {
      requests: montarPedidosNovaCategoria({
        nome,
        dashboard: { sheetId: dash.sheetId, colunas: dash.gridProperties.columnCount },
        extrato: { sheetId: ext.sheetId },
        modelo, altura, formulas, listaNova, validacoes,
      }),
    },
  });
  categoriasCache = null;
  return { ok: true, nome, colunasComLista: validacoes.length };
}

module.exports = {
  extrairCategorias, ordenarCategorias, getCategorias,
  parseValor, formatarValor, montarTextoGasto,
  proximaLinhaLivre, registrarGasto, definirCategoria, ultimaLinhaAguardando,
  lerGasto, linhaPendente, acharNoExtrato, listarPendentes,
  validarNomeCategoria, localizarCategorias, montarFormulasCategoria, agruparFaixas,
  montarPedidosNovaCategoria, criarCategoria,
  acharCelulaMeta, definirMetaEconomia,
};
