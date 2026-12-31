// Testes das contas do mês, com números inventados e fáceis de conferir de cabeça.
const test = require('node:test');
const assert = require('node:assert');
const P = require('../services/previsao');
const { limitesDoMes, somarDias } = require('../services/ciclo');

const compra = (data, valor, categoria = 'Comida fora', extra = {}) => ({ data, valor, categoria, descricao: 'compra', secao: 'lancado', ...extra });
const fixo = (valor, categoria = 'Moradia', secao = 'fixos') => ({ data: '', valor, categoria, descricao: 'fixo', secao });
// Um mês fechado com a mesma compra todos os dias.
function mesIgual(mes, valor, categoria) {
  const { inicio, fim } = limitesDoMes(mes), l = [];
  for (let d = inicio; d <= fim; d = somarDias(d, 1)) l.push(compra(d, valor, categoria));
  return { mes, transacoes: l };
}

test('a compra sai primeiro da provisão da mesma categoria', () => {
  const linhas = [fixo(400, 'Mercado', 'provisionados'), compra('2027-01-26', 150, 'Mercado')];
  assert.strictEqual(P.totalDe(linhas), 400);
  assert.strictEqual(P.totalDe([...linhas, compra('2027-01-27', 300, 'Mercado')]), 450);
  assert.strictEqual(P.totalDe([...linhas, compra('2027-01-27', 100, 'Lazer')]), 500);
});

test('a compra parcelada sai do provisionado só no mês em que foi feita', () => {
  const parcela = n => compra('2027-01-26', 150, 'Mercado', { descricao: `Compra do mês ${n}/5` });
  assert.strictEqual(P.totalDe([fixo(400, 'Mercado', 'provisionados'), parcela(1)]), 400);
  assert.strictEqual(P.totalDe([fixo(400, 'Mercado', 'provisionados'), parcela(2)]), 550);
  assert.strictEqual(P.doDiaADia(parcela(1)), false);
});

test('seguro e parcelado dos fixos não gastam o provisionado', () => {
  for (const t of [compra('2027-01-26', 250, 'Carro', { descricao: 'Seguro Carro 1/10' }), { ...fixo(250, 'Carro', 'parcelado'), descricao: 'Som 1/9' }]) {
    const { itens } = P.aplicarProvisoes([fixo(1000, 'Carro', 'provisionados'), t]);
    assert.deepStrictEqual([itens[0].usado, itens[0].sobra], [0, 1000], t.descricao);
  }
});

test('sem histórico, a previsão segue o ritmo do próprio mês', () => {
  // Fevereiro vai de 25/01 a 21/02: 28 dias. Dez dias a 50 por dia, faltam 18.
  const compras = Array.from({ length: 10 }, (_, i) => compra(somarDias('2027-01-25', i), 50));
  const p = P.preverMes({ mes: '2027-02', hoje: '2027-02-03', transacoes: [fixo(3000), ...compras], receita: 6000, meta: 1000 });
  assert.deepStrictEqual([p.dia, p.totalDias, p.faltam], [10, 28, 18]);
  assert.strictEqual(p.gastoProjetado, 3000 + 500 + 18 * 50);
  assert.strictEqual(p.sobraProjetada, 1600);
  assert.strictEqual(p.folga, 600);
});

test('no primeiro dia a previsão vem do histórico, não de zero', () => {
  const p = P.preverMes({ mes: '2027-02', hoje: '2027-01-25', transacoes: [], anteriores: [mesIgual('2027-01', 80)], receita: 6000, meta: 1000 });
  assert.ok(p.gastoProjetado > 80 * 27 * 0.8 && p.gastoProjetado < 80 * 27, String(p.gastoProjetado));
});

test('compra grande não vira ritmo diário', () => {
  const compras = Array.from({ length: 10 }, (_, i) => compra(somarDias('2027-01-25', i), 50));
  const com = P.preverMes({ mes: '2027-02', hoje: '2027-02-03', transacoes: [...compras, compra('2027-02-01', 2000)], receita: 6000, meta: 1000 });
  assert.strictEqual(com.gastoProjetado, 500 + 2000 + 18 * 50);
});

