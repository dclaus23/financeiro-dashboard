import { sb, selectTodos } from './supabase-client.js';
import { fmt, num } from './utils.js';
import {
  CORTE_PAINEL, nomeMes, somaMes, getMesLanc, podeEditarMes, seletorMesHTML, ligarSeletorMes,
  esc, parseValor, valorInput, aviso, confirmar, ehAdmin, carregarListas, opcoes,
} from './ui.js';

// ─── Página 5 · Dízimo & Oferta ───────────────────────────────────────────────
// Para cada pessoa: valor bruto → dízimo (%) + ofertas (% variáveis), dividido
// pelos pagamentos do mês (ex.: David recebe dia 15 e dia 30 → 50% / 50%).
// "Lançar nos gastos" cria/atualiza as linhas de Dízimo/Oferta do mês.

const CATEGORIA = 'Dízimo/Oferta';
let _cfg = [];          // dizimo_config (estado editável na tela)
let _admin = false;

const r2 = v => Math.round(v * 100) / 100;
const clone = o => JSON.parse(JSON.stringify(o));

function calcular(c) {
  const bruto = num(c.bruto);
  const dizimo = r2(bruto * num(c.pct_dizimo) / 100);
  const ofertas = (c.ofertas || []).map(o => ({ ...o, valor: r2(bruto * num(o.pct) / 100) }));
  const total = r2(dizimo + ofertas.reduce((a, o) => a + o.valor, 0));
  const pags = c.pagamentos?.length ? c.pagamentos : [{ rotulo: 'Parcela única', pct: 100 }];
  // divide cada componente pelos pagamentos; o último recebe o resto dos centavos
  const dividir = v => {
    const partes = pags.map(p => r2(v * num(p.pct) / 100));
    partes[partes.length - 1] = r2(v - partes.slice(0, -1).reduce((a, x) => a + x, 0));
    return partes;
  };
  const dizP = dividir(dizimo);
  const ofP = ofertas.map(o => dividir(o.valor));
  const pagamentos = pags.map((p, i) => ({ ...p, dizimo: dizP[i], ofertas: ofP.map(x => x[i]),
    valor: r2(dizP[i] + ofP.reduce((a, x) => a + x[i], 0)) }));
  return { bruto, dizimo, ofertas, total, pagamentos, somaPct: pags.reduce((a, p) => a + num(p.pct), 0) };
}

export async function render() {
  const el = document.getElementById('p5');
  el.innerHTML = `<div style="padding:40px;text-align:center"><div class="spinner"></div></div>`;
  const am = getMesLanc(), ant = somaMes(am, -1);
  const [admin, , cfg, lanc, lancAnt, sal, gastos] = await Promise.all([
    ehAdmin(), carregarListas(),
    selectTodos(() => sb.from('dizimo_config').select('*').order('responsavel')),
    selectTodos(() => sb.from('dizimo_lancamentos').select('*').eq('ano_mes', am).order('id')),
    selectTodos(() => sb.from('dizimo_lancamentos').select('*').eq('ano_mes', ant).order('id')),
    selectTodos(() => sb.from('salarios').select('responsavel, tipo_provento, valor_bruto').eq('ano_mes', am).order('id')),
    selectTodos(() => sb.from('gastos').select('*').eq('ano_mes', am).eq('categoria', CATEGORIA).order('descricao').order('id')),
  ]);
  _admin = admin;
  const ordem = ['David', 'Vanessa', 'Matias'];
  _cfg = cfg.filter(c => c.ativo).sort((a, b) => ((ordem.indexOf(a.responsavel) + 1) || 99) - ((ordem.indexOf(b.responsavel) + 1) || 99))
    .map(c => {
      const salvo = lanc.find(l => l.responsavel === c.responsavel);
      const prev  = lancAnt.find(l => l.responsavel === c.responsavel);
      const salMes = sal.filter(s => s.responsavel === c.responsavel && (s.tipo_provento || '').toLowerCase().startsWith('sal'))
        .reduce((a, s) => a + num(s.valor_bruto), 0);
      return { ...clone(c), bruto: salvo ? num(salvo.bruto) : prev ? num(prev.bruto) : '',
               origemBruto: salvo ? 'salvo' : prev ? 'anterior' : null, salMes, salvo,
               lancados: gastos.filter(g => g.responsavel === c.responsavel) };
    });
  const editavel = podeEditarMes(am);
  const semConfig = opcoes('responsavel').map(o => o.valor).filter(v => !cfg.some(c => c.responsavel === v));

  el.innerHTML = `
  <div class="sec">
    <div class="lanc-top">
      <div>
        <div class="sec-title" style="margin-bottom:6px">Dízimo & Oferta</div>
        ${seletorMesHTML('mesLanc5')}
      </div>
      <div class="diz-total" id="dizTotal"></div>
    </div>
    ${editavel ? '' : `<div class="lanc-aviso">🔒 ${nomeMes(am)} é anterior a ${nomeMes(CORTE_PAINEL)}: dá para calcular, mas não lançar.</div>`}
    <p class="lista-dica">Calculado sobre o valor <b>bruto</b>. Ajuste os percentuais e a divisão por pagamento de cada pessoa; clique em
      <b>Salvar configuração</b> para usar nos próximos meses.</p>
    <div class="diz-grid" id="dizGrid"></div>
    ${semConfig.length ? `<div class="lanc-acoes" style="margin-top:12px">
      <select id="novaPessoa" class="pfsel">${semConfig.map(v => `<option>${esc(v)}</option>`).join('')}</select>
      <button class="btn" id="btnAddPessoa">＋ Adicionar pessoa</button></div>` : ''}
  </div>`;

  ligarSeletorMes('mesLanc5', render);
  document.getElementById('btnAddPessoa')?.addEventListener('click', async () => {
    const resp = document.getElementById('novaPessoa').value;
    const { error } = await sb.from('dizimo_config').upsert({ responsavel: resp, ativo: true }, { onConflict: 'responsavel' });
    if (error) return aviso(error.message, 'erro');
    aviso(`${resp} adicionado`); render();
  });
  _cfg.forEach((c, i) => desenharCard(i, am, editavel));
  atualizarTotal();
}

