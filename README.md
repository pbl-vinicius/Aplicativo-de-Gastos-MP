# Dindin

App de finanças do casal: quanto dá para gastar hoje, para onde o dinheiro foi, e quanto falta para as metas.

## Como funciona

- **Entrada de gastos.** Cada pagamento com a Carteira dos iPhones chega sozinho (app Atalhos, `POST /api/applepay`). Também dá para lançar pelo grupo do Telegram ("24,55 café") ou pelo app.
- **Banco de dados.** Tudo fica em um Postgres. Na primeira subida, o app importa a planilha de 2026 uma única vez.
- **Planilha.** Vira uma cópia automática, só de ida: o app escreve nas abas "DinDin Resumo" e "DinDin Gastos" e não mexe nas outras.
- **Previsão.** O app estima como o mês vai fechar pelo ritmo dos últimos três meses. Quando a meta de guardar fica em risco, sugere jeitos de ajustar o mês.
- **Vale (VA e VR).** Compra no vale não entra no gasto do mês. O app acompanha o saldo e avisa se ele acaba antes do próximo crédito.
- **Mês = fatura.** O ciclo vira 7 dias antes do dia 1 (ver `services/ciclo.js`).

## Telas

| Aba | O que tem |
|---|---|
| Início | Quanto pode gastar hoje, gasto do mês contra a média e a mesma época dos outros meses, semana, vale, últimos gastos, onde mais saiu, o que o app notou e o que ainda vai cair |
| Gastos | Extrato, categorias e fixos, em qualquer mês |
| Metas | Quanto guardar no mês, quanto já foi pago da casa e do carro, e compras planejadas |
| Investir | Total investido, separado em reserva e livre, com cada lugar e quanto rende |

A foto do topo abre o resto: chat, simular compra, plano do mês, limites, categorias e ajustes. O sino mostra o que falta conferir.

## Código

```
server.js              Express, páginas e subida do banco
routes/api.js          rotas da API
services/
  db.js                Postgres e esquema das tabelas
  fonte.js             escolhe de onde ler: banco ou planilha (modo antigo)
  entrada.js           lançar, editar e categorizar gastos
  nucleo.js            o mês, fixos, vale, plano, metas e patrimônio
  previsao.js          contas da previsão, sem acesso a dados
  importar.js          traz a planilha de 2026 para o banco
  espelho.js           copia o banco para a planilha
  bot.js, telegram.js  conversa no grupo e avisos agendados
  mensagens.js         textos dos avisos
  claude.js            chat com IA
  sheets.js, inbox.js, metas.js   modo antigo, pela planilha
public/
  index.html, app.css, app.js   o app
  rosca.js             gráfico de vidro (WebGL2, sem biblioteca)
  servicos.js, logos/  logo e página de cancelamento de cada assinatura
  ilustras.css, ilustras/   ilustrações das metas, em camadas animadas
  planilha.html        página do modo antigo
```

## Ligar e voltar atrás

Com `DATABASE_URL` definida, o app usa o banco. Sem ela, volta ao modo antigo, lendo a planilha. A importação também precisa de `SEMENTE_2027`, um JSON com o que não está na planilha (renda, vale, reserva, casa); o formato está em `services/importar.js`. Dados pessoais ficam só nas variáveis, nunca no código.

## Rodar

```bash
npm install
cp .env.example .env   # preencha os valores; passo a passo no SETUP.md
npm run dev            # http://localhost:3000
npm test               # usa um Postgres em memória e dados inventados
```

## Avisos no Telegram

| Quando | O quê |
|---|---|
| Todo dia, 21h | Resumo do dia |
| Todo dia, 12h | Só se algo mudou: mês fora da rota, limite estourado, vale acabando |
| Segunda, 9h | Quanto dá para gastar na semana |
