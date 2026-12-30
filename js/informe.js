// Informe de uso e retorno: o que o técnico fez com cada equipamento enviado. Uma peça por vez, no máximo duas
// perguntas, e cada resposta é gravada na hora (dá para desfazer). Quem não foi respondido continua com o técnico.
// Usado na aba "Informar uso" (js/usoTecnico.js) e no Painel > Retornos. As regras são do banco (sql/informes.sql).
import { supabaseClient, escapeHtml } from './config.js';
import { abrirModal } from './envioView.js';
import { confirmar } from './dialogo.js';
import { hojeInput, problemaData, dataBR } from './datas.js';
import { toast } from './toast.js';
import { icone } from './icones.js';

const CHAVE_RESPONSAVEL = 'informe_responsavel';

// Dados do atendimento que valem para as próximas respostas. Vazio: data de hoje, unidade e OS do pedido.
export const atendimento = { data: '', unidade: '', referencia: '', responsavel: '' };
try { atendimento.responsavel = localStorage.getItem(CHAVE_RESPONSAVEL) || ''; } catch (e) { /* ignora */ }

// Texto do erro para a pessoa: o que o banco explicou (P0001) ou uma frase geral
export function textoErro(error, geral) {
    console.error(geral, error.message);
    if (error.code === 'PGRST202') return 'Falta rodar o sql/informes.sql no Supabase.';
    return ['P0001', '42501'].includes(error.code) ? error.message : geral;
}

export const nomePeca = p => {
    const parte = p.tipo === 'teclado' && !/teclado/i.test(p.descricao) ? ' (teclado)'
        : p.tipo === 'rastreador' && /\bkit\b/i.test(p.descricao) ? ' (rastreador)' : '';
    return p.descricao + parte;
};

// IMEI em destaque, com o final (o que as pessoas falam e digitam) maior
// Os grupos são separados só no visual: ao copiar, o IMEI sai inteiro, sem espaços
export const imeiHtml = imei => imei
    ? `<span class="uso-imei">${(imei.slice(0, -4).match(/.{1,4}/g) || []).map(x => `<span>${escapeHtml(x)}</span>`).join('')}<b>${escapeHtml(imei.slice(-4))}</b></span>`
    : '<span class="uso-imei">Sem IMEI registrado</span>';

export function textoResposta(item, peca) {
    if (peca?.tipo === 'quantidade') {
        const um = item.qtd === 1;
        return `${item.qtd} ${{
            usado: um ? 'usada' : 'usadas', devolver: um ? 'sobrou e volta' : 'sobraram e voltam', ficou: 'com o técnico',
            outra: 'em outra situação', removida: um ? 'antiga volta' : 'antigas voltam'
        }[item.situacao]}`;
    }
    return {
        trocado: `Instalou, volta o ${item.imei_removido || 'antigo (sem IMEI legível)'}`,
        instalado: 'Instalou, não tirou nenhum', devolver: 'Vai devolver', ficou: 'Com o técnico', outra: 'Outra situação'
    }[item.situacao] || item.situacao;
}

// Baixa da Ranor em uma resposta, ou ''
export function textoBaixa(item) {
    if (!item.baixa_qtd) return '';
    const parte = item.baixa_qtd < item.qtd ? ` ${item.baixa_qtd} de ${item.qtd}` : '';
    return `${item.situacao === 'outra' ? 'resolvido' : 'recebido na Ranor'}${parte} em ${dataBR(item.baixa_em)}`;
}

// Respostas de um pedido, cada uma com a peça e o informe em que está. "Ficou" não é resposta: segue com o técnico.
export const respostasDo = pedido => (pedido.informes || []).flatMap(f => f.itens.filter(i => i.situacao !== 'ficou')
    .map(item => ({ pedido, informe: f, item, peca: pedido.pecas.find(p => p.chave === item.chave) || { chave: item.chave, tipo: 'quantidade', descricao: 'Item' } })));

const ficaram = (pedido, chave) => pedido.informes.flatMap(f => f.itens).filter(i => i.chave === chave && i.situacao === 'ficou').reduce((s, i) => s + i.qtd, 0);

