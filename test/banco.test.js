// O app no modo banco, de ponta a ponta: importação, gastos, mês, plano, rotas, bot e cópia na planilha.
// Usa um Postgres em memória e uma planilha inventada (test/apoio/banco.js).
const test = require('node:test');
const { mock } = test;
const assert = require('node:assert');
const http = require('node:http');

process.env.TELEGRAM_GROUP_CHAT_ID = '-100';
process.env.BOT_NO_APP = 'true';
process.env.APPLEPAY_TOKEN = 'segredo-de-teste';

const { pararRelogio, planilha, SEMENTE, novoBanco, fecharBanco } = require('./apoio/banco');

const PLANILHA = planilha({
  // Início de 2026 e, por cima, o que o script antigo já tinha lançado do ano novo.
  Jan: [['2026-01-10', 'Mercado antigo', 200, 'Mercado'], ['2026-12-28', 'Padaria', 25, 'Comida fora'], ['2027-01-05', 'Sofá 2/3', 300, 'Moradia']],
  Out: [...Array.from({ length: 8 }, () => ['2026-10-17', 'cabelo', 45, 'Outros'])],
  Nov: [['2026-11-10', 'Restaurante', 100, 'Comida fora']],
  Dez: [
    ['', 'Aluguel', 3000, 'Moradia'], ['', 'Natal', 400, 'Outros'],
    ['⬇ Assinaturas ⬇'], ['', 'Streaming', 40, 'Lazer'],
    ['⬇ Provisionados ⬇'], ['', 'Mercado extra', 500, 'Mercado'],
    ['⬇ Parcelado ⬇'], ['', 'Carro 8/18', 1000, 'Outros'], ['', 'Curso 3/3', 90, 'Outros'],
    ['⬇ Gastos ⬇'], ['2026-12-05', 'Sofá 1/3', 300, 'Moradia'], ['2026-12-10', 'Tênis 1/2', 150, 'Outros'], [46360, 'Farmácia', '1.234,56', 'Categoria que não existe'],
  ],
});

let db, fonte, importar, base, servidor;
// O relógio fica parado no dia, mas anda um pouco a cada passo: a ordem dos lançamentos importa.
const pedir = async (metodo, caminho, corpo) => {
  mock.timers.tick(20);
  const res = await fetch(base + '/api' + caminho, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: corpo && JSON.stringify(corpo) });
  return { status: res.status, ...(await res.json()) };
};
const painel = () => pedir('GET', '/dashboard');
const perto = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.011, `${msg || ''} esperado ${b}, veio ${a}`);

test.before(async () => {
  pararRelogio();
  db = await novoBanco();
  fonte = require('../services/fonte');
  importar = require('../services/importar');
  assert.strictEqual(fonte.noBanco, true);
  await importar.importarSeVazio({ ler: async () => PLANILHA, semente: SEMENTE });
  const express = require('express'), app = express();
  app.use(express.json());
  app.use('/api', require('../routes/api'));
  servidor = http.createServer(app);
  await new Promise(ok => servidor.listen(0, ok));
  base = 'http://127.0.0.1:' + servidor.address().port;
});
test.after(async () => { servidor.closeAllConnections(); servidor.close(); await fecharBanco(); });

// ─── Importação ───────────────────────────────────────────

test('a importação separa 2026 do que já é do ano novo', async () => {
  const linhas = await db.q('SELECT mes, descricao, valor_c, origem, categoria FROM gastos ORDER BY id');
  const de = d => linhas.filter(l => l.descricao === d);
  assert.strictEqual(de('Mercado antigo')[0].mes, '2026-01');
  assert.strictEqual(de('Padaria')[0].mes, '2027-01');
  assert.strictEqual(de('Padaria')[0].origem, 'planilha');
  assert.strictEqual(de('cabelo').length, 1, 'repetição do script antigo entra uma vez');
  assert.deepStrictEqual([de('Farmácia')[0].valor_c, de('Farmácia')[0].categoria], [123456, '']);
  assert.strictEqual(de('Tênis 2/2')[0].mes, '2027-01', 'parcela que faltava é criada');
  assert.strictEqual(de('Sofá 2/3').length, 1, 'parcela já lançada não se repete');
});

test('os fixos de dezembro viram o molde do ano novo', async () => {
  const r = await db.q("SELECT descricao, tipo, inicio, fim, parcela_inicial, parcelas FROM recorrentes WHERE ref LIKE 'planilha-dez-%' ORDER BY id");
  assert.deepStrictEqual(r.map(x => [x.descricao, x.tipo]), [['Aluguel', 'fixos'], ['Streaming', 'assinaturas'], ['Mercado extra', 'provisionados'], ['Carro', 'parcelado']]);
  assert.deepStrictEqual({ ...r[3] }, { descricao: 'Carro', tipo: 'parcelado', inicio: '2027-01', fim: '2027-10', parcela_inicial: 9, parcelas: 18 });
});

test('importar de novo não faz nada e gasto atrasado entra uma vez', async () => {
  assert.strictEqual(await importar.importarSeVazio({ ler: async () => { throw new Error('não devia ler'); } }), null);
  const nova = JSON.parse(JSON.stringify(PLANILHA));
  nova.extrato[20] = ['2027-01-20', 'Chegou tarde', 10, '', 'Lazer'];
  assert.strictEqual(await importar.buscarAtrasados({ ler: async () => nova }), 1);
  assert.strictEqual(await importar.buscarAtrasados({ ler: async () => nova }), 0);
});

test('sem a semente nada é importado', async () => {
  const antes = await db.lerConfig('importado');
  await db.gravarConfig('importado', null);
  await assert.rejects(importar.importarSeVazio({ ler: async () => PLANILHA }), /SEMENTE_2027/);
  await db.gravarConfig('importado', antes);
});

