import { sb, selectTodos } from './supabase-client.js';
import { fmt, num } from './utils.js';
import { nomeMes, somaMes, mesAtualCal, esc, parseValor, valorInput, aviso, abrirModal, confirmar, ehAdmin, lerForm } from './ui.js';

// ─── Página 7 · Caixinha 40k (2027) ───────────────────────────────────────────
// Guardar R$ 40 mil em 2027 com um depósito por semana na caixinha do Nubank.
// Cada semana (domingo → sábado) é uma CONTA: uma linha em `gastos` do tipo Fixo,
// categoria Investimentos, ligada pelo campo ref = "caixinha40k:2027:sNN".
// Assim ela aparece em Lançamentos → Gastos como conta a pagar, entra no saldo do
// mês e marcar "Pago" lá ou aqui é a mesma coisa. Depósitos extras (13º, bônus)
// usam ref "caixinha40k:2027:extra:<id>".

export const META = 40000;
export const ANO = 2027;
export const PREFIXO = `caixinha40k:${ANO}`;
const CAT = 'Investimentos', CONTA = 'Nu Ultravioleta (David)', RESP = 'David', DESC = 'Caixinha Nubank 40k';

const pad = n => String(n).padStart(2, '0');
const r2 = v => Math.round(v * 100) / 100;
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const addDias = (s, n) => iso(Date.parse(s + 'T00:00:00Z') + n * 864e5);
const dm = s => `${s.slice(8, 10)}/${s.slice(5, 7)}`;
const dataBR = s => s ? s.split('-').reverse().join('/') : '';
export const hojeLocal = () => { const t = new Date(); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; };
const MES_CURTO = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

// As 52 semanas que COMEÇAM (domingo) no ano: 03/01/2027 … 26/12/2027.
export function semanasDoAno(ano = ANO) {
  let d = `${ano}-01-01`;
  while (new Date(d + 'T00:00:00Z').getUTCDay() !== 0) d = addDias(d, 1);
  const out = [];
  for (let n = 1; d.startsWith(String(ano)); n++, d = addDias(d, 7))
    out.push({ n, ini: d, fim: addDias(d, 6), am: d.slice(0, 7), ref: `${PREFIXO}:s${pad(n)}` });
  return out;
}
const SEMANAS = semanasDoAno();

// ─── Plano: valor de cada semana (soma exata = alvo) ──────────────────────────
// fixo      → mesmo valor toda semana
// crescente → começa em `inicial` e sobe um pouco por semana (escada)
// leve      → semanas até `ateMes` com valor `leve` (chegada do Matias), o resto compensa
export function planoValores(semanas, alvo, modo, p = {}) {
  const n = semanas.length;
  if (!n) return [];
  let v;
  if (modo === 'crescente') {
    const media = alvo / n, a = num(p.inicial), b = 2 * media - a;
    if (a <= 0 || b <= 0) throw new Error(`Valor inicial precisa ficar entre R$ 1 e ${fmt(2 * media)}`);
    v = semanas.map((_, k) => r2(n === 1 ? alvo : a + (b - a) * k / (n - 1)));
  } else if (modo === 'leve') {
    const leves = semanas.filter(s => s.am <= p.ateMes).length, resto = n - leves;
    const vl = num(p.leve);
    if (!resto) throw new Error('Deixe pelo menos um mês fora do período leve');
    const vn = (alvo - vl * leves) / resto;
    if (vl <= 0 || vn <= 0) throw new Error('Valor leve alto demais para a meta');
    v = semanas.map(s => r2(s.am <= p.ateMes ? vl : Math.floor(vn * 100) / 100));
  } else {
    const base = Math.floor(alvo / n * 100) / 100;
    v = semanas.map(() => base);
  }
  v[n - 1] = r2(alvo - v.slice(0, -1).reduce((a, x) => a + x, 0));   // centavos na última
  return v;
}

// ─── Estado ───────────────────────────────────────────────────────────────────
let _rows = [];          // linhas de gastos da caixinha
let _admin = false;
let _renda = 0;          // renda recorrente (mediana mensal, últimos 6 meses fechados)
let _setup = { modo: 'fixo', inicial: 400, leve: 400, ateMes: `${ANO}-04` };

