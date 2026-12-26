/**
 * services/telegram.js
 * Bot do Telegram para alertas diários e notificações inteligentes
 */

const TelegramBot = require('node-telegram-bot-api');
const cron = require('node-cron');
const fonte = require('./fonte');
const { getContextoCompleto } = fonte.noBanco ? fonte : require('./sheets');
const { avisosDoDia, resumoDaSemana } = require('./mensagens');
const { lerConfig, gravarConfig } = require('./db');
const { hojeISO } = require('./ciclo');
const { gerarInsightDiario, verificarAlertas } = require('./claude');
const { getBillingMonth, getDiasDecorridos } = require('./ciclo');
const { botAtivo, registrarHandlers } = require('./bot');

let bot = null;
const CHAT_ID = process.env.TELEGRAM_GROUP_CHAT_ID;

/**
 * Inicializa o bot do Telegram
 */
function initBot() {
  if (!process.env.TELEGRAM_BOT_TOKEN) {
    console.log('⚠️  TELEGRAM_BOT_TOKEN não configurado — alertas Telegram desativados.');
    return;
  }

  bot = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, { polling: false });
  console.log('✅ Bot do Telegram iniciado');

  agendarAlertas();
  ativarEntradaDeGastos();
}

/**
 * Liga a entrada de gastos pelo Telegram (mensagens e botões de categoria).
 * Só acontece com BOT_NO_APP=true, porque um bot só pode ter um webhook: ao ligar aqui,
 * o Telegram para de avisar o cenário do Make. Para voltar ao Make, tire a variável e
 * salve de novo o webhook no cenário.
 */
function ativarEntradaDeGastos() {
  if (!botAtivo()) {
    console.log('ℹ️  Entrada de gastos pelo app desligada (BOT_NO_APP != true).');
    return;
  }
  const base = String(process.env.PUBLIC_URL || '').replace(/\/+$/, '');
  const segredo = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!base || !segredo) {
    console.log('⚠️  BOT_NO_APP=true, mas faltam PUBLIC_URL ou TELEGRAM_WEBHOOK_SECRET. Entrada de gastos desligada.');
    return;
  }
  registrarHandlers(bot);
  // Mostra no log qual bot é, para conferir que é o mesmo que está no grupo.
  bot.getMe()
    .then(eu => console.log(`🤖 Bot conectado: @${eu.username} (id ${eu.id})`))
    .catch(err => console.error('Erro ao identificar o bot:', err.message));
  bot.setWebHook(`${base}/api/telegram/webhook`, {
    secret_token: segredo,
    allowed_updates: ['message', 'callback_query'],
  })
    .then(() => console.log('✅ Entrada de gastos pelo Telegram ligada (webhook no app).'))
    .catch(err => console.error('Erro ao registrar webhook do Telegram:', err.message));
}

/**
 * Entrega ao bot uma atualização recebida pelo webhook.
 */
function processarAtualizacao(update) {
  if (bot && botAtivo()) bot.processUpdate(update);
}

function getBot() {
  return bot;
}

/**
 * Envia uma mensagem para o grupo
 */
async function enviarMensagem(texto) {
  if (!bot || !CHAT_ID) return;
  try {
    await bot.sendMessage(CHAT_ID, texto, { parse_mode: 'HTML' });
  } catch (err) {
    console.error('Erro ao enviar mensagem Telegram:', err.message);
  }
}

/**
 * Agenda os alertas automáticos via cron
 */
