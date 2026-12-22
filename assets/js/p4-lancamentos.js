import { sb, selectTodos } from './supabase-client.js';
import { fmt, num } from './utils.js';
import {
  CORTE_PAINEL, nomeMes, somaMes, getMesLanc, setMesLanc, podeEditarMes, seletorMesHTML, ligarSeletorMes,
  esc, parseValor, valorInput, aviso, abrirModal, confirmar, ehAdmin,
  carregarListas, opcoes, TIPOS_LISTA, selectLista, ligarSelectsLista, lerForm, baixarBackup, novaOpcao, carregarXLSX,
} from './ui.js';

// ─── Página 4 · Lançamentos ───────────────────────────────────────────────────
// Substitui a digitação na planilha a partir de CORTE_PAINEL (Dez/2026).
// Abas: Gastos (conta) · Cartões · Salários · Listas.

let _aba = 'gastos';
let _admin = false;
let _dados = { gastos: [], cartoes: [], salarios: [] };
let _filtroCartao = null;
let _tipoLista = 'categoria';
let _busca = { texto: '', todos: false };   // busca por descrição ou valor
let _cacheTodos = {};                        // tabela → linhas de todos os meses (carregado sob demanda)
let _cfgCart = {};                           // cartão → { dia_virada, dia_vencimento } (tabela cartoes_config)
let _cfgOk = true;                           // false = tabela ainda não criada (script SQL não rodado)
let _conf = null;                            // conferência de fatura em andamento { cartao, am, arquivo, linhas }

const hoje = () => new Date().toISOString().slice(0, 10);
const dataBR = d => d ? d.split('-').reverse().join('/') : '';
const base = am => ({ ano_mes: am, ano: +am.slice(0, 4), mes: +am.slice(5, 7), origem: 'painel' });
const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));

const SCRIPT_SQL = 'supabase/2026-12-10_conferencia_fatura.sql';

// ─── Virada / vencimento de cada cartão ───────────────────────────────────────
// dia_virada: compras A PARTIR deste dia vão para a fatura seguinte (Nubank = 10:
// a fatura vai de 10/11 a 09/12). dia_vencimento: se for menor ou igual à virada,
// a fatura vence no mês seguinte ao fechamento (ex.: fecha 25, vence 03).
async function carregarCfgCartoes() {
  const { data, error } = await sb.from('cartoes_config').select('*');
  _cfgOk = !error;
  _cfgCart = {};
  (data || []).forEach(r => { _cfgCart[r.cartao] = r; });
}
function faturaSugerida(cartao, data) {
  const c = _cfgCart[cartao];
  if (!c?.dia_virada || !/^\d{4}-\d{2}-\d{2}$/.test(data || '')) return null;
  let am = data.slice(0, 7);
  if (+data.slice(8, 10) >= c.dia_virada) am = somaMes(am, 1);
  if (c.dia_vencimento && c.dia_vencimento <= c.dia_virada) am = somaMes(am, 1);
  return am;
}
const difMeses = (a, b) => (+b.slice(0, 4) * 12 + +b.slice(5, 7)) - (+a.slice(0, 4) * 12 + +a.slice(5, 7));
const nomeCartao = c => (c || '').replace(' (David)', '').replace(' (Vanessa)', '');
function selMesFatura(nome, atual, de = -2, ate = 6, extra = '') {
  const ops = [];
  for (let k = de; k <= ate; k++) { const m = somaMes(atual, k); if (m >= CORTE_PAINEL) ops.push(m); }
  return `<select name="${nome}" ${extra}>${ops.map(m => `<option value="${m}" ${m === atual ? 'selected' : ''}>${nomeMes(m)}</option>`).join('')}</select>`;
}
function dicaVirada(cartao, data, faturaEscolhida) {
  const c = _cfgCart[cartao];
  if (!cartao) return '';
  if (!c?.dia_virada) return `<span class="dica-cinza">${esc(nomeCartao(cartao))} sem dia de virada cadastrado — use ⚙ Dias dos cartões para o painel sugerir a fatura.</span>`;
  const sug = faturaSugerida(cartao, data);
  if (!sug) return '';
  const txt = `Virada do ${esc(nomeCartao(cartao))}: dia ${c.dia_virada}. Compra de ${dataBR(data)} → fatura de <b>${nomeMes(sug)}</b>.`;
  return sug === faturaEscolhida ? `✓ ${txt}` : `<span class="dica-alerta">⚠ ${txt} Você escolheu ${nomeMes(faturaEscolhida)}.</span>`;
}

// Move uma parcela (ou ela e as próximas da mesma compra) para outra fatura
async function moverCompra(r, novoAm, proximas) {
  const delta = difMeses(r.ano_mes, novoAm);
  if (!delta) return 0;
  let rows = [r];
  if (proximas && r.compra_id)
    rows = await selectTodos(() => sb.from('cartoes').select('id, ano_mes').eq('compra_id', r.compra_id).gte('ano_mes', r.ano_mes).order('id'));
  for (const x of rows) {
    const am2 = somaMes(x.ano_mes, delta);
    if (am2 < CORTE_PAINEL) throw new Error(`Não dá para mover para antes de ${nomeMes(CORTE_PAINEL)}`);
    const { error } = await sb.from('cartoes').update({ ano_mes: am2, ano: +am2.slice(0, 4), mes: +am2.slice(5, 7) }).eq('id', x.id);
    if (error) throw error;
  }
  return rows.length;
}

export async function render() {
  const el = document.getElementById('p4');
  el.innerHTML = `<div style="padding:40px;text-align:center"><div class="spinner"></div></div>`;
  const am = getMesLanc();
  [_admin] = await Promise.all([ehAdmin(), carregarListas()]);
  const [g, c, s] = await Promise.all([
    selectTodos(() => sb.from('gastos').select('*').eq('ano_mes', am).order('tipo_gasto').order('categoria').order('descricao').order('id')),
    selectTodos(() => sb.from('cartoes').select('*').eq('ano_mes', am).order('cartao').order('data_compra').order('id')),
    selectTodos(() => sb.from('salarios').select('*').eq('ano_mes', am).order('responsavel').order('descricao').order('id')),
  ]);
  _dados = { gastos: g, cartoes: c, salarios: s };
  await carregarCfgCartoes();
  _cacheTodos = {};
  if (_filtroCartao && !c.some(r => r.cartao === _filtroCartao)) _filtroCartao = null;

  const editavel = podeEditarMes(am);
  el.innerHTML = `
  <div class="sec">
    <div class="lanc-top">
      <div>
        <div class="sec-title" style="margin-bottom:6px">Lançamentos</div>
        ${seletorMesHTML('mesLanc4')}
      </div>
      <div class="lanc-top-acoes">
        <button class="btn" id="btnBackup">⬇ Baixar backup (Excel)</button>
      </div>
    </div>
    ${editavel ? '' : `<div class="lanc-aviso">🔒 ${nomeMes(am)} veio da planilha (antes de ${nomeMes(CORTE_PAINEL)}). Aqui é só consulta — para lançar, avance para ${nomeMes(CORTE_PAINEL)} ou depois.</div>`}
    <div class="lanc-tabs" role="tablist">
      ${[['gastos','📋 Gastos', g.length], ['cartoes','💳 Cartões', c.length], ['salarios','💰 Salários', s.length], ['listas','🔧 Listas', null]]
        .map(([k, l, n]) => `<button class="lanc-tab ${_aba===k?'active':''}" data-aba="${k}" role="tab">${l}${n!=null?` <span class="lanc-n">${n}</span>`:''}</button>`).join('')}
    </div>
    <div id="lancCorpo"></div>
  </div>`;

  ligarSeletorMes('mesLanc4', render);
  el.querySelectorAll('.lanc-tab').forEach(b => b.addEventListener('click', () => {
    if (_aba !== b.dataset.aba) _busca = { texto: '', todos: false };
    _aba = b.dataset.aba; render();
  }));
  document.getElementById('btnBackup').addEventListener('click', abrirBackup);

  const corpo = document.getElementById('lancCorpo');
  if (_aba === 'gastos') renderGastos(corpo, am, editavel);
  else if (_aba === 'cartoes') renderCartoes(corpo, am, editavel);
  else if (_aba === 'salarios') renderSalarios(corpo, am, editavel);
  else renderListas(corpo);
}

// ─── Componentes comuns ───────────────────────────────────────────────────────
const chip = (lbl, val, cls = '', attrs = '') =>
  `<div class="lanc-chip ${cls}" ${attrs}><span>${lbl}</span><b>${fmt(val)}</b></div>`;

function itemHTML({ id, titulo, meta, valor, status, statusCampo, editavel, extra = '' }) {
  const ok = status === 'SIM';
  return `<div class="lanc-item ${ok ? 'ok' : ''}" data-id="${id}">
    <div class="li-info"><div class="li-tit">${esc(titulo)}</div><div class="li-meta">${meta}</div>${extra}</div>
    <div class="li-dir">
      <div class="li-val ${num(valor) < 0 ? 'neg' : ''}">${fmt(valor)}</div>
      <button class="li-status ${ok ? 's-sim' : 's-nao'}" data-acao="status" data-campo="${statusCampo}" ${editavel ? '' : 'disabled'}
        title="${editavel ? 'Clique para alternar' : ''}">${ok ? '✓ ' + (statusCampo === 'recebido' ? 'Recebido' : 'Pago') : '✗ Pendente'}</button>
    </div>
    ${editavel ? `<div class="li-acoes">
      <button class="li-btn" data-acao="editar" title="Editar" aria-label="Editar">✎</button>
      ${_admin ? `<button class="li-btn perigo" data-acao="excluir" title="Excluir" aria-label="Excluir">🗑</button>` : ''}
    </div>` : ''}
  </div>`;
}

