-- Estoque Olist = Shopify (30/12/2026). A Olist manda no saldo. TUDO DESLIGADO.
-- Nada aqui grava estoque na Olist. A leitura (stock-audit) só lê; a correção
-- grava só na Shopify, e só com aprovação de admin ou com fix_enabled.

-- 1. Chaves (uma linha só) ---------------------------------------------------
create table public.stock_settings (
  id boolean primary key default true check (id),
  -- Lê os saldos da Olist e da Shopify e registra as diferenças. Não grava nada.
  read_enabled boolean not null default false,
  -- Cancela na Olist a cópia importada de um pedido de franquia (regras a/b/c).
  cancel_twins_enabled boolean not null default false,
  cancel_twins_enabled_at timestamptz,
  -- Corrige sozinho na Shopify a sobra deixada por reserva vencida.
  fix_enabled boolean not null default false,
  -- Qual número da Olist é "o saldo": saldo físico ou disponível (saldo - reservado).
  balance_field text check (balance_field in ('saldo', 'disponivel')),
  sweep_started_at timestamptz,
  sweep_finished_at timestamptz,
  sweep_rounds integer not null default 0,
  sweep_cursor text,
  -- Uma rodada por vez.
  run_lock_until timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
grant select on public.stock_settings to authenticated;
grant all on public.stock_settings to service_role;
alter table public.stock_settings enable row level security;
create policy "Admins read stock settings" on public.stock_settings
  for select to authenticated
  using ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));
insert into public.stock_settings (id) values (true);

-- Marca quando o cancelamento de cópias foi ligado: a cópia já apontada é
-- reconferida na rodada seguinte, sem esperar as 6 horas.
create function public.stock_settings_mark_changes()
returns trigger language plpgsql set search_path = public
as $$
begin
  if new.cancel_twins_enabled and not old.cancel_twins_enabled then
    new.cancel_twins_enabled_at := now();
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger stock_settings_mark_changes before update on public.stock_settings
  for each row execute function public.stock_settings_mark_changes();

-- 2. Última leitura de cada variante ------------------------------------------
create table public.stock_checks (
  shopify_variant_id text primary key,
  shopify_product_id text,
  sku text,
  olist_product_id text,
  olist_saldo numeric,
  olist_reservado numeric,
  shopify_available integer,
  shopify_committed integer,
  shopify_on_hand integer,
  site_reserved integer,
  difference numeric,
  reason text,
  status text not null check (status in
    ('ok', 'diff', 'sem_par', 'sem_sku', 'sku_repetido', 'olist_negativo', 'aguardando')),
  cause text check (cause in ('reserva_vencida')),
  -- Unidades das reservas vencidas/canceladas que explicam a diferença.
  cause_quantity integer,
  title text,
  checked_at timestamptz not null default now()
);
create index stock_checks_status_idx on public.stock_checks (status, checked_at);
create index stock_checks_checked_idx on public.stock_checks (checked_at);
grant select on public.stock_checks to authenticated;
grant all on public.stock_checks to service_role;
alter table public.stock_checks enable row level security;
create policy "Admins read stock checks" on public.stock_checks
  for select to authenticated
  using ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));

-- 3. Correções de saldo na Shopify --------------------------------------------
create table public.stock_corrections (
  id uuid primary key default gen_random_uuid(),
  shopify_variant_id text not null,
  sku text,
  value_before integer not null,
  value_after integer not null check (value_after >= 0),
  olist_value numeric,
  origin text not null check (origin in ('admin', 'reserva_vencida', 'desfazer')),
  status text not null check (status in ('approved', 'processing', 'done', 'review', 'error')),
  reason text,
  approved_by uuid,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
-- No máximo uma correção aberta por variante.
create unique index stock_corrections_one_open on public.stock_corrections (shopify_variant_id)
  where status in ('approved', 'processing', 'review');
create index stock_corrections_variant_idx on public.stock_corrections (shopify_variant_id, created_at desc);
create index stock_corrections_status_idx on public.stock_corrections (status, created_at);
grant select on public.stock_corrections to authenticated;
grant all on public.stock_corrections to service_role;
alter table public.stock_corrections enable row level security;
create policy "Admins read stock corrections" on public.stock_corrections
  for select to authenticated
  using ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));

-- O projeto concede privilégios padrão a anon/authenticated em tabela nova:
-- fecha no nível de privilégio também (nada para anon; admin só lê).
revoke all on public.stock_settings, public.stock_checks, public.stock_corrections from anon, public, authenticated;
grant select on public.stock_settings, public.stock_checks, public.stock_corrections to authenticated;

