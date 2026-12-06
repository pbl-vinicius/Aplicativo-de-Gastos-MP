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

module.exports = {
  extrairCategorias, getCategorias,
  parseValor, formatarValor, montarTextoGasto,
  proximaLinhaLivre, registrarGasto, definirCategoria, ultimaLinhaAguardando,
};
