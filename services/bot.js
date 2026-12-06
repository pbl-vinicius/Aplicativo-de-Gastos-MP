/**
 * services/bot.js
 * Entrada de gastos pelo Telegram e pelo Apple Pay.
 *
 * - Mensagem no grupo com um valor ("24,55 café", "9 café") vira um gasto, que já
 *   conta no mês, e o bot responde com um botão por categoria.
 * - Cada botão carrega o número da linha do gasto, então dá para ter vários gastos
 *   pendentes ao mesmo tempo e categorizar em qualquer ordem.
 * - As categorias vêm do Dashboard da planilha (services/inbox.js): o que estiver lá
 *   aparece aqui, sem lista fixa no código.
 * - O Apple Pay entra por POST /api/applepay (ver routes/api.js) e segue o mesmo caminho.
 *
 * Só fica ativo com BOT_NO_APP=true. Sem isso o app não recebe mensagens do Telegram
 * (quem recebe é o cenário do Make) e continua só enviando alertas.
 */

const {
  getCategorias, montarTextoGasto, registrarGasto, definirCategoria, ultimaLinhaAguardando,
  criarCategoria, lerGasto,
} = require('./inbox');

const CHAT_ID = process.env.TELEGRAM_GROUP_CHAT_ID;
const PREFIXO = 'c'; // callback_data = "c|<linha da Inbox Bot>|<índice da categoria>"

function botAtivo() {
  return String(process.env.BOT_NO_APP || '').toLowerCase() === 'true';
}

function doGrupo(chatId) {
  return CHAT_ID && String(chatId) === String(CHAT_ID);
}

// Teclado com duas categorias por linha. O callback_data do Telegram tem limite de
// 64 bytes, por isso vai o índice da categoria e não o nome.
function montarTeclado(numeroLinha, categorias) {
  const linhas = [];
  for (let i = 0; i < categorias.length; i += 2) {
    linhas.push(categorias.slice(i, i + 2).map((nome, j) => ({
      text: nome,
      callback_data: `${PREFIXO}|${numeroLinha}|${i + j}`,
    })));
  }
  return { inline_keyboard: linhas };
}

function lerCallback(data) {
  const partes = String(data || '').split('|');
  if (partes.length !== 3 || partes[0] !== PREFIXO) return null;
  const linha = Number(partes[1]);
  const indice = Number(partes[2]);
  if (!Number.isInteger(linha) || linha < 2 || !Number.isInteger(indice) || indice < 0) return null;
  return { linha, indice };
}

// Reconhece o pedido de categoria nova. Devolve { nome } (nome pode vir vazio) ou null.
function lerNovaCategoria(texto) {
  const m = /^\/?nova[\s_]?categoria(?:@\w+)?(?:\s*:)?(?:\s+(.*))?$/i.exec(String(texto || '').trim());
  return m ? { nome: (m[1] || '').trim() } : null;
}

// Nome escrito no botão que foi tocado. Vale mais que o índice: se uma categoria for
// criada depois que a mensagem foi enviada, os índices mudam, mas o texto do botão não.
function nomeDoBotao(msg, data) {
  const teclado = (msg && msg.reply_markup && msg.reply_markup.inline_keyboard) || [];
  for (const linha of teclado) {
    for (const botao of linha) {
      if (botao.callback_data === data) return botao.text;
    }
  }
  return null;
}

async function pedirCategoria(bot, chatId, numeroLinha, cabecalho, opcoes = {}) {
  const categorias = await getCategorias();
  return bot.sendMessage(chatId, `${cabecalho}\nQual a categoria?`, {
    reply_markup: montarTeclado(numeroLinha, categorias),
    ...opcoes,
  });
}

// ─── Mensagens do grupo ───────────────────────────────────

