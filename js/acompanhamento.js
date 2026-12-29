// Tela do perfil "visualizador": só mostra o estágio de cada pedido, sem nenhuma ação que grave.
// Os dados vêm da função acompanhamento_pedidos (sql/perfis.sql); as tabelas são bloqueadas para este perfil no banco.
import { supabaseClient, $, escapeHtml } from './config.js';
import { FASES, rotuloFase, ordemFase } from './db.js';
import { semEnvio, entregaDe, rotuloEntrega, iconeEntrega } from './entrega.js';
import { PADROES, siteRastreio, urlRastreio } from './configuracoes.js';
import { dataBR } from './datas.js';
import { toast } from './toast.js';

const POR_VEZ = 40;
const ATUALIZAR_MS = 60000;
// Rascunho não aparece para este perfil
const ETAPAS = FASES.filter(f => f.chave !== 'rascunho');

let recentes = [];       // em andamento + encerrados há pouco
let encontrados = [];    // trazidos pela busca no banco (qualquer data)
let sites = null;
let fase = '';           // '' = todas
let limite = POR_VEZ;
let atualizadoEm = null;
let relogio = null;
let espera = null;
let nBusca = 0;
const abertos = new Set(); // pedidos com os itens à mostra

const norm = s => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const termo = () => $('acomp_busca').value.trim();

async function buscarNoBanco(busca) {
    const { data, error } = await supabaseClient.rpc('acompanhamento_pedidos', { busca });
    if (error) {
        console.error('Erro ao carregar o acompanhamento:', error.message);
        return null;
    }
    sites = data.sites || PADROES.rastreio_links;
    return data.pedidos;
}

