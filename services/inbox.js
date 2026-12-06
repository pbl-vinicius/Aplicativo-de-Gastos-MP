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
  categoriasCache = extrairCategorias(colunaA);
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

// Cria a linha do gasto aguardando categoria. Retorna o número da linha criada.
async function registrarGasto({ texto, chatId, chatTitle, remetente, messageId, pendingId, data }) {
  const sheets = getSheets();
  const linha = new Array(15).fill('');
  linha[0] = (data instanceof Date ? data : new Date()).toISOString();
  linha[1] = texto;
  linha[2] = chatId == null ? '' : String(chatId);
  linha[3] = chatTitle || '';
  linha[4] = remetente || '';
  linha[5] = messageId == null ? '' : String(messageId);
  linha[6] = STATUS_AGUARDANDO;
  linha[8] = 'Aguardando categoria';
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

// Grava a categoria e libera a linha para o Apps Script lançar no Extrato.
// Só mexe em linhas que ainda estão aguardando categoria: tocar duas vezes no botão,
// ou em uma mensagem antiga, não relança um gasto que já foi para o Extrato.
async function definirCategoria(numeroLinha, categoria) {
  const sheets = getSheets();
  const atual = await sheets.spreadsheets.values.get({
    spreadsheetId: SPREADSHEET_ID,
    range: `'${INBOX}'!A${numeroLinha}:O${numeroLinha}`,
  });
  const linha = (atual.data.values || [])[0] || [];
  const texto = linha[1] || '';
  const status = String(linha[6] || '').trim().toLowerCase();
  if (status !== STATUS_AGUARDANDO) {
    return { ok: false, texto, categoria: linha[13] || '', status };
  }
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: SPREADSHEET_ID,
    requestBody: {
      valueInputOption: 'RAW',
      data: [
        { range: `'${INBOX}'!N${numeroLinha}`, values: [[categoria]] },
        { range: `'${INBOX}'!I${numeroLinha}`, values: [['Categoria selecionada']] },
        // O status vai por último: é ele que libera a linha para o script.
        { range: `'${INBOX}'!G${numeroLinha}`, values: [[STATUS_PRONTO]] },
      ],
    },
  });
  return { ok: true, texto, categoria, status: STATUS_PRONTO };
}

// Linha mais recente do chat que ainda aguarda categoria (para quem digita a categoria).
async function ultimaLinhaAguardando(chatId) {
  const sheets = getSheets();
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: SPREADSHEET_ID,
    range: `'${INBOX}'!A2:O`,
  });
  const linhas = res.data.values || [];
  for (let i = linhas.length - 1; i >= 0; i -= 1) {
    const status = String(linhas[i][6] || '').trim().toLowerCase();
    if (status === STATUS_AGUARDANDO && String(linhas[i][2] || '') === String(chatId)) {
      return i + 2;
    }
  }
  return null;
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
  const listaNova = [...nomes.slice(0, -1), nome, modelo.nome];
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
  extrairCategorias, getCategorias,
  parseValor, formatarValor, montarTextoGasto,
  proximaLinhaLivre, registrarGasto, definirCategoria, ultimaLinhaAguardando,
  validarNomeCategoria, localizarCategorias, montarFormulasCategoria, agruparFaixas,
  montarPedidosNovaCategoria, criarCategoria,
};