// Equipamentos (rastreador e teclado) ainda sem resposta. Peça sem IMEI não entra: conta como usada até alguém avisar que sobrou.
export const equipamentosComTecnico = pedido => (pedido.pecas || [])
    .filter(p => p.tipo !== 'quantidade' && !p.recebido_antes && (p.falta > 0 || ficaram(pedido, p.chave) > 0));

// --- Gravação ---
const copiarItem = i => ({ chave: i.chave, situacao: i.situacao, qtd: i.qtd, imei_removido: i.imei_removido, obs: i.obs });
const cabecalhoDe = f => ({ tecnico: f.tecnico, unidade: f.unidade, responsavel: f.responsavel, referencia: f.referencia, data_atendimento: f.data_atendimento, obs: f.obs });

// Devolve o id do informe, ou null (erro já mostrado, ou a pessoa quis corrigir o IMEI)
async function salvar(pedidoId, informeId, cabecalho, itens, confirmado = false) {
    const { data, error } = await supabaseClient.rpc('salvar_informe', { pedido: pedidoId, informe: informeId, cabecalho, itens, confirmado });
    if (error) { toast(textoErro(error, 'Não foi possível salvar. Tente de novo.'), 'error'); return null; }
    if (!data.avisos) return data.id;
    const ok = await confirmar({ titulo: 'Confira o IMEI', mensagem: data.avisos.join('\n'), tipo: 'aviso', sim: 'Está certo, salvar', nao: 'Voltar e corrigir' });
    return ok ? salvar(pedidoId, informeId, cabecalho, itens, true) : null;
}

async function excluir(id) {
    const { error } = await supabaseClient.rpc('excluir_informe', { informe: id });
    if (error) toast(textoErro(error, 'Não foi possível desfazer.'), 'error');
    return !error;
}

function avisarSalvo(texto, desfazer, env) {
    // Só o último fica na tela; os anteriores ainda podem ser apagados em "Já informados"
    document.querySelectorAll('.toast-success').forEach(t => t.remove());
    toast(texto, 'success', 8000, { label: 'Desfazer', onClick: async () => { await desfazer(); await env.aoMudar(); } });
}

// Respostas novas. alvos: [{ pedido, peca }]; itensDe(alvo): os itens a gravar. Um informe por pedido e unidade.
async function gravarNovas(alvos, itensDe, texto, env) {
    const grupos = new Map();
    alvos.forEach(a => {
        const unidade = atendimento.unidade || a.peca.unidade || a.pedido.unidade || 'Não informada';
        const k = JSON.stringify([a.pedido.id, unidade]);
        if (!grupos.has(k)) grupos.set(k, { pedido: a.pedido, unidade, itens: [] });
        grupos.get(k).itens.push(...itensDe(a));
    });
    const feitos = [];
    for (const g of grupos.values()) {
        const id = await salvar(g.pedido.id, null, {
            tecnico: (g.pedido.destinatario || '').trim() || 'Não informado', unidade: g.unidade, responsavel: atendimento.responsavel,
            referencia: atendimento.referencia || g.pedido.referencia, data_atendimento: atendimento.data || hojeInput()
        }, g.itens);
        if (!id) break;
        feitos.push(id);
    }
    if (!feitos.length) return false;
    const tudo = feitos.length === grupos.size;
    avisarSalvo(tudo ? texto : 'Só uma parte foi salva. Confira a lista.', async () => { for (const id of feitos) if (!(await excluir(id))) break; }, env);
    await env.aoMudar();
    return tudo;
}

// Troca (ou apaga, com novo = null) uma resposta, sem mexer nas outras do mesmo informe nem nos dados do atendimento
async function trocarResposta({ pedido, informe, item }, novo, env) {
    const livres = informe.itens.filter(i => !i.baixa_qtd);
    const itens = [...livres.filter(i => i.id !== item.id).map(copiarItem), ...(novo ? [novo] : [])];
    const cabecalho = cabecalhoDe(informe);
    const vazio = !itens.length && livres.length === informe.itens.length;
    if (vazio ? !(await excluir(informe.id)) : !(await salvar(pedido.id, informe.id, cabecalho, itens))) return false;
    avisarSalvo(novo ? '✓ Resposta trocada' : '✓ Resposta apagada',
        () => salvar(pedido.id, vazio ? null : informe.id, cabecalho, livres.map(copiarItem), true), env);
    await env.aoMudar();
    return true;
}

