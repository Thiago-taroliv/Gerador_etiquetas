// Painel > Retornos (BETA): o que vai voltar, o que está com o técnico (sem resposta) e o que precisa ser resolvido. A Ranor dá baixa aqui quando o material chega. Dados e regras: sql/informes.sql.
import { supabaseClient, escapeHtml } from './config.js';
import { desfazerRetorno } from './db.js';
import { perguntarEquipamento, equipamentosComTecnico, respostasDo, nomePeca, imeiHtml, textoResposta, textoBaixa, textoErro } from './informe.js';
import { pedirCampos, confirmar } from './dialogo.js';
import { hojeInput, deInput, problemaData, dataBR } from './datas.js';
import { abrirVisualizacaoEnvio } from './envioView.js';
import { toast } from './toast.js';
import { icone } from './icones.js';
import { seloNome, norm } from './usoTecnico.js';
import { config, nomeUnico } from './configuracoes.js';

const DIA = 864e5;
const GRUPOS = {
    voltar: { icone: 'devolver', rotulo: 'Vão voltar', explica: 'Informados como devolução ou removidos, ainda não chegaram' },
    tecnico: { icone: 'pessoa', rotulo: 'Com o técnico', explica: 'Entregues, ainda sem informar o uso' },
    resolver: { icone: 'alerta', rotulo: 'Para resolver', explica: 'Perdido, com o cliente ou outra situação' },
    concluido: { icone: 'certo', rotulo: 'Concluídos', explica: 'Recebidos na Ranor ou resolvidos' }
};

let pedidos = null;
let alvo = null;       // elemento onde a visão é desenhada
const estado = { grupo: 'voltar', agrupar: 'tecnico', tipo: '', busca: '', abertos: new Set() };

// Uma linha por resposta (ou por peça sem resposta), já com o grupo a que pertence
function linhas() {
    const agora = Date.now();
    return pedidos.flatMap(p => {
        const base = { pedido: p, tecnico: (p.destinatario || '').trim() || 'Sem destinatário' };
        const respostas = respostasDo(p).map(({ item: i, informe: f, peca: pc }) => {
            const falta = i.qtd - i.baixa_qtd;
            const grupo = i.situacao === 'outra' ? (falta ? 'resolver' : 'concluido')
                : ['trocado', 'devolver', 'removida'].includes(i.situacao) ? (falta ? 'voltar' : 'concluido') : null;
            return {
                ...base, grupo, item: i, informe: f, peca: pc, qtd: falta || i.qtd, tecnico: f.tecnico, unidade: f.unidade, em: f.data_atendimento,
                // O que se espera receber: o removido, não o que foi enviado
                imei: i.situacao === 'trocado' ? i.imei_removido : pc.imei
            };
        });
        const semResposta = p.fase !== 'entregue' ? [] : equipamentosComTecnico(p).map(x => (
            { ...base, grupo: 'tecnico', peca: x, qtd: 1, unidade: x.unidade || p.unidade, em: p.entregue_em, imei: x.imei }));
        const antigos = p.pecas.filter(x => x.recebido_antes).map(x => (
            { ...base, grupo: 'concluido', antigo: x.recebido_antes, peca: x, qtd: 1, unidade: x.unidade || p.unidade, em: x.recebido_antes.em, imei: x.imei }));
        return [...respostas, ...semResposta, ...antigos];
    }).filter(l => l.grupo).map(l => ({
        ...l, tecnico: nomeUnico(l.tecnico, config('nomes_iguais')), unidade: (l.unidade || '').trim() || 'Sem unidade', dias: l.em ? Math.max(0, Math.floor((agora - new Date(l.em)) / DIA)) : 0
    }));
}

export async function renderRetornos(el, recarregar = false) {
    alvo = el;
    if (!pedidos || recarregar) {
        if (!pedidos) el.innerHTML = '<div class="empty-state">Carregando os retornos...</div>';
        const { data, error } = await supabaseClient.rpc('controle_retornos');
        if (error) {
            pedidos = null;
            el.innerHTML = `<div class="empty-state">${escapeHtml(textoErro(error, 'Erro ao carregar os retornos. Tente atualizar.'))}</div>`;
            return;
        }
        pedidos = data;
    }
    desenhar();
}

