// Pedido(s) entregue(s): alerta, com destaque, para preencher a planilha de envio e já entrega as linhas para copiar.
// Em lote, os pedidos vão em ordem de data de envio (despacho), do mais antigo ao mais recente.
import { carregarPedido } from './db.js';
import { avisar } from './dialogo.js';
import { gerarLinhasPlanilha, envioDoRegistro } from './planilha.js';
import { abrirPreviewPlanilha } from './planilhaPreview.js';

const dataBR = iso => iso ? new Date(iso).toLocaleDateString('pt-BR') : 'sem data';
const refDe = r => {
    const d = r.dados_completos || {};
    const ref = d.reference_type === 'none' ? '' : (d.reference || r.referencia || '');
    return ref ? ` (${d.reference_type === 'ticket' ? 'Ticket' : 'OS'} ${ref})` : '';
};
// Data de envio: a do despacho (retirada / instalação: a própria entrega)
const envioEm = r => r.despachado_em || r.entregue_em || r.fase_em || '';

// regs: registros do histórico (basta o id; os dados completos são buscados de novo, com as datas já gravadas)
export async function lembrarPlanilhaEnvio(regs = []) {
    const lista = (Array.isArray(regs) ? regs : [regs]).filter(Boolean);
    if (!lista.length) return;

    const completos = (await Promise.all(lista.map(async r => (r.id && await carregarPedido(r.id)) || r)))
        .sort((a, b) => String(envioEm(a)).localeCompare(String(envioEm(b)))
            || String(a.destinatario || '').localeCompare(String(b.destinatario || ''), 'pt-BR'));

    const linhas = completos.flatMap(reg => {
        const dados = reg.dados_completos || {};
        return dados.items ? gerarLinhasPlanilha(dados, { envio: envioDoRegistro(reg, dados) }) : [];
    });

    const varios = completos.length > 1;
    await avisar({
        tipo: 'urgente',
        titulo: '⚠ ATENÇÃO: PREENCHA A PLANILHA DE ENVIO!',
        mensagem: `${varios ? `${completos.length} pedidos foram entregues` : 'O pedido foi entregue'}.\n\n`
            + 'NÃO ESQUEÇA de atualizar a PLANILHA DE ENVIO agora (Data Recebido e demais dados do envio).'
            + (linhas.length ? `\n\nAs ${linhas.length} linha(s) já estão prontas para copiar${varios ? ', em ordem de data de envio' : ''}.` : ''),
        detalhe: completos.map(r => `• ${dataBR(envioEm(r))} · ${r.destinatario || 'Sem destinatário'}${refDe(r)}`).join('\n'),
        sim: linhas.length ? 'Ver linhas para copiar' : 'OK, vou preencher a planilha'
    });
    if (!linhas.length) return;

    const titulo = varios
        ? `Planilha de envio · ${completos.length} pedidos entregues (por data de envio)`
        : `Planilha de envio · ${completos[0].destinatario || 'Sem destinatário'}${refDe(completos[0])}`;
    abrirPreviewPlanilha(linhas, titulo);
}
