-- lovable-cron-fallback-reviewed: a Olist não tem webhook de custo; leitura periódica pedida pelo dono, em minuto diferente da rotina de pedidos que já roda a cada 10 min; desligada, sai no banco sem chamada HTTP
-- Preço de plano automático (30/12/2026). TUDO DESLIGADO.
-- Custo muda na Olist -> o site recalcula o preço de assinante -> a fila
-- olist_plan_push grava esse preço na lista "Plano São Francisco" (1871) da
-- Olist, pela API v3. Não toca na lista Franqueados (1872), em pedidos, notas,
-- cobranças, estoque nem na fila de preço de venda.

-- 1. Chaves (uma linha só) ---------------------------------------------------
create table public.olist_plan_settings (
  id boolean primary key default true check (id),
  -- Lê o custo da Olist de tempos em tempos. Desligada, não chama a Olist.
  cost_read_enabled boolean not null default false,
  -- show: só registra as diferenças. apply: recalcula o preço de plano.
  cost_apply_mode text not null default 'show' check (cost_apply_mode in ('show', 'apply')),
  -- Envia sozinho para a lista 1871 as mudanças dentro do limite.
  plan_auto_enabled boolean not null default false,
  plan_max_auto_change_percent numeric not null default 10 check (plan_max_auto_change_percent >= 0),
  cost_read_minutes integer not null default 10 check (cost_read_minutes >= 10),
  -- off: nenhum PUT. partial: só os itens mudados. full: a lista inteira.
  list_write_mode text not null default 'off' check (list_write_mode in ('off', 'partial', 'full')),
  -- Alerta da última rodada que desligou o envio (lista alterada além do pedido).
  alert text,
  alert_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.olist_plan_settings enable row level security;
revoke all on public.olist_plan_settings from public, anon, authenticated;
grant select on public.olist_plan_settings to authenticated;
grant all on public.olist_plan_settings to service_role;
create policy "Admins read olist plan settings" on public.olist_plan_settings
  for select to authenticated
  using ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));
insert into public.olist_plan_settings (id) values (true);

-- 2. Conexão OAuth 2 com a API v3 ---------------------------------------------
-- Só a service role lê e grava: RLS ligada, nenhuma política, sem privilégio
-- para anon e authenticated.
create table public.olist_oauth_tokens (
  id boolean primary key default true check (id),
  status text not null default 'disconnected' check (status in ('disconnected', 'connected', 'reconnect')),
  access_token text,
  refresh_token text,
  access_expires_at timestamptz,
  refresh_expires_at timestamptz,
  refreshed_at timestamptz,
  connected_at timestamptz,
  connected_by uuid,
  last_error text,
  last_error_at timestamptz,
  -- Uma renovação por vez.
  refresh_lock_until timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.olist_oauth_tokens enable row level security;
revoke all on public.olist_oauth_tokens from public, anon, authenticated;
grant all on public.olist_oauth_tokens to service_role;
insert into public.olist_oauth_tokens (id) values (true);

-- `state` do login: guardado só como hash, uso único, validade de 10 min.
create table public.olist_oauth_states (
  state_hash text primary key,
  user_id uuid not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
alter table public.olist_oauth_states enable row level security;
revoke all on public.olist_oauth_states from public, anon, authenticated;
grant all on public.olist_oauth_states to service_role;

-- Confere e consome o state numa operação só: o mesmo state nunca vale duas vezes.
create function public.consume_olist_oauth_state(p_hash text)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare v_user uuid;
begin
  delete from public.olist_oauth_states
   where state_hash = p_hash and expires_at > now()
  returning user_id into v_user;
  delete from public.olist_oauth_states where expires_at <= now();
  return v_user;
end;
$$;
revoke execute on function public.consume_olist_oauth_state(text) from public, anon, authenticated;
grant execute on function public.consume_olist_oauth_state(text) to service_role;

-- Trava da renovação: só quem pega a trava chama a Olist.
create function public.claim_olist_oauth_refresh(p_seconds integer)
returns boolean
language plpgsql security definer set search_path = public
as $$
begin
  update public.olist_oauth_tokens
     set refresh_lock_until = now() + make_interval(secs => greatest(10, least(coalesce(p_seconds, 60), 300)))
   where id and (refresh_lock_until is null or refresh_lock_until < now());
  return found;
end;
$$;
revoke execute on function public.claim_olist_oauth_refresh(integer) from public, anon, authenticated;
grant execute on function public.claim_olist_oauth_refresh(integer) to service_role;

-- 3. Fila do plano (mesmos estados e garantias de olist_price_push) ----------
create table public.olist_plan_push (
  id uuid primary key default gen_random_uuid(),
  shopify_product_id text,
  shopify_variant_id text not null,
  sku text,
  olist_product_id text,
  -- Preço de plano a enviar; na volta ao anterior, o valor a restaurar.
  plan_price numeric,
  expected_site_price numeric,
  -- Último valor da Olist que o site conhecia.
  expected_olist_price numeric,
  -- Salvos ANTES do envio: preço que valia, valor cheio e se havia exceção.
  olist_price_before numeric,
  olist_full_before numeric,
  had_exception_before boolean,
  olist_price_after numeric,
  status text not null check (status in
    ('pending', 'approved', 'processing', 'done', 'review', 'error', 'undone')),
  reason text,
  origin text not null default 'manual',
  attempts integer not null default 0,
  next_attempt_at timestamptz,
  claimed_from text,
  created_at timestamptz not null default now(),
  done_at timestamptz,
  approved_by uuid
);
-- No máximo uma linha aberta por variante.
create unique index olist_plan_push_one_open on public.olist_plan_push (shopify_variant_id)
  where status in ('pending', 'approved', 'processing', 'review');
create index olist_plan_push_queue_idx on public.olist_plan_push (status, created_at);
create index olist_plan_push_variant_idx on public.olist_plan_push (shopify_variant_id, created_at desc);
alter table public.olist_plan_push enable row level security;
revoke all on public.olist_plan_push from public, anon, authenticated;
grant select on public.olist_plan_push to authenticated;
grant all on public.olist_plan_push to service_role;
create policy "Admins read olist plan push" on public.olist_plan_push
  for select to authenticated
  using ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));

