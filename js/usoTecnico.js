// Aba "Informar uso" da tela de acompanhamento: acha o equipamento pelo IMEI, pela OS ou pelo técnico e pergunta o que aconteceu.
// A lista é agrupada por técnico (todos os envios dele, um bloco por envio) ou por envio.
import { $, escapeHtml } from './config.js';
import { dataBR } from './datas.js';
import { icone } from './icones.js';
import { nomeUnico } from './configuracoes.js';
import {
    atendimento, equipamentosComTecnico, respostasDo, perguntarEquipamento, perguntarSobras, responderVarios,
    alterarAtendimento, apagarResposta, nomePeca, imeiHtml, textoResposta, textoBaixa
} from './informe.js';

const DIA = 864e5;
// Mesmo nome escrito de outro jeito (maiúsculas, acentos, pontuação, espaços) é a mesma pessoa
export const norm = s => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const SEM_NOME = 'Sem destinatário';

let env = null;       // { pedidos(), responsaveis, prazo, nomes, aoMudar }
const CHAVE_AGRUPAR = 'uso_agrupar';
let agrupar = 'tecnico'; // 'tecnico' | 'envio' (lembrado neste computador)
try { if (localStorage.getItem(CHAVE_AGRUPAR) === 'envio') agrupar = 'envio'; } catch (e) { /* ignora */ }
let aberto = null;    // chave do grupo aberto: o técnico (nome normalizado) ou o id do pedido
let marcados = null;  // Set de "pedido|peça" enquanto marca várias

const nomeTecnico = p => nomeUnico((p.destinatario || '').trim(), env.nomes) || SEM_NOME;
const nomeEnvio = p => p.referencia || 'Sem OS';
const chaveGrupo = p => agrupar === 'envio' ? p.id : norm(nomeTecnico(p));
const idDe = a => `${a.pedido.id}|${a.peca.chave}`;
const pedidosDoControle = () => env.pedidos().filter(p => p.pecas);
const pedidosAbertos = () => pedidosDoControle().filter(p => chaveGrupo(p) === aberto);

// Equipamentos com o técnico, os parados há mais tempo primeiro; os que ainda estão a caminho, no fim
function equipamentos(pedidos) {
    return pedidos.flatMap(pedido => equipamentosComTecnico(pedido).map(peca => ({
        pedido, peca,
        dias: pedido.fase === 'entregue' ? Math.max(0, Math.floor((Date.now() - new Date(pedido.entregue_em || pedido.fase_em)) / DIA)) : null
    }))).sort((a, b) => (b.dias ?? -1) - (a.dias ?? -1));
}
export const totalComTecnicos = pedidos => equipamentos(pedidos.filter(p => p.pecas)).filter(e => e.dias !== null).length;

function tempo(dias) {
    if (dias === null) return `<span class="etiqueta caminho">${icone('caminhao')}a caminho</span>`;
    return `<span class="etiqueta${dias > env.prazo ? ' atraso' : ''}">${dias === 0 ? 'chegou hoje' : `há ${dias} dia${dias === 1 ? '' : 's'}`}</span>`;
}

// Iniciais do primeiro e do último nome
export function seloNome(nome) {
    const partes = nome.split(/\s+/).filter(x => /^\p{L}/u.test(x));
    const letras = [partes[0], partes.length > 1 && partes[partes.length - 1]].filter(Boolean).map(x => x[0]).join('').toUpperCase();
    return `<span class="selo-nome" aria-hidden="true">${escapeHtml(letras) || icone('pessoa')}</span>`;
}
const seloEnvio = () => `<span class="selo-nome envio">${icone('caixa')}</span>`;

// solto: fora do bloco do envio (busca), precisa dizer de quem é e há quanto tempo
function equipamentoHtml(e, solto) {
    const marcado = marcados?.has(idDe(e));
    return `<li><button type="button" class="uso-linha" data-equip="${escapeHtml(idDe(e))}"${marcados ? ` aria-pressed="${marcado}"` : ''}>
        ${marcados ? `<span class="uso-marca">${marcado ? icone('certo') : ''}</span>` : ''}
        <span class="uso-dados">${imeiHtml(e.peca.imei)}${escapeHtml([nomePeca(e.peca), solto && e.pedido.referencia, solto && e.pedido.destinatario].filter(Boolean).join(' · '))}</span>
        ${solto ? tempo(e.dias) : ''}${marcados ? '' : icone('avancar')}</button></li>`;
}

