import { sb, selectTodos } from './supabase-client.js';
import { fmt, num } from './utils.js';
import { nomeMes, mesAtualCal, somaMes, esc, parseValor, valorInput, aviso, abrirModal, confirmar, ehAdmin, lerForm } from './ui.js';

// ─── Página 7 · Caixinha (guardar dinheiro) ───────────────────────────────────
// Uma meta por ano (tabela caixinha_metas, editável). A meta vira uma CONTA MENSAL
// de valor fixo: uma linha por mês em `gastos` (Fixo · Investimentos), com
// ref = "caixinha:<ano>:mMM" e data = dia do vencimento. Assim ela aparece em
// Lançamentos → Gastos, entra no saldo do mês e marcar "Pago" lá ou aqui é igual.
// Depósito extra (13º, bônus): ref = "caixinha:<ano>:extra:<id>", tipo Pontual.

const CAT = 'Investimentos', CONTA = 'Nu Ultravioleta (David)', RESP = 'David', DESC = 'Caixinha Nubank';
const SCRIPT_SQL = 'supabase/2026-12-22_caixinha_metas.sql';
const ANO_MIN = 2027;

const pad = n => String(n).padStart(2, '0');
const r2 = v => Math.round(v * 100) / 100;
const dataBR = s => s ? s.split('-').reverse().join('/') : '';
const dm = s => `${s.slice(8, 10)}/${s.slice(5, 7)}`;
const MES_CURTO = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
export const hojeLocal = () => { const t = new Date(); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; };
const prefixo = ano => `caixinha:${ano}`;
// Ano padrão: o atual; em dezembro já mostra o próximo (é quando se planeja)
const anoPadrao = () => { const h = hojeLocal(); const a = +h.slice(0, 4); return Math.max(ANO_MIN, +h.slice(5, 7) === 12 ? a + 1 : a); };

// Meses com conta no ano (do mês de início a dezembro)
export function mesesDoAno(ano, inicio = 1, dia = 15) {
  const out = [];
  for (let m = inicio; m <= 12; m++) {
    const am = `${ano}-${pad(m)}`;
    out.push({ m, am, venc: `${am}-${pad(dia)}`, ref: `${prefixo(ano)}:m${pad(m)}` });
  }
  return out;
}
// Divide um total em n parcelas iguais (centavos que sobram vão para a última)
export function dividir(total, n) {
  if (n <= 0) return [];
  const base = Math.floor(total / n * 100) / 100;
  const v = Array(n).fill(base);
  v[n - 1] = r2(total - base * (n - 1));
  return v;
}

// ─── Estado ───────────────────────────────────────────────────────────────────
let _ano = null;
let _metas = [];         // caixinha_metas (todas)
let _semTabela = false;  // script SQL ainda não rodado
let _rows = [];          // linhas de gastos da caixinha do ano
let _admin = false;
let _renda = 0;

async function carregar(ano) {
  const [mt, rows] = await Promise.all([
    sb.from('caixinha_metas').select('*').order('ano'),
    selectTodos(() => sb.from('gastos').select('*').like('ref', `${prefixo(ano)}:%`).order('data').order('id')),
  ]);
  _semTabela = !!mt.error;
  _metas = mt.data || [];
  _rows = rows;
}
const metaDo = ano => _metas.find(x => x.ano === ano) || null;

function montar(ano, hoje = hojeLocal()) {
  const cfg = metaDo(ano);
  const porRef = Object.fromEntries(_rows.map(r => [r.ref, r]));
  const meses = Array.from({ length: 12 }, (_, i) => {
    const am = `${ano}-${pad(i + 1)}`, ref = `${prefixo(ano)}:m${pad(i + 1)}`, r = porRef[ref] || null;
    const venc = r?.data || `${am}-${pad(cfg?.dia_vencimento || 15)}`;
    const pago = r?.pago === 'SIM';
    const status = !r ? 'sem' : pago ? 'paga' : hoje > venc ? 'atrasada' : hoje.slice(0, 7) === am ? 'atual' : 'futura';
    return { m: i + 1, am, ref, r, venc, pago, status, valor: num(r?.valor) };
  });
  const extras = _rows.filter(r => r.ref?.startsWith(`${prefixo(ano)}:extra`));
  const extrasPagos = r2(extras.filter(r => r.pago === 'SIM').reduce((a, r) => a + num(r.valor), 0));
  const guardado = r2(meses.filter(x => x.pago).reduce((a, x) => a + x.valor, 0) + extrasPagos);
  const comConta = meses.filter(x => x.r);
  return { cfg, meses, comConta, extras, extrasPagos, guardado,
    atual: meses.find(x => x.am === hoje.slice(0, 7) && x.r) || null,
    atrasadas: meses.filter(x => x.status === 'atrasada'), temPlano: comConta.length > 0 };
}