-- 4. Trava: duas rodadas nunca ao mesmo tempo ---------------------------------
create function public.claim_stock_audit_run(p_seconds integer)
returns boolean
language plpgsql security definer set search_path = public
as $$
declare v_rows integer := 0;
begin
  update public.stock_settings
     set run_lock_until = now() + make_interval(secs => greatest(30, least(coalesce(p_seconds, 150), 600)))
   where id and (run_lock_until is null or run_lock_until < now());
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;
revoke execute on function public.claim_stock_audit_run(integer) from public, anon, authenticated;
grant execute on function public.claim_stock_audit_run(integer) to service_role;

-- 5. Disparos (mesmo padrão de invoke_olist_price_push) -----------------------
create function public.invoke_stock_audit()
returns void
language plpgsql security definer set search_path = public, extensions
as $$
declare v_token text;
begin
  select token into v_token from public.cron_worker_credentials where id;
  if v_token is null then
    raise warning 'Leitura de estoque não executada: credencial do agendamento ausente';
    return;
  end if;
  perform net.http_post(
    url := 'https://smvtnflhkvxdmvqbxwrf.supabase.co/functions/v1/stock-audit',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-worker-token', v_token),
    body := jsonb_build_object('action', 'run', 'source', 'invoke', 'requested_at', now())
  );
end;
$$;
revoke execute on function public.invoke_stock_audit() from public, anon, authenticated;
grant execute on function public.invoke_stock_audit() to service_role;

-- Varredura inicial: lê todos os produtos ativos uma vez. Só com read_enabled.
create function public.start_stock_sweep()
returns text
language plpgsql security definer set search_path = public, extensions
as $$
declare v_read boolean;
begin
  select read_enabled into v_read from public.stock_settings where id;
  if not coalesce(v_read, false) then
    return 'Leitura de estoque desligada (read_enabled = false): varredura não iniciada.';
  end if;
  update public.stock_settings
     set sweep_started_at = now(), sweep_finished_at = null, sweep_rounds = 0, sweep_cursor = null
   where id;
  perform public.invoke_stock_audit();
  return 'Varredura iniciada.';
end;
$$;
revoke execute on function public.start_stock_sweep() from public, anon, authenticated;
grant execute on function public.start_stock_sweep() to service_role;

-- 6. Cópia de franquia: motivo gravado e se passaria nas regras ---------------
alter table public.checkout_sessions
  add column olist_twin_reason text,
  add column olist_twin_would_cancel boolean;