async function carregar() {
  _rows = await selectTodos(() => sb.from('gastos').select('*').like('ref', `${PREFIXO}:%`).order('data').order('id'));
  return _rows;
}

// Situação de cada semana em relação a hoje
function montar(hoje = hojeLocal()) {
  const porRef = Object.fromEntries(_rows.map(r => [r.ref, r]));
  const semanas = SEMANAS.map(s => {
    const r = porRef[s.ref] || null;
    const pago = r?.pago === 'SIM';
    const status = !r ? 'sem' : pago ? 'paga' : hoje > s.fim ? 'atrasada' : hoje >= s.ini ? 'atual' : 'futura';
    return { ...s, r, pago, status, valor: num(r?.valor) };
  });
  const extras = _rows.filter(r => r.ref?.startsWith(`${PREFIXO}:extra`));
  const extrasPagos = extras.filter(r => r.pago === 'SIM').reduce((a, r) => a + num(r.valor), 0);
  const guardado = r2(semanas.filter(s => s.pago).reduce((a, s) => a + s.valor, 0) + extrasPagos);
  const atual = semanas.find(s => hoje >= s.ini && hoje <= s.fim) || null;
  const atrasadas = semanas.filter(s => s.status === 'atrasada');
  return { semanas, extras, extrasPagos, guardado, atual, atrasadas, temPlano: semanas.some(s => s.r) };
}

// Usado pelo menu (bolinha vermelha) e pelo lembrete
export async function pendencias() {
  try {
    await carregar();
    const m = montar();
    return m.atrasadas.length + (m.atual && !m.atual.pago && m.atual.r ? 1 : 0);
  } catch { return 0; }
}

// ─── Render ───────────────────────────────────────────────────────────────────
export async function render() {
  const el = document.getElementById('p7');
  el.innerHTML = `<div style="padding:40px;text-align:center"><div class="spinner"></div></div>`;
  const atual = mesAtualCal();
  const meses = []; for (let i = 6; i >= 1; i--) meses.push(somaMes(atual, -i));
  const [admin, , sal] = await Promise.all([
    ehAdmin(), carregar(),
    selectTodos(() => sb.from('salarios').select('ano_mes, tipo_provento, valor_bruto, valor_liquido').in('ano_mes', meses).order('id')),
  ]);
  _admin = admin;
  const porMes = meses.map(m => sal.filter(r => r.ano_mes === m && ['Salário', 'Plantão'].includes(r.tipo_provento))
    .reduce((a, r) => a + num(r.valor_liquido ?? r.valor_bruto), 0)).filter(v => v > 0).sort((a, b) => a - b);
  _renda = porMes.length ? (porMes.length % 2 ? porMes[(porMes.length - 1) / 2] : (porMes[porMes.length / 2 - 1] + porMes[porMes.length / 2]) / 2) : 0;

  const m = montar();
  el.innerHTML = `<div class="sec cx">
    <div class="sec-title">🐷 Caixinha 40k · ${ANO}</div>
    <p class="lista-dica">Meta: guardar <b>${fmt(META)}</b> em ${ANO} na <b>caixinha do Nubank</b>, com um depósito por semana
      (semana = <b>domingo a sábado</b>). Cada depósito é tratado como uma <b>conta fixa</b>: aparece em Lançamentos → Gastos,
      entra no saldo do mês e não é para resgatar.</p>
    <div id="cxCorpo"></div>
  </div>`;
  const corpo = document.getElementById('cxCorpo');
  if (!m.temPlano) desenharSetup(corpo); else desenharPainel(corpo, m);
}

