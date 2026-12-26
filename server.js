/**
 * server.js — M&P Finance Backend
 * Node.js + Express
 */

require('dotenv').config();
const express = require('express');
const path = require('path');
const { initBot } = require('./services/telegram');
const db = require('./services/db');

const app = express();
const PORT = process.env.PORT || 3000;

// ─── Middlewares ─────────────────────────────────────────
app.use(express.json());
// Sem banco, o app mostra a página do modo antigo, que lê a planilha.
const PAGINA = path.join(__dirname, 'public', db.ativo() ? 'index.html' : 'planilha.html');
app.get('/', (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(PAGINA); });
// A página sempre confere se há versão nova (fontes e ícones seguem em cache).
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders(res, arquivo) {
    if (arquivo.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
  },
}));

// ─── Rotas da API ────────────────────────────────────────
const apiRouter = require('./routes/api');
app.use('/api', apiRouter);

// ─── Frontend (SPA fallback) ─────────────────────────────
app.get('*', (req, res) => {
  res.sendFile(PAGINA);
});

// ─── Banco ───────────────────────────────────────────────
async function prepararBanco(tentativa = 1) {
  const { importarSeVazio, buscarAtrasados } = require('./services/importar');
  const espelho = require('./services/espelho');
  try {
    await db.iniciar();
    const r = await importarSeVazio();
    console.log(r ? `📥 Planilha importada: ${r.gastos} gastos e ${r.recorrentes} fixos.` : '🗄️  Banco pronto.');
    // A versão antiga pode ter lançado algo na planilha durante a troca.
    if (r) setTimeout(() => buscarAtrasados().then(n => console.log(`📥 Gastos atrasados trazidos: ${n}`)).catch(err => console.error('[importar] atrasados:', err.message)), 4 * 60 * 1000).unref();
    espelho.iniciar();
  } catch (err) {
    console.error(`[banco] tentativa ${tentativa} falhou:`, err.message);
    if (tentativa < 10) setTimeout(() => prepararBanco(tentativa + 1), 30 * 1000).unref();
  }
}

// ─── Start ───────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n🚀 M&P Finance rodando em http://localhost:${PORT}`);
  console.log(`📊 API disponível em http://localhost:${PORT}/api`);

  // Com o banco, primeiro traz a planilha (só na primeira vez) e depois liga o bot.
  (db.ativo() ? prepararBanco() : Promise.resolve()).finally(initBot);

  console.log('\nEndpoints disponíveis:');
  console.log('  GET  /api/health       — status do servidor');
  console.log('  GET  /api/dashboard    — dados do mês atual');
  console.log('  POST /api/chat         — chat com IA');
  console.log('  POST /api/chat/clear   — limpar histórico');
  console.log('  POST /api/simulate     — simular um gasto');
  console.log('  POST /api/telegram/test — testar bot Telegram\n');
});