async function aoReceberMensagem(bot, msg) {
  if (!msg || !msg.text || !doGrupo(msg.chat && msg.chat.id)) return;
  const texto = msg.text.trim();
  if (!texto) return;

  // "nova categoria Pets" ou "/novacategoria Pets" cria a categoria na planilha.
  const pedido = lerNovaCategoria(texto);
  if (pedido) {
    const resultado = pedido.nome
      ? await criarCategoria(pedido.nome)
      : { ok: false, erro: 'Faltou o nome. Exemplo: nova categoria Pets' };
    await bot.sendMessage(msg.chat.id, resultado.ok
      ? `✅ Categoria "${resultado.nome}" criada. Ela já aparece nos botões dos próximos gastos.`
      : `⚠️ ${resultado.erro}`, { reply_to_message_id: msg.message_id });
    return;
  }
  if (texto.startsWith('/')) return;

  // Começa (ou termina) com um valor: é um gasto. "9 café" e "9,00 café" valem igual.
  const gasto = lerGasto(texto);
  if (gasto) {
    const numeroLinha = await registrarGasto({
      texto: gasto.texto,
      chatId: msg.chat.id,
      chatTitle: msg.chat.title,
      remetente: msg.from && msg.from.first_name,
      messageId: msg.message_id,
      pendingId: `${msg.chat.id}-${msg.message_id}`,
      data: new Date(msg.date * 1000),
    });
    await pedirCategoria(bot, msg.chat.id, numeroLinha, `🧾 ${gasto.texto}`, {
      reply_to_message_id: msg.message_id,
    });
    return;
  }

  // Compatibilidade com o jeito antigo: digitar o nome da categoria vale para o
  // gasto pendente mais recente.
  const categorias = await getCategorias();
  const categoria = categorias.find(c => c.toLowerCase() === texto.toLowerCase());
  if (!categoria) return;
  const numeroLinha = await ultimaLinhaAguardando(msg.chat.id);
  if (!numeroLinha) return;
  const resultado = await definirCategoria(numeroLinha, categoria);
  if (resultado.ok) {
    await bot.sendMessage(msg.chat.id, `✅ ${resultado.texto} · ${categoria}`);
  }
}

// ─── Toque em um botão de categoria ───────────────────────

async function aoTocarBotao(bot, query) {
  const dados = lerCallback(query && query.data);
  const msg = query && query.message;
  if (!dados || !msg || !doGrupo(msg.chat && msg.chat.id)) {
    if (query && query.id) await bot.answerCallbackQuery(query.id).catch(() => {});
    return;
  }

  const categorias = await getCategorias();
  const noBotao = nomeDoBotao(msg, query.data);
  const categoria = noBotao ? categorias.find(c => c === noBotao) : categorias[dados.indice];
  if (!categoria) {
    await bot.answerCallbackQuery(query.id, { text: 'Categoria não encontrada. Tente de novo.' });
    return;
  }

  const resultado = await definirCategoria(dados.linha, categoria);
  const ondeEditar = { chat_id: msg.chat.id, message_id: msg.message_id };
  if (resultado.ok) {
    await bot.answerCallbackQuery(query.id, { text: categoria });
    await bot.editMessageText(`✅ ${resultado.texto} · ${categoria}`, ondeEditar);
  } else {
    // Já tinha sido categorizado: só tira os botões e mostra como ficou.
    await bot.answerCallbackQuery(query.id, { text: 'Esse gasto já estava categorizado.' });
    const sufixo = resultado.categoria ? ` · ${resultado.categoria}` : '';
    await bot.editMessageText(`✅ ${resultado.texto}${sufixo}`, ondeEditar).catch(() => {});
  }
}

// ─── Apple Pay ────────────────────────────────────────────

// Chamado pelo endpoint do Apple Pay. Cria o gasto e manda os botões no grupo.
async function registrarCompraApplePay(bot, { valor, estabelecimento, quem, cartao }) {
  if (!bot || !CHAT_ID) throw new Error('Bot do Telegram não configurado.');
  const texto = montarTextoGasto(valor, estabelecimento);
  const pessoa = String(quem || '').trim() || 'Apple Pay';
  const numeroLinha = await registrarGasto({
    texto,
    chatId: CHAT_ID,
    chatTitle: 'Apple Pay',
    remetente: pessoa,
    pendingId: `applepay-${Date.now()}`,
  });
  // O cartão é opcional e só aparece na mensagem, para saber de onde saiu a compra.
  const nomeCartao = String(cartao || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const origem = nomeCartao ? `${pessoa}, ${nomeCartao}` : pessoa;
  await pedirCategoria(bot, CHAT_ID, numeroLinha, `💳 Apple Pay (${origem}): ${texto}`);
  return { linha: numeroLinha, texto };
}

// ─── Ligação com o bot ────────────────────────────────────

function registrarHandlers(bot) {
  const seguro = fn => (...args) => fn(bot, ...args).catch(err => {
    console.error('[bot] erro ao tratar atualização:', err.message);
  });
  bot.on('message', seguro(aoReceberMensagem));
  bot.on('callback_query', seguro(aoTocarBotao));
}

module.exports = {
  botAtivo, montarTeclado, lerCallback, lerNovaCategoria, nomeDoBotao,
  aoReceberMensagem, aoTocarBotao, registrarCompraApplePay, registrarHandlers,
};