function atualizarTotal() {
  const tot = _cfg.reduce((a, c) => a + calcular(c).total, 0);
  const el = document.getElementById('dizTotal');
  if (el) el.innerHTML = `<span>Total da família no mês</span><b>${fmt(tot)}</b>`;
}

function desenharCard(i, am, editavel) {
  const grid = document.getElementById('dizGrid');
  let card = grid.querySelector(`[data-i="${i}"]`);
  if (!card) { card = document.createElement('div'); card.className = 'diz-card'; card.dataset.i = i; grid.appendChild(card); }
  const c = _cfg[i];
  const k = calcular(c);
  const lancadoTot = c.lancados.reduce((a, g) => a + num(g.valor), 0);
  const bate = Math.abs(lancadoTot - k.total) < 0.01 && c.lancados.length;
  const pctOk = Math.abs(k.somaPct - 100) < 0.01;

  card.innerHTML = `
    <div class="diz-hd">
      <h3>${esc(c.responsavel)}</h3>
      <span class="badge ${bate ? 'bg' : c.lancados.length ? 'ba' : 'bb'}">${bate ? '✓ Lançado' : c.lancados.length ? 'Lançado com outro valor' : 'Não lançado'}</span>
    </div>
    <label class="fcampo"><span>Valor bruto do mês (R$)</span>
      <input type="text" inputmode="decimal" class="diz-bruto" value="${valorInput(c.bruto)}" placeholder="0,00"></label>
    <div class="diz-hint">
      ${c.origemBruto === 'anterior' ? `Valor de ${nomeMes(somaMes(am, -1))} — confira.` : c.origemBruto === 'salvo' ? 'Valor salvo deste mês.' : ''}
      ${c.salMes ? ` Salários lançados no mês: <a href="#" class="diz-usar">${fmt(c.salMes)} (usar)</a>` : ''}
    </div>

    <div class="diz-tw"><table class="diz-tab">
      <thead><tr><th></th><th class="tr">%</th><th class="tr">No mês</th>${k.pagamentos.length > 1 ? k.pagamentos.map(p => `<th class="tr">${esc(p.rotulo)}</th>`).join('') : ''}<th></th></tr></thead>
      <tbody>
        <tr><td>Dízimo</td><td class="tr"><input class="diz-pct" data-c="dizimo" type="text" inputmode="decimal" value="${valorInput(c.pct_dizimo).replace(',00','')}"></td>
          <td class="tr bold">${fmt(k.dizimo)}</td>${k.pagamentos.length > 1 ? k.pagamentos.map(p => `<td class="tr">${fmt(p.dizimo)}</td>`).join('') : ''}<td></td></tr>
        ${k.ofertas.map((o, j) => `<tr>
          <td><input class="diz-nome" data-j="${j}" type="text" value="${esc(o.nome)}" aria-label="Nome da oferta"></td>
          <td class="tr"><input class="diz-pct" data-c="oferta" data-j="${j}" type="text" inputmode="decimal" value="${valorInput(o.pct).replace(',00','')}"></td>
          <td class="tr bold">${fmt(o.valor)}</td>${k.pagamentos.length > 1 ? k.pagamentos.map(p => `<td class="tr">${fmt(p.ofertas[j])}</td>`).join('') : ''}
          <td><button class="li-btn perigo diz-rem" data-j="${j}" title="Remover oferta" aria-label="Remover oferta">✕</button></td></tr>`).join('')}
      </tbody>
      <tfoot><tr><td>Total</td><td class="tr">${valorInput(num(c.pct_dizimo) + k.ofertas.reduce((a, o) => a + num(o.pct), 0)).replace(',00','')}%</td>
        <td class="tr">${fmt(k.total)}</td>${k.pagamentos.length > 1 ? k.pagamentos.map(p => `<td class="tr">${fmt(p.valor)}</td>`).join('') : ''}<td></td></tr></tfoot>
    </table></div>
    <button class="btn btn-sm diz-add-of">＋ Oferta</button>

    <details class="diz-pags">
      <summary>Divisão por pagamento: ${k.pagamentos.map(p => `${esc(p.rotulo)} ${valorInput(p.pct).replace(',00','')}%`).join(' · ')}
        ${pctOk ? '' : '<b class="neg"> (soma ≠ 100%)</b>'}</summary>
      ${(c.pagamentos || []).map((p, j) => `<div class="diz-pag-row">
        <input class="diz-pag-rot" data-j="${j}" type="text" value="${esc(p.rotulo)}" aria-label="Nome do pagamento">
        <input class="diz-pag-pct" data-j="${j}" type="text" inputmode="decimal" value="${valorInput(p.pct).replace(',00','')}" aria-label="Percentual"> %
        <button class="li-btn perigo diz-pag-rem" data-j="${j}" aria-label="Remover">✕</button></div>`).join('')}
      <button class="btn btn-sm diz-pag-add">＋ Pagamento</button>
    </details>

    ${c.lancados.length ? `<div class="diz-lanc"><b>Nos gastos de ${nomeMes(am)}:</b> ${c.lancados.map(g =>
      `${esc(g.descricao)} — ${fmt(g.valor)} ${g.pago === 'SIM' ? '✓' : ''}`).join(' · ')}</div>` : ''}

    <div class="diz-acoes">
      <button class="btn diz-salvar-cfg">Salvar configuração</button>
      ${editavel ? `<button class="btn btn-pri diz-lancar" ${pctOk ? '' : 'disabled'}>Lançar nos gastos de ${nomeMes(am)}</button>` : ''}
    </div>`;

  const redesenhar = () => { desenharCard(i, am, editavel); atualizarTotal(); };
  const q = s => card.querySelector(s);
  const recalc = () => { const k2 = calcular(c); atualizarTotal();
    // atualiza só os números (sem redesenhar inputs, para não perder o foco)
    const tds = card.querySelectorAll('.diz-tab tbody tr');
    tds[0].children[2].textContent = fmt(k2.dizimo);
    k2.ofertas.forEach((o, j) => { tds[j + 1].children[2].textContent = fmt(o.valor); });
    if (k2.pagamentos.length > 1) {
      k2.pagamentos.forEach((p, pi) => { tds[0].children[3 + pi].textContent = fmt(p.dizimo);
        k2.ofertas.forEach((o, j) => { tds[j + 1].children[3 + pi].textContent = fmt(p.ofertas[j]); }); });
    }
    const ft = card.querySelector('.diz-tab tfoot tr');
    ft.children[1].textContent = valorInput(num(c.pct_dizimo) + k2.ofertas.reduce((a, o) => a + num(o.pct), 0)).replace(',00','') + '%';
    ft.children[2].textContent = fmt(k2.total);
    k2.pagamentos.forEach((p, pi) => { if (k2.pagamentos.length > 1) ft.children[3 + pi].textContent = fmt(p.valor); });
  };

  q('.diz-bruto').addEventListener('input', e => { c.bruto = parseValor(e.target.value) ?? ''; recalc(); });
  q('.diz-usar')?.addEventListener('click', e => { e.preventDefault(); c.bruto = c.salMes; c.origemBruto = null; redesenhar(); });
  card.querySelectorAll('.diz-pct').forEach(inp => inp.addEventListener('input', () => {
    const v = parseValor(inp.value) ?? 0;
    if (inp.dataset.c === 'dizimo') c.pct_dizimo = v; else c.ofertas[+inp.dataset.j].pct = v;
    recalc();
  }));
  card.querySelectorAll('.diz-nome').forEach(inp => inp.addEventListener('input', () => { c.ofertas[+inp.dataset.j].nome = inp.value; }));
  card.querySelectorAll('.diz-rem').forEach(b => b.addEventListener('click', () => { c.ofertas.splice(+b.dataset.j, 1); redesenhar(); }));
  q('.diz-add-of').addEventListener('click', () => { c.ofertas.push({ nome: 'Nova oferta', pct: 0 }); redesenhar(); });
  card.querySelectorAll('.diz-pag-rot').forEach(inp => inp.addEventListener('change', () => { c.pagamentos[+inp.dataset.j].rotulo = inp.value; redesenhar(); }));
  card.querySelectorAll('.diz-pag-pct').forEach(inp => inp.addEventListener('change', () => { c.pagamentos[+inp.dataset.j].pct = parseValor(inp.value) ?? 0; redesenhar(); q('.diz-pags').open = true; }));
  card.querySelectorAll('.diz-pag-rem').forEach(b => b.addEventListener('click', () => {
    c.pagamentos.splice(+b.dataset.j, 1);
    if (!c.pagamentos.length) c.pagamentos.push({ rotulo: 'Parcela única', pct: 100 });
    redesenhar(); q('.diz-pags').open = true;
  }));
  q('.diz-pag-add').addEventListener('click', () => { c.pagamentos.push({ rotulo: `${c.pagamentos.length + 1}ª Parte`, pct: 0 }); redesenhar(); q('.diz-pags').open = true; });

  q('.diz-salvar-cfg').addEventListener('click', async () => {
    const { error } = await sb.from('dizimo_config').update({
      pct_dizimo: num(c.pct_dizimo), ofertas: c.ofertas.map(o => ({ nome: o.nome.trim() || 'Oferta', pct: num(o.pct) })),
      pagamentos: c.pagamentos.map(p => ({ rotulo: p.rotulo.trim() || 'Pagamento', pct: num(p.pct) })), atualizado_em: new Date().toISOString(),
    }).eq('responsavel', c.responsavel);
    if (error) return aviso(error.message, 'erro');
    aviso(`Configuração de ${c.responsavel} salva`);
  });
  q('.diz-lancar')?.addEventListener('click', () => lancar(c, am));
}

