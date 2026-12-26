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
const criadas = [];
inbox.criarCategoria = async nome => { criadas.push(nome); return nome === 'Mercado' ? { ok: false, erro: 'A categoria "Mercado" já existe.' } : { ok: true, nome }; };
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

// ─── Nova categoria ───────────────────────────────────────

test('pedido de categoria nova é reconhecido nas formas usuais', () => {
  assert.deepStrictEqual(bot.lerNovaCategoria('nova categoria Pets'), { nome: 'Pets' });
  assert.deepStrictEqual(bot.lerNovaCategoria('Nova Categoria: Ajuda pais'), { nome: 'Ajuda pais' });
  assert.deepStrictEqual(bot.lerNovaCategoria('/novacategoria@mpfinance_pablo_bot Pets'), { nome: 'Pets' });
  assert.deepStrictEqual(bot.lerNovaCategoria('nova categoria'), { nome: '' });
  assert.strictEqual(bot.lerNovaCategoria('24,55 nova categoria'), null);
  assert.strictEqual(bot.lerNovaCategoria('Mercado'), null);
});

test('mensagem "nova categoria" cria a categoria e não vira gasto', async () => {
  const b = botFalso();
  const antes = linhas.size;
  await bot.aoReceberMensagem(b, msg('nova categoria Pets', 70));
  await bot.aoReceberMensagem(b, msg('nova categoria Mercado', 71));
  await bot.aoReceberMensagem(b, msg('nova categoria', 72));
  assert.deepStrictEqual(criadas, ['Pets', 'Mercado']);
  assert.strictEqual(linhas.size, antes);
  assert.match(b.enviados[0].text, /Categoria "Pets" criada/);
  assert.match(b.enviados[1].text, /já existe/);
  assert.match(b.enviados[2].text, /Faltou o nome/);
});

test('botão antigo vale pelo texto, mesmo se a lista mudou de ordem', async () => {
  const b = botFalso();
  await bot.aoReceberMensagem(b, msg('9,90 pão', 80));
  const linha = [...linhas.keys()].pop();
  // A mensagem foi enviada quando "Comida fora" era o índice 1; hoje o índice 1 é "Mercado".
  const teclado = { inline_keyboard: [[{ text: 'Comida fora', callback_data: `c|${linha}|1` }]] };
  await bot.aoTocarBotao(b, { id: 'q9', data: `c|${linha}|1`, message: { message_id: 90, chat: { id: -100 }, reply_markup: teclado } });
  assert.strictEqual(linhas.get(linha).categoria, 'Comida fora');
});

test('nome de categoria é validado', () => {
  const v = inbox.validarNomeCategoria;
  assert.deepStrictEqual(v('  Pets  e  bichos ', ['Mercado']), { nome: 'Pets e bichos' });
  assert.ok(v('mercado', ['Mercado']).erro.includes('já existe'));
  assert.ok(v('', []).erro);
  assert.ok(v('=SOMA(A1)', []).erro);
  assert.ok(v('Com "aspas"', []).erro);
  assert.ok(v('x'.repeat(31), []).erro);
});

test('categorias são localizadas com a linha, entre Provisionado e Investimentos', () => {
  const colA = ['', 'Receita', 'Investimentos', 'Provisionado', '', 'Moradia', '', 'Outros', '', '', 'Investimentos', 'ETF'];
  assert.deepStrictEqual(inbox.localizarCategorias(colA), [{ nome: 'Moradia', linha: 6 }, { nome: 'Outros', linha: 8 }]);
});

test('fórmulas da categoria nova usam o nome novo e a coluna inteira', () => {
  const modelo = [
    ['', '', '=SUMIF(Extrato!AY13:AY1056;"Outros";Extrato!AW13:AW1056)', '=SUMIF(\n Extrato!BJ3:BJ900 ; "Outros" ; Extrato!BH3:BH900)', 12],
    ['', '', '=F56/F13', '=G56/G13'],
  ];
  assert.deepStrictEqual(inbox.montarFormulasCategoria('Pets', 'Outros', modelo), [
    ['', '', '=SUMIF(Extrato!AY3:AY;"Pets";Extrato!AW3:AW)', '=SUMIF(Extrato!BJ3:BJ;"Pets";Extrato!BH3:BH)', ''],
    ['', '', '=F56/F13', '=G56/G13'],
  ]);
});

test('faixas e pedidos do batchUpdate', () => {
  assert.deepStrictEqual(inbox.agruparFaixas([5, 3, 4, 9]), [[3, 5], [9, 9]]);
  const pedidos = inbox.montarPedidosNovaCategoria({
    nome: 'Pets',
    dashboard: { sheetId: 0, colunas: 26 },
    extrato: { sheetId: 7 },
    modelo: { nome: 'Outros', linha: 56 },
    altura: 2,
    formulas: [['', '=SUMIF(Extrato!AY3:AY;"Pets";Extrato!AW3:AW)'], ['', '=C56/C13']],
    listaNova: ['Moradia', 'Pets', 'Outros'],
    validacoes: [{ coluna: 50, faixas: [[3, 400]] }, { coluna: 127, faixas: [[3, 10], [20, 21]] }],
  });
  assert.deepStrictEqual(pedidos[0].insertDimension.range, { sheetId: 0, dimension: 'ROWS', startIndex: 55, endIndex: 57 });
  assert.strictEqual(pedidos[1].copyPaste.source.startRowIndex, 57);
  assert.strictEqual(pedidos[1].copyPaste.destination.startRowIndex, 55);
  assert.strictEqual(pedidos[2].updateCells.rows[0].values[0].userEnteredValue.stringValue, 'Pets');
  assert.deepStrictEqual(pedidos[2].updateCells.rows[1].values[2], { userEnteredValue: { formulaValue: '=C56/C13' } });
  assert.ok(pedidos[3].mergeCells);
  const listas = pedidos.filter(p => p.setDataValidation);
  assert.strictEqual(listas.length, 3);
  assert.deepStrictEqual(listas[2].setDataValidation.range, { sheetId: 7, startRowIndex: 19, endRowIndex: 21, startColumnIndex: 127, endColumnIndex: 128 });
  assert.deepStrictEqual(listas[0].setDataValidation.rule.condition.values.map(v => v.userEnteredValue), ['Moradia', 'Pets', 'Outros']);
});