function agendarAlertas() {
  // Resumo diário — todo dia às 21h no horário de Brasília.
  // O fuso é definido na opção timezone abaixo, então o horário aqui já é o local.
  cron.schedule('0 21 * * *', async () => {
    console.log('📊 Gerando resumo diário...');
    try {
      const ctx = await getContextoCompleto(getBillingMonth());
      const insight = await gerarInsightDiario(ctx);
      await enviarMensagem(`📊 <b>Resumo do dia — M&P Finance</b>\n\n${insight}`);
    } catch (err) {
      console.error('Erro no resumo diário:', err.message);
    }
  }, { timezone: 'America/Sao_Paulo' });

  // Verificação de alertas — todo dia às 12h
  cron.schedule('0 12 * * *', async () => {
    try {
      const ctx = await getContextoCompleto(getBillingMonth());
      if (fonte.noBanco) {
        // Avisos calculados pelo app, só quando algo muda: ver services/mensagens.js.
        const enviados = await lerConfig('avisosEnviados', {});
        const { mensagens, registro } = avisosDoDia(ctx, enviados, hojeISO());
        for (const m of mensagens) await enviarMensagem(m);
        await gravarConfig('avisosEnviados', registro);
        return;
      }
      const { alertas } = await verificarAlertas(ctx);

      for (const alerta of alertas) {
        const emoji = alerta.tipo === 'danger' ? '🚨' : alerta.tipo === 'warning' ? '⚠️' : 'ℹ️';
        await enviarMensagem(`${emoji} <b>${alerta.titulo}</b>\n${alerta.mensagem}`);
      }
    } catch (err) {
      console.error('Erro na verificação de alertas:', err.message);
    }
  }, { timezone: 'America/Sao_Paulo' });

  // Relatório semanal — toda segunda-feira às 9h
  cron.schedule('0 9 * * 1', async () => {
    try {
      const ctx = await getContextoCompleto(getBillingMonth());
      if (fonte.noBanco) { await enviarMensagem(resumoDaSemana(ctx)); return; }
      const diasPassados = getDiasDecorridos();
      const mediaGastoDia = ctx.totalGasto / diasPassados;

      const msg = `
📅 <b>Relatório Semanal — M&P Finance</b>

💰 Receita: R$ ${fmt(ctx.receita)}
💸 Gasto até agora: R$ ${fmt(ctx.totalGasto)} (${Math.round(ctx.totalGasto / ctx.receita * 100)}% da receita)
📈 Média/dia: R$ ${fmt(mediaGastoDia)}
💚 Saldo restante: R$ ${fmt(ctx.saldoRestante)}

<b>Top categorias do mês:</b>
${Object.entries(ctx.categorias)
  .sort(([, a], [, b]) => b - a)
  .slice(0, 5)
  .map(([k, v]) => `  • ${k}: R$ ${fmt(v)}`)
  .join('\n')}

Bom início de semana! 🚀
`.trim();

      await enviarMensagem(msg);
    } catch (err) {
      console.error('Erro no relatório semanal:', err.message);
    }
  }, { timezone: 'America/Sao_Paulo' });

  console.log('⏰ Alertas agendados: resumo 21h, verificação 12h, relatório semanal segunda 9h');
}

/**
 * Envia um alerta imediato (chamado pelo endpoint da API)
 */
async function enviarAlertaImediato(titulo, mensagem, tipo = 'info') {
  const emoji = tipo === 'danger' ? '🚨' : tipo === 'warning' ? '⚠️' : '✅';
  await enviarMensagem(`${emoji} <b>${titulo}</b>\n${mensagem}`);
}

/**
 * Testa o bot enviando uma mensagem de boas-vindas
 */
async function testarBot() {
  await enviarMensagem(`
🤖 <b>M&P Finance Bot ativado!</b>

Olá Pablo e Mariana! Estou configurado e pronto para enviar:
  • 📊 Resumo diário às 21h
  • ⚠️ Alertas quando uma categoria extrapolar
  • 📅 Relatório semanal toda segunda às 9h

Vamos economizar juntos! 💪
`.trim());
}

// ─── Helpers ─────────────────────────────────────────────────

function fmt(n) {
  return Number(n || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

module.exports = { initBot, enviarMensagem, enviarAlertaImediato, testarBot, processarAtualizacao, getBot };