// Menu: bolinha vermelha quando a conta deste mês (ou alguma atrasada) está pendente
export async function pendencias() {
  try {
    const hoje = hojeLocal(), ano = +hoje.slice(0, 4);
    const rows = await selectTodos(() => sb.from('gastos').select('ref, data, pago').like('ref', `${prefixo(ano)}:m%`).order('id'));
    return rows.filter(r => r.pago !== 'SIM' && (r.data < hoje || r.data.slice(0, 7) === hoje.slice(0, 7))).length;
  } catch { return 0; }
}

// ─── Render ───────────────────────────────────────────────────────────────────
export async function render() {
  const el = document.getElementById('p7');
  el.innerHTML = `<div style="padding:40px;text-align:center"><div class="spinner"></div></div>`;
  if (_ano == null) _ano = anoPadrao();
  const atual = mesAtualCal();
  const mesesRenda = []; for (let i = 6; i >= 1; i--) mesesRenda.push(somaMes(atual, -i));
  const [admin, , sal] = await Promise.all([
    ehAdmin(), carregar(_ano),
    selectTodos(() => sb.from('salarios').select('ano_mes, tipo_provento, valor_bruto, valor_liquido').in('ano_mes', mesesRenda).order('id')),
  ]);
  _admin = admin;
  const porMes = mesesRenda.map(m => sal.filter(r => r.ano_mes === m && ['Salário', 'Plantão'].includes(r.tipo_provento))
    .reduce((a, r) => a + num(r.valor_liquido ?? r.valor_bruto), 0)).filter(v => v > 0).sort((a, b) => a - b);
  _renda = porMes.length ? (porMes.length % 2 ? porMes[(porMes.length - 1) / 2] : (porMes[porMes.length / 2 - 1] + porMes[porMes.length / 2]) / 2) : 0;

  const m = montar(_ano);
  const anoMax = Math.max(anoPadrao() + 1, ...(_metas.map(x => x.ano)));
  el.innerHTML = `<div class="sec cx">
    <div class="lanc-top">
      <div>
        <div class="sec-title" style="margin-bottom:6px">🐷 Caixinha · guardar dinheiro</div>
        <div class="mes-nav">
          <button class="mes-btn" id="cxAnoAnt" ${_ano <= ANO_MIN ? 'disabled' : ''} aria-label="Ano anterior">‹</button>
          <span class="mes-lbl">${_ano}</span>
          <button class="mes-btn" id="cxAnoProx" ${_ano >= anoMax ? 'disabled' : ''} aria-label="Próximo ano">›</button>
        </div>
      </div>
    </div>
    <p class="lista-dica">Uma <b>meta por ano</b>, dividida em uma <b>conta mensal de valor fixo</b> para depositar na caixinha do Nubank.
      A conta aparece em Lançamentos → Gastos, entra no saldo do mês e não é para resgatar.</p>
    ${_semTabela ? `<div class="cx-alerta">⚠ Falta rodar o script <b>${SCRIPT_SQL}</b> no Supabase (SQL Editor) para salvar as metas.</div>` : ''}
    <div id="cxCorpo"></div>
  </div>`;
  el.querySelector('#cxAnoAnt').addEventListener('click', () => { _ano--; render(); });
  el.querySelector('#cxAnoProx').addEventListener('click', () => { _ano++; render(); });
  const corpo = el.querySelector('#cxCorpo');
  if (!m.temPlano) desenharSetup(corpo, m); else desenharPainel(corpo, m);
}

function pctRenda(mensal) {
  if (!_renda) return '';
  const p = mensal / _renda * 100;
  return `<div class="${p > 15 ? 'cx-alerta' : 'cx-ok'}">${p > 15 ? '⚠' : '✓'} ${fmt(mensal)}/mês = <b>${p.toFixed(1)}%</b> da renda recorrente
    (≈ ${fmt(_renda)}/mês, mediana dos últimos 6 meses).
    ${p > 15 ? 'Confira no 🧭 Estudo &amp; Plano se cabe na sobra do mês — é melhor uma conta menor que você paga todo mês do que uma maior que atrasa.' : 'Confira no 🧭 Estudo &amp; Plano se cabe na sobra do mês.'}</div>`;
}