// ─── O mês ────────────────────────────────────────────────

test('o painel soma renda, fixos e meta do mês', async () => {
  const d = await painel();
  assert.strictEqual(d.mesChave, '2027-02');
  assert.deepStrictEqual([d.cicloInicio, d.cicloFim], ['2027-01-25', '2027-02-21']);
  assert.strictEqual(d.receita, 10000, 'o bico acabou em janeiro');
  assert.strictEqual(d.metaEconomia, 1000);
  perto(d.totalGasto, 3000 + 40 + 500 + 1000);
  perto(d.saldoRestante, d.receita - d.metaEconomia - d.totalGasto);
  assert.ok(d.transacoes.some(t => t.descricao === 'Carro 10/18'));
});

test('compra real abate a provisão da mesma categoria', async () => {
  const antes = await painel();
  const { linha } = await pedir('POST', '/gastos', { valor: '200', descricao: 'feira', categoria: 'Mercado', quem: 'Pablo' });
  perto((await painel()).totalGasto, antes.totalGasto);
  await pedir('DELETE', `/gastos/${linha}`);
});

test('reserva, carro e casa mostram quanto já foi pago', async () => {
  const { bens } = await painel(), de = n => bens.find(b => b.nome === n);
  assert.strictEqual(de('Reserva').pct, 80);
  assert.deepStrictEqual([de('Carro').parcelas.pagas, de('Carro').parcelas.total], [9, 18]);
  perto(de('Carro').valor, 10000 + 9 * 1000);
  perto(de('Carro').alvo, 28000);
  // Uma mensal venceu em 25/01, depois da última atualização; a intermediária ainda não.
  assert.strictEqual(de('Casa').contadas, 1);
  perto(de('Casa').valor, 30800);
  assert.strictEqual(de('Casa').proximos[0].data, '2027-02-25');
});

test('casa separa o que foi pago do que está guardado, sem contar duas vezes', async () => {
  const casa = async () => (await painel()).bens.find(b => b.nome === 'Casa');
  const { id, chaves, proximos, valor } = await casa(), grande = proximos.find(p => !p.mensal);
  assert.ok(chaves.correcao > 0 && chaves.aFinanciar > chaves.valor, 'sem nada guardado, financia o saldo corrigido');
  await pedir('POST', '/bens', { tipo: 'investimento', nome: 'Caixinha', valor: 10000 });
  const caixinha = async () => (await painel()).bens.find(b => b.nome === 'Caixinha'), onde = (await caixinha()).id;

  assert.strictEqual((await pedir('POST', `/bens/${id}/guardado`, { para: 'parcelas', valor: 10001, onde })).status, 400, 'mais do que há na caixinha');
  assert.strictEqual((await pedir('POST', `/bens/${id}/guardado`, { para: 'outra', valor: 1 })).status, 400);
  await pedir('POST', `/bens/${id}/guardado`, { para: 'parcelas', valor: 4000, onde });
  assert.strictEqual((await pedir('POST', `/bens/${id}/guardado`, { para: 'chaves', valor: 7000, onde })).status, 400, 'só restam 6000');
  await pedir('POST', `/bens/${id}/guardado`, { para: 'chaves', valor: 6000, onde });
  await pedir('POST', `/bens/${id}/guardado`, { para: 'fgts', valor: 20000 });

  const c = await casa();
  perto(c.valor, valor); // guardar não é pagar
  assert.deepStrictEqual([c.guardado.parcelas.valor, c.guardado.parcelas.lugar, c.guardado.fgts], [4000, 'Caixinha', 20000]);
  perto(c.proximos.find(p => !p.mensal).coberto, Math.min(4000, grande.valor));
  perto(c.chaves.aFinanciar, chaves.aFinanciar - 26000);
  assert.deepStrictEqual([(await caixinha()).valor, (await caixinha()).separado], [10000, 10000]);

  await pedir('DELETE', `/bens/${onde}`);
  assert.strictEqual((await casa()).guardado.parcelas.onde, null, 'sem a caixinha, o guardado continua');
  for (const para of ['parcelas', 'chaves', 'fgts']) await pedir('POST', `/bens/${id}/guardado`, { para, valor: null });
  assert.deepStrictEqual((await casa()).guardado, { parcelas: null, chaves: null, fgts: null });
});

// ─── Gastos ───────────────────────────────────────────────

test('lançar, editar, apagar e desfazer pelo app', async () => {
  const antes = (await painel()).saldoRestante;
  const { linha } = await pedir('POST', '/gastos', { valor: '45,90', descricao: 'cinema', categoria: 'Lazer', quem: 'Pablo' });
  perto((await painel()).saldoRestante, antes - 45.9);
  assert.strictEqual((await pedir('PATCH', `/gastos/${linha}`, { valor: '60' })).status, 200);
  perto((await painel()).saldoRestante, antes - 60);
  await pedir('PATCH', `/gastos/${linha}`, { data: '2027-01-20' });
  perto((await painel()).saldoRestante, antes, 'mudou para a fatura anterior');
  await pedir('PATCH', `/gastos/${linha}`, { data: '2027-02-09' });
  await pedir('DELETE', `/gastos/${linha}`);
  perto((await painel()).saldoRestante, antes);
  await pedir('POST', `/gastos/${linha}/restaurar`);
  perto((await painel()).saldoRestante, antes - 60);
  await pedir('DELETE', `/gastos/${linha}`);
  assert.strictEqual((await pedir('PATCH', `/gastos/${linha}`, { valor: '1' })).status, 400);
});

