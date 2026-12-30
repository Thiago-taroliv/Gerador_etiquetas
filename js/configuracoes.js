// Configurações editáveis (tabela configuracoes, ver sql/configuracoes.sql).
// Sem linha no banco (ou sem a tabela) vale o padrão daqui, então o programa funciona igual.
// carregarConfiguracoes roda uma vez depois do login; config(chave) é síncrona.
import { supabaseClient } from './config.js';
import { FORMAS_ENTREGA } from './entrega.js';

export const PADROES = {
    // E-mails do financeiro que recebem o pedido de nota fiscal
    financeiro_emails: ['michele.miranda@ranor.com.br', 'jaqueline.cristiane@ranor.com.br'],
    // Remetentes do select "Selecionar remetente"; o "padrao" é o dos envios importados e do "Novo pedido"
    remetentes: [
        { id: 'ranor', company: 'Ranor Rastreamento', cnpj: '10.980.591/0001-64',
          address: 'Coronel João de Barros, 427B \n 37900-049 - Centro, Passos-MG', padrao: true },
        { id: 'nortrack', company: 'NORTRACK OPERAÇÕES LTDA', cnpj: '58.231.979/0001-99',
          address: 'R JULIETA FILIPINI,47, SALA 01 \n 06030-510 – UMUARAMA, OSASCO – SP' }
    ],
    // Motivo da planilha de estoque -> Tipo da planilha de envio (o motivo "começa com", sem acento)
    motivo_tipo: [
        { comeca: 'manut', tipo: 'MAN' },
        { comeca: 'instal', tipo: 'INS' },
        { comeca: 'correc', tipo: 'COR' },
        { comeca: 'corret', tipo: 'COR' },
        { comeca: 'fornec', tipo: 'FOR' }
    ],
    // Planilha de estoque: envios que não vão por transportadora (o texto aparece no produto, cliente ou motivo)
    entrega_regras: [{ contem: 'rfleet', entrega: 'retirada' }],
    // Dias na fase até o card ficar amarelo / vermelho no kanban
    kanban_atraso: { a_configurar: [2, 5], configurando: [2, 5], pronto: [1, 3] },
    // Pedidos do mesmo técnico nos últimos N dias são oferecidos para juntar
    juncao_dias: 7,
    transportadora_padrao: 'Jadlog',
    // Opções do campo Transportadora. Enquanto a lista não é salva, entram também as já usadas nos pedidos.
    transportadoras: ['Jadlog', 'Correios', 'Sedex', 'Sedex 12'],
    // Textos fixos do e-mail ao financeiro
    email_textos: { assunto: 'Nota fiscal para envio', saudacao: 'Olá financeiro,' },
    // Planilha de importação de veículos: Chip_Telefone fixo e o nome do cliente na plataforma por unidade
    veiculos_telefone: '1111111111111',
    plataforma_clientes: [],
    // Informes e retornos: só contam os pedidos que saíram a partir deste dia ('AAAA-MM-DD'). O sql/informes.sql tem o mesmo padrão.
    retornos_desde: '2026-11-24',
    // Opções de "Responsável Ranor" no informe de uso e retorno. Lista vazia: o nome é digitado.
    responsaveis_acompanhamento: [],
    // Dias com o técnico, sem resposta, até o equipamento ganhar destaque
    retorno_prazo_dias: 15,
    // Técnicos com mais de um nome nos pedidos: "nome que aparece = outro nome = outro nome"
    nomes_iguais: ['EFRAIN ANDRIEL CAETENI NASCIMENTO = EFRAIN ANDRIEL', 'BRUNO - (JR SOLUCOES) = BRUNO JR'],
    // Sites de rastreio por transportadora (o nome é comparado com a transportadora do pedido).
    // Na URL, {codigo} é trocado pelo código de rastreio; sem ele, o site abre e o código vai para a área de transferência.
    rastreio_links: [
        { nome: 'Jadlog', url: 'https://www.jadlog.com.br/jadlog/home' },
        { nome: 'Correios', url: 'https://rastreamento.correios.com.br/app/index.php' }
    ]
};

let salvas = new Map(); // chave -> { valor, atualizado_por, atualizado_em }
let tabelaOk = true;

export async function carregarConfiguracoes() {
    const { data, error } = await supabaseClient.from('configuracoes').select('*');
    tabelaOk = !error;
    if (error) {
        console.error('Erro ao buscar configurações (usando os padrões):', error.message);
        return false;
    }
    salvas = new Map((data || []).map(r => [r.chave, r]));
    return true;
}

export const configuracoesNoBanco = () => tabelaOk;
export const config = chave => salvas.has(chave) ? salvas.get(chave).valor : PADROES[chave];
export const infoConfiguracao = chave => salvas.get(chave) || null;

