/**
 * services/trocas.js
 * Assinaturas conhecidas que saem mais barato de outro jeito, ou que dá para deixar de pagar.
 * Os preços são públicos e foram conferidos em PRECOS_DE; cada item leva o link de onde saiu.
 * Ao atualizar um preço, atualizar também a data.
 */

const { servicoDe } = require('../public/servicos');

const PRECOS_DE = '2026-12-28';
const PRECO = { youtube: 26.9, youtubeNoGoogleOne: 22.99, googleOne2TB: 49.99, claudeAnual: 1100, wellhubGold: 319.99, wellhubSilver: 199.99, seguroPorAno: 1405, milheiro: 26 };

const arred = v => Math.round(v * 100) / 100;
const soma = l => l.reduce((s, a) => s + a.valor, 0);
const brl = v => 'R$ ' + v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const brl0 = v => 'R$ ' + Math.round(v).toLocaleString('pt-BR');
const ehSeguro = nome => /segur[oa]\b/i.test(nome);
const logoDe = nome => (servicoDe(nome) || {}).logo || '';

// Cada troca recebe as assinaturas do seu serviço e a lista inteira, e devolve null quando não se aplica.
const TROCAS = [
  { chave: 'icloud', titulo: 'Um iCloud para a família', link: 'https://support.apple.com/pt-br/108047', ver: l => l.length > 1 && {
    hoje: `hoje são ${l.length} planos, ${brl(soma(l))}`, economia: soma(l) - Math.max(...l.map(a => a.valor)),
    detalhe: 'Todo plano do iCloud+ pode ser dividido com até cinco pessoas da família, e as fotos de cada um continuam separadas. Quem fica com o plano liga o Compartilhamento Familiar e o outro cancela o seu. Antes, vejam se o que os dois guardam cabe num plano só.',
  } },
  { chave: 'meli', logo: 'mercado-livre', titulo: 'Um Meli+ só', link: 'https://exame.com/tecnologia/examelab/meli-essencial-sobe-para-r-1290-em-janeiro-veja-como-conferir-sua-cobranca/', ver: l => l.length > 1 && {
    hoje: `hoje são ${l.length}, ${brl(soma(l))}`, economia: soma(l) - Math.max(...l.map(a => a.valor)),
    detalhe: 'Se as compras do Mercado Livre saírem sempre pela mesma conta, o frete grátis dela já resolve e a outra assinatura sobra.',
  } },
  { chave: 'youtube', titulo: 'YouTube junto do Google One', link: 'https://tecnoblog.net/noticias/google-one-libera-desconto-no-youtube-premium-no-brasil/', ver: ([y], todas) => {
    const noOne = todas.some(a => ['google-drive', 'google-one'].includes(logoDe(a.nome)) && Math.abs(a.valor - PRECO.googleOne2TB) < 1), novo = noOne ? PRECO.youtubeNoGoogleOne : PRECO.youtube;
    return y.valor - novo >= 3 && y.valor < 40 && {
      titulo: noOne ? undefined : 'YouTube assinado pelo site', hoje: `de ${brl(y.valor)} para ${brl(novo)}`, economia: y.valor - novo,
      detalhe: noOne ? `Quem paga o Google One de 2 TB pode somar o YouTube Premium por ${brl(novo)}. No site do YouTube, sozinho, ele custa ${brl(PRECO.youtube)}. Só funciona se o Google One foi assinado direto no Google, não pela Apple. Cancele o atual antes, para não pagar dois.`
        : `No site do YouTube o plano individual custa ${brl(novo)}. Cancele o atual e assine de novo pelo navegador.`,
    };
  } },
  { chave: 'claude', titulo: 'Claude no plano anual', link: 'https://canaltech.com.br/inteligencia-artificial/como-assinar-claude-mais-barato/', ver: l => {
    const pro = l.filter(a => a.valor > 100 && a.valor < 140), mes = PRECO.claudeAnual / 12;
    return pro.length > 0 && {
      hoje: `${pro.length > 1 ? 'cada um ' : ''}de ${brl0(soma(pro) / pro.length)} para ${brl0(mes)} por mês`, economia: soma(pro) - mes * pro.length,
      detalhe: `O Claude Pro anual custa ${brl0(PRECO.claudeAnual)} à vista no site, perto de ${brl0(mes)} por mês. Só vale para quem vai usar o ano inteiro, porque em geral não devolvem o dinheiro. No iPhone a assinatura é mais cara que no site.`,
    };
  } },
  { chave: 'wellhub', titulo: 'Wellhub um plano abaixo', link: 'https://wellhub.com/pt-br/plans-pricing/', ver: l => {
    const total = soma(l), pessoas = Math.round(total / PRECO.wellhubGold);
    return pessoas > 0 && total / pessoas > PRECO.wellhubGold * 0.95 && total / pessoas < PRECO.wellhubGold * 1.25 && {
      hoje: `de ${brl0(total)} para ${brl0(PRECO.wellhubSilver * pessoas)}, no Silver+`, economia: total - PRECO.wellhubSilver * pessoas,
      detalhe: `Pelo valor, ${pessoas > 1 ? `parecem ${pessoas} planos Gold` : 'parece um plano Gold'}. O Silver+ parte de ${brl(PRECO.wellhubSilver)} por pessoa. Antes de trocar, veja no app se a academia de vocês entra no Silver+. O preço muda conforme a empresa.`,
    };
  } },
  { chave: 'seguro-celular', titulo: 'Seguro do celular em outra seguradora', link: 'https://solatiumseguros.com/seguro-iphone/', serve: a => ehSeguro(a.nome) && /celular|iphone/i.test(a.nome), ver: l => {
    const ref = PRECO.seguroPorAno / 12, caros = l.filter(a => a.valor - ref >= 10);
    return caros.length > 0 && {
      hoje: `${caros.length > 1 ? 'cada um ' : ''}de ${brl0(soma(caros) / caros.length)} para perto de ${brl0(ref)}`, economia: soma(caros) - ref * caros.length,
      detalhe: `Numa corretora que publica o que os clientes pagam, o comum nos iPhones mais caros é ${brl0(PRECO.seguroPorAno)} por ano, e nos mais simples fica entre R$ 400 e R$ 800. ${caros.length > 1 ? 'Cada um de vocês paga' : 'Vocês pagam'} ${brl0(soma(caros) / caros.length * 12)}. Cotem com o modelo certo e comparem a franquia e se cobre furto simples.`,
    };
  } },
  { chave: 'obsidian', titulo: 'Obsidian sincronizado pelo iCloud', link: 'https://obsidian.md/pt-BR/blog/standard-plan/', ver: ([o], todas) => todas.some(a => logoDe(a.nome) === 'icloud') && {
    hoje: `de ${brl(o.valor)} para zero`, economia: o.valor,
    detalhe: 'O Obsidian é gratuito. O que se paga, pelo valor, é a sincronização, e o iCloud que vocês já assinam faz isso entre iPhone e Mac. Se usarem Windows ou Android, o plano anual sai 20% mais barato que o mensal.',
  } },
];

