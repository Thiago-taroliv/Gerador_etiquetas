import { supabaseClient, $ } from './config.js';
import { toast } from './toast.js';
import { confirmar } from './dialogo.js';
import { semEnvio, entregaDe, rotuloEntrega } from './entrega.js';

export async function carregarDestinatarios() {
    const { data, error } = await supabaseClient.from('destinatarios').select('*').order('nome', { ascending: true });
    if (error) {
        console.error('Erro ao buscar dados no Supabase:', error.message);
        popularSelectDestinatarios([]);
        return;
    }
    window.__destinatariosSupabase = data || [];
    popularSelectDestinatarios(window.__destinatariosSupabase, $('client_search')?.value || '');
}

// Preenche o seletor; com filtro, mostra só os que batem com nome/documento/endereço
// (o value continua sendo o índice no array completo)
export function popularSelectDestinatarios(arr, filtro = '') {
    const sel = $('client_select');
    const termo = filtro.trim().toLowerCase();
    const termoDoc = termo.replace(/[^0-9a-z]/g, '');
    let encontrados = 0;

    sel.innerHTML = '';
    arr.forEach((c, idx) => {
        if (termo) {
            const texto = [c.nome, c.endereco_linha1, c.endereco_linha2].join(' ').toLowerCase();
            const doc = (c.cpf_cnpj || '').toLowerCase().replace(/[^0-9a-z]/g, '');
            if (!texto.includes(termo) && !(termoDoc && doc.includes(termoDoc))) return;
        }
        const opt = document.createElement('option');
        opt.value = idx;
        opt.textContent = c.nome || ('Sem nome');
        sel.appendChild(opt);
        encontrados++;
    });

    const primeira = document.createElement('option');
    primeira.value = '';
    primeira.textContent = termo ? `— ${encontrados} encontrado(s) —` : '— nenhum —';
    sel.insertBefore(primeira, sel.firstChild);
    sel.value = '';
}

