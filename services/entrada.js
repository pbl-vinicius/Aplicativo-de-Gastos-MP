/**
 * services/entrada.js
 * Entrada e edição de gastos no banco. Tem as mesmas funções que services/inbox.js (o modo
 * antigo, pela planilha), então o bot do Telegram e as rotas funcionam com qualquer um dos dois.
 */

const { q, cent, real } = require('./db');
const { hojeISO, mesDaData, somarMeses, diasEntre } = require('./ciclo');
const { lerGasto, montarTextoGasto, parseValor, formatarValor, ordenarCategorias, validarNomeCategoria } = require('./inbox');

const dataSP = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

// "28/12" digitado em janeiro é de dezembro passado: escolhe o ano que não cai no futuro.
function resolverData(texto, hoje) {
  const m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(String(texto || '').trim());
  if (!m) return null;
  const montar = ano => `${ano}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const valida = d => { const t = new Date(d + 'T00:00:00Z'); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; };
  if (m[3]) { const d = montar(m[3].length === 2 ? '20' + m[3] : m[3]); return valida(d) ? d : null; }
  const ano = Number(hoje.slice(0, 4));
  for (const a of [ano + 1, ano, ano - 1, ano - 2]) {
    const d = montar(a);
    if (valida(d) && diasEntre(hoje, d) <= 45) return d;
  }
  return null;
}

function maisMeses(data, n) {
  const alvo = somarMeses(data.slice(0, 7), n);
  const [ano, mes] = alvo.split('-').map(Number);
  const ultimo = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  return `${alvo}-${String(Math.min(Number(data.slice(8)), ultimo)).padStart(2, '0')}`;
}

// "45 mercado va" ou "vale 45 mercado": pago com o vale, não entra no gasto do mês.
function separarVR(texto) {
  const t = String(texto || '').trim();
  if (/^(vr|va|vale)\s+/i.test(t)) return { texto: t.replace(/^(vr|va|vale)\s+/i, ''), meio: 'vr' };
  if (/\s+(?:no\s+)?(vr|va|vale)$/i.test(t)) return { texto: t.replace(/\s+(?:no\s+)?(vr|va|vale)$/i, ''), meio: 'vr' };
  return { texto: t, meio: 'cartao' };
}

const textoDe = g => `${formatarValor(real(g.valor_c))} ${g.descricao}${g.meio === 'vr' ? ' · vale' : ''}`;

// ─── Categorias ───────────────────────────────────────────

async function getCategorias() {
  return ordenarCategorias((await q('SELECT nome FROM categorias')).map(r => r.nome));
}

async function criarCategoria(nomeBruto) {
  const validado = validarNomeCategoria(nomeBruto, await getCategorias());
  if (validado.erro) return { ok: false, erro: validado.erro };
  await q('INSERT INTO categorias (nome) VALUES ($1) ON CONFLICT DO NOTHING', [validado.nome]);
  return { ok: true, nome: validado.nome };
}

// ─── Gastos ───────────────────────────────────────────────

/**
 * Cria o gasto e devolve o número dele. Parcelado ("3x 24,00 café") vira uma linha por mês.
 * O pendingId impede que o mesmo aviso, reenviado pelo Telegram, entre duas vezes.
 */
async function registrarGasto({ texto, chatTitle, remetente, pendingId, data, meio, evento, categoria }) {
  // Quem já sabe como foi pago manda o meio, e aí "Livraria do Vale" é só o nome da loja.
  const separado = meio ? { texto, meio } : separarVR(texto);
  const lido = lerGasto(separado.texto);
  if (!lido) throw new Error('Não entendi o gasto.');
  const quando = resolverData(lido.data, hojeISO()) || dataSP(data instanceof Date ? data : new Date());
  const parcelas = Math.min(48, Math.max(1, lido.parcelas || 1));
  const origem = { 'Apple Pay': 'carteira', App: 'app' }[chatTitle] || 'telegram';
  let primeiro = null;
  for (let i = 0; i < parcelas; i += 1) {
    const d = maisMeses(quando, i);
    const descricao = parcelas > 1 ? `${lido.descricao} ${i + 1}/${parcelas}` : lido.descricao;
    const ref = pendingId ? `${pendingId}${parcelas > 1 ? '#' + (i + 1) : ''}` : null;
    const [r] = await q(
      `INSERT INTO gastos (mes, data, descricao, valor_c, categoria, quem, origem, meio, evento, ref)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (ref) DO UPDATE SET ref = EXCLUDED.ref RETURNING id`,
      [somarMeses(mesDaData(quando), i), d, descricao, cent(lido.valor), categoria || '', remetente || '', origem,
        separado.meio, evento || lido.tipo || '', ref],
    );
    if (primeiro === null) primeiro = Number(r.id);
  }
  return primeiro;
}

async function buscar(id) {
  const [g] = await q('SELECT * FROM gastos WHERE id = $1 AND apagado_em IS NULL', [id]);
  return g || null;
}

// Parcelas da mesma compra têm a mesma ref com "#n" no fim e andam juntas.
const raizDaRef = g => (g.ref && /#\d+$/.test(g.ref) ? g.ref.replace(/#\d+$/, '') : null);

async function definirCategoria(id, categoria) {
  const g = await buscar(id);
  if (!g) return { ok: false, texto: 'Gasto apagado', categoria: '' };
  if (g.categoria) return { ok: false, texto: textoDe(g), categoria: g.categoria };
  await editarGasto(id, { categoria });
  return { ok: true, texto: textoDe(g), categoria };
}

/** Muda um gasto. Categoria e evento valem para todas as parcelas; o resto, só para a linha. */
async function editarGasto(id, m) {
  const g = await buscar(id);
  if (!g) return { ok: false, erro: 'Esse gasto não existe mais.' };
  const raiz = raizDaRef(g);
  for (const campo of ['categoria', 'evento']) {
    if (m[campo] === undefined) continue;
    const v = String(m[campo] || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (campo === 'categoria' && v && !(await getCategorias()).includes(v)) return { ok: false, erro: 'Categoria não encontrada.' };
    await q(`UPDATE gastos SET ${campo} = $2 WHERE id = $1 OR ($3::text IS NOT NULL AND ref LIKE $3 || '#%')`, [id, v, raiz]);
  }
  if (m.valor !== undefined) {
    const v = parseValor(m.valor);
    if (v === null) return { ok: false, erro: 'Valor inválido.' };
    await q('UPDATE gastos SET valor_c = $2 WHERE id = $1', [id, cent(v)]);
  }
  if (m.descricao !== undefined) {
    const d = String(m.descricao || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!d) return { ok: false, erro: 'Faltou dizer o que foi.' };
    await q('UPDATE gastos SET descricao = $2 WHERE id = $1', [id, d]);
  }
  if (m.data !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(m.data) || Number.isNaN(Date.parse(m.data))) return { ok: false, erro: 'Data inválida.' };
    await q('UPDATE gastos SET data = $2, mes = $3 WHERE id = $1', [id, m.data, mesDaData(m.data)]);
  }
  if (m.meio !== undefined) {
    if (!['cartao', 'vr'].includes(m.meio)) return { ok: false, erro: 'Forma de pagamento inválida.' };
    await q('UPDATE gastos SET meio = $2 WHERE id = $1', [id, m.meio]);
  }
  return { ok: true, texto: textoDe(await buscar(id)) };
}

// Apagar só esconde: dá para desfazer.
async function apagarGasto(id) {
  const r = await q('UPDATE gastos SET apagado_em = now() WHERE id = $1 AND apagado_em IS NULL RETURNING *', [id]);
  return r.length ? { ok: true, texto: textoDe(r[0]) } : { ok: false, erro: 'Esse gasto não existe mais.' };
}
async function restaurarGasto(id) {
  const r = await q('UPDATE gastos SET apagado_em = NULL WHERE id = $1 RETURNING *', [id]);
  return r.length ? { ok: true, texto: textoDe(r[0]) } : { ok: false, erro: 'Gasto não encontrado.' };
}

// ─── Falta categorizar ────────────────────────────────────

// Compra no VR não entra no gasto do mês, então não precisa de categoria.
const SEM_CATEGORIA = "apagado_em IS NULL AND categoria = '' AND secao = 'lancado' AND meio = 'cartao' AND origem <> 'importado'";

async function ultimaLinhaAguardando() {
  const [r] = await q(`SELECT id FROM gastos WHERE ${SEM_CATEGORIA} AND origem IN ('telegram','carteira') ORDER BY criado_em DESC, id DESC LIMIT 1`);
  return r ? Number(r.id) : null;
}

async function listarPendentes() {
  // Parcelas da mesma compra aparecem uma vez só.
  const linhas = await q(`SELECT * FROM gastos WHERE ${SEM_CATEGORIA} AND (ref IS NULL OR ref !~ '#[0-9]+$' OR ref LIKE '%#1') ORDER BY criado_em DESC, id DESC`);
  return linhas.map(g => ({ linha: Number(g.id), data: g.data ? g.data + 'T12:00:00Z' : '', texto: textoDe(g), quem: g.quem, origem: g.origem }));
}

// Mesma compra chegando duas vezes da Carteira em menos de um minuto é repetição do Atalhos.
async function jaChegou({ valor, estabelecimento, quem }) {
  const v = parseValor(valor);
  if (v === null) return null;
  const [r] = await q(
    `SELECT id FROM gastos WHERE origem = 'carteira' AND valor_c = $1 AND lower(descricao) = lower($2) AND quem = $3
     AND apagado_em IS NULL AND criado_em > now() - interval '60 seconds' LIMIT 1`,
    [cent(v), String(estabelecimento || '').replace(/#/g, '').replace(/\s+/g, ' ').trim() || 'Compra', String(quem || '').trim() || 'Apple Pay'],
  );
  return r ? Number(r.id) : null;
}

async function definirMetaEconomia(mes, valorBruto) {
  const valor = Math.round(Number(valorBruto));
  if (!Number.isFinite(valor) || valor < 0 || valor > 1000000) return { ok: false, erro: 'Valor inválido.' };
  await q('INSERT INTO metas_mes (mes, valor_c) VALUES ($1, $2) ON CONFLICT (mes) DO UPDATE SET valor_c = $2', [mes, cent(valor)]);
  return { ok: true, valor };
}

module.exports = {
  lerGasto, montarTextoGasto, parseValor, separarVR, resolverData, textoDe,
  getCategorias, criarCategoria, registrarGasto, definirCategoria, editarGasto, apagarGasto, restaurarGasto,
  ultimaLinhaAguardando, listarPendentes, jaChegou, definirMetaEconomia,
};
