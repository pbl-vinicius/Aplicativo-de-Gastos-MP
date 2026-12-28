/**
 * services/contas.js
 * Contas que alguém precisa pagar na mão: as faturas dos cartões, os fixos marcados com aviso e as
 * parcelas de uma compra com cronograma. O aviso começa 3 dias antes e só sai com a confirmação.
 *
 * Em cada fixo, "avisar" guarda desde que dia avisar; SEM_AVISO é o que se paga por fora sem precisar
 * de lembrete (na hora, por exemplo); vazio é o que já cai na fatura do cartão principal.
 */

const { somarDias, diasEntre, somarMeses, mesDaData, noMes } = require('./ciclo');

const AVISAR_ANTES = 3;
const COMECO = '2026-12-28'; // dia em que o aviso nasceu: o que venceu antes não é cobrado aqui
const SEM_AVISO = 'sem';
// O cartão principal é o do ciclo do app: fecha 7 dias antes e vence no dia 1.
const PRINCIPAL = { id: 'principal', nome: 'Fatura do cartão', dia: 1 };
const FERIADOS = ['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'];
const MOVEIS = [-48, -47, -2, 60]; // carnaval (segunda e terça), sexta-feira santa e Corpus Christi

function pascoa(ano) {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100, d = Math.floor(b / 4), e = b % 4;
  const g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return `${ano}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String(n % 31 + 1).padStart(2, '0')}`;
}

/** Por que não dá para contar com o banco nesse dia, ou '' se é dia útil. */
function semBanco(data) {
  const semana = new Date(data + 'T00:00:00Z').getUTCDay();
  if (FERIADOS.includes(data.slice(5)) || MOVEIS.includes(diasEntre(pascoa(Number(data.slice(0, 4))), data))) return 'feriado';
  if (semana === 0 || semana === 6) return 'fim de semana';
  return data.endsWith('-12-31') ? 'dia sem banco' : '';
}
/** Último dia útil até o vencimento. */
function pagarAte(vence) {
  let dia = vence;
  while (semBanco(dia)) dia = somarDias(dia, -1);
  return dia;
}

/**
 * hoje, mes: dia e mês de fatura atuais. fixosDe(mes): linhas dos fixos daquele mês. cartoes: os outros cartões.
 * gastoNoCartao(mes): quanto a fatura de um mês fechado deve dar. parcelas: vencimentos com chave, nome e valor.
 * pagas e valores: o que as pessoas confirmaram ou corrigiram, por chave.
 */
function contasAPagar({ hoje, mes, fixosDe, gastoNoCartao, cartoes = [], parcelas = [], pagas = {}, valores = {} }) {
  const todas = [], principal = { ...PRINCIPAL, ...cartoes.find(c => c.id === PRINCIPAL.id) };
  const outros = cartoes.filter(c => c.id !== PRINCIPAL.id);
  for (let m = COMECO.slice(0, 7); m <= somarMeses(hoje.slice(0, 7), 2); m = somarMeses(m, 1)) {
    [principal, ...outros].forEach(c => {
      const vence = noMes(c.dia, m), chave = `fatura:${c.id}:${m}`, certo = chave in valores, ciclo = somarMeses(m, -1);
      if (vence < (c.desde || COMECO) || (c === principal && ciclo > mes)) return;
      const aberta = c === principal && ciclo === mes;
      todas.push({ chave, nome: c.nome, vence, cartao: c.id, aberta, certo, valor: certo ? valores[chave] : c === principal && !aberta ? gastoNoCartao(ciclo) : null });
    });
  }
  for (let m = mesDaData(COMECO); m <= somarMeses(mes, 1); m = somarMeses(m, 1)) {
    fixosDe(m).filter(f => f.avisar && f.avisar !== SEM_AVISO && f.cobrado && f.cobrado >= f.avisar)
      .forEach(f => todas.push({ chave: `fixo:${f.recorrenteId}:${m}`, nome: f.nome, vence: f.cobrado, certo: true, valor: f.valor, recorrenteId: f.recorrenteId, mes: m }));
  }
  parcelas.filter(p => p.vence >= COMECO).forEach(p => todas.push({ certo: true, ...p, valor: p.chave in valores ? valores[p.chave] : p.valor }));

  const contas = todas.map(c => {
    const ate = pagarAte(c.vence), paga = pagas[c.chave];
    return {
      ...c, ...(paga ? { pagaEm: paga.em, valor: paga.valor ?? c.valor } : {}),
      pagarAte: ate, motivo: ate === c.vence ? '' : semBanco(c.vence), dias: diasEntre(hoje, ate), atraso: Math.max(0, diasEntre(c.vence, hoje)),
    };
  }).sort((a, b) => a.pagarAte.localeCompare(b.pagarAte) || (b.valor || 0) - (a.valor || 0));
  const abertas = contas.filter(c => !c.pagaEm), avisar = c => c.dias <= AVISAR_ANTES;
  return {
    avisos: abertas.filter(avisar),
    proximas: abertas.filter(c => !avisar(c) && diasEntre(hoje, c.vence) <= 40),
    pagas: contas.filter(c => c.pagaEm && diasEntre(c.pagaEm, hoje) <= 40).sort((a, b) => b.pagaEm.localeCompare(a.pagaEm)),
    cartoes: [principal, ...outros].map(c => ({ id: c.id, nome: c.nome, dia: c.dia })),
    semDia: fixosDe(mes).filter(f => f.avisar && f.avisar !== SEM_AVISO && !f.cobrado).map(f => ({ recorrenteId: f.recorrenteId, nome: f.nome, valor: f.valor })),
  };
}

module.exports = { contasAPagar, pagarAte, semBanco, COMECO, SEM_AVISO, PRINCIPAL };