function desenhar() {
    const termo = estado.busca.trim().toLowerCase();
    const todas = linhas().filter(l => (!estado.tipo || l.pedido.tipo === estado.tipo)
        && (!termo || [l.tecnico, l.pedido.destinatario, l.unidade, l.imei, l.peca.imei, l.peca.descricao, l.pedido.referencia, l.informe?.referencia, l.informe?.responsavel]
            .join(' ').toLowerCase().includes(termo)));
    const soma = lista => lista.reduce((s, l) => s + l.qtd, 0);
    const visiveis = todas.filter(l => l.grupo === estado.grupo);

    const grupos = new Map();
    visiveis.forEach(l => {
        // Por envio, a chave é o pedido: duas OS iguais (ou sem OS) não se misturam
        const k = estado.agrupar === 'envio' ? l.pedido.id : norm(l[estado.agrupar]);
        if (!grupos.has(k)) grupos.set(k, []);
        grupos.get(k).push(l);
    });
    const ordenados = [...grupos].map(([chave, lista]) => ({
        chave, nome: estado.agrupar === 'envio' ? `${lista[0].pedido.referencia || 'Sem OS'} · ${(lista[0].pedido.destinatario || '').trim() || 'Sem destinatário'}` : lista[0][estado.agrupar], lista: lista.sort((a, b) => b.dias - a.dias), n: soma(lista), maisAntigo: Math.max(...lista.map(l => l.dias))
    })).sort((a, b) => b.maisAntigo - a.maisAntigo || a.nome.localeCompare(b.nome, 'pt-BR'));

    const opcao = (campo, v, rotulo) => `<option value="${escapeHtml(v)}"${estado[campo] === v ? ' selected' : ''}>${escapeHtml(rotulo)}</option>`;
    const tipos = [...new Set(pedidos.map(p => p.tipo).filter(Boolean))].sort();

    alvo.innerHTML = `
        <div class="painel-alerta beta"><b>Beta.</b> Vem dos informes de quem acompanha o técnico, para os pedidos que saíram a partir de
            <b>${dataBR(config('retornos_desde'))}</b>. Quando o material chegar, marque "Recebido".</div>
        <div class="painel-tiles retornos-tiles" role="group" aria-label="O que mostrar">
            ${Object.entries(GRUPOS).map(([k, g]) => `<div class="painel-tile clicavel${estado.grupo === k ? ' ativo' : ''}" role="button" tabindex="0" aria-pressed="${estado.grupo === k}"
                onclick="retornosFiltro('grupo', '${k}')" onkeydown="if (event.key === 'Enter') this.click()">
                <div class="painel-tile-rotulo">${icone(g.icone)}${g.rotulo}</div>
                <div class="painel-tile-valor">${soma(todas.filter(l => l.grupo === k))}</div>
                <div class="painel-explica">${g.explica}</div></div>`).join('')}
        </div>
        <div class="painel-filtros">
            <select class="kanban-filtro" onchange="retornosFiltro('agrupar', this.value)" title="Agrupar">
                ${opcao('agrupar', 'tecnico', 'Por técnico')}${opcao('agrupar', 'envio', 'Por envio')}${opcao('agrupar', 'unidade', 'Por unidade')}
            </select>
            <select class="kanban-filtro" onchange="retornosFiltro('tipo', this.value)" title="Tipo">
                ${opcao('tipo', '', 'Todos os tipos')}${tipos.map(t => opcao('tipo', t, t)).join('')}
            </select>
            <input type="text" class="retornos-busca" placeholder="Buscar técnico, unidade, IMEI, OS, responsável..." value="${escapeHtml(estado.busca)}"
                oninput="retornosBusca(this)">
        </div>
        ${ordenados.length ? `<div class="retornos-grupos">${ordenados.map(grupoHtml).join('')}</div>`
            : '<div class="empty-state">Nada para mostrar aqui.</div>'}`;
}

