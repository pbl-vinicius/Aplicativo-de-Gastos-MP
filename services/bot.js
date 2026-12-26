/**
 * services/bot.js
 * Entrada de gastos pelo Telegram e pelo Apple Pay.
 *
 * - Mensagem no grupo com um valor ("24,55 café", "9 café") vira um gasto, que já
 *   conta no mês, e o bot responde com um botão por categoria.
 * - Cada botão carrega o número da linha do gasto, então dá para ter vários gastos
 *   pendentes ao mesmo tempo e categorizar em qualquer ordem.
 * - As categorias vêm da fonte de dados (services/fonte.js), sem lista fixa no código.
 * - Com o banco ligado, também entende o vale (VA e VR): "saldo va 620" e "45 mercado va".
 * - O Apple Pay entra por POST /api/applepay (ver routes/api.js) e segue o mesmo caminho.
 *
 * Só fica ativo com BOT_NO_APP=true. Sem isso o app não recebe mensagens do Telegram
 * (quem recebe é o cenário do Make) e continua só enviando alertas.
 */

const { randomUUID } = require('node:crypto');
const fonte = require('./fonte');
const {
  getCategorias, montarTextoGasto, registrarGasto, definirCategoria, ultimaLinhaAguardando,
  criarCategoria, lerGasto,
} = fonte;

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

  // "saldo vr 620" atualiza o vale; "vr 45 mercado" ou "45 mercado vr" é compra paga com ele.
  if (fonte.noBanco && await tratarVR(bot, msg, texto)) return;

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

// ─── VR ───────────────────────────────────────────────────

const reais = n => 'R$ ' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const diaMes = iso => iso.slice(8) + '/' + iso.slice(5, 7);

// Uma linha sobre o fôlego do vale, para fechar as respostas do bot.
function fraseDoVR(vr) {
  if (!vr || vr.saldo === null) return '';
  if (vr.estado === 'acabou') return `O vale acabou. O próximo cai em ${diaMes(vr.proximoEm)}.`;
  if (vr.estado === 'acaba-antes') return `No ritmo atual acaba em ${diaMes(vr.acabaEm)}. Para durar até ${diaMes(vr.proximoEm)}, use até ${reais(vr.idealPorDia)} por dia.`;
  return `Para durar até ${diaMes(vr.proximoEm)}, use até ${reais(vr.idealPorDia)} por dia.`;
}

async function tratarVR(bot, msg, texto) {
  const m = /^(?:saldo\s+(?:do\s+)?(?:vr|va|vale)|(?:vr|va|vale)\s+saldo)\s*:?\s*(?:R\$\s*)?([\d.,]+)$/i.exec(texto);
  const responder = t => bot.sendMessage(msg.chat.id, t, { reply_to_message_id: msg.message_id });
  if (m) {
    const r = await fonte.informarSaldoVR(m[1] === '0' ? 0 : fonte.parseValor(m[1]));
    if (!r.ok) { await responder('⚠️ Não entendi o saldo. Exemplo: saldo va 620'); return true; }
    const { vr } = await fonte.getContextoCompleto();
    await responder(`✅ Saldo do vale anotado. ${fraseDoVR(vr)}`.trim());
    return true;
  }
  const { texto: semVR, meio } = fonte.separarVR(texto);
  const gasto = meio === 'vr' ? lerGasto(semVR) : null;
  if (!gasto) return false;
  await registrarGasto({
    texto: gasto.texto, meio: 'vr', chatId: msg.chat.id, chatTitle: msg.chat.title,
    remetente: msg.from && msg.from.first_name, pendingId: `${msg.chat.id}-${msg.message_id}`, data: new Date(msg.date * 1000),
  });
  const { vr } = await fonte.getContextoCompleto();
  const saldo = vr && vr.saldo !== null ? ` Saldo: ${reais(vr.saldo)}. ${fraseDoVR(vr)}` : ' Mande "saldo va 620" para eu acompanhar quanto falta.';
  await responder(`✅ ${gasto.texto} no vale. Não entra no gasto do mês.${saldo}`);
  return true;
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
  // Com o banco, a compra é gravada mesmo se o Telegram estiver fora do ar: a categoria fica para depois.
  if (!fonte.noBanco && (!bot || !CHAT_ID)) throw new Error('Bot do Telegram não configurado.');
  const texto = montarTextoGasto(valor, estabelecimento);
  const pessoa = String(quem || '').trim() || 'Apple Pay';
  if (fonte.jaChegou) {
    const repetido = await fonte.jaChegou({ valor, estabelecimento, quem });
    if (repetido) return { linha: repetido, texto, repetido: true };
  }
  const numeroLinha = await registrarGasto({
    texto,
    chatId: CHAT_ID,
    chatTitle: 'Apple Pay',
    remetente: pessoa,
    pendingId: `applepay-${randomUUID()}`,
    meio: 'cartao',
  });
  // O cartão é opcional e só aparece na mensagem, para saber de onde saiu a compra.
  const nomeCartao = String(cartao || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const origem = nomeCartao ? `${pessoa}, ${nomeCartao}` : pessoa;
  const perguntar = async () => pedirCategoria(bot, CHAT_ID, numeroLinha, `💳 Apple Pay (${origem}): ${texto}`);
  if (fonte.noBanco) await perguntar().catch(err => console.error('[bot] compra gravada, mas a pergunta da categoria falhou:', err.message));
  else await perguntar();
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
  aoReceberMensagem, aoTocarBotao, registrarCompraApplePay, registrarHandlers, fraseDoVR,
};
