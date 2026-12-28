// Quando o aviso de uma conta aparece, o que ele diz e quando ele sai.
const test = require('node:test');
const assert = require('node:assert');
const { contasAPagar, pagarAte, semBanco } = require('../services/contas');
const { mesDaData, diaNoCiclo } = require('../services/ciclo');

const fixo = (id, nome, valor, dia, avisar = '2026-12-28') => ({ id, nome, valor, dia, avisar });
const contas = (hoje, { fixos = [], ...resto } = {}) => contasAPagar({
  hoje, mes: mesDaData(hoje), gastoNoCartao: () => 5000,
  fixosDe: m => fixos.map(f => ({ recorrenteId: f.id, nome: f.nome, valor: f.valor, avisar: f.avisar, cobrado: f.dia ? diaNoCiclo(f.dia, m) : null })), ...resto,
});
const nomes = lista => lista.map(c => c.nome);
const pagarFatura = { 'fatura:principal:2027-01': { em: '2026-12-30', valor: 5000 } };

test('dia útil: fim de semana, feriado fixo, móvel e o último dia do ano', () => {
  assert.deepStrictEqual(['2027-01-01', '2027-01-09', '2027-01-11', '2026-12-31', '2027-02-09', '2027-03-26', '2027-05-27'].map(semBanco),
    ['feriado', 'fim de semana', '', 'dia sem banco', 'feriado', 'feriado', 'feriado']);
  assert.deepStrictEqual(['2027-01-01', '2027-01-10', '2027-01-11', '2027-02-09'].map(pagarAte), ['2026-12-30', '2027-01-08', '2027-01-11', '2027-02-05']);
});

test('o aviso começa 3 dias antes do último dia útil', () => {
  const luz = [fixo(1, 'Luz', 500, 11)], ver = dia => nomes(contas(dia, { fixos: luz, pagas: pagarFatura }).avisos);
  assert.deepStrictEqual([ver('2027-01-07'), ver('2027-01-08'), ver('2027-01-11')], [[], ['Luz'], ['Luz']]);
  const [fatura] = contas('2026-12-28').avisos;
  assert.deepStrictEqual([fatura.vence, fatura.pagarAte, fatura.motivo, fatura.dias, fatura.valor, fatura.certo], ['2027-01-01', '2026-12-30', 'feriado', 2, 5000, false]);
});

test('sem confirmação o aviso continua depois do vencimento, até no mês seguinte', () => {
  const luz = [fixo(1, 'Luz', 500, 11)];
  const [c] = contas('2027-01-13', { fixos: luz, pagas: pagarFatura }).avisos;
  assert.deepStrictEqual([c.nome, c.atraso], ['Luz', 2]);
  const tarde = contas('2027-02-09', { fixos: luz, pagas: pagarFatura }).avisos;
  assert.deepStrictEqual(tarde.map(x => x.vence), ['2027-01-11', '2027-02-01', '2027-02-11']);
  const paga = contas('2027-01-13', { fixos: luz, pagas: { ...pagarFatura, 'fixo:1:2027-01': { em: '2027-01-12', valor: 480 } } });
  assert.deepStrictEqual([nomes(paga.avisos), paga.pagas[0].nome, paga.pagas[0].valor], [[], 'Luz', 480]);
});

test('só entra o que se paga na mão, e do dia em que o aviso foi ligado em diante', () => {
  const fixos = [fixo(1, 'No cartão', 10, 11, null), fixo(2, 'Na hora', 20, 11, 'sem'), fixo(3, 'Sem dia', 30, null), fixo(4, 'Ligado depois', 40, 5, '2027-01-08')];
  const c = contas('2027-01-11', { fixos, pagas: pagarFatura });
  assert.deepStrictEqual([c.avisos, nomes(c.proximas), nomes(c.semDia)], [[], ['Fatura do cartão', 'Ligado depois'], ['Sem dia']]);
});

test('outros cartões e parcelas com data; o dia 31 vira o último do mês', () => {
  const cartoes = [{ id: 'principal', nome: 'Fatura A' }, { id: 'b', nome: 'Fatura B', dia: 1, desde: '2026-12-28' }, { id: 'c', nome: 'Fatura C', dia: 14, desde: '2026-12-28' }];
  const c = contas('2026-12-28', { cartoes, fixos: [fixo(1, 'Carro', 2000, 31)], parcelas: [{ chave: 'parcela:1:2027-01-25:Mensal', nome: 'Casa', vence: '2027-01-25', valor: 800 }] });
  assert.deepStrictEqual(nomes(c.avisos), ['Fatura A', 'Carro', 'Fatura B']);
  assert.deepStrictEqual(c.proximas.map(x => [x.nome, x.vence]), [['Fatura C', '2027-01-14'], ['Casa', '2027-01-25'], ['Carro', '2027-01-31'], ['Fatura A', '2027-02-01'], ['Fatura B', '2027-02-01']].sort((a, b) => pagarAte(a[1]).localeCompare(pagarAte(b[1]))));
  assert.strictEqual(c.proximas.find(x => x.nome === 'Fatura A').aberta, true);
});
