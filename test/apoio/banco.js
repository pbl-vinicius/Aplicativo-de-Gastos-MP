// Banco em memória e uma planilha inventada, para testar o app inteiro sem Postgres nem Google.
const { PGlite } = require('@electric-sql/pglite');
const { mock } = require('node:test');
const db = require('../../services/db');

// Dia 10/02/2027: ciclo de fevereiro (25/01 a 21/02), dia 17 de 28.
const HOJE = '2027-02-10';
function pararRelogio(dia = HOJE) {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: new Date(dia + 'T15:00:00Z') });
}

const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const COLUNAS = 11; // cada mês ocupa 11 colunas no Extrato

// blocos: { Dez: [[data, descrição, valor, categoria] ou ['título da seção']] }
function planilha(blocos) {
  const extrato = [[], []];
  MESES.forEach((m, b) => {
    extrato[0][b * COLUNAS] = m;
    extrato[1][b * COLUNAS] = 'Data da despesa';
    (blocos[m] || []).forEach((l, i) => {
      const r = extrato[i + 2] = extrato[i + 2] || [];
      const [data, descricao, valor, categoria] = l.length === 1 ? ['', l[0]] : l;
      Object.assign(r, { [b * COLUNAS]: data, [b * COLUNAS + 1]: descricao, [b * COLUNAS + 2]: valor, [b * COLUNAS + 4]: categoria });
    });
  });
  const linha = (nome, ...v) => [nome, ...v];
  const dashboard = [
    linha('', ...MESES), linha('Receita', ...MESES.map(() => 9000)), linha('Quanto queremos economizar', ...MESES.map(() => 1000)),
    linha('Provisionado'), ...['Moradia', 'Mercado', 'Comida fora', 'Lazer', 'Outros'].map(c => [c, 0]), linha('Investimentos'),
  ];
  return { extrato, dashboard, limites: [['Categoria', 'Limite'], ['Lazer', 300], ['Inexistente', 10]] };
}

const SEMENTE = {
  meta: 1000, metaPara: { nome: 'parcela da casa', valor: 800 }, pular: ['Natal'],
  rendas: [{ descricao: 'Salário', valor: 10000 }, { descricao: 'Bico', valor: 500, fim: '2027-01' }],
  vr: { nome: 'Vale', valor: 900, dia: 'ultimo-util', diaConfirmado: true, excecoes: {} },
  bens: [
    { tipo: 'reserva', nome: 'Reserva', valor: 20000, alvo: 25000, atualizadoEm: '2027-01-10' },
    { tipo: 'investimento', nome: 'Fundo', valor: 5000, atualizadoEm: '2027-01-10' },
    { tipo: 'compra', nome: 'Carro', valor: 10000, parcelaDe: 'Carro' },
    { tipo: 'compra', nome: 'Casa', valor: 30000, alvo: 100000, atualizadoEm: '2026-12-20', extra: {
      total: 400000, chaves: { em: '2030-03-10', valor: 300000 },
      cronograma: [{ nome: 'Mensal', valor: 800, em: '2027-01-25', vezes: 24 }, { nome: 'Intermediária', valor: 6000, em: '2027-02-25', pagaCom: 'bônus' }],
    } },
  ],
};

let pg = null;
async function novoBanco() {
  // TESTE_DATABASE_URL roda os mesmos testes em um Postgres de verdade. Precisa ser um banco vazio, só para isso.
  pg = process.env.TESTE_DATABASE_URL ? new (require('pg').Pool)({ connectionString: process.env.TESTE_DATABASE_URL }) : new PGlite();
  db.usar(pg);
  await db.iniciar();
  return db;
}
// Sem fechar, o banco em memória segura o processo dos testes.
async function fecharBanco() { await (pg.close ? pg.close() : pg.end()); }

module.exports = { HOJE, pararRelogio, planilha, SEMENTE, novoBanco, fecharBanco };