test('entradas inválidas são recusadas', async () => {
  for (const [m, c, corpo] of [
    ['POST', '/gastos', { valor: 'abc', descricao: 'x' }], ['POST', '/gastos', { valor: '10', descricao: 'x', parcelas: 99 }],
    ['POST', '/gastos', { valor: '10', descricao: 'x', categoria: 'Inexistente' }], ['PATCH', '/gastos/abc', { valor: '1' }],
    ['GET', '/meses/2027-13'], ['POST', '/recorrentes', { tipo: 'fixos', descricao: 'x', valor: -1 }], ['POST', '/bens', { tipo: 'reserva', nome: '' }],
    ['POST', '/meta-economia', { valor: -5 }], ['POST', '/vr/saldo', { valor: 'x' }], ['POST', '/planejadas', { descricao: '', valor: 10 }],
  ]) assert.strictEqual((await pedir(m, c, corpo)).status, 400, `${m} ${c} ${JSON.stringify(corpo)}`);
});

test('parcelado cai uma vez por mês e a categoria vale para todas', async () => {
  const { linha } = await pedir('POST', '/gastos', { valor: '100', descricao: 'fone', parcelas: 3, quem: 'Mariana', data: '2027-01-31' });
  const linhas = () => db.q("SELECT mes, data, categoria FROM gastos WHERE descricao LIKE 'fone %' ORDER BY id");
  assert.deepStrictEqual((await linhas()).map(l => [l.mes, l.data]), [['2027-02', '2027-01-31'], ['2027-03', '2027-02-28'], ['2027-04', '2027-03-31']]);
  assert.strictEqual((await pedir('GET', '/pendentes')).pendentes.filter(p => p.texto.includes('fone')).length, 1);
  assert.strictEqual((await pedir('POST', `/pendentes/${linha}/categoria`, { categoria: 'Lazer' })).status, 200);
  assert.deepStrictEqual((await linhas()).map(l => l.categoria), ['Lazer', 'Lazer', 'Lazer']);
  assert.strictEqual((await pedir('POST', `/pendentes/${linha}/categoria`, { categoria: 'Mercado' })).status, 409);
  await db.q("DELETE FROM gastos WHERE descricao LIKE 'fone %'");
});

test('a data digitada escolhe o ano certo na virada', () => {
  const { resolverData } = require('../services/entrada');
  assert.strictEqual(resolverData('28/12', '2027-01-03'), '2026-12-28');
  assert.strictEqual(resolverData('03/01', '2026-12-30'), '2027-01-03');
  assert.strictEqual(resolverData('31/02', '2027-02-10'), null);
});

test('mês fechado continua disponível', async () => {
  const m = await pedir('GET', '/meses/2026-12');
  assert.strictEqual(m.receita, 9000);
  assert.ok(m.transacoes.some(t => t.descricao === 'Aluguel') && m.transacoes.some(t => t.descricao === 'Sofá 1/3'));
  perto(m.total, m.transacoes.reduce((s, t) => s + t.valor, 0));
});

// ─── Vale, meta, planejadas, plano ────────────────────────

test('compra no vale não entra no mês e desconta do saldo', async () => {
  const antes = await painel();
  await pedir('POST', '/vr/saldo', { valor: 620 });
  const { linha } = await pedir('POST', '/gastos', { valor: '30', descricao: 'almoço', meio: 'vr', quem: 'Pablo' });
  const d = await painel();
  perto(d.saldoRestante, antes.saldoRestante);
  perto(d.vr.saldo, 590);
  assert.strictEqual(d.vr.proximoEm, '2027-02-26', 'último dia útil de fevereiro');
  await pedir('DELETE', `/gastos/${linha}`);
});

test('o crédito do vale pode mudar em um mês só', async () => {
  assert.strictEqual((await pedir('POST', '/vr', { mes: '2027-02', valorDoMes: 450, dataDoMes: '2027-02-24' })).status, 200);
  let { vr } = await painel();
  assert.deepStrictEqual([vr.proximoEm, vr.proximoValor], ['2027-02-24', 450]);
  assert.strictEqual((await pedir('POST', '/vr', { mes: '2027-02', dataDoMes: '2027-03-01' })).status, 400);
  await pedir('POST', '/vr', { mes: '2027-02', valorDoMes: 900, dataDoMes: '2027-02-26' });
  ({ vr } = await painel());
  assert.deepStrictEqual([vr.proximoEm, vr.proximoValor], ['2027-02-26', 900]);
  assert.deepStrictEqual((await db.lerConfig('ajustes')).vr.excecoes, {});
});

test('a compra planejada separa o dinheiro e adiar devolve', async () => {
  const antes = (await painel()).saldoRestante;
  await pedir('POST', '/planejadas', { descricao: 'Mala', valor: 400 });
  let d = await painel();
  perto(d.saldoRestante, antes - 400);
  await pedir('PATCH', `/planejadas/${d.planejadas[0].id}`, { acao: 'adiar' });
  d = await painel();
  perto(d.saldoRestante, antes);
  assert.strictEqual(d.planejadas[0].mes, '2027-03');
  await pedir('PATCH', `/planejadas/${d.planejadas[0].id}`, { acao: 'apagar' });
});