// Cria/atualiza as linhas de Dízimo/Oferta nos gastos do mês
async function lancar(c, am) {
  const k = calcular(c);
  if (!k.bruto && !c.lancados.length) return aviso('Informe o valor bruto', 'erro');
  const n = k.pagamentos.length;
  const desc = j => n > 1 ? `Dízimo/Oferta (${j + 1}ª Parte - ${c.responsavel})` : `Dízimo/Oferta - ${c.responsavel}`;
  const ref  = j => `dizimo:${c.responsavel}:${j + 1}`;

  // casa as linhas já existentes: primeiro pelo ref, depois as antigas (da planilha) em ordem
  const existentes = [...c.lancados];
  const alvo = k.pagamentos.map((p, j) => {
    let idx = existentes.findIndex(g => g.ref === ref(j));
    if (idx < 0) idx = existentes.findIndex(g => !g.ref);
    return idx >= 0 ? existentes.splice(idx, 1)[0] : null;
  });
  const sobras = existentes;
  const resumo = k.pagamentos.map((p, j) => `${desc(j)}: <b>${fmt(p.valor)}</b>`).join('<br>');
  if (!await confirmar(`Lançar nos gastos de ${nomeMes(am)} (Fixo, ${CATEGORIA}):<br>${resumo}
      ${sobras.length ? `<br><br>${sobras.length} linha(s) antiga(s) de ${esc(c.responsavel)} sobrando ${_admin ? 'serão excluídas' : 'ficarão como estão (só o David pode excluir)'}.` : ''}`, { rotulo: 'Lançar' })) return;

  for (let j = 0; j < n; j++) {
    const dados = { descricao: desc(j), valor: k.pagamentos[j].valor, ref: ref(j) };
    const g = alvo[j];
    const { error } = g
      ? await sb.from('gastos').update(dados).eq('id', g.id)
      : await sb.from('gastos').insert({ ano_mes: am, ano: +am.slice(0,4), mes: +am.slice(5,7), origem: 'painel',
          categoria: CATEGORIA, responsavel: c.responsavel, tipo_gasto: 'Fixo', pago: 'NÃO',
          forma_pgto: 'Pix', tipo_pgto: 'Pix', fonte_conta: 'Nu Ultravioleta (David)', ...dados });
    if (error) return aviso(error.message, 'erro');
  }
  if (sobras.length && _admin) {
    const { error } = await sb.from('gastos').delete().in('id', sobras.map(g => g.id));
    if (error) aviso(error.message, 'erro');
  }
  const { error } = await sb.from('dizimo_lancamentos').upsert({
    ano_mes: am, responsavel: c.responsavel, bruto: k.bruto, pct_dizimo: num(c.pct_dizimo),
    ofertas: k.ofertas, pagamentos: k.pagamentos.map(p => ({ rotulo: p.rotulo, pct: num(p.pct), valor: p.valor })),
    dizimo: k.dizimo, total: k.total, atualizado_em: new Date().toISOString(),
  }, { onConflict: 'ano_mes,responsavel' });
  if (error) return aviso(error.message, 'erro');
  aviso(`Dízimo/Oferta de ${c.responsavel} lançado: ${fmt(k.total)}`);
  await render();
}
