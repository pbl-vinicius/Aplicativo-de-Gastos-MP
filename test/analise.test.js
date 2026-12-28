// Testes da análise de economia, com nomes e números inventados.
const test = require('node:test');
const assert = require('node:assert');
const { analisar } = require('../services/analise');

const compra = (data, valor, descricao, categoria, extra = {}) => ({ data, valor, descricao, categoria, secao: 'lancado', ...extra });
let n = 0;
const assina = (nome, valor) => ({ recorrenteId: ++n, data: '', secao: 'assinaturas', nome, descricao: nome, valor, categoria: 'Assinaturas' });
const olhar = (transacoes, anteriores = [], extra = {}) => analisar({ hoje: '2026-12-28', transacoes, anteriores, ...extra });
const nomes = l => l.map(i => i.titulo);

test('sem histórico nem assinaturas não há o que sugerir', () => {
  const a = olhar([]);
  assert.deepStrictEqual([a.total, a.base, a.cortar, a.tirar, a.trocar, a.atencao, a.habitos], [0, null, [], [], [], [], []]);
});

test('assinatura repetida vira uma só e a economia é o que sobra', () => {
  const a = olhar([assina('iCloud Ana', 19.9), assina('iCloud Beto', 19.9), assina('Meli+ Ana', 10), assina('Meli+ Beto', 10)]);
  assert.deepStrictEqual(a.trocar.map(i => [i.titulo, i.economia, i.assinaturas.length]), [['Um iCloud para a família', 19.9, 2], ['Um Meli+ só', 10, 2]]);
  assert.strictEqual(a.total, 29.9);
  assert.deepStrictEqual(olhar([assina('iCloud Ana', 19.9)]).trocar, []);
});

test('o YouTube mais barato depende de já ter o Google One de 2 TB', () => {
  assert.deepStrictEqual(olhar([assina('YouTube', 34.9)]).trocar.map(i => [i.titulo, i.economia]), [['YouTube assinado pelo site', 8]]);
  assert.deepStrictEqual(olhar([assina('YouTube', 34.9), assina('Drive', 49.99)]).trocar.map(i => [i.titulo, i.economia]), [['YouTube junto do Google One', 11.91]]);
  assert.deepStrictEqual(olhar([assina('YouTube', 22.99), assina('Drive', 49.99)]).trocar, []);
});

test('nome desconhecido vira pergunta, e serviço conhecido sem motivo não aparece', () => {
  const a = olhar([assina('Zyx', 60), assina('Netflix', 45), assina('Seguro residencial', 80)]);
  assert.deepStrictEqual(a.tirar.map(i => [i.titulo, i.economia]), [['Zyx', 60]]);
});

test('categoria acima da média dos meses entra em cortar, sem viagem nem remédio', () => {
  const mes = (m, dia, comida, remedio) => ({ mes: m, transacoes: [compra(dia, comida, 'jantar', 'Comida fora'), compra(dia, remedio, 'farmácia', 'Remédios'), compra(dia, 900, 'hotel', 'Comida fora', { evento: 'Viagem' })] });
  const a = olhar([], [mes('2026-10', '2026-10-01', 300, 100), mes('2026-11', '2026-11-01', 300, 100), mes('2026-12', '2026-12-01', 900, 900)]);
  assert.deepStrictEqual(a.cortar.map(i => [i.titulo, i.economia, i.media]), [['Comida fora', 400, 500]]);
  assert.strictEqual(a.base, '2026-12');
});

test('compra sem data da planilha conta na média, mas conta fixa que se repete não', () => {
  const solta = (valor, descricao) => ({ data: '', valor, descricao, categoria: 'Comida fora', secao: 'fixos' });
  const a = olhar([], [
    { mes: '2026-11', transacoes: [solta(600, 'festival'), solta(200, 'clube do almoço')] },
    { mes: '2026-12', transacoes: [compra('2026-12-01', 1000, 'jantar', 'Comida fora'), solta(200, 'clube do almoço')] },
  ]);
  assert.deepStrictEqual(a.cortar.map(i => i.media), [800]);
});

test('juros da fatura, cobrança fora da lista e conta que subiu pedem atenção', () => {
  const luz = v => ({ data: '', valor: v, nome: 'Luz', descricao: 'Luz', categoria: 'Serviços básicos', secao: 'fixos' });
  const a = olhar([luz(300), assina('Spotify', 23.9)], [
    { mes: '2026-11', transacoes: [luz(200)] },
    { mes: '2026-12', transacoes: [luz(300), compra('2026-12-02', 23.9, 'Spotify', 'Assinaturas'), compra('2026-12-03', 40, 'Notion', 'Assinaturas'), compra('2026-12-05', 250, 'Encargos por atraso', 'Outros', { evento: 'Fatura' })] },
  ]);
  assert.deepStrictEqual(a.atencao.map(i => [i.titulo, i.valor]), [['Fatura paga com atraso', 250], ['Luz subiu', 100], ['Notion fora da lista', 40]]);
  assert.deepStrictEqual(nomes(a.habitos), ['Fatura em débito automático']);
  assert.strictEqual(a.total, 0); // atenção não é economia mensal
});

test('sugestão oculta sai da lista e do total', () => {
  const lista = [assina('Zyx', 60), assina('Decade', 50)], a = olhar(lista, [], { ocultas: ['tirar:zyx', 'tirar:que-nao-existe-mais'] });
  assert.deepStrictEqual([nomes(a.tirar), a.total, a.ocultas], [['Decade'], 50, 1]);
});