function ligarItens(container, tabela, linhas, { onEditar, onExcluir }) {
  container.querySelectorAll('.lanc-item').forEach(it => {
    const row = linhas.find(r => r.id === it.dataset.id);
    it.querySelector('[data-acao="status"]')?.addEventListener('click', async e => {
      const campo = e.currentTarget.dataset.campo;
      const novo = row[campo] === 'SIM' ? 'NÃO' : 'SIM';
      const patch = { [campo]: novo };
      if (tabela === 'gastos') patch.data_pgto = novo === 'SIM' ? (row.data_pgto || hoje()) : null;
      if (tabela === 'salarios') patch.data_recebto = novo === 'SIM' ? (row.data_recebto || hoje()) : null;
      const { error } = await sb.from(tabela).update(patch).eq('id', row.id);
      if (error) return aviso(error.message, 'erro');
      await render();
    });
    it.querySelector('[data-acao="editar"]')?.addEventListener('click', () => onEditar(row));
    it.querySelector('[data-acao="excluir"]')?.addEventListener('click', () => onExcluir(row));
  });
}

async function excluirSimples(tabela, row, desc) {
  if (!await confirmar(`Excluir <b>${esc(desc)}</b> (${fmt(row.valor ?? row.valor_parcela ?? row.valor_bruto)})?`, { rotulo: 'Excluir', perigo: true })) return;
  const { error } = await sb.from(tabela).delete().eq('id', row.id);
  if (error) return aviso(error.message, 'erro');
  aviso('Lançamento excluído');
  await render();
}

const campo = (rotulo, html, cls = '') => `<label class="fcampo ${cls}"><span>${rotulo}</span>${html}</label>`;
const inpTxt  = (n, v = '', ph = '', extra = '') => `<input type="text" name="${n}" value="${esc(v)}" placeholder="${esc(ph)}" ${extra}>`;
const inpData = (n, v = '') => `<input type="date" name="${n}" value="${esc(v || '')}">`;
const inpValor = (n, v = '', extra = '') => `<input type="text" inputmode="decimal" name="${n}" value="${valorInput(v)}" placeholder="0,00" ${extra}>`;
const selSimNao = (n, v = 'NÃO', rotSim = 'Sim') => `<select name="${n}"><option value="NÃO" ${v!=='SIM'?'selected':''}>Não</option><option value="SIM" ${v==='SIM'?'selected':''}>${rotSim}</option></select>`;

function exigir(o, campos) {
  for (const [k, rot] of campos) if (o[k] == null || o[k] === '') throw new Error(`Preencha: ${rot}`);
}


// ─── Busca por descrição ou valor ─────────────────────────────────────────────
// Texto: procura em descrição, categoria, responsável, cartão e observação (sem
// diferenciar acentos/maiúsculas; várias palavras = todas precisam aparecer).
// Número (ex.: "89,64", "89.64", "1.234,56", "89"): procura pelo valor da
// parcela/total — igual, ou começando com os dígitos digitados.
const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const ehNumero = t => /^[-\s]*(r\$)?\s*[\d.,]+$/i.test(t.trim());
const valorTxt = v => v == null ? '' : Number(v).toFixed(2).replace('.', ',');

function casaBusca(r, texto, camposTxt, camposVal) {
  const t = texto.trim();
  if (!t) return true;
  if (ehNumero(t)) {
    const n = parseValor(t);
    const digitado = t.replace(/[^\d,.-]/g, '');
    return camposVal.some(c => {
      const v = r[c];
      if (v == null) return false;
      if (n != null && Math.abs(Math.abs(Number(v)) - Math.abs(n)) < 0.005) return true;
      // parcial: "89" acha 89,64 · "89,6" acha 89,64
      const vt = valorTxt(Math.abs(Number(v)));
      const dt = digitado.replace(/\./g, '').replace('-', '');
      return dt.length >= 2 && vt.startsWith(dt);
    });
  }
  const alvo = norm(camposTxt.map(c => r[c]).join(' '));
  return norm(t).split(/\s+/).every(p => alvo.includes(p));
}

function buscaBarHTML(placeholder) {
  return `<div class="busca-bar">
    <div class="busca-inp"><span aria-hidden="true">🔎</span>
      <input type="search" id="buscaTxt" value="${esc(_busca.texto)}" placeholder="${esc(placeholder)}" autocomplete="off" aria-label="Buscar">
      ${_busca.texto ? '<button class="busca-x" id="buscaLimpar" aria-label="Limpar busca">✕</button>' : ''}</div>
    <label class="busca-todos"><input type="checkbox" id="buscaTodos" ${_busca.todos ? 'checked' : ''}> Todos os meses</label>
    <span class="busca-res" id="buscaRes"></span>
  </div>`;
}

function ligarBusca(redesenhar) {
  const inp = document.getElementById('buscaTxt');
  let t = null;
  inp.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => { _busca.texto = inp.value; redesenhar(); }, 150);
  });
  document.getElementById('buscaTodos').addEventListener('change', e => { _busca.todos = e.target.checked; redesenhar(); });
  document.getElementById('buscaLimpar')?.addEventListener('click', () => { _busca.texto = ''; inp.value = ''; redesenhar(); inp.focus(); });
}

async function linhasTodosMeses(tabela) {
  if (!_cacheTodos[tabela]) _cacheTodos[tabela] = await selectTodos(() =>
    sb.from(tabela).select('*').order('ano_mes', { ascending: false }).order('id'));
  return _cacheTodos[tabela];
}

// Resultado em todos os meses: lista só para consulta, com botão para ir ao mês
function listaTodosMesesHTML(rows, { titulo, valor, status, statusCampo, meta }) {
  const LIM = 200;
  return rows.slice(0, LIM).map(r => itemHTML({
    id: r.id, titulo: titulo(r), valor: valor(r), status: r[status], statusCampo, editavel: false,
    meta: `<b class="busca-mes">${esc(nomeMes(r.ano_mes))}</b> · ${meta(r)}`,
    extra: `<button class="btn btn-sm ir-mes" data-am="${r.ano_mes}">Ir para ${esc(nomeMes(r.ano_mes))} ›</button>`,
  })).join('') + (rows.length > LIM ? `<p class="lanc-vazio">Mostrando ${LIM} de ${rows.length}. Refine a busca.</p>` : '');
}

function ligarIrMes(container) {
  container.querySelectorAll('.ir-mes').forEach(b => b.addEventListener('click', async () => {
    setMesLanc(b.dataset.am);
    _busca.todos = false;
    await render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }));
}

function mostrarResultado(qtd, total, emTodos) {
  const el = document.getElementById('buscaRes');
  if (!el) return;
  el.innerHTML = _busca.texto.trim()
    ? (qtd ? `<b>${qtd}</b> encontrado(s)${emTodos ? ' em todos os meses' : ''} · ${fmt(total)}` : `<span class="neg">Nada encontrado${emTodos ? ' em nenhum mês' : ' neste mês'}</span>`)
    : (emTodos ? 'Digite uma descrição ou um valor para buscar em todos os meses' : '');
}

// ═══ GASTOS (conta) ═══════════════════════════════════════════════════════════
function renderGastos(el, am, editavel) {
  const rows = _dados.gastos;
  const tot = rows.reduce((a, r) => a + num(r.valor), 0);
  const pago = rows.filter(r => r.pago === 'SIM').reduce((a, r) => a + num(r.valor), 0);
  const fixos = rows.filter(r => r.tipo_gasto === 'Fixo');
  const pont = rows.filter(r => r.tipo_gasto !== 'Fixo');
  const TXT = ['descricao', 'categoria', 'responsavel', 'fonte_conta', 'forma_pgto', 'observacao'], VAL = ['valor'];
  const metaG = r => [r.categoria, r.responsavel, r.forma_pgto, r.pago === 'SIM' && r.data_pgto ? `pago ${dataBR(r.data_pgto)}` : null].filter(Boolean).map(esc).join(' · ');

  el.innerHTML = `
    <div class="lanc-resumo">
      ${chip('Total', tot)}${chip('Pago', pago, 'c-ok')}${chip('A pagar', tot - pago, 'c-pend')}
      ${chip('Fixos', fixos.reduce((a,r)=>a+num(r.valor),0))}${chip('Pontuais', pont.reduce((a,r)=>a+num(r.valor),0))}
    </div>
    ${editavel ? `<div class="lanc-acoes">
      <button class="btn btn-pri" id="btnNovoG">＋ Novo gasto</button>
      <button class="btn" id="btnCopiarFixos">⧉ Copiar fixos de ${nomeMes(somaMes(am, -1))}</button>
    </div>` : ''}
    ${buscaBarHTML('Buscar por descrição ou valor (ex.: Light, 552,99)')}
    <div id="lancListaWrap"></div>`;

  const wrap = document.getElementById('lancListaWrap');
  const desenhar = async () => {
    if (_busca.todos) {
      const todos = _busca.texto.trim() ? (await linhasTodosMeses('gastos')).filter(r => casaBusca(r, _busca.texto, TXT, VAL)) : [];
      wrap.innerHTML = `<div class="lanc-lista">${listaTodosMesesHTML(todos, { titulo: r => r.descricao || r.categoria, valor: r => r.valor, status: 'pago', statusCampo: 'pago', meta: metaG })}</div>`;
      ligarIrMes(wrap);
      return mostrarResultado(todos.length, todos.reduce((a, r) => a + num(r.valor), 0), true);
    }
    const f = rows.filter(r => casaBusca(r, _busca.texto, TXT, VAL));
    wrap.innerHTML = [['Fixos', f.filter(r => r.tipo_gasto === 'Fixo')], ['Pontuais', f.filter(r => r.tipo_gasto !== 'Fixo')]].map(([t, lista]) => `
      <div class="lanc-grupo"><div class="lanc-grupo-tit">${t} <span>${lista.length} · ${fmt(lista.reduce((a,r)=>a+num(r.valor),0))}</span></div>
      <div class="lanc-lista">${lista.map(r => itemHTML({
        id: r.id, titulo: r.descricao || r.categoria, valor: r.valor, status: r.pago, statusCampo: 'pago', editavel, meta: metaG(r),
      })).join('') || '<p class="lanc-vazio">Nenhum lançamento</p>'}</div></div>`).join('');
    ligarItens(wrap, 'gastos', f, {
      onEditar: r => formGasto(am, r),
      onExcluir: r => excluirSimples('gastos', r, r.descricao || r.categoria),
    });
    mostrarResultado(f.length, f.reduce((a, r) => a + num(r.valor), 0), false);
  };
  ligarBusca(desenhar);
  desenhar();
  document.getElementById('btnNovoG')?.addEventListener('click', () => formGasto(am));
  document.getElementById('btnCopiarFixos')?.addEventListener('click', () => copiarFixos(am));
}