// ─── Antes do plano: escolher o jeito de guardar ──────────────────────────────
function desenharSetup(el) {
  const s = _setup;
  let vals = null, erro = '';
  try { vals = planoValores(SEMANAS, META, s.modo, s); } catch (e) { erro = e.message; }
  const mesesAno = Array.from({ length: 12 }, (_, i) => `${ANO}-${pad(i + 1)}`);
  const porMes = mesesAno.map(am => {
    const idx = SEMANAS.map((x, i) => x.am === am ? i : -1).filter(i => i >= 0);
    return { am, n: idx.length, total: vals ? r2(idx.reduce((a, i) => a + vals[i], 0)) : 0 };
  });
  const maxMes = Math.max(...porMes.map(x => x.total));
  const opt = (v, t, d) => `<label class="cx-modo ${s.modo === v ? 'ativo' : ''}"><input type="radio" name="modo" value="${v}" ${s.modo === v ? 'checked' : ''}>
    <b>${t}</b><span>${d}</span></label>`;
  el.innerHTML = `
    <div class="cx-card">
      <h3>1. Como você quer guardar?</h3>
      <form id="cxForm" onsubmit="return false">
        <div class="cx-modos">
          ${opt('fixo', 'Valor fixo', `${fmt(planoValores(SEMANAS, META, 'fixo')[0])} toda semana — a mesma "conta" o ano todo.`)}
          ${opt('crescente', 'Escada crescente', 'Começa menor e sobe um pouco a cada semana.')}
          ${opt('leve', 'Leve no começo (Matias)', 'Semanas menores nos primeiros meses; o resto do ano compensa.')}
        </div>
        <div class="fgrid" style="margin-top:12px">
          ${s.modo === 'crescente' ? `<label class="fcampo"><span>Valor da 1ª semana (R$)</span>
            <input type="text" inputmode="decimal" name="inicial" value="${valorInput(s.inicial)}"></label>` : ''}
          ${s.modo === 'leve' ? `<label class="fcampo"><span>Valor nas semanas leves (R$)</span>
              <input type="text" inputmode="decimal" name="leve" value="${valorInput(s.leve)}"></label>
            <label class="fcampo"><span>Leve até</span><select name="ateMes">
              ${mesesAno.slice(0, 11).map(am => `<option value="${am}" ${am === s.ateMes ? 'selected' : ''}>${nomeMes(am)}</option>`).join('')}</select></label>` : ''}
        </div>
      </form>
    </div>
    <div class="cx-card">
      <h3>2. Como fica</h3>
      ${erro ? `<p class="dica-alerta">⚠ ${esc(erro)}</p>` : `
      <div class="lanc-resumo">
        <div class="lanc-chip"><span>Semanas</span><b>${SEMANAS.length}</b><small>${dataBR(SEMANAS[0].ini)} a ${dataBR(SEMANAS.at(-1).fim)}</small></div>
        <div class="lanc-chip"><span>Conta semanal</span><b>${fmt(Math.min(...vals))}${Math.min(...vals) !== Math.max(...vals) ? ' – ' + fmt(Math.max(...vals)) : ''}</b></div>
        <div class="lanc-chip"><span>Média por mês</span><b>${fmt(META / 12)}</b>${_renda ? `<small>${Math.round(META / 12 / _renda * 100)}% da renda recorrente</small>` : ''}</div>
        <div class="lanc-chip c-ok"><span>Total no fim do ano</span><b>${fmt(META)}</b></div>
      </div>
      ${viabilidadeHTML(maxMes)}
      <div class="cx-meses">${porMes.map(x => `<div class="cx-mes-bar" title="${nomeMes(x.am)}: ${x.n} semanas">
          <div class="cx-bar"><i style="height:${maxMes ? x.total / maxMes * 100 : 0}%"></i></div>
          <b>${fmt(x.total).replace('R$', '').trim()}</b><span>${MES_CURTO[+x.am.slice(5) - 1]} · ${x.n}s</span></div>`).join('')}</div>
      <p class="lista-dica">Meses com 5 domingos (Jan, Mai, Ago, Out) têm 5 contas.</p>`}
      <div class="lanc-acoes"><button class="btn btn-pri" id="cxCriar" ${erro ? 'disabled' : ''}>✓ Criar plano: ${SEMANAS.length} contas semanais</button></div>
    </div>`;
  const form = el.querySelector('#cxForm');
  form.addEventListener('change', () => {
    const o = lerForm(form);
    o.modo = form.querySelector('input[name="modo"]:checked')?.value || 'fixo';
    _setup = { ..._setup, modo: o.modo, ...(o.inicial != null ? { inicial: parseValor(o.inicial) } : {}),
      ...(o.leve != null ? { leve: parseValor(o.leve) } : {}), ...(o.ateMes ? { ateMes: o.ateMes } : {}) };
    desenharSetup(el);
  });
  el.querySelector('#cxCriar').addEventListener('click', async () => {
    if (!await confirmar(`Criar <b>${SEMANAS.length}</b> contas semanais (Fixo · ${CAT}) em Lançamentos → Gastos, de ${dataBR(SEMANAS[0].ini)} a ${dataBR(SEMANAS.at(-1).fim)},
      somando <b>${fmt(META)}</b>?<br><small>Elas entram como pendentes e passam a contar no saldo de cada mês.</small>`, { rotulo: 'Criar plano' })) return;
    const linhas = SEMANAS.map((s, i) => linhaSemana(s, vals[i]));
    const { error } = await sb.from('gastos').insert(linhas);
    if (error) return aviso(error.message, 'erro');
    aviso('Plano criado — 52 contas semanais'); await render(); window.atualizarAlertaCaixinha?.();
  });
}

