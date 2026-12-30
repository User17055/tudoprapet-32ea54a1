-- O projeto concede privilégios padrão a anon/authenticated em tabela nova.
-- A RLS já barrava; aqui o acesso fica fechado também no nível de privilégio:
-- nada para anon, só leitura para authenticated (a RLS restringe a admin),
-- gravação só pelo service role.
revoke all on public.olist_price_settings, public.olist_price_push,
  public.olist_price_audit, public.olist_price_audit_products from anon, public;
revoke all on public.olist_price_settings, public.olist_price_push,
  public.olist_price_audit, public.olist_price_audit_products from authenticated;
grant select on public.olist_price_settings, public.olist_price_push, public.olist_price_audit to authenticated;
