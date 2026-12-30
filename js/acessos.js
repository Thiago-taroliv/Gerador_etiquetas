// Tela Cadastros > Acessos: o administrador define o nível de cada usuário.
// Quem pode ver e mudar é decidido no banco (sql/acessos.sql); aqui só se esconde o botão da sub-aba.
import { supabaseClient, $, escapeHtml } from './config.js';
import { confirmar } from './dialogo.js';
import { toast } from './toast.js';

const NIVEIS = [
    { chave: 'admin',        rotulo: 'Administrador', explica: 'usa o sistema inteiro e gerencia os acessos' },
    { chave: 'editor',       rotulo: 'Editor',        explica: 'usa o sistema inteiro' },
    { chave: 'visualizador', rotulo: 'Visualizador',  explica: 'acompanha os pedidos e informa uso e retorno' },
    { chave: '',             rotulo: 'Sem acesso',    explica: 'não consegue usar o sistema' }
];

let usuarios = [];
let meuId = null;

// Chamada a cada login: mostra a sub-aba e o botão "Tela dos usuários" só para administradores (sem o sql/acessos.sql, para ninguém)
export async function prepararAcessos() {
    usuarios = [];
    const botoes = ['btn-sub-acessos', 'btn_tela_usuarios'];
    botoes.forEach(id => { $(id).style.display = 'none'; });
    $('acessos_lista').innerHTML = '';
    const { data, error } = await supabaseClient.rpc('sou_admin');
    if (error && error.code !== 'PGRST202') console.error('Erro ao verificar o administrador:', error.message);
    if (data === true) botoes.forEach(id => { $(id).style.display = ''; });
}

export async function renderAcessos() {
    const el = $('acessos_lista');
    if (!usuarios.length) el.innerHTML = '<div class="empty-state">Carregando...</div>';
    const [{ data, error }, { data: sessao }] = await Promise.all([
        supabaseClient.rpc('listar_acessos'),
        supabaseClient.auth.getSession()
    ]);
    if (error) {
        console.error('Erro ao carregar os acessos:', error.message);
        usuarios = [];
        el.innerHTML = '<div class="empty-state">Não foi possível carregar os acessos.</div>';
        return;
    }
    meuId = sessao?.session?.user?.id || null;
    // Quem espera liberação aparece primeiro
    usuarios = [...data].sort((a, b) => !!a.nivel - !!b.nivel);
    desenhar();
}

function linhaHtml(u) {
    const eu = u.user_id === meuId;
    const login = u.ultimo_login
        ? new Date(u.ultimo_login).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
        : 'Nunca entrou';
    return `<tr>
        <td>${escapeHtml(u.email || 'Sem e-mail')}${eu ? ' <small>(você)</small>' : ''}</td>
        <td class="col-date">${login}</td>
        <td><select onchange="mudarAcesso('${escapeHtml(u.user_id)}', this.value)" aria-label="Acesso de ${escapeHtml(u.email)}"
            ${eu ? 'disabled title="Outro administrador precisa mudar o seu acesso"' : ''}>
            ${NIVEIS.map(n => `<option value="${n.chave}"${n.chave === (u.nivel || '') ? ' selected' : ''}>${n.rotulo}</option>`).join('')}
        </select></td>
    </tr>`;
}

function desenhar() {
    $('acessos_lista').innerHTML = `<table class="data-table">
        <thead><tr><th>Usuário</th><th>Último login</th><th>Acesso</th></tr></thead>
        <tbody>${usuarios.map(linhaHtml).join('')}</tbody>
    </table>`;
}

window.mudarAcesso = async function (id, nivel) {
    const u = usuarios.find(x => x.user_id === id);
    const novo = NIVEIS.find(n => n.chave === nivel);
    if (!u || !novo) return;
    const ok = await confirmar({
        titulo: nivel ? `Mudar para ${novo.rotulo}?` : 'Remover o acesso?',
        mensagem: `${u.email}: ${novo.explica}.`,
        tipo: nivel ? 'pergunta' : 'perigo',
        sim: nivel ? 'Mudar' : 'Remover'
    });
    if (!ok) { desenhar(); return; } // volta o seletor ao valor atual
    const { error } = await supabaseClient.rpc('definir_acesso', { alvo: id, novo_nivel: nivel || null });
    if (error) {
        console.error('Erro ao mudar o acesso:', error.message);
        toast(['P0001', '42501'].includes(error.code) ? error.message : 'Não foi possível mudar o acesso.', 'error');
    } else {
        toast('Acesso atualizado.');
    }
    await renderAcessos();
};

window.renderAcessos = renderAcessos;