// ─── Antes do plano: definir a meta do ano ────────────────────────────────────
function desenharSetup(el, m) {
  const hoje = hojeLocal();
  const cfg = m.cfg || {};
  const inicioMin = +hoje.slice(0, 4) === _ano ? +hoje.slice(5, 7) : 1;
  const estado = { meta: cfg.meta ?? '', dia: cfg.dia_vencimento ?? 15, inicio: Math.max(cfg.mes_inicio ?? 1, inicioMin) };
  el.innerHTML = `
    <div class="cx-card">
      <h3>Meta de ${_ano}</h3>
      <form class="fgrid" id="cxForm" onsubmit="return false">
        <label class="fcampo"><span>Quanto guardar no ano (R$)</span><input type="text" inputmode="decimal" name="meta" value="${valorInput(estado.meta)}" placeholder="Ex.: 12.000,00"></label>
        <label class="fcampo"><span>…ou valor por mês (R$)</span><input type="text" inputmode="decimal" name="mensal" placeholder="Ex.: 1.000,00"></label>
        <label class="fcampo"><span>Dia da conta no mês</span><input type="number" name="dia" min="1" max="28" value="${estado.dia}"></label>
        <label class="fcampo"><span>Começar em</span><select name="inicio">${Array.from({ length: 12 }, (_, i) => i + 1).filter(x => x >= inicioMin)
          .map(x => `<option value="${x}" ${x === estado.inicio ? 'selected' : ''}>${nomeMes(`${_ano}-${pad(x)}`)}</option>`).join('')}</select></label>
      </form>
      <div id="cxPrev" style="margin-top:12px"></div>
      <div class="lanc-acoes" style="margin-top:12px"><button class="btn btn-pri" id="cxCriar" disabled>✓ Criar as contas de ${_ano}</button></div>
    </div>`;
  const form = el.querySelector('#cxForm');
  const calc = () => {
    const o = lerForm(form);
    const n = 13 - (+o.inicio || 1);
    let meta = parseValor(o.meta);
    return { meta, n, dia: Math.min(28, Math.max(1, parseInt(o.dia) || 15)), inicio: +o.inicio || 1 };
  };
  const prev = () => {
    const c = calc();
    const ok = c.meta > 0;
    el.querySelector('#cxCriar').disabled = !ok || _semTabela;
    if (!ok) { el.querySelector('#cxPrev').innerHTML = '<p class="lista-dica">Informe a meta do ano ou o valor por mês.</p>'; return; }
    const v = dividir(c.meta, c.n);
    el.querySelector('#cxPrev').innerHTML = `
      <div class="lanc-resumo">
        <div class="lanc-chip"><span>Conta mensal</span><b>${fmt(v[0])}</b>${v.at(-1) !== v[0] ? `<small>dez: ${fmt(v.at(-1))}</small>` : ''}</div>
        <div class="lanc-chip"><span>Contas</span><b>${c.n}</b><small>${MES_CURTO[c.inicio - 1]} a Dez · todo dia ${c.dia}</small></div>
        <div class="lanc-chip c-ok"><span>Total no fim do ano</span><b>${fmt(c.meta)}</b></div>
      </div>${pctRenda(v[0])}`;
  };
  // meta ↔ mensal ficam ligados
  form.querySelector('[name="mensal"]').addEventListener('input', e => {
    const v = parseValor(e.target.value), c = calc();
    form.querySelector('[name="meta"]').value = v > 0 ? valorInput(r2(v * c.n)) : '';
    prev();
  });
  form.querySelector('[name="meta"]').addEventListener('input', () => { form.querySelector('[name="mensal"]').value = ''; prev(); });
  form.addEventListener('change', e => {
    if (e.target.name === 'inicio') { const mv = parseValor(form.querySelector('[name="mensal"]').value); if (mv > 0) form.querySelector('[name="meta"]').value = valorInput(r2(mv * calc().n)); }
    prev();
  });
  prev();
  el.querySelector('#cxCriar').addEventListener('click', async () => {
    const c = calc();
    const v = dividir(c.meta, c.n);
    if (!await confirmar(`Criar <b>${c.n}</b> contas mensais de <b>${fmt(v[0])}</b> (Fixo · ${CAT}) em Lançamentos → Gastos,
        de ${nomeMes(`${_ano}-${pad(c.inicio)}`)} a Dezembro ${_ano}, vencendo todo dia ${c.dia}, somando <b>${fmt(c.meta)}</b>?`, { rotulo: 'Criar contas' })) return;
    const { error: e1 } = await sb.from('caixinha_metas').upsert({ ano: _ano, meta: c.meta, dia_vencimento: c.dia, mes_inicio: c.inicio,
      atualizado_em: new Date().toISOString() }, { onConflict: 'ano' });
    if (e1) return aviso(e1.message, 'erro');
    const linhas = mesesDoAno(_ano, c.inicio, c.dia).map((x, i) => linhaMes(x, v[i]));
    const { error } = await sb.from('gastos').insert(linhas);
    if (error) return aviso(error.message, 'erro');
    aviso(`${linhas.length} contas criadas 🐷`); await render(); window.atualizarAlertaCaixinha?.();
  });
}

