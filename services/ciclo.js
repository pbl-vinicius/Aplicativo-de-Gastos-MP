/**
 * services/ciclo.js
 * Ciclo da fatura do cartão: fonte única para "qual é o mês vigente".
 * O ciclo fecha no dia CLOSING_DAY. Do dia seguinte em diante, os gastos
 * já pertencem ao mês seguinte (ex: 25/05 → ciclo de junho).
 * As datas são sempre calculadas no fuso de São Paulo, porque o servidor roda em UTC.
 */

const CLOSING_DAY = 24;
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

// Mês de fatura vigente. Ex: dia 25/05 → 'Jun' (o ciclo de maio fechou dia 24/05).
function getBillingMonth(now) {
  const { month, day } = hojeSP(now);
  return day > CLOSING_DAY ? MESES[(month + 1) % 12] : MESES[month];
}

// Dias decorridos desde o início do ciclo atual (contando hoje).
function getDiasDecorridos(now) {
  const { year, month, day } = hojeSP(now);
  const inicio = day > CLOSING_DAY
    ? Date.UTC(year, month, CLOSING_DAY + 1)
    : Date.UTC(year, month - 1, CLOSING_DAY + 1);
  return Math.max(1, Math.round((Date.UTC(year, month, day) - inicio) / DIA_MS) + 1);
}

// Dias restantes até o fechamento do ciclo atual (contando hoje).
function getDiasRestantes(now) {
  const { year, month, day } = hojeSP(now);
  const fim = day > CLOSING_DAY
    ? Date.UTC(year, month + 1, CLOSING_DAY)
    : Date.UTC(year, month, CLOSING_DAY);
  return Math.round((fim - Date.UTC(year, month, day)) / DIA_MS) + 1;
}

module.exports = { CLOSING_DAY, MESES, getBillingMonth, getDiasDecorridos, getDiasRestantes };
