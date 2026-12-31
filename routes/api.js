/**
 * routes/api.js
 * Endpoints da API M&P Finance
 */

const express = require('express');
const router = express.Router();
const { getContextoCompleto, getExtrato } = require('../services/sheets');
const { acharAvisos } = require('../services/avisos');
const { acharSaidas, aplicarProvisoes, totalDe } = require('../services/previsao');
const { chat, clearHistory } = require('../services/claude');
const crypto = require('crypto');
const { enviarAlertaImediato, testarBot, processarAtualizacao, getBot } = require('../services/telegram');
const { botAtivo, registrarCompraApplePay } = require('../services/bot');
const inbox = require('../services/fonte');
const { getMetas, setMeta, deleteMeta } = inbox.noBanco ? inbox : require('../services/metas');

const { MESES, cicloAtual, mesAtual, somarMeses, nomeCurto, getBillingMonth, getDiasDecorridos, getDiasRestantes } = require('../services/ciclo');

// Cache simples para não bater na Sheets API a cada request
let ctxCache = null;
let ctxCacheTime = 0;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutos

async function getCtx() {
  if (inbox.noBanco) return inbox.getContextoCompleto(); // o banco é rápido e está sempre em dia
  if (ctxCache && Date.now() - ctxCacheTime < CACHE_TTL) return ctxCache;
  ctxCache = await getContextoCompleto(getBillingMonth());
  ctxCacheTime = Date.now();
  return ctxCache;
}

// ─── GET /api/dashboard ────────────────────────────────────
// Retorna resumo do mês atual para o frontend
router.get('/dashboard', async (req, res) => {
  try {
    const ctx = await getCtx();
    const diasRestantes = getDiasRestantes();
    const diasDecorridos = getDiasDecorridos();
    const limiteDiario = ctx.saldoRestante > 0 ? ctx.saldoRestante / diasRestantes : 0;
    const pctGasto = ctx.receita > 0 ? (ctx.totalGasto / ctx.receita) * 100 : 0;
    const totalDias = diasDecorridos + diasRestantes - 1;

    // Gasto real por categoria a partir do extrato (transação a transação)
    const gastoPorCategoria = {};
    (ctx.transacoes || []).forEach(t => {
      if (t.valor > 0 && t.categoria) {
        const cat = t.categoria.trim();
        gastoPorCategoria[cat] = (gastoPorCategoria[cat] || 0) + t.valor;
      }
    });

    // Meta implícita por categoria: média dos últimos 3 meses
    const mesIdx = MESES.indexOf(ctx.mesAtual);
    const prevMonths = ctx.mes
      ? [3, 2, 1].map(n => nomeCurto(somarMeses(ctx.mes, -n)))
      : MESES.slice(Math.max(0, mesIdx - 3), mesIdx);
    const metasCategorias = {};
    Object.keys(ctx.categoriasHistorico || {}).forEach(nome => {
      const vals = prevMonths
        .map(m => (ctx.categoriasHistorico[nome]?.[m] || 0))
        .filter(v => v > 0);
      metasCategorias[nome] = vals.length > 0
        ? Math.round(vals.reduce((s, v) => s + v, 0) / vals.length)
        : 0;
    });

    res.json({
      mes: ctx.mesAtual,
      receita: ctx.receita,
      despesasFixas: ctx.despesasFixas,
      despesasEssenciais: ctx.despesasEssenciais,
      despesasExtras: ctx.despesasExtras,
      despesasInesperadas: ctx.despesasInesperadas,
      torrar: ctx.torrar,
      objetivos: ctx.objetivos,
      investimentos: ctx.investimentos,
      totalGasto: ctx.totalGasto,
      provisoes: ctx.provisoes,
      balanco: ctx.balanco,
      metaEconomia: ctx.metaEconomia,
      saldoRestante: ctx.saldoRestante,
      limiteDiario: Math.round(limiteDiario),
      pctGasto: Math.round(pctGasto),
      diasRestantes,
      categorias: ctx.categorias,
      investimentosDetalhe: ctx.investimentosDetalhe,
      objetivosDetalhe: ctx.objetivosDetalhe,
      transacoes: ctx.transacoes,
      historico: ctx.historico,
      gastoPorCategoria,
      sugestoesMetas: metasCategorias,
      diasDecorridos,
      // Datas do ciclo da fatura (AAAA-MM-DD) e histórico por categoria, para os gráficos.
      cicloInicio: new Date(cicloAtual().inicio).toISOString().slice(0, 10),
      cicloFim: new Date(cicloAtual().fim).toISOString().slice(0, 10),
      categoriasHistorico: ctx.categoriasHistorico,
      // Só com o banco: previsão, semana, VR, plano e patrimônio.
      ...(ctx.noBanco ? Object.fromEntries(['noBanco', 'mes', 'rendas', 'metaPara', 'planejado', 'planejadas', 'previsao', 'semana', 'epoca', 'vr', 'comprasVR',
        'saidas', 'plano', 'ateAqui', 'aprendizados', 'notas', 'analise', 'contas', 'bens'].map(k => [k === 'mes' ? 'mesChave' : k, ctx[k]])) : {}),
    });
  } catch (err) {
    console.error('/api/dashboard error:', err.message);
    res.status(500).json({ error: 'Erro ao buscar os dados.' });
  }
});