function formGasto(am, r = null) {
  const v = r || { tipo_gasto: 'Pontual', pago: 'NÃO', forma_pgto: 'Pix', tipo_pgto: 'Pix', responsavel: 'David' };
  const m = abrirModal({
    titulo: r ? 'Editar gasto' : `Novo gasto · ${nomeMes(am)}`,
    corpo: `<form class="fgrid" onsubmit="return false">
      ${campo('Categoria *', selectLista('categoria', 'categoria', v.categoria, { obrig: true }))}
      ${campo('Descrição', inpTxt('descricao', v.descricao, 'Ex.: Light, Vivo, Farmácia…'))}
      ${campo('Valor (R$) *', inpValor('valor', v.valor))}
      ${campo('Responsável *', selectLista('responsavel', 'responsavel', v.responsavel, { obrig: true }))}
      ${campo('Tipo de gasto', `<select name="tipo_gasto"><option ${v.tipo_gasto==='Fixo'?'selected':''}>Fixo</option><option ${v.tipo_gasto!=='Fixo'?'selected':''}>Pontual</option></select>`)}
      ${campo('Pago?', selSimNao('pago', v.pago))}
      ${campo('Data do pagamento', inpData('data_pgto', v.data_pgto))}
      ${campo('Data (vencimento/compra)', inpData('data', v.data))}
      ${campo('Forma de pagamento', selectLista('forma_pgto', 'forma_pgto', v.forma_pgto))}
      ${campo('Fonte / Conta', selectLista('cartao', 'fonte_conta', v.fonte_conta))}
      ${campo('Tipo de pagamento', selectLista('tipo_pgto', 'tipo_pgto', v.tipo_pgto))}
      ${campo('Observação', inpTxt('observacao', v.observacao), 'fspan')}
    </form>`,
    botoes: [{ rotulo: 'Cancelar' }, { rotulo: r ? 'Salvar' : 'Adicionar', classe: 'btn-pri', acao: async fechar => {
      const o = lerForm(m.querySelector('form'));
      o.valor = parseValor(o.valor);
      exigir(o, [['categoria','Categoria'], ['valor','Valor'], ['responsavel','Responsável']]);
      if (o.pago === 'SIM' && !o.data_pgto) o.data_pgto = hoje();
      ['data','data_pgto','descricao','forma_pgto','fonte_conta','tipo_pgto','observacao'].forEach(k => { if (o[k] === '') o[k] = null; });
      const q = r ? sb.from('gastos').update(o).eq('id', r.id) : sb.from('gastos').insert({ ...base(am), ...o });
      const { error } = await q;
      if (error) throw error;
      fechar(); aviso(r ? 'Gasto atualizado' : 'Gasto adicionado'); await render();
    } }],
  });
  ligarSelectsLista(m);
}

async function copiarFixos(am) {
  const ant = somaMes(am, -1);
  const fixosAnt = await selectTodos(() => sb.from('gastos').select('*').eq('ano_mes', ant).eq('tipo_gasto', 'Fixo').order('id'));
  const chave = r => `${r.categoria}|${(r.descricao||'').trim().toLowerCase()}|${r.responsavel}`;
  const ja = new Set(_dados.gastos.map(chave));
  const novos = fixosAnt.filter(r => !ja.has(chave(r)) && !(r.ref || '').startsWith('caixinha'));   // caixinha tem plano próprio (🐷)
  if (!fixosAnt.length) return aviso(`${nomeMes(ant)} não tem gastos fixos`, 'erro');
  if (!novos.length) return aviso('Todos os fixos do mês anterior já estão neste mês');
  const lista = novos.map(r => `• ${esc(r.descricao || r.categoria)} — ${fmt(r.valor)}`).join('<br>');
  if (!await confirmar(`Copiar <b>${novos.length}</b> gasto(s) fixo(s) de ${nomeMes(ant)} para ${nomeMes(am)}, como <b>pendentes</b>, com os mesmos valores:<br><small>${lista}</small><br><small>Os que já existem neste mês não são copiados. Ajuste depois os valores que mudarem (ex.: luz, água).</small>`, { rotulo: 'Copiar' })) return;
  const linhas = novos.map(r => ({
    ...base(am), categoria: r.categoria, descricao: r.descricao, responsavel: r.responsavel, valor: r.valor,
    pago: 'NÃO', forma_pgto: r.forma_pgto, fonte_conta: r.fonte_conta, tipo_pgto: r.tipo_pgto, tipo_gasto: 'Fixo',
    observacao: r.observacao, ref: r.ref,
  }));
  const { error } = await sb.from('gastos').insert(linhas);
  if (error) return aviso(error.message, 'erro');
  aviso(`${linhas.length} gasto(s) fixo(s) copiado(s)`); await render();
}

// ═══ CARTÕES ══════════════════════════════════════════════════════════════════
function renderCartoes(el, am, editavel) {
  const todos = _dados.cartoes;
  const rowsCartao = _filtroCartao ? todos.filter(r => r.cartao === _filtroCartao) : todos;
  const tot = rowsCartao.reduce((a, r) => a + num(r.valor_parcela), 0);
  const porCartao = {};
  todos.forEach(r => { const k = r.cartao || '—'; porCartao[k] = (porCartao[k] || 0) + num(r.valor_parcela); });
  const nome = c => (c || '').replace(' (David)', '').replace(' (Vanessa)', '');
  const pendFat = rowsCartao.filter(r => r.pago !== 'SIM').length;
  const TXT = ['descricao', 'categoria', 'responsavel', 'cartao', 'observacao'], VAL = ['valor_parcela', 'valor_total'];
  const parc = r => num(r.total_parcelas) > 1 ? `${r.parcela_atual}/${r.total_parcelas}` : 'à vista';
  const metaC = r => [r.categoria, nome(r.cartao), r.responsavel, parc(r), r.data_compra ? dataBR(r.data_compra) : null,
    num(r.total_parcelas) > 1 && r.valor_total ? `total ${fmt(r.valor_total)}` : null].filter(Boolean).map(esc).join(' · ')
    + (r.conferido ? ' · <span class="tag-conf" title="Conferido com a fatura do banco">✓ conferido</span>' : '');

  el.innerHTML = `
    <div class="lanc-resumo">
      ${chip(_filtroCartao ? 'Fatura ' + esc(nome(_filtroCartao)) : 'Total das faturas', tot)}
      ${rowsCartao.some(r => r.conferido) ? `<div class="lanc-chip c-ok"><span>Conferidos</span><b>${rowsCartao.filter(r => r.conferido).length} de ${rowsCartao.length}</b></div>` : ''}
      ${Object.entries(porCartao).sort((a,b)=>b[1]-a[1]).map(([k, v]) =>
        chip(esc(nome(k)), v, `c-filtro ${_filtroCartao === k ? 'ativo' : ''}`, `data-cartao="${esc(k)}" role="button" tabindex="0"`)).join('')}
    </div>
    ${editavel ? `<div class="lanc-acoes">
      <button class="btn btn-pri" id="btnNovaCompra">＋ Nova compra</button>
      <button class="btn" id="btnTrazer" title="Cria as parcelas futuras das compras parceladas que vieram da planilha">⇢ Projetar parcelas de ${nomeMes(somaMes(am, -1))}</button>
      <button class="btn" id="btnConferir" title="Compara a fatura do banco (Excel/CSV) com o que foi lançado aqui">🔎 Conferir fatura</button>
      <button class="btn" id="btnCfgCart" title="Dia da virada e do vencimento de cada cartão">⚙ Dias dos cartões</button>
      ${_filtroCartao && pendFat ? `<button class="btn" id="btnPagarFatura">✓ Marcar fatura ${esc(nome(_filtroCartao))} como paga</button>` : ''}
    </div>` : ''}
    ${buscaBarHTML('Buscar compra por descrição ou valor (ex.: Amazon, 89,64)')}
    <div id="lancListaWrap"></div>`;

  const wrap = document.getElementById('lancListaWrap');
  const desenhar = async () => {
    if (_busca.todos) {
      let lista = _busca.texto.trim() ? (await linhasTodosMeses('cartoes')).filter(r => casaBusca(r, _busca.texto, TXT, VAL)) : [];
      if (_filtroCartao) lista = lista.filter(r => r.cartao === _filtroCartao);
      wrap.innerHTML = `<div class="lanc-lista">${listaTodosMesesHTML(lista, { titulo: r => r.descricao || r.categoria,
        valor: r => r.valor_parcela, status: 'pago', statusCampo: 'pago', meta: metaC })}</div>`;
      ligarIrMes(wrap);
      return mostrarResultado(lista.length, lista.reduce((a, r) => a + num(r.valor_parcela), 0), true);
    }
    const f = rowsCartao.filter(r => casaBusca(r, _busca.texto, TXT, VAL));
    wrap.innerHTML = `<div class="lanc-lista">${f.map(r => itemHTML({
      id: r.id, titulo: r.descricao || r.categoria, valor: r.valor_parcela, status: r.pago, statusCampo: 'pago', editavel, meta: metaC(r),
    })).join('') || `<p class="lanc-vazio">${_busca.texto.trim() ? 'Nenhuma compra encontrada nesta fatura — marque "Todos os meses" para procurar nas outras.' : 'Nenhuma compra nesta fatura'}</p>`}</div>`;
    ligarItens(wrap, 'cartoes', f, { onEditar: r => formCompraEditar(am, r), onExcluir: r => excluirCompra(r) });
    mostrarResultado(f.length, f.reduce((a, r) => a + num(r.valor_parcela), 0), false);
  };
  ligarBusca(desenhar);
  desenhar();

  el.querySelectorAll('.c-filtro').forEach(c => c.addEventListener('click', () => {
    _filtroCartao = _filtroCartao === c.dataset.cartao ? null : c.dataset.cartao; renderCartoes(el, am, editavel);
  }));
  document.getElementById('btnNovaCompra')?.addEventListener('click', () => formCompraNova(am));
  document.getElementById('btnTrazer')?.addEventListener('click', () => trazerParcelas(am));
  document.getElementById('btnConferir')?.addEventListener('click', () => abrirConferir(am));
  document.getElementById('btnCfgCart')?.addEventListener('click', () => formCfgCartoes());
  document.getElementById('btnPagarFatura')?.addEventListener('click', async () => {
    if (!await confirmar(`Marcar as ${pendFat} parcela(s) pendentes da fatura <b>${esc(nome(_filtroCartao))}</b> de ${nomeMes(am)} como pagas?`, { rotulo: 'Marcar como paga' })) return;
    const { error } = await sb.from('cartoes').update({ pago: 'SIM' }).eq('ano_mes', am).eq('cartao', _filtroCartao).neq('pago', 'SIM');
    if (error) return aviso(error.message, 'erro');
    aviso('Fatura marcada como paga'); await render();
  });
}