function viabilidadeHTML(maxMes) {
  if (!_renda) return '';
  const pct = META / 12 / _renda * 100;
  const cls = pct > 30 ? 'cx-alerta' : 'cx-ok';
  return `<div class="${cls}">${pct > 30 ? '⚠' : '✓'} Renda recorrente ≈ <b>${fmt(_renda)}</b>/mês (mediana dos últimos 6 meses).
    A caixinha pede em média <b>${fmt(META / 12)}</b>/mês (<b>${pct.toFixed(0)}%</b> da renda; mês mais pesado ${fmt(maxMes)}).
    ${pct > 30 ? `É bem acima da sobra de hoje — veja o <b>🧭 Estudo &amp; Plano</b>: vai precisar dos cortes nos ajustáveis
      e de 13º/extras como <b>depósito extra</b>, principalmente em Jan–Mar com a chegada do Matias.` : ''}</div>`;
}

function linhaSemana(s, valor) {
  return {
    ano_mes: s.am, ano: +s.am.slice(0, 4), mes: +s.am.slice(5, 7), origem: 'painel', data: s.ini,
    categoria: CAT, descricao: `${DESC} · Semana ${pad(s.n)} (${dm(s.ini)} a ${dm(s.fim)})`, responsavel: RESP,
    valor, pago: 'NÃO', forma_pgto: 'Pix', fonte_conta: CONTA, tipo_pgto: 'Pix', tipo_gasto: 'Fixo',
    observacao: `Guardar: depositar na caixinha do Nubank até sábado ${dataBR(s.fim)}`, ref: s.ref,
  };
}

