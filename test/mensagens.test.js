// Avisos que o bot manda sozinho: saem quando algo muda e não se repetem todo dia.
const test = require('node:test');
const assert = require('node:assert');
const { avisosDoDia, resumoDaSemana } = require('../services/mensagens');

const base = () => ({
  metaEconomia: 1000, plano: null, vr: null, bens: [],
  previsao: { dia: 12, faltam: 16, sobraProjetada: 600, falta: 400, folga: 0 },
  saidas: { falta: 400, situacao: 'atencao', opcoes: [{ id: 'meta', titulo: 'Guardar menos', novaMeta: 600, faltaPara: 0 }] },
  semana: { de: '2027-02-08', ate: '2027-02-14', limite: 500, gasto: 200, resta: 300, porDia: 60, semanas: [{ gasto: 410 }, { atual: true, gasto: 200 }] },
});

test('fora da rota avisa uma vez e só repete depois de 5 dias', () => {
  const um = avisosDoDia(base(), {}, '2027-02-10');
  assert.strictEqual(um.mensagens.length, 1);
  assert.match(um.mensagens[0], /faltam R\$ 400/);
  assert.strictEqual(avisosDoDia(base(), um.registro, '2027-02-11').mensagens.length, 0);
  assert.strictEqual(avisosDoDia(base(), um.registro, '2027-02-15').mensagens.length, 1);
});

test('se piora, avisa de novo no dia seguinte', () => {
  const um = avisosDoDia(base(), {}, '2027-02-10');
  const pior = base(); pior.saidas.situacao = 'critico';
  assert.strictEqual(avisosDoDia(pior, um.registro, '2027-02-11').mensagens.length, 1);
});

test('nos três primeiros dias do ciclo ainda não fala de rota', () => {
  const c = base(); c.previsao.dia = 3;
  assert.strictEqual(avisosDoDia(c, {}, '2027-01-27').mensagens.length, 0);
});

test('com plano escolhido, só avisa se uma categoria passar do teto', () => {
  const c = base(); c.plano = { desde: '2027-02-05', cortes: [{ categoria: 'Lazer & Cia', gasto: 120, teto: 100, estado: 'bad' }, { categoria: 'Casa', gasto: 1, teto: 50, estado: 'ok' }] };
  const { mensagens } = avisosDoDia(c, {}, '2027-02-10');
  assert.strictEqual(mensagens.length, 1);
  assert.match(mensagens[0], /Lazer &amp; Cia passou do teto/);
});

test('pede o saldo do vale quando ele está velho e lembra da parcela grande da casa', () => {
  const c = base(); c.saidas.opcoes = [];
  c.vr = { estado: 'dura', lidoEm: '2027-02-01', saldo: 300 };
  c.bens = [{ nome: 'Casa', proximos: [{ nome: 'Mensal', valor: 800, data: '2027-02-25', mensal: true }, { nome: 'Intermediária', valor: 6000, data: '2027-02-25', pagaCom: 'bônus' }] }];
  const um = avisosDoDia(c, {}, '2027-02-10');
  assert.strictEqual(um.mensagens.length, 2);
  assert.match(um.mensagens[0], /saldo va/);
  assert.match(um.mensagens[1], /Intermediária de R\$ 6\.000 em 25\/02/);
  const perto = avisosDoDia(c, um.registro, '2027-02-18');
  assert.ok(perto.mensagens.some(m => m.includes('Intermediária')), 'lembra de novo na semana');
});

test('resumo da semana diz o limite, a semana passada e a previsão', () => {
  const t = resumoDaSemana(base());
  assert.match(t, /R\$ 300 até 14\/02/);
  assert.match(t, /semana passada foram R\$ 410/);
  assert.match(t, /R\$ 400 abaixo da meta/);
});