// Procura cadastro existente com mesmo documento ou mesmo nome
function encontrarDuplicado(registro, ignorarId = null) {
    const norm = s => (s || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
    const doc = norm(registro.cpf_cnpj);
    const nome = (registro.nome || '').trim().toLowerCase();
    return (window.__destinatariosSupabase || []).find(d =>
        d.id !== ignorarId &&
        ((doc && norm(d.cpf_cnpj) === doc) || (d.nome || '').trim().toLowerCase() === nome)
    );
}

// Insere um destinatário; se já existir (mesmo CPF/CNPJ ou nome), oferece atualizar o existente
export async function salvarOuAtualizarDestinatario(registro) {
    const existente = encontrarDuplicado(registro);
    let error;

    if (existente) {
        const atualizar = await confirmar({
            titulo: 'Destinatário já cadastrado',
            mensagem: `Já existe um cadastro para "${existente.nome}" (${existente.cpf_cnpj || 'sem documento'}).\n\nQuer atualizar esse cadastro com os dados atuais?`,
            tipo: 'aviso',
            sim: 'Atualizar cadastro',
            nao: 'Cancelar'
        });
        if (!atualizar) return false;
        ({ error } = await supabaseClient.from('destinatarios').update(registro).eq('id', existente.id));
    } else {
        ({ error } = await supabaseClient.from('destinatarios').insert([registro]));
    }

    if (error) {
        toast('Erro ao salvar: ' + error.message, 'error');
        return false;
    }
    toast(existente ? 'Cadastro atualizado na nuvem.' : 'Destinatário salvo na nuvem.');
    await carregarDestinatarios();
    return true;
}

export async function salvarDestinatarioAtual() {
    const nome = $('dest_name').value.trim();
    if (!nome) {
        toast('Preencha pelo menos o Nome para salvar no cadastro.', 'warning');
        return;
    }
    await salvarOuAtualizarDestinatario({
        nome,
        cpf_cnpj: $('dest_doc').value.trim(),
        endereco_linha1: $('dest_addr1').value.trim(),
        endereco_linha2: $('dest_addr2').value.trim(),
        contato: $('dest_phone').value.trim()
    });
}

export async function loadJsonFile() {
    const f = $('file_input').files[0];
    if (!f) { toast('Selecione um arquivo .json primeiro.', 'warning'); return; }
    const r = new FileReader();
    r.onload = async function (e) {
        try {
            const jsonCarregado = JSON.parse(e.target.result);
            if (!Array.isArray(jsonCarregado)) { toast('O arquivo deve conter uma lista de destinatários (Array de objetos).', 'warning'); return; }

            const registrosParaBanco = jsonCarregado.map(r => ({
                nome: r.destinatario || r.nome_cliente || r.name || r.nome || '',
                cpf_cnpj: r.cpf_cnpj || r.cpf || r.cnpj || '',
                endereco_linha1: r.endereco_linha1 || r.addr1 || r.endereco1 || '',
                endereco_linha2: r.endereco_linha2 || r.addr2 || r.endereco2 || '',
                contato: r.contato || r.telefone || r.contact || ''
            })).filter(r => r.nome);

            // Pula quem já está cadastrado (mesmo documento ou nome), inclusive repetidos no próprio arquivo
            const novos = [];
            registrosParaBanco.forEach(reg => {
                const jaExiste = encontrarDuplicado(reg) || novos.some(n =>
                    n.nome.trim().toLowerCase() === reg.nome.trim().toLowerCase());
                if (!jaExiste) novos.push(reg);
            });
            const ignorados = registrosParaBanco.length - novos.length;

            if (novos.length === 0) {
                toast(`Nada a importar: todos os ${ignorados} registro(s) já estão cadastrados.`, 'warning', 5000);
                return;
            }

            const importar = await confirmar({
                titulo: 'Importar destinatários?',
                mensagem: `${novos.length} destinatário(s) novo(s) entram no cadastro.${ignorados ? ` ${ignorados} já cadastrado(s) serão ignorado(s).` : ''}`,
                sim: 'Importar',
                nao: 'Cancelar'
            });
            if (!importar) return;

            const { error } = await supabaseClient.from('destinatarios').insert(novos);
            if (error) toast('Erro ao importar: ' + error.message, 'error');
            else {
                toast(`${novos.length} contato(s) importado(s)${ignorados ? `, ${ignorados} já existente(s) ignorado(s)` : ''}.`, 'success', 5000);
                carregarDestinatarios();
            }
        } catch (err) { toast('Não foi possível ler o arquivo JSON: ' + err.message, 'error'); }
    };
    r.readAsText(f, 'utf-8');
}

export async function exportToJSON() {
    const { data, error } = await supabaseClient.from('destinatarios').select('*');
    if (error) {
        toast('Erro ao ler o banco para exportar: ' + error.message, 'error');
        return;
    }
    if (!data || data.length === 0) {
        toast('O cadastro está vazio. Nada para exportar.', 'warning');
        return;
    }
    // Remove id e created_at para que a reimportação não gere conflitos
    const limpo = data.map(({ id, created_at, ...rest }) => rest);
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(limpo, null, 2));
    const dlAnchorElem = document.createElement('a');
    dlAnchorElem.setAttribute("href", dataStr);
    dlAnchorElem.setAttribute("download", "backup_base_envio.json");
    dlAnchorElem.click();
}

// --- FUNÇÕES DO HISTÓRICO ---

// Campos da tabela historico montados a partir dos dados do formulário
// Retirada / instalação na Ranor: a coluna transportadora guarda a forma de saída (aparece no kanban e nos filtros)
function montarRegistroHistorico(dados) {
    return {
        remetente: dados.sender_company,
        destinatario: dados.dest_name,
        unidade: dados.unit_name || dados.dest_name,
        referencia: dados.reference,
        tipo_doc: dados.doc_type || dados.docType || 'não informado',
        itens: dados.items,
        transportadora: semEnvio(dados) ? rotuloEntrega(entregaDe(dados)) : dados.carrier,
        // Snapshot completo para regeração futura (sem o vínculo interno)
        dados_completos: { ...dados, historico_id: undefined }
    };
}

// --- FASES DO PEDIDO (KANBAN) ---