// pre: valores iniciais (vindo da conferência de fatura) · aoSalvar: callback no lugar de render()
function formCompraNova(am, pre = {}, aoSalvar = null) {
  const cartao0 = pre.cartao || _filtroCartao || '';
  const data0 = pre.data_compra || hoje();
  const fat0 = pre.fatura || faturaSugerida(cartao0, data0) || am;
  const m = abrirModal({
    titulo: 'Nova compra no cartão',
    corpo: `<form class="fgrid" onsubmit="return false">
      ${campo('Descrição *', inpTxt('descricao', pre.descricao || '', 'Ex.: Amazon, Prezunic, Uber…'))}
      ${campo('Categoria *', selectLista('categoria', 'categoria', '', { obrig: true }))}
      ${campo('Cartão *', selectLista('cartao', 'cartao', cartao0, { obrig: true }))}
      ${campo('Responsável *', selectLista('responsavel', 'responsavel', 'David', { obrig: true }))}
      ${campo('Data da compra', inpData('data_compra', data0))}
      ${campo('Fatura (paga em)', selMesFatura('fatura', fat0, -2, 6, 'id="fFatura"'))}
      <div class="fspan fdica" id="fDica"></div>
      ${campo('Informar valor', `<select name="modo"><option value="parcela">Da parcela</option><option value="total">Total da compra</option></select>`)}
      ${campo('Valor (R$) *', inpValor('valor', pre.valor ?? '', 'id="fValor"'))}
      ${campo('Nº de parcelas', `<input type="number" name="total_parcelas" min="1" max="48" value="${pre.total_parcelas || 1}">`)}
      ${campo('Parcela nesta fatura', `<input type="number" name="parcela_atual" min="1" max="48" value="${pre.parcela_atual || 1}">`)}
      ${campo('Pago?', selSimNao('pago', 'NÃO'))}
      ${campo('Observação', inpTxt('observacao', pre.observacao || '', 'Para estorno, use valor negativo'), 'fspan')}
      <div class="fspan fprev" id="fPrev"></div>
    </form>`,
    botoes: [{ rotulo: 'Cancelar', acao: aoSalvar ? async f => { f(); await aoSalvar(); } : null },
      { rotulo: 'Adicionar', classe: 'btn-pri', acao: async fechar => {
      const o = lerForm(m.querySelector('form'));
      const plano = planoParcelas(o.fatura, o);
      exigir(o, [['descricao','Descrição'], ['categoria','Categoria'], ['cartao','Cartão'], ['responsavel','Responsável']]);
      if (!plano) throw new Error('Preencha o valor e as parcelas');
      const compra_id = uuid();
      const linhas = plano.parcelas.map(p => ({
        ...base(p.am), compra_id, data_compra: o.data_compra || null, categoria: o.categoria, descricao: o.descricao.trim(),
        cartao: o.cartao, responsavel: o.responsavel, valor_parcela: p.valor, parcela_atual: p.n, total_parcelas: plano.total,
        restam: plano.total - p.n, valor_total: plano.valorTotal, pago: p.am === o.fatura ? o.pago : 'NÃO', observacao: o.observacao || null,
      }));
      const { error } = await sb.from('cartoes').insert(linhas);
      if (error) throw error;
      fechar();
      aviso(linhas.length > 1 ? `Compra adicionada: ${linhas.length} parcelas (${nomeMes(linhas[0].ano_mes)} a ${nomeMes(linhas.at(-1).ano_mes)})`
        : `Compra adicionada na fatura de ${nomeMes(linhas[0].ano_mes)}`);
      if (aoSalvar) await aoSalvar(); else await render();
    } }],
  });
  ligarSelectsLista(m);
  const form = m.querySelector('form'), selFat = m.querySelector('#fFatura');
  let fatManual = !!pre.fatura;
  selFat.addEventListener('change', () => { fatManual = true; });
  const atualizarPrev = e => {
    let o = lerForm(form);
    // muda data ou cartão → a fatura acompanha a virada (enquanto o usuário não escolher outra na mão)
    if (e && ['data_compra', 'cartao'].includes(e.target?.name) && !fatManual) {
      const sug = faturaSugerida(o.cartao, o.data_compra);
      if (sug && [...selFat.options].some(op => op.value === sug)) { selFat.value = sug; o = lerForm(form); }
    }
    m.querySelector('#fDica').innerHTML = dicaVirada(o.cartao, o.data_compra, o.fatura);
    const p = planoParcelas(o.fatura, o);
    m.querySelector('#fPrev').innerHTML = !p ? 'Informe o valor para ver as parcelas.'
      : p.total === 1 ? `À vista: <b>${fmt(p.parcelas[0].valor)}</b> na fatura de ${nomeMes(o.fatura)}.`
      : `Serão criadas <b>${p.parcelas.length}</b> parcela(s) de <b>${fmt(p.parcelas[0].valor)}</b>`
        + ` — ${nomeMes(p.parcelas[0].am)} (${p.parcelas[0].n}/${p.total}) até ${nomeMes(p.parcelas.at(-1).am)} (${p.total}/${p.total})`
        + ` · total da compra ${fmt(p.valorTotal)}.`;
  };
  form.addEventListener('input', atualizarPrev);
  form.addEventListener('change', atualizarPrev);
  atualizarPrev();
}

// Calcula as parcelas a gerar a partir da fatura atual
function planoParcelas(am, o) {
  const v = parseValor(o.valor);
  const total = Math.max(1, Math.min(48, parseInt(o.total_parcelas) || 1));
  const atual = Math.max(1, Math.min(total, parseInt(o.parcela_atual) || 1));
  if (v == null || v === 0) return null;
  let vParc, vTotal, ultimo;
  if (o.modo === 'total') {
    vTotal = v;
    vParc = Math.trunc(v / total * 100) / 100;
    ultimo = Math.round((v - vParc * (total - 1)) * 100) / 100;   // centavos de diferença na última
  } else { vParc = v; vTotal = Math.round(v * total * 100) / 100; ultimo = v; }
  const parcelas = [];
  for (let n = atual; n <= total; n++) parcelas.push({ n, am: somaMes(am, n - atual), valor: n === total ? ultimo : vParc });
  return { total, parcelas, valorTotal: vTotal };
}

function formCompraEditar(am, r, aoSalvar = null) {
  const temIrmas = !!r.compra_id;
  const parcelado = temIrmas && num(r.total_parcelas) > 1;
  const m = abrirModal({
    titulo: 'Editar compra no cartão',
    corpo: `<form class="fgrid" onsubmit="return false">
      ${campo('Descrição *', inpTxt('descricao', r.descricao))}
      ${campo('Categoria *', selectLista('categoria', 'categoria', r.categoria, { obrig: true }))}
      ${campo('Cartão *', selectLista('cartao', 'cartao', r.cartao, { obrig: true }))}
      ${campo('Responsável *', selectLista('responsavel', 'responsavel', r.responsavel, { obrig: true }))}
      ${campo('Data da compra', inpData('data_compra', r.data_compra))}
      ${campo('Fatura (paga em)', selMesFatura('fatura', r.ano_mes, -3, 6, 'id="fFatura"'))}
      <div class="fspan fdica" id="fDica"></div>
      <div class="fspan fmover" id="fMover" hidden>
        ${parcelado ? `<label class="fcheck"><input type="radio" name="mover" value="proximas" checked> Mover <b>esta e as próximas parcelas</b> (mantém a sequência)</label>
        <label class="fcheck"><input type="radio" name="mover" value="esta"> Mover <b>só esta parcela</b></label>` : ''}
        <div id="fMoverTxt"></div>
      </div>
      ${campo('Valor da parcela (R$) *', inpValor('valor_parcela', r.valor_parcela))}
      ${campo('Parcela', `<input type="text" value="${num(r.total_parcelas) > 1 ? `${r.parcela_atual} de ${r.total_parcelas}` : 'à vista'}" disabled>`)}
      ${campo('Pago?', selSimNao('pago', r.pago))}
      ${campo('Observação', inpTxt('observacao', r.observacao), 'fspan')}
      ${temIrmas ? `<label class="fspan fcheck"><input type="checkbox" name="todas" checked>
        Aplicar descrição, categoria, cartão, responsável e valor também às <b>outras parcelas</b> desta compra</label>` : ''}
    </form>`,
    botoes: [{ rotulo: 'Cancelar', acao: aoSalvar ? async f => { f(); await aoSalvar(); } : null },
      { rotulo: 'Salvar', classe: 'btn-pri', acao: async fechar => {
      const o = lerForm(m.querySelector('form'));
      o.mover = m.querySelector('input[name="mover"]:checked')?.value || 'esta';
      o.valor_parcela = parseValor(o.valor_parcela);
      exigir(o, [['descricao','Descrição'], ['categoria','Categoria'], ['cartao','Cartão'], ['responsavel','Responsável'], ['valor_parcela','Valor']]);
      const comum = { descricao: o.descricao.trim(), categoria: o.categoria, cartao: o.cartao, responsavel: o.responsavel,
                      valor_parcela: o.valor_parcela, data_compra: o.data_compra || null,
                      valor_total: Math.round(o.valor_parcela * (num(r.total_parcelas) || 1) * 100) / 100 };
      let { error } = await sb.from('cartoes').update({ ...comum, pago: o.pago, observacao: o.observacao || null }).eq('id', r.id);
      if (!error && temIrmas && o.todas) ({ error } = await sb.from('cartoes').update(comum).eq('compra_id', r.compra_id).neq('id', r.id));
      if (error) throw error;
      let msg = 'Compra atualizada';
      if (o.fatura !== r.ano_mes) {
        const n = await moverCompra(r, o.fatura, o.mover === 'proximas');
        msg = n > 1 ? `${n} parcelas movidas (a partir de ${nomeMes(o.fatura)})` : `Movida para a fatura de ${nomeMes(o.fatura)}`;
      }
      fechar(); aviso(msg);
      if (aoSalvar) await aoSalvar(); else await render();
    } }],
  });
  ligarSelectsLista(m);
  const form = m.querySelector('form');
  const atualizar = () => {
    const o = lerForm(form);
    m.querySelector('#fDica').innerHTML = dicaVirada(o.cartao, o.data_compra, o.fatura);
    const muda = o.fatura !== r.ano_mes;
    m.querySelector('#fMover').hidden = !muda;
    if (muda) {
      const d = difMeses(r.ano_mes, o.fatura);
      m.querySelector('#fMoverTxt').innerHTML = `Sai da fatura de ${nomeMes(r.ano_mes)} e vai para <b>${nomeMes(o.fatura)}</b>`
        + ` (${d > 0 ? '+' : ''}${d} ${Math.abs(d) === 1 ? 'mês' : 'meses'}).`;
    }
  };
  form.addEventListener('input', atualizar);
  form.addEventListener('change', atualizar);
  atualizar();
}