test('blocos do Dashboard são achados pelos rótulos', () => {
  const { localizarBlocos, linhasDeCategorias } = require('../services/sheets');
  const rows = [[''], ['Receita'], ['Objetivos'], ['Investimentos'], ['Provisionado'], [], ['Moradia', '1'], [], ['Pets', '2'], [], [], ['Investimentos'], ['ETF'], [], ['Objetivos']];
  assert.deepStrictEqual(localizarBlocos(rows), { provisionado: 4, investimentos: 11, objetivos: 14 });
  assert.deepStrictEqual(linhasDeCategorias(rows).map(r => r[0]), ['Moradia', 'Pets']);
});

// ─── Valor com ou sem centavos, e gasto contado na hora ───

test('valor é aceito com ou sem centavos, no começo ou no fim', () => {
  const t = s => { const g = inbox.lerGasto(s); return g && g.texto; };
  assert.strictEqual(t('9 café'), '9,00 café');
  assert.strictEqual(t('9,00 café'), '9,00 café');
  assert.strictEqual(t('9,5 café'), '9,50 café');
  assert.strictEqual(t('24.55 café'), '24,55 café');
  assert.strictEqual(t('R$ 1.234,5 mercado do mês'), '1234,50 mercado do mês');
  assert.strictEqual(t('1.234 notebook'), '1234,00 notebook');
  assert.strictEqual(t('café 9'), '9,00 café');
  assert.strictEqual(t('05/12 9 café'), '05/12 9,00 café');
  assert.strictEqual(t('3x 24 tênis #Despesas essenciais'), '3x 24,00 tênis #Despesas essenciais');
  assert.deepStrictEqual(inbox.lerGasto('3x 24 tênis'), { texto: '3x 24,00 tênis', valor: 24, descricao: 'tênis', parcelas: 3, data: '', tipo: '' });
  assert.strictEqual(t('9'), null);
  assert.strictEqual(t('oi tudo bem'), null);
  assert.strictEqual(t('Mercado'), null);
  assert.strictEqual(t('nova categoria Pets'), null);
});

test('"9 café" no grupo vira gasto no formato do script', async () => {
  const b = botFalso();
  await bot.aoReceberMensagem(b, msg('9 café', 95));
  assert.strictEqual([...linhas.values()].pop().texto, '9,00 café');
  assert.match(b.enviados[0].text, /9,00 café/);
});

test('gasto sem categoria é pendente em qualquer etapa; com categoria ou antigo, não', () => {
  const l = (status, cat, id = 'x-1') => ['2026-12-06', '1,00 a', '-1', 'G', 'P', '1', status, '', '', '', '', '', 'Despesas Extras', cat, id];
  assert.ok(inbox.linhaPendente(l('new', '')));
  assert.ok(inbox.linhaPendente(l('done', '')));
  assert.ok(inbox.linhaPendente(l('awaiting_category', '')));
  assert.ok(!inbox.linhaPendente(l('done', 'Mercado')));
  assert.ok(!inbox.linhaPendente(l('cancelado', '')));
  assert.ok(!inbox.linhaPendente(l('error', '')));
  assert.ok(!inbox.linhaPendente(l('done', '', '')));
});

test('categoria tardia acha o gasto no Extrato, com parcelas, e poupa o resto', () => {
  const cab = ['Receita', 'Valor', 'Data da despesa', 'Descrição', 'Valor', 'Tipo de despesa', 'Categoria', 'Descrição', 'Investimento', 'Valor', '',
    'Receita', 'Valor', 'Data da despesa', 'Descrição', 'Valor', 'Tipo de despesa', 'Categoria'];
  const linhasExtrato = [
    ['', '', '2026-12-06', 'Tênis 1/3', 'R$ 24,00', 'Despesas Extras', '', '', '', '', '', '', '', '2027-01-06', 'tênis 2/3', 'R$ 24,00', 'Despesas Extras'],
    ['', '', '2026-12-06', 'tênis', 'R$ 24,00', 'Despesas Extras', 'Lazer'],      // já tem categoria
    ['', '', '2026-12-06', 'tênis', 'R$ 30,00', 'Despesas Extras', ''],           // outro valor
    ['', '', '2026-03-01', 'tênis', 'R$ 24,00', 'Despesas Extras', ''],           // antigo demais
    ['', '', '', 'tênis novo', 'R$ 24,00', 'Despesas Extras', ''],                // outra descrição
  ];
  assert.deepStrictEqual(
    inbox.acharNoExtrato(cab, linhasExtrato, { descricao: 'tênis', valor: 24, desde: '2026-10-22' }),
    [{ linha: 3, coluna: 6 }, { linha: 3, coluna: 17 }],
  );
});

test('Apple Pay mostra o cartão quando ele vem no pedido', async () => {
  const b = botFalso();
  await bot.registrarCompraApplePay(b, { valor: '12,5', estabelecimento: 'Padaria', quem: 'Pablo', cartao: 'Latam Pass Itau Visa Infinite' });
  assert.match(b.enviados[0].text, /Apple Pay \(Pablo, Latam Pass Itau Visa Infinite\): 12,50 Padaria/);
});
