/**
 * services/mensagens.js
 * Textos que o bot manda sozinho quando o app usa o banco. Funções puras.
 *
 * Um aviso só sai quando a situação muda ou depois de alguns dias, para o grupo não virar
 * ruído: "registro" guarda quando cada aviso saiu pela última vez.
 */

const { diasEntre } = require('./ciclo');

const real = n => 'R$ ' + Math.round(Math.abs(n)).toLocaleString('pt-BR');
const dm = iso => iso.slice(8) + '/' + iso.slice(5, 7);
const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function descreverSaida(o) {
  if (o.id === 'cortar') return `<b>${o.titulo}:</b> ${o.cortes.slice(0, 3).map(c => `${esc(c.categoria)} até ${real(c.semanaDepois)} por semana`).join(', ')}`;
  if (o.id === 'adiar') return `<b>${o.titulo}:</b> ${o.compras.map(c => `${esc(c.descricao)} (${real(c.valor)})`).join(', ')}`;
  return `<b>${o.titulo}:</b> ${real(o.novaMeta)}${o.faltaPara > 0 ? `, mas faltam ${real(o.faltaPara)} para a ${esc(o.paraQue)}` : ''}`;
}

/** Devolve { mensagens, registro }. "enviados" é o registro anterior: { chave: { em, estado } }. */
function avisosDoDia(ctx, enviados, hoje) {
  const registro = {}, mensagens = [];
  const avisar = (chave, estado, intervalo, texto) => {
    const antes = enviados[chave];
    const recente = antes && antes.estado === estado && diasEntre(antes.em, hoje) < intervalo;
    registro[chave] = recente ? antes : { em: hoje, estado };
    if (!recente) mensagens.push(texto);
  };
  const { saidas, plano, semana, vr, previsao } = ctx;

  // O mês saiu da rota e ainda não há um plano escolhido. Nos 3 primeiros dias é cedo para dizer.
  if (saidas.opcoes.length && !plano && previsao.dia >= 4) {
    avisar('rota', saidas.situacao, 5, [
      `🧭 <b>No ritmo atual faltam ${real(saidas.falta)} para a meta de ${real(ctx.metaEconomia)}</b>`,
      `Ainda há ${previsao.faltam} dias para ajustar. Saídas:`,
      ...saidas.opcoes.map(o => '• ' + descreverSaida(o)),
      'Escolha uma na aba Plano do app.',
    ].join('\n'));
  }
  // Uma categoria do plano passou do teto.
  (plano && plano.cortes || []).filter(c => c.estado === 'bad').forEach(c => {
    avisar('plano:' + c.categoria, 'bad', 30, `⚠️ <b>${esc(c.categoria)} passou do teto do plano</b>\nForam ${real(c.gasto)} de ${real(c.teto)} desde ${dm(plano.desde)}.`);
  });
  if (semana.limite > 0 && semana.resta < 0) {
    avisar('semana:' + semana.de, 'passou', 30, `📆 <b>O limite da semana acabou</b>\nForam ${real(semana.gasto)} de ${real(semana.limite)}. A semana vai até ${dm(semana.ate)}.`);
  }
  if (vr) {
    if (vr.estado === 'acabou') avisar('vr', 'acabou' + vr.creditoEm, 60, `🍽️ <b>O vale acabou</b>\nO próximo cai em ${dm(vr.proximoEm)}. Até lá, mercado e comida saem do cartão${vr.custoSem > 0 ? `: perto de ${real(vr.custoSem)}` : ''}.`);
    else if (vr.estado === 'acaba-antes' && diasEntre(hoje, vr.acabaEm) <= 5) {
      avisar('vr', 'perto' + vr.creditoEm, 60, `🍽️ <b>O vale deve acabar em ${dm(vr.acabaEm)}</b>\nFaltam ${vr.diasSem} dias entre isso e o próximo crédito. Para durar, use até ${real(vr.idealPorDia)} por dia.`);
    } else if (vr.lidoEm === null || diasEntre(vr.lidoEm, hoje) >= 7) {
      avisar('vr-saldo', 'pedir', 7, '🍽️ <b>Quanto tem no vale?</b>\nResponda aqui com "saldo va" e o valor. Exemplo: saldo va 620');
    }
  }
  // Parcela grande da casa chegando: um lembrete um mês antes e outro na semana.
  ctx.bens.flatMap(b => (b.proximos || []).map(p => ({ ...p, bem: b.nome }))).filter(p => !p.mensal).forEach(p => {
    const dias = diasEntre(hoje, p.data);
    if (dias <= 30) avisar(`parcela:${p.data}`, dias <= 7 ? 'semana' : 'mes', 60, `🏠 <b>${esc(p.nome)} de ${real(p.valor)} em ${dm(p.data)}</b>\n${esc(p.bem)}${p.pagaCom ? `, no plano de pagar com: ${esc(p.pagaCom)}` : ''}.${p.coberto > 0 ? ` Já tem ${real(p.coberto)} guardados para ela.` : ''}`);
  });
  return { mensagens, registro: { ...Object.fromEntries(Object.entries(enviados).filter(([, v]) => diasEntre(v.em, hoje) < 60)), ...registro } };
}

function resumoDaSemana(ctx) {
  const { semana: s, previsao: p, plano, vr } = ctx;
  const passada = s.semanas[s.semanas.findIndex(x => x.atual) - 1];
  const linhas = [`📆 <b>Semana de ${dm(s.de)} a ${dm(s.ate)}</b>`, ''];
  linhas.push(s.resta >= 0 ? `Dá para gastar ${real(s.resta)} até ${dm(s.ate)}, cerca de ${real(s.porDia)} por dia.` : `O limite desta semana já passou em ${real(s.resta)}.`);
  if (passada) linhas.push(`Na semana passada foram ${real(passada.gasto)}.`);
  linhas.push(p.falta > 50
    ? `No ritmo atual o mês fecha com ${real(p.sobraProjetada)}${p.sobraProjetada < 0 ? ' negativos' : ' de sobra'}, ${real(p.falta)} abaixo da meta.`
    : `No ritmo atual a meta de ${real(ctx.metaEconomia)} fecha${p.folga > 50 ? ` com ${real(p.folga)} de folga` : ''}.`);
  if (plano && plano.cortes.length) linhas.push('', '<b>Plano em curso</b>', ...plano.cortes.map(c => `• ${esc(c.categoria)}: ${c.resta >= 0 ? `restam ${real(c.resta)}` : `passou ${real(c.resta)}`} de ${real(c.teto)}`));
  if (vr && vr.saldo !== null) linhas.push('', `🍽️ Vale: ${real(vr.saldo)}${vr.acabaEm ? `, deve acabar em ${dm(vr.acabaEm)}` : ''}.`);
  return linhas.join('\n');
}

module.exports = { avisosDoDia, resumoDaSemana };
