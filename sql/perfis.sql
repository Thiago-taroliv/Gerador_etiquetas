-- Perfis de acesso: 'editor' (usa o programa inteiro) e 'visualizador' (só acompanha o estágio dos pedidos).
-- Rodar no SQL Editor do Supabase DEPOIS dos outros arquivos desta pasta. Pode ser executado mais de uma vez.
-- Se der erro, nada é alterado (roda tudo junto).
--
-- Na primeira execução, todos os usuários que já existem viram editores. Quem for criado depois fica SEM ACESSO
-- até receber um perfil. Para liberar: crie o login em Authentication > Users e rode, trocando o e-mail
-- (serve também para mudar o perfil de alguém):
--
--   insert into public.perfis (user_id, perfil)
--   select id, 'visualizador' from auth.users where email = lower('pessoa@empresa.com.br')
--   on conflict (user_id) do update set perfil = excluded.perfil;
--
-- O visualizador não lê nenhuma tabela: recebe só o que a função acompanhamento_pedidos() devolve
-- (sem CPF/CNPJ, endereço, telefone, frete, NF nem IMEI).

-- 1) Perfil de cada usuário. Sem política de acesso: só muda por aqui, no painel do Supabase.
do $$
begin
    if to_regclass('public.perfis') is null then
        create table public.perfis (
            user_id   uuid primary key references auth.users(id) on delete cascade,
            perfil    text not null check (perfil in ('editor', 'visualizador')),
            criado_em timestamptz not null default now()
        );
        insert into public.perfis (user_id, perfil) select id, 'editor' from auth.users;
    end if;
end $$;

alter table public.perfis enable row level security;
revoke all on public.perfis from anon, authenticated;

-- 2) Perfil de quem está logado (null = sem acesso)
create or replace function public.meu_perfil() returns text
language sql stable security definer set search_path = '' as $$
    select perfil from public.perfis where user_id = auth.uid()
$$;
revoke all on function public.meu_perfil() from public, anon;
grant execute on function public.meu_perfil() to authenticated;

-- 3) Tabelas do programa: só editores. A política é restritiva: vale junto com as que já existem, sem trocá-las.
do $$
declare
    t text;
begin
    foreach t in array array['historico', 'pedidos_pendentes', 'destinatarios', 'items',
                             'configuracoes', 'de_para_itens', 'kit_receitas', 'retornos'] loop
        continue when to_regclass('public.' || t) is null;
        -- Tabela que estava sem RLS: liga e libera para quem está logado (a restritiva abaixo limita aos editores)
        if not (select relrowsecurity from pg_class where oid = to_regclass('public.' || t)) then
            execute format('alter table public.%I enable row level security', t);
            execute format('drop policy if exists autenticados on public.%I', t);
            execute format('create policy autenticados on public.%I for all to authenticated using (true) with check (true)', t);
        end if;
        execute format('drop policy if exists so_editores on public.%I', t);
        execute format($p$create policy so_editores on public.%I as restrictive for all to authenticated
            using ((select public.meu_perfil()) = 'editor') with check ((select public.meu_perfil()) = 'editor')$p$, t);
        -- Sem login, nada
        execute format('drop policy if exists sem_login_nada on public.%I', t);
        execute format('create policy sem_login_nada on public.%I as restrictive for all to anon using (false) with check (false)', t);
    end loop;
end $$;

-- 4) O que a tela de acompanhamento mostra. Rascunhos ficam fora.
-- Sem busca: todos os pedidos em andamento + entregues e cancelados dos últimos 60 dias.
-- Com busca: qualquer data (até 200), por destinatário, unidade, OS/ticket ou rastreio.
create or replace function public.acompanhamento_pedidos(busca text default '') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    termo text := lower(trim(coalesce(busca, '')));
    pedidos jsonb;
    sites jsonb;
begin
    if public.meu_perfil() is null then
        raise exception 'Usuário sem perfil de acesso' using errcode = '42501';
    end if;

    select coalesce(jsonb_agg(p.linha order by p.fase_em desc), '[]'::jsonb) into pedidos
    from (
        select h.fase_em, jsonb_build_object(
            'id', h.id::text,
            'fase', h.fase,
            'fase_em', h.fase_em,
            'fases_em', h.fases_em - 'rascunho',
            'despachado_em', h.despachado_em,
            'entregue_em', h.entregue_em,
            'juntado', h.mesclado_em is not null,
            'destinatario', h.destinatario,
            'unidade', h.unidade,
            'referencia', h.referencia,
            'tipo_referencia', h.dados_completos->>'reference_type',
            'entrega', h.dados_completos->>'entrega',
            'transportadora', h.transportadora,
            'rastreio', h.rastreio,
            'itens', (
                select coalesce(jsonb_agg(jsonb_build_object('desc', i.item->>'desc', 'qty', i.item->>'qty') order by i.n), '[]'::jsonb)
                from jsonb_array_elements(
                    case when jsonb_typeof(h.dados_completos::jsonb->'items') = 'array'
                         then h.dados_completos::jsonb->'items' else '[]'::jsonb end
                ) with ordinality as i(item, n)
            )
        ) as linha
        from public.historico h
        where h.fase <> 'rascunho'
          and case when termo = ''
                then h.fase not in ('entregue', 'cancelado')
                     or coalesce(h.entregue_em, h.fase_em) > now() - interval '60 days'
                else position(termo in lower(concat_ws(' ', h.destinatario, h.unidade, h.referencia, h.rastreio))) > 0
              end
        order by h.fase_em desc
        limit case when termo = '' then null else 200 end
    ) p;

    if to_regclass('public.configuracoes') is not null then
        select c.valor into sites from public.configuracoes c where c.chave = 'rastreio_links';
    end if;
    return jsonb_build_object('pedidos', pedidos, 'sites', sites);
end $$;
revoke all on function public.acompanhamento_pedidos(text) from public, anon;
grant execute on function public.acompanhamento_pedidos(text) to authenticated;

-- 5) Conferência (aparece no resultado): todas as tabelas e views do esquema public.
-- "ATENÇÃO" = este arquivo não protege; confira se um visualizador poderia ler algo por ali.
select c.relname as tabela,
       case when c.relname in ('perfis', 'informes', 'informe_itens', 'informe_alteracoes') then 'ok (ninguém acessa pelo programa)'
            when exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polname = 'so_editores') then 'ok (só editores)'
            else 'ATENÇÃO' end as situacao
from pg_class c
where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
order by situacao, tabela;