function linhaMes(x, valor) {
  return {
    ano_mes: x.am, ano: +x.am.slice(0, 4), mes: x.m, origem: 'painel', data: x.venc,
    categoria: CAT, descricao: `${DESC} · ${nomeMes(x.am)}`, responsavel: RESP,
    valor, pago: 'NÃO', forma_pgto: 'Pix', fonte_conta: CONTA, tipo_pgto: 'Pix', tipo_gasto: 'Fixo',
    observacao: `Guardar: depositar na caixinha do Nubank até ${dataBR(x.venc)}`, ref: x.ref,
  };
}

// ─── Com o plano criado ───────────────────────────────────────────────────────
function desenharPainel(el, m) {
  const hoje = hojeLocal();
  const meta = num(m.cfg?.meta) || r2(m.comConta.reduce((a, x) => a + x.valor, 0));
  const pct = Math.min(100, m.guardado / meta * 100);
  const falta = r2(Math.max(0, meta - m.guardado));
  const pagas = m.comConta.filter(x => x.pago).length;
  const previsto = r2(m.comConta.filter(x => x.venc < hoje).reduce((a, x) => a + x.valor, 0));
  const ritmo = r2(m.guardado - previsto);
  const mensal = (m.comConta.find(x => !x.pago && x.venc >= hoje) || m.comConta.find(x => !x.pago) || m.comConta.at(-1)).valor;
  const proxima = m.comConta.find(x => !x.pago && x.status === 'futura');
  const conta = m.atual || (hoje < m.comConta[0].venc.slice(0, 7) + '-01' ? m.comConta[0] : null);

  el.innerHTML = `
    <div class="cx-topo">
      <div class="cx-prog">
        <div class="cx-prog-num"><b>${fmt(m.guardado)}</b><span>de ${fmt(meta)} em ${_ano}</span></div>
        <div class="cx-prog-bar"><i style="width:${pct}%"></i></div>
        <div class="cx-prog-sub">${pct.toFixed(1)}% · falta <b>${fmt(falta)}</b> · ${pagas} de ${m.comConta.length} contas pagas
          ${m.extrasPagos ? ` · extras ${fmt(m.extrasPagos)}` : ''}</div>
      </div>
      <div class="lanc-resumo" style="margin:0">
        <div class="lanc-chip"><span>Conta mensal</span><b>${fmt(mensal)}</b><small>todo dia ${m.cfg?.dia_vencimento ?? +m.comConta[0].venc.slice(8)}</small></div>
        <div class="lanc-chip ${ritmo >= 0 ? 'c-ok' : 'c-pend'}"><span>${ritmo >= 0 ? 'Em dia / adiantado' : 'Atrasado'}</span><b>${fmt(Math.abs(ritmo))}</b></div>
        <div class="lanc-chip ${m.atrasadas.length ? 'c-pend' : 'c-ok'}"><span>Contas atrasadas</span><b>${m.atrasadas.length}</b></div>
      </div>
    </div>

    ${conta ? cardConta(conta, hoje) : hoje > `${_ano}-12-31` ? `<div class="cx-card"><p>${_ano} terminou: guardado <b>${fmt(m.guardado)}</b> de ${fmt(meta)}.</p></div>` : ''}

    ${m.atrasadas.filter(x => x !== conta).length ? `<div class="cx-card cx-atrasadas"><h3>⚠ Contas atrasadas</h3>
      ${m.atrasadas.filter(x => x !== conta).map(x => `<div class="cf-row"><div class="cf-lado">${nomeMes(x.am)} · venceu ${dataBR(x.venc)} <b>${fmt(x.valor)}</b></div>
        <div class="cf-acoes"><button class="btn btn-sm btn-pri" data-mes="${x.m}">✓ Depositei</button></div></div>`).join('')}</div>` : ''}

    <div class="cx-card">
      <h3>As contas de ${_ano} <small>toque num mês para depositar ou ajustar</small></h3>
      <div class="cx-leg"><span class="st-paga">paga</span><span class="st-atual">este mês</span><span class="st-atrasada">atrasada</span><span class="st-futura">a vencer</span></div>
      <div class="cx-meses12">${m.meses.map(x => x.r ? `<button class="cx-sem st-${x.status}" data-mes="${x.m}" title="${nomeMes(x.am)} · vence ${dataBR(x.venc)}">
          <span>${MES_CURTO[x.m - 1]} · dia ${x.venc.slice(8)}</span><b>${fmt(x.valor)}</b>
          <small>${x.pago ? `✓ ${dataBR(x.r.data_pgto)}` : x.status === 'atrasada' ? 'atrasada' : 'pendente'}</small></button>`
        : `<div class="cx-sem st-sem"><span>${MES_CURTO[x.m - 1]}</span><b>—</b><small>sem conta</small></div>`).join('')}</div>
      ${m.extras.length ? `<h3 style="margin-top:14px">Depósitos extras</h3>${m.extras.map(r => `<div class="cf-row"><div class="cf-lado">
        <small>${dataBR(r.data_pgto || r.data)}</small> ${esc(r.observacao || 'Extra')} <b>${fmt(r.valor)}</b></div>
        ${_admin ? `<div class="cf-acoes"><button class="btn btn-sm" data-extra-del="${r.id}">Excluir</button></div>` : ''}</div>`).join('')}` : ''}
    </div>

    <div class="cx-card">
      <h3>Ações</h3>
      <div class="lanc-acoes">
        <button class="btn" id="cxMeta">✎ Alterar meta de ${_ano}</button>
        <button class="btn" id="cxExtra">＋ Depósito extra (13º, bônus…)</button>
        <button class="btn" id="cxIcs">📅 Lembretes no calendário do celular</button>
        ${_admin ? `<button class="btn btn-perigo" id="cxApagar">🗑 Apagar contas pendentes de ${_ano}</button>` : ''}
      </div>
      <p class="lista-dica">🔔 <b>Lembretes:</b> no dia 1º de cada mês, 2 dias antes e no dia da conta chega um aviso no celular
        (e de novo enquanto estiver atrasada). O menu mostra uma bolinha vermelha em 🐷 enquanto a conta do mês estiver pendente.
        ${proxima ? `<br>Próxima conta: ${nomeMes(proxima.am)} — ${fmt(proxima.valor)} (vence ${dataBR(proxima.venc)}).` : ''}</p>
      ${pctRenda(mensal)}
    </div>`;

  el.querySelectorAll('[data-mes]').forEach(b => b.addEventListener('click', () => modalMes(m.meses.find(x => x.m === +b.dataset.mes), m)));
  el.querySelectorAll('[data-extra-del]').forEach(b => b.addEventListener('click', async () => {
    if (!await confirmar('Excluir este depósito extra?', { rotulo: 'Excluir', perigo: true })) return;
    const { error } = await sb.from('gastos').delete().eq('id', b.dataset.extraDel);
    if (error) return aviso(error.message, 'erro');
    aviso('Extra excluído'); render();
  }));
  el.querySelector('#cxMeta').addEventListener('click', () => modalMeta(m));
  el.querySelector('#cxExtra').addEventListener('click', () => modalExtra());
  el.querySelector('#cxIcs').addEventListener('click', () => modalIcs(m));
  el.querySelector('#cxApagar')?.addEventListener('click', async () => {
    const pend = m.comConta.filter(x => !x.pago);
    if (!pend.length) return aviso('Não há contas pendentes', 'erro');
    if (!await confirmar(`Apagar as <b>${pend.length}</b> contas pendentes de ${_ano}? As já pagas e os extras ficam.`, { rotulo: 'Apagar', perigo: true })) return;
    const { error } = await sb.from('gastos').delete().in('id', pend.map(x => x.r.id));
    if (error) return aviso(error.message, 'erro');
    aviso('Contas pendentes apagadas'); await render(); window.atualizarAlertaCaixinha?.();
  });
}