async function excluirCompra(r) {
  const desc = r.descricao || r.categoria;
  if (!r.compra_id || num(r.total_parcelas) <= 1) return excluirSimples('cartoes', r, desc);
  abrirModal({
    titulo: 'Excluir compra parcelada', largura: 460,
    corpo: `<p class="confirma-txt"><b>${esc(desc)}</b> — parcela ${r.parcela_atual}/${r.total_parcelas} (${fmt(r.valor_parcela)}).<br>O que deseja excluir?</p>`,
    botoes: [
      { rotulo: 'Cancelar' },
      { rotulo: 'Só esta parcela', classe: 'btn-perigo', acao: async f => { await apagar(q => q.eq('id', r.id)); f(); } },
      { rotulo: 'Esta e as próximas', classe: 'btn-perigo', acao: async f => { await apagar(q => q.eq('compra_id', r.compra_id).gte('ano_mes', r.ano_mes)); f(); } },
      { rotulo: 'A compra inteira', classe: 'btn-perigo', acao: async f => { await apagar(q => q.eq('compra_id', r.compra_id)); f(); } },
    ],
  });
  async function apagar(filtro) {
    const { error } = await filtro(sb.from('cartoes').delete());
    if (error) throw error;
    aviso('Excluído'); await render();
  }
}

// Projeta TODAS as parcelas restantes das compras do mês anterior que ainda não
// têm as parcelas futuras (as que vieram da planilha). Compras lançadas pelo
// painel já nascem com todas as parcelas, então são ignoradas automaticamente.
async function trazerParcelas(am) {
  const ant = somaMes(am, -1);
  const origem = await selectTodos(() => sb.from('cartoes').select('*').eq('ano_mes', ant).gt('restam', 0).order('id'));
  if (!origem.length) return aviso(`${nomeMes(ant)} não tem compras com parcelas restantes`);
  const maxR = Math.max(...origem.map(r => num(r.restam)));
  const futuras = await selectTodos(() => sb.from('cartoes').select('id, ano_mes, compra_id, descricao, cartao, total_parcelas, parcela_atual')
    .gt('ano_mes', ant).lte('ano_mes', somaMes(ant, maxR)).order('id'));
  const chave = (r, am2, p) => `${am2}|${(r.descricao||'').trim().toLowerCase()}|${r.cartao}|${r.total_parcelas}|${p}`;
  const jaId = new Set(futuras.filter(r => r.compra_id).map(r => `${r.compra_id}|${r.parcela_atual}`));
  const jaChave = new Set(futuras.map(r => chave(r, r.ano_mes, r.parcela_atual)));

  const plano = [];   // { r, novas:[{am, p}] }
  origem.forEach(r => {
    const novas = [];
    for (let k = 1; k <= num(r.restam); k++) {
      const am2 = somaMes(ant, k), p = num(r.parcela_atual) + k;
      if (r.compra_id && jaId.has(`${r.compra_id}|${p}`)) continue;
      if (jaChave.has(chave(r, am2, p))) continue;
      novas.push({ am: am2, p });
    }
    if (novas.length) plano.push({ r, novas });
  });
  if (!plano.length) return aviso('Todas as parcelas já estão projetadas nos próximos meses');

  const nParc = plano.reduce((a, x) => a + x.novas.length, 0);
  const total = plano.reduce((a, x) => a + num(x.r.valor_parcela) * x.novas.length, 0);
  const ultimo = plano.flatMap(x => x.novas.map(n => n.am)).sort().at(-1);
  const lista = plano.slice(0, 10).map(x => `• ${esc(x.r.descricao || x.r.categoria)} — ${fmt(x.r.valor_parcela)} × ${x.novas.length}`).join('<br>')
    + (plano.length > 10 ? `<br>• … e mais ${plano.length - 10}` : '');
  if (!await confirmar(`Projetar as parcelas restantes de <b>${plano.length}</b> compra(s) de ${nomeMes(ant)}:
      <b>${nParc}</b> parcela(s) de ${nomeMes(somaMes(ant, 1))} até ${nomeMes(ultimo)} (${fmt(total)}).<br><small>${lista}</small>
      <br><small>Depois disso elas aparecem sozinhas em cada fatura — não precisa repetir.</small>`, { rotulo: 'Projetar parcelas' })) return;

  for (const { r } of plano) {     // liga a linha de origem às parcelas novas pela mesma compra_id
    if (r.compra_id) continue;
    r.compra_id = uuid();
    const { error } = await sb.from('cartoes').update({ compra_id: r.compra_id }).eq('id', r.id);
    if (error) return aviso(error.message, 'erro');
  }
  const novas = plano.flatMap(({ r, novas }) => novas.map(n => ({
    ...base(n.am), compra_id: r.compra_id, data_compra: r.data_compra, categoria: r.categoria, descricao: r.descricao,
    cartao: r.cartao, responsavel: r.responsavel, valor_parcela: r.valor_parcela, parcela_atual: n.p,
    total_parcelas: r.total_parcelas, restam: Math.max(0, num(r.total_parcelas) - n.p), valor_total: r.valor_total,
    pago: 'NÃO', observacao: r.observacao,
  })));
  const { error } = await sb.from('cartoes').insert(novas);
  if (error) return aviso(error.message, 'erro');
  aviso(`${novas.length} parcela(s) projetada(s) até ${nomeMes(ultimo)}`); await render();
}

// ═══ DIAS DOS CARTÕES (virada / vencimento) ═══════════════════════════════════
function formCfgCartoes() {
  if (!_cfgOk) return aviso(`Falta rodar o script ${SCRIPT_SQL} no Supabase`, 'erro');
  const nomes = [...new Set([...opcoes('cartao').map(o => o.valor), ..._dados.cartoes.map(r => r.cartao).filter(Boolean), ...Object.keys(_cfgCart)])]
    .sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const exemplo = (c, vir, ven) => {
    if (!vir) return '—';
    const tmp = _cfgCart[c]; _cfgCart[c] = { dia_virada: vir, dia_vencimento: ven || null };
    const d1 = `2026-12-${String(Math.max(1, vir - 1)).padStart(2, '0')}`, d2 = `2026-12-${String(vir).padStart(2, '0')}`;
    const t = `${dataBR(d1).slice(0, 5)} → ${nomeMes(faturaSugerida(c, d1)).split(' ')[0]} · ${dataBR(d2).slice(0, 5)} → ${nomeMes(faturaSugerida(c, d2)).split(' ')[0]}`;
    if (tmp) _cfgCart[c] = tmp; else delete _cfgCart[c];
    return t;
  };
  const m = abrirModal({
    titulo: '⚙ Dias dos cartões', largura: 680,
    corpo: `<p class="lista-dica"><b>Virada</b>: a partir deste dia as compras vão para a fatura seguinte
      (Nubank: a fatura vai de 10/11 a 09/12, então a virada é <b>10</b>). <b>Vencimento</b>: dia em que a fatura vence.
      Olhe no app do banco — "melhor dia de compra" é o dia da virada. Deixe em branco o que não souber.</p>
      <div class="tw"><table class="cfg-tab"><thead><tr><th>Cartão / Fonte</th><th>Virada</th><th>Vencimento</th><th>Exemplo</th></tr></thead><tbody>
      ${nomes.map(c => { const x = _cfgCart[c] || {}; return `<tr data-c="${esc(c)}"><td>${esc(c)}</td>
        <td><input type="number" min="1" max="31" class="cfg-vir" value="${x.dia_virada ?? ''}"></td>
        <td><input type="number" min="1" max="31" class="cfg-ven" value="${x.dia_vencimento ?? ''}"></td>
        <td class="cfg-ex">${exemplo(c, x.dia_virada, x.dia_vencimento)}</td></tr>`; }).join('')}
      </tbody></table></div>`,
    botoes: [{ rotulo: 'Cancelar' }, { rotulo: 'Salvar', classe: 'btn-pri', acao: async fechar => {
      const ups = [];
      m.querySelectorAll('tr[data-c]').forEach(tr => {
        const c = tr.dataset.c, vir = parseInt(tr.querySelector('.cfg-vir').value) || null, ven = parseInt(tr.querySelector('.cfg-ven').value) || null;
        if ((vir && (vir < 1 || vir > 31)) || (ven && (ven < 1 || ven > 31))) throw new Error(`${c}: dia deve ser de 1 a 31`);
        const ant = _cfgCart[c];
        if (vir || ven || ant) if (!ant || ant.dia_virada !== vir || ant.dia_vencimento !== ven)
          ups.push({ cartao: c, dia_virada: vir, dia_vencimento: ven, atualizado_em: new Date().toISOString() });
      });
      if (ups.length) { const { error } = await sb.from('cartoes_config').upsert(ups, { onConflict: 'cartao' }); if (error) throw error; }
      fechar(); aviso(ups.length ? `${ups.length} cartão(ões) atualizado(s)` : 'Nada mudou'); await render();
    } }],
  });
  m.querySelectorAll('tr[data-c]').forEach(tr => tr.addEventListener('input', () => {
    tr.querySelector('.cfg-ex').textContent = exemplo(tr.dataset.c, parseInt(tr.querySelector('.cfg-vir').value) || null, parseInt(tr.querySelector('.cfg-ven').value) || null);
  }));
}

