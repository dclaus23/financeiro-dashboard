// ─── Componentes de interface para os formulários (Lançamentos e Dízimo) ──────
import { sb, selectTodos } from './supabase-client.js';

// Mês a partir do qual o painel é a fonte oficial dos lançamentos.
// Meses anteriores vieram das planilhas e ficam só para consulta.
export const CORTE_PAINEL = '2026-12';

const MESES = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
export const nomeMes = am => am ? `${MESES[+am.split('-')[1] - 1]} ${am.split('-')[0]}` : '';
export const somaMes = (am, n) => {
  const [a, m] = am.split('-').map(Number);
  const t = (m - 1) + n;
  return `${a + Math.floor(t / 12)}-${String((t % 12 + 12) % 12 + 1).padStart(2, '0')}`;
};
export const mesAtualCal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
export const podeEditarMes = am => am >= CORTE_PAINEL;

// ─── Mês de trabalho (compartilhado entre Lançamentos e Dízimo) ───────────────
let _mesLanc = null;
export const getMesLanc = () => {
  if (!_mesLanc) { const atual = mesAtualCal(); _mesLanc = atual > CORTE_PAINEL ? atual : CORTE_PAINEL; }
  return _mesLanc;
};
export const setMesLanc = am => { _mesLanc = am; };

export function seletorMesHTML(id) {
  const am = getMesLanc();
  return `<div class="mes-nav" id="${id}">
    <button class="mes-btn" data-d="-1" aria-label="Mês anterior">‹</button>
    <span class="mes-lbl">${nomeMes(am)}</span>
    <button class="mes-btn" data-d="1" aria-label="Próximo mês">›</button>
  </div>`;
}
export function ligarSeletorMes(id, onChange) {
  document.querySelectorAll(`#${id} .mes-btn`).forEach(b => b.addEventListener('click', () => {
    setMesLanc(somaMes(getMesLanc(), +b.dataset.d));
    onChange();
  }));
}

// ─── Escape de HTML ───────────────────────────────────────────────────────────
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));