// Colunas do kanban, na ordem do fluxo: as etapas da configuração dos equipamentos.
// 'cancelado' é uma fase válida, mas fica fora das colunas. A NF anda em paralelo (selo no card, ver estadoNF).
export const FASES = [
    { chave: 'rascunho',     rotulo: 'Rascunho' },
    { chave: 'a_configurar', rotulo: 'A configurar' },
    { chave: 'configurando', rotulo: 'Em configuração' },
    { chave: 'pronto',       rotulo: 'Pronto p/ envio' },
    { chave: 'despachado',   rotulo: 'Despachado' },
    { chave: 'entregue',     rotulo: 'Entregue' }
];

export const ordemFase = chave => FASES.findIndex(f => f.chave === chave);
export const rotuloFase = chave => chave === 'cancelado' ? 'Cancelado' : (FASES.find(f => f.chave === chave)?.rotulo || chave);

// Fases antes da saída: o pedido ainda pode juntar com outro, ter a NF marcada, mudar os itens
export const FASES_ANTES_DA_SAIDA = ['rascunho', 'a_configurar', 'configurando', 'pronto'];

// NF do pedido, guardada no status: email = pedida ao financeiro, nf_emitida = emitida.
// 'nao_pedida' | 'pedida' | 'emitida'
export const estadoNF = (status = {}) => status?.nf_emitida ? 'emitida' : status?.email ? 'pedida' : 'nao_pedida';
export const ROTULOS_NF = { nao_pedida: 'NF não pedida', pedida: 'NF pedida', emitida: 'NF emitida' };

// Guarda quando a NF foi pedida e emitida (para o painel); desmarcar apaga a data.
// Só carimba quando a marcação acabou de mudar (anterior): pedido antigo sem a data fica sem ela.
function carimbarNF(status, anterior = {}) {
    const agora = new Date().toISOString();
    const s = { ...status };
    if (s.email && !s.email_em && !anterior?.email) s.email_em = agora;
    if (!s.email) delete s.email_em;
    if (s.nf_emitida && !s.nf_emitida_em && !anterior?.nf_emitida) s.nf_emitida_em = agora;
    if (!s.nf_emitida) delete s.nf_emitida_em;
    return s;
}

// Fase que as ações já feitas (e-mail, etiqueta, romaneio) indicam: a primeira delas tira o pedido
// do rascunho e ele vai para "A configurar". Daí em diante ele anda pelo quadro (a configuração é manual).
export function faseSugerida(status = {}) {
    return status.email || status.romaneio || status.etiqueta ? 'a_configurar' : 'rascunho';
}

// Só avança: reimprimir algo de um pedido já despachado não o faz voltar. Cancelado não muda.
export function proximaFase(faseAtual, status) {
    if (faseAtual === 'cancelado') return faseAtual;
    const sugerida = faseSugerida(status);
    return ordemFase(sugerida) > ordemFase(faseAtual) ? sugerida : faseAtual;
}

// Colunas do sql/datas_retornos.sql: se o SQL ainda não foi rodado, grava o resto sem elas
const COLUNAS_CONFIRMACAO = ['despacho_confirmado', 'entrega_confirmada'];
const faltaColuna = error => COLUNAS_CONFIRMACAO.some(c => String(error?.message || '').includes(c));

async function gravarNoHistorico(id, campos) {
    let { error } = await supabaseClient.from('historico').update(campos).eq('id', id);
    if (error && faltaColuna(error)) {
        console.warn('Rode o sql/datas_retornos.sql: a confirmação das datas não foi gravada.');
        const resto = { ...campos };
        COLUNAS_CONFIRMACAO.forEach(c => delete resto[c]);
        ({ error } = await supabaseClient.from('historico').update(resto).eq('id', id));
    }
    return error;
}

// Move o pedido para outra fase. extras: outros campos a gravar junto, ex. { rastreio }.
// extras.fase_em: quando a fase começou de fato (ex. a data de entrega informada); sem ele, agora.
export async function moverFase(id, fase, extras = {}) {
    const error = await gravarNoHistorico(id, { fase, fase_em: new Date().toISOString(), ...extras });
    if (error) {
        console.error('Erro ao mover fase:', error.message);
        return false;
    }
    return true;
}