function cardConta(x, hoje) {
  const antes = hoje < `${x.am}-01`;
  const cls = x.pago ? 'paga' : x.status;
  return `<div class="cx-card cx-semana st-${cls}">
    <div>
      <div class="cx-sem-tit">${antes ? `Primeira conta · ${nomeMes(x.am)}` : `Conta de ${nomeMes(x.am)}`}</div>
      <div class="cx-sem-val">${fmt(x.valor)}</div>
      <div class="cx-sem-sub">${x.pago ? `✓ depositado em ${dataBR(x.r.data_pgto)}`
        : x.status === 'atrasada' ? `<b>atrasada</b> — venceu ${dataBR(x.venc)}` : `vence <b>${dataBR(x.venc)}</b>`} · caixinha do Nubank</div>
    </div>
    <button class="btn ${x.pago ? '' : 'btn-pri'} cx-sem-btn" data-mes="${x.m}">${x.pago ? 'Ver / desfazer' : '✓ Depositei'}</button>
  </div>`;
}

// Redistribui o que falta para a meta entre as contas pendentes que ainda não
// venceram (depois do mês `depoisDe`). Atrasadas ficam como estão.
async function recalcular(meta, depoisDe = 0) {
  await carregar(_ano);
  const m = montar(_ano), hoje = hojeLocal();
  const alvoM = m.comConta.filter(x => !x.pago && x.m > depoisDe && x.venc >= hoje);
  const fixas = m.comConta.filter(x => !alvoM.includes(x)).reduce((a, x) => a + x.valor, 0);
  const alvo = r2(meta - m.extrasPagos - fixas);
  if (!alvoM.length) return { n: 0 };
  const novos = dividir(Math.max(0, alvo), alvoM.length);
  for (let i = 0; i < alvoM.length; i++) {
    if (Math.abs(alvoM[i].valor - novos[i]) < 0.005) continue;
    const { error } = await sb.from('gastos').update({ valor: novos[i] }).eq('id', alvoM[i].r.id);
    if (error) throw error;
  }
  return { n: alvoM.length, valor: novos[0] };
}

