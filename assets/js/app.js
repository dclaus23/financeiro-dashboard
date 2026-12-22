import { sb, getMesesDisponiveis, montarSelecao } from './supabase-client.js';
import { mesNome, killCharts, isHidden, setHideValues } from './utils.js';
import { render as renderP1 } from './p1-gastos.js';
import { render as renderP2 } from './p2-cartoes.js';
import { render as renderP3 } from './p3-carteira.js';
import { render as renderP4 } from './p4-lancamentos.js';
import { render as renderP5 } from './p5-dizimo.js';
import { render as renderP6 } from './p6-estudo.js';
import { render as renderP7, pendencias as pendenciasCaixinha } from './p7-caixinha.js';

// Páginas de lançamento têm seletor de mês próprio (qualquer mês, inclusive futuros)
const PAGINAS_LANC = ['p4', 'p5', 'p6', 'p7'];

let _disponiveis = [];    // 'AAAA-MM' com dados para a página atual
let _ano  = null;         // 'AAAA'
let _mes  = null;         // 'AAAA-MM' | 'ano' (= ano inteiro)
let _page      = 'p1';
let _user      = null;

// ─── Boot ─────────────────────────────────────────────────────────────────────
async function boot() {
  setDot('spin', 'Verificando sessão...');
  atualizarBotaoOlho();

  // Autenticação
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    showLogin();
    return;
  }
  _user = session.user;
  await afterLogin();
}

async function afterLogin() {
  setDot('spin', 'Carregando períodos...');
  document.getElementById('loginModal')?.remove();
  document.getElementById('appShell').style.display = 'block';

  window.atualizarAlertaCaixinha();
  try {
    await carregarDisponiveis();
    if (!_disponiveis.length) {
      setDot('err', 'Sem dados — execute o ETL primeiro');
      showNoData();
      return;
    }
    setDot('ok', 'Conectado');
    await renderPage();
  } catch(err) {
    setDot('err', err.message);
    console.error(err);
  }
}

// ─── Login ────────────────────────────────────────────────────────────────────
function showLogin() {
  document.getElementById('appShell').style.display = 'none';
  document.getElementById('loginModal').style.display = 'flex';
}

document.getElementById('loginForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  const email = document.getElementById('loginEmail').value;
  const pass  = document.getElementById('loginPass').value;
  const btn   = document.getElementById('loginBtn');

  btn.textContent = 'Entrando...'; btn.disabled = true;
  const { error } = await sb.auth.signInWithPassword({ email, password: pass });
  if (error) {
    document.getElementById('loginError').textContent = error.message;
    btn.textContent = 'Entrar'; btn.disabled = false;
  } else {
    const { data: { session } } = await sb.auth.getSession();
    _user = session.user;
    await afterLogin();
  }
});

// ─── Filtros de período: Ano + Mês ────────────────────────────────────────────
// Busca os meses com dados para a página atual e ajusta a seleção para algo
// que exista nela (ex.: Carteira tem meses da B3 que Gastos não tem).
async function carregarDisponiveis() {
  _disponiveis = await getMesesDisponiveis(_page);
  if (!_disponiveis.length) { buildPeriodBar(); return; }
  const anos = _anos();
  if (!_ano || !anos.includes(_ano)) {
    // Padrão: o mês atual do calendário. Como já existem meses futuros no banco
    // (parcelas de cartão projetadas), "o último mês carregado" não serve mais.
    // Se o mês atual não tiver dados, usa o mês carregado mais próximo antes dele.
    const d = new Date();
    const atual = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const alvo = _disponiveis.includes(atual) ? atual
      : (_disponiveis.filter(m => m <= atual).at(-1) || _disponiveis[0]);
    _ano = alvo.slice(0, 4);
    _mes = alvo;
  } else if (_mes !== 'ano' && !_disponiveis.includes(_mes)) {
    _mes = _escolherMes(_ano, _mes);
  }
  buildPeriodBar();
}

const _anos = () => [...new Set(_disponiveis.map(p => p.split('-')[0]))].sort();
const _mesesDoAno = ano => _disponiveis.filter(p => p.startsWith(ano + '-'));

// Ao trocar de ano: mantém "ano inteiro"; senão tenta o mesmo mês, senão o mais recente.
function _escolherMes(ano, mesAtual) {
  if (mesAtual === 'ano') return 'ano';
  const meses = _mesesDoAno(ano);
  const mesmoNum = mesAtual ? `${ano}-${mesAtual.split('-')[1]}` : null;
  return meses.includes(mesmoNum) ? mesmoNum : meses.at(-1);
}

function buildPeriodBar() {
  const el = document.getElementById('periodBtns');
  if (!_disponiveis.length) { el.innerHTML = ''; document.getElementById('pbarRight').textContent = ''; return; }
  const meses = _mesesDoAno(_ano);

  el.innerHTML = `
    <select class="pfsel" id="anoSelect" onchange="window.setAno(this.value)" title="Ano">
      ${_anos().map(a => `<option value="${a}" ${a===_ano?'selected':''}>${a}</option>`).join('')}
    </select>
    <select class="pfsel" id="mesSelect" onchange="window.setMes(this.value)" title="Mês">
      <option value="ano" ${_mes==='ano'?'selected':''}>Ano inteiro</option>
      ${meses.map(p => `<option value="${p}" ${_mes===p?'selected':''}>${mesNome(p)}</option>`).join('')}
    </select>`;

  const ultimo = _disponiveis.at(-1);
  document.getElementById('pbarRight').textContent =
    `${meses.length} mês(es) carregados em ${_ano} · último: ${mesNome(ultimo)} ${ultimo.split('-')[0]}`;
}