// Fase atual gravada no banco (null se falhou)
export async function faseDoPedido(id) {
    const { data, error } = await supabaseClient.from('historico').select('fase').eq('id', id).single();
    if (error) {
        console.error('Erro ao buscar fase:', error.message);
        return null;
    }
    return data.fase;
}

// campos: { rastreio, frete } ou as datas corrigidas ({ despachado_em, despacho_confirmado, entregue_em, ... })
export async function atualizarDespacho(id, campos) {
    const error = await gravarNoHistorico(id, campos);
    if (error) {
        console.error('Erro ao salvar rastreio:', error.message);
        return false;
    }
    return true;
}

// Cancela o pedido. mescladoEm: id do envio que absorveu este (junção de pedidos)
export async function cancelarPedido(id, mescladoEm = null) {
    return moverFase(id, 'cancelado', mescladoEm ? { mesclado_em: mescladoEm } : {});
}

// Pedidos do kanban: tudo que não foi entregue nem cancelado, mais os entregues dos últimos 30 dias
export async function carregarKanban() {
    const desde = new Date(Date.now() - 30 * 864e5).toISOString();
    const { data, error } = await supabaseClient
        .from('historico')
        .select('*')
        .neq('fase', 'cancelado')
        .or(`fase.neq.entregue,fase_em.gte."${desde}"`)
        .order('fase_em', { ascending: false });

    if (error) {
        console.error('Erro ao buscar kanban:', error.message);
        return null;
    }
    return data || [];
}

// Pedidos sem NF emitida mexidos desde a data informada (candidatos a junção)
export async function carregarCandidatosJuncao(desde) {
    const [hist, rasc] = await Promise.all([
        supabaseClient.from('historico').select('*')
            .in('fase', FASES_ANTES_DA_SAIDA)
            .is('mesclado_em', null)
            .or(`created_at.gte."${desde}",fase_em.gte."${desde}"`),
        supabaseClient.from('pedidos_pendentes').select('*').gte('created_at', desde)
    ]);
    if (hist.error || rasc.error) {
        console.error('Erro ao buscar pedidos para junção:', (hist.error || rasc.error).message);
        return null;
    }
    // Rascunho já gerado aparece pelo registro do histórico
    return {
        historico: (hist.data || []).filter(r => !r.status?.nf_emitida),
        rascunhos: (rasc.data || []).filter(r => !r.dados_completos?.historico_id)
    };
}

// Cria ou atualiza o registro do envio no histórico.
// historicoId: registro já criado para este envio (evita duplicar ao gerar de novo).
// etapas: o que acabou de ser feito, ex. { etiqueta: true } — soma ao status existente.
// Retorna { id, fase, faseAnterior, faseEmAnterior }, ou null em caso de erro.
export async function registrarNoHistorico(dados, historicoId = null, etapas = {}) {
    const registro = montarRegistroHistorico(dados);

    if (historicoId) {
        const { data: atual } = await supabaseClient
            .from('historico').select('status, fase, fase_em, dados_completos').eq('id', historicoId).single();

        if (atual) {
            // Reimprimir depois de uma junção não pode apagar o registro dos pedidos juntados
            const mesclados = atual.dados_completos?.mesclados;
            if (mesclados && !registro.dados_completos.mesclados) registro.dados_completos.mesclados = mesclados;
            const rascunhoEm = atual.dados_completos?.rascunho_em;
            if (rascunhoEm && !registro.dados_completos.rascunho_em) registro.dados_completos.rascunho_em = rascunhoEm;
            const status = carimbarNF({ email: false, etiqueta: false, romaneio: false, ...(atual.status || {}), ...etapas }, atual.status);
            const faseAnterior = atual.fase || 'rascunho';
            const fase = proximaFase(faseAnterior, status);
            const update = { ...registro, status, fase };
            if (fase !== faseAnterior) update.fase_em = new Date().toISOString();

            const { error } = await supabaseClient
                .from('historico').update(update).eq('id', historicoId);
            if (error) {
                console.error('Erro ao atualizar histórico:', error.message);
                return null;
            }
            return { id: historicoId, fase, faseAnterior, faseEmAnterior: atual.fase_em };
        }
        // Registro foi apagado: cai para criar um novo
    }

    const status = carimbarNF({ email: false, etiqueta: false, romaneio: false, ...etapas });
    const fase = faseSugerida(status);
    const { data, error } = await supabaseClient
        .from('historico').insert([{ ...registro, status, fase }]).select();

    if (error) {
        console.error('Erro ao salvar no histórico:', error.message);
        return null;
    }
    return { id: data[0].id, fase, faseAnterior: 'rascunho', faseEmAnterior: null };
}