function modalMes(x, m) {
  if (!x?.r) return;
  const hoje = hojeLocal();
  const meta = num(m.cfg?.meta);
  const md = abrirModal({
    titulo: `🐷 Caixinha · ${nomeMes(x.am)}`, largura: 480,
    corpo: `<form class="fgrid" onsubmit="return false">
      <label class="fcampo"><span>Valor (R$)</span><input type="text" inputmode="decimal" name="valor" value="${valorInput(x.valor)}"></label>
      <label class="fcampo"><span>Data do depósito</span><input type="date" name="data" value="${x.r.data_pgto || hoje}"></label>
      ${meta ? `<label class="fspan fcheck"><input type="checkbox" name="reeq" checked> Se o valor mudar, ajustar os próximos meses para fechar ${fmt(meta)}</label>` : ''}
      <p class="fspan lista-dica" style="margin:0">${x.pago ? `Depositado em ${dataBR(x.r.data_pgto)}.` : `Conta pendente — vence ${dataBR(x.venc)}.`}
        Depósito pelo app do Nubank → Caixinhas.</p>
    </form>`,
    botoes: [
      { rotulo: 'Cancelar' },
      ...(x.pago ? [{ rotulo: 'Desfazer depósito', classe: 'btn-perigo', acao: async f => {
        const { error } = await sb.from('gastos').update({ pago: 'NÃO', data_pgto: null }).eq('id', x.r.id);
        if (error) throw error; f(); aviso('Depósito desfeito'); await render(); window.atualizarAlertaCaixinha?.();
      } }] : [{ rotulo: 'Só ajustar valor', acao: async f => { await salvar(false); f(); } }]),
      { rotulo: x.pago ? 'Salvar' : '✓ Depositei', classe: 'btn-pri', acao: async f => { await salvar(true); f(); } },
    ],
  });
  async function salvar(pagar) {
    const o = lerForm(md.querySelector('form'));
    const valor = parseValor(o.valor);
    if (!valor || valor <= 0) throw new Error('Informe o valor');
    const patch = { valor };
    if (pagar) { patch.pago = 'SIM'; patch.data_pgto = o.data || hoje; }
    const { error } = await sb.from('gastos').update(patch).eq('id', x.r.id);
    if (error) throw error;
    if (meta && o.reeq && Math.abs(valor - x.valor) >= 0.005) await recalcular(meta, x.m);
    aviso(pagar ? `Depósito de ${fmt(valor)} registrado 🐷` : 'Valor ajustado');
    await render(); window.atualizarAlertaCaixinha?.();
  }
}

