/**
 * services/provisoes.js
 * No Extrato, a seção "Provisionados" guarda o que o casal reserva no mês (gasolina,
 * mercado extra...). Quando a compra real é lançada, a planilha soma as duas coisas.
 * Aqui a compra real abate a provisão da mesma categoria, até zerar; o que passar da
 * provisão conta como gasto a mais. Nada é alterado na planilha.
 */

const PARCELA = /\s+\d{1,2}\s*\/\s*\d{1,2}$/;

// Marca a seção de cada linha do bloco do mês, pelos títulos "⬇ ... ⬇" da primeira coluna.
function secaoDoTitulo(texto) {
  const t = String(texto || '').toLowerCase();
  if (!t.includes('⬇')) return null;
  if (t.includes('assinatura')) return 'assinaturas';
  if (t.includes('parcelado')) return 'parcelado';
  if (t.includes('provisionado')) return 'provisionados';
  return 'outros';
}

/**
 * transacoes: { data, descricao, valor, categoria, secao }
 * Devolve { itens: [{ categoria, provisao, usado, abatido, sobra }], totalAbatido }.
 */
function abaterProvisoes(transacoes = []) {
  const provisao = new Map();
  const usado = new Map();
  transacoes.forEach(t => {
    const cat = String((t && t.categoria) || '').trim();
    const valor = Number(t && t.valor) || 0;
    if (!cat || valor <= 0) return;
    if (t.secao === 'provisionados') {
      provisao.set(cat, (provisao.get(cat) || 0) + valor);
    } else if (String(t.data || '').trim() && !PARCELA.test(String(t.descricao || '').trim())) {
      // compra do dia a dia: tem data e não é parcela de compra antiga
      usado.set(cat, (usado.get(cat) || 0) + valor);
    }
  });
  const arred = v => Math.round(v * 100) / 100;
  const itens = [...provisao].map(([categoria, p]) => {
    const u = usado.get(categoria) || 0;
    const abatido = Math.min(p, u);
    return { categoria, provisao: arred(p), usado: arred(u), abatido: arred(abatido), sobra: arred(p - abatido) };
  }).sort((a, b) => b.provisao - a.provisao);
  return { itens, totalAbatido: arred(itens.reduce((s, i) => s + i.abatido, 0)) };
}

module.exports = { abaterProvisoes, secaoDoTitulo };
