// Testa as rotas de ponta a ponta, com a planilha trocada por dados de mentira.
const test = require('node:test');
// As compras inventadas são de dezembro de 2026: o relógio para nesse mês.
test.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-10T15:00:00Z') });
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');

process.env.BOT_NO_APP = 'true';
const sheets = require('../services/sheets');
const t = (data, descricao, valor) => ({ data, descricao, valor, tipo: 'Despesas Extras', categoria: '' });
sheets.getContextoCompleto = async mes => ({
  mesAtual: mes, receita: 20000, totalGasto: 9000, metaEconomia: 3000, saldoRestante: 8000,
  transacoes: [t('2026-11-09', 'Seguro 9/10', 339), t('2026-12-09', 'Seguro 9/10', 339), t('2026-11-24', 'Hoteis.com', 1885.74)],
  categoriasHistorico: {}, historico: {},
});
sheets.getExtrato = async () => [t('2026-11-09', 'Seguro 8/10', 339), t('2026-11-23', 'hotel', 1890)];
const inbox = require('../services/inbox');
const gravadas = [];
inbox.definirMetaEconomia = async (mes, valor) => { gravadas.push([mes, valor]); return { ok: true, valor }; };

const app = express();
app.use(express.json());
app.use('/api', require('../routes/api'));
let servidor, base;
test.before(() => new Promise(ok => { servidor = http.createServer(app).listen(0, () => { base = 'http://127.0.0.1:' + servidor.address().port; ok(); }); }));
test.after(() => servidor.close());

test('GET /api/avisos devolve os possíveis repetidos', async () => {
  const r = await (await fetch(base + '/api/avisos')).json();
  assert.deepStrictEqual(r.avisos.map(a => a.tipo), ['parecido-mes-anterior', 'parcela-repetida']);
});

test('POST /api/meta-economia grava a meta do mês da fatura', async () => {
  const res = await fetch(base + '/api/meta-economia', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ valor: 2500 }) });
  const r = await res.json();
  assert.strictEqual(res.status, 200);
  assert.strictEqual(r.valor, 2500);
  assert.strictEqual(gravadas.length, 1);
  assert.strictEqual(gravadas[0][1], 2500);
});

test('POST /api/meta-economia recusa valor inválido', async () => {
  for (const valor of [-1, 'abc', null]) {
    const res = await fetch(base + '/api/meta-economia', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ valor }) });
    assert.strictEqual(res.status, 400, String(valor));
  }
  assert.strictEqual(gravadas.length, 1);
});