function modalMeta(m) {
  if (_semTabela) return aviso(`Falta rodar o script ${SCRIPT_SQL} no Supabase`, 'erro');
  const hoje = hojeLocal();
  const metaAtual = num(m.cfg?.meta) || r2(m.comConta.reduce((a, x) => a + x.valor, 0));
  const diaAtual = m.cfg?.dia_vencimento ?? +m.comConta[0].venc.slice(8);
  const md = abrirModal({
    titulo: `✎ Meta de ${_ano}`, largura: 500,
    corpo: `<form class="fgrid" onsubmit="return false">
      <label class="fcampo"><span>Meta do ano (R$)</span><input type="text" inputmode="decimal" name="meta" value="${valorInput(metaAtual)}"></label>
      <label class="fcampo"><span>Dia da conta no mês</span><input type="number" name="dia" min="1" max="28" value="${diaAtual}"></label>
      <div class="fspan fprev" id="cxMetaPrev"></div>
    </form>`,
    botoes: [{ rotulo: 'Cancelar' }, { rotulo: 'Salvar', classe: 'btn-pri', acao: async f => {
      const o = lerForm(md.querySelector('form'));
      const meta = parseValor(o.meta), dia = Math.min(28, Math.max(1, parseInt(o.dia) || diaAtual));
      if (!meta || meta <= 0) throw new Error('Informe a meta');
      const { error } = await sb.from('caixinha_metas').upsert({ ano: _ano, meta, dia_vencimento: dia,
        mes_inicio: m.cfg?.mes_inicio ?? m.comConta[0].m, atualizado_em: new Date().toISOString() }, { onConflict: 'ano' });
      if (error) throw error;
      if (dia !== diaAtual) {        // muda o vencimento das contas pendentes
        for (const x of m.comConta.filter(x => !x.pago)) {
          const venc = `${x.am}-${pad(dia)}`;
          const { error: e2 } = await sb.from('gastos').update({ data: venc, observacao: `Guardar: depositar na caixinha do Nubank até ${dataBR(venc)}` }).eq('id', x.r.id);
          if (e2) throw e2;
        }
      }
      const r = await recalcular(meta);
      f(); aviso(r.n ? `Meta salva: ${r.n} conta(s) de ${fmt(r.valor)}` : 'Meta salva'); await render(); window.atualizarAlertaCaixinha?.();
    } }],
  });
  const prev = () => {
    const o = lerForm(md.querySelector('form'));
    const meta = parseValor(o.meta) || 0;
    const pend = m.comConta.filter(x => !x.pago && x.venc >= hoje);
    const fixas = m.comConta.filter(x => !pend.includes(x)).reduce((a, x) => a + x.valor, 0);
    const resto = r2(meta - m.extrasPagos - fixas);
    md.querySelector('#cxMetaPrev').innerHTML = !pend.length ? 'Não há contas futuras pendentes para ajustar.'
      : resto <= 0 ? `Com essa meta, o que já foi pago/atrasado já cobre: as ${pend.length} contas futuras ficam em R$ 0,00.`
      : `As <b>${pend.length}</b> contas que ainda vão vencer passam a <b>${fmt(dividir(resto, pend.length)[0])}</b> por mês
        (já guardado ${fmt(m.guardado)}${m.atrasadas.length ? `, atrasadas ${fmt(m.atrasadas.reduce((a, x) => a + x.valor, 0))}` : ''}).`;
  };
  md.querySelector('form').addEventListener('input', prev);
  prev();
}