// ═══ CONFERIR FATURA (de/para banco × painel) ═════════════════════════════════
// Lê a fatura exportada pelo banco (Nubank: Excel ou CSV com date,title,amount),
// casa cada linha com as compras lançadas no painel PELO VALOR (data só desempata,
// pois a parcela vem com a data da cobrança e o painel guarda a data da compra).
//   ✅ conferido  · valor idêntico
//   ≈  quase      · diferença de até R$ 0,10 (ex.: 192,54 × 192,52) → corrigir valor
//   ➕ só na fatura · não lançado (ou lançado em outro mês) → lançar / trazer
//   ➖ só no painel · lançado mas o banco não cobrou nesta fatura → mover p/ próxima
const TOL_QUASE = 0.10;

function abrirConferir(am) {
  const cartoes = [...new Set([...Object.keys(_cfgCart), ..._dados.cartoes.map(r => r.cartao).filter(Boolean)])];
  const padrao = _filtroCartao || (_conf?.am === am && _conf.cartao) || cartoes.find(c => /^nu/i.test(c)) || cartoes[0] || '';
  const m = abrirModal({
    titulo: `🔎 Conferir fatura · ${nomeMes(am)}`, largura: 560,
    corpo: `<form class="fgrid" onsubmit="return false">
      ${campo('Cartão *', selectLista('cartao', 'cartao', padrao, { obrig: true }), 'fspan')}
      ${campo('Arquivo da fatura (Excel ou CSV) *', `<input type="file" name="arq" accept=".xlsx,.xls,.csv,.txt">`, 'fspan')}
      <p class="fspan lista-dica" style="margin:0">No Nubank: app/site → Fatura → <b>Exportar fatura</b> (CSV) — ou a planilha que você já baixou.
        Precisa ter as colunas de <b>data</b>, <b>descrição</b> e <b>valor</b>. A comparação é com a fatura de <b>${nomeMes(am)}</b> no painel.</p>
    </form>`,
    botoes: [{ rotulo: 'Cancelar' }, { rotulo: 'Conferir', classe: 'btn-pri', acao: async () => {
      const cartao = m.querySelector('[name="cartao"]').value, arq = m.querySelector('[name="arq"]').files[0];
      if (!cartao) throw new Error('Escolha o cartão');
      if (!arq) throw new Error('Escolha o arquivo da fatura');
      const linhas = await lerArquivoFatura(arq);
      if (!linhas.length) throw new Error('Não encontrei lançamentos (data, descrição, valor) no arquivo');
      _conf = { cartao, am, arquivo: arq.name, linhas };
      await mostrarConferencia();
    } }],
  });
}

async function lerArquivoFatura(arq) {
  const nome = arq.name.toLowerCase();
  let aoa, XLSX = null;
  if (/\.(csv|txt)$/.test(nome)) aoa = lerCSV(await arq.text());
  else {
    XLSX = await carregarXLSX();
    const wb = XLSX.read(await arq.arrayBuffer(), { type: 'array' });
    aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null });
  }
  const N = v => norm(v).trim();
  const AC = { data: ['date', 'data', 'data da compra', 'data compra'],
               tit: ['title', 'descricao', 'description', 'estabelecimento', 'lancamento', 'historico'],
               val: ['amount', 'valor', 'valor (r$)', 'valor r$', 'valor em r$'] };
  let ini = 0, col = { data: 0, tit: 1, val: 2 };
  for (let i = 0; i < Math.min(15, aoa.length); i++) {
    const h = (aoa[i] || []).map(N);
    const ach = k => h.findIndex(x => AC[k].includes(x));
    if (ach('data') >= 0 && ach('val') >= 0) { col = { data: ach('data'), tit: ach('tit') >= 0 ? ach('tit') : ach('data') + 1, val: ach('val') }; ini = i + 1; break; }
  }
  return aoa.slice(ini).map(l => ({
    data: lerDataFatura(l?.[col.data]), titulo: String(l?.[col.tit] ?? '').trim(),
    valor: typeof l?.[col.val] === 'number' ? Math.round(l[col.val] * 100) / 100 : parseValor(l?.[col.val]),
  })).filter(l => l.data && l.valor != null && l.valor !== 0 && !/pagamento recebido/i.test(l.titulo));
}
function lerDataFatura(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5).toISOString().slice(0, 10);
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  const s = String(v).trim();
  let x = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (x) return `${x[1]}-${x[2]}-${x[3]}`;
  x = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (x) return `${x[3]}-${x[2].padStart(2, '0')}-${x[1].padStart(2, '0')}`;
  return null;
}
function lerCSV(txt) {
  txt = txt.replace(/^﻿/, '');
  const prim = txt.split(/\r?\n/)[0] || '';
  const sep = (prim.match(/;/g) || []).length > (prim.match(/,/g) || []).length ? ';' : ',';
  const out = []; let lin = [], cel = '', q = false;
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (q) { if (c === '"' && txt[i + 1] === '"') { cel += '"'; i++; } else if (c === '"') q = false; else cel += c; }
    else if (c === '"') q = true;
    else if (c === sep) { lin.push(cel); cel = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && txt[i + 1] === '\n') i++; lin.push(cel); out.push(lin); lin = []; cel = ''; }
    else cel += c;
  }
  if (cel || lin.length) { lin.push(cel); out.push(lin); }
  return out;
}

// Casa fatura × painel. Retorna { ok:[{f,r}], quase:[{f,r}], soFatura:[{f, viz}], soPainel:[r] }
function casarFatura(linhas, doMes, vizinhos) {
  const F = linhas.map((f, i) => ({ ...f, i }));
  const livres = new Set(doMes.map(r => r.id));
  const dias = (f, r) => r.data_compra ? Math.abs(Date.parse(f.data) - Date.parse(r.data_compra)) / 864e5 : 999;
  const ok = [], quase = [];
  const passada = (tol, destino) => {
    // ordem: linhas com menos candidatos primeiro (evita "roubar" o par de outra)
    const pend = F.filter(f => !f.par).map(f => ({ f, n: doMes.filter(r => livres.has(r.id) && Math.abs(num(r.valor_parcela) - f.valor) <= tol).length }))
      .filter(x => x.n).sort((a, b) => a.n - b.n);
    for (const { f } of pend) {
      const c = doMes.filter(r => livres.has(r.id) && Math.abs(num(r.valor_parcela) - f.valor) <= tol)
        .sort((a, b) => Math.abs(num(a.valor_parcela) - f.valor) - Math.abs(num(b.valor_parcela) - f.valor) || dias(f, a) - dias(f, b));
      if (!c.length) continue;
      f.par = c[0]; livres.delete(c[0].id); destino.push({ f, r: c[0] });
    }
  };
  passada(0.005, ok);
  passada(TOL_QUASE, quase);
  const usadosViz = new Set();
  const soFatura = F.filter(f => !f.par).map(f => {
    const viz = vizinhos.filter(r => !usadosViz.has(r.id) && Math.abs(num(r.valor_parcela) - f.valor) < 0.005)
      .sort((a, b) => dias(f, a) - dias(f, b))[0] || null;
    if (viz) usadosViz.add(viz.id);
    return { f, viz };
  });
  const soPainel = doMes.filter(r => livres.has(r.id));
  return { ok, quase, soFatura, soPainel };
}

