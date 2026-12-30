-- Preço de venda do site -> Olist (30/12/2026).
-- Única exceção à regra "a Olist alimenta o site": a fila olist_price_push
-- envia SOMENTE o preço de venda do cliente comum. Tudo nasce DESLIGADO.

-- 1. Chaves (uma linha só) ---------------------------------------------------
create table public.olist_price_settings (
  id boolean primary key default true check (id),
  auto_enabled boolean not null default false,
  max_auto_change_percent numeric not null default 10 check (max_auto_change_percent >= 0),
  -- Conferência periódica (só leitura). Separada para também nascer desligada.
  audit_enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
grant select on public.olist_price_settings to authenticated;
grant all on public.olist_price_settings to service_role;
alter table public.olist_price_settings enable row level security;
create policy "Admins read olist price settings" on public.olist_price_settings
  for select to authenticated
  using ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));
insert into public.olist_price_settings (id) values (true);

-- 2. Fila ---------------------------------------------------------------------
create table public.olist_price_push (
  id uuid primary key default gen_random_uuid(),
  shopify_product_id text,
  shopify_variant_id text not null,
  sku text,
  olist_product_id text,
  site_price numeric,
  expected_site_price numeric,
  expected_olist_price numeric,
  olist_price_before numeric,
  olist_price_after numeric,
  status text not null check (status in
    ('check', 'checked', 'pending', 'approved', 'processing', 'done', 'review', 'error', 'undone')),
  reason text,
  origin text not null default 'manual',
  attempts integer not null default 0,
  next_attempt_at timestamptz,
  -- Estado em que a linha estava quando a rodada a pegou (approved ou pending).
  claimed_from text,
  created_at timestamptz not null default now(),
  done_at timestamptz,
  approved_by uuid
);
-- No máximo uma linha aberta por variante.
create unique index olist_price_push_one_open on public.olist_price_push (shopify_variant_id)
  where status in ('pending', 'approved', 'processing', 'review');
create index olist_price_push_queue_idx on public.olist_price_push (status, created_at);
create index olist_price_push_variant_idx on public.olist_price_push (shopify_variant_id, created_at desc);
grant select on public.olist_price_push to authenticated;
grant all on public.olist_price_push to service_role;
alter table public.olist_price_push enable row level security;
create policy "Admins read olist price push" on public.olist_price_push
  for select to authenticated
  using ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));

-- 3. Conferência periódica (só registra diferença) ---------------------------
create table public.olist_price_audit (
  shopify_variant_id text primary key,
  shopify_product_id text not null,
  sku text,
  olist_product_id text,
  site_price numeric,
  olist_price numeric,
  difference numeric,
  reason text not null,
  -- ok | diff | dismissed (recusada no painel) | queued (aprovada) | held (preço anterior restaurado)
  status text not null default 'ok' check (status in ('ok', 'diff', 'dismissed', 'queued', 'held')),
  -- Valores no momento em que a diferença foi recusada ou o preço anterior restaurado.
  noted_site_price numeric,
  noted_olist_price numeric,
  checked_at timestamptz not null default now()
);
create index olist_price_audit_status_idx on public.olist_price_audit (status, checked_at desc);
grant select on public.olist_price_audit to authenticated;
grant all on public.olist_price_audit to service_role;
alter table public.olist_price_audit enable row level security;
create policy "Admins read olist price audit" on public.olist_price_audit
  for select to authenticated
  using ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));

create table public.olist_price_audit_products (
  shopify_product_id text primary key,
  checked_at timestamptz not null default now()
);
grant all on public.olist_price_audit_products to service_role;
alter table public.olist_price_audit_products enable row level security;

-- Produtos vendidos a cliente comum, os conferidos há mais tempo primeiro.
create function public.next_olist_price_audit_products(p_limit integer)
returns table (shopify_product_id text, checked_at timestamptz)
language sql stable security definer set search_path = public
as $$
  select a.shopify_product_id, c.checked_at
    from public.product_audience a
    left join public.olist_price_audit_products c on c.shopify_product_id = a.shopify_product_id
   where a.audience in ('ambos', 'cliente')
   order by c.checked_at asc nulls first, a.shopify_product_id
   limit greatest(1, least(coalesce(p_limit, 5), 20));
$$;
revoke execute on function public.next_olist_price_audit_products(integer) from public, anon, authenticated;
grant execute on function public.next_olist_price_audit_products(integer) to service_role;