test('a mesma época compara o acumulado do dia a dia, sem festa, parcela nem conta fixa', () => {
  const comFesta = mesIgual('2027-01', 20);
  comFesta.transacoes.push(compra(limitesDoMes('2027-01').inicio, 900, 'Viagens', { evento: 'Viagem' }));
  const linhas = [fixo(3000), compra('2027-01-25', 100), compra('2027-01-27', 50), compra('2027-01-26', 70, 'Lazer', { descricao: 'Curso 2/3' }), compra('2027-01-26', 400, 'Lazer', { evento: 'Festa' }), compra('2027-02-05', 30)];
  const e = P.mesmaEpoca({ mes: '2027-02', hoje: '2027-01-28', transacoes: linhas, anteriores: [mesIgual('2026-12', 50), comFesta] });
  assert.deepStrictEqual(e.atual, [100, 100, 150, 150]);
  assert.strictEqual(e.fora, 400);
  assert.deepStrictEqual(e.meses.map(m => [m.mes, m.dias.length, m.dias[3]]), [['2026-12', 28, 200], ['2027-01', 28, 80]]);
  assert.deepStrictEqual([e.media[0], e.media[3], e.media[27]], [35, 140, 980]);
});

test('sem mês anterior com compras, a mesma época não inventa média', () => {
  const e = P.mesmaEpoca({ mes: '2027-02', hoje: '2027-01-25', transacoes: [], anteriores: [] });
  assert.deepStrictEqual(e, { atual: [0], media: null, meses: [], fora: 0 });
});

test('o limite da semana não encolhe a cada compra', () => {
  const base = { mes: '2027-02', hoje: '2027-01-27', receita: 6000, meta: 1000 };
  const antes = P.limiteDaSemana({ ...base, transacoes: [fixo(2200)] });
  const depois = P.limiteDaSemana({ ...base, transacoes: [fixo(2200), compra('2027-01-26', 300)] });
  assert.strictEqual(antes.limite, 700); // 2800 livres em 4 semanas
  assert.strictEqual(depois.limite, 700);
  assert.deepStrictEqual([depois.gasto, depois.resta], [300, 400]);
  assert.deepStrictEqual(depois.saldos, [700, 400, 400]);
});

test('o vale cai no último dia útil, e uma exceção muda só aquele mês', () => {
  const cfg = { valor: 900, dia: 'ultimo-util', excecoes: { '2027-06': { valor: 500, data: '2027-06-28' } } };
  assert.strictEqual(P.creditoDoMes(cfg, '2027-01').data, '2027-01-29'); // 31 é domingo
  assert.strictEqual(P.creditoDoMes(cfg, '2027-02').data, '2027-02-26'); // 28 é domingo
  assert.strictEqual(P.creditoDoMes(cfg, '2027-03').data, '2027-03-31');
  assert.deepStrictEqual(P.creditoDoMes(cfg, '2027-06'), { data: '2027-06-28', valor: 500, normal: 900 });
  assert.strictEqual(P.creditoDoMes({ valor: 900, dia: 31 }, '2027-02').data, '2027-02-28');
});

test('o vale avisa quando vai acabar antes do próximo crédito', () => {
  const cfg = { valor: 900, dia: 'ultimo-util', diaConfirmado: true };
  const v = P.folegoDoVR(cfg, { leituras: [{ data: '2027-02-10', valor: 300, criado: 1 }], hoje: '2027-02-10', fimDoCiclo: '2027-02-21' });
  assert.strictEqual(v.porDia, 50); // 600 em 12 dias desde 29/01
  assert.strictEqual(v.acabaEm, '2027-02-16');
  assert.strictEqual(v.diasSem, 10);
  assert.strictEqual(v.estado, 'acaba-antes');
  const usado = P.folegoDoVR(cfg, { leituras: [{ data: '2027-02-10', valor: 300, criado: 1 }], compras: [{ data: '2027-02-10', valor: 300, criado: 2 }], hoje: '2027-02-10', fimDoCiclo: '2027-02-21' });
  assert.strictEqual(usado.estado, 'acabou');
  assert.strictEqual(P.folegoDoVR(null, { hoje: '2027-02-10', fimDoCiclo: '2027-02-21' }), null);
});

test('crédito menor do vale vira gasto a mais no cartão', () => {
  const cfg = { valor: 900, dia: 'ultimo-util', excecoes: { '2027-01': { valor: 300 } } };
  const v = P.folegoDoVR(cfg, { hoje: '2027-01-29', fimDoCiclo: '2027-02-21' });
  assert.strictEqual(v.reducao.valor, 600);
  assert.ok(v.reducao.noCiclo > 480 && v.reducao.noCiclo < 540, String(v.reducao.noCiclo)); // 24 dos 28 dias
});