// ─── POST /api/chat ────────────────────────────────────────
// Recebe uma pergunta e responde com IA
router.post('/chat', async (req, res) => {
  const { message, sessionId } = req.body;
  if (!message) return res.status(400).json({ error: 'Campo "message" obrigatório.' });

  try {
    const ctx = await getCtx();
    const resposta = await chat(message, ctx, sessionId || 'web');
    res.json({ resposta });
  } catch (err) {
    console.error('/api/chat error:', err.message);
    res.status(500).json({ error: 'Erro ao processar mensagem.' });
  }
});

// ─── POST /api/chat/clear ──────────────────────────────────
// Limpa o histórico de conversa
router.post('/chat/clear', (req, res) => {
  const { sessionId } = req.body;
  clearHistory(sessionId || 'web');
  res.json({ ok: true });
});

// ─── POST /api/simulate ────────────────────────────────────
router.post('/simulate', async (req, res) => {
  const { descricao } = req.body;
  const valor = Number(req.body.valor);
  if (!(valor > 0)) return res.status(400).json({ error: 'Campo "valor" obrigatório.' });

  try {
    const ctx = await getCtx();
    const diasRestantes = getDiasRestantes();

    const saldoAntes   = ctx.saldoRestante;
    const saldoDepois  = saldoAntes - valor;
    const limiteAntes  = saldoAntes  > 0 ? Math.round(saldoAntes  / diasRestantes) : 0;
    const limiteDepois = saldoDepois > 0 ? Math.round(saldoDepois / diasRestantes) : 0;
    const cortePorDia  = Math.round(valor / diasRestantes);
    const pctUsado     = Math.round(((ctx.totalGasto + valor) / ctx.receita) * 100);

    // Com a previsão do mês dá para dizer se a compra cabe na meta, e não só no saldo de hoje.
    if (ctx.previsao) {
      const sobra = ctx.previsao.sobraProjetada - valor;
      const previsao = { ...ctx.previsao, sobraProjetada: sobra, falta: Math.max(0, ctx.metaEconomia - sobra) };
      const { situacao, opcoes } = acharSaidas({ previsao, meta: ctx.metaEconomia });
      const cortar = opcoes.find(o => o.id === 'cortar');
      return res.json({
        descricao, valor, saldoAntes, saldoDepois, limiteAntes, limiteDepois, cortePorDia, diasRestantes, pctUsado,
        status: { ok: 'ok', atencao: 'warning', critico: 'danger' }[situacao],
        previstoAntes: ctx.previsao.sobraProjetada, previstoDepois: Math.round(sobra * 100) / 100, meta: ctx.metaEconomia,
        topCats: (cortar ? cortar.cortes : []).slice(0, 4).map(c => ({ nome: c.categoria, val: Math.round(c.semanaAntes), corte: Math.round(c.economia) })),
      });
    }

    let status;
    if (saldoDepois >= ctx.receita * 0.1)  status = 'ok';
    else if (saldoDepois >= 0)             status = 'warning';
    else                                   status = 'danger';

    const topCats = Object.entries(ctx.categorias || {})
      .filter(([, v]) => v > 0)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 3)
      .map(([nome, val]) => ({ nome, val: Math.round(val), corte: Math.round(val * 0.2) }));

    res.json({
      descricao, valor,
      saldoAntes, saldoDepois,
      limiteAntes, limiteDepois,
      cortePorDia, diasRestantes,
      pctUsado, status, topCats,
    });
  } catch (err) {
    console.error('/api/simulate error:', err.message);
    res.status(500).json({ error: 'Erro ao simular gasto.' });
  }
});

