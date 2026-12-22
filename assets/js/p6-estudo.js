import { sb, selectTodos } from './supabase-client.js';
import { fmt, fmtK, num, mkC, catIcon } from './utils.js';
import { nomeMes, somaMes, mesAtualCal, esc, parseValor, valorInput } from './ui.js';

// ─── Página 6 · Estudo & Plano ────────────────────────────────────────────────
// Diagnóstico dos gastos (fixos, pontuais, cartões) a partir dos meses fechados,
// impacto da chegada do Matias e um plano: tetos para o que é ajustável, reserva
// de emergência e investimento de longo prazo. Gastos FIXOS não são cortados.
// Tudo é calculado ao vivo do banco; as premissas do simulador ficam salvas neste
// navegador (localStorage).

// Classificação das categorias (cartões + gastos pontuais). Categoria nova que
// não esteja aqui entra como "Ajustável".
const GRUPOS = {
  essencial: ['Mercado', 'Farmácia', 'Saúde', 'Exames/Consulta', 'Dentista', 'Material de Limpeza', 'Lavanderia',
              'RioCard', 'Impostos', 'Manutenção', 'Verisure', 'Gás', 'Filho(a)'],
  gestacao:  ['Gestação/Gravidez', 'Gestação', 'Gravidez'],
  projeto:   ['Reforma/Obra', 'Material para Reforma', 'Enxoval (Matias)', 'Móveis', 'Viagens', 'Eventos', 'Empréstimo'],
};
const grupoDe = cat => {
  for (const [g, lista] of Object.entries(GRUPOS)) if (lista.includes(cat)) return g;
  return 'ajustavel';
};
// Peso do corte por categoria no cenário "Recomendado" (30). O controle desliza a
// intensidade: 15 = metade destes pesos, 45 = 1,5×. Saúde/estudo têm peso 0.
const PESO_CORTE = {
  'Compras Internet': .50, 'Presentes': .50, 'Perfumes & Cosméticos': .50, 'Compras de Jogos': .60, 'Programa me Poupe (Amazon)': .50,
  'Aluguel de Filmes': .50, 'Lanches/Almoço/Jantar': .40, 'Roupas/Vestimento': .40, 'Uber': .35, 'Assinatura': .30, 'IA': .30,
  'Calçados': .30, 'Aniversário': .30, 'Salão/Beleza': .20, 'Papelaria': .30, 'Outros': .30, 'Banco Virtual': .30, 'Doação': 0,
  'Academia': 0, 'Livros/Cursos': 0,
};
const pesoCorte = cat => PESO_CORTE[cat] ?? .30;

const NOME_GRUPO = { fixo: 'Fixos (conta)', essencial: 'Essenciais variáveis', gestacao: 'Gestação', ajustavel: 'Ajustáveis (estilo de vida)',
                     projeto: 'Projetos pontuais', terceiros: 'Terceiros no cartão' };
const COR_GRUPO  = { fixo: '#1F4E79', essencial: '#2E75B6', gestacao: '#9C27B0', ajustavel: '#E0A100', projeto: '#7F6000', terceiros: '#9AA5B8' };
const RESP_CASA = ['David', 'Vanessa', 'Família', 'Matias'];
const RENDA_RECORRENTE = ['Salário', 'Plantão'];

const PADRAO = {
  janela: 6, corte: 30, renda: null, custoBebe: 900, nascimento: '2027-02', licencaPct: 100,
  mesesReserva: 6, reservaAtual: 0, fundoMatias: 200, taxaReal: 4,
};
const CHAVE = 'oc_plano_v1';
const carregar = () => { try { return { ...PADRAO, ...JSON.parse(localStorage.getItem(CHAVE) || '{}') }; } catch { return { ...PADRAO }; } };
const salvar = p => { try { localStorage.setItem(CHAVE, JSON.stringify(p)); } catch {} };
const CHAVE_ACOES = 'oc_plano_acoes_v1';
const acoesFeitas = () => { try { return JSON.parse(localStorage.getItem(CHAVE_ACOES) || '{}'); } catch { return {}; } };

let _p = carregar();
let _base = null;   // diagnóstico calculado dos dados