function respostaHtml(r, comTecnico) {
    const { item, informe, peca, pedido } = r;
    const acoes = item.baixa_qtd ? '' : `<div class="btn-group">
        ${peca.tipo === 'quantidade' ? '' : `<button type="button" class="botao-texto" data-mudar="${item.id}">Mudar</button>`}
        <button type="button" class="botao-texto" data-apagar="${item.id}">Apagar</button></div>`;
    return `<li class="uso-feito"><div>${peca.tipo === 'quantidade' ? `<b>${escapeHtml(peca.descricao)}</b>` : imeiHtml(peca.imei)}
        <div>${peca.tipo === 'quantidade' ? '' : `${escapeHtml(nomePeca(peca))}: `}${escapeHtml(textoResposta(item, peca))}</div>
        <div class="small">${escapeHtml([dataBR(informe.data_atendimento), informe.unidade, informe.referencia || pedido.referencia, comTecnico && informe.tecnico, `Responsável: ${informe.responsavel}`].filter(Boolean).join(' · '))}</div>
        ${item.obs ? `<div class="small">Obs.: ${escapeHtml(item.obs)}</div>` : ''}
        ${item.baixa_qtd ? `<div><span class="etiqueta ok">${escapeHtml(textoBaixa(item))}</span></div>` : ''}</div>${acoes}</li>`;
}

const lista = (itens, vazio) => itens.length ? `<ul class="uso-lista uso-cartao">${itens.join('')}</ul>` : `<div class="empty-state uso-cartao">${vazio}</div>`;

// Números: IMEI ou OS. Letras: técnico ou unidade.
function busca() {
    const texto = $('uso_busca').value.trim();
    return { texto, numero: /^[\d\s.-]+$/.test(texto) ? texto.replace(/\D/g, '') : '' };
}
const combina = (e, q) => (e.peca.imei || '').includes(q) || String(e.pedido.referencia || '').replace(/\D/g, '').includes(q);
// O final do IMEI é o que as pessoas digitam: vem primeiro
const achados = q => equipamentos(pedidosDoControle()).filter(e => combina(e, q))
    .sort((a, b) => (b.peca.imei || '').endsWith(q) - (a.peca.imei || '').endsWith(q));

// Técnicos ou envios, conforme o agrupamento. Os que têm equipamento parado há mais tempo primeiro.
function grupos(filtro) {
    const mapa = new Map();
    pedidosDoControle().forEach(p => {
        const k = chaveGrupo(p);
        if (!mapa.has(k)) mapa.set(k, { chave: k, nome: agrupar === 'envio' ? nomeEnvio(p) : nomeTecnico(p), pedidos: [] });
        mapa.get(k).pedidos.push(p);
    });
    return [...mapa.values()].filter(g => !filtro || norm([g.nome, ...g.pedidos.flatMap(p => [p.destinatario, p.unidade, p.referencia])].join(' ')).includes(filtro))
        .map(g => { const eq = equipamentos(g.pedidos); return { ...g, n: eq.filter(e => e.dias !== null).length, caminho: eq.filter(e => e.dias === null).length, dias: eq[0]?.dias ?? null }; })
        .sort((a, b) => (b.n > 0) - (a.n > 0) || (b.dias ?? -1) - (a.dias ?? -1) || a.nome.localeCompare(b.nome, 'pt-BR'));
}

const seletorHtml = () => `<div class="escolha" role="group" aria-label="Agrupar">${[['tecnico', 'Por técnico'], ['envio', 'Por envio']].map(([k, rotulo]) =>
    `<button type="button" aria-pressed="${agrupar === k}" data-agrupar="${k}">${rotulo}</button>`).join('')}</div>`;

function grupoHtml(g) {
    const p = g.pedidos[0];
    const detalhe = agrupar === 'envio' ? [nomeTecnico(p), p.unidade !== p.destinatario && p.unidade] : [g.pedidos.length > 1 && `${g.pedidos.length} envios`];
    const situacao = [g.n && `${g.n} com ${agrupar === 'envio' ? 'o técnico' : 'ele'}`, g.caminho && `${g.caminho} a caminho`, !g.n && !g.caminho && 'nada pendente'];
    return `<li><button type="button" class="uso-linha" data-grupo="${escapeHtml(g.chave)}">
        ${agrupar === 'envio' ? seloEnvio() : seloNome(g.nome)}
        <span class="uso-dados"><b class="uso-nome">${escapeHtml(g.nome)}</b>${escapeHtml([...detalhe, ...situacao].filter(Boolean).join(' · '))}</span>
        ${g.n ? tempo(g.dias) : ''}${icone('avancar')}</button></li>`;
}