const TIRAR = [
  { chave: 'decade', motivo: 'o DinDin já mostra parte disso', detalhe: 'Investimentos, reserva e metas já estão no DinDin. Se a assinatura serve só para acompanhar, dá para tirar. Se usam as recomendações, vale manter.' },
  { chave: 'latam', logo: 'latam-pass', motivo: 'milha sai mais barata em promoção', link: 'https://www.melhorescartoes.com.br/latam-pass-premmia-50-bonus-dez26.html', detalhe: v => `O plano de ${brl(v)} dá 1.000 milhas por mês. Em promoção, as mesmas 1.000 milhas saem perto de ${brl0(PRECO.milheiro)}. Antes de cancelar, veja se muda a validade das milhas que já têm.` },
  { chave: 'apple-tv', motivo: 'assine só no mês em que for ver', link: 'https://minhaoperadora.com.br/2026/08/apple-aumenta-preco-do-apple-tv-e-do-apple-one-no-brasil-veja-os-valores.html', detalhe: 'Não tem fidelidade: dá para assinar quando sair a série que querem ver e cancelar em seguida. O preço subiu para R$ 34,90 em agosto.' },
];

// Aumentos já anunciados: valem como aviso até a lista ter o preço novo.
const REAJUSTES = [
  { chave: 'meli', logo: 'mercado-livre', nome: 'Meli+', novo: 12.9, em: '2027-01-09', ate: 11, detalhe: 'O plano mais simples passa de R$ 9,90 para R$ 12,90. A data certa de cada conta aparece na área de assinaturas do Mercado Livre.' },
  { chave: 'apple-tv', logo: 'apple-tv', nome: 'Apple TV', novo: 34.9, em: '2026-08-01', ate: 33, detalhe: 'Veja na fatura quanto estão cobrando e corrija o valor na lista de assinaturas.' },
];

/** assinaturas: [{ id, nome, valor }] do mês. Devolve { trocar, tirar, reajustes }. */
function olharAssinaturas(assinaturas) {
  const doLogo = r => assinaturas.filter(a => (r.serve ? r.serve(a) : logoDe(a.nome) === (r.logo || r.chave)));
  const trocar = TROCAS.flatMap(r => {
    const suas = doLogo(r), t = suas.length ? r.ver(suas, assinaturas) : null;
    if (!t || t.economia < 3) return [];
    return [{ chave: 'troca:' + r.chave, titulo: t.titulo || r.titulo, sub: t.hoje, detalhe: t.detalhe, link: r.link, economia: arred(t.economia), assinaturas: suas.map(a => a.id), nome: suas[0].nome }];
  });
  const tirar = TIRAR.flatMap(r => doLogo(r).map(a => ({
    chave: 'tirar:' + r.chave, titulo: a.nome, sub: r.motivo, detalhe: typeof r.detalhe === 'function' ? r.detalhe(a.valor) : r.detalhe, link: r.link, economia: arred(a.valor), assinaturas: [a.id], nome: a.nome,
  })));
  // Um nome que não está na lista de serviços conhecidos: pode ser cobrança esquecida.
  assinaturas.filter(a => !logoDe(a.nome) && !ehSeguro(a.nome)).forEach(a => tirar.push({
    chave: 'tirar:' + a.nome.toLowerCase(), titulo: a.nome, sub: 'não reconheci. Ainda usam?', detalhe: 'Não achei esse nome entre os serviços que conheço. Se nenhum dos dois lembrar o que é, vale procurar a cobrança na fatura e cancelar.', economia: arred(a.valor), assinaturas: [a.id], nome: a.nome,
  }));
  const reajustes = REAJUSTES.flatMap(r => {
    const suas = doLogo(r).filter(a => a.valor < r.ate);
    return suas.length ? [{ ...r, atual: suas[0].valor, quantas: suas.length }] : [];
  });
  return { trocar, tirar, reajustes };
}

module.exports = { olharAssinaturas, PRECOS_DE, logoDe, brl };
