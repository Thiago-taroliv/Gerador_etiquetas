-- Informes de uso e retorno: quem acompanha o técnico informa o que foi usado, o que volta e o IMEI do que foi
-- removido; a Ranor dá baixa quando o material chega (Painel > Retornos).
-- Rodar no SQL Editor do Supabase DEPOIS do datas_retornos.sql, configuracoes.sql e perfis.sql, e ANTES de publicar
-- a versão nova do programa. Pode ser executado mais de uma vez.
--
-- Valem os pedidos despachados ou entregues a partir da data "Retornos: início da contagem" (Cadastros > Configurações).
-- Ninguém lê nem grava nestas tabelas direto: tudo passa pelas funções abaixo, que conferem o perfil.

-- 1) Tabelas
-- Um informe = um atendimento do técnico. Um pedido pode ter vários.
create table if not exists public.informes (
    id               bigint generated always as identity primary key,
    historico_id     text        not null,   -- id do pedido (texto: vale para uuid ou bigint)
    tecnico          text        not null,
    unidade          text        not null,
    responsavel      text        not null,   -- responsável da Ranor pelo acompanhamento
    referencia       text,                   -- OS/ticket do atendimento (pode ser outra que não a do pedido)
    data_atendimento date        not null,
    obs              text,
    criado_por       text,
    criado_em        timestamptz not null default now(),
    atualizado_por   text,
    atualizado_em    timestamptz
);
create index if not exists informes_historico_idx on public.informes (historico_id);

-- O que aconteceu com cada peça. Peça com IMEI: uma linha. Sem IMEI: uma linha por situação, com a quantidade.
--   trocado (usou no lugar de outro: volta o removido) · instalado (instalação nova) · usado (sem IMEI)
--   devolver (não usou: volta o próprio item) · ficou (com o técnico) · outra (perdido, com o cliente...)
--   removida (peças antigas, sem IMEI, que vão voltar: não contam na soma do que foi enviado)
-- baixa_*: chegou na Ranor (ou, em "outra", foi resolvido). Linha com baixa não muda mais.
-- qtd 0: estava com o técnico e foi respondido depois, em outro informe.
create table if not exists public.informe_itens (
    id            bigint generated always as identity primary key,
    informe_id    bigint not null references public.informes(id) on delete cascade,
    chave         text   not null,           -- peça do pedido (ver pecas_do_pedido)
    situacao      text   not null check (situacao in ('trocado', 'instalado', 'usado', 'devolver', 'ficou', 'outra', 'removida')),
    qtd           int    not null default 1 check (qtd >= 0),
    imei_removido text,
    obs           text,
    baixa_qtd     int    not null default 0 check (baixa_qtd >= 0),
    baixa_em      timestamptz,
    baixa_por     text,
    baixa_obs     text,
    check (baixa_qtd <= qtd)
);
create index if not exists informe_itens_informe_idx on public.informe_itens (informe_id);
create index if not exists informe_itens_removido_idx on public.informe_itens (imei_removido);

-- Como estava antes de cada correção, exclusão ou baixa desfeita
create table if not exists public.informe_alteracoes (
    id           bigint generated always as identity primary key,
    informe_id   bigint      not null,
    historico_id text        not null,
    acao         text        not null,
    antes        jsonb       not null,
    feito_por    text,
    feito_em     timestamptz not null default now()
);

alter table public.informes enable row level security;
alter table public.informe_itens enable row level security;
alter table public.informe_alteracoes enable row level security;
revoke all on public.informes, public.informe_itens, public.informe_alteracoes from anon, authenticated;

-- 2) Funções internas (ninguém chama de fora)