-- Revisão Olist mostra o motivo gravado (único trecho alterado da função).
CREATE OR REPLACE FUNCTION public.admin_sales_fiscal_health(p_since timestamp with time zone DEFAULT '2026-10-07 03:00:00+00'::timestamp with time zone, p_grace_minutes integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_result jsonb;
begin
  if not public.has_role(auth.uid(), 'admin') then
    raise exception 'Acesso restrito a administradores' using errcode = '42501';
  end if;

  with sales as (
    select s.id, s.created_at, s.customer_type, s.total, s.currency,
           s.olist_order_id, s.olist_order_number,
           s.olist_invoice_status, s.olist_invoice_error, s.olist_invoice_checked_at,
           s.olist_payment_synced_at, s.olist_payment_sync_error,
           s.olist_payment_sync_next_attempt_at,
           coalesce(s.customer_snapshot->>'name', '') as customer_name
      from public.checkout_sessions s
     where s.created_at >= p_since
       and s.created_at < now() - make_interval(mins => greatest(p_grace_minutes, 0))
       and (
         (s.customer_type = 'franchise' and s.status = 'credit_approved')
         or (
           s.customer_type in ('common', 'subscriber')
           and s.status = 'shopify_created'
           and exists (
             select 1 from public.payments p
              where p.checkout_session_id = s.id
                and p.provider = 'asaas'
                and p.status in ('confirmed', 'received')
           )
         )
       )
  ),
  -- Pedido criado e cobrança não lançada: o checkout caiu no meio.
  franchise_pending as (
    select s.id, s.created_at, s.customer_type, s.total, s.currency,
           s.olist_order_number, s.olist_invoice_status,
           s.olist_receivable_error, s.olist_receivable_checked_at,
           coalesce(s.customer_snapshot->>'name', '') as customer_name
      from public.checkout_sessions s
     where s.created_at >= p_since
       and s.created_at < now() - make_interval(mins => greatest(p_grace_minutes, 0))
       and s.customer_type = 'franchise'
       and s.status in ('awaiting_payment', 'payment_processing')
       and s.olist_order_id is not null
       and s.olist_receivable_id is null
  ),
  -- Cópia criada pela importação da Shopify e ainda não cancelada.
  franchise_twins as (
    select s.id, s.created_at, s.customer_type, s.total, s.currency,
           s.olist_order_number, s.olist_invoice_status, s.olist_twin_order_numbers,
           s.olist_twin_reason,
           coalesce(s.customer_snapshot->>'name', '') as customer_name
      from public.checkout_sessions s
     where s.created_at >= p_since
       and s.customer_type = 'franchise'
       and s.olist_twin_status = 'found'
  ),
  internal as (
    select o.id, o.created_at, o.customer_type, o.total, 'BRL'::text as currency,
           o.olist_order_number, coalesce(o.customer_name, '') as customer_name,
           o.invoice_status, o.invoice_error, o.receivable_id, o.receivable_error,
           o.next_attempt_at
      from public.sales_orders o
     where o.automation_eligible
       and o.created_at < now() - make_interval(mins => greatest(p_grace_minutes, 0))
  ),
  issues as (
    select id, created_at, customer_type, total, currency, olist_order_number,
           customer_name, 'invoice'::text as issue, 'site'::text as origin,
           olist_invoice_status as invoice_status,
           coalesce(
             olist_invoice_error,
             case
               when olist_order_id is null then coalesce(olist_payment_sync_error, 'Pedido ainda não está na Olist')
               when olist_invoice_status = 'pending' then 'Aguardando autorização da SEFAZ'
               when olist_invoice_status = 'generating' then 'Emissão em andamento'
               else 'Emissão ainda não tentada'
             end
           ) as reason,
           (olist_invoice_status = 'rejected'
             or (olist_order_id is null and public.olist_issue_needs_action(olist_payment_sync_error))) as needs_action,
           case
             when olist_invoice_status = 'rejected' then olist_invoice_checked_at + interval '24 hours'
             when olist_order_id is null then olist_payment_sync_next_attempt_at
             else null
           end as next_retry_at
      from sales
     where coalesce(olist_invoice_status, '') <> 'issued'
    union all
    select id, created_at, customer_type, total, currency, olist_order_number,
           customer_name, 'settlement'::text, 'site'::text,
           olist_invoice_status,
           coalesce(olist_payment_sync_error, 'Baixa ainda não confirmada na Olist'),
           public.olist_issue_needs_action(olist_payment_sync_error),
           olist_payment_sync_next_attempt_at
      from sales
     where customer_type in ('common', 'subscriber')
       and olist_payment_synced_at is null
    union all
    select id, created_at, customer_type, total, currency, olist_order_number,
           customer_name, 'invoice'::text, 'olist'::text,
           invoice_status,
           coalesce(
             invoice_error,
             case
               when invoice_status = 'pending' then 'Aguardando autorização da SEFAZ'
               when invoice_status = 'generating' then 'Emissão em andamento'
               else 'Emissão ainda não tentada'
             end
           ),
           (invoice_status = 'rejected' or public.olist_issue_needs_action(invoice_error)),
           next_attempt_at
      from internal
     where coalesce(invoice_status, '') <> 'issued'
    union all
    select id, created_at, customer_type, total, currency, olist_order_number,
           customer_name, 'receivable'::text, 'olist'::text,
           invoice_status,
           coalesce(receivable_error, 'Conta a receber/boleto ainda não criado'),
           public.olist_issue_needs_action(receivable_error),
           next_attempt_at
      from internal
     where customer_type = 'franchise' and receivable_id is null
    union all
    select id, created_at, customer_type, total, currency, olist_order_number,
           customer_name, 'receivable'::text, 'site'::text,
           olist_invoice_status,
           coalesce(olist_receivable_error, 'Pedido criado na Olist; cobrança/boleto ainda não lançado'),
           public.olist_issue_needs_action(olist_receivable_error),
           case
             when public.olist_issue_needs_action(olist_receivable_error)
               then olist_receivable_checked_at + interval '24 hours'
             else null
           end
      from franchise_pending
    union all
    select id, created_at, customer_type, total, currency, olist_order_number,
           customer_name, 'duplicate'::text, 'site'::text,
           olist_invoice_status,
           coalesce(
             'Pedido duplicado pela importação da Shopify (cópia ' || coalesce(olist_twin_order_numbers, '?') || '): ' || olist_twin_reason,
             'Pedido duplicado pela importação da Shopify: cancelar na Olist o pedido ' ||
               coalesce(olist_twin_order_numbers, '?') || ' (em aberto, sem nota e sem conta)'
           ),
           true,
           null::timestamptz
      from franchise_twins
  )
  select jsonb_build_object(
    'since', p_since,
    'without_invoice', (select count(*) from issues where issue = 'invoice'),
    'unsettled_paid', (select count(*) from issues where issue = 'settlement'),
    'without_receivable', (select count(*) from issues where issue = 'receivable'),
    'duplicates', (select count(*) from issues where issue = 'duplicate'),
    'needs_action', (select count(*) from issues where needs_action),
    'waiting', (select count(*) from issues where not needs_action),
    'items', coalesce((
      select jsonb_agg(to_jsonb(i) order by i.needs_action desc, i.created_at)
        from (select * from issues order by needs_action desc, created_at limit 100) i
    ), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$function$;
