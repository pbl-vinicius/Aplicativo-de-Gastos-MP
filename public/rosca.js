// ── Rosca de vidro ───────────────────────────────────────────
// Desenhada na placa de vídeo: cada fatia é um bloco de vidro (o raio de luz entra, atravessa e sai).
// Parada não gasta bateria: só desenha enquanto alguma coisa se mexe.
const MAX_FATIAS = 8, VOLTA = Math.PI * 2;
const VIDRO = `#version 300 es
precision highp float;
out vec4 cor;
uniform vec2 uTela; uniform vec3 uOlho, uDir, uCima, uFrente; uniform float uFoco, uLuz; uniform int uN, uAmostras;
uniform vec4 uSeg[${MAX_FATIAS}];   // cos e sen do meio, cos e sen da metade
uniform vec4 uEst[${MAX_FATIAS}];   // altura, aceso, presença, folga para fora
uniform vec3 uRosa[4], uCinza[4];    // do fundo do vidro até a luz
const float R = 0.875, W = 0.125, H = 0.105, BR = 0.02, FRESTA = 0.0125;
float fatia(vec3 p, int i, float r) {
  vec4 s = uSeg[i], e = uEst[i];
  vec2 q = vec2(p.x * s.x + p.y * s.y, abs(-p.x * s.y + p.y * s.x));
  // Sem corte (metade zerada) a fatia é a rosca inteira.
  float lado = s.z == 0.0 && s.w == 0.0 ? -1.0 : dot(q, vec2(-s.w, s.z)) + FRESTA;
  vec3 d = vec3(abs(r - R - e.w * 0.5) - W - e.w * 0.5, lado, abs(p.z - e.x) - H) + BR;
  return length(max(d, 0.0)) + min(max(d.x, max(d.y, d.z)), 0.0) - BR;
}
float tudo(vec3 p, out int qual) {
  float r = length(p.xy), m = 1e3; qual = 0;
  for (int i = 0; i < uN; i++) { if (uEst[i].z < 0.01) continue; float d = fatia(p, i, r); if (d < m) { m = d; qual = i; } }
  return m;
}
vec3 normal(vec3 p, int i, float h) {
  vec2 e = vec2(1, -1) * h;
  return normalize(e.xyy * fatia(p + e.xyy, i, length((p + e.xyy).xy)) + e.yyx * fatia(p + e.yyx, i, length((p + e.yyx).xy))
    + e.yxy * fatia(p + e.yxy, i, length((p + e.yxy).xy)) + e.xxx * fatia(p + e.xxx, i, length((p + e.xxx).xy)));
}
vec3 tom(vec3 c[4], float g) {
  g = clamp(g, 0.0, 1.0) * 3.0;
  return g < 1.0 ? mix(c[0], c[1], smoothstep(0.0, 1.0, g)) : g < 2.0 ? mix(c[1], c[2], smoothstep(0.0, 1.0, g - 1.0)) : mix(c[2], c[3], smoothstep(0.0, 1.0, g - 2.0));
}
vec4 raio(vec2 px) {
  vec3 ro = uOlho, rd = normalize(uFrente * uFoco + uDir * px.x + uCima * px.y);
  vec3 a = (vec3(-1.1, -1.1, -H - 0.02) - ro) / rd, b = (vec3(1.1, 1.1, H + 0.4) - ro) / rd, mn = min(a, b), mx = max(a, b);
  float t = max(max(mn.x, mn.y), max(mn.z, 0.0)), fim = min(min(mx.x, mx.y), mx.z); if (fim < t) return vec4(0);
  int s = 0; bool bateu = false;
  for (int i = 0; i < 64; i++) { float d = tudo(ro + rd * t, s); if (d < 0.0005) { bateu = true; break; } t += d; if (t > fim) break; }
  if (!bateu) return vec4(0);
  vec3 p = ro + rd * t, n = normal(p, s, 0.001); vec4 e = uEst[s];
  // Entra desviando, atravessa o vidro e olha para onde aponta a face de saída.
  vec3 rr = refract(rd, n, 1.0 / 1.45); float u = 0.02;
  for (int i = 0; i < 28; i++) { vec3 q = p + rr * u; float d = -fatia(q, s, length(q.xy)); if (d < 0.0006) break; u += d; }
  vec3 p2 = p + rr * u, n2 = normal(p2, s, 0.014);
  vec3 L = normalize(vec3(cos(uLuz), sin(uLuz), 0.0)), Lc = normalize(vec3(-0.45, 0.7, 0.75));
  // A luz mora de um lado da sala: o vidro clareia nesse lado e escurece no oposto.
  float lado = dot(normalize(p2.xy), L.xy) * 0.5 + 0.5, lateral = 1.0 - abs(n2.z), vira = dot(n2.xy, L.xy);
  float g = 0.1 + 0.62 * lado * lado + lateral * (0.1 + 0.26 * vira) + 0.16 * (1.0 - smoothstep(0.1, 0.55, u));
  // Faces de lado (quando deita) recebem menos luz que a de cima.
  float k = 1.0 - abs(rd.z);
  g = mix(g, 0.3 + 0.36 * max(n.z, 0.0) + 0.3 * lateral * max(vira, 0.0) + 0.12 * lado - 0.18 * (1.0 - abs(n.z)), k * 1.35 > 1.0 ? 1.0 : k * 1.35);
  float fres = pow(1.0 - clamp(dot(n, -rd), 0.0, 1.0), 4.0), brilho = pow(max(dot(reflect(rd, n), Lc), 0.0), 22.0);
  float chanfro = smoothstep(0.985, 0.8, max(abs(n.z), max(length(n.xy), 0.0)));
  float r = length(p.xy); vec2 q = vec2(p.x * uSeg[s].x + p.y * uSeg[s].y, abs(-p.x * uSeg[s].y + p.y * uSeg[s].x));
  vec3 rosa = tom(uRosa, g), cinza = tom(uCinza, g * 0.8 + 0.12);
  rosa = mix(rosa, vec3(1.0, 0.93, 0.97), clamp(chanfro * (0.25 + 0.5 * max(dot(n, Lc), 0.0)) + fres * 0.35 + brilho * 0.35, 0.0, 0.9));
  cinza = mix(cinza, vec3(1.0), clamp(chanfro * (0.35 + 0.6 * max(dot(n, Lc), 0.0)) + fres * 0.4 + brilho * 0.5, 0.0, 0.95));
  return vec4(mix(cinza, rosa, e.y), 1.0) * e.z;
}
void main() {
  // Várias amostras por ponto: a borda sai lisa.
  vec4 soma = vec4(0);
  for (int j = 0; j < uAmostras; j++) for (int i = 0; i < uAmostras; i++)
    soma += raio(((gl_FragCoord.xy + (vec2(i, j) + 0.5) / float(uAmostras) - 0.5) * 2.0 - uTela) / uTela.y);
  cor = soma / float(uAmostras * uAmostras);
}`;