-- Início da contagem. O padrão é o mesmo do js/configuracoes.js.
create or replace function public.informes_desde() returns date
language sql stable security definer set search_path = '' as $$
    select coalesce((select nullif(valor #>> '{}', '')::date from public.configuracoes where chave = 'retornos_desde'), date '2026-11-24')
$$;

create or replace function public.informe_autor() returns text
language sql stable security definer set search_path = '' as $$
    select email::text from auth.users where id = auth.uid()
$$;

-- Peças enviadas num pedido. Rastreador e teclado: uma linha por unidade (o kit vira os dois). O resto: uma linha
-- por item, com a quantidade. chave: o IMEI; sem ele, item<n>-<m> (posição do item e da unidade) ou item<n>.
-- retorno_chave: a chave que a primeira versão dos retornos (tabela retornos) usava para a mesma unidade.
create or replace function public.pecas_do_pedido(dados jsonb)
returns table (ordem bigint, chave text, retorno_chave text, tipo text, descricao text, imei text, com_chip boolean, unidade text, qtd int)
language sql immutable set search_path = '' as $$
    with itens as (
        select (o.n - 1)::int as i, o.item, trim(o.item->>'desc') as descricao, upper(o.item->>'desc') as d,
               greatest(1, least(500, coalesce(substring(o.item->>'qty' from '^\s*(\d{1,4})')::int, 1))) as q,
               coalesce(case when dados->>'client_mode' = 'multi' then nullif(trim(o.item->>'client'), '') end,
                        nullif(trim(dados->>'unit_name'), ''), nullif(trim(dados->>'dest_name'), ''), '') as unidade
        from jsonb_array_elements(case when jsonb_typeof(dados->'items') = 'array' then dados->'items' else '[]'::jsonb end)
             with ordinality as o(item, n)
        where trim(coalesce(o.item->>'desc', '')) <> ''
    ), com_papel as (
        -- Mesma dedução do papelDoItem (js/planilha.js) para itens digitados à mão
        select *, coalesce(nullif(item->>'papel', ''), case
            when d ~ '^\s*(SUPORTE|LACRE|CHICOTE|CABO|PARAFUSO|ABRA[CÇ]ADEIRA|FUS[IÍ]VEL|CHIP|SENSOR)' then 'acessorio'
            when d ~ '\mKIT\M' and d !~ 'SUPORTE|LACRE|CHICOTE|ANCORA|ÂNCORA|CABO|PARAFUSO|ABRA[CÇ]ADEIRA|FUS[IÍ]VEL|CHIP' then 'kit'
            when d ~ 'TECLADO' then 'teclado'
            when d ~ 'RASTREADOR|EQUIPAMENTO|ST\d{3}' then 'rastreador'
            else 'acessorio' end) as papel
        from itens
    ), numeros as (
        select p.i, row_number() over (partition by p.i order by x.n) as k,
               x.im->>'tipo' = 'kit' as par,
               nullif(trim(x.im->>'imei'), '') as imei,
               nullif(trim(x.im->>'rastreador'), '') as rastreador,
               nullif(trim(x.im->>'teclado'), '') as teclado,
               coalesce(x.im->>'iccid', x.im->>'chip', '') <> '' as com_chip
        from com_papel p
        cross join lateral jsonb_array_elements(case when jsonb_typeof(p.item->'imeis') = 'array' then p.item->'imeis' else '[]'::jsonb end)
             with ordinality as x(im, n)
        where coalesce(nullif(trim(x.im->>'imei'), ''), nullif(trim(x.im->>'rastreador'), ''), nullif(trim(x.im->>'teclado'), '')) is not null
    ), unidades as (
        select p.i, u.n, p.papel, p.descricao, p.unidade,
               p.papel = 'kit' or coalesce(z.par, false) as kit,
               case when z.par then z.rastreador else coalesce(z.imei, z.rastreador, z.teclado) end as num1,
               case when z.par then z.teclado end as num2,
               coalesce(z.com_chip, false) as com_chip
        from com_papel p
        cross join lateral generate_series(1, greatest(p.q, (select count(*) from numeros c where c.i = p.i))::int) as u(n)
        left join numeros z on z.i = p.i and z.k = u.n
        where p.papel in ('rastreador', 'teclado', 'kit')
    ), pecas as (
        select i, n, 1 as sub, coalesce(num1, 'item' || i || '-' || n) as chave,
               coalesce(num1, num2, 'item' || i || '-' || n) as retorno_chave,
               case when kit then 'rastreador' else papel end as tipo,
               descricao, num1 as imei, com_chip, unidade, 1 as qtd, false as teclado_vazio
        from unidades
        union all
        select i, n, 2, coalesce(num2, 'item' || i || '-' || n || '-teclado'),
               coalesce(num1, num2, 'item' || i || '-' || n),
               'teclado', descricao, num2, false, unidade, 1, num2 is null
        from unidades where kit
        union all
        select i, 0, 1, 'item' || i, null, 'quantidade', descricao, null, false, unidade, q, false
        from com_papel where papel not in ('rastreador', 'teclado', 'kit', 'ignorar')
    ), marcadas as (
        select *, row_number() over (partition by teclado_vazio order by i, n) as vazio_n,
               row_number() over (partition by chave order by i, n, sub) as repetida
        from pecas
    )
    -- Teclado do kit sem número: se o pedido traz o número num item "Teclado" à parte, é o mesmo teclado
    select row_number() over (order by m.i, m.n, m.sub), m.chave, m.retorno_chave, m.tipo, m.descricao, m.imei, m.com_chip, m.unidade, m.qtd
    from marcadas m
    where m.repetida = 1
      and not (m.teclado_vazio and m.vazio_n <= (select count(*) from unidades t where t.papel = 'teclado' and not t.kit and t.num1 is not null))
$$;

-- O pedido entra no controle? (saiu, e a partir da data de início)
create or replace function public.pedido_no_controle(fase text, saiu_em timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
    select fase in ('despachado', 'entregue') and (saiu_em at time zone 'America/Sao_Paulo')::date >= public.informes_desde()
$$;

-- Peças de um pedido com o que já foi informado, e os informes.
-- falta (do pedido): equipamentos com o técnico, sem resposta. Peça sem IMEI não conta: vale como usada até alguém avisar que sobrou.
create or replace function public.uso_do_pedido(pedido text, dados jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    with respostas as (
        select t.*, f.data_atendimento from public.informe_itens t
        join public.informes f on f.id = t.informe_id
        where f.historico_id = pedido and t.qtd > 0
    ), pecas as (
        select p.*, r.id as antigo_id, r.recebido_em as antigo_em, r.obs as antigo_obs,
               coalesce((select sum(t.qtd) from respostas t where t.chave = p.chave and t.situacao <> 'removida'), 0)::int as informado
        from public.pecas_do_pedido(dados) p
        left join public.retornos r on r.historico_id = pedido and r.chave = p.retorno_chave
    )
    select jsonb_build_object(
        'falta', (select count(*) from pecas p where antigo_id is null and tipo <> 'quantidade'
                  and (informado < qtd or exists (select 1 from respostas t where t.chave = p.chave and t.situacao = 'ficou'))),
        'pecas', coalesce((select jsonb_agg(jsonb_build_object(
            'chave', chave, 'tipo', tipo, 'descricao', descricao, 'imei', imei, 'com_chip', com_chip, 'unidade', unidade, 'qtd', qtd,
            'falta', case when antigo_id is null then greatest(qtd - informado, 0) else 0 end,
            'recebido_antes', case when antigo_id is not null then jsonb_build_object('id', antigo_id, 'em', antigo_em, 'obs', antigo_obs) end
        ) order by ordem) from pecas), '[]'::jsonb),
        'informes', coalesce((select jsonb_agg(to_jsonb(f) - 'historico_id' || jsonb_build_object('itens',
            coalesce((select jsonb_agg(to_jsonb(t) - 'informe_id' - 'data_atendimento' order by t.id) from respostas t where t.informe_id = f.id), '[]'::jsonb)
        ) order by f.data_atendimento, f.id) from public.informes f where f.historico_id = pedido), '[]'::jsonb)
    )
$$;

revoke all on function public.informes_desde(), public.informe_autor(), public.pecas_do_pedido(jsonb),
    public.pedido_no_controle(text, timestamptz), public.uso_do_pedido(text, jsonb) from public, anon, authenticated;

-- 3) Tela de acompanhamento: o mesmo que acompanhamento_pedidos (perfis.sql) + peças com IMEI e informes.
-- Entregue há mais de 60 dias continua aparecendo enquanto houver equipamento com o técnico.
create or replace function public.acompanhamento_tecnico(busca text default '') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    termo text := lower(trim(coalesce(busca, '')));
    pedidos jsonb;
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
        ) || coalesce(c.uso, '{}'::jsonb) as linha
        from public.historico h
        left join lateral (
            select public.uso_do_pedido(h.id::text, h.dados_completos::jsonb) as uso
            where public.pedido_no_controle(h.fase, coalesce(h.despachado_em, h.entregue_em, h.fase_em))
        ) c on true
        where h.fase <> 'rascunho'
          and case when termo = ''
                then h.fase not in ('entregue', 'cancelado')
                     or coalesce(h.entregue_em, h.fase_em) > now() - interval '60 days'
                     or coalesce((c.uso->>'falta')::int, 0) > 0
                else position(termo in lower(concat_ws(' ', h.destinatario, h.unidade, h.referencia, h.rastreio))) > 0
                     -- Número: procura também nos IMEIs enviados
                     or (termo ~ '^\d{5,}$' and position(termo in coalesce((h.dados_completos::jsonb->'items')::text, '')) > 0)
              end
        order by h.fase_em desc
        limit case when termo = '' then null else 200 end
    ) p;

    return jsonb_build_object(
        'pedidos', pedidos,
        'sites', (select valor from public.configuracoes where chave = 'rastreio_links'),
        'prazo', (select valor from public.configuracoes where chave = 'retorno_prazo_dias'),
        'responsaveis', (select valor from public.configuracoes where chave = 'responsaveis_acompanhamento'),
        'nomes', (select valor from public.configuracoes where chave = 'nomes_iguais'));
end $$;

-- 4) Grava um informe novo (informe = null) ou corrige um existente.
-- itens: [{ chave, situacao, qtd, imei_removido, obs }], sem os que já têm baixa (esses não mudam).
-- Devolve { id } ou, sem gravar, { avisos: [...] } quando há algo a conferir; confirmado = true grava mesmo assim.
create or replace function public.salvar_informe(pedido text, informe bigint, cabecalho jsonb, itens jsonb, confirmado boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    quem   text := public.informe_autor();
    reg    record;
    peca   record;
    x      record;
    dia    date;
    novo   bigint := informe;
    avisos text[] := '{}';
    outro  text;
    sobra  int;
    tira   int;
begin
    if public.meu_perfil() is null then
        raise exception 'Usuário sem perfil de acesso' using errcode = '42501';
    end if;
    -- Um informe por vez em cada pedido: a soma das quantidades precisa fechar
    perform pg_advisory_xact_lock(hashtextextended('informe:' || pedido, 0));

    select h.id::text as id, h.dados_completos::jsonb as dados,
           public.pedido_no_controle(h.fase, coalesce(h.despachado_em, h.entregue_em, h.fase_em)) as vale
      into reg from public.historico h where h.id::text = pedido;
    if not found or not reg.vale then
        raise exception 'Este pedido não aceita informe: ele ainda não saiu ou é anterior ao início do controle.' using errcode = 'P0001';
    end if;
    if informe is not null and not exists (select 1 from public.informes f where f.id = informe and f.historico_id = pedido) then
        raise exception 'Este informe não existe mais. Atualize a tela.' using errcode = 'P0001';
    end if;

    -- Cabeçalho
    if coalesce(trim(cabecalho->>'tecnico'), '') = '' or coalesce(trim(cabecalho->>'unidade'), '') = ''
       or coalesce(trim(cabecalho->>'responsavel'), '') = '' then
        raise exception 'Preencha o técnico, a unidade e o responsável da Ranor.' using errcode = 'P0001';
    end if;
    dia := nullif(cabecalho->>'data_atendimento', '')::date;
    if dia is null or dia > (now() at time zone 'America/Sao_Paulo')::date then
        raise exception 'A data do atendimento é obrigatória e não pode ser no futuro.' using errcode = 'P0001';
    end if;

    -- Itens
    if jsonb_typeof(itens) is distinct from 'array' or (jsonb_array_length(itens) = 0 and not exists (
        select 1 from public.informe_itens t where t.informe_id = informe and t.baixa_qtd > 0)) then
        raise exception 'Informe pelo menos um item.' using errcode = 'P0001';
    end if;
    for x in select * from jsonb_to_recordset(itens) as j(chave text, situacao text, qtd int, imei_removido text, obs text) loop
        select * into peca from public.pecas_do_pedido(reg.dados) p where p.chave = x.chave;
        if not found then
            raise exception 'Um dos itens não está mais neste pedido. Atualize a tela.' using errcode = 'P0001';
        end if;
        if x.situacao is null or not (x.situacao = any (case when peca.tipo = 'quantidade'
                then array['usado', 'devolver', 'ficou', 'outra', 'removida']
                else array['trocado', 'instalado', 'devolver', 'ficou', 'outra'] end)) then
            raise exception '%: situação inválida.', peca.descricao using errcode = 'P0001';
        end if;
        if coalesce(x.qtd, 0) not between 1 and 999 then
            raise exception '%: quantidade inválida.', peca.descricao using errcode = 'P0001';
        end if;
        if x.situacao = 'outra' and coalesce(trim(x.obs), '') = '' then
            raise exception '%: explique na observação o que aconteceu.', peca.descricao using errcode = 'P0001';
        end if;
        if x.situacao = 'trocado' then
            if coalesce(trim(x.imei_removido), '') = '' and coalesce(trim(x.obs), '') = '' then
                raise exception '%: informe o IMEI removido ou explique na observação por que não tem.', peca.descricao using errcode = 'P0001';
            end if;
            if trim(x.imei_removido) = peca.imei then
                raise exception 'O IMEI removido (%) é igual ao do equipamento enviado.', peca.imei using errcode = 'P0001';
            end if;
            if nullif(trim(x.imei_removido), '') is not null then
                if (select count(*) from jsonb_array_elements(itens) e where trim(e->>'imei_removido') = trim(x.imei_removido)) > 1 then
                    raise exception 'O IMEI removido % está em mais de um item.', trim(x.imei_removido) using errcode = 'P0001';
                end if;
                if exists (select 1 from public.pecas_do_pedido(reg.dados) p where p.imei = trim(x.imei_removido)) then
                    avisos := avisos || format('O IMEI removido %s é de um equipamento enviado neste mesmo pedido.', trim(x.imei_removido));
                end if;
                select coalesce(h.referencia, h.destinatario, 'sem referência') into outro
                from public.informe_itens t
                join public.informes f on f.id = t.informe_id
                left join public.historico h on h.id::text = f.historico_id
                where t.imei_removido = trim(x.imei_removido) and t.qtd > 0
                  and (t.informe_id is distinct from informe or t.baixa_qtd > 0)
                limit 1;
                if found then
                    avisos := avisos || format('O IMEI removido %s já foi informado no pedido %s.', trim(x.imei_removido), outro);
                end if;
            end if;
        end if;
    end loop;
    if cardinality(avisos) > 0 and not coalesce(confirmado, false) then
        return jsonb_build_object('avisos', to_jsonb(avisos));
    end if;

    -- Grava
    if informe is null then
        insert into public.informes (historico_id, tecnico, unidade, responsavel, referencia, data_atendimento, obs, criado_por)
        values (pedido, trim(cabecalho->>'tecnico'), trim(cabecalho->>'unidade'), trim(cabecalho->>'responsavel'),
                nullif(trim(cabecalho->>'referencia'), ''), dia, nullif(trim(cabecalho->>'obs'), ''), quem)
        returning id into novo;
    else
        insert into public.informe_alteracoes (informe_id, historico_id, acao, antes, feito_por)
        select f.id, pedido, 'correcao', to_jsonb(f) || jsonb_build_object('itens',
            (select jsonb_agg(to_jsonb(t) order by t.id) from public.informe_itens t where t.informe_id = f.id)), quem
        from public.informes f where f.id = informe;
        update public.informes f set tecnico = trim(cabecalho->>'tecnico'), unidade = trim(cabecalho->>'unidade'),
            responsavel = trim(cabecalho->>'responsavel'), referencia = nullif(trim(cabecalho->>'referencia'), ''),
            data_atendimento = dia, obs = nullif(trim(cabecalho->>'obs'), ''), atualizado_por = quem, atualizado_em = now()
        where f.id = informe;
        delete from public.informe_itens t where t.informe_id = informe and t.baixa_qtd = 0 and t.qtd > 0;
    end if;
    insert into public.informe_itens (informe_id, chave, situacao, qtd, imei_removido, obs)
    select novo, j.chave, j.situacao, j.qtd, case when j.situacao = 'trocado' then nullif(trim(j.imei_removido), '') end, nullif(trim(j.obs), '')
    from jsonb_to_recordset(itens) as j(chave text, situacao text, qtd int, imei_removido text, obs text);

    -- A soma não passa do enviado. O que estava "com o técnico" em outro informe dá lugar à resposta nova.
    for peca in select p.*, (select coalesce(sum(t.qtd), 0) from public.informe_itens t join public.informes f on f.id = t.informe_id
                             where f.historico_id = pedido and t.chave = p.chave and t.situacao <> 'removida')::int - p.qtd as passou
                from public.pecas_do_pedido(reg.dados) p loop
        sobra := peca.passou;
        if sobra <= 0 then continue; end if;
        for x in select t.id, t.qtd from public.informe_itens t join public.informes f on f.id = t.informe_id
                 where f.historico_id = pedido and t.chave = peca.chave and t.situacao = 'ficou' and t.qtd > 0 and t.informe_id <> novo
                 order by t.id loop
            tira := least(sobra, x.qtd);
            update public.informe_itens t set qtd = t.qtd - tira where t.id = x.id;
            sobra := sobra - tira;
            exit when sobra = 0;
        end loop;
        if sobra > 0 then
            raise exception '%: foi informado mais do que o enviado (%). Outra pessoa pode ter informado antes: atualize a tela.',
                concat_ws(' ', peca.descricao, peca.imei), peca.qtd using errcode = 'P0001';
        end if;
    end loop;
    return jsonb_build_object('id', novo);
end $$;

-- 5) Exclui um informe feito por engano (o conteúdo fica em informe_alteracoes)
create or replace function public.excluir_informe(informe bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
    pedido text;
begin
    if public.meu_perfil() is null then
        raise exception 'Usuário sem perfil de acesso' using errcode = '42501';
    end if;
    select f.historico_id into pedido from public.informes f where f.id = informe;
    if not found then return; end if;
    perform pg_advisory_xact_lock(hashtextextended('informe:' || pedido, 0));
    if exists (select 1 from public.informe_itens t where t.informe_id = informe and t.baixa_qtd > 0) then
        raise exception 'A Ranor já deu baixa em um item deste informe: ele não pode ser excluído.' using errcode = 'P0001';
    end if;
    insert into public.informe_alteracoes (informe_id, historico_id, acao, antes, feito_por)
    select f.id, pedido, 'exclusao', to_jsonb(f) || jsonb_build_object('itens',
        (select jsonb_agg(to_jsonb(t) order by t.id) from public.informe_itens t where t.informe_id = f.id)), public.informe_autor()
    from public.informes f where f.id = informe;
    delete from public.informes f where f.id = informe;
end $$;

-- 6) Painel > Retornos (só editores)
create or replace function public.controle_retornos() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if public.meu_perfil() is distinct from 'editor' then
        raise exception 'Só editores veem o controle de retornos.' using errcode = '42501';
    end if;
    return (
        select coalesce(jsonb_agg(jsonb_build_object(
            'id', h.id::text, 'fase', h.fase, 'destinatario', h.destinatario, 'unidade', h.unidade, 'referencia', h.referencia,
            'tipo', h.dados_completos->>'planilha_tipo', 'saiu_em', coalesce(h.despachado_em, h.entregue_em, h.fase_em),
            'entregue_em', coalesce(h.entregue_em, h.fase_em)
        ) || public.uso_do_pedido(h.id::text, h.dados_completos::jsonb)), '[]'::jsonb)
        from public.historico h
        where public.pedido_no_controle(h.fase, coalesce(h.despachado_em, h.entregue_em, h.fase_em))
    );
end $$;

-- Chegou na Ranor (tudo ou parte) ou, em "outra", foi resolvido
create or replace function public.dar_baixa(item bigint, quantidade int, em timestamptz, observacao text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
    pedido text;
    linha  record;
begin
    if public.meu_perfil() is distinct from 'editor' then
        raise exception 'Só editores dão baixa nos retornos.' using errcode = '42501';
    end if;
    select f.historico_id into pedido from public.informe_itens t join public.informes f on f.id = t.informe_id where t.id = item;
    perform pg_advisory_xact_lock(hashtextextended('informe:' || coalesce(pedido, ''), 0));
    select * into linha from public.informe_itens t where t.id = item;
    if not found or linha.situacao not in ('trocado', 'devolver', 'removida', 'outra') then
        raise exception 'O informe deste item mudou. Atualize a tela.' using errcode = 'P0001';
    end if;
    if coalesce(quantidade, 0) < 1 or quantidade > linha.qtd - linha.baixa_qtd then
        raise exception 'Quantidade inválida: faltam % para receber.', linha.qtd - linha.baixa_qtd using errcode = 'P0001';
    end if;
    update public.informe_itens t set baixa_qtd = t.baixa_qtd + quantidade, baixa_em = coalesce(em, now()), baixa_por = public.informe_autor(),
        baixa_obs = nullif(concat_ws(' · ', t.baixa_obs, nullif(trim(observacao), '')), '')
    where t.id = item;
end $$;

create or replace function public.desfazer_baixa(item bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
    if public.meu_perfil() is distinct from 'editor' then
        raise exception 'Só editores mudam a baixa dos retornos.' using errcode = '42501';
    end if;
    insert into public.informe_alteracoes (informe_id, historico_id, acao, antes, feito_por)
    select t.informe_id, f.historico_id, 'baixa_desfeita', to_jsonb(t), public.informe_autor()
    from public.informe_itens t join public.informes f on f.id = t.informe_id where t.id = item;
    update public.informe_itens t set baixa_qtd = 0, baixa_em = null, baixa_por = null, baixa_obs = null where t.id = item;
end $$;

revoke all on function public.acompanhamento_tecnico(text), public.salvar_informe(text, bigint, jsonb, jsonb, boolean),
    public.excluir_informe(bigint), public.controle_retornos(), public.dar_baixa(bigint, int, timestamptz, text),
    public.desfazer_baixa(bigint) from public, anon;
grant execute on function public.acompanhamento_tecnico(text), public.salvar_informe(text, bigint, jsonb, jsonb, boolean),
    public.excluir_informe(bigint), public.controle_retornos(), public.dar_baixa(bigint, int, timestamptz, text),
    public.desfazer_baixa(bigint) to authenticated;
