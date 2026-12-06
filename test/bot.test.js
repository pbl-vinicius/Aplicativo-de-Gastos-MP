// Testes da entrada de gastos, sem tocar na planilha nem no Telegram.
// Rodar com: npm test
const test = require('node:test');
const assert = require('node:assert');

process.env.TELEGRAM_GROUP_CHAT_ID = '-100';
process.env.BOT_NO_APP = 'true';

// Planilha de mentira, no lugar das chamadas ao Google Sheets.
const inbox = require('../services/inbox');
const linhas = new Map();
let proxima = 2;
inbox.getCategorias = async () => ['Moradia', 'Mercado', 'Comida fora'];
inbox.registrarGasto = async dados => { const n = proxima++; linhas.set(n, { ...dados, status: 'awaiting_category' }); return n; };
inbox.definirCategoria = async (n, categoria) => {
  const l = linhas.get(n);
  if (!l || l.status !== 'awaiting_category') return { ok: false, texto: l ? l.texto : '', categoria: l ? l.categoria : '' };
  l.status = 'new'; l.categoria = categoria;
  return { ok: true, texto: l.texto, categoria };
};
inbox.ultimaLinhaAguardando = async chatId => {
  const pend = [...linhas].filter(([, l]) => l.status === 'awaiting_category' && String(l.chatId) === String(chatId));
  return pend.length ? pend[pend.length - 1][0] : null;
};

const bot = require('../services/bot');

function botFalso() {
  const enviados = [], editados = [], respostas = [];
  return {
    enviados, editados, respostas,
    sendMessage: async (chatId, text, opts) => { enviados.push({ chatId, text, opts }); return {}; },
    editMessageText: async (text, opts) => { editados.push({ text, opts }); return {}; },
    answerCallbackQuery: async (id, opts) => { respostas.push({ id, opts }); return {}; },
  };
}
const msg = (text, id = 1, chat = -100) => ({ text, message_id: id, date: 1796000000, chat: { id: chat, title: 'Gastos' }, from: { first_name: 'P' } });

test('teclado tem duas categorias por linha e callback dentro do limite', () => {
  const t = bot.montarTeclado(583, ['A', 'B', 'C']);
  assert.deepStrictEqual(t.inline_keyboard.map(l => l.length), [2, 1]);
  assert.strictEqual(t.inline_keyboard[1][0].callback_data, 'c|583|2');
  assert.ok(Buffer.byteLength(bot.montarTeclado(999999, new Array(60).fill('x')).inline_keyboard[29][1].callback_data) <= 64);
});

test('callback inválido é recusado', () => {
  assert.strictEqual(bot.lerCallback('x|1|2'), null);
  assert.strictEqual(bot.lerCallback('c|1|0'), null); // linha 1 é o cabeçalho
  assert.strictEqual(bot.lerCallback('c|abc|0'), null);
  assert.deepStrictEqual(bot.lerCallback('c|12|3'), { linha: 12, indice: 3 });
});

test('dois gastos pendentes são categorizados cada um com o seu botão', async () => {
  const b = botFalso();
  await bot.aoReceberMensagem(b, msg('24,55 café', 10));
  await bot.aoReceberMensagem(b, msg('100,00 mercado', 11));
  assert.strictEqual(b.enviados.length, 2);
  const [primeiro, segundo] = b.enviados.map(e => e.opts.reply_markup.inline_keyboard);
  // Categoriza primeiro o gasto mais antigo, o que o fluxo antigo não permitia.
  await bot.aoTocarBotao(b, { id: 'q1', data: primeiro[1][0].callback_data, message: { message_id: 50, chat: { id: -100 } } });
  await bot.aoTocarBotao(b, { id: 'q2', data: segundo[0][1].callback_data, message: { message_id: 51, chat: { id: -100 } } });
  const gravadas = [...linhas.values()].slice(-2);
  assert.deepStrictEqual(gravadas.map(l => [l.texto, l.status, l.categoria]), [
    ['24,55 café', 'new', 'Comida fora'],
    ['100,00 mercado', 'new', 'Mercado'],
  ]);
  assert.strictEqual(b.editados[0].text, '✅ 24,55 café · Comida fora');
});

test('tocar duas vezes não relança o gasto', async () => {
  const b = botFalso();
  await bot.aoReceberMensagem(b, msg('10,00 pão', 20));
  const data = b.enviados[0].opts.reply_markup.inline_keyboard[0][0].callback_data;
  const q = { id: 'q', data, message: { message_id: 60, chat: { id: -100 } } };
  await bot.aoTocarBotao(b, q);
  const linha = [...linhas.values()].pop();
  linha.status = 'done'; // o script já lançou no Extrato
  await bot.aoTocarBotao(b, { ...q, data: data.replace(/\d+$/, '1') });
  assert.strictEqual(linha.status, 'done');
  assert.strictEqual(linha.categoria, 'Moradia');
});

test('mensagens de outro chat, comandos e conversa comum são ignorados', async () => {
  const b = botFalso();
  const antes = linhas.size;
  await bot.aoReceberMensagem(b, msg('24,55 café', 30, -999));
  await bot.aoReceberMensagem(b, msg('/start', 31));
  await bot.aoReceberMensagem(b, msg('oi tudo bem', 32));
  assert.strictEqual(linhas.size, antes);
  assert.strictEqual(b.enviados.length, 0);
});

test('digitar o nome da categoria vale para o pendente mais recente', async () => {
  const b = botFalso();
  await bot.aoReceberMensagem(b, msg('5,00 bala', 40));
  await bot.aoReceberMensagem(b, msg('mercado', 41));
  assert.strictEqual([...linhas.values()].pop().categoria, 'Mercado');
});

test('Apple Pay cria o gasto no formato do script e pede a categoria', async () => {
  const b = botFalso();
  const r = await bot.registrarCompraApplePay(b, { valor: 'R$ 1.042,9', estabelecimento: 'Pão #1', quem: 'Mariana' });
  assert.strictEqual(r.texto, '1042,90 Pão 1');
  assert.match(b.enviados[0].text, /Apple Pay \(Mariana\): 1042,90 Pão 1/);
  await assert.rejects(bot.registrarCompraApplePay(b, { valor: 'abc', estabelecimento: 'x' }));
});

test('gasto novo vai para a linha abaixo da última preenchida, mesmo com buraco no meio', () => {
  const inboxReal = require('../services/inbox');
  assert.strictEqual(inboxReal.proximaLinhaLivre([['received_at'], ['a'], [], ['b']]), 5);
  assert.strictEqual(inboxReal.proximaLinhaLivre([['received_at']]), 2);
  assert.strictEqual(inboxReal.proximaLinhaLivre([]), 2);
});