test('fora da rota aparecem saídas que cobrem o que falta', () => {
  const previsao = { falta: 400, faltam: 14, sobraProjetada: 600, categorias: [{ nome: 'Comida fora', restante: 700 }, { nome: 'Lazer', restante: 300 }, { nome: 'Moradia', restante: 500 }] };
  const { situacao, opcoes } = P.acharSaidas({ previsao, meta: 1000, planejadas: [{ id: 1, descricao: 'Mala', valor: 450 }, { id: 2, descricao: 'Sofá', valor: 900 }], metaPara: { nome: 'parcela', valor: 800 } });
  assert.strictEqual(situacao, 'atencao');
  assert.deepStrictEqual(opcoes.map(o => o.id), ['cortar', 'adiar', 'meta']);
  assert.ok(Math.abs(opcoes[0].cobre - 400) < 0.05);
  assert.ok(!opcoes[0].cortes.some(c => c.categoria === 'Moradia'), 'essencial não entra no corte');
  assert.deepStrictEqual(opcoes[1].compras.map(c => c.descricao), ['Mala'], 'a menor que resolve sozinha');
  assert.deepStrictEqual([opcoes[2].novaMeta, opcoes[2].faltaPara], [600, 200]);
});

test('perto da meta não inventa problema', () => {
  assert.deepStrictEqual(P.acharSaidas({ previsao: { falta: 40, faltam: 10, sobraProjetada: 960, categorias: [] }, meta: 1000 }).opcoes, []);
});

test('aprende que a comida sobe depois do dia 15', () => {
  const meses = ['2026-09', '2026-10', '2026-11', '2026-12'].map(mes => {
    const m = mesIgual(mes, 10, 'Mercado');
    m.transacoes.forEach(t => { if (Number(t.data.slice(8)) > 15) t.valor = 60; });
    return m;
  });
  assert.ok(P.aprender(meses).some(a => a.id === 'comida-depois-do-15'));
  assert.deepStrictEqual(P.aprender([]), []);
});

test('compara as compras do mês com o mesmo ponto do mês passado', () => {
  let id = 0;
  const compra = (data, valor, categoria, extra = {}) => ({ id: ++id, data, valor, categoria, descricao: 'x', secao: 'lancado', ...extra });
  // Dezembro começa em 24/11: 20 por dia em mercado. Janeiro começa em 25/12.
  const dezembro = Array.from({ length: 31 }, (_, i) => compra(somarDias('2026-11-24', i), 20, 'Mercado'));
  dezembro.push(compra('2026-11-25', 900, 'Viagens', { evento: 'Viagem' }));
  const janeiro = [
    compra('2026-12-26', 300, 'Mercado'), compra('2026-12-27', 50, 'Casa'), compra('2026-12-28', 400, 'Lazer', { evento: 'Réveillon' }),
    compra('2027-01-20', 80, 'Mercado'), // ainda não aconteceu
    { ...compra('2026-12-26', 60, 'Casa'), descricao: 'panelas 7/9' }, { valor: 4000, categoria: 'Moradia', secao: 'fixos', descricao: 'Aluguel' },
  ];
  const a = P.ateAqui({ mes: '2027-01', hoje: '2027-01-03', transacoes: janeiro, anterior: { mes: '2026-12', transacoes: dezembro } });
  assert.deepStrictEqual([a.dia, a.total, a.gasto, a.antes], [10, 750, 350, 200]);
  assert.deepStrictEqual(a.grupos.map(g => [g.nome, g.evento, g.gasto, g.antes]), [['Réveillon', true, 400, null], ['Mercado', false, 300, 200], ['Casa', false, 50, 0]]);
  assert.deepStrictEqual(P.notarMes(a).map(x => x.id), ['ritmo-do-mes', 'categoria-do-mes', 'maior-compra']);
  assert.match(P.notarMes(a)[0].titulo, /mais que em dezembro/);
  assert.deepStrictEqual(P.notarMes(a)[1].compara.map(c => c.valor), [300, 200]);

  const semNome = dezembro.map(t => ({ ...t, categoria: '' }));
  const c = P.ateAqui({ mes: '2027-01', hoje: '2027-01-03', transacoes: janeiro, anterior: { mes: '2026-12', transacoes: semNome } });
  assert.deepStrictEqual([c.antes, c.grupos[1].antes], [200, null], 'mês passado sem categorias só compara o total');

  const cedo = P.ateAqui({ mes: '2027-01', hoje: '2026-12-26', transacoes: janeiro, anterior: { mes: '2026-12', transacoes: dezembro } });
  assert.strictEqual(cedo.antes, null, 'nos primeiros dias não compara');
  assert.deepStrictEqual(P.notarMes(P.ateAqui({ mes: '2027-01', hoje: '2026-12-25', transacoes: [] })), []);
});