// ─── GET /api/metas ───────────────────────────────────────
router.get('/metas', async (req, res) => {
  try {
    res.json(await getMetas());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/metas ──────────────────────────────────────
router.post('/metas', async (req, res) => {
  const { categoria, valor } = req.body || {};
  if (!categoria || typeof categoria !== 'string') {
    return res.status(400).json({ error: 'categoria obrigatória' });
  }
  try {
    const v = parseFloat(valor);
    const metas = await setMeta(categoria.trim(), isNaN(v) || v <= 0 ? 0 : Math.round(v));
    res.json(metas);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── DELETE /api/metas/:categoria ─────────────────────────
router.delete('/metas/:categoria', async (req, res) => {
  try {
    const metas = await deleteMeta(decodeURIComponent(req.params.categoria));
    res.json(metas);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/telegram/test ──────────────────────────────
// Envia mensagem de teste no Telegram
router.post('/telegram/test', async (req, res) => {
  try {
    await testarBot();
    res.json({ ok: true, message: 'Mensagem enviada no grupo!' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Compara segredos sem vazar o tamanho nem o ponto em que diferem.
function segredoConfere(recebido, esperado) {
  if (!esperado || typeof recebido !== 'string') return false;
  const a = crypto.createHash('sha256').update(recebido).digest();
  const b = crypto.createHash('sha256').update(esperado).digest();
  return crypto.timingSafeEqual(a, b);
}

// ─── POST /api/telegram/webhook ───────────────────────────
// Recebe as mensagens e os toques nos botões do Telegram.
// O Telegram manda o segredo no cabeçalho X-Telegram-Bot-Api-Secret-Token.
router.post('/telegram/webhook', (req, res) => {
  const recebido = req.get('X-Telegram-Bot-Api-Secret-Token');
  if (!botAtivo() || !segredoConfere(recebido, process.env.TELEGRAM_WEBHOOK_SECRET)) {
    return res.status(404).json({ error: 'Não encontrado.' });
  }
  // Responde na hora: o Telegram reenvia a atualização se demorar, o que duplicaria gastos.
  res.json({ ok: true });
  processarAtualizacao(req.body);
});

// ─── POST /api/applepay ───────────────────────────────────
// Chamado pela automação do app Atalhos a cada pagamento com Apple Pay.
// Corpo: { token, valor, estabelecimento, quem, cartao (opcional) }
router.post('/applepay', async (req, res) => {
  const { token, valor, estabelecimento, quem, cartao } = req.body || {};
  const confere = botAtivo() && segredoConfere(token, process.env.APPLEPAY_TOKEN);
  if (inbox.anotarCarteira) inbox.anotarCarteira(quem, confere).catch(err => console.error('[carteira]', err.message));
  if (!confere) return res.status(404).json({ error: 'Não encontrado.' });
  try {
    const resultado = await registrarCompraApplePay(getBot(), { valor, estabelecimento, quem, cartao });
    res.json({ ok: true, ...resultado });
  } catch (err) {
    console.error('/api/applepay error:', err.message);
    res.status(400).json({ error: err.message });
  }
});

// ─── POST /api/meta-economia ──────────────────────────────
// Muda a meta de economia do mês da fatura atual, direto na planilha. Corpo: { valor }
router.post('/meta-economia', async (req, res) => {
  const bruto = (req.body || {}).valor;
  const valor = typeof bruto === 'string' ? Number(bruto.replace(/\./g, '').replace(',', '.')) : Number(bruto);
  if (bruto == null || bruto === '' || !Number.isFinite(valor) || valor < 0) return res.status(400).json({ error: 'Valor inválido.' });
  try {
    const mes = inbox.noBanco ? mesAtual() : getBillingMonth();
    const r = await inbox.definirMetaEconomia(mes, valor);
    if (!r.ok) return res.status(400).json({ error: r.erro });
    ctxCache = null;
    ctxCacheTime = 0;
    res.json({ ok: true, mes, valor: r.valor });
  } catch (err) {
    console.error('/api/meta-economia error:', err.message);
    res.status(500).json({ error: 'Não consegui gravar a meta.' });
  }
});

// ─── GET /api/avisos ──────────────────────────────────────
// Lançamentos que parecem repetidos no mês da fatura, para conferir na planilha.
// Só leitura: nada é apagado nem alterado.
let avisosCache = null;
let avisosCacheTime = 0;
router.get('/avisos', async (req, res) => {
  try {
    if (inbox.noBanco) {
      const ctx = await getCtx();
      const passado = somarMeses(ctx.mes, -1);
      return res.json({ avisos: acharAvisos(ctx.transacoes, await inbox.transacoesDoMes(passado), {
        mes: ctx.mesAtual, mesAnterior: nomeCurto(passado), ano: Number(ctx.mes.slice(0, 4)),
      }) });
    }
    if (!avisosCache || Date.now() - avisosCacheTime > CACHE_TTL) {
      const ctx = await getCtx();
      const idx = MESES.indexOf(ctx.mesAtual);
      const anterior = idx > 0 ? await getExtrato(idx - 1) : [];
      avisosCache = acharAvisos(ctx.transacoes || [], anterior, {
        mes: ctx.mesAtual, mesAnterior: idx > 0 ? MESES[idx - 1] : '', ano: new Date(cicloAtual().fim).getUTCFullYear(),
      });
      avisosCacheTime = Date.now();
    }
    res.json({ avisos: avisosCache });
  } catch (err) {
    console.error('/api/avisos error:', err.message);
    res.json({ avisos: [] });
  }
});

// ─── Gastos sem categoria ─────────────────────────────────
// GET  /api/pendentes                  lista os gastos ainda sem categoria e as categorias
// POST /api/pendentes/:linha/categoria { categoria }  grava a categoria de um gasto
router.get('/pendentes', async (req, res) => {
  if (!botAtivo()) return res.json({ pendentes: [], categorias: [] });
  try {
    const [pendentes, categorias] = await Promise.all([inbox.listarPendentes(), inbox.getCategorias()]);
    res.json({ pendentes, categorias });
  } catch (err) {
    console.error('/api/pendentes error:', err.message);
    res.status(500).json({ error: 'Não consegui ler os gastos pendentes.' });
  }
});

router.post('/pendentes/:linha/categoria', async (req, res) => {
  if (!botAtivo()) return res.status(404).json({ error: 'Não encontrado.' });
  const linha = Number(req.params.linha);
  const pedida = String((req.body || {}).categoria || '').trim();
  if (!Number.isInteger(linha) || linha < 2) return res.status(400).json({ error: 'Gasto inválido.' });
  try {
    const categorias = await inbox.getCategorias();
    const categoria = categorias.find(c => c === pedida);
    if (!categoria) return res.status(400).json({ error: 'Categoria não encontrada.' });
    const resultado = await inbox.definirCategoria(linha, categoria);
    if (!resultado.ok) return res.status(409).json({ error: 'Esse gasto já estava categorizado.' });
    ctxCache = null;
    ctxCacheTime = 0;
    res.json({ ok: true, texto: resultado.texto, categoria });
  } catch (err) {
    console.error('/api/pendentes categoria error:', err.message);
    res.status(500).json({ error: 'Não consegui gravar a categoria.' });
  }
});

// ─── POST /api/gastos ─────────────────────────────────────
// Lança um gasto pelo app. Corpo: { valor, descricao, categoria (opcional), quem (opcional) }
// Entra na Inbox Bot igual a um gasto do Telegram; o script da planilha leva para o Extrato.
router.post('/gastos', async (req, res) => {
  const { valor, descricao, categoria, quem, parcelas, meio, evento, data } = req.body || {};
  try {
    let texto;
    try { texto = inbox.montarTextoGasto(valor, descricao); }
    catch { return res.status(400).json({ error: 'Valor inválido.' }); }
    const n = Number(parcelas) || 1;
    if (!Number.isInteger(n) || n < 1 || n > 48) return res.status(400).json({ error: 'Número de parcelas inválido.' });
    if (n > 1) texto = `${n}x ${texto}`;
    const pedida = String(categoria || '').trim();
    let escolhida = '';
    if (pedida) {
      escolhida = (await inbox.getCategorias()).find(c => c === pedida);
      if (!escolhida) return res.status(400).json({ error: 'Categoria não encontrada.' });
    }
    const linha = await inbox.registrarGasto({
      texto,
      chatTitle: 'App',
      remetente: String(quem || '').replace(/\s+/g, ' ').trim().slice(0, 30) || 'App',
      pendingId: `app-${crypto.randomUUID()}`,
      ...(inbox.noBanco ? {
        meio: meio === 'vr' ? 'vr' : 'cartao', evento: String(evento || '').trim().slice(0, 40),
        data: /^\d{4}-\d{2}-\d{2}$/.test(data || '') ? new Date(data + 'T15:00:00Z') : undefined,
      } : {}),
    });
    if (escolhida) await inbox.definirCategoria(linha, escolhida);
    ctxCache = null;
    ctxCacheTime = 0;
    res.json({ ok: true, linha, texto, categoria: escolhida });
  } catch (err) {
    console.error('/api/gastos error:', err.message);
    res.status(500).json({ error: 'Não consegui gravar o gasto.' });
  }
});

// ─── Categorias ───────────────────────────────────────────
// GET  /api/categorias          lista as categorias (vêm do Dashboard)
// POST /api/categorias { nome } cria uma categoria nova na planilha
router.get('/categorias', async (req, res) => {
  try {
    res.json({ categorias: await inbox.getCategorias() });
  } catch (err) {
    console.error('/api/categorias error:', err.message);
    res.status(500).json({ error: 'Não consegui ler as categorias.' });
  }
});

router.post('/categorias', async (req, res) => {
  try {
    const resultado = await inbox.criarCategoria((req.body || {}).nome);
    if (!resultado.ok) return res.status(400).json({ error: resultado.erro });
    ctxCache = null;
    ctxCacheTime = 0;
    res.json({ ok: true, nome: resultado.nome, categorias: await inbox.getCategorias({ forcar: true }) });
  } catch (err) {
    console.error('/api/categorias criar error:', err.message);
    res.status(500).json({ error: 'Não consegui criar a categoria.' });
  }
});

// ─── Só com o banco: editar, fixos, VR, plano e patrimônio ─
// Cada rota chama uma função que devolve { ok } ou { ok: false, erro }.
if (inbox.noBanco) {
  const mudar = fn => async (req, res) => {
    try {
      const id = req.params.id === undefined ? undefined : Number(req.params.id);
      if (id !== undefined && !(Number.isInteger(id) && id > 0)) return res.status(400).json({ error: 'Item inválido.' });
      const r = await fn(req.body || {}, id);
      if (r && r.ok === false) return res.status(400).json({ error: r.erro });
      res.json(r || { ok: true });
    } catch (err) {
      console.error(`${req.method} ${req.path} error:`, err.message);
      res.status(500).json({ error: 'Não consegui gravar.' });
    }
  };
  router.patch('/gastos/:id', mudar((b, id) => inbox.editarGasto(id, b)));
  router.delete('/gastos/:id', mudar((b, id) => inbox.apagarGasto(id)));
  router.post('/gastos/:id/restaurar', mudar((b, id) => inbox.restaurarGasto(id)));

  router.get('/meses/:mes', async (req, res) => {
    try {
      if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(req.params.mes)) return res.status(400).json({ error: 'Mês inválido.' });
      const m = await inbox.mesDoBanco(req.params.mes);
      const linhas = aplicarProvisoes(m.linhas).linhas.filter(t => t.valor !== 0);
      res.json({ mes: m.mes, receita: m.receita, rendas: m.rendas.map(r => ({ id: r.recorrenteId, nome: r.descricao, valor: r.valor })), meta: m.meta, transacoes: linhas, vr: m.vr, total: totalDe(m.linhas) });
    } catch (err) {
      console.error('/api/meses error:', err.message);
      res.status(500).json({ error: 'Não consegui ler esse mês.' });
    }
  });

  router.get('/recorrentes', mudar(async () => ({ mes: mesAtual(), itens: await inbox.listarRecorrentes() })));
  router.post('/recorrentes', mudar(b => inbox.salvarRecorrente({ ...b, id: undefined })));
  router.patch('/recorrentes/:id', mudar((b, id) => inbox.salvarRecorrente({ ...b, id })));
  router.post('/recorrentes/:id/cancelar', mudar((b, id) => inbox.marcarCancelar(id, b.cancelar)));
  router.post('/recorrentes/:id/comprado', mudar((b, id) => inbox.marcarComprado(id, b.comprado)));
  router.delete('/recorrentes/:id', mudar((b, id) => inbox.encerrarRecorrente(id)));

  router.post('/vr/saldo', mudar(b => inbox.informarSaldoVR(b.valor)));
  router.post('/vr', mudar(b => inbox.mudarVR(b)));

  router.post('/notas', mudar(b => inbox.mudarNotas(b)));
  router.post('/analise', mudar(b => inbox.mudarAnalise(b)));
  router.post('/contas/pagar', mudar(b => inbox.pagarConta(b)));
  router.post('/contas/desfazer', mudar(b => inbox.desfazerConta(b)));
  router.post('/contas/cartao', mudar(b => inbox.salvarCartao(b)));

  router.post('/planejadas', mudar(b => inbox.criarPlanejada(b)));
  router.patch('/planejadas/:id', mudar((b, id) => inbox.mudarPlanejada(id, b)));

  router.post('/plano', mudar(b => inbox.aplicarPlano(b.opcao)));
  router.delete('/plano', mudar(() => inbox.desfazerPlano()));

  router.post('/bens', mudar(b => inbox.salvarBem({ ...b, id: undefined })));
  router.patch('/bens/:id', mudar((b, id) => inbox.salvarBem({ ...b, id })));
  router.post('/bens/:id/guardado', mudar((b, id) => inbox.guardarPara({ ...b, id })));
  router.delete('/bens/:id', mudar((b, id) => inbox.apagarBem(id)));

  router.get('/carteira', mudar(async () => ({ pessoas: await inbox.estadoCarteira() })));
}

// ─── POST /api/cache/clear ────────────────────────────────
// Força recarregamento da planilha na próxima requisição
router.post('/cache/clear', (req, res) => {
  ctxCache = null;
  ctxCacheTime = 0;
  res.json({ ok: true });
});

// ─── GET /api/health ──────────────────────────────────────
// Verifica se o servidor está no ar
// Muda a cada publicação; o app compara para saber se precisa recarregar.
const VERSAO = process.env.RAILWAY_GIT_COMMIT_SHA || String(Date.now());
router.get('/versao', (req, res) => { res.json({ versao: VERSAO }); });

router.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

module.exports = router;