// aoMudar(i, aberta) avisa a fatia escolhida; aoQuadro(posicoes, deitada) dá o lugar das legendas a cada quadro.
function criarRosca(caixa, { aoMudar, aoQuadro, rosa, cinza, regua = true, aperto = 1 } = {}) {
  const tela = document.createElement('canvas'), traco = document.createElement('canvas');
  for (const c of [traco, tela]) { c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%'; caixa.append(c); }
  const gl = tela.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' }), px = traco.getContext('2d');
  if (!gl) { tela.remove(); traco.remove(); return null; }
  const prog = gl.createProgram();
  for (const [tipo, txt] of [[gl.VERTEX_SHADER, '#version 300 es\nvoid main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0,1);}'], [gl.FRAGMENT_SHADER, VIDRO]]) {
    const s = gl.createShader(tipo); gl.shaderSource(s, txt); gl.compileShader(s); gl.attachShader(prog, s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s));
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { tela.remove(); traco.remove(); return null; }
  gl.useProgram(prog); gl.bindVertexArray(gl.createVertexArray());
  const U = Object.fromEntries(['uTela', 'uOlho', 'uDir', 'uCima', 'uFrente', 'uFoco', 'uLuz', 'uN', 'uAmostras', 'uSeg', 'uEst', 'uRosa', 'uCinza'].map(n => [n, gl.getUniformLocation(prog, n)]));
  const cor = lista => lista.flatMap(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255));
  gl.uniform3fv(U.uRosa, cor(rosa || ['#c20065', '#f5057f', '#ff6fb6', '#ffd3e8'])); gl.uniform3fv(U.uCinza, cor(cinza || ['#cfcfd2', '#dfdfe1', '#ececee', '#fafafa']));

  // Tudo o que se mexe é uma mola: dá para interromper no meio sem tranco.
  const mola = (x, k, freio = 1) => ({ x, v: 0, a: x, k, c: 2 * Math.sqrt(k) * freio, espera: 0 });
  const LUZ = -0.35, g = { deita: mola(0, 75), gira: mola(0, 95, 0.9), luz: mola(LUZ, 16), mira: mola(0, 110, 0.82), escala: mola(0, 60) };
  const calmo = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let fatias = [], sel = 0, aberta = false, quadro = 0, antes = 0, acesas = null;
  const molas = () => [...Object.values(g), ...fatias.flatMap(f => [f.ini, f.fim, f.alto, f.aceso, f.ver, f.fora])];
  const meio = f => (f.ini.a + f.fim.a) / 2, volta = x => ((x % VOLTA) + VOLTA * 1.5) % VOLTA - Math.PI; // distância com sinal, pelo lado mais curto

  function passo(agora) {
    const dt = Math.min(0.034, (agora - (antes || agora - 16)) / 1000); antes = agora;
    const vivo = mover(dt);
    pintar(vivo ? 1 : 3);
    quadro = vivo && tela.isConnected ? requestAnimationFrame(passo) : 0;
    if (!quadro) antes = 0;
  }
  function mover(dt) {
    let vivo = false;
    // Quem pediu menos movimento no aparelho vai direto ao fim.
    if (calmo) { for (let i = 0; i < 2; i++) { if (aberta) erguer(); for (const m of molas()) { m.x = m.a; m.v = 0; } } return false; }
    if (aberta) erguer();
    for (const m of molas()) {
      if (m.espera > 0) { m.espera -= dt; vivo = true; continue; }
      for (let i = 0; i < 3; i++) { m.v += ((m.a - m.x) * m.k - m.v * m.c) * dt / 3; m.x += m.v * dt / 3; }
      if (Math.abs(m.a - m.x) > 0.0005 || Math.abs(m.v) > 0.003) vivo = true; else { m.x = m.a; m.v = 0; }
    }
    return vivo;
  }
  const acordar = () => { if (!quadro) quadro = requestAnimationFrame(passo); };
  // Deitada, sobe e acende a fatia que passa pelo alto.
  function erguer() {
    fatias.forEach(f => {
      const d = Math.abs(volta((f.ini.x + f.fim.x) / 2 - g.gira.x)), larg = Math.max(0.14, (f.fim.x - f.ini.x) / 2), p = Math.max(0, 1 - d / larg), s = Math.min(1, p * p * (3 - 2 * p) * 1.25);
      f.alto.a = 0.2 * s; f.aceso.a = s; f.fora.a = 0;
    });
  }
  function camera() {
    const k = g.deita.x, el = k * 1.13, dist = 5.4 - k * 2.85, foco = 4.3 * (1 - k) + 2.42 * k, alvo = [0, 0.56 * k, 0.06 * k];
    const frente = [0, Math.sin(el), -Math.cos(el)], cima = [0, Math.cos(el), Math.sin(el)];
    return { olho: alvo.map((v, i) => v - frente[i] * dist), frente, cima, foco: foco * aperto * (0.9 + 0.1 * g.escala.x) };
  }
  // Do anel para a tela, em pixels da caixa.
  function projetar(c, x, y, z = 0) {
    const r = [x - c.olho[0], y - c.olho[1], z - c.olho[2]], prof = r[1] * c.frente[1] + r[2] * c.frente[2], A = caixa.clientHeight / 2, L = caixa.clientWidth / 2;
    return [L + r[0] * c.foco / prof * A, A - (r[1] * c.cima[1] + r[2] * c.cima[2]) * c.foco / prof * A];
  }
  function pintar(amostras) {
    const dpr = amostras > 1 ? Math.min(3, devicePixelRatio || 1) : Math.min(2, devicePixelRatio || 1), L = Math.round(caixa.clientWidth * dpr), A = Math.round(caixa.clientHeight * dpr);
    if (!L || !A) return;
    for (const t of [tela, traco]) if (t.width !== L || t.height !== A) { t.width = L; t.height = A; }
    const c = camera(), n = Math.min(MAX_FATIAS, fatias.length), seg = new Float32Array(MAX_FATIAS * 4), est = new Float32Array(MAX_FATIAS * 4);
    fatias.slice(0, n).forEach((f, i) => {
      // 0 é o alto da rosca e cresce no sentido do relógio.
      const m = Math.PI / 2 - ((f.ini.x + f.fim.x) / 2 - g.gira.x), h = Math.max(0.0001, (f.fim.x - f.ini.x) / 2);
      seg.set(h > Math.PI - 0.02 ? [Math.cos(m), Math.sin(m), 0, 0] : [Math.cos(m), Math.sin(m), Math.cos(h), Math.sin(h)], i * 4);
      est.set([f.alto.x, Math.max(0, Math.min(1, f.aceso.x)), h < 0.018 ? 0 : Math.max(0, Math.min(1, f.ver.x)), f.fora.x], i * 4);
    });
    gl.viewport(0, 0, L, A);
    gl.uniform2f(U.uTela, L, A); gl.uniform3fv(U.uOlho, c.olho); gl.uniform3f(U.uDir, 1, 0, 0); gl.uniform3fv(U.uCima, c.cima); gl.uniform3fv(U.uFrente, c.frente);
    gl.uniform1f(U.uFoco, c.foco); gl.uniform1f(U.uLuz, g.luz.x); gl.uniform1i(U.uN, n); gl.uniform1i(U.uAmostras, amostras);
    gl.uniform4fv(U.uSeg, seg); gl.uniform4fv(U.uEst, est);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // Régua de traços por dentro e a seta que aponta a fatia.
    if (!regua) return;
    px.setTransform(dpr, 0, 0, dpr, 0, 0); px.clearRect(0, 0, L, A); px.lineCap = 'round';
    const cor = getComputedStyle(caixa).color, no = (a, r) => projetar(c, Math.sin(a) * r, Math.cos(a) * r, -0.1 * g.deita.x);
    px.strokeStyle = cor; px.lineWidth = 1.25; px.globalAlpha = 0.24 * g.escala.x; px.beginPath();
    for (let i = 0; i < 72; i++) { const a = i / 72 * VOLTA - g.gira.x; px.moveTo(...no(a, 0.6)); px.lineTo(...no(a, 0.617)); }
    px.stroke();
    if (sel >= 0) {
      const a = g.mira.x - g.gira.x; px.globalAlpha = g.escala.x * (1 - g.deita.x); px.fillStyle = cor; px.beginPath();
      px.moveTo(...no(a, 0.662)); px.lineTo(...no(a - 0.045, 0.6)); px.lineTo(...no(a + 0.045, 0.6)); px.closePath(); px.fill();
    }
    aoQuadro?.(fatias.map(f => { const a = (f.ini.x + f.fim.x) / 2 - g.gira.x; return projetar(c, Math.sin(a) * 1.17, Math.cos(a) * 1.17); }), g.deita.x);
  }
  const acende = () => fatias.forEach((f, j) => { const s = acesas ? acesas.includes(j) : j === sel; f.aceso.a = s ? 1 : 0; f.alto.a = 0; f.fora.a = s ? 0.035 : 0; });
  const api = {
    get sel() { return sel; }, get aberta() { return aberta; },
    // Na primeira vez as fatias se abrem em leque; depois só mudam de tamanho.
    dados(valores, i = 0) {
      const total = valores.reduce((s, v) => s + v, 0) || 1; let a = 0;
      const novos = valores.slice(0, MAX_FATIAS).map(v => { const ini = a; a += v / total * VOLTA; return [ini, a]; });
      if (fatias.length !== novos.length) {
        fatias = novos.map(([ini], j) => { const f = { ini: mola(ini * 0.12, 42), fim: mola(ini * 0.12, 42), alto: mola(0, 130, 0.7), aceso: mola(0, 70), ver: mola(0, 90), fora: mola(0, 120, 0.7) }; for (const m of [f.ini, f.fim, f.ver]) m.espera = j * 0.05; f.aceso.espera = 0.5; f.fora.espera = 0.5; return f; });
        g.luz.x = LUZ + 2.6; g.luz.a = LUZ; g.gira.x = 1.1; g.gira.a = 0; g.deita.x = 0.5; g.deita.a = 0; g.escala.a = 1; aberta = false; sel = i;
      }
      novos.forEach(([ini, fim], j) => { fatias[j].ini.a = ini; fatias[j].fim.a = fim; fatias[j].ver.a = 1; });
      g.mira.a = meio(fatias[sel]); acende(); acordar();
    },
    escolher(i) {
      sel = i; acesas = null; g.mira.a = g.mira.x + volta(meio(fatias[i]) - g.mira.x);
      if (aberta) g.gira.a = g.gira.x + volta(meio(fatias[i]) - g.gira.x); else acende();
      aoMudar?.(i, aberta); acordar();
    },
    // Só o que mudou de tamanho fica aceso.
    destacar(quais) { acesas = quais; acende(); acordar(); },
    abrir(i = sel) { aberta = true; g.deita.a = 1; g.luz.a = LUZ + 0.9; api.escolher(i); },
    fechar() { aberta = false; g.deita.a = 0; g.luz.a = LUZ; g.gira.a = Math.round(g.gira.x / VOLTA) * VOLTA; api.escolher(sel); },
    // Qual fatia está neste ponto da tela, com a rosca de frente. No miolo devolve -2.
    em(x, y) {
      const r = caixa.getBoundingClientRect(), dx = x - r.left - r.width / 2, dy = y - r.top - r.height / 2, raio = Math.hypot(dx, dy) / (r.height / 2) * 5.4 / 4.3;
      if (raio < 0.68) return -2;
      const a = (Math.atan2(dx, -dy) + VOLTA) % VOLTA; return raio > 1.2 ? -1 : fatias.findIndex(f => a >= f.ini.a && a < f.fim.a);
    },
    arrastar(dx) {
      g.gira.a -= dx * 0.0055; g.gira.x = g.gira.a; g.gira.v = 0;
      const i = maisPerto(g.gira.x); if (i !== sel) { sel = i; g.mira.x = g.mira.a = meio(fatias[i]); aoMudar?.(i, true); } acordar();
    },
    soltar(vel) { g.gira.v = -vel * 5.5; api.escolher(maisPerto(g.gira.x - vel * 0.9)); },
    // Para fotos e testes: anda no tempo sem esperar o relógio, ou vai direto ao fim.
    avancar(s) { cancelAnimationFrame(quadro); quadro = 0; for (let t = 0; t < s; t += 1 / 60) mover(1 / 60); pintar(3); },
    // Um retrato parado, copiado para outra tela.
    foto(valores, destino) {
      fatias = []; api.dados(valores, 0); for (const m of molas()) { m.espera = 0; m.x = m.a; m.v = 0; } fatias.forEach(f => { f.fora.x = 0; });
      cancelAnimationFrame(quadro); quadro = 0; pintar(3); destino.width = tela.width; destino.height = tela.height; destino.getContext('2d').drawImage(tela, 0, 0);
    },
    acordar,
  };
  const maisPerto = giro => fatias.reduce((m, f, i) => Math.abs(volta(meio(f) - giro)) < Math.abs(volta(meio(fatias[m]) - giro)) ? i : m, 0);
  return api;
}