export async function apagarResposta(resposta, env) {
    if (await confirmar({
        titulo: 'Apagar esta resposta?', tipo: 'perigo', sim: 'Apagar', nao: 'Manter',
        mensagem: `${nomePeca(resposta.peca)}${resposta.peca.imei ? ` ${resposta.peca.imei}` : ''}: ${textoResposta(resposta.item, resposta.peca)}.`
    })) await trocarResposta(resposta, null, env);
}

// --- Janelas ---
// env: { responsaveis: [nomes], aoMudar: async () => {} (recarrega a tela) }
function janela() {
    const modal = abrirModal('', 'uso-card');
    const card = modal.card;
    return {
        fechar: modal.fechar, card,
        // Troca o conteúdo e liga os cliques: { seletor: função }
        mostrar(topo, html, acoes) {
            card.innerHTML = `<div class="modal-header visao-topo"><div>${topo}</div><button type="button" class="modal-close" data-fechar title="Fechar (Esc)">&times;</button></div>${html}`;
            Object.entries(acoes).forEach(([sel, fn]) => card.querySelectorAll(sel).forEach(el =>
                el.addEventListener(el.tagName === 'FORM' ? 'submit' : 'click', async e => {
                    e.preventDefault();
                    if (card.dataset.salvando) return; // dois toques seguidos não gravam duas vezes
                    card.dataset.salvando = '1';
                    try { await fn(el); } finally { delete card.dataset.salvando; }
                })));
            card.addEventListener('input', () => { const er = card.querySelector('.uso-erro'); if (er) er.textContent = ''; });
            card.querySelector('input:not([type=date]), .uso-opcao')?.focus();
        },
        erro(texto) { card.querySelector('.uso-erro').textContent = texto; }
    };
}
// Opção grande de resposta: ícone, nome e uma linha explicando
const opcao = (chave, simbolo, classe, nome, explica = '') => `<button type="button" class="uso-opcao" data-r="${chave}"><span class="uso-simbolo ${classe}">${icone(simbolo)}</span>
    <span>${nome}${explica ? `<small>${explica}</small>` : ''}</span>${icone('avancar')}</button>`;
const ERRO = '<div class="uso-erro" role="alert"></div>';

// Pergunta o responsável só quando ainda não há um; depois fica lembrado neste computador
function comResponsavel(j, env, continuar) {
    if (atendimento.responsavel) return continuar();
    const escolher = nome => {
        atendimento.responsavel = nome;
        try { localStorage.setItem(CHAVE_RESPONSAVEL, nome); } catch (e) { /* ignora */ }
        return continuar();
    };
    const nomes = env.responsaveis || [];
    j.mostrar('<strong>Quem é o responsável Ranor?</strong>', `<p class="small">Pergunto só desta vez. Depois dá para mudar em "Alterar".</p>`
        + (nomes.length ? nomes.map(n => `<button type="button" class="uso-opcao" data-nome="${escapeHtml(n)}"><span class="uso-simbolo">${icone('pessoa')}</span><span>${escapeHtml(n)}</span></button>`).join('')
            : `<form><label>Nome<input type="text" id="uso_resp" autocomplete="off"></label>${ERRO}<button class="uso-botao">Continuar</button></form>`), {
        '[data-nome]': el => escolher(el.dataset.nome),
        form: () => { const n = j.card.querySelector('#uso_resp').value.trim(); return n ? escolher(n) : j.erro('Digite o nome.'); }
    });
}

