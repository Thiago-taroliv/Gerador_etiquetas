// Informe de uso e retorno: o que o técnico fez com cada peça enviada, o que volta e o IMEI do que foi removido.
// Usado na tela de acompanhamento e no Painel > Retornos. As regras são conferidas no banco (sql/informes.sql).
import { supabaseClient, escapeHtml } from './config.js';
import { abrirModal } from './envioView.js';
import { confirmar } from './dialogo.js';
import { hojeInput, problemaData, dataBR } from './datas.js';
import { toast } from './toast.js';

export const SITUACOES = {
    trocado: 'Usou no lugar de outro',
    instalado: 'Usou em instalação nova',
    usado: 'Usados',
    devolver: 'Não usou, vai devolver',
    ficou: 'Não usou, ficou com o técnico',
    outra: 'Outra situação',
    removida: 'Peças antigas removidas que vão voltar'
};
const DA_UNIDADE = ['trocado', 'instalado', 'devolver', 'ficou', 'outra'];
const DA_QUANTIDADE = { usado: 'Usados', devolver: 'Vão voltar', ficou: 'Ficaram com o técnico', outra: 'Outra situação', removida: 'Peças antigas que vão voltar' };
const CHAVE_RESPONSAVEL = 'informe_responsavel';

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

// Frase de uma resposta. Ex.: "3 usados", "Usou no lugar de outro · removido 8612..."
export function textoResposta(item, peca) {
    if (peca?.tipo === 'quantidade') return `${DA_QUANTIDADE[item.situacao]}: ${item.qtd}`;
    const removido = item.situacao === 'trocado' ? ` · removido ${item.imei_removido || 'sem IMEI'}` : '';
    return SITUACOES[item.situacao] + removido;
}

// Baixa da Ranor em uma resposta, ou ''
export function textoBaixa(item) {
    if (!item.baixa_qtd) return '';
    const parte = item.baixa_qtd < item.qtd ? ` ${item.baixa_qtd} de ${item.qtd}` : '';
    return `${item.situacao === 'outra' ? 'resolvido' : 'recebido na Ranor'}${parte} em ${dataBR(item.baixa_em)}`;
}

// O que cada peça ainda aceita neste informe: o que falta + o que está com o técnico + o que este informe já respondeu
function pecasDoFormulario(pedido, informeId) {
    const respostas = pedido.informes.flatMap(f => f.itens.map(i => ({ ...i, informe: f.id, em: f.data_atendimento })));
    return pedido.pecas.map(p => {
        const daPeca = respostas.filter(r => r.chave === p.chave);
        const minhas = daPeca.filter(r => r.informe === informeId);
        const abertas = minhas.filter(r => !r.baixa_qtd);
        const comTecnico = daPeca.filter(r => r.informe !== informeId && r.situacao === 'ficou');
        const soma = l => l.filter(r => r.situacao !== 'removida').reduce((s, r) => s + r.qtd, 0);
        return {
            ...p, abertas,
            fechadas: minhas.filter(r => r.baixa_qtd),
            comTecnico: soma(comTecnico),
            desde: comTecnico[0]?.em,
            disponivel: p.falta + soma(comTecnico) + soma(abertas)
        };
    }).filter(p => p.disponivel > 0 || p.abertas.length || p.fechadas.length);
}

const obsHtml = (obs, dica) => `
    <button type="button" class="link-btn inf-abrir-obs">+ observação</button>
    <label class="inf-obs">Observação<input type="text" data-c="obs" value="${escapeHtml(obs)}" placeholder="${dica}"></label>`;

