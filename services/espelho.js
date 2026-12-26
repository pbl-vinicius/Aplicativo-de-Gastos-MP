/**
 * services/espelho.js
 * Cópia do banco na planilha, para quem prefere olhar por lá. É só de ida: o app escreve nas
 * abas "DinDin Resumo" e "DinDin Gastos" e nunca lê delas. As outras abas não são tocadas.
 */

const { q } = require('./db');
const { hojeISO, mesAtual, somarMeses } = require('./ciclo');
const { nomeDoMes, categoriaDe, aplicarProvisoes, soma, arred } = require('./previsao');

const RESUMO = 'DinDin Resumo', GASTOS = 'DinDin Gastos';
const INTERVALO = 2 * 60 * 1000;
const br = iso => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : 'fixo');
// Texto que começa com = + - @ viraria fórmula.
const texto = v => { const s = String(v == null ? '' : v); return /^[=+\-@]/.test(s) ? ' ' + s : s; };

/** Monta as duas abas. Função pura: ctx do mês e os meses do ano [{ mes, receita, meta, linhas }]. */
function montarAbas(ctx, meses) {
  const p = ctx.previsao, s = ctx.semana;
  const cab = meses.map(m => nomeDoMes(m.mes).replace(/^./, c => c.toUpperCase()));
  const totais = meses.map(m => arred(soma(m.linhas, t => t.valor)));
  const cats = [...new Set(meses.flatMap(m => m.linhas.map(categoriaDe)))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const resumo = [
    ['DinDin', `Atualizado em ${br(hojeISO())}. Aba escrita pelo app: mude os gastos no app ou no Telegram.`],
    [],
    ['Hoje', `Fatura de ${nomeDoMes(ctx.mes)}`],
    ['Ainda dá para gastar no mês', ctx.saldoRestante],
    ['Dá para gastar por dia', p.faltam >= 0 ? arred(Math.max(0, ctx.saldoRestante) / (p.faltam + 1)) : 0],
    ['Limite da semana', s.limite],
    ['Já gasto na semana', s.gasto],
    ['Gasto no mês até agora', ctx.totalGasto],
    ['Sobra prevista no fim do mês', p.sobraProjetada],
    ['Meta de guardar', ctx.metaEconomia],
    ['Saldo do vale', ctx.vr && ctx.vr.saldo !== null ? ctx.vr.saldo : 'sem saldo informado'],
    [],
    ['Mês a mês', ...cab],
    ['Receita', ...meses.map(m => m.receita)],
    ['Gasto', ...totais],
    ['Sobra', ...meses.map((m, i) => arred(m.receita - totais[i]))],
    ['Meta', ...meses.map(m => m.meta)],
    [],
    ['Por categoria', ...cab],
    ...cats.map(c => [texto(c), ...meses.map(m => arred(soma(m.linhas.filter(t => categoriaDe(t) === c), t => t.valor)))]),
    [],
    ['Patrimônio', 'Valor', 'Total ou alvo'],
    ...ctx.bens.flatMap(b => [
      [texto(b.naReserva ? `${b.nome} (parte da reserva)` : b.nome), b.valor === null ? 'a preencher' : b.valor, b.alvo === null ? '' : b.alvo],
      ...(b.guardado && b.guardado.parcelas ? [[texto(`${b.nome}: guardado para as parcelas`), b.guardado.parcelas.valor]] : []),
      ...(b.guardado && b.guardado.chaves ? [[texto(`${b.nome}: guardado para as chaves`), b.guardado.chaves.valor]] : []),
    ]),
  ];
  const gastos = [['Fatura', 'Data', 'Descrição', 'Valor', 'Categoria', 'Quem', 'Pago com', 'Evento']];
  [...meses].reverse().forEach(m => {
    const linhas = [...m.linhas.filter(t => t.valor), ...m.vr].sort((a, b) => String(b.data).localeCompare(String(a.data)));
    linhas.forEach(t => gastos.push([m.mes, br(t.data), texto(t.descricao), t.valor, texto(t.categoria), texto(t.quem || ''), t.meio === 'vr' ? 'vale' : 'cartão', texto(t.evento || '')]));
  });
  return { resumo, gastos };
}

async function lerMeses() {
  const { mesDoBanco } = require('./nucleo');
  const atual = mesAtual(), meses = [];
  for (let m = `${atual.slice(0, 4)}-01`; m <= atual; m = somarMeses(m, 1)) meses.push(await mesDoBanco(m));
  return meses.map(m => ({ ...m, linhas: aplicarProvisoes(m.linhas).linhas }));
}

function cliente() {
  const { google } = require('googleapis');
  const auth = new google.auth.GoogleAuth({ credentials: JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON), scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  return google.sheets({ version: 'v4', auth }).spreadsheets;
}

async function escrever(api = cliente()) {
  const spreadsheetId = process.env.SPREADSHEET_ID;
  const ctx = await require('./nucleo').getContextoCompleto();
  const { resumo, gastos } = montarAbas(ctx, await lerMeses());

  const { data } = await api.get({ spreadsheetId, fields: 'sheets.properties(sheetId,title,gridProperties(rowCount))' });
  const abas = data.sheets.map(s => s.properties);
  const faltam = [RESUMO, GASTOS].filter(t => !abas.some(a => a.title === t));
  if (faltam.length) {
    const r = await api.batchUpdate({ spreadsheetId, requestBody: { requests: faltam.map((title, i) => ({
      addSheet: { properties: { title, index: i, gridProperties: { frozenRowCount: 1, ...(title === RESUMO ? { frozenColumnCount: 1 } : {}) } } },
    })) } });
    const novas = r.data.replies.map(x => x.addSheet.properties);
    abas.push(...novas);
    await api.batchUpdate({ spreadsheetId, requestBody: { requests: novas.flatMap(({ sheetId, title }) => {
      const dinheiro = { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: 'R$ #,##0.00' } } };
      const faixa = title === RESUMO ? { startRowIndex: 3, startColumnIndex: 1, endColumnIndex: 14 } : { startRowIndex: 1, startColumnIndex: 3, endColumnIndex: 4 };
      return [
        { repeatCell: { range: { sheetId, ...faixa }, cell: dinheiro, fields: 'userEnteredFormat.numberFormat' } },
        { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: 'userEnteredFormat.textFormat.bold' } },
        { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: title === RESUMO ? 0 : 2, endIndex: title === RESUMO ? 1 : 3 }, properties: { pixelSize: 240 }, fields: 'pixelSize' } },
      ];
    }) } });
  }
  // Uma aba nova tem 1.000 linhas; quando os gastos passam disso, ela precisa crescer antes.
  const crescer = [[RESUMO, resumo], [GASTOS, gastos]].flatMap(([titulo, linhas]) => {
    const { sheetId, gridProperties } = abas.find(a => a.title === titulo);
    const falta = linhas.length - ((gridProperties || {}).rowCount || 0);
    return falta > 0 ? [{ appendDimension: { sheetId, dimension: 'ROWS', length: falta + 500 } }] : [];
  });
  if (crescer.length) await api.batchUpdate({ spreadsheetId, requestBody: { requests: crescer } });
  await api.values.batchClear({ spreadsheetId, requestBody: { ranges: [`'${RESUMO}'!A:Z`, `'${GASTOS}'!A:Z`] } });
  await api.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: 'RAW', data: [
    { range: `'${RESUMO}'!A1`, values: resumo }, { range: `'${GASTOS}'!A1`, values: gastos },
  ] } });
}