test('quando o mês sai da rota há saídas, e o plano pode ser desfeito', async () => {
  const { linha } = await pedir('POST', '/gastos', { valor: '4800', descricao: 'conserto', categoria: 'Outros', quem: 'Pablo' });
  const antes = await painel();
  assert.notStrictEqual(antes.saidas.situacao, 'ok');
  assert.ok(antes.saidas.opcoes.length > 0);
  const meta = antes.saidas.opcoes.find(o => o.id === 'meta');
  assert.strictEqual((await pedir('POST', '/plano', { opcao: 'meta' })).status, 200);
  let d = await painel();
  assert.strictEqual(d.metaEconomia, meta.novaMeta);
  assert.strictEqual(d.plano.opcao, 'meta');
  assert.strictEqual((await pedir('POST', '/plano', { opcao: 'meta' })).status, 400, 'um plano por mês');
  await pedir('DELETE', '/plano');
  d = await painel();
  assert.deepStrictEqual([d.metaEconomia, d.plano], [antes.metaEconomia, null]);
  await pedir('DELETE', `/gastos/${linha}`);
});

test('a simulação compara com a meta', async () => {
  const cabe = await pedir('POST', '/simulate', { descricao: 'livro', valor: 50 }), naoCabe = await pedir('POST', '/simulate', { descricao: 'tv', valor: 6000 });
  assert.strictEqual(cabe.status, 'ok');
  assert.strictEqual(naoCabe.status, 'danger');
  perto(naoCabe.previstoAntes - naoCabe.previstoDepois, 6000);
});

// ─── Fixos e patrimônio ───────────────────────────────────

test('mudar um fixo daqui para frente não mexe nos meses fechados', async () => {
  const total = async m => (await pedir('GET', `/meses/${m}`)).total;
  const janeiro = await total('2027-01'), fevereiro = await total('2027-02');
  const achar = async () => (await pedir('GET', '/recorrentes')).itens.find(r => r.descricao === 'Aluguel');
  await pedir('PATCH', `/recorrentes/${(await achar()).id}`, { descricao: 'Aluguel', valor: 3200, categoria: 'Moradia', escopo: 'mes' });
  perto(await total('2027-02'), fevereiro + 200);
  await pedir('PATCH', `/recorrentes/${(await achar()).id}`, { descricao: 'Aluguel', valor: 3500, categoria: 'Moradia', escopo: 'sempre' });
  perto(await total('2027-02'), fevereiro + 500);
  perto(await total('2027-01'), janeiro);
  await pedir('DELETE', `/recorrentes/${(await achar()).id}`);
  perto(await total('2027-02'), fevereiro - 3000);
  perto(await total('2027-01'), janeiro);
});

test('a receita de um mês fechado pode ser corrigida sem mexer nos outros', async () => {
  const antes = await pedir('GET', '/meses/2026-12'), novembro = (await pedir('GET', '/meses/2026-11')).receita;
  const [renda] = antes.rendas;
  await pedir('PATCH', `/recorrentes/${renda.id}`, { valor: 8500, escopo: 'mes', mes: '2026-12' });
  const depois = await pedir('GET', '/meses/2026-12');
  assert.strictEqual(depois.receita, 8500);
  perto(depois.total, antes.total);
  assert.strictEqual((await pedir('GET', '/meses/2026-11')).receita, novembro);
  assert.ok(!(await pedir('GET', '/recorrentes')).itens.some(r => r.id === renda.id));
  assert.strictEqual((await pedir('PATCH', `/recorrentes/${renda.id}`, { valor: 1, escopo: 'mes', mes: '2027-02' })).status, 400);
  await pedir('PATCH', `/recorrentes/${renda.id}`, { valor: renda.valor, escopo: 'mes', mes: '2026-12' });
});

test('assinatura cobrada aparece no dia dela sem mexer no gasto do dia a dia', async () => {
  const antes = await painel(), dia = Number(antes.cicloInicio.slice(8)), categoria = 'Lazer';
  await pedir('POST', '/recorrentes', { tipo: 'assinaturas', descricao: 'Revista', valor: 50, categoria, dia });
  const depois = await painel(), linha = depois.transacoes.find(t => t.nome === 'Revista');
  assert.deepStrictEqual([linha.cobrado, linha.data], [antes.cicloInicio, '']);
  perto(depois.totalGasto, antes.totalGasto + 50);
  perto(depois.semana.gasto, antes.semana.gasto);

  const achar = async () => (await pedir('GET', '/recorrentes')).itens.find(r => r.descricao === 'Revista');
  assert.strictEqual((await pedir('PATCH', `/recorrentes/${(await achar()).id}`, { descricao: 'Revista', valor: 50, categoria, dia: 32 })).status, 400);
  await pedir('POST', `/recorrentes/${(await achar()).id}/cancelar`, { cancelar: true });
  assert.strictEqual((await achar()).cancelar, true);

  // A mesma cobrança lançada como compra vira aviso.
  const { linha: compra } = await pedir('POST', '/gastos', { valor: 50, descricao: 'Revista Brasil', categoria: '', quem: 'Ana' });
  assert.ok((await pedir('GET', '/avisos')).avisos.some(a => a.tipo === 'assinatura-contada' && a.titulo === 'Revista Brasil'));
  await pedir('DELETE', `/gastos/${compra}`);

  // Já foi cobrada neste mês, então só sai da conta no próximo.
  assert.strictEqual((await pedir('DELETE', `/recorrentes/${(await achar()).id}`)).ultimoMes, antes.mesChave);
  perto((await painel()).totalGasto, antes.totalGasto + 50);
  assert.deepStrictEqual([(await achar()).fim, (await achar()).cancelar], [antes.mesChave, false]);
  await db.q("DELETE FROM recorrentes WHERE descricao = 'Revista'");
});