async function mostrarConferencia() {
  const { cartao, am, arquivo, linhas } = _conf;
  const painel = await selectTodos(() => sb.from('cartoes').select('*').eq('cartao', cartao)
    .gte('ano_mes', somaMes(am, -1)).lte('ano_mes', somaMes(am, 1)).order('data_compra').order('id'));
  const doMes = painel.filter(r => r.ano_mes === am), vizinhos = painel.filter(r => r.ano_mes !== am);
  const res = casarFatura(linhas, doMes, vizinhos);
  const totF = linhas.reduce((a, l) => a + l.valor, 0), totP = doMes.reduce((a, r) => a + num(r.valor_parcela), 0);
  const dif = Math.round((totP - totF) * 100) / 100;
  const pont = linhas.length ? Math.round(res.ok.length / linhas.length * 100) : 0;
  const prox = somaMes(am, 1);
  const parcTxt = r => num(r.total_parcelas) > 1 ? ` · ${r.parcela_atual}/${r.total_parcelas}` : '';
  const ladoF = f => `<div class="cf-lado"><small>${dataBR(f.data)}</small> ${esc(f.titulo)} <b>${fmt(f.valor)}</b></div>`;
  const ladoP = r => `<div class="cf-lado"><small>${dataBR(r.data_compra)}</small> ${esc(r.descricao || r.categoria)}${parcTxt(r)} <b>${fmt(r.valor_parcela)}</b>
    ${r.conferido ? '<span class="tag-conf">✓</span>' : ''}</div>`;
  const naoConf = [...res.ok, ...res.quase].filter(x => !x.r.conferido).length;

  const sec = (cls, tit, n, corpo, aberto = true) => n ? `<details class="cf-sec ${cls}" ${aberto ? 'open' : ''}><summary>${tit} <span>${n}</span></summary>${corpo}</details>` : '';
  const m = abrirModal({
    titulo: `🔎 Conferência · ${esc(nomeCartao(cartao))} · fatura de ${nomeMes(am)}`, largura: 940,
    corpo: `
      <div class="lanc-resumo">
        <div class="lanc-chip"><span>Fatura do banco</span><b>${fmt(totF)}</b><small>${linhas.length} lançamentos</small></div>
        <div class="lanc-chip"><span>Painel</span><b>${fmt(totP)}</b><small>${doMes.length} lançamentos</small></div>
        <div class="lanc-chip ${Math.abs(dif) < 0.005 ? 'c-ok' : 'c-pend'}"><span>Diferença (painel − banco)</span><b>${fmt(dif)}</b></div>
        <div class="lanc-chip ${pont === 100 ? 'c-ok' : ''}"><span>Pontuação</span><b>${pont}%</b><small>${res.ok.length} de ${linhas.length} batem</small></div>
      </div>
      <p class="lista-dica">Arquivo: ${esc(arquivo)}. Comparação pelo <b>valor</b>; a data só desempata (parcelas vêm com a data da cobrança).
        ${Math.abs(dif) < 0.005 && !res.soFatura.length && !res.soPainel.length && !res.quase.length ? '<b>Tudo certo — painel e banco batem.</b>' : ''}</p>
      ${sec('cf-quase', '≈ Quase iguais (centavos de diferença)', res.quase.length, res.quase.map(({ f, r }, k) => `<div class="cf-row">
          ${ladoF(f)}<div class="cf-seta">≈</div>${ladoP(r)}
          <div class="cf-acoes"><button class="btn btn-sm" data-acao="corrigir" data-k="${k}">Corrigir painel p/ ${fmt(f.valor)}</button></div></div>`).join(''))}
      ${sec('cf-sofat', '➕ Só na fatura do banco (falta no painel)', res.soFatura.length, res.soFatura.map(({ f, viz }, k) => `<div class="cf-row">
          ${ladoF(f)}<div class="cf-seta">→</div>
          <div class="cf-lado cf-sug">${viz ? `Está na fatura de <b>${nomeMes(viz.ano_mes)}</b>: ${esc(viz.descricao || '')}${parcTxt(viz)}` : 'Não encontrado no painel'}</div>
          <div class="cf-acoes">${viz ? `<button class="btn btn-sm btn-pri" data-acao="trazer" data-k="${k}">Trazer p/ ${nomeMes(am).split(' ')[0]}</button>` : ''}
            <button class="btn btn-sm ${viz ? '' : 'btn-pri'}" data-acao="lancar" data-k="${k}">＋ Lançar</button></div></div>`).join(''))}
      ${sec('cf-sopai', '➖ Só no painel (o banco não cobrou nesta fatura)', res.soPainel.length, res.soPainel.map((r, k) => {
          const sug = faturaSugerida(cartao, r.data_compra);
          const dica = sug && sug > am && num(r.parcela_atual) <= 1 ? `<small class="dica-alerta">pela data, é da fatura de ${nomeMes(sug)}</small>` : '';
          return `<div class="cf-row">${ladoP(r)}${dica}
          <div class="cf-acoes"><button class="btn btn-sm btn-pri" data-acao="proxima" data-k="${k}">→ ${nomeMes(prox).split(' ')[0]}${num(r.total_parcelas) > 1 ? ' (e próximas)' : ''}</button>
            <button class="btn btn-sm" data-acao="editar" data-k="${k}">✎</button></div></div>`; }).join(''))}
      ${sec('cf-ok', '✅ Conferidos (valor idêntico)', res.ok.length, res.ok.map(({ f, r }) => `<div class="cf-row">${ladoF(f)}<div class="cf-seta">=</div>${ladoP(r)}</div>`).join(''), false)}`,
    botoes: [{ rotulo: 'Fechar' }, { rotulo: '↺ Outro arquivo', acao: async () => abrirConferir(am) },
      ...(naoConf ? [{ rotulo: `✓ Marcar ${naoConf} como conferido(s)`, classe: 'btn-pri', acao: async () => {
        const ids = [...res.ok, ...res.quase].filter(x => !x.r.conferido).map(x => x.r.id);
        for (let i = 0; i < ids.length; i += 100) {
          const { error } = await sb.from('cartoes').update({ conferido: true, conferido_em: new Date().toISOString() }).in('id', ids.slice(i, i + 100));
          if (error) throw new Error(/conferido/.test(error.message) ? `Falta rodar o script ${SCRIPT_SQL} no Supabase` : error.message);
        }
        aviso(`${ids.length} lançamento(s) marcados como conferidos`); depois();
      } }] : [])],
  });
  const depois = async () => { await mostrarConferencia(); render(); };
  const agir = fn => async e => {
    const b = e.currentTarget; b.disabled = true;
    try { await fn(+b.dataset.k); } catch (err) { console.error(err); aviso(err.message || 'Erro', 'erro'); b.disabled = false; }
  };
  const on = (acao, fn) => m.querySelectorAll(`[data-acao="${acao}"]`).forEach(b => b.addEventListener('click', agir(fn)));
  on('corrigir', async k => {
    const { f, r } = res.quase[k];
    const { error } = await sb.from('cartoes').update({ valor_parcela: f.valor,
      valor_total: num(r.total_parcelas) > 1 ? r.valor_total : f.valor }).eq('id', r.id);
    if (error) throw error;
    aviso(`Valor corrigido para ${fmt(f.valor)}`); await depois();
  });
  on('trazer', async k => {
    const { viz } = res.soFatura[k];
    const n = await moverCompra(viz, am, true);
    aviso(n > 1 ? `${n} parcelas trazidas (a partir de ${nomeMes(am)})` : `Trazida para ${nomeMes(am)}`); await depois();
  });
  on('lancar', async k => {
    const { f } = res.soFatura[k];
    const p = f.titulo.match(/parcela\s*(\d+)\s*\/\s*(\d+)/i);
    formCompraNova(am, { cartao, data_compra: f.data, fatura: am, valor: f.valor,
      descricao: f.titulo.replace(/\s*-\s*parcela\s*\d+\s*\/\s*\d+/i, '').trim(),
      parcela_atual: p ? +p[1] : 1, total_parcelas: p ? +p[2] : 1 }, depois);
  });
  on('proxima', async k => {
    const r = res.soPainel[k];
    const n = await moverCompra(r, prox, true);
    aviso(n > 1 ? `${n} parcelas movidas (a partir de ${nomeMes(prox)})` : `Movida para a fatura de ${nomeMes(prox)}`); await depois();
  });
  on('editar', async k => formCompraEditar(am, res.soPainel[k], depois));
}

// ═══ SALÁRIOS ═════════════════════════════════════════════════════════════════
function renderSalarios(el, am, editavel) {
  const rows = _dados.salarios;
  const bruto = rows.reduce((a, r) => a + num(r.valor_bruto), 0);
  const liq = rows.reduce((a, r) => a + num(r.valor_liquido ?? r.valor_bruto), 0);
  const rec = rows.filter(r => r.recebido === 'SIM').reduce((a, r) => a + num(r.valor_liquido ?? r.valor_bruto), 0);
  const TXT = ['descricao', 'tipo_provento', 'responsavel', 'conta_destino', 'observacao'], VAL = ['valor_bruto', 'valor_liquido'];
  const metaS = r => [r.tipo_provento, r.responsavel, num(r.descontos) ? `bruto ${fmt(r.valor_bruto)} − ${fmt(r.descontos)}` : null, r.conta_destino]
    .filter(Boolean).map(esc).join(' · ');
  el.innerHTML = `
    <div class="lanc-resumo">${chip('Bruto', bruto)}${chip('Líquido', liq)}${chip('Recebido', rec, 'c-ok')}${chip('A receber', liq - rec, 'c-pend')}</div>
    ${editavel ? `<div class="lanc-acoes">
      <button class="btn btn-pri" id="btnNovoS">＋ Novo provento</button>
      <button class="btn" id="btnCopiarS">⧉ Copiar de ${nomeMes(somaMes(am, -1))}</button>
    </div>` : ''}
    ${buscaBarHTML('Buscar por descrição ou valor')}
    <div id="lancListaWrap"></div>`;

  const wrap = document.getElementById('lancListaWrap');
  const desenhar = async () => {
    if (_busca.todos) {
      const lista = _busca.texto.trim() ? (await linhasTodosMeses('salarios')).filter(r => casaBusca(r, _busca.texto, TXT, VAL)) : [];
      wrap.innerHTML = `<div class="lanc-lista">${listaTodosMesesHTML(lista, { titulo: r => r.descricao || r.tipo_provento,
        valor: r => r.valor_liquido ?? r.valor_bruto, status: 'recebido', statusCampo: 'recebido', meta: metaS })}</div>`;
      ligarIrMes(wrap);
      return mostrarResultado(lista.length, lista.reduce((a, r) => a + num(r.valor_liquido ?? r.valor_bruto), 0), true);
    }
    const f = rows.filter(r => casaBusca(r, _busca.texto, TXT, VAL));
    wrap.innerHTML = `<div class="lanc-lista">${f.map(r => itemHTML({
      id: r.id, titulo: r.descricao || r.tipo_provento, valor: r.valor_liquido ?? r.valor_bruto, status: r.recebido, statusCampo: 'recebido', editavel, meta: metaS(r),
    })).join('') || '<p class="lanc-vazio">Nenhum provento encontrado</p>'}</div>`;
    ligarItens(wrap, 'salarios', f, {
      onEditar: r => formSalario(am, r),
      onExcluir: r => excluirSimples('salarios', r, r.descricao || r.tipo_provento),
    });
    mostrarResultado(f.length, f.reduce((a, r) => a + num(r.valor_liquido ?? r.valor_bruto), 0), false);
  };
  ligarBusca(desenhar);
  desenhar();
  document.getElementById('btnNovoS')?.addEventListener('click', () => formSalario(am));
  document.getElementById('btnCopiarS')?.addEventListener('click', () => copiarSalarios(am));
}