// Um bloco por envio, com os equipamentos dele
function blocosHtml(eq) {
    const blocos = new Map();
    eq.forEach(e => blocos.set(e.pedido, [...(blocos.get(e.pedido) || []), e]));
    return [...blocos].map(([p, l]) => {
        const todos = marcados && l.every(e => marcados.has(idDe(e)));
        return `<section class="uso-bloco uso-cartao"><div class="uso-bloco-topo"><div><b>${escapeHtml(nomeEnvio(p))}</b>
            ${escapeHtml([p.unidade !== p.destinatario && p.unidade, p.fase === 'entregue' && `entregue em ${dataBR(p.entregue_em || p.fase_em)}`, `${l.length} ${l.length === 1 ? 'item' : 'itens'}`].filter(Boolean).join(' · '))}</div>
            ${marcados && l.length > 1 ? `<button type="button" class="botao-texto" data-bloco="${escapeHtml(p.id)}">${todos ? 'Desmarcar' : 'Marcar todos'}</button>` : tempo(l[0].dias)}</div>
            <ul class="uso-lista">${l.map(e => equipamentoHtml(e, false)).join('')}</ul></section>`;
    }).join('');
}

function linhaAtendimento(solto) {
    const partes = [`Atendimento ${atendimento.data ? `<b class="texto-alerta">em ${dataBR(atendimento.data)}</b>` : 'de hoje'}`,
        atendimento.unidade && escapeHtml(atendimento.unidade), atendimento.referencia && `OS ${escapeHtml(atendimento.referencia)}`,
        atendimento.responsavel && `Responsável: ${escapeHtml(atendimento.responsavel)}`].filter(Boolean);
    return `<div class="uso-atendimento${solto ? ' solto' : ''}">${icone('calendario')}<span>${partes.join(' · ')}</span><button type="button" class="botao-texto" data-alterar>Alterar</button></div>`;
}

export function desenharUso() {
    if (!env) return;
    const { texto, numero } = busca();
    const el = $('uso_corpo');
    let html;
    if (numero) {
        const abertos = achados(numero);
        const feitos = pedidosDoControle().flatMap(respostasDo).filter(r => r.peca.tipo !== 'quantidade' && ((r.peca.imei || '').includes(numero) || (r.item.imei_removido || '').includes(numero)));
        html = linhaAtendimento(true) + lista(abertos.map(e => equipamentoHtml(e, true)), feitos.length ? 'Nenhum em aberto com esse número.' : 'Nenhum equipamento com esse número.')
            + (feitos.length ? `<h3>Já informados</h3>${lista(feitos.map(r => respostaHtml(r, true)))}` : '');
    } else if (texto || !pedidosAbertos().length) {
        html = seletorHtml() + lista(grupos(norm(texto)).map(grupoHtml), texto ? 'Nada encontrado com esse nome.' : 'Nenhum pedido para informar ainda.');
    } else {
        const pedidos = pedidosAbertos();
        const p = pedidos[0];
        const eq = equipamentos(pedidos);
        const feitos = pedidos.flatMap(respostasDo).sort((a, b) => b.informe.data_atendimento.localeCompare(a.informe.data_atendimento) || b.item.id - a.item.id);
        const caminho = eq.filter(e => e.dias === null).length;
        html = `<button type="button" class="botao-texto uso-voltar" data-voltar>${icone('voltar')}${agrupar === 'envio' ? 'Envios' : 'Técnicos'}</button>
            <div class="uso-cartao"><div class="uso-pessoa">${agrupar === 'envio' ? seloEnvio() : seloNome(nomeTecnico(p))}<div><h2>${escapeHtml(agrupar === 'envio' ? `${nomeEnvio(p)} · ${nomeTecnico(p)}` : nomeTecnico(p))}</h2>
                <div class="uso-contagem">${eq.length - caminho} com o técnico${caminho ? ` · ${caminho} a caminho` : ''}</div></div></div>
            ${linhaAtendimento()}</div>
            <div class="uso-topo"><h3>${eq.length ? (marcados ? 'Marque os equipamentos' : 'Toque para informar') : ''}</h3>
                ${eq.length > 1 ? `<button type="button" class="botao-texto" data-varias>${marcados ? 'Cancelar' : 'Marcar várias'}</button>` : ''}</div>
            ${blocosHtml(eq) || '<div class="empty-state uso-cartao">Tudo informado. Nenhum equipamento com o técnico.</div>'}
            ${marcados ? `<div class="uso-barra"><button type="button" data-lote="devolver"${marcados.size ? '' : ' disabled'}>Vão devolver (${marcados.size})</button>
                <button type="button" class="btn-neutral" data-lote="instalado"${marcados.size ? '' : ' disabled'}>Instalou, sem tirar outro (${marcados.size})</button></div>` : ''}
            ${!marcados && pedidos.some(p => p.pecas.some(x => x.tipo === 'quantidade')) ? `<div class="uso-cartao uso-sobras"><button type="button" class="uso-linha" data-sobras>${seloEnvio()}
                <span class="uso-dados"><b class="uso-nome">Sobrou ou vai voltar alguma peça?</b>Chicote, suporte e outras sem IMEI. Só avise se sobrou; o resto conta como usado.</span>${icone('avancar')}</button></div>` : ''}
            ${feitos.length ? `<details class="uso-feitos"${el.querySelector('.uso-feitos')?.open ? ' open' : ''}><summary>Já informados (${feitos.length})</summary>${lista(feitos.map(r => respostaHtml(r, false)))}</details>` : ''}`;
    }
    el.innerHTML = html;
}