// ─── Com o plano criado ───────────────────────────────────────────────────────
function desenharPainel(el, m) {
  const hoje = hojeLocal();
  const pct = Math.min(100, m.guardado / META * 100);
  const falta = r2(META - m.guardado);
  const pagas = m.semanas.filter(s => s.pago).length;
  const planejadoAteHoje = r2(m.semanas.filter(s => s.fim < hoje).reduce((a, s) => a + s.valor, 0));
  const ritmo = r2(m.guardado - planejadoAteHoje);
  const restantes = m.semanas.filter(s => !s.pago && s.r);
  const proxima = m.semanas.find(s => s.status === 'futura');
  const antes = hoje < SEMANAS[0].ini;

  const contaSemana = m.atual || (antes ? SEMANAS.map(s => m.semanas.find(x => x.n === s.n))[0] : null);
  el.innerHTML = `
    <div class="cx-topo">
      <div class="cx-prog">
        <div class="cx-prog-num"><b>${fmt(m.guardado)}</b><span>de ${fmt(META)}</span></div>
        <div class="cx-prog-bar"><i style="width:${pct}%"></i></div>
        <div class="cx-prog-sub">${pct.toFixed(1)}% · falta <b>${fmt(falta)}</b> · ${pagas} de ${SEMANAS.length} semanas pagas
          ${m.extrasPagos ? ` · extras ${fmt(m.extrasPagos)}` : ''}</div>
      </div>
      <div class="lanc-resumo" style="margin:0">
        <div class="lanc-chip ${ritmo >= 0 ? 'c-ok' : 'c-pend'}"><span>${ritmo >= 0 ? 'Adiantado' : 'Atrasado'} vs plano</span><b>${fmt(Math.abs(ritmo))}</b></div>
        <div class="lanc-chip ${m.atrasadas.length ? 'c-pend' : 'c-ok'}"><span>Contas atrasadas</span><b>${m.atrasadas.length}</b></div>
      </div>
    </div>

    ${contaSemana ? cardSemana(contaSemana, antes) : `<div class="cx-card"><p>${hoje > SEMANAS.at(-1).fim ? `${ANO} terminou. Guardado: <b>${fmt(m.guardado)}</b>.` : ''}</p></div>`}

    ${m.atrasadas.length ? `<div class="cx-card cx-atrasadas"><h3>⚠ Contas atrasadas</h3>
      ${m.atrasadas.map(s => `<div class="cf-row"><div class="cf-lado">Semana ${pad(s.n)} · ${dm(s.ini)} a ${dm(s.fim)} <b>${fmt(s.valor)}</b></div>
        <div class="cf-acoes"><button class="btn btn-sm btn-pri" data-sem="${s.n}">✓ Depositei</button></div></div>`).join('')}</div>` : ''}

    <div class="cx-card">
      <h3>As 52 contas de ${ANO} <small>toque numa semana para depositar ou ajustar</small></h3>
      <div class="cx-leg"><span class="st-paga">paga</span><span class="st-atual">esta semana</span><span class="st-atrasada">atrasada</span><span class="st-futura">a vencer</span></div>
      <div class="cx-grade">${Array.from({ length: 12 }, (_, i) => {
        const am = `${ANO}-${pad(i + 1)}`, ss = m.semanas.filter(s => s.am === am);
        const tot = ss.reduce((a, s) => a + s.valor, 0), pg = ss.filter(s => s.pago).reduce((a, s) => a + s.valor, 0);
        return `<div class="cx-linha"><div class="cx-lm"><b>${MES_CURTO[i]}</b><small>${fmt(pg)} / ${fmt(tot)}</small></div>
          <div class="cx-sems">${ss.map(s => `<button class="cx-sem st-${s.status}" data-sem="${s.n}" title="Semana ${s.n}: ${dataBR(s.ini)} a ${dataBR(s.fim)}">
            <span>S${pad(s.n)} · ${dm(s.ini)}</span><b>${fmt(s.valor)}</b></button>`).join('')}</div></div>`;
      }).join('')}</div>
      ${m.extras.length ? `<h3 style="margin-top:14px">Depósitos extras</h3>${m.extras.map(r => `<div class="cf-row"><div class="cf-lado">
        <small>${dataBR(r.data_pgto || r.data)}</small> ${esc(r.observacao || 'Extra')} <b>${fmt(r.valor)}</b></div>
        ${_admin ? `<div class="cf-acoes"><button class="btn btn-sm" data-extra-del="${r.id}">Excluir</button></div>` : ''}</div>`).join('')}` : ''}
    </div>

    <div class="cx-card">
      <h3>Ações</h3>
      <div class="lanc-acoes">
        <button class="btn" id="cxExtra">＋ Depósito extra (13º, bônus…)</button>
        <button class="btn" id="cxReeq" ${restantes.length ? '' : 'disabled'}>⚖ Reequilibrar semanas que faltam</button>
        <button class="btn" id="cxIcs">📅 Lembretes no calendário do celular</button>
        ${_admin ? `<button class="btn" id="cxRefazer">↺ Refazer plano (semanas não pagas)</button>` : ''}
      </div>
      <p class="lista-dica">🔔 <b>Lembretes:</b> todo <b>domingo</b> (dia de depositar) e no <b>sábado</b> (último dia) chega um aviso no celular
        dizendo se a conta da semana já foi paga. Além disso, o menu mostra uma bolinha vermelha em 🐷 quando há conta da semana
        pendente. O botão 📅 cria os mesmos lembretes no calendário do celular (Google/Apple), caso queira.</p>
      ${proxima ? `<p class="lista-dica">Próxima conta: Semana ${pad(proxima.n)} (${dataBR(proxima.ini)}) — ${fmt(proxima.valor)}.</p>` : ''}
    </div>`;

  el.querySelectorAll('[data-sem]').forEach(b => b.addEventListener('click', () => modalSemana(m.semanas.find(s => s.n === +b.dataset.sem))));
  el.querySelectorAll('[data-extra-del]').forEach(b => b.addEventListener('click', async () => {
    if (!await confirmar('Excluir este depósito extra?', { rotulo: 'Excluir', perigo: true })) return;
    const { error } = await sb.from('gastos').delete().eq('id', b.dataset.extraDel);
    if (error) return aviso(error.message, 'erro');
    aviso('Extra excluído'); render();
  }));
  el.querySelector('#cxExtra').addEventListener('click', modalExtra);
  el.querySelector('#cxReeq')?.addEventListener('click', () => reequilibrar(true));
  el.querySelector('#cxIcs').addEventListener('click', modalIcs);
  el.querySelector('#cxRefazer')?.addEventListener('click', () => modalRefazer(m));
}