function grupoHtml(g) {
    return `<details class="retornos-grupo"${estado.abertos.has(g.chave) ? ' open' : ''} data-grupo="${escapeHtml(g.chave)}" ontoggle="retornosAbrir(this)">
        <summary>
            ${icone('avancar')}${estado.agrupar === 'tecnico' ? seloNome(g.nome) : ''}<span class="retornos-nome">${escapeHtml(g.nome)}</span>
            <span class="retornos-resumo"><b>${g.n}</b> ${g.n === 1 ? 'item' : 'itens'}${estado.grupo !== 'concluido' && g.maisAntigo ? ` · o mais antigo há ${g.maisAntigo} dia${g.maisAntigo === 1 ? '' : 's'}` : ''}</span>
        </summary>
        <div class="table-wrap"><table class="data-table retornos-tabela"><thead><tr>
            <th>Pedido</th><th>${estado.grupo === 'tecnico' ? 'Entrega' : 'Atendimento'}</th><th>${estado.agrupar === 'tecnico' ? 'Unidade' : 'Técnico'}</th>
            <th>Item</th><th>${estado.grupo === 'voltar' ? 'IMEI que volta' : 'IMEI'}</th><th>Situação</th><th></th>
        </tr></thead><tbody>${g.lista.map(linhaHtml).join('')}</tbody></table></div>
    </details>`;
}

function linhaHtml(l) {
    const { item, informe, pedido } = l;
    const id = escapeHtml(pedido.id);
    const os = informe?.referencia && informe.referencia !== pedido.referencia ? `<br><small>usado na OS ${escapeHtml(informe.referencia)}</small>` : '';
    const obs = [item?.obs, informe?.obs, item?.baixa_obs || l.antigo?.obs].filter(Boolean);
    const acao = l.grupo === 'tecnico' ? `<button class="btn-sm btn-neutral" onclick="retornosInformar('${id}', '${escapeHtml(l.peca.chave)}')">Informar</button>`
        : l.grupo === 'concluido' ? `<button class="botao-texto" onclick="${l.antigo ? `retornosDesfazerAntigo('${l.antigo.id}')` : `retornosDesfazer(${item.id})`}">desfazer</button>`
        : `<button class="btn-sm btn-neutral" onclick="retornosBaixa(${item.id})">${l.grupo === 'resolver' ? 'Resolvido' : 'Recebido'}</button>
           ${item.baixa_qtd ? `<button class="botao-texto" onclick="retornosDesfazer(${item.id})">desfazer</button>` : ''}`;
    return `<tr>
        <td><a href="#" onclick="event.preventDefault(); retornosVerEnvio('${id}')">${escapeHtml(pedido.referencia || 'sem referência')}</a>${os}</td>
        <td class="col-date">${dataBR(l.em)}${l.grupo !== 'concluido' && l.dias ? `<br><span class="etiqueta${l.dias > (l.grupo === 'tecnico' ? config('retorno_prazo_dias') : 30) ? ' atraso' : ''}">há ${l.dias} dia${l.dias === 1 ? '' : 's'}</span>` : ''}</td>
        <td>${escapeHtml(estado.agrupar === 'tecnico' ? l.unidade : l.tecnico)}</td>
        <td>${l.peca.tipo === 'quantidade' ? `<b>${l.qtd}×</b> ` : ''}${escapeHtml(nomePeca(l.peca))}</td>
        <td>${l.imei ? imeiHtml(l.imei) : '<span class="small">sem IMEI</span>'}</td>
        <td>${l.antigo ? `recebido em ${dataBR(l.antigo.em)}` : item ? escapeHtml(textoResposta(item, l.peca)) : 'sem resposta'}
            ${item?.baixa_qtd ? `<div><span class="etiqueta ok">${escapeHtml(textoBaixa(item))}</span></div>` : ''}
            ${obs.map(o => `<div class="painel-lista-sub">${escapeHtml(o)}</div>`).join('')}
            ${informe ? `<div class="painel-lista-sub">Responsável: ${escapeHtml(informe.responsavel)}</div>` : ''}</td>
        <td>${acao}</td>
    </tr>`;
}