// Abre a aba já no grupo deste pedido: o técnico ou o próprio envio
export function abrirGrupoDo(pedido) {
    aberto = chaveGrupo(pedido);
    limparAtendimento();
    $('uso_busca').value = '';
    desenharUso();
}

// Unidade e OS são de um atendimento: não passam para outro grupo. Data e responsável continuam.
function limparAtendimento() {
    marcados = null;
    atendimento.unidade = '';
    atendimento.referencia = '';
}

function aoClicar(e) {
    const el = seletor => e.target.closest(seletor);
    const achar = id => equipamentos(pedidosDoControle()).find(x => idDe(x) === id);
    const resposta = id => pedidosDoControle().flatMap(respostasDo).find(r => String(r.item.id) === id);
    let b;
    if ((b = el('[data-agrupar]'))) {
        agrupar = b.dataset.agrupar;
        aberto = null;
        try { localStorage.setItem(CHAVE_AGRUPAR, agrupar); } catch (err) { /* ignora */ }
        desenharUso();
    }
    else if ((b = el('[data-grupo]'))) { aberto = b.dataset.grupo; limparAtendimento(); $('uso_busca').value = ''; desenharUso(); window.scrollTo(0, 0); }
    else if (el('[data-voltar]')) { aberto = null; limparAtendimento(); desenharUso(); }
    else if ((b = el('[data-equip]'))) {
        const id = b.dataset.equip;
        if (marcados) { marcados.has(id) ? marcados.delete(id) : marcados.add(id); desenharUso(); return; }
        const x = achar(id);
        if (x) perguntarEquipamento(x.pedido, x.peca, env);
    }
    else if ((b = el('[data-bloco]'))) {
        const ids = equipamentos(pedidosAbertos().filter(p => p.id === b.dataset.bloco)).map(idDe);
        const todos = ids.every(id => marcados.has(id));
        ids.forEach(id => todos ? marcados.delete(id) : marcados.add(id));
        desenharUso();
    }
    else if (el('[data-varias]')) { marcados = marcados ? null : new Set(); desenharUso(); }
    else if ((b = el('[data-lote]'))) responderVarios([...marcados].map(achar).filter(Boolean), b.dataset.lote, env, () => { marcados = null; desenharUso(); });
    else if (el('[data-sobras]')) perguntarSobras(pedidosAbertos(), env);
    else if (el('[data-alterar]')) {
        alterarAtendimento([...new Set(pedidosAbertos().flatMap(p => p.pecas.map(x => x.unidade)).filter(Boolean))], env, desenharUso);
    }
    else if ((b = el('[data-mudar]'))) { const r = resposta(b.dataset.mudar); if (r) perguntarEquipamento(r.pedido, r.peca, env, r); }
    else if ((b = el('[data-apagar]'))) { const r = resposta(b.dataset.apagar); if (r) apagarResposta(r, env); }
}

export function iniciarUso(opcoes) {
    const novo = !env;
    env = opcoes;
    if (!novo) return;
    $('uso_corpo').addEventListener('click', aoClicar);
    $('uso_busca').addEventListener('input', () => { marcados = null; desenharUso(); });
    // Leitor de código de barras termina com Enter: um só resultado já abre a pergunta
    $('uso_busca').addEventListener('keydown', e => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const { texto, numero } = busca();
        if (numero) {
            const l = achados(numero);
            const exatos = l.filter(x => (x.peca.imei || '').endsWith(numero));
            const unico = exatos.length === 1 ? exatos[0] : l.length === 1 ? l[0] : null;
            if (unico) perguntarEquipamento(unico.pedido, unico.peca, env);
        } else if (texto) {
            const l = grupos(norm(texto));
            if (l.length === 1) abrirGrupoDo(l[0].pedidos[0]);
        }
    });
}