test('provisionado vale só no mês escolhido', async () => {
  const antes = await painel(), mes = antes.mesChave, seguinte = '2027-04';
  await pedir('POST', '/recorrentes', { tipo: 'provisionados', descricao: 'Presente', valor: 200, categoria: 'Outros', inicio: mes, fim: mes });
  await pedir('POST', '/recorrentes', { tipo: 'provisionados', descricao: 'Revisão', valor: 900, categoria: 'Outros', inicio: seguinte, fim: seguinte });
  perto((await painel()).saldoRestante, antes.saldoRestante - 200);
  const r = (await pedir('GET', '/recorrentes')).itens.filter(x => ['Presente', 'Revisão'].includes(x.descricao)).map(x => [x.descricao, x.inicio, x.fim, x.futuro]);
  assert.deepStrictEqual(r.sort(), [['Presente', mes, mes, false], ['Revisão', seguinte, seguinte, true]]);
  await db.q("DELETE FROM recorrentes WHERE descricao IN ('Presente', 'Revisão')");
});

test('provisionado pela média refaz o valor sozinho e aceita um valor só deste mês', async () => {
  const mes = (await painel()).mesChave, achar = async () => (await pedir('GET', '/recorrentes')).itens.find(x => x.descricao === 'Combustível');
  const anteriores = ['2026-11', '2026-12', '2027-01'];
  for (const [i, m] of anteriores.entries()) for (let n = 1; n < 23; n++) await db.q("INSERT INTO gastos (mes, data, descricao, valor_c, categoria, secao, origem) VALUES ($1, $2, 'Posto', $3, 'Lazer', 'lancado', 'teste')", [m, `${m}-${String(n).padStart(2, '0')}`, 2000 + i * 200]);
  // Viagem e parcela não são o mês normal.
  await db.q("INSERT INTO gastos (mes, data, descricao, valor_c, categoria, secao, origem, evento) VALUES ('2027-01', '2027-01-12', 'Posto na estrada', 90000, 'Lazer', 'lancado', 'teste', 'Viagem'), ('2027-01', '2027-01-12', 'Pneu 2/3', 80000, 'Lazer', 'lancado', 'teste', '')");
  await pedir('POST', '/recorrentes', { tipo: 'provisionados', descricao: 'Combustível', valor: 100, categoria: 'Lazer' });
  const r = await achar(), antes = await painel();
  assert.deepStrictEqual([r.media, r.pelaMedia.meses], [false, anteriores]);
  const media = r.pelaMedia.valor;
  assert.ok(media % 10 === 0 && Math.abs(media - r.pelaMedia.categoria) <= 5 && media >= 480 && media < 700, `média ${media}`);

  assert.strictEqual((await pedir('PATCH', `/recorrentes/${r.id}`, { valor: 100, media: true })).status, 200);
  assert.deepStrictEqual([(await achar()).media, (await achar()).valorNoMes], [true, media]);
  perto((await painel()).totalGasto, antes.totalGasto + media - 100);
  // Outro item da mesma categoria com valor fixo já cobre uma parte da média.
  await pedir('POST', '/recorrentes', { tipo: 'provisionados', descricao: 'Revisão', valor: 200, categoria: 'Lazer' });
  assert.ok(Math.abs((await achar()).valorNoMes - (media - 200)) <= 10);
  await db.q("DELETE FROM recorrentes WHERE descricao = 'Revisão'");
  // Já comprado para este mês: o item zerado diminui o total, não vira espaço para outra compra.
  await pedir('POST', '/recorrentes', { tipo: 'provisionados', descricao: 'Pedágio', valor: 200, categoria: 'Lazer' });
  const pedagio = (await pedir('GET', '/recorrentes')).itens.find(x => x.descricao === 'Pedágio'), cheio = (await painel()).totalGasto;
  await pedir('PATCH', `/recorrentes/${pedagio.id}`, { valor: 0, escopo: 'mes' });
  perto((await painel()).totalGasto, cheio - 200);
  await db.q("DELETE FROM recorrentes_mes WHERE recorrente_id = $1", [pedagio.id]);
  // Marcar como comprado tira da lista do que falta, sem mexer no total.
  const lazer = async () => (await painel()).provisoes.itens.find(p => p.categoria === 'Lazer');
  assert.ok((await lazer()).falta.some(f => f.nome === 'Pedágio'));
  assert.strictEqual((await pedir('POST', `/recorrentes/${pedagio.id}/comprado`, { comprado: true })).status, 200);
  assert.deepStrictEqual([(await lazer()).falta.some(f => f.nome === 'Pedágio'), (await lazer()).comprados.map(c => c.nome)], [false, ['Pedágio']]);
  perto((await painel()).totalGasto, cheio);
  await db.q("DELETE FROM recorrentes WHERE descricao = 'Pedágio'");
  // Um valor só deste mês vale por cima; mudar o nome não mexe na média.
  await pedir('PATCH', `/recorrentes/${r.id}`, { valor: 80, escopo: 'mes', media: false });
  assert.deepStrictEqual([(await achar()).media, (await achar()).soNesteMes, (await achar()).valorNoMes], [true, true, 80]);
  await pedir('PATCH', `/recorrentes/${r.id}`, { valor: 80, media: true });
  assert.deepStrictEqual([(await achar()).soNesteMes, (await achar()).valorNoMes], [false, media]);
  await pedir('PATCH', `/recorrentes/${r.id}`, { valor: 300, media: false });
  assert.deepStrictEqual([(await achar()).media, (await achar()).valor, (await achar()).valorNoMes], [false, 300, null]);
  await db.q("DELETE FROM recorrentes WHERE descricao = 'Combustível'"); await db.q("DELETE FROM gastos WHERE origem = 'teste'");
  assert.strictEqual((await painel()).mesChave, mes);
});