export async function atualizarAcompanhamento() {
    const lista = await buscarNoBanco('');
    if (lista) {
        recentes = lista;
        atualizadoEm = new Date();
    }
    $('acomp_atualizado').textContent = (lista ? '' : 'Não foi possível atualizar. ')
        + (atualizadoEm ? `Atualizado às ${atualizadoEm.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : '');
    if (atualizadoEm) render();
    else $('acomp_lista').innerHTML = '<div class="empty-state">Não foi possível carregar os pedidos. Clique em Atualizar.</div>';
}

function referencia(p) {
    if (!p.referencia) return 'Sem referência';
    return `${p.tipo_referencia === 'os' ? 'OS' : p.tipo_referencia === 'ticket' ? 'Ticket' : 'OS/Ticket'} ${p.referencia}`;
}

function linhaDoTempo(p) {
    if (p.fase === 'cancelado') {
        return `<div class="visao-cancelado">Pedido cancelado em ${dataBR(p.fase_em)}${p.juntado ? ' (juntado a outro envio)' : ''}.</div>`;
    }
    const f = p.fases_em || {};
    const quando = {
        ...f,
        despachado: p.despachado_em,
        entregue: p.entregue_em || (p.fase === 'entregue' ? p.fase_em : null)
    };
    const sem = semEnvio(p);
    return `<ol class="visao-tempo">${ETAPAS.filter(e => !(sem && e.chave === 'despachado')).map(e => {
        const feito = ordemFase(p.fase) >= ordemFase(e.chave);
        const rotulo = sem && e.chave === 'entregue' ? rotuloEntrega(entregaDe(p)) : e.rotulo;
        return `<li class="${feito ? 'feito' : ''}${p.fase === e.chave ? ' atual' : ''}"${p.fase === e.chave ? ' aria-current="step"' : ''}>
            <span class="visao-tempo-ponto"></span>
            <span class="visao-tempo-rotulo">${escapeHtml(rotulo)}</span>
            <span class="visao-tempo-data">${feito && quando[e.chave] ? dataBR(quando[e.chave]) : ''}</span>
        </li>`;
    }).join('')}</ol>`;
}

function envioHtml(p) {
    if (semEnvio(p)) return `<span>${iconeEntrega(p.entrega)} ${escapeHtml(rotuloEntrega(p.entrega))}</span>`;
    const site = p.rastreio && siteRastreio(p.transportadora, sites);
    return `<span>${escapeHtml(p.transportadora || 'Transportadora não informada')}</span>`
        + (p.rastreio ? `<button type="button" class="acomp-codigo" data-copiar="${escapeHtml(p.rastreio)}" title="Copiar o código de rastreio">${escapeHtml(p.rastreio)}</button>` : '')
        + (site ? `<button type="button" class="btn-sm btn-neutral" data-rastrear="${escapeHtml(p.id)}">Rastrear</button>` : '');
}

function pedidoHtml(p) {
    const itens = p.itens || [];
    const total = itens.reduce((s, i) => s + (parseInt(i.qty) || 0), 0);
    return `<article class="card acomp-pedido">
        <div class="acomp-topo">
            <div>
                <div class="acomp-nome">${escapeHtml(p.destinatario || 'Sem destinatário')}</div>
                <div class="small">${escapeHtml([referencia(p), p.unidade !== p.destinatario && p.unidade].filter(Boolean).join(' · '))}</div>
            </div>
            <span class="acomp-fase fase-${escapeHtml(p.fase)}">${escapeHtml(rotuloFase(p.fase))}</span>
        </div>
        ${linhaDoTempo(p)}
        <div class="acomp-envio">${envioHtml(p)}</div>
        ${itens.length ? `<details data-itens="${escapeHtml(p.id)}"${abertos.has(p.id) ? ' open' : ''}>
            <summary>Itens (${total})</summary>
            <ul>${itens.map(i => `<li><b>${escapeHtml(i.qty)}×</b> ${escapeHtml(i.desc)}</li>`).join('')}</ul>
        </details>` : ''}
    </article>`;
}

function render() {
    const t = norm(termo());
    const todos = [...new Map([...encontrados, ...recentes].map(p => [p.id, p])).values()]
        .filter(p => !t || norm([p.destinatario, p.unidade, p.referencia, p.rastreio].join(' ')).includes(t))
        .sort((a, b) => new Date(b.fase_em) - new Date(a.fase_em));

    const botao = (chave, rotulo, n) =>
        `<button type="button" data-fase="${chave}" class="acomp-filtro${fase === chave ? ' ativo' : ''}" aria-pressed="${fase === chave}">${rotulo} <b>${n}</b></button>`;
    const contar = chave => todos.filter(p => p.fase === chave).length;
    $('acomp_fases').innerHTML = botao('', 'Todos', todos.length)
        + ETAPAS.map(e => botao(e.chave, e.rotulo, contar(e.chave))).join('')
        + (contar('cancelado') || fase === 'cancelado' ? botao('cancelado', 'Cancelado', contar('cancelado')) : '');

    const lista = fase ? todos.filter(p => p.fase === fase) : todos;
    $('acomp_lista').innerHTML = lista.slice(0, limite).map(pedidoHtml).join('')
        + (lista.length > limite ? `<button type="button" class="btn-outline" data-mais>Ver mais (${lista.length - limite})</button>` : '')
        || '<div class="empty-state">Nenhum pedido encontrado.</div>';
}

// Filtra na hora o que já está na tela e, com 3 letras ou mais, procura também nos pedidos antigos
function aoDigitar() {
    limite = POR_VEZ;
    encontrados = [];
    render();
    clearTimeout(espera);
    const n = ++nBusca;
    const busca = termo();
    if (busca.length < 3) return;
    espera = setTimeout(async () => {
        const lista = await buscarNoBanco(busca);
        if (n !== nBusca) return; // já digitou outra coisa
        if (!lista) { toast('Não foi possível procurar nos pedidos antigos.', 'error'); return; }
        encontrados = lista;
        render();
    }, 400);
}

async function copiar(texto) {
    try {
        await navigator.clipboard.writeText(texto);
        return true;
    } catch (e) {
        return false;
    }
}

async function aoClicar(e) {
    const filtro = e.target.closest('[data-fase]');
    if (filtro) { fase = filtro.dataset.fase; limite = POR_VEZ; render(); return; }
    if (e.target.closest('[data-mais]')) { limite += POR_VEZ; render(); return; }
    const codigo = e.target.closest('[data-copiar]');
    if (codigo) {
        if (await copiar(codigo.dataset.copiar)) toast('Código copiado.');
        else toast('Não foi possível copiar o código.', 'error');
        return;
    }
    const rastrear = e.target.closest('[data-rastrear]');
    if (rastrear) {
        const p = [...encontrados, ...recentes].find(x => x.id === rastrear.dataset.rastrear);
        const site = p && siteRastreio(p.transportadora, sites);
        if (!site || !/^https?:\/\//i.test(site.url)) return;
        // Sem {codigo} na URL, o código vai para a área de transferência
        if (!site.url.includes('{codigo}') && await copiar(p.rastreio)) toast('Código copiado: cole no site.');
        window.open(urlRastreio(site, p.rastreio), '_blank', 'noopener');
    }
}

export function iniciarAcompanhamento() {
    const tela = $('acompanhamento');
    tela.style.display = 'block';
    if (!relogio) {
        tela.addEventListener('click', aoClicar);
        // toggle não borbulha: captura
        tela.addEventListener('toggle', e => {
            const id = e.target.dataset?.itens;
            if (id) e.target.open ? abertos.add(id) : abertos.delete(id);
        }, true);
        $('acomp_busca').addEventListener('input', aoDigitar);
        $('acomp_atualizar').addEventListener('click', atualizarAcompanhamento);
        // Sem leitura das tabelas não há tempo real: atualiza a cada minuto com a aba à vista, e ao voltar para ela
        relogio = setInterval(() => { if (!document.hidden) atualizarAcompanhamento(); }, ATUALIZAR_MS);
        document.addEventListener('visibilitychange', () => { if (!document.hidden) atualizarAcompanhamento(); });
    }
    return atualizarAcompanhamento();
}
