/**
 * services/fonte.js
 * De onde o app lê e onde grava: o banco (com DATABASE_URL) ou a planilha (modo antigo).
 */
const db = require('./db');

module.exports = db.ativo()
  ? { ...require('./entrada'), ...require('./nucleo'), noBanco: true }
  : require('./inbox');