test('no mês fechado, o provisionado que sobrou sai da conta', async () => {
  const antes = await pedir('GET', '/meses/2027-01');
  await db.q("INSERT INTO recorrentes (tipo, descricao, valor_c, categoria, inicio) VALUES ('provisionados', 'Farmácia', 30000, 'Outros', '2027-01')");
  const depois = await pedir('GET', '/meses/2027-01');
  perto(depois.total, antes.total);
  assert.ok(!depois.transacoes.some(t => t.secao === 'provisionados'));
  assert.ok((await pedir('GET', '/dashboard')).provisoes.itens.some(p => p.categoria === 'Outros'), 'no mês aberto ele conta');
  await db.q("DELETE FROM recorrentes WHERE descricao = 'Farmácia' AND tipo = 'provisionados'");
});

test('o que notei some quando é ocultado e volta quando ele pede', async () => {
  const chaves = async () => (await painel()).aprendizados.map(a => a.chave);
  const { linha: grande } = await pedir('POST', '/gastos', { valor: '3000', descricao: 'Geladeira', categoria: 'Outros' });
  const { linha: outra } = await pedir('POST', '/gastos', { valor: '400', descricao: 'Tapete', categoria: 'Outros' });
  const antes = await chaves();
  assert.ok(antes.includes('maior-compra'));
  await pedir('POST', '/notas', { ocultar: antes[0] });
  assert.ok(!(await chaves()).includes(antes[0]));
  await pedir('POST', '/notas', { mostrar: antes[0] });
  assert.deepStrictEqual(await chaves(), antes);
  await pedir('POST', '/notas', { desligado: true });
  assert.deepStrictEqual([await chaves(), (await painel()).notas.desligado], [[], true]);
  await pedir('POST', '/notas', { desligado: false });
  assert.deepStrictEqual(await chaves(), antes);
  await pedir('DELETE', '/gastos/' + grande);
  await pedir('DELETE', '/gastos/' + outra);
});

test('a análise sugere, esconde o que não serve e mostra de novo', async () => {
  await pedir('POST', '/recorrentes', { tipo: 'assinaturas', descricao: 'Zyx', valor: 60, categoria: '' });
  const sugeridas = async () => (await painel()).analise.tirar.map(i => i.chave), chave = 'tirar:zyx';
  assert.ok((await sugeridas()).includes(chave));
  await pedir('POST', '/analise', { ocultar: chave });
  assert.deepStrictEqual([(await sugeridas()).includes(chave), (await painel()).analise.ocultas], [false, 1]);
  await pedir('POST', '/analise', { tudo: true });
  assert.ok((await sugeridas()).includes(chave));
  await db.q("DELETE FROM recorrentes WHERE descricao = 'Zyx'");
});

test('sugestão marcada vira compromisso, é concluída e pode voltar', async () => {
  await db.gravarConfig('analise', {});
  for (const descricao of ['iCloud Ana', 'iCloud Beto', 'Zyx']) await pedir('POST', '/recorrentes', { tipo: 'assinaturas', descricao, valor: 20, categoria: '' });
  const analise = async () => (await painel()).analise, mudar = c => pedir('POST', '/analise', c), chave = 'troca:icloud';
  const total = (await analise()).total;
  await mudar({ fazer: chave });
  let a = await analise();
  assert.deepStrictEqual([a.fazer.map(i => i.chave), a.trocar.some(i => i.chave === chave), a.total], [[chave], false, total]);
  assert.strictEqual((await mudar({ fazer: chave })).status, 400);
  await mudar({ feito: chave, economia: 12 });
  a = await analise();
  assert.deepStrictEqual([a.fazer, a.feitas.map(i => [i.chave, i.economia])], [[], [[chave, 12]]]);
  await mudar({ refazer: chave });
  await mudar({ desistir: chave });
  assert.ok((await analise()).trocar.some(i => i.chave === chave));

  // Assinatura para tirar usa a mesma lista de cancelar que já existia.
  const zyx = (await pedir('GET', '/recorrentes')).itens.find(r => r.descricao === 'Zyx');
  await pedir('POST', `/recorrentes/${zyx.id}/cancelar`, { cancelar: true });
  assert.deepStrictEqual((await analise()).fazer.map(i => i.titulo), ['Zyx']);
  await pedir('DELETE', '/recorrentes/' + zyx.id);
  a = await analise();
  assert.deepStrictEqual([a.fazer, a.tirar.some(i => i.nome === 'Zyx'), a.feitas.map(i => i.titulo)], [[], false, ['Zyx']]);
  await mudar({ refazer: 'cancelar:' + zyx.id });
  assert.deepStrictEqual((await analise()).feitas, []);
  await db.q("DELETE FROM recorrentes WHERE descricao LIKE 'iCloud %'");
});

test('conta a pagar: avisa, só sai com a confirmação e acompanha o valor pago', async () => {
  await pedir('POST', '/recorrentes', { tipo: 'fixos', descricao: 'Zluz', valor: 200, categoria: '', dia: 11, avisar: 'aviso' });
  const contas = async () => (await painel()).contas, item = async () => (await pedir('GET', '/recorrentes')).itens.find(x => x.descricao === 'Zluz');
  const aviso = async () => (await contas()).avisos.find(c => c.nome === 'Zluz'), { chave, vence } = await aviso();
  assert.strictEqual(vence, '2027-02-11');
  assert.strictEqual((await pedir('POST', '/contas/pagar', { chave: 'fixo:999:2027-02' })).status, 400);

  await pedir('POST', '/contas/pagar', { chave, valor: 230 });
  assert.deepStrictEqual([await aviso(), (await item()).valorNoMes, (await contas()).pagas[0].valor], [undefined, 230, 230]);
  await pedir('POST', '/contas/desfazer', { chave });
  assert.deepStrictEqual([(await aviso()).valor, (await item()).valorNoMes], [200, null]);

  // Mudar o valor "daqui para frente" troca o item por outro, e o que foi pago continua pago.
  await db.q("UPDATE recorrentes SET inicio = '2027-01' WHERE descricao = 'Zluz'");
  await pedir('POST', '/contas/pagar', { chave });
  await pedir('PATCH', `/recorrentes/${(await item()).id}`, { descricao: 'Zluz', valor: 250, dia: 11, avisar: 'aviso', escopo: 'sempre' });
  assert.deepStrictEqual([await aviso(), (await item()).valor, (await item()).avisar], [undefined, 250, 'aviso']);
  await db.q("DELETE FROM recorrentes WHERE descricao = 'Zluz'");
});