// ── Rosca nas telas ──────────────────────────────────────────
// Toque em uma fatia para acender; no miolo, a rosca deita e vira um carrossel. itens: [{ nome, valor, acao, chave }]
const roscas = {};
function porRosca(id, itens, rotulo) {
  const lugar = $(id), total = itens.reduce((s, i) => s + i.valor, 0) || 1, pct = i => i.valor / total * 100, escreve = p => (p < 1 ? '<1' : Math.round(p)) + '%';
  let r = roscas[id];
  if (!r) {
    const el = document.createElement('div');
    el.className = 'rosca frente'; el.setAttribute('role', 'group');
    el.innerHTML = '<div class="rosca-v"></div><div class="rosca-t"><span></span><b></b></div><button class="rosca-m"><span></span><b></b><small>Ver de perto</small></button><button class="rosca-b">Voltar</button>';
    el.querySelector('.rosca-m small').insertAdjacentHTML('beforeend', ic('caret-right'));
    el.querySelector('.rosca-b').insertAdjacentHTML('beforeend', ic('caret-up'));
    r = roscas[id] = { el, itens: [], sel: 0 };
    const legenda = i => {
      const it = r.itens[i]; if (!it) return;
      r.sel = i;
      el.querySelector('.rosca-m span').textContent = it.nome; el.querySelector('.rosca-m b').textContent = brl0(it.valor);
      el.querySelector('.rosca-t span').textContent = it.nome; el.querySelector('.rosca-t b').innerHTML = `${brl0(it.valor)} <em>${escreve(r.pct(it))}</em>`;
      el.querySelectorAll('.rosca-p').forEach((p, j) => p.classList.toggle('on', j === i));
    };
    r.vidro = criarRosca(el.querySelector('.rosca-v'), {
      aoMudar: legenda,
      aoQuadro(pontos, k) {
        el.style.setProperty('--k', k.toFixed(3)); el.classList.toggle('frente', k < 0.5);
        // De lado o texto é mais largo que alto: um empurrãozinho para fora o mantém longe da fatia.
        const meio = el.clientWidth / 2, fora = x => x + (x - meio) / meio * 8;
        el.querySelectorAll('.rosca-p').forEach((p, i) => { if (pontos[i]) p.style.transform = `translate(${fora(pontos[i][0]).toFixed(1)}px, ${pontos[i][1].toFixed(1)}px) translate(-50%, -50%)`; });
      },
    });
    if (r.vidro) ligarDedo(r, legenda);
    r.legenda = legenda;
  }
  r.el.setAttribute('aria-label', rotulo);
  if (!r.vidro) { lugar.innerHTML = `<div class="partes" role="img" aria-label="${esc(rotulo)}">${itens.map(i => `<i style="flex-grow:${pct(i)}"></i>`).join('')}</div>`; return; }
  // Quando os mesmos itens mudam de tamanho, só o que mudou acende e a diferença aparece em cima.
  const antes = Object.fromEntries(r.itens.map(i => [i.chave ?? i.nome, r.pct(i)])), mesmos = r.itens.length === itens.length && itens.every(i => (i.chave ?? i.nome) in antes);
  const mudaram = mesmos ? itens.map((it, i) => ({ i, de: antes[it.chave ?? it.nome], para: pct(it) })).filter(m => Math.round(m.de) !== Math.round(m.para)) : [];
  r.itens = itens; r.pct = pct;
  r.el.querySelectorAll('.rosca-p, .rosca-mudou').forEach(e => e.remove());
  itens.forEach(it => r.el.insertAdjacentHTML('beforeend', `<span class="rosca-p"${pct(it) < 3.5 ? ' hidden' : ''}>${escreve(pct(it))}</span>`));
  lugar.replaceChildren(r.el);
  const sel = mudaram.length ? mudaram.sort((a, b) => Math.abs(b.para - b.de) - Math.abs(a.para - a.de))[0].i : Math.min(r.sel, itens.length - 1);
  r.vidro.dados(itens.map(i => i.valor), sel);
  r.legenda(sel);
  if (mudaram.length) {
    r.vidro.destacar(mudaram.map(m => m.i));
    r.el.insertAdjacentHTML('beforeend', `<span class="rosca-mudou">${escreve(mudaram[0].de)} → ${escreve(mudaram[0].para)}</span>`);
    setTimeout(() => { r.el.querySelector('.rosca-mudou')?.remove(); if (!r.vidro.aberta) r.vidro.escolher(sel); }, 3200);
  }
}
function ligarDedo(r, legenda) {
  const { el, vidro } = r; let x0 = null, x = 0, t = 0, vel = 0, andou = false;
  el.querySelector('.rosca-m').onclick = e => { e.stopPropagation(); if (!vidro.aberta) vidro.abrir(r.sel); };
  el.querySelector('.rosca-b').onclick = e => { e.stopPropagation(); vidro.fechar(); };
  el.addEventListener('pointerdown', e => { x0 = x = e.clientX; t = e.timeStamp; vel = 0; andou = false; });
  el.addEventListener('pointermove', e => {
    if (x0 === null || !vidro.aberta) return;
    if (!andou && Math.abs(e.clientX - x0) < 6) return;
    if (!andou) { andou = true; el.setPointerCapture(e.pointerId); }
    const dx = e.clientX - x, dt = Math.max(1, e.timeStamp - t); vel = vel * 0.6 + dx / dt * 0.4; x = e.clientX; t = e.timeStamp; vidro.arrastar(dx);
  });
  const solta = e => { if (x0 !== null && andou) vidro.soltar(e.timeStamp - t > 90 ? 0 : Math.max(-1.6, Math.min(1.6, vel))); x0 = null; };
  el.addEventListener('pointerup', solta); el.addEventListener('pointercancel', solta);
  el.addEventListener('click', e => {
    if (andou || e.target.closest('button')) return;
    if (!vidro.aberta) { const i = vidro.em(e.clientX, e.clientY); if (i === -2 || i === r.sel) vidro.abrir(r.sel); else if (i >= 0) vidro.escolher(i); return; }
    // Deitada: dos lados anda uma fatia; em cima da que subiu, abre o que ela guarda.
    const q = el.getBoundingClientRect(), lado = (e.clientX - q.left) / q.width, n = r.itens.length;
    if (lado < 0.28) vidro.escolher((r.sel - 1 + n) % n); else if (lado > 0.72) vidro.escolher((r.sel + 1) % n); else r.itens[r.sel].acao?.();
  });
}

// Anel de vidro parado, para os cartões de meta: um só desenhista copia para cada lugar.
let desenhista = null;
function pintarAneis() {
  const telas = [...document.querySelectorAll('canvas[data-anel]')];
  if (!telas.length) return;
  if (!desenhista) {
    const caixa = document.createElement('div'); caixa.style.cssText = 'position:fixed;left:-600px;top:0;width:280px;height:280px;visibility:hidden';
    document.body.append(caixa); desenhista = criarRosca(caixa, { regua: false, aperto: 1.17 });
  }
  for (const c of telas) {
    const pct = Math.max(0, Math.min(100, Number(c.dataset.anel)));
    if (!desenhista) { c.style.cssText = `border-radius:50%;background:conic-gradient(var(--rosa) ${pct}%,var(--trilha) 0);-webkit-mask:radial-gradient(closest-side,transparent 74%,#000 75%);mask:radial-gradient(closest-side,transparent 74%,#000 75%)`; continue; }
    desenhista.foto(pct >= 99.5 ? [1] : pct <= 0.5 ? [0, 1] : [pct, 100 - pct], c);
  }
}