function cardSemana(s, antes) {
  const cls = s.pago ? 'paga' : s.status;
  return `<div class="cx-card cx-semana st-${cls}">
    <div>
      <div class="cx-sem-tit">${antes ? `Começa no domingo ${dataBR(s.ini)}` : 'Conta desta semana'}</div>
      <div class="cx-sem-val">${fmt(s.valor)}</div>
      <div class="cx-sem-sub">Semana ${pad(s.n)} · domingo ${dm(s.ini)} a sábado ${dm(s.fim)} ·
        ${s.pago ? `✓ depositado em ${dataBR(s.r.data_pgto)}` : `vence <b>sábado ${dm(s.fim)}</b>`}</div>
    </div>
    ${s.r ? `<button class="btn ${s.pago ? '' : 'btn-pri'} cx-sem-btn" data-sem="${s.n}">${s.pago ? 'Ver / desfazer' : '✓ Depositei'}</button>` : ''}
  </div>`;
}

// ─── Depositar / ajustar uma semana ───────────────────────────────────────────
function modalSemana(s) {
  if (!s?.r) return;
  const hoje = hojeLocal();
  const dataPadrao = s.r.data_pgto || (hoje < s.ini ? s.ini : hoje);
  const m = abrirModal({
    titulo: `🐷 Semana ${pad(s.n)} · ${dm(s.ini)} a ${dm(s.fim)}`, largura: 480,
    corpo: `<form class="fgrid" onsubmit="return false">
      <label class="fcampo"><span>Valor (R$)</span><input type="text" inputmode="decimal" name="valor" value="${valorInput(s.valor)}"></label>
      <label class="fcampo"><span>Data do depósito</span><input type="date" name="data" value="${dataPadrao}"></label>
      <label class="fspan fcheck"><input type="checkbox" name="reeq" checked> Se o valor mudar, reequilibrar as semanas seguintes para fechar ${fmt(META)}</label>
      <p class="fspan lista-dica" style="margin:0">${s.pago ? `Depositado em ${dataBR(s.r.data_pgto)}.` : `Conta pendente — vence sábado ${dataBR(s.fim)}.`}
        Depósito pelo app do Nubank → Caixinhas.</p>
    </form>`,
    botoes: [
      { rotulo: 'Cancelar' },
      ...(s.pago ? [{ rotulo: 'Desfazer depósito', classe: 'btn-perigo', acao: async f => {
        const { error } = await sb.from('gastos').update({ pago: 'NÃO', data_pgto: null }).eq('id', s.r.id);
        if (error) throw error; f(); aviso('Depósito desfeito'); await render(); window.atualizarAlertaCaixinha?.();
      } }] : [{ rotulo: 'Só ajustar valor', acao: async f => { await salvar(false); f(); } }]),
      { rotulo: s.pago ? 'Salvar' : '✓ Depositei', classe: 'btn-pri', acao: async f => { await salvar(true); f(); } },
    ],
  });
  async function salvar(pagar) {
    const o = lerForm(m.querySelector('form'));
    const valor = parseValor(o.valor);
    if (!valor || valor <= 0) throw new Error('Informe o valor');
    const patch = { valor };
    if (pagar) { patch.pago = 'SIM'; patch.data_pgto = o.data || hoje; }
    const { error } = await sb.from('gastos').update(patch).eq('id', s.r.id);
    if (error) throw error;
    const mudou = Math.abs(valor - s.valor) >= 0.005;
    if (mudou && o.reeq) await reequilibrar(false, s.n);
    aviso(pagar ? `Depósito de ${fmt(valor)} registrado 🐷` : 'Valor ajustado');
    await render(); window.atualizarAlertaCaixinha?.();
  }
}