test('fatura: valor corrigido, outro cartão e o principal, que não sai', async () => {
  const contas = async () => (await painel()).contas, chave = 'fatura:principal:2027-03';
  const fatura = (await contas()).avisos.find(c => c.cartao === 'principal'); // a de fevereiro venceu e ninguém confirmou
  assert.ok(fatura.atraso > 0 && fatura.valor > 0 && !fatura.certo);
  await pedir('POST', '/contas/pagar', { chave: fatura.chave, valor: 4321, corrigir: true });
  assert.deepStrictEqual((({ valor, certo }) => [valor, certo])((await contas()).avisos.find(c => c.chave === fatura.chave)), [4321, true]);
  assert.strictEqual((await contas()).proximas.find(c => c.chave === chave).aberta, true);

  await pedir('POST', '/contas/cartao', { nome: 'Outro', dia: 12 });
  const outro = (await contas()).avisos.find(c => c.nome === 'Outro');
  assert.deepStrictEqual([outro.vence, outro.valor], ['2027-02-12', null]);
  assert.strictEqual((await pedir('POST', '/contas/cartao', { id: 'principal', tirar: true })).status, 400);
  await pedir('POST', '/contas/cartao', { id: outro.cartao, tirar: true });
  assert.deepStrictEqual((await contas()).cartoes.map(c => c.id), ['principal']);
});

test('renomear o parcelado mantém o carro ligado às parcelas', async () => {
  const r = (await pedir('GET', '/recorrentes')).itens.find(x => x.descricao === 'Carro');
  await pedir('PATCH', `/recorrentes/${r.id}`, { descricao: 'Carro novo', valor: 1100, categoria: 'Outros', escopo: 'sempre' });
  const carro = (await painel()).bens.find(b => b.nome === 'Carro');
  assert.deepStrictEqual([carro.parcelas.pagas, carro.parcelas.valor], [9, 1100]);
  perto(carro.valor, 19000, 'o que já foi pago não muda');
  perto(carro.alvo, 19000 + 9 * 1100);
});

test('a reserva dividida é a soma dos lugares onde ela está e não conta duas vezes', async () => {
  const de = async nome => (await painel()).bens.find(b => b.nome === nome), antes = await de('Reserva');
  await pedir('POST', '/bens', { tipo: 'investimento', nome: 'Cofrinho A', valor: 1000, rende: '130% do CDI', onde: 'Banco X', naReserva: true });
  await pedir('POST', '/bens', { tipo: 'investimento', nome: 'Cofrinho B', valor: 500, naReserva: true });
  const r = await de('Reserva'), a = await de('Cofrinho A');
  assert.deepStrictEqual([r.valor, r.dividida, r.alvo, a.rende, a.onde, a.naReserva], [1500, true, antes.alvo, '130% do CDI', 'Banco X', true]);
  await pedir('PATCH', '/bens/' + a.id, { nome: 'Cofrinho A', valor: 1200 });
  assert.deepStrictEqual([(await de('Reserva')).valor, (await de('Cofrinho A')).rende, (await de('Cofrinho A')).onde], [1700, '130% do CDI', 'Banco X'], 'atualizar o valor mantém o resto');
  await pedir('PATCH', '/bens/' + a.id, { nome: 'Cofrinho A', valor: 1200, naReserva: false });
  assert.strictEqual((await de('Reserva')).valor, 500);
  for (const nome of ['Cofrinho A', 'Cofrinho B']) await pedir('DELETE', '/bens/' + (await de(nome)).id);
  assert.deepStrictEqual([(await de('Reserva')).valor, (await de('Reserva')).dividida], [antes.valor, undefined], 'sem lugares, vale o valor dela');
});

test('atualizar um investimento guarda o histórico', async () => {
  const f = (await painel()).bens.find(b => b.nome === 'Fundo');
  await pedir('PATCH', `/bens/${f.id}`, { nome: 'Fundo', valor: 5400 });
  const d = (await painel()).bens.find(b => b.nome === 'Fundo');
  assert.strictEqual(d.valor, 5400);
  assert.deepStrictEqual(d.historico.map(h => [h.data, h.valor]), [['2027-02-10', 5400]]);
  assert.strictEqual((await pedir('POST', '/bens', { tipo: 'investimento', nome: 'Fundo', valor: 1 })).status, 400);
});

// ─── Telegram e Carteira ──────────────────────────────────

const botFalso = () => {
  const enviados = [], editados = [];
  return { enviados, editados, sendMessage: async (c, texto, o) => { enviados.push({ texto, o }); }, editMessageText: async texto => { editados.push(texto); }, answerCallbackQuery: async () => {} };
};
const msg = (text, id) => mock.timers.tick(20) || ({ text, message_id: id, date: Date.parse('2027-02-10T15:00:00Z') / 1000, chat: { id: -100, title: 'Gastos' }, from: { first_name: 'Mariana' } });