function pecaHtml(p) {
    const obs = p.abertas.find(r => r.obs)?.obs || '';
    const avisos = [
        p.comTecnico ? `Com o técnico desde ${dataBR(p.desde)}${p.tipo === 'quantidade' ? `: ${p.comTecnico}` : ''}. Informe aqui se já usou ou vai devolver.` : '',
        ...p.fechadas.map(r => `✓ ${textoResposta(r, p)} (${textoBaixa(r)}). Não muda mais.`)
    ].filter(Boolean).map(t => `<div class="small">${escapeHtml(t)}</div>`).join('');
    const titulo = `<div class="inf-titulo"><b>${escapeHtml(nomePeca(p))}</b>
        ${p.tipo === 'quantidade' ? `<span class="small">enviados: ${p.qtd}${p.disponivel < p.qtd ? ` · a informar: ${p.disponivel}` : ''}</span>`
            : `<span class="visao-num">${p.imei ? `IMEI ${escapeHtml(p.imei)}` : 'sem IMEI registrado'}</span>`}
        ${p.com_chip ? '<span class="small">com chip</span>' : ''}
        ${p.unidade ? `<span class="small">${escapeHtml(p.unidade)}</span>` : ''}</div>`;

    if (p.tipo === 'quantidade') {
        const valor = s => p.abertas.filter(r => r.situacao === s).reduce((t, r) => t + r.qtd, 0) || '';
        return `<div class="inf-peca${obs ? ' com-obs' : ''}" data-chave="${escapeHtml(p.chave)}">${titulo}${avisos}
            <div class="inf-qtds">${Object.entries(DA_QUANTIDADE).filter(([s]) => p.disponivel > 0 || s === 'removida').map(([s, rotulo]) =>
                `<label>${rotulo}<input type="number" min="0" ${s === 'removida' ? '' : `max="${p.disponivel}"`} inputmode="numeric" data-q="${s}" value="${valor(s)}" placeholder="0"></label>`).join('')}</div>
            ${obsHtml(obs, 'O que aconteceu com estas peças')}</div>`;
    }
    if (p.disponivel <= 0) return `<div class="inf-peca">${titulo}${avisos}</div>`;
    const atual = p.abertas[0];
    const ilegivel = atual?.situacao === 'trocado' && !atual.imei_removido;
    return `<div class="inf-peca${obs ? ' com-obs' : ''}" data-chave="${escapeHtml(p.chave)}" data-sit="${atual?.situacao || ''}">${titulo}${avisos}
        <select data-c="situacao" aria-label="O que aconteceu com ${escapeHtml(nomePeca(p))} ${escapeHtml(p.imei)}">
            <option value="">${p.comTecnico ? 'Continua com o técnico' : 'Ainda não sei'}</option>
            ${DA_UNIDADE.map(s => `<option value="${s}"${s === atual?.situacao ? ' selected' : ''}>${SITUACOES[s]}</option>`).join('')}
        </select>
        <div class="inf-removido">
            <label>IMEI do equipamento removido<input type="text" data-c="imei_removido" autocomplete="off" value="${escapeHtml(atual?.imei_removido)}" placeholder="Digite ou bipe o número"></label>
            <label class="inf-check"><input type="checkbox" data-c="ilegivel"${ilegivel ? ' checked' : ''}> Não dá para ler o IMEI</label>
        </div>
        ${obsHtml(obs, 'Ex.: ficou com o cliente, perdido, danificado')}</div>`;
}

// Lê o formulário. { cabecalho, itens, resumo } ou { problema, campo }
function ler(card, pecas) {
    const c = nome => card.querySelector(`[data-cab="${nome}"]`);
    const cabecalho = Object.fromEntries([...card.querySelectorAll('[data-cab]')].map(el => [el.dataset.cab, el.value.trim()]));
    for (const [nome, rotulo] of [['tecnico', 'o técnico'], ['unidade', 'a unidade'], ['responsavel', 'o responsável da Ranor']]) {
        if (!cabecalho[nome]) return { problema: `Informe ${rotulo}.`, campo: c(nome) };
    }
    const ruim = problemaData(cabecalho.data_atendimento, { rotulo: 'A data do atendimento' });
    if (ruim) return { problema: ruim, campo: c('data_atendimento') };

    const itens = [], resumo = [];
    const removidos = new Set();
    for (const el of card.querySelectorAll('.inf-peca[data-chave]')) {
        const p = pecas.find(x => x.chave === el.dataset.chave);
        const nome = `${nomePeca(p)}${p.imei ? ` ${p.imei}` : ''}`;
        const campoObs = el.querySelector('[data-c="obs"]');
        const obs = campoObs.value.trim();
        const doItem = [];
        const pedirObs = problema => { el.classList.add('com-obs'); return { problema, campo: campoObs }; };

        if (p.tipo === 'quantidade') {
            let soma = 0;
            for (const campo of el.querySelectorAll('[data-q]')) {
                const n = campo.value === '' && !campo.validity.badInput ? 0 : Number(campo.value || NaN);
                if (!Number.isInteger(n) || n < 0 || n > 999) return { problema: `${nome}: quantidade inválida.`, campo };
                if (!n) continue;
                if (campo.dataset.q !== 'removida') soma += n;
                doItem.push({ chave: p.chave, situacao: campo.dataset.q, qtd: n, obs });
            }
            if (soma > p.disponivel) return { problema: `${nome}: a soma dá ${soma}, mas só há ${p.disponivel} para informar.`, campo: el.querySelector('[data-q]') };
            if (doItem.some(i => i.situacao === 'outra') && !obs) return pedirObs(`${nome}: explique na observação o que aconteceu.`);
            if (obs && !doItem.length) return { problema: `${nome}: tem observação, mas falta a quantidade.`, campo: el.querySelector('[data-q]') };
        } else {
            const situacao = el.querySelector('[data-c="situacao"]').value;
            if (!situacao) {
                if (obs) return { problema: `${nome}: tem observação, mas falta escolher o que aconteceu.`, campo: el.querySelector('[data-c="situacao"]') };
                continue;
            }
            const item = { chave: p.chave, situacao, qtd: 1, obs };
            if (situacao === 'outra' && !obs) return pedirObs(`${nome}: explique na observação o que aconteceu.`);
            if (situacao === 'trocado') {
                const campo = el.querySelector('[data-c="imei_removido"]');
                const imei = campo.value.replace(/\s/g, '');
                if (el.querySelector('[data-c="ilegivel"]').checked) {
                    if (!obs) return pedirObs(`${nome}: descreva na observação o equipamento removido, já que o IMEI não dá para ler.`);
                } else {
                    if (!imei) return { problema: `${nome}: informe o IMEI do equipamento removido.`, campo };
                    if (imei === p.imei) return { problema: `${nome}: o IMEI removido é igual ao do equipamento enviado.`, campo };
                    if (removidos.has(imei)) return { problema: `O IMEI removido ${imei} está em mais de um item.`, campo };
                    removidos.add(imei);
                    item.imei_removido = imei;
                }
            }
            doItem.push(item);
        }
        itens.push(...doItem);
        if (doItem.length) resumo.push(`${nome}\n${doItem.map(i => `   ${textoResposta(i, p)}`).join('\n')}${obs ? `\n   Obs.: ${obs}` : ''}`);
    }
    if (!itens.length && !pecas.some(p => p.fechadas.length)) return { problema: 'Informe o que aconteceu com pelo menos um item.', campo: card.querySelector('.inf-peca select, .inf-peca input') };
    return { cabecalho, itens, resumo };
}