// Redistribui o que falta para a meta entre as semanas ainda não pagas que vêm
// depois de `depoisDe` (ou a partir desta semana). Atrasadas ficam como estão.
async function reequilibrar(perguntar, depoisDe = 0) {
  await carregar();
  const m = montar(), hoje = hojeLocal();
  const alvoSem = m.semanas.filter(s => s.r && !s.pago && s.n > depoisDe && s.fim >= hoje);
  const fixas = m.semanas.filter(s => s.r && !alvoSem.includes(s)).reduce((a, s) => a + s.valor, 0);
  const alvo = r2(META - m.extrasPagos - fixas);
  if (!alvoSem.length) { if (perguntar) aviso('Não há semanas futuras pendentes para reequilibrar', 'erro'); return; }
  if (alvo <= 0) { if (perguntar) aviso('A meta já está coberta — nada a reequilibrar'); return; }
  const novos = planoValores(alvoSem, alvo, 'fixo');
  if (perguntar && !await confirmar(`Dividir o que falta para ${fmt(META)} (${fmt(alvo)}) igualmente entre as <b>${alvoSem.length}</b> semanas pendentes:
      <b>${fmt(novos[0])}</b> por semana${novos.at(-1) !== novos[0] ? ` (última ${fmt(novos.at(-1))})` : ''}.`, { rotulo: 'Reequilibrar' })) return;
  for (let i = 0; i < alvoSem.length; i++) {
    if (Math.abs(alvoSem[i].valor - novos[i]) < 0.005) continue;
    const { error } = await sb.from('gastos').update({ valor: novos[i] }).eq('id', alvoSem[i].r.id);
    if (error) throw error;
  }
  if (perguntar) { aviso('Semanas reequilibradas'); await render(); }
}

function modalExtra() {
  const hoje = hojeLocal();
  const m = abrirModal({
    titulo: '＋ Depósito extra na caixinha', largura: 480,
    corpo: `<form class="fgrid" onsubmit="return false">
      <label class="fcampo"><span>Valor (R$)</span><input type="text" inputmode="decimal" name="valor" placeholder="0,00"></label>
      <label class="fcampo"><span>Data</span><input type="date" name="data" value="${hoje}"></label>
      <label class="fcampo fspan"><span>Origem</span><input type="text" name="obs" placeholder="Ex.: 13º, bônus, venda…"></label>
      <label class="fspan fcheck"><input type="checkbox" name="reeq" checked> Diminuir as semanas que faltam (mantendo a meta de ${fmt(META)})</label>
    </form>`,
    botoes: [{ rotulo: 'Cancelar' }, { rotulo: 'Registrar', classe: 'btn-pri', acao: async f => {
      const o = lerForm(m.querySelector('form'));
      const valor = parseValor(o.valor);
      if (!valor || valor <= 0) throw new Error('Informe o valor');
      const d = o.data || hoje, am = d.slice(0, 7);
      const { error } = await sb.from('gastos').insert({
        ano_mes: am, ano: +am.slice(0, 4), mes: +am.slice(5, 7), origem: 'painel', data: d, data_pgto: d, pago: 'SIM',
        categoria: CAT, descricao: `${DESC} · Depósito extra`, responsavel: RESP, valor, forma_pgto: 'Pix', fonte_conta: CONTA,
        tipo_pgto: 'Pix', tipo_gasto: 'Pontual', observacao: (o.obs || '').trim() || 'Depósito extra', ref: `${PREFIXO}:extra:${Date.now()}`,
      });
      if (error) throw error;
      if (o.reeq) await reequilibrar(false);
      f(); aviso(`Extra de ${fmt(valor)} guardado 🐷`); await render();
    } }],
  });
}

function modalRefazer(m) {
  const pend = m.semanas.filter(s => s.r && !s.pago);
  const alvo = r2(META - m.guardado);
  const sem = pend.map(s => ({ ...s }));
  abrirModal({
    titulo: '↺ Refazer plano', largura: 520,
    corpo: `<p class="confirma-txt">Recalcula as <b>${pend.length}</b> semanas ainda não pagas para somarem o que falta
      (<b>${fmt(alvo)}</b>). As semanas pagas e os extras não mudam.</p>
      <div class="cx-modos" style="margin-top:10px">
        <label class="cx-modo"><input type="radio" name="rmodo" value="fixo" checked><b>Valor fixo</b>
          <span>${pend.length ? fmt(planoValores(sem, Math.max(alvo, 0.01), 'fixo')[0]) : '—'} por semana</span></label>
      </div>`,
    botoes: [{ rotulo: 'Cancelar' }, { rotulo: 'Refazer', classe: 'btn-pri', acao: async f => {
      if (!pend.length || alvo <= 0) throw new Error('Nada a refazer');
      const novos = planoValores(sem, alvo, 'fixo');
      for (let i = 0; i < pend.length; i++) {
        const { error } = await sb.from('gastos').update({ valor: novos[i] }).eq('id', pend[i].r.id);
        if (error) throw error;
      }
      f(); aviso('Plano refeito'); await render();
    } }],
  });
}

