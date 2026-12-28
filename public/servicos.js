// Serviços por assinatura conhecidos: como o nome aparece, o logo em /logos e a página em que se cancela.
// A ordem importa: o primeiro que casar vale.
const NA_APPLE = 'https://apps.apple.com/account/subscriptions';
const SERVICOS = [
  [/icloud/, 'icloud', 'https://support.apple.com/pt-br/118428'],
  [/apple ?tv/, 'apple-tv', NA_APPLE],
  [/apple ?music/, 'apple-music', NA_APPLE],
  [/youtube ?music/, 'youtube-music', 'https://www.youtube.com/paid_memberships'],
  [/youtube/, 'youtube', 'https://www.youtube.com/paid_memberships'],
  [/google ?one/, 'google-one', 'https://support.google.com/googleone/answer/9056360?hl=pt-BR'],
  [/\bdrive\b/, 'google-drive', 'https://support.google.com/googleone/answer/9056360?hl=pt-BR'],
  [/gemini/, 'gemini'],
  [/claude|ant[hrop]+ic/, 'claude', 'https://claude.ai/settings/billing'],
  [/chat ?gpt|openai/, 'chatgpt'],
  [/obsidian/, 'obsidian', 'https://obsidian.md/account/billing'],
  [/railway/, 'railway'],
  [/latam/, 'latam-pass', 'https://latampass.latam.com/pt_br/'],
  [/wellhub|gympass/, 'wellhub', 'https://helpcenter.gympass.com/en-us/articles/how-do-i-cancel-my-plan-or-a-family-members-plan'],
  [/total ?pass/, 'totalpass'],
  [/decade/, 'decade'],
  [/netflix/, 'netflix', 'https://help.netflix.com/pt/node/407'],
  [/spotify/, 'spotify', 'https://support.spotify.com/br/article/cancel-premium/'],
  [/disney/, 'disney'],
  [/\bhbo\b|\bmax\b/, 'hbo-max'],
  [/globo ?play/, 'globoplay'],
  [/prime/, 'prime-video'],
  [/meli ?\+|meli ?mais|mercado ?livre/, 'mercado-livre'],
  [/ifood/, 'ifood'],
  [/notion/, 'notion'],
  [/figma/, 'figma'],
  [/canva/, 'canva'],
  [/duolingo/, 'duolingo'],
  [/\buber\b/, 'uber'],
  [/strava/, 'strava'],
  [/dropbox/, 'dropbox'],
  [/microsoft|office ?365|copilot/, 'microsoft'],
  [/playstation|\bpsn\b|ps ?plus/, 'playstation'],
  [/xbox|game ?pass/, 'xbox'],
  [/deezer/, 'deezer'],
  [/audible/, 'audible'],
  [/kindle/, 'kindle'],
  [/rappi/, 'rappi'],
  [/linked ?in/, 'linkedin'],
];
function servicoDe(nome) {
  const n = String(nome || '').toLowerCase(), s = SERVICOS.find(([como]) => como.test(n));
  return s ? { logo: s[1], cancelar: s[2] || '' } : null;
}
if (typeof module !== 'undefined') module.exports = { servicoDe }; // o servidor usa a mesma lista