// "O que aconteceu?" com um equipamento. resposta (opcional): troca uma resposta já dada.
export function perguntarEquipamento(pedido, peca, env, resposta = null) {
    const j = janela();
    const topo = `${imeiHtml(peca.imei)}<div class="visao-sub">${escapeHtml([nomePeca(peca), pedido.referencia, pedido.destinatario].filter(Boolean).join(' · '))}</div>`;
    let obs = resposta?.item.obs || '';

    const responder = (situacao, extra = {}) => {
        const item = { chave: peca.chave, situacao, qtd: 1, obs, ...extra };
        const gravar = async () => {
            const ok = resposta ? await trocarResposta(resposta, item, env)
                : await gravarNovas([{ pedido, peca }], () => [item], `✓ Salvo: ${peca.imei ? `final ${peca.imei.slice(-4)}` : nomePeca(peca)}`, env);
            if (ok) j.fechar();
        };
        return resposta ? gravar() : comResponsavel(j, env, gravar);
    };

    function oQueAconteceu() {
        j.mostrar(topo, `<h3>O que aconteceu?</h3>
            ${opcao('instalou', 'certo', 'instalou', 'Instalou', 'Ficou no lugar, funcionando')}
            ${opcao('devolver', 'devolver', 'volta', 'Vai devolver', 'Não usou e volta para a Ranor')}
            ${opcao('outra', 'alerta', 'outra', 'Outra situação', 'Perdido, com o cliente, danificado...')}
            <button type="button" class="botao-texto" data-r="obs">${obs ? 'Mudar observação' : '+ Observação'}</button>
            ${obs ? `<div class="small">Obs.: ${escapeHtml(obs)}</div>` : ''}`, {
            '[data-r=instalou]': tirouOutro,
            '[data-r=devolver]': () => responder('devolver'),
            '[data-r=outra]': () => escrever('O que aconteceu com ele?', 'Ex.: ficou com o cliente, perdido, danificado', () => responder('outra')),
            '[data-r=obs]': () => escrever('Observação', 'O que for importante a Ranor saber', oQueAconteceu, true)
        });
    }
    function tirouOutro() {
        j.mostrar(topo, `<h3>Tirou outro do lugar?</h3>
            <form><label>IMEI do que foi tirado<input type="text" id="uso_removido" autocomplete="off" placeholder="Digite ou bipe" value="${escapeHtml(resposta?.item.imei_removido)}"></label>
                ${ERRO}<button class="uso-botao">Salvar</button></form>
            ${opcao('nao', 'certo', '', 'Não tirou nenhum', 'Era uma instalação nova')}
            <button type="button" class="botao-texto" data-r="ilegivel">Tirou, mas não dá para ler o IMEI</button>`, {
            form: () => {
                const imei = j.card.querySelector('#uso_removido').value.replace(/\s/g, '');
                if (!imei) return j.erro('Digite o IMEI, ou toque em "Não tirou nenhum".');
                if (imei === peca.imei) return j.erro('Esse é o IMEI do equipamento novo.');
                return responder('trocado', { imei_removido: imei });
            },
            '[data-r=nao]': () => responder('instalado'),
            '[data-r=ilegivel]': () => escrever('Como era o equipamento tirado?', 'Ex.: rastreador antigo, etiqueta apagada', () => responder('trocado'))
        });
    }
    function escrever(titulo, dica, depois, opcional = false) {
        j.mostrar(topo, `<h3>${titulo}</h3><form><label>Em poucas palavras<input type="text" id="uso_obs" autocomplete="off" placeholder="${dica}" value="${escapeHtml(obs)}"></label>
            ${ERRO}<button class="uso-botao">${opcional ? 'Continuar' : 'Salvar'}</button></form>`, {
            form: () => {
                obs = j.card.querySelector('#uso_obs').value.trim();
                return obs || opcional ? depois() : j.erro('Escreva o que aconteceu.');
            }
        });
    }
    oQueAconteceu();
}

// A mesma resposta para vários equipamentos. situacao: 'devolver' ou 'instalado'
export function responderVarios(alvos, situacao, env, aoSalvar) {
    const gravar = async j => {
        const ok = await gravarNovas(alvos, a => [{ chave: a.peca.chave, situacao, qtd: 1 }], `✓ Salvo: ${alvos.length} equipamento${alvos.length === 1 ? '' : 's'}`, env);
        j?.fechar();
        if (ok) aoSalvar();
    };
    if (atendimento.responsavel) return gravar();
    const j = janela();
    return comResponsavel(j, env, () => gravar(j));
}