export const HISTORICO_POR_PAGINA = 50;

// Filtros do Histórico, aplicados no banco (a busca vale para todos os pedidos, não só os carregados).
// filtros: { termo, fase, tipo, desde (ISO) }. termo procura em destinatário, unidade, referência,
// rastreio e transportadora; com 6 dígitos ou mais, também nos IMEIs dos itens.
function consultaHistorico(colunas, { termo = '', fase = '', tipo = '', desde = '' } = {}, comImei = true) {
    let q = supabaseClient.from('historico').select(colunas);
    // Vírgula, parênteses e curingas quebram o filtro "or" do Supabase
    const t = String(termo).replace(/[,()*%\\"]/g, ' ').trim();
    if (t) {
        const campos = ['destinatario', 'unidade', 'referencia', 'rastreio', 'transportadora'].map(c => `${c}.ilike.*${t}*`);
        if (comImei && /^\d{6,}$/.test(t)) campos.push(`dados_completos->>items.ilike.*${t}*`);
        q = q.or(campos.join(','));
    }
    if (fase === 'em_andamento') q = q.in('fase', FASES_ANTES_DA_SAIDA);
    else if (fase) q = q.eq('fase', fase);
    if (tipo) q = q.eq('dados_completos->>planilha_tipo', tipo);
    if (desde) q = q.gte('created_at', desde);
    return q.order('created_at', { ascending: false });
}

// pagina 0 = 50 mais recentes, pagina 1 = os 50 seguintes, ... null em caso de erro.
export async function carregarHistorico(pagina = 0, filtros = {}) {
    const inicio = pagina * HISTORICO_POR_PAGINA;
    const buscar = comImei => consultaHistorico('*', filtros, comImei).range(inicio, inicio + HISTORICO_POR_PAGINA - 1);
    let { data, error } = await buscar(true);
    if (error && filtros.termo) ({ data, error } = await buscar(false));
    if (error) {
        console.error('Erro ao buscar histórico:', error.message);
        return null;
    }
    return data || [];
}

// Todos os pedidos dos filtros (para ver como planilha), até o limite. { pedidos, cortado } ou null.
export async function carregarHistoricoCompleto(filtros = {}, limite = 3000) {
    const todos = [];
    for (let de = 0; de < limite; de += 500) {
        let { data, error } = await consultaHistorico('*', filtros, true).range(de, Math.min(de + 499, limite - 1));
        if (error && filtros.termo) ({ data, error } = await consultaHistorico('*', filtros, false).range(de, Math.min(de + 499, limite - 1)));
        if (error) {
            console.error('Erro ao buscar histórico:', error.message);
            return null;
        }
        todos.push(...data);
        if (data.length < 500) return { pedidos: todos, cortado: false };
    }
    return { pedidos: todos, cortado: true };
}

// Grava as etapas do status (e-mail, romaneio, etiqueta, NF emitida) e avança a fase se for o caso
// (desmarcar não faz voltar). Retorna { status, fase, faseAnterior, faseEmAnterior, fase_em } ou null em caso de erro.
export async function atualizarStatusHistorico(reg, statusMarcado) {
    const novoStatus = carimbarNF(statusMarcado, reg.status);
    const faseAnterior = reg.fase || 'rascunho';
    const fase = proximaFase(faseAnterior, novoStatus);
    const update = { status: novoStatus, fase };
    if (fase !== faseAnterior) update.fase_em = new Date().toISOString();

    const { error } = await supabaseClient
        .from('historico')
        .update(update)
        .eq('id', reg.id);

    if (error) {
        console.error('Erro ao atualizar status:', error.message);
        return null;
    }
    return { status: novoStatus, fase, faseAnterior, faseEmAnterior: reg.fase_em, fase_em: update.fase_em || reg.fase_em };
}

// Guarda no registro do histórico se as linhas da planilha de envio saem com kits montados
export async function gravarEscolhaKits(id, montar) {
    const { data, error } = await supabaseClient.from('historico').select('dados_completos').eq('id', id).single();
    if (error || !data) {
        console.error('Erro ao ler registro para gravar kits:', error?.message);
        return false;
    }
    const { error: erroUpdate } = await supabaseClient.from('historico')
        .update({ dados_completos: { ...(data.dados_completos || {}), montar_kits: montar } }).eq('id', id);
    if (erroUpdate) {
        console.error('Erro ao gravar escolha de kits:', erroUpdate.message);
        return false;
    }
    return true;
}

// --- PAINEL ---

// Pedidos para o painel: criados ou despachados desde a data, sem os cancelados.
// Não traz os dados do formulário (pesados). semColunas: o sql/painel.sql ainda não foi rodado.
// Também traz os que estão em trânsito (despachados e não entregues), de qualquer data, para as pendências.
// semColunas: o sql/painel.sql ainda não foi rodado. semConfirmacao: o sql/datas_retornos.sql ainda não foi rodado.
export async function carregarDadosPainel(desde) {
    const base = 'id, created_at, fase, fase_em, despachado_em, frete, rastreio, transportadora, destinatario, unidade, referencia, status, rascunho_em:dados_completos->>rascunho_em, entrega:dados_completos->>entrega, tipo:dados_completos->>planilha_tipo';
    const buscar = async colunas => {
        const todos = [];
        for (let de = 0; ; de += 1000) {
            const { data, error } = await supabaseClient.from('historico').select(colunas)
                .neq('fase', 'cancelado')
                .or(`created_at.gte."${desde}",despachado_em.gte."${desde}",fase.eq.despachado`)
                .order('created_at', { ascending: true })
                .range(de, de + 999);
            if (error) return { error };
            todos.push(...data);
            if (data.length < 1000) return { data: todos };
        }
    };
    const tentativas = [
        { colunas: base + ', entregue_em, fases_em, despacho_confirmado, entrega_confirmada', semColunas: false, semConfirmacao: false },
        { colunas: base + ', entregue_em, fases_em', semColunas: false, semConfirmacao: true },
        { colunas: base, semColunas: true, semConfirmacao: true }
    ];
    for (const t of tentativas) {
        const r = await buscar(t.colunas);
        if (!r.error) return { pedidos: r.data, semColunas: t.semColunas, semConfirmacao: t.semConfirmacao };
        console.warn('Painel:', r.error.message);
    }
    console.error('Erro ao carregar o painel.');
    return null;
}

// Painel > Configuração: pedidos que chegaram em "Pronto p/ envio" desde a data, com os itens e as datas das fases.
// Cancelados ficam fora (os juntados em outro pedido viram cancelados e os itens deles já estão no outro).
// Devolve { pedidos } ou null (ex. sem a coluna fases_em: falta rodar o sql/painel.sql).
export async function carregarDadosConfiguracao(desde) {
    const base = 'id, created_at, fase, fase_em, fases_em, despachado_em, entregue_em, frete, rastreio, transportadora, destinatario, unidade, referencia, tipo:dados_completos->>planilha_tipo, itens:dados_completos->items';
    const buscar = async colunas => {
        const todos = [];
        for (let de = 0; ; de += 1000) {
            const { data, error } = await supabaseClient.from('historico').select(colunas)
                .neq('fase', 'cancelado')
                .not('fases_em->pronto', 'is', null)
                .gte('fases_em->>pronto', desde)
                .order('created_at', { ascending: true })
                .range(de, de + 999);
            if (error) return { error };
            todos.push(...data);
            if (data.length < 1000) return { data: todos };
        }
    };
    for (const colunas of [base + ', despacho_confirmado, entrega_confirmada', base]) {
        const r = await buscar(colunas);
        if (!r.error) return { pedidos: r.data };
        console.warn('Painel (configuração):', r.error.message);
    }
    return null;
}

// --- MARCAR ENTREGAS EM LOTE ---

const COLUNAS_ENTREGA = 'id, created_at, destinatario, unidade, referencia, transportadora, rastreio, fase, fase_em, fases_em, despachado_em, entregue_em, entrega:dados_completos->>entrega';

// Despachados (em trânsito), do mais antigo para o mais novo
export async function carregarEmTransito() {
    const { data, error } = await supabaseClient.from('historico').select(COLUNAS_ENTREGA)
        .eq('fase', 'despachado').order('despachado_em', { ascending: true }).limit(1000);
    if (error) {
        console.error('Erro ao buscar pedidos em trânsito:', error.message);
        return null;
    }
    return data || [];
}

// Entregues com alguma data não confirmada (os mais recentes primeiro). { pedidos } ou { semColunas: true } ou null.
export async function carregarEntreguesNaoConfirmados() {
    const { data, error } = await supabaseClient.from('historico')
        .select(COLUNAS_ENTREGA + ', despacho_confirmado, entrega_confirmada')
        .eq('fase', 'entregue')
        .or('entrega_confirmada.eq.false,despacho_confirmado.eq.false')
        .order('fase_em', { ascending: false }).limit(1000);
    if (error) {
        if (faltaColuna(error)) return { semColunas: true };
        console.error('Erro ao buscar entregues:', error.message);
        return null;
    }
    return { pedidos: data || [] };
}

// --- RETORNOS DE MATERIAL (beta) ---

// Envios despachados desde a data com tipo que gera retorno (ex. MAN, COR, FOR), com os itens
export async function carregarEnviosComRetorno(tipos, desde) {
    const todos = [];
    for (let de = 0; ; de += 1000) {
        let q = supabaseClient.from('historico')
            .select('id, destinatario, unidade, referencia, transportadora, fase, despachado_em, tipo:dados_completos->>planilha_tipo, itens:dados_completos->items, client_mode:dados_completos->>client_mode, unit_name:dados_completos->>unit_name')
            .in('fase', ['despachado', 'entregue'])
            .in('dados_completos->>planilha_tipo', tipos);
        if (desde) q = q.gte('despachado_em', desde);
        const { data, error } = await q.order('despachado_em', { ascending: true }).range(de, de + 999);
        if (error) {
            console.error('Erro ao buscar envios com retorno:', error.message);
            return null;
        }
        todos.push(...data);
        if (data.length < 1000) return todos;
    }
}

// Unidades já recebidas de volta. null: a tabela não existe (sql/datas_retornos.sql não foi rodado).
export async function carregarRetornos() {
    const todos = [];
    for (let de = 0; ; de += 1000) {
        const { data, error } = await supabaseClient.from('retornos').select('*').range(de, de + 999);
        if (error) {
            console.warn('Retornos:', error.message);
            return null;
        }
        todos.push(...data);
        if (data.length < 1000) return todos;
    }
}

export async function registrarRetorno({ historico_id, chave, recebido_em, obs }) {
    const { data: sessao } = await supabaseClient.auth.getSession();
    const { data, error } = await supabaseClient.from('retornos')
        .upsert([{ historico_id: String(historico_id), chave, recebido_em, obs: obs || null, registrado_por: sessao?.session?.user?.email || null }],
            { onConflict: 'historico_id,chave' })
        .select();
    if (error) {
        console.error('Erro ao registrar retorno:', error.message);
        return null;
    }
    return data[0];
}

export async function desfazerRetorno(id) {
    const { error } = await supabaseClient.from('retornos').delete().eq('id', id);
    if (error) {
        console.error('Erro ao desfazer retorno:', error.message);
        return false;
    }
    return true;
}

// Um pedido completo (para abrir o detalhe a partir do painel)
export async function carregarPedido(id) {
    const { data, error } = await supabaseClient.from('historico').select('*').eq('id', id).single();
    if (error) {
        console.error('Erro ao buscar pedido:', error.message);
        return null;
    }
    return data;
}

// Envios que vieram da planilha de estoque (para reconhecer uma reimportação): rascunhos e histórico
export async function carregarOrigensEstoque() {
    const [rasc, hist, anexRasc, anexHist] = await Promise.all([
        supabaseClient.from('pedidos_pendentes').select('id, dados_completos')
            .eq('dados_completos->origem->>perfil', 'estoque'),
        supabaseClient.from('historico').select('id, fase, origem:dados_completos->origem')
            .eq('dados_completos->origem->>perfil', 'estoque'),
        // Envios da planilha juntados dentro de outro pedido (dados_completos.origens_estoque)
        supabaseClient.from('pedidos_pendentes').select('id, origens:dados_completos->origens_estoque')
            .not('dados_completos->origens_estoque', 'is', null),
        supabaseClient.from('historico').select('id, fase, origens:dados_completos->origens_estoque')
            .not('dados_completos->origens_estoque', 'is', null)
    ]);
    const erro = [rasc, hist, anexRasc, anexHist].find(r => r.error)?.error;
    if (erro) {
        console.error('Erro ao buscar envios importados:', erro.message);
        return null;
    }
    const anexados = [...(anexRasc.data || []), ...(anexHist.data || []).filter(h => h.fase !== 'cancelado')]
        .flatMap(r => Array.isArray(r.origens) ? r.origens : []);
    return { rascunhos: rasc.data || [], historico: hist.data || [], anexados };
}

// --- FUNÇÕES DE PEDIDOS EM ANDAMENTO (RASCUNHOS) ---

export async function salvarPendente(dados, draftId = null, silencioso = false) {
    const registro = {
        destinatario: dados.dest_name || 'Sem Destinatário',
        unidade: dados.unit_name || dados.dest_name || '',
        referencia: dados.reference || '',
        dados_completos: dados
    };

    let result;
    if (draftId) {
        // Atualiza rascunho existente
        result = await supabaseClient.from('pedidos_pendentes').update(registro).eq('id', draftId).select();
    } else {
        // Cria um novo rascunho
        result = await supabaseClient.from('pedidos_pendentes').insert([registro]).select();
    }

    const { data, error } = result;

    if (error) {
        console.error('Erro ao salvar rascunho:', error.message);
        toast('Erro ao salvar o rascunho: ' + error.message, 'error');
        return null;
    } else {
        if (!silencioso) toast('Rascunho salvo.');
        return data[0]; // Retorna o registro salvo (com ID)
    }
}

export async function carregarPendentes() {
    const { data, error } = await supabaseClient
        .from('pedidos_pendentes')
        .select('*')
        .order('created_at', { ascending: false });

    if (error) {
        console.error('Erro ao buscar rascunhos:', error.message);
        return [];
    }
    return data || [];
}

export async function deletarPendente(id, perguntar = true) {
    if (perguntar) {
        const ok = await confirmar({
            titulo: 'Excluir este rascunho?',
            mensagem: 'Os dados dele serão apagados e não dá para desfazer.',
            tipo: 'perigo',
            sim: 'Excluir rascunho',
            nao: 'Manter'
        });
        if (!ok) return false;
    }

    const { error } = await supabaseClient.from('pedidos_pendentes').delete().eq('id', id);

    if (error) {
        console.error('Erro ao deletar rascunho:', error.message);
        toast('Erro ao excluir o rascunho: ' + error.message, 'error');
        return false;
    }
    return true;
}

export async function concluirPendente(id) {
    // 1. Busca os dados do rascunho
    const { data: rascunho, error: errBusca } = await supabaseClient
        .from('pedidos_pendentes')
        .select('*')
        .eq('id', id)
        .single();

    if (errBusca || !rascunho) {
        toast('Não encontramos o rascunho para concluir. Atualize a página e tente de novo.', 'error');
        return false;
    }

    // 2. Salva no histórico (se já foi gerado antes, atualiza o mesmo registro em vez de duplicar)
    const dadosFormulario = { ...rascunho.dados_completos, rascunho_em: rascunho.created_at };
    const salvo = await registrarNoHistorico(dadosFormulario, dadosFormulario.historico_id || null);
    if (!salvo) {
        // Não apaga o rascunho se o histórico falhou, para não perder dados
        toast('Erro ao salvar no Histórico. O rascunho foi mantido.', 'error');
        return false;
    }

    // 3. Deleta o rascunho
    const { error: errDel } = await supabaseClient.from('pedidos_pendentes').delete().eq('id', id);
    if(errDel) console.error("Erro ao remover rascunho concluido: ", errDel);

    toast('Pedido concluído e enviado para o Histórico.');
    return true;
}
