/**
 * services/ciclo.js
 * Ciclo da fatura do cartão: fonte única para "qual é o mês vigente".
 *
 * A fatura vence no dia 1 e fecha DIAS_ANTES_DO_VENCIMENTO dias antes.
 * O dia do fechamento já é o primeiro dia do ciclo seguinte ("melhor dia de compra"),
 * então ele muda com o tamanho do mês: dia 25 em meses de 31 dias, 24 em meses de 30,
 * 22 em fevereiro. Ex: 24/11 → ciclo de dezembro; 24/12 → ainda ciclo de dezembro.
 *
 * As datas são sempre calculadas no fuso de São Paulo, porque o servidor roda em UTC.
 */

const DIAS_ANTES_DO_VENCIMENTO = 7;
const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const DIA_MS = 86400000;

// Data de hoje (ano, mês 0-indexado, dia) no fuso de São Paulo.
function hojeSP(now = new Date()) {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const p = tipo => parseInt(partes.find(x => x.type === tipo).value, 10);
  return { year: p('year'), month: p('month') - 1, day: p('day') };
}

// Primeiro dia do ciclo que começa dentro do mês calendário informado (timestamp UTC).
// É o dia 1 do mês seguinte menos DIAS_ANTES_DO_VENCIMENTO. Date.UTC normaliza meses fora de 0..11.
function inicioDoCicloNoMes(year, month) {
  return Date.UTC(year, month + 1, 1) - DIAS_ANTES_DO_VENCIMENTO * DIA_MS;
}

// Ciclo vigente: mês da fatura (0-indexado), início e fim (timestamps UTC, fim inclusivo) e hoje.
function cicloAtual(now) {
  const { year, month, day } = hojeSP(now);
  const hoje = Date.UTC(year, month, day);
  const viradaDesteMes = inicioDoCicloNoMes(year, month);
  if (hoje >= viradaDesteMes) {
    return { mes: (month + 1) % 12, inicio: viradaDesteMes, fim: inicioDoCicloNoMes(year, month + 1) - DIA_MS, hoje };
  }
  return { mes: month, inicio: inicioDoCicloNoMes(year, month - 1), fim: viradaDesteMes - DIA_MS, hoje };
}

// Mês de fatura vigente. Ex: 25/05 → 'Jun' (a fatura de maio fechou nesse dia).
function getBillingMonth(now) {
  return MESES[cicloAtual(now).mes];
}

// Dias decorridos desde o início do ciclo atual (contando hoje).
function getDiasDecorridos(now) {
  const c = cicloAtual(now);
  return Math.round((c.hoje - c.inicio) / DIA_MS) + 1;
}

// Dias restantes até o fim do ciclo atual (contando hoje).
function getDiasRestantes(now) {
  const c = cicloAtual(now);
  return Math.round((c.fim - c.hoje) / DIA_MS) + 1;
}

// ─── Meses de fatura como "AAAA-MM" ───────────────────────

const iso = ts => new Date(ts).toISOString().slice(0, 10);
const hojeISO = now => iso(cicloAtual(now).hoje);

// Mês de fatura em que cai uma data "AAAA-MM-DD".
function mesDaData(data) {
  const [ano, mes, dia] = data.split('-').map(Number);
  const passou = Date.UTC(ano, mes - 1, dia) >= inicioDoCicloNoMes(ano, mes - 1);
  return somarMeses(data.slice(0, 7), passou ? 1 : 0);
}
function mesAtual(now) { return mesDaData(hojeISO(now)); }

function somarMeses(chave, n) {
  const [ano, mes] = chave.split('-').map(Number);
  return new Date(Date.UTC(ano, mes - 1 + n, 1)).toISOString().slice(0, 7);
}
// Quantos meses vão de a até b.
function distanciaMeses(a, b) {
  const [aa, am] = a.split('-').map(Number), [ba, bm] = b.split('-').map(Number);
  return (ba - aa) * 12 + (bm - am);
}
// Primeiro e último dia do ciclo de um mês de fatura.
function limitesDoMes(chave) {
  const [ano, mes] = chave.split('-').map(Number);
  return { inicio: iso(inicioDoCicloNoMes(ano, mes - 2)), fim: iso(inicioDoCicloNoMes(ano, mes - 1) - DIA_MS) };
}
// Um dia fixo dentro de um mês do calendário. O dia 31 vira o último nos meses mais curtos.
function noMes(dia, mes) {
  const ultimo = Number(iso(Date.parse(somarMeses(mes, 1) + '-01T00:00:00Z') - DIA_MS).slice(8));
  return `${mes}-${String(Math.min(dia, ultimo)).padStart(2, '0')}`;
}
// A data em que um dia fixo do mês (25, por exemplo) cai dentro do ciclo de um mês de fatura.
function diaNoCiclo(dia, chave) {
  const { inicio } = limitesDoMes(chave), cedo = noMes(dia, inicio.slice(0, 7));
  return cedo >= inicio ? cedo : noMes(dia, somarMeses(inicio.slice(0, 7), 1));
}
const somarDias = (data, n) => iso(Date.parse(data + 'T00:00:00Z') + n * DIA_MS);
const diasEntre = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DIA_MS);
const nomeCurto = chave => MESES[Number(chave.slice(5)) - 1];

module.exports = { hojeISO, mesDaData, mesAtual, somarMeses, distanciaMeses, limitesDoMes, noMes, diaNoCiclo, somarDias, diasEntre, nomeCurto, DIAS_ANTES_DO_VENCIMENTO, MESES, cicloAtual, getBillingMonth, getDiasDecorridos, getDiasRestantes };