const mediana = a => { const s = [...a].sort((x, y) => x - y); const n = s.length; return !n ? 0 : n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const r10 = v => Math.round(v / 10) * 10;
const pct = (a, b) => b > 0 ? (a / b * 100).toFixed(0) + '%' : '—';
const mesCurto = am => nomeMes(am).slice(0, 3) + '/' + am.slice(2, 4);

export async function render() {
  const el = document.getElementById('p6');
  el.innerHTML = `<div style="padding:40px;text-align:center"><div class="spinner"></div></div>`;
  _p = carregar();
  const atual = mesAtualCal();
  const meses = []; for (let i = _p.janela; i >= 1; i--) meses.push(somaMes(atual, -i));
  const futuros = []; for (let i = 0; i <= 12; i++) futuros.push(somaMes(atual, i));

  const [g, c, s, cf, posMes] = await Promise.all([
    selectTodos(() => sb.from('gastos').select('ano_mes, categoria, descricao, valor, tipo_gasto, ref').in('ano_mes', meses).order('id')),
    selectTodos(() => sb.from('cartoes').select('ano_mes, categoria, descricao, valor_parcela, total_parcelas, responsavel').in('ano_mes', meses).order('id')),
    selectTodos(() => sb.from('salarios').select('ano_mes, tipo_provento, responsavel, valor_bruto, valor_liquido').in('ano_mes', meses).order('id')),
    selectTodos(() => sb.from('cartoes').select('ano_mes, valor_parcela, total_parcelas, descricao').in('ano_mes', futuros).order('id')),
    sb.from('b3_posicao').select('ano_mes').order('ano_mes', { ascending: false }).limit(1),
  ]);
  const ultPos = posMes?.data?.[0]?.ano_mes;
  const pos = ultPos ? await selectTodos(() => sb.from('b3_posicao').select('valor_atualizado').eq('ano_mes', ultPos).order('id')) : [];

  _base = diagnostico({ meses, atual, g, c, s, cf, patrimonio: pos.reduce((a, r) => a + num(r.valor_atualizado), 0), ultPos });
  if (_p.renda == null) _p.renda = Math.round(_base.rendaRec);
  desenhar(el);
}

// ─── Diagnóstico ──────────────────────────────────────────────────────────────
function diagnostico({ meses, atual, g, c, s, cf, patrimonio, ultPos }) {
  const N = meses.length;
  const porMes = Object.fromEntries(meses.map(m => [m, { rendaRec: 0, rendaExtra: 0, fixo: 0, essencial: 0, gestacao: 0, ajustavel: 0, projeto: 0, terceiros: 0 }]));
  const cats = {};   // categoria → { grupo, total, origem }
  const addCat = (cat, grupo, v, origem) => {
    const k = cat || 'Outros';
    if (!cats[k]) cats[k] = { cat: k, grupo, total: 0, origem: new Set(), parcelado: 0 };
    cats[k].total += v; cats[k].origem.add(origem);
  };

  s.forEach(r => {
    const v = num(r.valor_liquido ?? r.valor_bruto);
    if (RENDA_RECORRENTE.includes(r.tipo_provento)) porMes[r.ano_mes].rendaRec += v; else porMes[r.ano_mes].rendaExtra += v;
  });
  const vanessa = mediana(meses.map(m => s.filter(r => r.ano_mes === m && r.responsavel === 'Vanessa' && RENDA_RECORRENTE.includes(r.tipo_provento))
    .reduce((a, r) => a + num(r.valor_liquido ?? r.valor_bruto), 0)));

  const fixosCat = {};
  g.forEach(r => {
    if ((r.ref || '').startsWith('caixinha')) return;   // depósito na caixinha 40k é poupança, não gasto
    const v = num(r.valor);
    if (r.tipo_gasto === 'Fixo') {
      porMes[r.ano_mes].fixo += v;
      fixosCat[r.categoria || 'Outros'] = (fixosCat[r.categoria || 'Outros'] || 0) + v;
    } else {
      const gr = grupoDe(r.categoria);
      porMes[r.ano_mes][gr] += v;
      addCat(r.categoria, gr, v, 'conta');
    }
  });
  c.forEach(r => {
    const v = num(r.valor_parcela);
    if (!RESP_CASA.includes((r.responsavel || '').trim()) && r.responsavel) { porMes[r.ano_mes].terceiros += v; return; }
    const gr = grupoDe(r.categoria);
    porMes[r.ano_mes][gr] += v;
    addCat(r.categoria, gr, v, 'cartão');
    if (num(r.total_parcelas) > 1) cats[r.categoria || 'Outros'].parcelado += v;
  });

  const serie = meses.map(m => ({ m, ...porMes[m] }));
  const media = k => serie.reduce((a, x) => a + x[k], 0) / N;
  const rendaRec = mediana(serie.map(x => x.rendaRec));
  const fixo = mediana(serie.map(x => x.fixo));
  const essencial = media('essencial'), gestacao = media('gestacao'), ajustavel = media('ajustavel'), projeto = media('projeto'), terceiros = media('terceiros');
  const gastoMedio = serie.reduce((a, x) => a + x.fixo + x.essencial + x.gestacao + x.ajustavel + x.projeto, 0) / N;
  const rendaMedia = serie.reduce((a, x) => a + x.rendaRec + x.rendaExtra, 0) / N;
  const saldoMedio = rendaMedia - gastoMedio - terceiros;
  const estrutural = rendaRec - fixo - essencial - gestacao - ajustavel;
  const extras = serie.reduce((a, x) => a + x.rendaExtra, 0);

  // Parcelas já comprometidas nos próximos meses (compras já feitas)
  const comprometido = {};
  cf.forEach(r => { if (r.ano_mes > atual || num(r.total_parcelas) > 1) comprometido[r.ano_mes] = (comprometido[r.ano_mes] || 0) + num(r.valor_parcela); });
  const compFuturo = Object.entries(comprometido).filter(([m]) => m > atual).reduce((a, [, v]) => a + v, 0);

  const listaCats = Object.values(cats).map(x => ({ ...x, media: x.total / N, mediaParc: x.parcelado / N, origem: [...x.origem].join(' + ') }))
    .sort((a, b) => b.media - a.media);
  const fixos = Object.entries(fixosCat).map(([cat, t]) => ({ cat, media: t / N })).sort((a, b) => b.media - a.media);

  return { meses, atual, N, serie, rendaRec, vanessa, fixo, essencial, gestacao, ajustavel, projeto, terceiros, gastoMedio, rendaMedia,
           saldoMedio, estrutural, extras, comprometido, compFuturo, cats: listaCats, fixos, patrimonio, ultPos };
}

// ─── Plano (depende das premissas) ────────────────────────────────────────────
function plano(b, p) {
  const fator = p.corte / 30;   // 30 = cenário Recomendado
  const ajustCats = b.cats.filter(x => x.grupo === 'ajustavel').map(x => {
    const corteCat = Math.min(.9, pesoCorte(x.cat) * fator);
    const teto = r10(x.media * (1 - corteCat));
    return { ...x, corteCat, teto, economia: Math.max(0, x.media - teto) };
  }).sort((a, b) => b.economia - a.economia || b.media - a.media);
  const tetoAjust = ajustCats.reduce((a, x) => a + x.teto, 0);
  const economia = b.ajustavel - tetoAjust;
  const essencialSemGest = b.essencial;
  const custoEssencial = b.fixo + essencialSemGest + p.custoBebe;            // base da reserva (já com bebê)
  const metaReserva = custoEssencial * p.mesesReserva;

  // Orçamento mensal de regime (depois do nascimento, sem projetos, sem parcelas antigas)
  const gastoRegime = b.fixo + essencialSemGest + p.custoBebe + tetoAjust;
  const sobraRegime = p.renda - gastoRegime;

  // Projeção dos próximos 12 meses
  const proj = [];
  let reserva = num(p.reservaAtual), longo = 0, matias = 0;
  for (let i = 1; i <= 12; i++) {
    const m = somaMes(b.atual, i);
    const nasceu = m >= p.nascimento;
    const licenca = m >= p.nascimento && m < somaMes(p.nascimento, 4);
    const renda = p.renda - (licenca ? b.vanessa * (1 - p.licencaPct / 100) : 0);
    const bebeOuGest = nasceu ? p.custoBebe : b.gestacao;
    const parcelas = b.comprometido[m] || 0;
    const gasto = b.fixo + essencialSemGest + bebeOuGest + tetoAjust + parcelas;
    const saldo = renda - gasto;
    let aMatias = 0, aReserva = 0, aLongo = 0;
    if (saldo > 0) {
      aMatias = nasceu ? Math.min(p.fundoMatias, saldo) : 0;
      let resto = saldo - aMatias;
      aReserva = Math.min(resto, Math.max(0, metaReserva - reserva)); resto -= aReserva;
      aLongo = resto;
    }
    reserva += aReserva; longo += aLongo; matias += aMatias;
    proj.push({ m, renda, fixo: b.fixo, variavel: essencialSemGest + bebeOuGest + tetoAjust, parcelas, saldo, aMatias, aReserva, aLongo, reserva, nasceu, licenca });
  }
  const mesReserva = proj.find(x => x.reserva >= metaReserva - 0.5)?.m || null;

  // Longo prazo: aporte de regime (o que sobra depois do fundo do Matias)
  const iMes = Math.pow(1 + p.taxaReal / 100, 1 / 12) - 1;
  const fv = (aporte, meses) => aporte <= 0 ? 0 : iMes === 0 ? aporte * meses : aporte * (Math.pow(1 + iMes, meses) - 1) / iMes;
  const aporteLongo = Math.max(0, sobraRegime - p.fundoMatias);
  const reserva12 = proj.at(-1).reserva;
  const deficit = proj.filter(x => x.saldo < 0).reduce((a, x) => a - x.saldo, 0);   // meses que fecham no vermelho
  const mesesDeficit = proj.filter(x => x.saldo < 0).map(x => x.m);
  return { ajustCats, tetoAjust, economia, custoEssencial, metaReserva, gastoRegime, sobraRegime, proj, mesReserva, reserva12, deficit, mesesDeficit,
           aporteLongo, lp10: fv(aporteLongo, 120), lp20: fv(aporteLongo, 240), matias18: fv(p.fundoMatias, 216),
           taxaPoup: p.renda > 0 ? sobraRegime / p.renda : 0 };
}

// ─── Tela ─────────────────────────────────────────────────────────────────────
function desenhar(el) {
  const b = _base;
  el.innerHTML = `
  <div class="sec">
    <div class="lanc-top">
      <div>
        <div class="sec-title" style="margin-bottom:6px">Estudo & Plano</div>
        <div class="est-sub">Baseado nos últimos
          <select id="estJanela" class="pfsel">${[3, 6, 12].map(n => `<option value="${n}" ${_p.janela === n ? 'selected' : ''}>${n}</option>`).join('')}</select>
          meses fechados (${mesCurto(b.meses[0])} a ${mesCurto(b.meses.at(-1))}). Gastos fixos não entram em corte.</div>
      </div>
    </div>
    <div id="estDiag"></div>
  </div>

  <div class="sec">
    <div class="sec-title">Para onde vai o dinheiro</div>
    <div class="cc">
      <h3>Mês a mês</h3>
      <div class="csub">Gastos da casa por grupo × renda recorrente (salários). Terceiros e resgates aparecem separados.</div>
      <div class="ch lg"><canvas id="chEst1"></canvas></div>
    </div>
    <div id="estGrupos" style="margin-top:12px"></div>
  </div>

  <div class="sec">
    <div class="sec-title">👶 Chegada do Matias</div>
    <div id="estMatias"></div>
  </div>

  <div class="sec">
    <div class="sec-title">Simulador do plano</div>
    <div id="estSim"></div>
  </div>

  <div class="sec">
    <div class="sec-title">Orçamento recomendado — tetos do que é ajustável</div>
    <div id="estTetos"></div>
  </div>

  <div class="sec">
    <div class="sec-title">Próximos 12 meses</div>
    <div id="estProj"></div>
  </div>

  <div class="sec">
    <div class="sec-title">Plano de ação</div>
    <div id="estAcoes"></div>
  </div>

  <div class="sec">
    <div class="sec-title">Onde guardar e investir</div>
    <div id="estInvest"></div>
  </div>`;

  document.getElementById('estJanela').addEventListener('change', e => { _p.janela = +e.target.value; salvar(_p); render(); });
  desenharDiag(); desenharGrafico(); desenharSim(); atualizarPlano();
}

function desenharDiag() {
  const b = _base;
  const st = b.estrutural;
  document.getElementById('estDiag').innerHTML = `
    <div class="kg">
      ${kpi('Renda recorrente', b.rendaRec, 'var(--gtxt)', `mediana dos salários/mês · extras no período: ${fmt(b.extras)}`)}
      ${kpi('Gasto médio da casa', b.gastoMedio, 'var(--red)', `fixos + cartões + pontuais · ${pct(b.gastoMedio, b.rendaRec)} da renda`)}
      ${kpi('Saldo médio realizado', b.saldoMedio, b.saldoMedio >= 0 ? 'var(--blue)' : 'var(--red)', 'renda total (com extras) − gastos − terceiros')}
      ${kpi('Saldo do dia a dia', st, st >= 0 ? 'var(--blue)' : 'var(--red)', 'renda recorrente − fixos − essenciais − ajustáveis (sem projetos)')}
      ${kpi('Parcelas já assumidas', b.compFuturo, 'var(--amber)', `nos próximos meses · ${fmt(b.comprometido[somaMes(b.atual, 1)] || 0)} em ${mesCurto(somaMes(b.atual, 1))}`)}
    </div>
    <div class="est-alerta ${st < 0 ? 'neg' : 'pos'}">
      ${st < 0
        ? `<b>O mês comum já fecha no vermelho:</b> sem contar reforma e enxoval, os gastos do dia a dia ficam ${fmt(-st)} acima da renda recorrente.
           A diferença (e os projetos) vem sendo coberta por resgates, 13º e outras entradas extras (${fmt(b.extras)} no período).
           O plano abaixo fecha essa conta sem mexer nos fixos.`
        : `<b>O mês comum fecha positivo:</b> sobram ${fmt(st)} da renda recorrente antes dos projetos. O plano abaixo transforma essa sobra em reserva e investimento.`}
    </div>`;
}

function kpi(label, valor, acc, sub) {
  return `<div class="kpi" style="--acc:${acc}"><div class="k-lbl">${label}</div><div class="k-val">${fmt(valor)}</div><div class="k-sub">${sub}</div></div>`;
}

function desenharGrafico() {
  const b = _base;
  const ks = ['fixo', 'essencial', 'gestacao', 'ajustavel', 'projeto', 'terceiros'];
  mkC('chEst1', {
    type: 'bar',
    data: {
      labels: b.serie.map(x => mesCurto(x.m)),
      datasets: [
        ...ks.map(k => ({ type: 'bar', label: NOME_GRUPO[k], data: b.serie.map(x => Math.round(x[k] * 100) / 100), backgroundColor: COR_GRUPO[k], stack: 'g', borderWidth: 0 })),
        { type: 'line', label: 'Renda recorrente', data: b.serie.map(x => Math.round(x.rendaRec * 100) / 100), borderColor: '#2E7D32', backgroundColor: '#2E7D32', pointRadius: 3, borderWidth: 2.5 },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { position: 'bottom', labels: { font: { size: 10 }, boxWidth: 10 } },
                 tooltip: { mode: 'index', intersect: false, callbacks: { label: x => ` ${x.dataset.label}: ${fmt(x.raw)}` } } },
      scales: { x: { stacked: true, grid: { display: false }, ticks: { font: { size: 10 } } },
                y: { stacked: true, ticks: { callback: v => fmtK(v), font: { size: 10 } }, grid: { color: '#f0f0f0' } } },
    },
  });

  const grupos = [
    ['fixo', b.fixo, b.fixos.map(x => ({ cat: x.cat, media: x.media }))],
    ...['essencial', 'gestacao', 'ajustavel', 'projeto'].map(k => [k, b[k], b.cats.filter(x => x.grupo === k)]),
  ];
  document.getElementById('estGrupos').innerHTML = `<div class="est-grupos">${grupos.map(([k, tot, lista]) => `
    <div class="est-grupo" style="--gc:${COR_GRUPO[k]}">
      <div class="est-grupo-hd"><span>${NOME_GRUPO[k]}</span><b>${fmt(tot)}<small>/mês · ${pct(tot, b.rendaRec)}</small></b></div>
      <div class="est-grupo-tag">${{ fixo: 'Mantido — não entra em corte', essencial: 'Necessário — manter, comprar melhor', gestacao: 'Termina com o nascimento → vira custo do bebê',
        ajustavel: 'Onde está a economia', projeto: 'Pontual — planejar com data de fim' }[k]}</div>
      ${lista.slice(0, 7).map(x => `<div class="est-linha"><span>${catIcon(x.cat)} ${esc(x.cat)}</span><span>${fmt(x.media)}</span></div>`).join('')}
      ${lista.length > 7 ? `<div class="est-linha muted"><span>+ ${lista.length - 7} categoria(s)</span><span>${fmt(lista.slice(7).reduce((a, x) => a + x.media, 0))}</span></div>` : ''}
    </div>`).join('')}</div>`;
}

// ─── Simulador ────────────────────────────────────────────────────────────────
function desenharSim() {
  const b = _base;
  const campo = (id, rot, html, dica = '') => `<label class="fcampo"><span>${rot}</span>${html}${dica ? `<small class="est-dica">${dica}</small>` : ''}</label>`;
  document.getElementById('estMatias').innerHTML = `
    <div class="cg2">
      <div class="cc">
        <h3>O que muda no orçamento</h3>
        <div class="csub">Premissas ajustáveis — troque pelos seus números assim que começar a lançar a categoria Filho(a).</div>
        <div class="fgrid">
          ${campo('mNasc', 'Mês previsto do nascimento', `<input type="month" id="mNasc" value="${_p.nascimento}">`)}
          ${campo('mBebe', 'Custo mensal do bebê (R$)', `<input type="text" inputmode="decimal" id="mBebe" value="${valorInput(_p.custoBebe)}">`, 'fraldas, higiene, farmácia, roupas, consultas')}
          ${campo('mLic', 'Renda da Vanessa na licença (%)', `<input type="number" id="mLic" min="0" max="100" step="5" value="${_p.licencaPct}">`, `4 meses a partir do nascimento · renda dela hoje ≈ ${fmt(b.vanessa)}`)}
          ${campo('mFundo', 'Fundo do Matias por mês (R$)', `<input type="text" inputmode="decimal" id="mFundo" value="${valorInput(_p.fundoMatias)}">`, 'começa no mês do nascimento')}
        </div>
      </div>
      <div class="cc" id="estMatiasRes"></div>
    </div>`;

  document.getElementById('estSim').innerHTML = `
    <div class="cc">
      <div class="est-cenarios">
        <span>Cenário:</span>
        ${[['Conservador', 15], ['Recomendado', 30], ['Acelerado', 45]].map(([n, v]) => `<button class="stab ${_p.corte === v ? 'active' : ''}" data-corte="${v}">${n}</button>`).join('')}
      </div>
      <div class="fgrid est-sim-grid">
        ${campo('sCorte', `Intensidade do corte: <b id="sCorteV">${_p.corte}</b>`, `<input type="range" id="sCorte" min="0" max="60" step="5" value="${_p.corte}">`, `30 = recomendado · cada categoria tem seu peso (academia e cursos ficam fora) · ajustáveis hoje: ${fmt(b.ajustavel)}/mês`)}
        ${campo('sRenda', 'Renda mensal considerada (R$)', `<input type="text" inputmode="decimal" id="sRenda" value="${valorInput(_p.renda)}">`, `calculado: ${fmt(b.rendaRec)} (mediana dos salários)`)}
        ${campo('sResM', 'Reserva de emergência (meses)', `<input type="number" id="sResM" min="3" max="12" value="${_p.mesesReserva}">`, 'meses de custo essencial (fixos + essenciais + bebê)')}
        ${campo('sResA', 'Reserva que já existe (R$)', `<input type="text" inputmode="decimal" id="sResA" value="${valorInput(_p.reservaAtual)}">`, b.patrimonio ? `carteira B3 em ${mesCurto(b.ultPos)}: ${fmt(b.patrimonio)} (não é liquidez imediata)` : '')}
        ${campo('sTaxa', 'Rentabilidade real (% a.a., acima da inflação)', `<input type="number" id="sTaxa" min="0" max="12" step="0.5" value="${_p.taxaReal}">`, 'premissa para a projeção de longo prazo')}
      </div>
      <div id="estSimRes"></div>
    </div>`;

  const ler = () => {
    _p.nascimento = document.getElementById('mNasc').value || _p.nascimento;
    _p.custoBebe = parseValor(document.getElementById('mBebe').value) ?? 0;
    _p.licencaPct = Math.max(0, Math.min(100, +document.getElementById('mLic').value || 0));
    _p.fundoMatias = parseValor(document.getElementById('mFundo').value) ?? 0;
    _p.corte = +document.getElementById('sCorte').value;
    _p.renda = parseValor(document.getElementById('sRenda').value) ?? b.rendaRec;
    _p.mesesReserva = Math.max(1, +document.getElementById('sResM').value || 6);
    _p.reservaAtual = parseValor(document.getElementById('sResA').value) ?? 0;
    _p.taxaReal = +document.getElementById('sTaxa').value || 0;
    document.getElementById('sCorteV').textContent = _p.corte;
    document.querySelectorAll('.est-cenarios .stab').forEach(x => x.classList.toggle('active', +x.dataset.corte === _p.corte));
    salvar(_p); atualizarPlano();
  };
  document.querySelectorAll('#estMatias input, #estSim input').forEach(i => i.addEventListener('input', ler));
  document.querySelectorAll('.est-cenarios .stab').forEach(x => x.addEventListener('click', () => {
    document.getElementById('sCorte').value = x.dataset.corte; ler();
  }));
}

function atualizarPlano() {
  const b = _base, p = _p, pl = plano(b, p);

  // Matias
  const diffMes = p.custoBebe - b.gestacao;
  document.getElementById('estMatiasRes').innerHTML = `
    <h3>Impacto estimado</h3>
    <div class="csub">A partir de ${nomeMes(p.nascimento)}</div>
    <div class="est-linha"><span>Gestação hoje (sai do orçamento)</span><span class="pos">− ${fmt(b.gestacao)}</span></div>
    <div class="est-linha"><span>Custo do bebê (entra)</span><span class="neg">+ ${fmt(p.custoBebe)}</span></div>
    <div class="est-linha"><span>Fundo do Matias (investimento)</span><span>${fmt(p.fundoMatias)}</span></div>
    ${p.licencaPct < 100 ? `<div class="est-linha"><span>Renda a menos na licença (4 meses)</span><span class="neg">− ${fmt(b.vanessa * (1 - p.licencaPct / 100))}/mês</span></div>` : ''}
    <div class="est-linha tot"><span>Variação no gasto mensal</span><span class="${diffMes > 0 ? 'neg' : 'pos'}">${diffMes > 0 ? '+' : '−'} ${fmt(Math.abs(diffMes))}</span></div>
    <p class="est-dica" style="margin-top:8px">Em 18 anos, ${fmt(p.fundoMatias)}/mês a ${p.taxaReal}% a.a. real viram ≈ <b>${fmt(pl.matias18)}</b> (em dinheiro de hoje) — faculdade, intercâmbio ou primeiro imóvel.</p>`;

  // Resultado do simulador
  const sobra = pl.sobraRegime;
  document.getElementById('estSimRes').innerHTML = `
    <div class="est-res">
      <div class="est-orc">
        <div class="est-orc-tit">Orçamento mensal no plano (com o Matias)</div>
        ${barra([['Fixos', b.fixo, COR_GRUPO.fixo], ['Essenciais', b.essencial, COR_GRUPO.essencial], ['Bebê', p.custoBebe, COR_GRUPO.gestacao],
                 ['Ajustáveis (teto)', pl.tetoAjust, COR_GRUPO.ajustavel], ['Sobra p/ investir', Math.max(0, sobra), '#2E7D32']], Math.max(p.renda, pl.gastoRegime))}
      </div>
      <div class="kg">
        ${kpi('Economia nos ajustáveis', pl.economia, 'var(--amber)', `${fmt(pl.economia * 12)} por ano`)}
        ${kpi('Sobra mensal no plano', sobra, sobra >= 0 ? 'var(--gtxt)' : 'var(--red)', `${(pl.taxaPoup * 100).toFixed(0)}% da renda · sem projetos e sem parcelas antigas`)}
        ${kpi('Reserva em 12 meses', pl.reserva12, 'var(--blue)', `≈ ${(pl.reserva12 / pl.custoEssencial).toFixed(1)} mês(es) de custo essencial · meta ${fmt(pl.metaReserva)}${pl.mesReserva ? ` em ${nomeMes(pl.mesReserva)}` : ''}`)}
        ${kpi('Longo prazo · 10 anos', pl.lp10, 'var(--purple)', `${fmt(pl.aporteLongo)}/mês após a reserva · 20 anos: ${fmt(pl.lp20)}`)}
      </div>
      ${pl.deficit > 0 ? `<div class="est-alerta neg"><b>Travessia até as parcelas acabarem:</b> ${pl.mesesDeficit.map(mesCurto).join(', ')} ainda fecham no vermelho
        por causa das parcelas já assumidas — falta somar ${fmt(pl.deficit)}. Separe esse valor do 13º/entradas extras <b>agora</b>, antes de gastar,
        para atravessar esses meses sem usar o cartão como empréstimo.</div>` : ''}
      ${sobra < 0 ? `<div class="est-alerta neg">Mesmo com este corte, faltam ${fmt(-sobra)} por mês. Aumente o corte, reveja o custo do bebê ou a renda considerada.</div>` : ''}
    </div>`;

  // Tetos
  const cats = pl.ajustCats;
  document.getElementById('estTetos').innerHTML = `
    <div class="tcard">
      <div class="tbar"><h3>Ajustáveis — média atual × teto sugerido</h3>
        <span class="est-dica">O teto vale para gasto novo. Compras parceladas já feitas seguem até acabar.</span></div>
      <div class="tw" style="max-height:none"><table>
        <thead><tr><th>Categoria</th><th class="tr">Média/mês</th><th class="tr">Corte</th><th class="tr">Teto/mês</th><th class="tr">Teto/semana</th><th class="tr">Economia/mês</th><th class="tr">% parcelado</th></tr></thead>
        <tbody>${cats.map(x => `<tr><td>${catIcon(x.cat)} ${esc(x.cat)}</td><td class="tr">${fmt(x.media)}</td><td class="tr" style="color:var(--t3)">${x.corteCat ? '−' + Math.round(x.corteCat * 100) + '%' : 'mantém'}</td><td class="tr bold">${fmt(x.teto)}</td>
          <td class="tr" style="color:var(--t3)">${fmt(x.teto / 4.33)}</td><td class="tr pos">${fmt(x.economia)}</td>
          <td class="tr" style="color:var(--t3)">${x.media > 0 ? (x.mediaParc / x.media * 100).toFixed(0) + '%' : '—'}</td></tr>`).join('')}</tbody>
        <tfoot><tr class="tot-row"><td>Total</td><td class="tr">${fmt(b.ajustavel)}</td><td class="tr">−${b.ajustavel ? Math.round(pl.economia / b.ajustavel * 100) : 0}%</td><td class="tr">${fmt(pl.tetoAjust)}</td><td class="tr">${fmt(pl.tetoAjust / 4.33)}</td><td class="tr">${fmt(pl.economia)}</td><td></td></tr></tfoot>
      </table></div>
    </div>`;

  // Projeção
  document.getElementById('estProj').innerHTML = `
    <div class="tcard">
      <div class="tbar"><h3>Projeção mês a mês no plano</h3>
        <span class="est-dica">Inclui as parcelas que já estão no banco. Sobra positiva vai, nesta ordem: fundo do Matias → reserva → longo prazo.</span></div>
      <div class="tw" style="max-height:none"><table class="est-proj">
        <thead><tr><th>Mês</th><th class="tr">Renda</th><th class="tr">Fixos</th><th class="tr">Variáveis</th><th class="tr">Parcelas antigas</th>
          <th class="tr">Saldo</th><th class="tr">Fundo Matias</th><th class="tr">Reserva</th><th class="tr">Longo prazo</th><th class="tr">Reserva acumulada</th></tr></thead>
        <tbody>${pl.proj.map(x => `<tr class="${x.m === p.nascimento ? 'est-nasc' : ''}">
          <td>${mesCurto(x.m)}${x.m === p.nascimento ? ' 👶' : ''}${x.licenca && p.licencaPct < 100 ? ' <small>licença</small>' : ''}</td>
          <td class="tr">${fmt(x.renda)}</td><td class="tr">${fmt(x.fixo)}</td><td class="tr">${fmt(x.variavel)}</td>
          <td class="tr ${x.parcelas > 0 ? 'neg' : ''}">${x.parcelas ? fmt(x.parcelas) : '—'}</td>
          <td class="tr bold ${x.saldo < 0 ? 'neg' : 'pos'}">${fmt(x.saldo)}</td>
          <td class="tr">${x.aMatias ? fmt(x.aMatias) : '—'}</td><td class="tr">${x.aReserva ? fmt(x.aReserva) : '—'}</td>
          <td class="tr">${x.aLongo ? fmt(x.aLongo) : '—'}</td><td class="tr" style="color:var(--blue)">${fmt(x.reserva)}</td></tr>`).join('')}</tbody>
      </table></div>
    </div>`;

  desenharAcoes(pl);
  desenharInvest(pl);
}

function barra(partes, total) {
  return `<div class="est-barra">${partes.filter(([, v]) => v > 0).map(([n, v, cor]) =>
    `<span style="width:${(v / total * 100).toFixed(2)}%;background:${cor}" title="${n}: ${fmt(v)}"></span>`).join('')}</div>
    <div class="est-leg">${partes.map(([n, v, cor]) => `<span><i style="background:${cor}"></i>${n} <b>${fmt(v)}</b></span>`).join('')}</div>`;
}

// ─── Plano de ação (gerado a partir dos números) ──────────────────────────────
function desenharAcoes(pl) {
  const b = _base, p = _p;
  const top = pl.ajustCats.filter(x => x.economia >= 30).slice(0, 4);
  const prox = somaMes(b.atual, 1);
  // até quando as parcelas antigas ainda pesam (≥ 5% da renda)
  const ultParc = Object.entries(b.comprometido).filter(([m, v]) => m > b.atual && v >= p.renda * 0.05).map(([m]) => m).sort().at(-1);
  const acoes = [
    { id: 'pague-primeiro', t: `Pague-se primeiro: no dia do salário, transfira ${fmt(Math.max(0, pl.sobraRegime))} para uma conta separada de investimento`,
      d: 'Antes de gastar, não depois. Deixe uma transferência agendada para o dia 15 — o que sobra na conta é o que dá para gastar.' },
    ...(pl.deficit > 0 ? [{ id: 'travessia', t: `Separar ${fmt(pl.deficit)} do 13º/entradas extras para cobrir ${pl.mesesDeficit.map(mesCurto).join(', ')}`,
      d: 'São os meses em que as parcelas antigas ainda pesam. Deixe esse valor reservado à parte (não no dia a dia) e use só para fechar esses meses.' }] : []),
    { id: 'sem-parcelar', t: `Nenhum parcelamento novo até ${ultParc ? nomeMes(ultParc) + ' (quando as parcelas grandes acabam)' : 'quitar as parcelas atuais'}`,
      d: `Já existem ${fmt(b.compFuturo)} em parcelas para os próximos meses (${fmt(b.comprometido[prox] || 0)} só em ${nomeMes(prox)}). Parcelar agora empurra o aperto para depois do nascimento.` },
    ...top.map(x => ({ id: 'teto-' + x.cat, t: `${x.cat}: teto de ${fmt(x.teto)}/mês (≈ ${fmt(x.teto / 4.33)}/semana)`,
      d: `Média atual ${fmt(x.media)}. ${{ 'Compras Internet': 'Regra das 48h: coloque no carrinho/lista e só compre depois de 2 dias. Cancele notificações de promoção.',
        'Uber': 'Defina um valor semanal; para trajetos repetidos compare com RioCard/carona.',
        'Lanches/Almoço/Jantar': 'Reserve 1–2 saídas planejadas por mês em vez de pedidos por impulso.',
        'Assinatura': 'Liste todas e cancele as que não usou nos últimos 30 dias; reveja a cada trimestre.',
        'Presentes': 'Monte um calendário anual de datas com valor por pessoa.',
        'Roupas/Vestimento': 'Compre por lista (o que falta), à vista e fora do impulso.' }[x.cat] || 'Acompanhe pela página Lançamentos e pare quando bater o teto.'}` })),
    { id: 'reserva', t: `Montar a reserva de emergência: ${fmt(pl.metaReserva)} (${p.mesesReserva} meses de custo essencial)`,
      d: (pl.mesReserva ? `No ritmo do plano, fica pronta em ${nomeMes(pl.mesReserva)}.`
          : `No ritmo do plano, em 12 meses ela chega a ${fmt(pl.reserva12)} (≈ ${(pl.reserva12 / pl.custoEssencial).toFixed(1)} mês de custo). Primeiro marco: 1 mês (${fmt(pl.custoEssencial)}); depois 3; depois ${p.mesesReserva}. Toda entrada extra acelera.`)
        + ' Não usar para consumo — só para imprevisto real (saúde, emprego, conserto).' },
    ...(b.terceiros > 50 ? [{ id: 'terceiros', t: `Terceiros no cartão: cobrar o reembolso no mesmo mês (média ${fmt(b.terceiros)}/mês)`,
      d: 'Evite parcelar compras de outras pessoas no seu cartão — o risco de atraso fica com você. Lance o reembolso como provento para fechar a conta.' }] : []),
    ...(b.projeto > 0 ? [{ id: 'projetos', t: `Projetos (reforma/enxoval): definir valor final e data de término`,
      d: `Média de ${fmt(b.projeto)}/mês no período. Projeto sem orçamento fechado vira gasto fixo disfarçado. Termine o enxoval até ${nomeMes(somaMes(p.nascimento, -1))}.` }] : []),
    { id: 'extras', t: 'Entradas extras (13º, férias, resgates) vão para reserva/projeto — não para o mês',
      d: `No período entraram ${fmt(b.extras)} fora do salário; parte cobriu o dia a dia. A partir de agora, extra tem destino definido antes de cair.` },
    { id: 'fundo-matias', t: `Abrir o fundo do Matias: ${fmt(p.fundoMatias)}/mês a partir de ${nomeMes(p.nascimento)}`,
      d: 'Conta/aplicação separada só para ele. Aporte automático; não mexer até os objetivos dele.' },
    { id: 'revisao', t: 'Revisão mensal de 15 minutos (dia 1º) nesta página',
      d: 'Compare gasto × teto por categoria, ajuste o corte e marque o que já foi feito aqui.' },
  ];
  const feitas = acoesFeitas();
  const el = document.getElementById('estAcoes');
  el.innerHTML = `<div class="est-acoes">${acoes.map((a, i) => `
    <label class="est-acao ${feitas[a.id] ? 'feita' : ''}">
      <input type="checkbox" data-id="${esc(a.id)}" ${feitas[a.id] ? 'checked' : ''}>
      <div><div class="est-acao-t"><span class="est-n">${i + 1}</span>${esc(a.t)}</div><div class="est-acao-d">${esc(a.d)}</div></div>
    </label>`).join('')}</div>`;
  el.querySelectorAll('input[type=checkbox]').forEach(cb => cb.addEventListener('change', () => {
    const f = acoesFeitas(); f[cb.dataset.id] = cb.checked;
    try { localStorage.setItem(CHAVE_ACOES, JSON.stringify(f)); } catch {}
    cb.closest('.est-acao').classList.toggle('feita', cb.checked);
  }));
}

function desenharInvest(pl) {
  const p = _p;
  document.getElementById('estInvest').innerHTML = `
    <div class="est-inv">
      <div class="est-inv-card" style="--gc:#2E75B6">
        <div class="est-inv-n">1</div><h4>Reserva de emergência</h4>
        <p class="est-inv-v">${fmt(pl.metaReserva)}</p>
        <p>Onde costuma ficar: aplicação com <b>liquidez diária</b> e baixo risco, como Tesouro Selic ou CDB de liquidez diária que pague ao menos 100% do CDI, em banco coberto pelo FGC.</p>
        <p class="est-dica">Prioridade antes de qualquer outro investimento — principalmente com bebê chegando.</p>
      </div>
      <div class="est-inv-card" style="--gc:#9C27B0">
        <div class="est-inv-n">2</div><h4>Fundo do Matias</h4>
        <p class="est-inv-v">${fmt(p.fundoMatias)}/mês</p>
        <p>Horizonte longo (10–18 anos) e objetivo definido. Costuma combinar com títulos atrelados à inflação (Tesouro IPCA+ ou o Tesouro Educa+, criado para educação).</p>
        <p class="est-dica">≈ ${fmt(pl.matias18)} em 18 anos a ${p.taxaReal}% a.a. real.</p>
      </div>
      <div class="est-inv-card" style="--gc:#6A1B9A">
        <div class="est-inv-n">3</div><h4>Longo prazo (aposentadoria / patrimônio)</h4>
        <p class="est-inv-v">${fmt(pl.aporteLongo)}/mês</p>
        <p>Depois da reserva pronta. Diversificar entre renda fixa atrelada à inflação e renda variável (os FIIs e ações que você já tem na Carteira, ou ETFs).</p>
        <p class="est-dica">≈ ${fmt(pl.lp10)} em 10 anos · ${fmt(pl.lp20)} em 20 anos (${p.taxaReal}% a.a. real).</p>
      </div>
    </div>
    <p class="est-aviso">Projeções usam premissas ajustáveis (rentabilidade real constante, sem impostos e taxas) e servem para planejamento, não são garantia.
      Não é recomendação de investimento — antes de escolher produtos, compare taxas, impostos e prazos ou converse com um profissional certificado.</p>`;
}