test('gasto pelo Telegram entra uma vez, mesmo reenviado, e o botão categoriza', async () => {
  const bot = require('../services/bot'), b = botFalso();
  await bot.aoReceberMensagem(b, msg('24,55 café', 10));
  await bot.aoReceberMensagem(b, msg('24,55 café', 10));
  const linhas = () => db.q("SELECT * FROM gastos WHERE descricao = 'café'");
  assert.strictEqual((await linhas()).length, 1);
  const botao = b.enviados[0].o.reply_markup.inline_keyboard.flat().find(x => x.text === 'Comida fora');
  await bot.aoTocarBotao(b, { id: '1', data: botao.callback_data, message: { chat: { id: -100 }, message_id: 11, reply_markup: b.enviados[0].o.reply_markup } });
  const [g] = await linhas();
  assert.deepStrictEqual([g.categoria, g.quem, g.origem, g.mes], ['Comida fora', 'Mariana', 'telegram', '2027-02']);
  assert.match(b.editados[0], /24,55 café · Comida fora/);
});

test('o botão de uma mensagem antiga não mexe em gasto novo', async () => {
  const bot = require('../services/bot'), b = botFalso();
  const antes = await db.q('SELECT id, categoria FROM gastos ORDER BY id');
  await bot.aoTocarBotao(b, { id: '1', data: 'c|583|1', message: { chat: { id: -100 }, message_id: 1 } });
  assert.deepStrictEqual(await db.q('SELECT id, categoria FROM gastos ORDER BY id'), antes);
});

test('saldo e compra do vale pelo Telegram', async () => {
  const bot = require('../services/bot'), b = botFalso();
  await bot.aoReceberMensagem(b, msg('saldo va 500', 20));
  await bot.aoReceberMensagem(b, msg('45 mercado va', 21));
  assert.match(b.enviados[0].texto, /Saldo do vale anotado/);
  assert.match(b.enviados[1].texto, /Não entra no gasto do mês\. Saldo: R\$ 455,00/);
});

test('compra da Carteira é gravada mesmo com o Telegram fora do ar', async () => {
  const compra = { token: 'segredo-de-teste', valor: 'R$ 32,10', estabelecimento: 'Livraria do Vale', quem: 'Mariana', cartao: 'Itaú' };
  assert.strictEqual((await pedir('POST', '/applepay', { ...compra, token: 'errado' })).status, 404);
  const r = await pedir('POST', '/applepay', compra);
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await pedir('POST', '/applepay', compra)).repetido, true, 'o Atalhos às vezes manda duas vezes');
  const linhas = await db.q("SELECT * FROM gastos WHERE origem = 'carteira'");
  assert.strictEqual(linhas.length, 1);
  assert.deepStrictEqual([linhas[0].valor_c, linhas[0].quem, linhas[0].meio], [3210, 'Mariana', 'cartao'], 'nome de loja com "Vale" continua no cartão');
  const { pessoas } = await pedir('GET', '/carteira');
  const mariana = pessoas.find(p => p.nome === 'Mariana');
  assert.ok(mariana.ultima && mariana.recusada && mariana.ultimaCompra === '2027-02-10');
  assert.ok(!pessoas.find(p => p.nome === 'Pablo').ultima);
});

// ─── Cópia na planilha ────────────────────────────────────

test('a cópia cria só as duas abas dela e nunca escreve fórmula', async () => {
  const { escrever } = require('../services/espelho');
  await pedir('POST', '/gastos', { valor: '10', descricao: '=SOMA(A1)', categoria: 'Outros', quem: 'Pablo' });
  const chamadas = [], abas = [{ sheetId: 1, title: 'Extrato', gridProperties: { rowCount: 5000 } }];
  const api = {
    get: async () => ({ data: { sheets: abas.map(properties => ({ properties })) } }),
    batchUpdate: async ({ requestBody: { requests } }) => {
      chamadas.push(...requests);
      const replies = requests.map(r => { if (!r.addSheet) return {}; const p = { sheetId: 10 + abas.length, gridProperties: { rowCount: 5 }, title: r.addSheet.properties.title }; abas.push(p); return { addSheet: { properties: p } }; });
      return { data: { replies } };
    },
    values: { batchClear: async a => { chamadas.push({ limpar: a.requestBody.ranges }); }, batchUpdate: async a => { chamadas.push({ escrever: a.requestBody }); } },
  };
  await escrever(api);
  assert.deepStrictEqual(chamadas.filter(c => c.addSheet).map(c => c.addSheet.properties.title), ['DinDin Resumo', 'DinDin Gastos']);
  assert.ok(chamadas.some(c => c.appendDimension), 'aumenta a aba quando faltam linhas');
  const limpas = chamadas.find(c => c.limpar).limpar, { data, valueInputOption } = chamadas.find(c => c.escrever).escrever;
  assert.ok([...limpas, ...data.map(d => d.range)].every(r => r.startsWith("'DinDin ")), 'as outras abas ficam como estão');
  assert.strictEqual(valueInputOption, 'RAW');
  assert.ok(!data.flatMap(d => d.values.flat()).some(v => /^[=+]/.test(String(v))));
  const [resumo, gastos] = data.map(d => d.values), d = await painel();
  perto(resumo.find(l => l[0] === 'Gasto no mês até agora')[1], d.totalGasto);
  assert.ok(gastos.some(l => l[2] === 'Livraria do Vale' && l[5] === 'Mariana'));
  assert.ok(gastos.some(l => l[6] === 'vale'));
  chamadas.length = 0;
  await escrever(api);
  assert.ok(!chamadas.some(c => c.addSheet), 'na segunda vez as abas já existem');
});