// pedido: { id, destinatario, unidade, referencia, pecas, informes }. informeId: corrige um informe existente.
// aoSalvar: chamada depois de gravar.
export function abrirInforme(pedido, { informeId = null, responsaveis = [], aoSalvar = () => {} } = {}) {
    const antigo = pedido.informes.find(f => f.id === informeId);
    const pecas = pecasDoFormulario(pedido, informeId);
    if (!pecas.length) { toast('Todos os itens deste pedido já foram informados. Para mudar algo, use "Corrigir" no informe.', 'warning'); return; }
    const unidades = [...new Set(pecas.map(p => p.unidade).filter(Boolean))];
    let ultimo = '';
    try { ultimo = localStorage.getItem(CHAVE_RESPONSAVEL) || ''; } catch (e) { /* ignora */ }
    const cab = antigo || {
        tecnico: pedido.destinatario, unidade: unidades.length > 1 ? '' : unidades[0] || pedido.unidade, responsavel: ultimo,
        referencia: pedido.referencia, data_atendimento: hojeInput(), obs: ''
    };
    // Sem lista em Configurações, o nome é digitado. Quem já saiu da lista continua no informe antigo.
    const nomes = antigo && !responsaveis.includes(antigo.responsavel) ? [...responsaveis, antigo.responsavel] : responsaveis;
    const texto = (nome, rotulo, extra = '') => `<label>${rotulo}<input type="text" data-cab="${nome}" value="${escapeHtml(cab[nome])}" ${extra}></label>`;

    const modal = abrirModal(`
        <div class="modal-header visao-topo">
            <div><strong>${antigo ? 'Corrigir informe' : 'Informar uso e retorno'}</strong>
                <div class="visao-sub">${escapeHtml([pedido.destinatario, pedido.referencia].filter(Boolean).join(' · '))}</div></div>
            <button class="modal-close" data-fechar title="Fechar (Esc)">&times;</button>
        </div>
        <div class="inf-cabecalho">
            ${texto('tecnico', 'Técnico')}
            ${texto('unidade', 'Unidade em que ele está', 'list="inf_unidades"')}
            <datalist id="inf_unidades">${unidades.map(u => `<option value="${escapeHtml(u)}">`).join('')}</datalist>
            ${responsaveis.length ? `<label>Responsável Ranor<select data-cab="responsavel"><option value="">Escolha...</option>
                ${nomes.map(n => `<option${n === cab.responsavel ? ' selected' : ''}>${escapeHtml(n)}</option>`).join('')}</select></label>`
                : texto('responsavel', 'Responsável Ranor')}
            <label>Data do atendimento<input type="date" data-cab="data_atendimento" max="${hojeInput()}" value="${escapeHtml(cab.data_atendimento)}"></label>
            ${texto('referencia', 'OS/ticket do atendimento')}
        </div>
        <div class="small inf-dica">Responda só o que você já sabe. O resto continua como "falta informar".</div>
        <div class="inf-pecas">${pecas.map(pecaHtml).join('')}</div>
        <label>Observação geral (opcional)<textarea rows="2" data-cab="obs" placeholder="Sobre o atendimento como um todo">${escapeHtml(cab.obs)}</textarea></label>
        <div class="inf-erro" role="alert"></div>
        <div class="modal-actions">
            <button type="button" class="btn-neutral" data-fechar>Cancelar</button>
            <button type="button" data-enviar>Revisar e enviar</button>
        </div>`, 'visao-card inf-card', async () => !mudou || confirmar({
            titulo: 'Fechar sem enviar?', mensagem: 'O que você preencheu neste informe será perdido.', tipo: 'aviso', sim: 'Fechar', nao: 'Continuar aqui'
        }));
    const card = modal.card;
    let mudou = false;

    card.addEventListener('input', () => { mudou = true; });
    card.addEventListener('change', e => {
        mudou = true;
        const el = e.target.closest('.inf-peca');
        if (e.target.dataset.c === 'situacao') {
            el.dataset.sit = e.target.value;
            if (e.target.value === 'trocado') el.querySelector('[data-c="imei_removido"]').focus();
            if (e.target.value === 'outra') el.classList.add('com-obs');
        }
        if (e.target.dataset.c === 'ilegivel') {
            el.querySelector('[data-c="imei_removido"]').disabled = e.target.checked;
            if (e.target.checked) el.classList.add('com-obs');
        }
        if (e.target.dataset.q === 'outra' && Number(e.target.value) > 0) el.classList.add('com-obs');
    });
    card.querySelectorAll('[data-c="ilegivel"]:checked').forEach(x => { x.closest('.inf-removido').querySelector('[data-c="imei_removido"]').disabled = true; });

    async function enviar() {
        const erro = card.querySelector('.inf-erro');
        erro.textContent = '';
        const r = ler(card, pecas);
        if (r.problema) { erro.textContent = r.problema; r.campo?.focus(); return; }
        const ok = await confirmar({
            titulo: `O atendimento foi em ${dataBR(r.cabecalho.data_atendimento)}?`,
            mensagem: `Técnico: ${r.cabecalho.tecnico}\nUnidade: ${r.cabecalho.unidade}\nResponsável Ranor: ${r.cabecalho.responsavel}`,
            detalhe: r.resumo.join('\n\n') || undefined,
            sim: 'Sim, enviar', nao: 'Voltar'
        });
        if (!ok) return;
        const botao = card.querySelector('[data-enviar]');
        botao.disabled = true;
        const gravar = confirmado => supabaseClient.rpc('salvar_informe', {
            pedido: pedido.id, informe: informeId, cabecalho: r.cabecalho, itens: r.itens, confirmado
        });
        let { data, error } = await gravar(false);
        if (!error && data.avisos) {
            if (!(await confirmar({ titulo: 'Confira o IMEI removido', mensagem: data.avisos.join('\n'), tipo: 'aviso', sim: 'Está certo, enviar', nao: 'Voltar e corrigir' }))) {
                botao.disabled = false;
                return;
            }
            ({ data, error } = await gravar(true));
        }
        botao.disabled = false;
        if (error) { erro.textContent = textoErro(error, 'Não foi possível enviar o informe. Tente de novo.'); return; }
        try { localStorage.setItem(CHAVE_RESPONSAVEL, r.cabecalho.responsavel); } catch (e) { /* ignora */ }
        modal.fechar();
        toast(antigo ? 'Informe corrigido.' : 'Informe enviado.');
        aoSalvar();
    }

    card.addEventListener('click', e => {
        if (e.target.closest('.inf-abrir-obs')) {
            const el = e.target.closest('.inf-peca');
            el.classList.add('com-obs');
            el.querySelector('[data-c="obs"]').focus();
        }
        if (e.target.closest('[data-enviar]')) enviar();
    });
}

export async function excluirInforme(informe) {
    const ok = await confirmar({
        titulo: 'Excluir este informe?',
        mensagem: `Atendimento de ${dataBR(informe.data_atendimento)}, técnico ${informe.tecnico}. Os itens dele voltam para "falta informar".`,
        tipo: 'perigo', sim: 'Excluir', nao: 'Manter'
    });
    if (!ok) return false;
    const { error } = await supabaseClient.rpc('excluir_informe', { informe: informe.id });
    if (error) { toast(textoErro(error, 'Não foi possível excluir o informe.'), 'error'); return false; }
    toast('Informe excluído.');
    return true;
}