function formSalario(am, r = null) {
  const v = r || { tipo_provento: 'Salário', responsavel: 'David', recebido: 'NÃO', descontos: 0 };
  const m = abrirModal({
    titulo: r ? 'Editar provento' : `Novo provento · ${nomeMes(am)}`,
    corpo: `<form class="fgrid" onsubmit="return false">
      ${campo('Tipo *', selectLista('tipo_provento', 'tipo_provento', v.tipo_provento, { obrig: true }))}
      ${campo('Descrição', inpTxt('descricao', v.descricao, 'Ex.: Salário David — Dia 15'))}
      ${campo('Responsável *', selectLista('responsavel', 'responsavel', v.responsavel, { obrig: true }))}
      ${campo('Valor bruto (R$) *', inpValor('valor_bruto', v.valor_bruto))}
      ${campo('Descontos (R$)', inpValor('descontos', v.descontos))}
      ${campo('Valor líquido', `<input type="text" id="fLiq" disabled>`)}
      ${campo('Recebido?', selSimNao('recebido', v.recebido))}
      ${campo('Data do recebimento', inpData('data_recebto', v.data_recebto))}
      ${campo('Conta destino', selectLista('cartao', 'conta_destino', v.conta_destino))}
      ${campo('Observação', inpTxt('observacao', v.observacao), 'fspan')}
    </form>`,
    botoes: [{ rotulo: 'Cancelar' }, { rotulo: r ? 'Salvar' : 'Adicionar', classe: 'btn-pri', acao: async fechar => {
      const o = lerForm(m.querySelector('form'));
      o.valor_bruto = parseValor(o.valor_bruto); o.descontos = parseValor(o.descontos) || 0;
      exigir(o, [['tipo_provento','Tipo'], ['responsavel','Responsável'], ['valor_bruto','Valor bruto']]);
      o.valor_liquido = Math.round((o.valor_bruto - o.descontos) * 100) / 100;
      if (o.recebido === 'SIM' && !o.data_recebto) o.data_recebto = hoje();
      ['descricao','data_recebto','conta_destino','observacao'].forEach(k => { if (o[k] === '') o[k] = null; });
      const q = r ? sb.from('salarios').update(o).eq('id', r.id) : sb.from('salarios').insert({ ...base(am), ...o });
      const { error } = await q;
      if (error) throw error;
      fechar(); aviso(r ? 'Provento atualizado' : 'Provento adicionado'); await render();
    } }],
  });
  ligarSelectsLista(m);
  const f = m.querySelector('form');
  const liq = () => { const b = parseValor(f.valor_bruto.value) || 0, d = parseValor(f.descontos.value) || 0; m.querySelector('#fLiq').value = fmt(b - d); };
  f.addEventListener('input', liq); liq();
}

async function copiarSalarios(am) {
  const ant = somaMes(am, -1);
  const prev = await selectTodos(() => sb.from('salarios').select('*').eq('ano_mes', ant).order('id'));
  const chave = r => `${r.tipo_provento}|${(r.descricao||'').trim().toLowerCase()}|${r.responsavel}`;
  const ja = new Set(_dados.salarios.map(chave));
  const novos = prev.filter(r => !ja.has(chave(r)) && (r.tipo_provento || r.descricao));
  if (!prev.length) return aviso(`${nomeMes(ant)} não tem proventos`, 'erro');
  if (!novos.length) return aviso('Todos os proventos do mês anterior já estão neste mês');
  const lista = novos.map(r => `• ${esc(r.descricao || r.tipo_provento)} — ${fmt(r.valor_bruto)}`).join('<br>');
  if (!await confirmar(`Copiar <b>${novos.length}</b> provento(s) de ${nomeMes(ant)} para ${nomeMes(am)}, como <b>a receber</b>, com os mesmos valores:<br><small>${lista}</small>`, { rotulo: 'Copiar' })) return;
  const linhas = novos.map(r => ({ ...base(am), tipo_provento: r.tipo_provento, descricao: r.descricao, responsavel: r.responsavel,
    valor_bruto: r.valor_bruto, descontos: r.descontos || 0, valor_liquido: r.valor_liquido ?? r.valor_bruto,
    recebido: 'NÃO', conta_destino: r.conta_destino, observacao: r.observacao }));
  const { error } = await sb.from('salarios').insert(linhas);
  if (error) return aviso(error.message, 'erro');
  aviso(`${linhas.length} provento(s) copiado(s)`); await render();
}

// ═══ LISTAS ═══════════════════════════════════════════════════════════════════
async function renderListas(el) {
  const todas = await carregarListas(true);
  const doTipo = todas.filter(r => r.tipo === _tipoLista)
    .sort((a, b) => (b.ativo - a.ativo) || (a.ordem ?? 999) - (b.ordem ?? 999) || a.valor.localeCompare(b.valor, 'pt-BR'));
  el.innerHTML = `
    <div class="lista-tipos">${Object.entries(TIPOS_LISTA).map(([k, l]) =>
      `<button class="stab ${k === _tipoLista ? 'active' : ''}" data-t="${k}">${l} <span class="lanc-n">${todas.filter(r => r.tipo === k && r.ativo).length}</span></button>`).join('')}</div>
    <div class="lanc-acoes">
      <input type="text" id="novaOp" class="srch" style="width:240px" placeholder="Nova opção de ${esc(TIPOS_LISTA[_tipoLista])}" maxlength="80">
      <button class="btn btn-pri" id="btnAddOp">＋ Adicionar</button>
    </div>
    <p class="lista-dica">Renomear muda só a lista (lançamentos antigos continuam com o nome antigo). "Ocultar" tira a opção dos formulários sem apagar nada.</p>
    <div class="lanc-lista">${doTipo.map(r => `
      <div class="lanc-item lista-item ${r.ativo ? '' : 'inativo'}" data-id="${r.id}">
        <div class="li-info"><div class="li-tit">${esc(r.valor)}</div>
          <div class="li-meta">${r.ativo ? 'Ativa' : 'Oculta'}${r.criado_por && r.criado_por !== 'sistema' ? ' · criada por ' + esc(r.criado_por.split('@')[0]) : ''}</div></div>
        <div class="li-acoes">
          <button class="li-btn" data-a="renomear" title="Renomear" aria-label="Renomear">✎</button>
          <button class="btn btn-sm" data-a="ativo">${r.ativo ? 'Ocultar' : 'Reativar'}</button>
          ${_admin ? `<button class="li-btn perigo" data-a="excluir" title="Excluir" aria-label="Excluir">🗑</button>` : ''}
        </div>
      </div>`).join('') || '<p class="lanc-vazio">Lista vazia</p>'}</div>`;

  el.querySelectorAll('.lista-tipos .stab').forEach(b => b.addEventListener('click', () => { _tipoLista = b.dataset.t; renderListas(el); }));
  const add = async () => {
    const inp = document.getElementById('novaOp');
    try { const v = await novaOpcao(_tipoLista, inp.value); aviso(`"${v}" adicionado`); renderListas(el); }
    catch (e) { aviso(e.message, 'erro'); }
  };
  document.getElementById('btnAddOp').addEventListener('click', add);
  document.getElementById('novaOp').addEventListener('keydown', e => { if (e.key === 'Enter') add(); });
  el.querySelectorAll('.lista-item').forEach(it => {
    const r = doTipo.find(x => x.id === it.dataset.id);
    it.querySelector('[data-a="ativo"]').addEventListener('click', async () => {
      const { error } = await sb.from('listas').update({ ativo: !r.ativo }).eq('id', r.id);
      if (error) return aviso(error.message, 'erro');
      renderListas(el);
    });
    it.querySelector('[data-a="renomear"]').addEventListener('click', () => {
      const m = abrirModal({ titulo: 'Renomear opção', largura: 420,
        corpo: `<form class="fgrid" onsubmit="return false">${campo('Novo nome', inpTxt('valor', r.valor), 'fspan')}</form>`,
        botoes: [{ rotulo: 'Cancelar' }, { rotulo: 'Salvar', classe: 'btn-pri', acao: async fechar => {
          const v = m.querySelector('[name=valor]').value.trim();
          if (!v) throw new Error('Digite o nome');
          const { error } = await sb.from('listas').update({ valor: v }).eq('id', r.id);
          if (error) throw error;
          fechar(); aviso('Opção renomeada'); renderListas(el);
        } }] });
    });
    it.querySelector('[data-a="excluir"]')?.addEventListener('click', async () => {
      if (!await confirmar(`Excluir a opção <b>${esc(r.valor)}</b> da lista? (Prefira "Ocultar" se ela já foi usada.)`, { rotulo: 'Excluir', perigo: true })) return;
      const { error } = await sb.from('listas').delete().eq('id', r.id);
      if (error) return aviso(error.message, 'erro');
      renderListas(el);
    });
  });
}

// ═══ BACKUP ═══════════════════════════════════════════════════════════════════
function abrirBackup() {
  const am = getMesLanc();
  const m = abrirModal({
    titulo: 'Baixar backup em Excel', largura: 460,
    corpo: `<p class="confirma-txt">Gera uma planilha no mesmo formato de hoje (Gastos, Cartões, Salários e Listas).</p>
      <form class="fgrid" onsubmit="return false">
        <label class="fspan fcheck"><input type="radio" name="esc" value="mes" checked> Só ${nomeMes(am)}</label>
        <label class="fspan fcheck"><input type="radio" name="esc" value="ano"> Ano de ${am.slice(0,4)} inteiro</label>
        <label class="fspan fcheck"><input type="radio" name="esc" value="tudo"> Tudo (todos os meses)</label>
      </form>
      <p class="lista-dica">No Chrome/Edge do computador abre a janela "Salvar como" para escolher a pasta do OneDrive. No celular vai para Downloads.
      O backup automático diário é feito pelo watcher no seu PC.</p>`,
    botoes: [{ rotulo: 'Cancelar' }, { rotulo: '⬇ Baixar', classe: 'btn-pri', acao: async fechar => {
      const tipo = m.querySelector('[name=esc]:checked').value;
      const r = await baixarBackup({ tipo, anoMes: am });
      fechar();
      if (r) aviso(`Backup gerado: ${r.nome} (${r.linhas} lançamentos)`);
    } }],
  });
}