-- Entrada na fila: a mudança nova substitui a aberta.
create function public.enqueue_olist_plan_push(
  p_product text,
  p_variant text,
  p_sku text,
  p_plan_price numeric,
  p_status text,
  p_origin text,
  p_expected_site numeric default null,
  p_expected_olist numeric default null,
  p_approved_by uuid default null
) returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_id uuid;
begin
  if p_status not in ('pending', 'approved') then
    raise exception 'Estado inicial inválido para a fila do plano';
  end if;
  if coalesce(p_variant, '') = '' then
    raise exception 'Variante obrigatória';
  end if;
  -- Linha sendo enviada agora: não dá para trocar no meio. A rodada relê o
  -- preço do site na hora e confere de novo ao terminar.
  if exists (select 1 from public.olist_plan_push
              where shopify_variant_id = p_variant and status = 'processing') then
    return null;
  end if;
  update public.olist_plan_push
     set status = 'undone', reason = 'Substituída por mudança mais nova', done_at = now()
   where shopify_variant_id = p_variant and status in ('pending', 'approved', 'review');
  insert into public.olist_plan_push
    (shopify_product_id, shopify_variant_id, sku, plan_price, status, origin,
     expected_site_price, expected_olist_price, approved_by)
  values
    (p_product, p_variant, p_sku, p_plan_price, p_status, coalesce(p_origin, 'manual'),
     p_expected_site, p_expected_olist, p_approved_by)
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.enqueue_olist_plan_push(text, text, text, numeric, text, text, numeric, numeric, uuid)
  from public, anon, authenticated;
grant execute on function public.enqueue_olist_plan_push(text, text, text, numeric, text, text, numeric, numeric, uuid)
  to service_role;

-- Trava por linha: duas rodadas nunca pegam a mesma.
create function public.claim_olist_plan_push(p_limit integer, p_include_pending boolean)
returns setof public.olist_plan_push
language plpgsql security definer set search_path = public
as $$
begin
  return query
  with picked as (
    select q.id, q.status as previous
      from public.olist_plan_push q
     where (q.status in ('approved', 'processing')
            or (q.status = 'pending' and coalesce(p_include_pending, false)))
       and (q.next_attempt_at is null or q.next_attempt_at <= now())
     order by (q.status = 'approved') desc, q.created_at
     limit greatest(1, least(coalesce(p_limit, 20), 50))
     for update skip locked
  )
  update public.olist_plan_push t
     set claimed_from = case when picked.previous = 'processing' then t.claimed_from else picked.previous end,
         status = 'processing',
         attempts = t.attempts + 1,
         next_attempt_at = now() + interval '10 minutes'
    from picked
   where t.id = picked.id
  returning t.*;
end;
$$;
revoke execute on function public.claim_olist_plan_push(integer, boolean) from public, anon, authenticated;
grant execute on function public.claim_olist_plan_push(integer, boolean) to service_role;