test('média por categoria: só o que foi comprado em cada um dos três últimos meses', () => {
  const gasto = (data, valor, categoria, descricao = 'compra') => compra(data, valor, categoria, { descricao });
  const compras = m => Array.from({ length: 20 }, (_, i) => gasto(`${m}-${String(i + 1).padStart(2, '0')}`, 10, 'Mercado'));
  const solta = (descricao, valor, categoria = 'Mercado') => ({ data: '', secao: 'fixos', descricao, valor, categoria });
  const meses = [
    { mes: '2026-08', transacoes: [...compras('2026-08'), solta('Luz', 300), solta('Vendinha', 9), solta('Curso 1/9', 50)] },
    { mes: '2026-10', transacoes: [...compras('2026-10'), solta('Luz', 300), solta('Vendinha', 40), solta('Vendinha', 20), solta('Feira', 30), solta('Seguro (5.10)', 500), solta('Fogão 2/3', 500), solta('Curso 1/9', 50), solta('Tênis 1/2', 60)] },
    { mes: '2026-11', transacoes: [...compras('2026-11'), { ...gasto('2026-11-05', 900, 'Mercado'), evento: 'Viagem' }, solta('Luz', 300)] },
    { mes: '2026-12', transacoes: [...compras('2026-12'), gasto('2026-12-20', 60, 'Mercado'), gasto('2026-12-21', 900, 'Mercado', 'TV 2/3'), gasto('2026-12-22', 30, 'Mercado', 'Panela 1/3'), gasto('2026-12-23', 90, 'Mercado', 'Seguro 1/10'), solta('Internet', 100)] },
  ];
  const r = P.mediasPorCategoria(meses, [solta('Internet', 100)]);
  assert.deepStrictEqual(r, { meses: ['2026-10', '2026-11', '2026-12'], por: { Mercado: 280 } }); // (200 + 90 + 60 + 200 + 260 + 30) / 3
  assert.strictEqual(P.mediasPorCategoria([{ mes: '2026-12', transacoes: [] }], []), null);
});

test('o que falta comprar: item comprado sai da lista e o resto fecha com o que sobra', () => {
  const item = (id, nome, valor, media) => ({ data: '', secao: 'provisionados', recorrenteId: id, nome, descricao: nome, valor, categoria: 'Farmácia', ...(media ? { media } : {}) });
  const nomes = l => l.map(i => [i.nome, i.valor]);
  const linhas = [item(1, 'Vitamina D', 80), item(2, 'Colírio', 50), item(3, 'Protetor', 0), item(4, 'Outras compras', 200, true),
    { ...compra('2027-01-26', 60, 'Farmácia', { descricao: 'Kit COLIRIO e gaze 1/3' }), id: 9 }, { ...compra('2027-01-27', 30, 'Farmácia', { descricao: 'Drogaria' }), id: 10 }];
  const [p] = P.aplicarProvisoes(linhas).itens;
  const r = P.faltaComprar(p, linhas);
  assert.deepStrictEqual(nomes(r.falta), [['Vitamina D', 80], ['Outras compras', 160]]); // 330 - 90 = 240
  assert.deepStrictEqual(nomes(r.comprados), [['Colírio', 50]]);
  // Marcado na mão, para um lado ou para o outro.
  const m = P.faltaComprar(p, linhas, { 1: true, 2: false });
  assert.deepStrictEqual([nomes(m.falta), nomes(m.comprados)], [[['Colírio', 50], ['Outras compras', 190]], [['Vitamina D', 80]]]);
  // Item sozinho na categoria: qualquer compra dela desconta dele.
  const so = [item(1, 'Corte', 45), { ...compra('2027-01-26', 20, 'Farmácia', { descricao: 'Barbearia' }), id: 9 }];
  assert.deepStrictEqual(nomes(P.faltaComprar(P.aplicarProvisoes(so).itens[0], so).falta), [['Corte', 25]]);
});