// --- Ações ---
let esperaBusca = null;
window.retornosBusca = input => {
    estado.busca = input.value;
    clearTimeout(esperaBusca);
    esperaBusca = setTimeout(() => {
        const pos = input.selectionStart;
        desenhar();
        const novo = alvo.querySelector('.retornos-busca');
        novo?.focus();
        novo?.setSelectionRange(pos, pos);
    }, 250);
};
window.retornosFiltro = (campo, valor) => { estado[campo] = valor; desenhar(); };
window.retornosAbrir = el => {
    if (el.open) estado.abertos.add(el.dataset.grupo); else estado.abertos.delete(el.dataset.grupo);
};
window.retornosVerEnvio = id => abrirVisualizacaoEnvio(id);
window.retornosInformar = (id, chave) => {
    const p = pedidos.find(x => x.id === id);
    const peca = p?.pecas.find(x => x.chave === chave);
    if (peca) perguntarEquipamento(p, peca, { responsaveis: config('responsaveis_acompanhamento') || [], aoMudar: () => renderRetornos(alvo, true) });
};

window.retornosBaixa = async id => {
    const l = linhas().find(x => x.item?.id === id);
    if (!l) return;
    const resolver = l.grupo === 'resolver';
    const varios = l.qtd > 1;
    const v = await pedirCampos({
        titulo: resolver ? 'Marcar como resolvido' : 'Recebido na Ranor',
        mensagem: `${nomePeca(l.peca)}${l.imei ? ` · IMEI ${l.imei}` : ''}\nTécnico: ${l.tecnico} (${l.pedido.referencia || 'sem referência'}).`
            + (resolver ? `\n${l.item.obs}` : ''),
        sim: resolver ? 'Resolvido' : 'Marcar recebido',
        campos: [
            ...(varios ? [{ nome: 'qtd', rotulo: `Quantidade (${resolver ? 'faltam resolver' : 'faltam chegar'} ${l.qtd})`, valor: String(l.qtd) }] : []),
            { nome: 'data', rotulo: resolver ? 'Resolvido em' : 'Recebido em', tipo: 'date', valor: hojeInput(), max: hojeInput() },
            { nome: 'obs', rotulo: 'Observação (opcional)', placeholder: resolver ? 'Como foi resolvido' : 'Ex: chegou com outro IMEI' }
        ],
        validar: x => {
            if (varios && !(/^\d+$/.test(x.qtd) && Number(x.qtd) >= 1 && Number(x.qtd) <= l.qtd)) return { campo: 'qtd', mensagem: `Informe de 1 a ${l.qtd}.` };
            const p = problemaData(x.data, { rotulo: 'A data' });
            return p ? { campo: 'data', mensagem: p } : null;
        }
    });
    if (!v) return;
    const { error } = await supabaseClient.rpc('dar_baixa', { item: id, quantidade: varios ? Number(v.qtd) : 1, em: deInput(v.data), observacao: v.obs });
    if (error) toast(textoErro(error, 'Não foi possível registrar.'), 'error');
    else toast(resolver ? 'Marcado como resolvido.' : 'Recebimento registrado.');
    renderRetornos(alvo, true);
};

window.retornosDesfazer = async id => {
    if (!(await confirmar({ titulo: 'Desfazer a baixa?', mensagem: 'O item volta a aparecer como pendente.', sim: 'Desfazer', nao: 'Manter' }))) return;
    const { error } = await supabaseClient.rpc('desfazer_baixa', { item: id });
    if (error) toast(textoErro(error, 'Não foi possível desfazer.'), 'error');
    renderRetornos(alvo, true);
};

// Recebidos marcados na primeira versão desta tela (tabela retornos)
window.retornosDesfazerAntigo = async id => {
    if (!(await confirmar({ titulo: 'Desfazer o recebimento?', mensagem: 'O item volta para "Com o técnico".', sim: 'Desfazer', nao: 'Manter' }))) return;
    if (!(await desfazerRetorno(id))) toast('Não foi possível desfazer.', 'error');
    renderRetornos(alvo, true);
};