// Peças sem IMEI: só a exceção, o que sobrou e volta e as antigas que voltam
export function perguntarSobras(pedidos, env) {
    const linhas = pedidos.flatMap(pedido => pedido.pecas.filter(p => p.tipo === 'quantidade')
        .map(peca => ({ pedido, peca, max: peca.falta + ficaram(pedido, peca.chave), devolver: 0, removida: 0 })));
    const j = janela();
    const passo = (i, campo, rotulo, max) => max ? `<div class="uso-passo"><span>${rotulo}</span><div>
        <button type="button" data-passo="${i},${campo},-1" aria-label="Menos">${icone('menos')}</button><output id="uso_${campo}_${i}">0</output>
        <button type="button" data-passo="${i},${campo},1" aria-label="Mais">${icone('mais')}</button></div></div>` : '';
    j.mostrar('<strong>O que vai voltar?</strong><div class="visao-sub">Só o que sobrou ou foi tirado. O resto conta como usado.</div>', `
        ${linhas.map((l, i) => `<div class="uso-peca"><b>${escapeHtml(l.peca.descricao)}</b> <span class="small">${escapeHtml([l.pedido.referencia, `enviadas: ${l.peca.qtd}`].filter(Boolean).join(' · '))}</span>
            ${passo(i, 'devolver', 'Sobrou, vai voltar', l.max)}${passo(i, 'removida', 'Peça antiga tirada', 999)}</div>`).join('')}
        <label>Observação (opcional)<input type="text" id="uso_obs" autocomplete="off"></label>
        ${ERRO}<button type="button" class="uso-botao" data-salvar>Salvar</button>`, {
        '[data-passo]': el => {
            const [i, campo, n] = el.dataset.passo.split(',');
            const l = linhas[i];
            l[campo] = Math.max(0, Math.min(campo === 'devolver' ? l.max : 999, l[campo] + Number(n)));
            j.card.querySelector(`#uso_${campo}_${i}`).textContent = l[campo];
            j.erro('');
        },
        '[data-salvar]': () => {
            const com = linhas.filter(l => l.devolver || l.removida);
            if (!com.length) return j.erro('Use o + para dizer quantas peças voltam.');
            const obs = j.card.querySelector('#uso_obs').value.trim();
            return comResponsavel(j, env, async () => {
                if (await gravarNovas(com, l => ['devolver', 'removida'].filter(s => l[s]).map(s => ({ chave: l.peca.chave, situacao: s, qtd: l[s], obs })), '✓ Salvo: peças que voltam', env)) j.fechar();
            });
        }
    });
}

// Data, unidade, OS e responsável das próximas respostas
export function alterarAtendimento(unidades, env, aoMudar) {
    const j = janela();
    const nomes = [...new Set([...(env.responsaveis || []), atendimento.responsavel].filter(Boolean))];
    j.mostrar('<strong>Dados do atendimento</strong><div class="visao-sub">Valem para as próximas respostas.</div>', `<form>
        <label>Data<input type="date" id="uso_data" max="${hojeInput()}" value="${atendimento.data || hojeInput()}"></label>
        <label>Unidade<input type="text" id="uso_unidade" list="uso_unidades" autocomplete="off" placeholder="A do pedido" value="${escapeHtml(atendimento.unidade)}"></label>
        <datalist id="uso_unidades">${unidades.map(u => `<option value="${escapeHtml(u)}">`).join('')}</datalist>
        <label>OS/ticket, se for diferente do pedido<input type="text" id="uso_os" autocomplete="off" placeholder="A do pedido" value="${escapeHtml(atendimento.referencia)}"></label>
        <label>Responsável Ranor${env.responsaveis?.length ? `<select id="uso_responsavel"><option value="">Perguntar ao salvar</option>${nomes.map(n => `<option${n === atendimento.responsavel ? ' selected' : ''}>${escapeHtml(n)}</option>`).join('')}</select>`
            : `<input type="text" id="uso_responsavel" autocomplete="off" value="${escapeHtml(atendimento.responsavel)}">`}</label>
        ${ERRO}<button class="uso-botao">Pronto</button></form>`, {
        form: () => {
            const v = id => j.card.querySelector(id).value.trim();
            const ruim = problemaData(v('#uso_data'), { rotulo: 'A data' });
            if (ruim) return j.erro(ruim);
            Object.assign(atendimento, { data: v('#uso_data') === hojeInput() ? '' : v('#uso_data'), unidade: v('#uso_unidade'), referencia: v('#uso_os'), responsavel: v('#uso_responsavel') });
            try { localStorage.setItem(CHAVE_RESPONSAVEL, atendimento.responsavel); } catch (e) { /* ignora */ }
            j.fechar();
            aoMudar();
        }
    });
}
