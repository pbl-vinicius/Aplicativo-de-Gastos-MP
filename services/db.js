/**
 * services/db.js
 * Banco de dados do Dindin (Postgres). Com DATABASE_URL definida, o app inteiro usa o banco.
 * Sem ela, continua no modo antigo, lendo a planilha: é assim que se volta atrás.
 *
 * Valores ficam em centavos (inteiros) e meses de fatura como "AAAA-MM".
 */

let cliente = null; // { query(texto, params) -> { rows } }
let pronto = null;

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS gastos (
  id BIGSERIAL PRIMARY KEY,
  mes TEXT NOT NULL CHECK (mes ~ '^\\d{4}-\\d{2}$'),
  data TEXT CHECK (data ~ '^\\d{4}-\\d{2}-\\d{2}$'),
  descricao TEXT NOT NULL,
  valor_c INTEGER NOT NULL,
  categoria TEXT NOT NULL DEFAULT '',
  quem TEXT NOT NULL DEFAULT '',
  origem TEXT NOT NULL DEFAULT 'app',
  meio TEXT NOT NULL DEFAULT 'cartao' CHECK (meio IN ('cartao','vr')),
  evento TEXT NOT NULL DEFAULT '',
  secao TEXT NOT NULL DEFAULT 'lancado',
  ref TEXT UNIQUE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  apagado_em TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS gastos_mes ON gastos (mes);
CREATE TABLE IF NOT EXISTS recorrentes (
  id SERIAL PRIMARY KEY,
  tipo TEXT NOT NULL CHECK (tipo IN ('fixos','assinaturas','provisionados','parcelado','renda')),
  descricao TEXT NOT NULL,
  valor_c INTEGER NOT NULL CHECK (valor_c >= 0),
  categoria TEXT NOT NULL DEFAULT '',
  inicio TEXT NOT NULL,
  fim TEXT,
  parcela_inicial INTEGER,
  parcelas INTEGER,
  ref TEXT UNIQUE
);
ALTER TABLE recorrentes ADD COLUMN IF NOT EXISTS dia INTEGER;
ALTER TABLE recorrentes ADD COLUMN IF NOT EXISTS cancelar BOOLEAN NOT NULL DEFAULT false;
-- como o item é pago: ver services/contas.js
ALTER TABLE recorrentes ADD COLUMN IF NOT EXISTS avisar TEXT;
-- provisionado que acompanha a média da categoria nos últimos meses, em vez de um valor fixo
ALTER TABLE recorrentes ADD COLUMN IF NOT EXISTS media BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS recorrentes_mes (
  recorrente_id INTEGER NOT NULL REFERENCES recorrentes(id) ON DELETE CASCADE,
  mes TEXT NOT NULL,
  valor_c INTEGER NOT NULL,
  PRIMARY KEY (recorrente_id, mes)
);
CREATE TABLE IF NOT EXISTS categorias (nome TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS limites (categoria TEXT PRIMARY KEY, valor INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS metas_mes (mes TEXT PRIMARY KEY, valor_c INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS vr_saldos (
  id SERIAL PRIMARY KEY, data TEXT NOT NULL, valor_c INTEGER NOT NULL, criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS planejadas (
  id SERIAL PRIMARY KEY, descricao TEXT NOT NULL, valor_c INTEGER NOT NULL, mes TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'aberta' CHECK (estado IN ('aberta','feita'))
);
CREATE TABLE IF NOT EXISTS bens (
  id SERIAL PRIMARY KEY,
  tipo TEXT NOT NULL CHECK (tipo IN ('reserva','investimento','compra')),
  nome TEXT NOT NULL UNIQUE,
  valor_c BIGINT,
  alvo_c BIGINT,
  parcela_de TEXT NOT NULL DEFAULT '',
  extra TEXT NOT NULL DEFAULT '{}',
  atualizado_em TEXT
);
CREATE TABLE IF NOT EXISTS bens_historico (
  bem_id INTEGER NOT NULL REFERENCES bens(id) ON DELETE CASCADE, data TEXT NOT NULL, valor_c BIGINT NOT NULL,
  PRIMARY KEY (bem_id, data)
);
ALTER TABLE bens ADD COLUMN IF NOT EXISTS rende TEXT NOT NULL DEFAULT '';
ALTER TABLE bens ADD COLUMN IF NOT EXISTS onde TEXT NOT NULL DEFAULT '';
ALTER TABLE bens ADD COLUMN IF NOT EXISTS na_reserva BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS config (chave TEXT PRIMARY KEY, valor TEXT NOT NULL);
`;

function ativo() {
  return Boolean(cliente || process.env.DATABASE_URL);
}

function obter() {
  if (!cliente) {
    const { Pool } = require('pg');
    cliente = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
    cliente.on('error', err => console.error('[banco] conexão perdida:', err.message));
  }
  return cliente;
}

// Troca o banco por outro com a mesma função query (usado nos testes).
function usar(outro) { cliente = outro; pronto = null; }

function iniciar() {
  if (!pronto) {
    pronto = (async () => {
      for (const parte of ESQUEMA.split(/;\s*\n/).map(s => s.trim()).filter(Boolean)) await obter().query(parte);
      // Os botões antigos do Telegram guardam números de linha da planilha. Começar bem acima
      // impede que um toque numa mensagem antiga mude um gasto novo.
      await obter().query("SELECT setval('gastos_id_seq', GREATEST((SELECT COALESCE(MAX(id), 0) FROM gastos), 100000))");
    })().catch(err => { pronto = null; throw err; });
  }
  return pronto;
}

async function q(texto, params = []) {
  await iniciar();
  return (await obter().query(texto, params)).rows;
}

async function lerConfig(chave, padrao = null) {
  const [r] = await q('SELECT valor FROM config WHERE chave = $1', [chave]);
  return r ? JSON.parse(r.valor) : padrao;
}
async function gravarConfig(chave, valor) {
  await q('INSERT INTO config (chave, valor) VALUES ($1, $2) ON CONFLICT (chave) DO UPDATE SET valor = $2', [chave, JSON.stringify(valor)]);
}

const cent = v => Math.round(Number(v) * 100);
const real = c => (c == null ? null : Number(c) / 100);

module.exports = { ativo, usar, iniciar, q, lerConfig, gravarConfig, cent, real };