-- 4. Entrada na fila: a mudança nova substitui a aberta ----------------------
create function public.enqueue_olist_price_push(
  p_product text,
  p_variant text,
  p_sku text,
  p_site_price numeric,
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
  if p_status not in ('pending', 'approved', 'check') then
    raise exception 'Estado inicial inválido para a fila de preço';
  end if;
  if coalesce(p_variant, '') = '' then
    raise exception 'Variante obrigatória';
  end if;
  if p_status <> 'check' then
    -- Linha sendo enviada agora: não dá para trocar no meio. A rodada relê o
    -- preço do site na hora e confere de novo ao terminar.
    if exists (select 1 from public.olist_price_push
                where shopify_variant_id = p_variant and status = 'processing') then
      return null;
    end if;
    update public.olist_price_push
       set status = 'undone', reason = 'Substituída por mudança mais nova', done_at = now()
     where shopify_variant_id = p_variant and status in ('pending', 'approved', 'review');
  end if;
  insert into public.olist_price_push
    (shopify_product_id, shopify_variant_id, sku, site_price, status, origin,
     expected_site_price, expected_olist_price, approved_by)
  values
    (p_product, p_variant, p_sku, p_site_price, p_status, coalesce(p_origin, 'manual'),
     p_expected_site, p_expected_olist, p_approved_by)
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.enqueue_olist_price_push(text, text, text, numeric, text, text, numeric, numeric, uuid)
  from public, anon, authenticated;
grant execute on function public.enqueue_olist_price_push(text, text, text, numeric, text, text, numeric, numeric, uuid)
  to service_role;

-- 5. Trava por linha: duas rodadas nunca pegam a mesma -----------------------
create function public.claim_olist_price_push(p_limit integer, p_include_pending boolean)
returns setof public.olist_price_push
language plpgsql security definer set search_path = public
as $$
begin
  return query
  with picked as (
    select q.id, q.status as previous
      from public.olist_price_push q
     where (q.status in ('check', 'approved', 'processing')
            or (q.status = 'pending' and coalesce(p_include_pending, false)))
       and (q.next_attempt_at is null or q.next_attempt_at <= now())
     order by (q.status = 'approved') desc, q.created_at
     limit greatest(1, least(coalesce(p_limit, 10), 50))
     for update skip locked
  )
  update public.olist_price_push t
     set claimed_from = case when picked.previous = 'processing' then t.claimed_from else picked.previous end,
         status = case when picked.previous = 'check' then 'check' else 'processing' end,
         attempts = t.attempts + 1,
         next_attempt_at = now() + interval '10 minutes'
    from picked
   where t.id = picked.id
  returning t.*;
end;
$$;
revoke execute on function public.claim_olist_price_push(integer, boolean) from public, anon, authenticated;
grant execute on function public.claim_olist_price_push(integer, boolean) to service_role;

-- 6. Gatilho em customer_prices ----------------------------------------------
-- Só cria `pending` com a chave automática LIGADA: desligada, não acumula fila
-- que sairia toda de uma vez ao ligar. Nunca faz falhar o salvamento do preço.
create function public.queue_olist_price_push_from_customer_price()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_auto boolean;
begin
  begin
    select auto_enabled into v_auto from public.olist_price_settings where id;
    if coalesce(v_auto, false) then
      if tg_op = 'DELETE' then
        perform public.enqueue_olist_price_push(
          old.shopify_product_id, old.shopify_variant_id, null, null, 'pending', 'customer_price');
      elsif tg_op = 'INSERT' or new.price is distinct from old.price then
        perform public.enqueue_olist_price_push(
          new.shopify_product_id, new.shopify_variant_id, null, new.price, 'pending', 'customer_price');
      end if;
    end if;
  exception when others then
    raise warning 'Fila de preço da Olist: mudança não registrada (%)', sqlerrm;
  end;
  return null;
end;
$$;
revoke execute on function public.queue_olist_price_push_from_customer_price() from public, anon, authenticated;

create trigger customer_prices_olist_price_push
  after insert or delete or update of price on public.customer_prices
  for each row execute function public.queue_olist_price_push_from_customer_price();

-- 7. Disparo manual de uma rodada (mesmo padrão de invoke_payment_reconciliation)
create function public.invoke_olist_price_push()
returns void
language plpgsql security definer set search_path = public, extensions
as $$
declare v_token text;
begin
  select token into v_token from public.cron_worker_credentials where id;
  if v_token is null then
    raise warning 'Rodada de preço da Olist não executada: credencial do agendamento ausente';
    return;
  end if;
  perform net.http_post(
    url := 'https://smvtnflhkvxdmvqbxwrf.supabase.co/functions/v1/olist-price-push',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-worker-token', v_token),
    body := jsonb_build_object('source', 'manual', 'requested_at', now())
  );
end;
$$;
revoke execute on function public.invoke_olist_price_push() from public, anon, authenticated;
grant execute on function public.invoke_olist_price_push() to service_role;