// Assinatura do que mudou, para só escrever na planilha quando há novidade (ou o dia virou).
async function assinatura() {
  const [r] = await q(`SELECT
    (SELECT md5(COALESCE(string_agg(g::text, '|' ORDER BY id), '')) FROM gastos g WHERE mes >= $1) || (SELECT md5(COALESCE(string_agg(r::text, '|' ORDER BY id), '')) FROM recorrentes r)
    || (SELECT md5(COALESCE(string_agg(b::text, '|' ORDER BY id), '')) FROM bens b) || (SELECT md5(COALESCE(string_agg(m::text, '|' ORDER BY mes), '')) FROM metas_mes m)
    || (SELECT md5(COALESCE(string_agg(v::text, '|' ORDER BY id), '')) FROM vr_saldos v) || (SELECT md5(COALESCE(string_agg(a::text, '|'), '')) FROM recorrentes_mes a)
    || (SELECT md5(COALESCE(string_agg(p::text, '|' ORDER BY id), '')) FROM planejadas p) AS s`, [`${mesAtual().slice(0, 4)}-01`]);
  return hojeISO() + r.s;
}

let anterior = null, rodando = false;
async function conferir() {
  if (rodando) return;
  rodando = true;
  try {
    const agora = await assinatura();
    if (agora !== anterior) { await escrever(); anterior = agora; }
  } catch (err) { console.error('[espelho] não consegui atualizar a planilha:', err.message); }
  rodando = false;
}
function iniciar() {
  if (String(process.env.ESPELHO_PLANILHA || 'true') === 'false') return;
  conferir();
  setInterval(conferir, INTERVALO).unref();
}

module.exports = { montarAbas, escrever, iniciar, lerMeses };
