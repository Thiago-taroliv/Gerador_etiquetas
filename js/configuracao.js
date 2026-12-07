// Painel > Configuração: itens configurados/testados pelo setor e tempo de configuração.
// Um pedido conta no período pela data em que chegou em "Pronto p/ envio" (fases_em.pronto, do sql/painel.sql).
// Tempos em horas úteis (expediente abaixo, seg a sex; feriados não são descontados):
//   espera = A configurar -> Em configuração; configuração = Em configuração -> Pronto p/ envio.
// O tempo é gravado por pedido, não por item; o tempo de cada tipo é estimado de dois jeitos:
//   por unidade: o tempo do pedido dividido igualmente entre as peças configuradas dele;
//   em pedidos só deste item: tempo total ÷ quantidade, só nos pedidos que têm apenas esse item configurado.
// O que conta como configurado: rastreador, teclado, sensor, CHICOTE C1, conversor e kits.
// O resto (chip, outros chicotes avulsos, leitor RFID...) é adicional: contado à parte, sem tempo.
// Kit conta como kit e também como cada peça da receita (todas são testadas no kit).
import { $, escapeHtml } from './config.js';
import { carregarDadosConfiguracao } from './db.js';
import { carregarReceitas } from './kitReceitas.js';
import { papelDoItem } from './planilha.js';
import { periodo, preencherSelect, ordenarPt, tile, graficoBarras, graficoColunas, tabela, guardarLista, fmtData, media, mediana, MESES } from './painel.js';

// Expediente, em minutos do dia: 7h42 às 18h com almoço das 12h30 às 14h (o almoço varia; este é o horário de referência)
const JANELAS = [[7 * 60 + 42, 12 * 60 + 30], [14 * 60, 18 * 60]];
const MIN_DIA = JANELAS.reduce((s, [a, b]) => s + b - a, 0);
const TEXTO_EXPEDIENTE = 'seg a sex, 7h42 às 18h, almoço considerado das 12h30 às 14h';

// Avulsos que contam (além de rastreador e teclado); o resto é adicional
const AVULSO_CONTA = /SENSOR|\bCHICOTE C1\b|CONVERSOR/;

let cache = null;   // { pedidos, receitas, desde }
let alvo = null;

const norm = s => String(s || '').trim().toUpperCase();
const t = iso => iso ? new Date(iso).getTime() : null;
const naFase = (r, f) => t(r.fases_em?.[f]);

// Minutos úteis entre dois instantes
export function minutosUteis(a, b) {
    if (a == null || b == null || b < a) return null;
    let total = 0;
    const d = new Date(a);
    for (let dia = new Date(d.getFullYear(), d.getMonth(), d.getDate()); dia.getTime() < b; dia.setDate(dia.getDate() + 1)) {
        if (dia.getDay() === 0 || dia.getDay() === 6) continue;
        for (const [i, f] of JANELAS) {
            const ini = new Date(dia.getFullYear(), dia.getMonth(), dia.getDate(), 0, i).getTime();
            const fim = new Date(dia.getFullYear(), dia.getMonth(), dia.getDate(), 0, f).getTime();
            total += Math.max(0, Math.min(fim, b) - Math.max(ini, a));
        }
    }
    return total / 6e4;
}

export function fmtHoras(min) {
    if (min == null) return '—';
    if (min < 59.5) return `${Math.round(min)} min`;
    const h = Math.floor(min / 60), m = Math.round(min % 60);
    return m === 60 ? `${h + 1}h` : `${h}h${m ? String(m).padStart(2, '0') : ''}`;
}
const fmtDiasUteis = min => min == null || min < MIN_DIA ? '' : `${(min / MIN_DIA).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} dias úteis`;
const num = n => n.toLocaleString('pt-BR');

