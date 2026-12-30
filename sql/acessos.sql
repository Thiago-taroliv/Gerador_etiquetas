-- Tela Cadastros > Acessos: o administrador libera, muda ou remove o acesso de cada usuário.
-- Rodar no SQL Editor do Supabase DEPOIS do perfis.sql. Pode ser executado mais de uma vez.
--
-- Administrador é um editor que também gerencia os acessos. O PRIMEIRO precisa ser definido por aqui,
-- uma vez só, trocando o e-mail (os próximos são definidos pela tela):
--
--   insert into public.perfis (user_id, perfil, admin)
--   select id, 'editor', true from auth.users where email = lower('pessoa@empresa.com.br')
--   on conflict (user_id) do update set perfil = 'editor', admin = true
--   returning *;
--
-- Precisa devolver 1 linha. Se não devolver nenhuma, o e-mail não existe em Authentication > Users.
--
-- O login (e-mail e senha) continua sendo criado em Authentication > Users; depois ele aparece na tela como "Sem acesso".

alter table public.perfis add column if not exists admin boolean not null default false;

-- 1) Quem está logado é administrador?
create or replace function public.sou_admin() returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.perfis where user_id = auth.uid() and perfil = 'editor' and admin)
$$;
revoke all on function public.sou_admin() from public, anon;
grant execute on function public.sou_admin() to authenticated;

-- 2) Todos os usuários e o nível de cada um: 'admin', 'editor', 'visualizador' ou null (sem acesso)
create or replace function public.listar_acessos()
returns table (user_id uuid, email text, nivel text, ultimo_login timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.sou_admin() then
        raise exception 'Só administradores podem ver os acessos.' using errcode = '42501';
    end if;
    return query
        select u.id, u.email::text,
               case when p.perfil = 'editor' and p.admin then 'admin' else p.perfil end,
               u.last_sign_in_at
        from auth.users u
        left join public.perfis p on p.user_id = u.id
        where u.deleted_at is null
        order by u.email;
end $$;
revoke all on function public.listar_acessos() from public, anon;
grant execute on function public.listar_acessos() to authenticated;

-- 3) Muda o nível de um usuário (null = remove o acesso, sem apagar o login)
create or replace function public.definir_acesso(alvo uuid, novo_nivel text) returns void
language plpgsql security definer set search_path = '' as $$
begin
    -- Uma mudança por vez: dois administradores não conseguem se remover ao mesmo tempo
    lock table public.perfis in share row exclusive mode;
    if not public.sou_admin() then
        raise exception 'Só administradores podem mudar os acessos.' using errcode = '42501';
    end if;
    -- Assim sempre sobra pelo menos um administrador
    if alvo = auth.uid() then
        raise exception 'Você não pode mudar o seu próprio acesso.' using errcode = 'P0001';
    end if;
    if novo_nivel is null then
        delete from public.perfis p where p.user_id = alvo;
        return;
    end if;
    if novo_nivel not in ('admin', 'editor', 'visualizador') then
        raise exception 'Nível de acesso inválido.' using errcode = 'P0001';
    end if;
    insert into public.perfis as p (user_id, perfil, admin)
    values (alvo, case when novo_nivel = 'admin' then 'editor' else novo_nivel end, novo_nivel = 'admin')
    on conflict (user_id) do update set perfil = excluded.perfil, admin = excluded.admin;
end $$;
revoke all on function public.definir_acesso(uuid, text) from public, anon;
grant execute on function public.definir_acesso(uuid, text) to authenticated;
