import { supabaseClient, $ } from './config.js';
import { carregarDestinatarios, popularSelectDestinatarios } from './db.js';
import { initializeItems, renderItemsCRUD } from './items.js';
import { desligarTempoReal } from './kanban.js';
import { carregarConfiguracoes, carregarTransportadorasUsadas, PADROES } from './configuracoes.js';
import { popularSelectRemetentes, onSenderChange, formularioAlterado, definirTransportadora, atualizarTransportadoras } from './ui.js';
import { confirmar } from './dialogo.js';
import { toast } from './toast.js';
import { iniciarAcompanhamento } from './acompanhamento.js';
import { prepararAcessos } from './acessos.js';

let telaAberta = null; // perfil da tela já montada nesta página

// Perfil de quem entrou (sql/perfis.sql): 'editor', 'visualizador', null (sem acesso) ou 'erro'.
// Banco sem o sql/perfis.sql: todos são editores, como antes. O bloqueio de verdade é feito no banco.
async function buscarPerfil() {
    const { data, error } = await supabaseClient.rpc('meu_perfil');
    if (!error) return data || null;
    if (error.code === 'PGRST202') return 'editor';
    console.error('Erro ao buscar o perfil:', error.message);
    return 'erro';
}

// Falha passageira (internet, servidor) não pode derrubar quem já está logado: tenta mais vezes antes de desistir
async function tentar(acao, falhou) {
    let r = await acao();
    for (const espera of [1000, 3000]) {
        if (!falhou(r)) break;
        await new Promise(ok => setTimeout(ok, espera));
        r = await acao();
    }
    return r;
}

function mostrarLogin(mensagem = '') {
    $('auth_container').style.display = 'flex';
    $('app_content').style.display = 'none';
    $('acompanhamento').style.display = 'none';
    if (mensagem) {
        $('login_error').innerText = mensagem;
        $('login_error').style.display = 'block';
    }
}

export async function checkSession() {
    const { data: { session }, error } = await tentar(() => supabaseClient.auth.getSession(), r => r.error);
    if (session) {
        const perfil = await tentar(buscarPerfil, p => p === 'erro');
        if (perfil === 'erro') { mostrarLogin('Não foi possível verificar o seu acesso. Confira a internet e recarregue a página.'); return; }
        if (!perfil) {
            await supabaseClient.auth.signOut({ scope: 'local' });
            mostrarLogin('Seu usuário ainda não foi liberado. Fale com o responsável pelo sistema.');
            return;
        }
        // Outra pessoa entrou sem fechar a página: recarrega, para não sobrar nada da tela anterior
        if (telaAberta && (telaAberta !== perfil || perfil === 'visualizador')) { location.reload(); return; }
        telaAberta = perfil;
        $('auth_container').style.display = 'none';
        if (perfil === 'visualizador') { iniciarAcompanhamento(); return; }
        $('app_content').style.display = 'block';
        prepararAcessos();
        // Configurações antes do kanban (prazos de atraso) e do formulário (remetentes, transportadora)
        await carregarConfiguracoes();
        popularSelectRemetentes();
        onSenderChange();
        definirTransportadora($('carrier').value === PADROES.transportadora_padrao ? '' : $('carrier').value);
        carregarTransportadorasUsadas().then(atualizarTransportadoras);
        carregarDestinatarios();
        // Items só podem ser lidos depois do login (RLS)
        initializeItems().then(() => renderItemsCRUD('items_list'));
        // Abre na aba principal (Pedidos), que carrega o kanban
        window.switchTab?.('tab-pedidos');
    } else {
        mostrarLogin(error ? 'Não foi possível conectar. Confira a internet e recarregue a página.' : '');
        popularSelectDestinatarios([]); 
    }
}

export async function handleLogin() {
    const email = $('login_email').value;
    const password = $('login_password').value;
    const errorMsg = $('login_error');
    errorMsg.style.display = 'none';
    
    if(!email || !password) {
        errorMsg.innerText = "Preencha e-mail e senha.";
        errorMsg.style.display = 'block';
        return;
    }

    const btn = $('btn_login_submit');
    btn.disabled = true;
    btn.textContent = 'Entrando...';
    const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
    btn.disabled = false;
    btn.textContent = 'Entrar no Sistema';

    if (error) {
        if (error.message.includes('Invalid login credentials')) {
            errorMsg.innerText = "E-mail ou senha incorretos.";
        } else {
            errorMsg.innerText = "Erro: " + error.message;
        }
        errorMsg.style.display = 'block';
    } else {
        checkSession();
    }
}

export async function handleLogout() {
    if (formularioAlterado()) {
        const sair = await confirmar({
            titulo: 'Sair sem salvar?',
            mensagem: 'O pedido aberto tem alterações que ainda não foram salvas e elas podem ser perdidas.',
            tipo: 'aviso',
            sim: 'Sair mesmo assim',
            nao: 'Continuar aqui'
        });
        if (!sair) return;
    }
    desligarTempoReal();
    // 'local': sai só neste navegador. O padrão ('global') derruba o mesmo usuário em todos os aparelhos
    const { error } = await supabaseClient.auth.signOut({ scope: 'local' });
    if(error) toast('Erro ao sair: ' + error.message, 'error');
    else checkSession();
}

// Enter nos campos de login envia o formulário
['login_email', 'login_password'].forEach(id => {
    $(id)?.addEventListener('keydown', (e) => { if (e.key === 'Enter') handleLogin(); });
});

supabaseClient.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') checkSession();
});