// Linhas de um pedido: as que contam ({ desc, qtd, kit, comps: [{ desc, qtd }] por kit, semReceita })
// e as adicionais ({ desc, qtd }: itens que vão no envio mas não são configurados)
function linhasDoPedido(itens, receitas) {
    const receita = nome => receitas.find(r => norm(r.nome) === nome);
    const linhas = [], adicionais = [];
    (itens || []).forEach(it => {
        const desc = norm(it.desc);
        if (!desc) return;
        const papel = papelDoItem(it);
        const qtd = parseInt(it.qty, 10) || (it.imeis || []).length || 1;
        if (papel === 'ignorar') return;
        if (papel === 'kit') {
            const comps = it.kit?.componentes?.length
                ? it.kit.componentes.map(c => ({ desc: norm(c.desc), qtd: parseInt(c.qtd, 10) || 1 }))
                : receita(desc)?.componentes.map(c => ({ desc: norm(c.nome), qtd: parseInt(c.qtd, 10) || 1 })) || null;
            linhas.push({ desc, qtd, kit: true, comps: comps || [], semReceita: !comps });
        } else if (papel === 'rastreador' || papel === 'teclado' || AVULSO_CONTA.test(desc)) {
            linhas.push({ desc, qtd, kit: false });
        } else {
            adicionais.push({ desc, qtd });
        }
    });
    return { linhas, adicionais };
}

// Peças físicas do pedido (kit sem receita conta como 1 peça)
const pecasDe = linhas => linhas.reduce((s, l) => s + (l.kit ? l.qtd * (l.comps.reduce((a, c) => a + c.qtd, 0) || 1) : l.qtd), 0);

// Pedido com as contas feitas
function preparar(r, receitas) {
    const { linhas, adicionais } = linhasDoPedido(r.itens, receitas);
    const ac = naFase(r, 'a_configurar'), cf = naFase(r, 'configurando'), pr = naFase(r, 'pronto');
    // Menos de 1 minuto útil: card só foi passado pelas colunas, não mede o trabalho
    const config = cf && pr ? minutosUteis(cf, pr) : null;
    const espera = ac && cf ? minutosUteis(ac, cf) : null;
    return {
        r, linhas, adicionais, pecas: pecasDe(linhas), pronto: pr,
        config: config != null && config >= 1 ? config : null,
        espera,
        semEtapa: !cf,
        semTempo: !!cf && !(config >= 1)
    };
}

async function carregar(desde, recarregar) {
    if (cache && !recarregar && cache.desde <= desde) return true;
    const [dados, receitas] = await Promise.all([carregarDadosConfiguracao(desde), carregarReceitas()]);
    if (!dados) return false;
    cache = { pedidos: dados.pedidos, receitas, desde };
    return true;
}

export async function renderConfiguracao(el, recarregar = false) {
    alvo = el;
    const p = periodo();
    // 12 meses antes do fim do período (gráfico mensal) ou o início do período, o que for antes
    const mesesAtras = new Date(p.ate.getFullYear(), p.ate.getMonth() - 11, 1);
    const desde = (p.de < mesesAtras ? p.de : mesesAtras).toISOString();
    if (!cache || recarregar) el.innerHTML = '<div class="empty-state">Carregando...</div>';
    if (!(await carregar(desde, recarregar))) {
        $('painel_aviso').innerHTML = '<div class="painel-alerta">⚠ Não foi possível carregar. Se ainda não rodou, rode o <code>sql/painel.sql</code> no SQL Editor do Supabase: é ele que grava quando cada pedido entra em cada coluna.</div>';
        el.innerHTML = '';
        return;
    }
    desenharConfiguracao();
}