-- Gatilho em subscriber_prices: só com plan_auto_enabled LIGADO (desligado, não
-- acumula fila), quando o valor muda de verdade ou nasce, com origem 'rule' ou
-- 'manual' e produto vendido a assinante. Origem 'olist' não entra. A margem
-- cadastrada (origem 'rule') é conferida na rodada, pela mesma regra do
-- recálculo. Nunca faz falhar o salvamento do preço. Esta migração NÃO
-- enfileira nada do que já existe.
create function public.queue_olist_plan_push_from_subscriber_price()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_auto boolean;
begin
  begin
    select plan_auto_enabled into v_auto from public.olist_plan_settings where id;
    if coalesce(v_auto, false)
       and new.price_origin in ('rule', 'manual')
       and (tg_op = 'INSERT' or new.subscriber_price is distinct from old.subscriber_price)
       and exists (select 1 from public.product_audience a
                    where a.shopify_product_id = new.shopify_product_id
                      and a.audience in ('ambos', 'cliente')) then
      perform public.enqueue_olist_plan_push(
        new.shopify_product_id, new.shopify_variant_id, null, new.subscriber_price,
        'pending', 'subscriber_price', new.subscriber_price,
        case when tg_op = 'UPDATE' then old.subscriber_price else null end);
    end if;
  exception when others then
    raise warning 'Fila do plano da Olist: mudança não registrada (%)', sqlerrm;
  end;
  return null;
end;
$$;
revoke execute on function public.queue_olist_plan_push_from_subscriber_price() from public, anon, authenticated;

create trigger subscriber_prices_olist_plan_push
  after insert or update of subscriber_price on public.subscriber_prices
  for each row execute function public.queue_olist_plan_push_from_subscriber_price();

-- 4. Cópia da lista inteira antes de cada PUT (a function guarda as 30 últimas)
create table public.olist_plan_list_backup (
  id uuid primary key default gen_random_uuid(),
  list_id text not null,
  description text not null,
  adjustment numeric not null,
  exception_count integer not null,
  exceptions jsonb not null,
  created_at timestamptz not null default now()
);
create index olist_plan_list_backup_created_idx on public.olist_plan_list_backup (list_id, created_at desc);
alter table public.olist_plan_list_backup enable row level security;
revoke all on public.olist_plan_list_backup from public, anon, authenticated;
grant select on public.olist_plan_list_backup to authenticated;
grant all on public.olist_plan_list_backup to service_role;
create policy "Admins read olist plan list backup" on public.olist_plan_list_backup
  for select to authenticated
  using ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));

-- 5. Diferenças de custo encontradas na leitura periódica ----------------------
create table public.olist_cost_diffs (
  shopify_variant_id text primary key,
  shopify_product_id text,
  sku text,
  olist_product_id text,
  site_cost numeric,
  olist_cost numeric,
  sale_price numeric,
  plan_before numeric,
  plan_after numeric,
  -- diff (só registrada) | applied | review | ineligible | problem (SKU)
  status text not null check (status in ('diff', 'applied', 'review', 'ineligible', 'problem')),
  reason text,
  checked_at timestamptz not null default now()
);
create index olist_cost_diffs_status_idx on public.olist_cost_diffs (status, checked_at desc);
alter table public.olist_cost_diffs enable row level security;
revoke all on public.olist_cost_diffs from public, anon, authenticated;
grant select on public.olist_cost_diffs to authenticated;
grant all on public.olist_cost_diffs to service_role;
create policy "Admins read olist cost diffs" on public.olist_cost_diffs
  for select to authenticated
  using ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));

-- 6. Leitura periódica do custo (mesmo padrão de invoke_olist_price_push) ----
-- Com cost_read_enabled desligado sai aqui mesmo, sem chamar a function.
create function public.invoke_olist_cost_watch()
returns void
language plpgsql security definer set search_path = public, extensions
as $$
declare
  v_token text;
  v_enabled boolean;
begin
  select cost_read_enabled into v_enabled from public.olist_plan_settings where id;
  if not coalesce(v_enabled, false) then
    return;
  end if;
  select token into v_token from public.cron_worker_credentials where id;
  if v_token is null then
    raise warning 'Leitura de custo da Olist não executada: credencial do agendamento ausente';
    return;
  end if;
  perform net.http_post(
    url := 'https://smvtnflhkvxdmvqbxwrf.supabase.co/functions/v1/olist-cost-watch',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-worker-token', v_token),
    body := jsonb_build_object('source', 'cron', 'requested_at', now())
  );
end;
$$;
revoke execute on function public.invoke_olist_cost_watch() from public, anon, authenticated;
grant execute on function public.invoke_olist_cost_watch() to service_role;

-- De 10 em 10 min, em minuto diferente da rotina de pedidos (0, 10, 20...).
select cron.schedule('olist-cost-watch', '5-59/10 * * * *', $$select public.invoke_olist_cost_watch();$$);