// Prazos de atraso por fase: só as fases do padrão (prazo salvo para uma fase que não existe mais é ignorado)
export function prazosAtraso() {
    const salvo = config('kanban_atraso') || {};
    return Object.fromEntries(Object.entries(PADROES.kanban_atraso)
        .map(([fase, padrao]) => [fase, Array.isArray(salvo[fase]) ? [...salvo[fase]] : [...padrao]]));
}

async function emailAtual() {
    const { data } = await supabaseClient.auth.getSession();
    return data?.session?.user?.email || null;
}

export async function salvarConfiguracao(chave, valor) {
    const registro = { chave, valor, atualizado_por: await emailAtual(), atualizado_em: new Date().toISOString() };
    const { error } = await supabaseClient.from('configuracoes').upsert([registro], { onConflict: 'chave' });
    if (error) {
        console.error('Erro ao salvar configuração:', error.message);
        return false;
    }
    salvas.set(chave, registro);
    return true;
}

// Apaga a linha: volta ao padrão do código
export async function restaurarPadrao(chave) {
    const { error } = await supabaseClient.from('configuracoes').delete().eq('chave', chave);
    if (error) {
        console.error('Erro ao restaurar configuração:', error.message);
        return false;
    }
    salvas.delete(chave);
    return true;
}

// --- Transportadoras (opções do campo no formulário) ---
let usadas = null; // nomes já usados nos pedidos; null = ainda não buscados

export async function carregarTransportadorasUsadas() {
    if (usadas) return;
    const { data, error } = await supabaseClient.from('historico').select('transportadora')
        .not('transportadora', 'is', null).order('created_at', { ascending: false }).limit(1000);
    if (error) {
        console.error('Erro ao buscar transportadoras usadas:', error.message);
        return;
    }
    // Pedido sem envio guarda a forma de saída nessa coluna: não é transportadora
    const formas = FORMAS_ENTREGA.map(f => normNome(f.rotulo));
    usadas = data.map(r => r.transportadora).filter(t => !formas.includes(normNome(t)));
}

// Sem repetir nomes que só mudam em maiúsculas, acento ou espaço (vale o primeiro)
export function semRepetir(nomes) {
    const vistos = new Set();
    return nomes.map(n => String(n || '').trim()).filter(n => {
        const k = normNome(n);
        if (!k || vistos.has(k)) return false;
        vistos.add(k);
        return true;
    });
}

// Lista salva em Configurações; sem ela, o padrão + as já usadas. A transportadora padrão sempre aparece.
export const transportadoras = () => semRepetir(salvas.has('transportadoras')
    ? [...config('transportadoras'), config('transportadora_padrao')]
    : [...PADROES.transportadoras, config('transportadora_padrao'), ...(usadas || [])]);

// Nome que representa o técnico no acompanhamento e nos retornos (o pedido continua com o nome original)
export function nomeUnico(nome, iguais) {
    const linha = (iguais || []).map(l => l.split('=').map(n => n.trim())).find(nomes => nomes.some(n => normNome(n) && normNome(n) === normNome(nome)));
    return linha ? linha.find(Boolean) : nome;
}

export const mesmaTransportadora = (a, b) => normNome(a) === normNome(b);

// Inclui na lista de todos. Relê antes, para não apagar o que outra pessoa acabou de incluir.
export async function adicionarTransportadora(nome) {
    await Promise.all([carregarConfiguracoes(), carregarTransportadorasUsadas()]);
    return salvarConfiguracao('transportadoras', semRepetir([...transportadoras(), nome]));
}

// --- Sites de rastreio ---
const normNome = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
export const sitesRastreio = () => config('rastreio_links') || [];
// Site da transportadora do pedido: o primeiro cujo nome aparece na transportadora (ou o contrário)
// sites: a tela de acompanhamento recebe os dela do banco (o perfil não lê as configurações)
export function siteRastreio(transportadora, sites = sitesRastreio()) {
    const t = normNome(transportadora);
    if (!t) return null;
    const achar = n => sites.find(s => normNome(s.nome) && (n.includes(normNome(s.nome)) || normNome(s.nome).includes(n))) || null;
    // Sedex e PAC são dos Correios, quando não têm site próprio cadastrado
    return achar(t) || (/^(sedex|pac$)/.test(t) ? achar('correios') : null);
}
// Endereço para abrir: com {codigo} na URL, já vem com o código
export const urlRastreio = (site, codigo) => site.url.includes('{codigo}') ? site.url.replace(/\{codigo\}/g, encodeURIComponent(codigo || '')) : site.url;

// --- Remetentes ---
export const remetentes = () => config('remetentes') || [];
export const remetentePadrao = () => remetentes().find(r => r.padrao) || remetentes()[0] || null;
export const remetentePorId = id => remetentes().find(r => r.id === id) || null;
const soDigitos = s => String(s || '').replace(/\D/g, '');
export const remetentePorCnpj = cnpj => soDigitos(cnpj) ? remetentes().find(r => soDigitos(r.cnpj) === soDigitos(cnpj)) || null : null;