// ─── Lembretes no calendário (.ics) ───────────────────────────────────────────
function modalIcs() {
  const m = abrirModal({
    titulo: '📅 Lembretes no calendário', largura: 500,
    corpo: `<p class="confirma-txt">Baixa um arquivo de calendário com um lembrete por semana. Abra no celular
      (ou importe no Google Agenda / Calendário do iPhone) e os avisos tocam sozinhos.</p>
      <form class="fgrid" onsubmit="return false" style="margin-top:10px">
        <label class="fcampo"><span>Domingo, às</span><input type="time" name="hDom" value="09:00"></label>
        <label class="fspan fcheck"><input type="checkbox" name="sab" checked> Também no sábado (último dia), às
          <input type="time" name="hSab" value="10:00" style="width:110px;margin-left:6px"></label>
        <label class="fspan fcheck"><input type="checkbox" name="soPend" checked> Só semanas ainda não pagas</label>
      </form>
      <p class="lista-dica" style="margin-top:8px">O valor vai no título do lembrete. Se você reequilibrar o plano, baixe de novo.</p>`,
    botoes: [{ rotulo: 'Cancelar' }, { rotulo: '⬇ Baixar .ics', classe: 'btn-pri', acao: async f => {
      const o = lerForm(m.querySelector('form'));
      await carregar();
      const ss = montar().semanas.filter(s => s.r && (!o.soPend || !s.pago) && s.fim >= hojeLocal());
      if (!ss.length) throw new Error('Nenhuma semana pendente');
      baixar(`caixinha-40k-${ANO}.ics`, gerarIcs(ss, o.hDom || '09:00', o.sab ? (o.hSab || '10:00') : null), 'text/calendar');
      f(); aviso(`${ss.length} semana(s) no calendário`);
    } }],
  });
}

// Horário de Brasília (UTC−3, sem horário de verão) → UTC, com minutos a somar
const utc = (d, hm, mais = 0) => { const [h, mi] = hm.split(':').map(Number);
  return new Date(Date.parse(d + 'T00:00:00Z') + ((h + 3) * 60 + mi + mais) * 6e4).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z'; };
const icsTxt = s => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
const brl = v => (+v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });   // sem a máscara 👁
export function gerarIcs(semanas, hDom, hSab) {
  const agora = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const ev = (uid, d, hm, tit, desc) => ['BEGIN:VEVENT', `UID:${uid}@osclauss`, `DTSTAMP:${agora}`, `DTSTART:${utc(d, hm)}`,
    `DTEND:${utc(d, hm, 15)}`, `SUMMARY:${icsTxt(tit)}`, `DESCRIPTION:${icsTxt(desc)}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsTxt(tit)}`, 'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT'];
  const linhas = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//OsClauss//Caixinha 40k//PT-BR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:Caixinha 40k'];
  semanas.forEach(s => {
    const desc = `Semana ${pad(s.n)} (${dm(s.ini)} a ${dm(s.fim)}): depositar ${brl(s.valor)} na caixinha do Nubank e marcar como pago no painel.`;
    linhas.push(...ev(`${s.ref}-dom`, s.ini, hDom, `🐷 Caixinha 40k: depositar ${brl(s.valor)} (S${pad(s.n)})`, desc));
    if (hSab) linhas.push(...ev(`${s.ref}-sab`, s.fim, hSab, `🐷 Último dia: caixinha ${brl(s.valor)} (S${pad(s.n)})`, desc + ' Hoje é o último dia da semana.'));
  });
  linhas.push('END:VCALENDAR');
  return linhas.join('\r\n') + '\r\n';
}
function baixar(nome, conteudo, tipo) {
  const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  const a = Object.assign(document.createElement('a'), { href: url, download: nome });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
