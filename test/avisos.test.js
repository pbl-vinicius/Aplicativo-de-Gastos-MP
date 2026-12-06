const test = require('node:test');
const assert = require('node:assert');
const { acharAvisos, lerParcela } = require('../services/avisos');

const t = (data, descricao, valor) => ({ data, descricao, valor });

test('lê o número da parcela no fim da descrição', () => {
  assert.deepStrictEqual(lerParcela('Seguro Carro 9/10'), { base: 'seguro carro', n: 9, de: 10 });
  assert.strictEqual(lerParcela('café').n, null);
});

test('mesma parcela duas vezes no mês vira aviso', () => {
  const a = acharAvisos([t('2026-11-09', 'Seguro 9/10', 339), t('2026-12-09', 'Seguro 9/10', 339)], [t('2026-11-09', 'Seguro 8/10', 339)], { mes: 'Dez' });
  assert.strictEqual(a.length, 1);
  assert.strictEqual(a[0].tipo, 'parcela-repetida');
});

test('duas parcelas da mesma compra no mesmo mês', () => {
  const a = acharAvisos([t('2026-11-04', 'remedio 2/3', 249.79), t('2026-12-04', 'remedio 3/3', 249.79)], [t('2026-11-04', 'remedio 2/3', 249.79)], { mes: 'Dez' });
  assert.deepStrictEqual(a.map(x => x.tipo), ['parcelas-juntas']);
});

test('parcela com o mesmo número do mês anterior', () => {
  const a = acharAvisos([t('2026-12-04', 'jogo 2/4', 100)], [t('2026-11-04', 'jogo 2/4', 100)], { mes: 'Dez', mesAnterior: 'Nov' });
  assert.deepStrictEqual(a.map(x => x.tipo), ['parcela-parada']);
});

test('mesmo gasto no mesmo dia avisa; em dias diferentes não', () => {
  const a = acharAvisos([t('2026-11-23', 'mercado', 69.5), t('2026-11-23', 'mercado', 69.5), t('2026-11-29', 'Tag', 50), t('2026-12-01', 'Tag', 50)], []);
  assert.deepStrictEqual(a.map(x => x.tipo), ['gasto-repetido']);
});

test('compra grande parecida no mês anterior, em dia vizinho', () => {
  const a = acharAvisos([t('2026-11-24', 'Hoteis.com', 1885.74), t('2026-11-24', 'pizza', 80)], [t('2026-11-23', 'hotel', 1890), t('2026-11-23', 'lanche', 80)], { mesAnterior: 'Nov' });
  assert.deepStrictEqual(a.map(x => x.tipo), ['parecido-mes-anterior']);
});

test('sequência normal de parcelas não gera aviso', () => {
  const a = acharAvisos([t('2026-12-09', 'Seguro 9/10', 339), t('', 'Aluguel', 4000)], [t('2026-11-09', 'Seguro 8/10', 339), t('', 'Aluguel', 4000)]);
  assert.strictEqual(a.length, 0);
});

// ─── Meta de economia: achar a célula certa no Dashboard ───
const { acharCelulaMeta } = require('../services/inbox');
test('acha a célula da meta pelo rótulo e pelo mês', () => {
  const rows = [['', 'Jan', 'Fev', 'Dez'], ['Receita', 1, 2, 3], [], ['Quanto queremos economizar', '', 1000, 3000]];
  const c = acharCelulaMeta(rows, 'Dez');
  assert.strictEqual(c.a1, 'Dashboard!D4');
  assert.strictEqual(c.atual, 3000);
  assert.strictEqual(acharCelulaMeta(rows, 'Mar'), null);
  assert.strictEqual(acharCelulaMeta([['', 'Jan']], 'Jan'), null);
});

// ─── Provisões: a compra real abate a provisão da mesma categoria ───
const { abaterProvisoes, secaoDoTitulo } = require('../services/provisoes');
test('compra com data abate a provisão da categoria, até zerar', () => {
  const p = (descricao, valor, categoria) => ({ data: '', descricao, valor, categoria, secao: 'provisionados' });
  const c = (descricao, valor, categoria, data = '2026-12-01') => ({ data, descricao, valor, categoria, secao: 'lancado' });
  const r = abaterProvisoes([
    p('Gasolina', 800, 'Carro'), p('Mercado Extra', 400, 'Mercado'), p('Saídas', 400, 'Lazer'),
    c('posto', 200, 'Carro'), c('estacionamento', 30, 'Carro'),
    c('mercado', 300, 'Mercado'), c('mercado', 250, 'Mercado'),   // passa da provisão
    c('seguro 9/10', 339, 'Carro'),                                // parcela não abate
    { data: '', descricao: 'Carro 8/18', valor: 2222, categoria: 'Carro', secao: 'fixos' }, // fixo não abate
    c('sem categoria', 50, ''),
  ]);
  const por = Object.fromEntries(r.itens.map(i => [i.categoria, i]));
  assert.strictEqual(por.Carro.abatido, 230);
  assert.strictEqual(por.Carro.sobra, 570);
  assert.strictEqual(por.Mercado.abatido, 400);
  assert.strictEqual(por.Mercado.sobra, 0);
  assert.strictEqual(por.Lazer.abatido, 0);
  assert.strictEqual(r.totalAbatido, 630);
});
test('reconhece os títulos das seções do Extrato', () => {
  assert.strictEqual(secaoDoTitulo('⬇ Provisionados ⬇'), 'provisionados');
  assert.strictEqual(secaoDoTitulo('⬇  Base para funcionarm, não mexer ⬇'), 'outros');
  assert.strictEqual(secaoDoTitulo('2026-12-01'), null);
});

test('categorias em ordem alfabética, com Outros por último', () => {
  const { ordenarCategorias } = require('../services/inbox');
  assert.deepStrictEqual(
    ordenarCategorias(['Outros', 'Mercado', 'água', 'Carro', 'Élio', 'bar']),
    ['água', 'bar', 'Carro', 'Élio', 'Mercado', 'Outros'],
  );
});
