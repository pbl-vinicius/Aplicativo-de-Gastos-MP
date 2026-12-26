/**
 * services/avisos.js
 * Procura no Extrato lançamentos que parecem repetidos, para o casal conferir na planilha.
 * Só avisa: nunca apaga nem altera nada.
 */

const PARCELA = /\s+(\d{1,2})\s*\/\s*(\d{1,2})$/;

function normalizar(texto) {
  return String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// "Seguro Carro 9/10" -> { base: "seguro carro", n: 9, de: 10 }; sem parcela -> n: null
function lerParcela(descricao) {
  const limpa = String(descricao || '').trim();
  const m = limpa.match(PARCELA);
  if (!m) return { base: normalizar(limpa), n: null, de: null };
  return { base: normalizar(limpa.replace(PARCELA, '')), n: Number(m[1]), de: Number(m[2]) };
}

// Aceita "2026-11-25" e "25/11" ou "25/11/2026". Devolve dias desde 1970 ou null.
function lerDia(data, anoPadrao) {
  const s = String(data || '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000);
  m = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (m) {
    const ano = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : anoPadrao;
    return Math.round(Date.UTC(ano, +m[2] - 1, +m[1]) / 86400000);
  }
  return null;
}

const centavos = v => Math.round(Number(v) * 100);

/**
 * atual / anterior: listas { data, descricao, valor } do mês da fatura atual e do anterior.
 * Devolve avisos { id, tipo, titulo, detalhe, valor }, do maior valor para o menor.
 */
function acharAvisos(atual = [], anterior = [], { mes = '', mesAnterior = '', ano = new Date().getFullYear() } = {}) {
  const avisos = [];
  const itens = atual
    .filter(t => t && t.descricao && Number(t.valor) > 0)
    .map(t => ({ ...t, ...lerParcela(t.descricao), dia: lerDia(t.data, ano), cent: centavos(t.valor) }));
  const antes = anterior
    .filter(t => t && t.descricao && Number(t.valor) > 0)
    .map(t => ({ ...t, ...lerParcela(t.descricao), dia: lerDia(t.data, ano), cent: centavos(t.valor) }));

  // 1. A mesma parcela (mesmo nome, mesmo número, mesmo valor) duas vezes no mês.
  // 2. O mesmo gasto (nome e valor) duas vezes no mesmo dia.
  const grupos = new Map();
  itens.forEach(t => {
    const chave = t.n !== null
      ? `p|${t.base}|${t.n}/${t.de}|${t.cent}`
      : (t.dia !== null ? `d|${t.base}|${t.cent}|${t.dia}` : null);
    if (!chave) return;
    if (!grupos.has(chave)) grupos.set(chave, []);
    grupos.get(chave).push(t);
  });
  grupos.forEach((lista, chave) => {
    if (lista.length < 2) return;
    const t = lista[0];
    avisos.push({
      id: `${mes}|${chave}`,
      tipo: t.n !== null ? 'parcela-repetida' : 'gasto-repetido',
      titulo: String(t.descricao).trim(),
      detalhe: t.n !== null
        ? `A mesma parcela aparece ${lista.length} vezes em ${mes || 'este mês'}`
        : `Aparece ${lista.length} vezes no mesmo dia`,
      valor: Number(t.valor),
    });
  });

  // 3. Duas parcelas diferentes da mesma compra no mesmo mês (2/3 e 3/3).
  const porCompra = new Map();
  itens.filter(t => t.n !== null).forEach(t => {
    const chave = `${t.base}|${t.de}|${t.cent}`;
    if (!porCompra.has(chave)) porCompra.set(chave, new Map());
    porCompra.get(chave).set(t.n, t);
  });
  porCompra.forEach((numeros, chave) => {
    if (numeros.size < 2) return;
    const ordem = [...numeros.keys()].sort((a, b) => a - b);
    const t = numeros.get(ordem[0]);
    avisos.push({
      id: `${mes}|n|${chave}|${ordem.join(',')}`,
      tipo: 'parcelas-juntas',
      titulo: String(t.descricao).trim().replace(PARCELA, ''),
      detalhe: `Parcelas ${ordem.map(n => `${n}/${t.de}`).join(' e ')} no mesmo mês`,
      valor: Number(t.valor),
    });
  });

  // 4. Parcela que não andou: o mesmo número do mês anterior (só se ainda não avisou em 3).
  const juntas = new Set(avisos.filter(a => a.tipo === 'parcelas-juntas').map(a => normalizar(a.titulo)));
  const vistas = new Set();
  itens.filter(t => t.n !== null).forEach(t => {
    const igual = antes.find(a => a.n === t.n && a.de === t.de && a.base === t.base && a.cent === t.cent);
    const chave = `${t.base}|${t.n}/${t.de}|${t.cent}`;
    if (!igual || juntas.has(t.base) || vistas.has(chave)) return;
    vistas.add(chave);
    avisos.push({
      id: `${mes}|a|${chave}`,
      tipo: 'parcela-parada',
      titulo: String(t.descricao).trim(),
      detalhe: `Mesmo número de parcela de ${mesAnterior || 'o mês passado'}`,
      valor: Number(t.valor),
    });
  });

  // 5. Compra grande com valor quase igual, em dias vizinhos, lançada também no mês anterior.
  itens.filter(t => t.n === null && t.dia !== null && t.valor >= 300).forEach(t => {
    const par = antes.find(a => a.n === null && a.dia !== null
      && Math.abs(a.dia - t.dia) <= 3
      && Math.abs(a.valor - t.valor) <= t.valor * 0.01);
    if (!par) return;
    avisos.push({
      id: `${mes}|v|${t.base}|${t.cent}|${t.dia}`,
      tipo: 'parecido-mes-anterior',
      titulo: String(t.descricao).trim(),
      detalhe: `Parecido com "${String(par.descricao).trim()}" lançado em ${mesAnterior || 'o mês passado'}`,
      valor: Number(t.valor),
    });
  });

  // 6. Compra que parece a cobrança de uma assinatura, que já está na conta do mês.
  const assinaturas = itens.filter(t => t.secao === 'assinaturas');
  itens.filter(t => t.secao === 'lancado' && t.n === null).forEach(t => {
    const palavras = t.base.split(' ').filter(p => p.length > 3);
    const par = assinaturas.find(a => a.cent === t.cent && (normalizar(t.categoria) === 'assinaturas' || palavras.some(p => a.base.includes(p))));
    if (!par) return;
    avisos.push({
      id: `${mes}|s|${t.base}|${t.cent}|${t.dia}`,
      tipo: 'assinatura-contada',
      titulo: String(t.descricao).trim(),
      detalhe: `Parece a assinatura ${String(par.descricao).trim()}, que já está na conta do mês`,
      valor: Number(t.valor),
    });
  });

  return avisos.sort((a, b) => b.valor - a.valor);
}

module.exports = { acharAvisos, lerParcela, lerDia };