window.setAno = async (ano) => {
  _mes = _escolherMes(ano, _mes);
  _ano = ano;
  buildPeriodBar();
  killCharts();
  await renderPage();
};

window.setMes = async (mes) => {
  _mes = mes;
  killCharts();
  await renderPage();
};

// ─── Navegação de páginas ─────────────────────────────────────────────────────
window.setPage = async (page, el) => {
  _page = page;
  document.querySelectorAll('.pg').forEach(b => b.classList.remove('active'));
  el.classList.add('active');
  document.getElementById('hdPage').textContent = el.textContent.trim();
  window.toggleMenu(false);
  window.scrollTo({ top: 0 });
  document.querySelectorAll('.page-content').forEach(d => d.style.display = 'none');
  document.getElementById(page).style.display = 'block';
  killCharts();
  setDot('spin', 'Carregando...');
  if (!PAGINAS_LANC.includes(page)) { try { await carregarDisponiveis(); } catch (err) { console.error(err); } }
  await renderPage();
};

async function renderPage() {
  setDot('spin', 'Carregando...');
  document.body.classList.toggle('pag-lanc', PAGINAS_LANC.includes(_page));
  if (PAGINAS_LANC.includes(_page)) {
    try { await ({ p4: renderP4, p5: renderP5, p6: renderP6, p7: renderP7 }[_page])(); setDot('ok', 'Atualizado'); }
    catch (err) { setDot('err', 'Erro ao carregar'); console.error(err); }
    return;
  }
  try {
    if (!_disponiveis.length) { setDot('err', 'Sem dados para esta página'); _semDadosPagina(); return; }
    const sel = montarSelecao(_ano, _mes === 'ano' ? null : _mes, _disponiveis);
    if (_page === 'p1') await renderP1(sel);
    else if (_page === 'p2') await renderP2(sel);
    else await renderP3(sel);
    setDot('ok', 'Atualizado');
  } catch(err) {
    setDot('err', 'Erro ao carregar');
    console.error(err);
  }
}

// ─── Menu hambúrguer (celular) ─────────────────────────────────────────────────
window.toggleMenu = (abrir) => {
  const nav = document.getElementById('pagesNav');
  const btn = document.getElementById('btnMenu');
  const aberto = typeof abrir === 'boolean' ? abrir : !nav.classList.contains('open');
  nav.classList.toggle('open', aberto);
  document.getElementById('menuBackdrop').classList.toggle('open', aberto);
  btn.classList.toggle('open', aberto);
  btn.setAttribute('aria-expanded', String(aberto));
  btn.setAttribute('aria-label', aberto ? 'Fechar menu' : 'Abrir menu');
};
document.addEventListener('keydown', e => { if (e.key === 'Escape') window.toggleMenu(false); });

// ─── Modo privacidade (ocultar valores) ────────────────────────────────────────
function atualizarBotaoOlho() {
  const btn = document.getElementById('btnEye');
  if (!btn) return;
  btn.textContent = isHidden() ? '🙈' : '👁';
  btn.title = isHidden() ? 'Mostrar valores' : 'Ocultar valores (em toda a tela)';
  btn.classList.toggle('on', isHidden());
}

window.toggleHideValues = async () => {
  setHideValues(!isHidden());
  atualizarBotaoOlho();
  killCharts();
  await renderPage();
};

// ─── Helpers ─────────────────────────────────────────────────────────────────
function setDot(s, t) {
  const d = document.getElementById('statusDot');
  d.className = 'dot' + (s==='spin'?' spin':s==='err'?' err':'');
  document.getElementById('statusTxt').textContent = t;
}

function _semDadosPagina() {
  document.getElementById(_page).innerHTML = `
    <div class="center-state">
      <div class="ico">📂</div>
      <h2>Nenhum mês carregado para esta página</h2>
      <p>Assim que o ETL enviar os dados, os períodos aparecem no filtro.</p>
    </div>`;
}

function showNoData() {
  document.getElementById('p1').innerHTML = `
    <div class="center-state">
      <div class="ico">📂</div>
      <h2>Nenhum dado encontrado</h2>
      <p>Execute o ETL para carregar os arquivos Excel do OneDrive para o Supabase.</p>
      <code style="background:var(--surf);padding:8px 16px;border-radius:8px;font-size:12px;margin-top:8px">
        cd etl && node load-all.js
      </code>
    </div>`;
}

// Escuta atualizações em tempo real do Supabase
sb.channel('mudancas')
  .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'arquivos_processados' },
    async () => {
      console.log('Novo arquivo detectado no banco — atualizando períodos...');
      await carregarDisponiveis();
    })
  .subscribe();

// Bolinha vermelha no menu 🐷 quando a conta da semana (ou alguma atrasada) está pendente
window.atualizarAlertaCaixinha = async () => {
  const n = await pendenciasCaixinha();
  const b = document.getElementById('pgCaixinha');
  if (b) { b.classList.toggle('tem-alerta', n > 0); b.title = n ? `${n} conta(s) da caixinha pendente(s)` : ''; }
  document.getElementById('btnMenu')?.classList.toggle('tem-alerta', n > 0);
};

boot();