export function desenharConfiguracao() {
    if (!cache || !alvo) return;
    const p = periodo();
    const todos = cache.pedidos;
    const tecnico = preencherSelect('painel_tecnico', ordenarPt(todos.map(r => r.destinatario)), 'Todos os técnicos');
    const unidade = preencherSelect('painel_unidade', ordenarPt(todos.map(r => r.unidade)), 'Todas as unidades');
    const tipo = preencherSelect('painel_tipo', ordenarPt(todos.map(r => r.tipo)), 'Todos os tipos');
    const passa = r => (!tecnico || (r.destinatario || '').trim() === tecnico)
        && (!unidade || (r.unidade || '').trim() === unidade)
        && (!tipo || (r.tipo || '').trim() === tipo);
    const entre = (x, per) => x != null && x >= per.de.getTime() && x < per.ate.getTime();

    const preparados = todos.filter(passa).map(r => preparar(r, cache.receitas));
    const doPeriodoTodos = preparados.filter(x => entre(x.pronto, p));
    // Só com adicionais (sem nada configurado) fica fora das contas de configuração
    const doPeriodo = doPeriodoTodos.filter(x => x.pecas > 0);
    const comTempo = doPeriodo.filter(x => x.config != null);
    const semEtapa = doPeriodo.filter(x => x.semEtapa);
    const semTempo = doPeriodo.filter(x => x.semTempo);
    const semReceita = doPeriodo.filter(x => x.linhas.some(l => l.semReceita));

    // Por tipo: peças (avulsas e em kits) e kits
    const pecas = new Map(), kits = new Map();
    const novo = () => ({ avulso: 0, emKit: 0, qtd: 0, pedidos: new Set(), somaTempo: 0, qtdComTempo: 0, puroTempo: 0, puroQtd: 0, puroN: 0 });
    const pegar = (m, k) => { if (!m.has(k)) m.set(k, novo()); return m.get(k); };
    doPeriodo.forEach(x => {
        const porPeca = x.config != null ? x.config / x.pecas : null;
        x.linhas.forEach(l => {
            if (l.kit) {
                const k = pegar(kits, l.desc);
                const pecasKit = l.comps.reduce((a, c) => a + c.qtd, 0) || 1;
                k.qtd += l.qtd;
                k.pedidos.add(x.r);
                if (porPeca != null) { k.somaTempo += porPeca * pecasKit * l.qtd; k.qtdComTempo += l.qtd; }
                l.comps.forEach(c => {
                    const e = pegar(pecas, c.desc);
                    const n = c.qtd * l.qtd;
                    e.emKit += n;
                    e.pedidos.add(x.r);
                    if (porPeca != null) { e.somaTempo += porPeca * n; e.qtdComTempo += n; }
                });
            } else {
                const e = pegar(pecas, l.desc);
                e.avulso += l.qtd;
                e.pedidos.add(x.r);
                if (porPeca != null) { e.somaTempo += porPeca * l.qtd; e.qtdComTempo += l.qtd; }
            }
        });
        // Pedido com um único item configurado: tempo direto daquele item
        const descs = new Set(x.linhas.map(l => (l.kit ? 'k:' : 'p:') + l.desc));
        if (x.config != null && descs.size === 1) {
            const l0 = x.linhas[0];
            const e = pegar(l0.kit ? kits : pecas, l0.desc);
            e.puroTempo += x.config;
            e.puroQtd += x.linhas.reduce((s, l) => s + l.qtd, 0);
            e.puroN++;
        }
    });
    const total = e => e.avulso + e.emKit;
    const listaPecas = [...pecas.entries()].map(([desc, e]) => ({ desc, ...e, qtd: total(e) })).sort((a, b) => b.qtd - a.qtd);
    const listaKits = [...kits.entries()].map(([desc, e]) => ({ desc, ...e })).sort((a, b) => b.qtd - a.qtd);
    const totalPecas = doPeriodo.reduce((s, x) => s + x.pecas, 0);

    // Adicionais: contados à parte, de todos os pedidos do período
    const adic = new Map();
    doPeriodoTodos.forEach(x => x.adicionais.forEach(a => {
        const e = adic.get(a.desc) || { qtd: 0, pedidos: new Set() };
        e.qtd += a.qtd;
        e.pedidos.add(x.r);
        adic.set(a.desc, e);
    }));
    const listaAdic = [...adic.entries()].map(([desc, e]) => ({ desc, ...e })).sort((a, b) => b.qtd - a.qtd);
    const totalAdic = listaAdic.reduce((s, a) => s + a.qtd, 0);
    const barrasAdic = listaAdic.map((a, i) => ({
        rotulo: a.desc, valor: a.qtd, texto: `${num(a.qtd)} · ${a.pedidos.size} pedido(s)`,
        tip: `${a.desc}: ${num(a.qtd)} em ${a.pedidos.size} pedido(s) · clique para ver`,
        lista: guardarLista(`cfg_a${i}`, a.desc, 'Pedidos do período com este item adicional (não entra na contagem de configurados).', [...a.pedidos])
    }));
    const totalKits = listaKits.reduce((s, k) => s + k.qtd, 0);

    // Números do topo
    const tempos = comTempo.map(x => x.config);
    const esperas = doPeriodo.map(x => x.espera).filter(x => x != null);
    const pecasComTempo = comTempo.reduce((s, x) => s + x.pecas, 0);
    const porPecaGeral = pecasComTempo ? tempos.reduce((s, x) => s + x, 0) / pecasComTempo : null;

    // Peças por mês: 12 meses terminando no mês do fim do período
    const ultimo = new Date(p.ate - 1);
    const meses = Array.from({ length: 12 }, (_, i) => {
        const de = new Date(ultimo.getFullYear(), ultimo.getMonth() - 11 + i, 1);
        const ate = new Date(de.getFullYear(), de.getMonth() + 1, 1);
        const doMes = preparados.filter(x => x.pecas > 0 && entre(x.pronto, { de, ate }));
        const valor = doMes.reduce((s, x) => s + x.pecas, 0);
        return {
            rotulo: MESES[de.getMonth()] + (de.getMonth() === 0 || i === 0 ? `/${String(de.getFullYear()).slice(2)}` : ''),
            rotuloLongo: `${MESES[de.getMonth()]}/${de.getFullYear()}`,
            valor, pedidos: doMes.length,
            tip: `${MESES[de.getMonth()]}/${de.getFullYear()}: ${num(valor)} peça(s) em ${doMes.length} pedido(s)`
        };
    });

    // Listas que os números abrem (modal do painel)
    const extraTempo = r => fmtHoras(preparar(r, cache.receitas).config);
    const porTempo = l => [...l].sort((a, b) => (b.config ?? -1) - (a.config ?? -1)).map(x => x.r);
    guardarLista('cfg_todos', 'Pedidos configurados', 'Chegaram em "Pronto p/ envio" no período. Última coluna: tempo em configuração (horas úteis).', porTempo(doPeriodo), extraTempo);
    guardarLista('cfg_tempo', 'Tempo em configuração', 'De "Em configuração" a "Pronto p/ envio", em horas úteis.', porTempo(comTempo), extraTempo);
    guardarLista('cfg_sem_etapa', 'Sem passar por "Em configuração"', 'Foram direto para "Pronto p/ envio": não dá para medir o tempo de configuração.', semEtapa.map(x => x.r));
    guardarLista('cfg_sem_tempo', 'Tempo menor que 1 minuto útil', 'O card passou por "Em configuração" e foi para "Pronto" logo em seguida (ou fora do expediente): fica fora do tempo.', semTempo.map(x => x.r));
    guardarLista('cfg_sem_receita', 'Kits sem receita', 'Kits digitados que não têm receita com o mesmo nome em "Montar kit": contam como kit, mas as peças não entram.', semReceita.map(x => x.r));

    // Barras de quantidade por tipo
    const barras = [
        ...listaKits.map((k, i) => ({
            rotulo: k.desc, valor: k.qtd, texto: `${num(k.qtd)} kit(s)`,
            tip: `${k.desc}: ${num(k.qtd)} kit(s) em ${k.pedidos.size} pedido(s) · clique para ver`,
            lista: guardarLista(`cfg_k${i}`, k.desc, 'Pedidos do período com este kit.', porTempo(doPeriodo.filter(x => k.pedidos.has(x.r))), extraTempo)
        })),
        ...listaPecas.map((e, i) => ({
            rotulo: e.desc, valor: e.qtd,
            texto: `${num(e.qtd)}` + (e.emKit && e.avulso ? ` · ${num(e.avulso)} avulsos + ${num(e.emKit)} em kits` : e.emKit ? ' · todos em kits' : ''),
            tip: `${e.desc}: ${num(e.qtd)} (${num(e.avulso)} avulsos, ${num(e.emKit)} em kits) em ${e.pedidos.size} pedido(s) · clique para ver`,
            lista: guardarLista(`cfg_p${i}`, e.desc, 'Pedidos do período com este item (avulso ou em kit).', porTempo(doPeriodo.filter(x => e.pedidos.has(x.r))), extraTempo)
        }))
    ];

    const linhaTempo = (e, unidade) => {
        const porUn = e.qtdComTempo ? e.somaTempo / e.qtdComTempo : null;
        const puro = e.puroQtd ? e.puroTempo / e.puroQtd : null;
        return `<tr>
            <td>${escapeHtml(e.desc)}</td>
            <td class="num">${num(e.qtd)} ${unidade}${unidade === 'peça(s)' && e.emKit ? `<div class="painel-lista-sub">${num(e.avulso)} avulsos + ${num(e.emKit)} em kits</div>` : ''}</td>
            <td class="num"><b>${fmtHoras(porUn)}</b>${e.qtdComTempo ? `<div class="painel-lista-sub">${num(e.qtdComTempo)} com tempo</div>` : ''}</td>
            <td class="num">${puro != null ? `<b>${fmtHoras(puro)}</b><div class="painel-lista-sub">${e.puroN} pedido(s)${e.puroN < 3 ? ' · pouca amostra' : ''}</div>` : '<span class="painel-lista-sub">sem pedido só deste item</span>'}</td>
        </tr>`;
    };

    const nomePeriodo = `${fmtData(p.de)} a ${fmtData(new Date(p.ate - 1))}`;
    $('painel_aviso').innerHTML = '';
    const itensPend = [
        { n: semEtapa.length, chave: 'cfg_sem_etapa', titulo: 'Pularam "Em configuração"', dica: 'Foram direto para Pronto: ficam fora do tempo.' },
        { n: semTempo.length, chave: 'cfg_sem_tempo', titulo: 'Tempo menor que 1 minuto útil', dica: 'Card passado pelas colunas de uma vez: ficam fora do tempo.' },
        { n: semReceita.length, chave: 'cfg_sem_receita', titulo: 'Kits sem receita', dica: 'As peças desses kits não entram na contagem.' }
    ];
    const totalPend = itensPend.reduce((s, i) => s + i.n, 0);

    alvo.innerHTML = `
        <div class="painel-tiles">
            ${tile({ rotulo: 'Peças configuradas', valor: num(totalPecas), hero: true, lista: 'cfg_todos',
                sub: `${num(totalKits)} kit(s) · ${doPeriodo.length} pedido(s)<div>${nomePeriodo}</div>`,
                explica: 'Rastreadores, teclados, sensores, chicotes C1 e conversores, avulsos ou dentro de kits, dos pedidos que chegaram em "Pronto p/ envio" no período.' })}
            ${tile({ rotulo: 'Tempo médio de configuração', valor: fmtHoras(media(tempos)), lista: 'cfg_tempo',
                sub: tempos.length ? `mediana ${fmtHoras(mediana(tempos))} · ${tempos.length} pedido(s)` : 'nenhum pedido com tempo medido',
                explica: 'Por pedido, de "Em configuração" a "Pronto p/ envio", em horas úteis.' })}
            ${tile({ rotulo: 'Tempo por peça', valor: fmtHoras(porPecaGeral),
                sub: pecasComTempo ? `${num(pecasComTempo)} peça(s) com tempo medido` : '—',
                explica: 'Tempo de configuração somado ÷ peças desses pedidos.' })}
            ${tile({ rotulo: 'Espera para começar', valor: fmtHoras(media(esperas)),
                sub: esperas.length ? `mediana ${fmtHoras(mediana(esperas))}${fmtDiasUteis(media(esperas)) ? ` · ≈ ${fmtDiasUteis(media(esperas))}` : ''} · ${esperas.length} pedido(s)` : 'nenhum pedido com as duas datas',
                explica: 'De "A configurar" a "Em configuração", em horas úteis: quanto o pedido ficou na fila.' })}
            ${tile({ rotulo: 'Fora do tempo', valor: num(semEtapa.length + semTempo.length),
                sub: `de ${doPeriodo.length} pedido(s)`,
                explica: 'Pedidos do período sem tempo de configuração medido (veja abaixo por quê).' })}
        </div>

        <div class="painel-grade-cards">
            <div class="painel-card largo painel-pendencias">
                <div class="painel-card-titulo">${totalPend ? `Para o tempo ficar mais certo <span class="painel-contador">${totalPend}</span>` : '✓ Dados em dia'}</div>
                <div class="painel-card-sub">O tempo só é medido quando o card fica em "Em configuração" enquanto o trabalho acontece. Horas úteis: ${TEXTO_EXPEDIENTE} (feriados não são descontados).</div>
                <div class="painel-pend-lista">${itensPend.map(i => `
                    <div class="painel-pend${i.n ? ' clicavel' : ' ok'}" ${i.n ? `onclick="abrirListaPainel('${i.chave}')"` : ''}>
                        <span class="painel-pend-n">${i.n || '✓'}</span>
                        <span><b>${i.titulo}</b><small>${i.dica}</small></span>
                        ${i.n ? '<span class="painel-ver">ver ›</span>' : ''}
                    </div>`).join('')}</div>
            </div>

            <div class="painel-card">
                <div class="painel-card-titulo">Itens configurados por tipo</div>
                <div class="painel-card-sub">${nomePeriodo} · kit conta como kit e também em cada peça · clique para ver os pedidos</div>
                ${graficoBarras(barras, 'Nenhum item configurado no período.')}
            </div>

            <div class="painel-card">
                <div class="painel-card-titulo">Tempo médio por tipo de item</div>
                <div class="painel-card-sub">Estimativa, em horas úteis: o tempo é gravado por pedido, não por item</div>
                ${listaKits.length || listaPecas.length ? `<div class="table-wrap"><table class="data-table config-tempos">
                    <thead><tr><th>Item</th><th class="num">Qtd</th>
                        <th class="num" title="Tempo de cada pedido dividido igualmente entre as peças configuradas dele">Por unidade</th>
                        <th class="num" title="Só os pedidos que têm apenas este item configurado: tempo total ÷ quantidade">Em pedidos só dele</th></tr></thead>
                    <tbody>${listaKits.map(k => linhaTempo(k, 'kit(s)')).join('')}${listaPecas.map(e => linhaTempo(e, 'peça(s)')).join('')}</tbody>
                </table></div>
                <div class="painel-explica"><b>Por unidade</b>: o tempo de cada pedido dividido igualmente entre as peças dele (um kit soma o tempo das peças da receita).
                    <b>Em pedidos só dele</b>: o número mais direto, mas só existe quando há pedidos com aquele único item.</div>`
                    : '<div class="painel-vazio">Nenhum item configurado no período.</div>'}
            </div>

            <div class="painel-card largo">
                <div class="painel-card-titulo">Itens adicionais (não configurados) ${totalAdic ? `<span class="painel-contador">${num(totalAdic)}</span>` : ''}</div>
                <div class="painel-card-sub">${nomePeriodo} · foram nos mesmos pedidos, mas não entram na contagem de configurados nem no tempo (chip, chicotes avulsos fora o C1, leitor RFID...) · clique para ver os pedidos</div>
                ${graficoBarras(barrasAdic, 'Nenhum item adicional no período.')}
            </div>

            <div class="painel-card largo">
                <div class="painel-card-titulo">Peças configuradas por mês</div>
                <div class="painel-card-sub">Últimos 12 meses, pela data em que o pedido chegou em "Pronto p/ envio"</div>
                ${graficoColunas(meses, { fmt: num, fmtCurto: num, vazio: 'Nenhuma peça configurada nestes meses.' })}
                ${tabela(['Mês', 'Peças', 'Pedidos'], meses.map(m => [m.rotuloLongo, num(m.valor), m.pedidos]))}
            </div>
        </div>`;
}