// ─── Valores em reais: aceita "1.234,56", "1234,56", "1234.56", "-92,50" ──────
export function parseValor(txt) {
  if (txt == null) return null;
  let s = String(txt).trim().replace(/[R$\s]/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return isFinite(n) ? Math.round(n * 100) / 100 : null;
}
export const valorInput = v => v == null || v === '' ? '' :
  Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ─── Avisos (toast) ───────────────────────────────────────────────────────────
export function aviso(msg, tipo = 'ok') {
  let box = document.getElementById('toastBox');
  if (!box) { box = document.createElement('div'); box.id = 'toastBox'; document.body.appendChild(box); }
  const t = document.createElement('div');
  t.className = `toast toast-${tipo}`;
  t.textContent = msg;
  box.appendChild(t);
  setTimeout(() => t.classList.add('saindo'), 3200);
  setTimeout(() => t.remove(), 3700);
}

// ─── Modal genérico ───────────────────────────────────────────────────────────
// abrirModal({ titulo, corpo (HTML), botoes:[{rotulo, classe, acao:async(fechar)=>{}}] })
export function abrirModal({ titulo, corpo, botoes = [], largura = 560 }) {
  fecharModal();
  const wrap = document.createElement('div');
  wrap.className = 'modal-bg';
  wrap.id = 'modalBg';
  wrap.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTit" style="max-width:${largura}px">
      <div class="modal-hd"><h3 id="modalTit">${titulo}</h3>
        <button class="modal-x" aria-label="Fechar">✕</button></div>
      <div class="modal-bd">${corpo}</div>
      <div class="modal-ft">${botoes.map((b, i) => `<button class="btn ${b.classe || ''}" data-i="${i}">${b.rotulo}</button>`).join('')}</div>
    </div>`;
  document.body.appendChild(wrap);
  document.body.classList.add('modal-aberto');
  const fechar = () => fecharModal();
  wrap.querySelector('.modal-x').addEventListener('click', fechar);
  wrap.addEventListener('mousedown', e => { if (e.target === wrap) fechar(); });
  wrap.querySelectorAll('.modal-ft .btn').forEach(btn => btn.addEventListener('click', async () => {
    const b = botoes[+btn.dataset.i];
    if (!b.acao) return fechar();
    btn.disabled = true;
    try { await b.acao(fechar); }
    catch (err) { console.error(err); aviso(err.message || 'Erro ao salvar', 'erro'); }
    finally { if (document.body.contains(btn)) btn.disabled = false; }
  }));
  setTimeout(() => wrap.querySelector('input:not([type=hidden]),select,textarea')?.focus(), 50);
  return wrap;
}
export function fecharModal() {
  document.getElementById('modalBg')?.remove();
  document.body.classList.remove('modal-aberto');
}
document.addEventListener('keydown', e => { if (e.key === 'Escape' && document.getElementById('modalBg')) fecharModal(); });

export function confirmar(msg, { rotulo = 'Confirmar', perigo = false } = {}) {
  return new Promise(res => {
    abrirModal({
      titulo: 'Confirmar', largura: 420,
      corpo: `<p class="confirma-txt">${msg}</p>`,
      botoes: [
        { rotulo: 'Cancelar', acao: async f => { f(); res(false); } },
        { rotulo, classe: perigo ? 'btn-perigo' : 'btn-pri', acao: async f => { f(); res(true); } },
      ],
    });
    document.querySelector('#modalBg .modal-x').addEventListener('click', () => res(false));
  });
}

// ─── Permissão de excluir (só administrador) ──────────────────────────────────
let _admin = null;
export async function ehAdmin() {
  if (_admin !== null) return _admin;
  const { data, error } = await sb.rpc('is_admin');
  _admin = !error && data === true;
  return _admin;
}

// ─── Listas (opções dos campos) ───────────────────────────────────────────────
export const TIPOS_LISTA = {
  categoria:     'Categoria',
  cartao:        'Cartão / Fonte',
  responsavel:   'Responsável',
  forma_pgto:    'Forma de pagamento',
  tipo_pgto:     'Tipo de pagamento',
  tipo_gasto:    'Tipo de gasto',
  tipo_provento: 'Tipo de provento',
  classe_ativo:  'Classe de ativo',
  corretora:     'Corretora',
  operacao:      'Operação',
};
let _listas = null;
export async function carregarListas(forcar = false) {
  if (_listas && !forcar) return _listas;
  const rows = await selectTodos(() => sb.from('listas').select('*').order('tipo').order('ordem').order('valor').order('id'));
  _listas = rows;
  return rows;
}
export const opcoes = tipo => (_listas || []).filter(r => r.tipo === tipo && r.ativo)
  .sort((a, b) => (a.ordem ?? 999) - (b.ordem ?? 999) || a.valor.localeCompare(b.valor, 'pt-BR'));

export async function novaOpcao(tipo, valor) {
  valor = (valor || '').trim();
  if (!valor) throw new Error('Digite o nome da nova opção');
  const existe = (_listas || []).find(r => r.tipo === tipo && r.valor.toLowerCase() === valor.toLowerCase());
  if (existe) {
    if (!existe.ativo) { await sb.from('listas').update({ ativo: true }).eq('id', existe.id); existe.ativo = true; }
    return existe.valor;
  }
  const { data, error } = await sb.from('listas').insert({ tipo, valor }).select().single();
  if (error) throw error;
  _listas.push(data);
  return data.valor;
}

// <select> de lista com "+ Nova…" no fim. Valor atual que não esteja na lista
// (ex.: algo antigo da planilha) também aparece, para não se perder.
export function selectLista(tipo, nome, valorAtual = '', { obrig = false, vazio = true } = {}) {
  const ops = opcoes(tipo).map(o => o.valor);
  if (valorAtual && !ops.includes(valorAtual)) ops.unshift(valorAtual);
  return `<select name="${nome}" data-lista="${tipo}" ${obrig ? 'required' : ''}>
    ${vazio ? `<option value="">${obrig ? 'Selecione…' : '—'}</option>` : ''}
    ${ops.map(v => `<option value="${esc(v)}" ${v === valorAtual ? 'selected' : ''}>${esc(v)}</option>`).join('')}
    <option value="__nova__">＋ Nova…</option>
  </select>`;
}

// Liga o "+ Nova…" de todos os selects de lista dentro de um container
export function ligarSelectsLista(container) {
  container.querySelectorAll('select[data-lista]').forEach(sel => {
    let anterior = sel.value;
    sel.addEventListener('focus', () => { anterior = sel.value; });
    sel.addEventListener('change', () => {
      if (sel.value !== '__nova__') { anterior = sel.value; return; }
      const tipo = sel.dataset.lista;
      sel.value = anterior;
      const linha = document.createElement('div');
      linha.className = 'nova-opcao';
      linha.innerHTML = `<input type="text" placeholder="Nova opção de ${esc(TIPOS_LISTA[tipo] || tipo)}" maxlength="80">
        <button type="button" class="btn btn-pri btn-sm">Adicionar</button>
        <button type="button" class="btn btn-sm">Cancelar</button>`;
      sel.insertAdjacentElement('afterend', linha);
      const inp = linha.querySelector('input');
      inp.focus();
      const salvar = async () => {
        try {
          const v = await novaOpcao(tipo, inp.value);
          const op = document.createElement('option');
          op.value = v; op.textContent = v;
          if (![...sel.options].some(o => o.value === v)) sel.insertBefore(op, sel.querySelector('option[value="__nova__"]'));
          sel.value = v; anterior = v;
          linha.remove();
          aviso(`"${v}" adicionado à lista de ${TIPOS_LISTA[tipo] || tipo}`);
        } catch (e) { aviso(e.message, 'erro'); }
      };
      linha.querySelectorAll('button')[0].addEventListener('click', salvar);
      linha.querySelectorAll('button')[1].addEventListener('click', () => linha.remove());
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); salvar(); } });
    });
  });
}

// Lê os campos de um formulário como objeto
export function lerForm(form) {
  const o = {};
  form.querySelectorAll('[name]').forEach(el => {
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else o[el.name] = el.value === '__nova__' ? '' : el.value;
  });
  return o;
}

// ─── Backup em Excel (mesmo formato da planilha) ──────────────────────────────
let _xlsxPromise = null;
export function carregarXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!_xlsxPromise) _xlsxPromise = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
    s.onload = () => res(window.XLSX);
    s.onerror = () => rej(new Error('Não foi possível carregar o gerador de Excel'));
    document.head.appendChild(s);
  });
  return _xlsxPromise;
}

const ABAS = {
  gastos: { nome: '📋 Gastos Recorrentes e Pontuai', titulo: 'GASTOS RECORRENTES E PONTUAIS',
    cols: [['Ano','ano'],['Mês','mes'],['Data','data'],['Categoria','categoria'],['Descrição','descricao'],['Responsável','responsavel'],
           ['Valor (R$)','valor'],['Pago?','pago'],['Data Pgto','data_pgto'],['Forma Pgto','forma_pgto'],['Fonte / Conta','fonte_conta'],
           ['Tipo Pgto','tipo_pgto'],['Tipo Gasto','tipo_gasto'],['Observação','observacao'],['Mês ref.','ano_mes']] },
  cartoes: { nome: '💳 Gastos com Cartões', titulo: 'GASTOS COM CARTÕES',
    cols: [['Ano','ano'],['Mês','mes'],['Data Compra','data_compra'],['Categoria','categoria'],['Ordem',null],['Descrição','descricao'],['Cartão','cartao'],
           ['Valor Parcela R$','valor_parcela'],['Parcela Atual','parcela_atual'],['Total Parcelas','total_parcelas'],['Restam','restam'],
           ['Valor Total R$','valor_total'],['Pago?','pago'],['Venc. Fatura','venc_fatura'],['Responsável','responsavel'],['Observação','observacao'],['Mês ref.','ano_mes']] },
  salarios: { nome: '💰 Salários e Proventos', titulo: 'SALÁRIOS E PROVENTOS',
    cols: [['Ano','ano'],['Mês','mes'],['Data','data'],['Tipo Provento','tipo_provento'],['Descrição','descricao'],['Responsável','responsavel'],
           ['Valor Bruto R$','valor_bruto'],['Descontos R$','descontos'],['Valor Líquido R$','valor_liquido'],['Recebido?','recebido'],
           ['Data Recebto','data_recebto'],['Conta Destino','conta_destino'],['Observação','observacao'],['Mês ref.','ano_mes']] },
};

function abaPlanilha(XLSX, def, rows) {
  const aoa = [[def.titulo], def.cols.map(c => c[0])];
  rows.forEach((r, i) => aoa.push(def.cols.map(([, k]) => k === null ? i + 1 : (r[k] ?? null))));
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = def.cols.map(([h]) => ({ wch: Math.max(10, h.length + 2) }));
  return ws;
}

// escopo: { tipo:'mes'|'ano'|'tudo', anoMes }
export async function baixarBackup(escopo) {
  const XLSX = await carregarXLSX();
  const filtro = q => escopo.tipo === 'mes' ? q.eq('ano_mes', escopo.anoMes)
    : escopo.tipo === 'ano' ? q.gte('ano_mes', escopo.anoMes.slice(0,4) + '-01').lte('ano_mes', escopo.anoMes.slice(0,4) + '-12')
    : q;
  const [g, c, s, l] = await Promise.all([
    selectTodos(() => filtro(sb.from('gastos').select('*')).order('ano_mes').order('categoria').order('id')),
    selectTodos(() => filtro(sb.from('cartoes').select('*')).order('ano_mes').order('cartao').order('data_compra').order('id')),
    selectTodos(() => filtro(sb.from('salarios').select('*')).order('ano_mes').order('id')),
    carregarListas(true),
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, abaPlanilha(XLSX, ABAS.gastos, g), ABAS.gastos.nome);
  XLSX.utils.book_append_sheet(wb, abaPlanilha(XLSX, ABAS.cartoes, c), ABAS.cartoes.nome);
  XLSX.utils.book_append_sheet(wb, abaPlanilha(XLSX, ABAS.salarios, s), ABAS.salarios.nome);
  // Listas: uma coluna por tipo, como na planilha
  const tipos = Object.keys(TIPOS_LISTA);
  const colunas = tipos.map(t => l.filter(r => r.tipo === t && r.ativo).map(r => r.valor));
  const maxL = Math.max(0, ...colunas.map(c => c.length));
  const aoa = [tipos.map(t => TIPOS_LISTA[t])];
  for (let i = 0; i < maxL; i++) aoa.push(colunas.map(c => c[i] ?? null));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), '🔧 Listas');

  const sufixo = escopo.tipo === 'mes' ? escopo.anoMes : escopo.tipo === 'ano' ? escopo.anoMes.slice(0,4) : 'completo';
  const nome = `${sufixo}_Salarios_Gastos_OsClauss_Backup.xlsx`;   // sem acento: alguns navegadores trocam o nome por "download"
  const bytes = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });

  // Chrome/Edge no computador: janela "Salvar como" (dá para escolher a pasta do OneDrive)
  if (window.showSaveFilePicker && !/Mobi|Android/i.test(navigator.userAgent)) {
    try {
      const h = await window.showSaveFilePicker({ suggestedName: nome,
        types: [{ description: 'Planilha Excel', accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] } }] });
      const w = await h.createWritable(); await w.write(blob); await w.close();
      return { nome, linhas: g.length + c.length + s.length };
    } catch (e) { if (e.name === 'AbortError') return null; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = nome;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return { nome, linhas: g.length + c.length + s.length };
}