function modalExtra() {
  const hoje = hojeLocal();
  const meta = num(metaDo(_ano)?.meta);
  const md = abrirModal({
    titulo: '＋ Depósito extra na caixinha', largura: 480,
    corpo: `<form class="fgrid" onsubmit="return false">
      <label class="fcampo"><span>Valor (R$)</span><input type="text" inputmode="decimal" name="valor" placeholder="0,00"></label>
      <label class="fcampo"><span>Data</span><input type="date" name="data" value="${hoje.startsWith(String(_ano)) ? hoje : `${_ano}-01-01`}"></label>
      <label class="fcampo fspan"><span>Origem</span><input type="text" name="obs" placeholder="Ex.: 13º, bônus, venda…"></label>
      ${meta ? `<label class="fspan fcheck"><input type="checkbox" name="reeq"> Diminuir as contas dos próximos meses (mantendo a meta de ${fmt(meta)})</label>
      <p class="fspan lista-dica" style="margin:0">Deixe desmarcado para o extra ficar <b>a mais</b> que a meta.</p>` : ''}
    </form>`,
    botoes: [{ rotulo: 'Cancelar' }, { rotulo: 'Registrar', classe: 'btn-pri', acao: async f => {
      const o = lerForm(md.querySelector('form'));
      const valor = parseValor(o.valor);
      if (!valor || valor <= 0) throw new Error('Informe o valor');
      const d = o.data || hoje, am = d.slice(0, 7);
      const { error } = await sb.from('gastos').insert({
        ano_mes: am, ano: +am.slice(0, 4), mes: +am.slice(5, 7), origem: 'painel', data: d, data_pgto: d, pago: 'SIM',
        categoria: CAT, descricao: `${DESC} · Depósito extra`, responsavel: RESP, valor, forma_pgto: 'Pix', fonte_conta: CONTA,
        tipo_pgto: 'Pix', tipo_gasto: 'Pontual', observacao: (o.obs || '').trim() || 'Depósito extra', ref: `${prefixo(_ano)}:extra:${Date.now()}`,
      });
      if (error) throw error;
      if (meta && o.reeq) await recalcular(meta);
      f(); aviso(`Extra de ${fmt(valor)} guardado 🐷`); await render();
    } }],
  });
}

// ─── Lembretes no calendário (.ics) ───────────────────────────────────────────
function modalIcs(m) {
  const md = abrirModal({
    titulo: '📅 Lembretes no calendário', largura: 500,
    corpo: `<p class="confirma-txt">Baixa um arquivo de calendário com as contas pendentes de ${_ano}. Abra no celular
      (ou importe no Google Agenda / Calendário do iPhone) e os avisos tocam sozinhos.</p>
      <form class="fgrid" onsubmit="return false" style="margin-top:10px">
        <label class="fcampo"><span>Horário</span><input type="time" name="hora" value="09:00"></label>
        <label class="fspan fcheck"><input type="checkbox" name="antes" checked> Também 2 dias antes do vencimento</label>
      </form>
      <p class="lista-dica" style="margin-top:8px">O valor vai no título. Se mudar a meta, baixe de novo.</p>`,
    botoes: [{ rotulo: 'Cancelar' }, { rotulo: '⬇ Baixar .ics', classe: 'btn-pri', acao: async f => {
      const o = lerForm(md.querySelector('form'));
      const lista = m.comConta.filter(x => !x.pago && x.venc >= hojeLocal());
      if (!lista.length) throw new Error('Nenhuma conta pendente a vencer');
      baixar(`caixinha-${_ano}.ics`, gerarIcs(lista, o.hora || '09:00', !!o.antes), 'text/calendar');
      f(); aviso(`${lista.length} conta(s) no calendário`);
    } }],
  });
}

// Horário de Brasília (UTC−3, sem horário de verão) → UTC
const utc = (d, hm, mais = 0) => { const [h, mi] = hm.split(':').map(Number);
  return new Date(Date.parse(d + 'T00:00:00Z') + ((h + 3) * 60 + mi + mais) * 6e4).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z'; };
const icsTxt = s => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
const brl = v => (+v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });   // sem a máscara 👁
const menosDias = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') - n * 864e5).toISOString().slice(0, 10);
export function gerarIcs(lista, hora, antes) {
  const agora = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const ev = (uid, d, tit, desc) => ['BEGIN:VEVENT', `UID:${uid}@osclauss`, `DTSTAMP:${agora}`, `DTSTART:${utc(d, hora)}`,
    `DTEND:${utc(d, hora, 15)}`, `SUMMARY:${icsTxt(tit)}`, `DESCRIPTION:${icsTxt(desc)}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsTxt(tit)}`, 'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT'];
  const linhas = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//OsClauss//Caixinha//PT-BR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Caixinha'];
  lista.forEach(x => {
    const desc = `${nomeMes(x.am)}: depositar ${brl(x.valor)} na caixinha do Nubank (vence ${dataBR(x.venc)}) e marcar como pago no painel.`;
    if (antes) linhas.push(...ev(`${x.ref}-antes`, menosDias(x.venc, 2), `🐷 Caixinha: ${brl(x.valor)} vence em 2 dias`, desc));
    linhas.push(...ev(`${x.ref}-venc`, x.venc, `🐷 Caixinha: depositar ${brl(x.valor)} hoje`, desc));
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
