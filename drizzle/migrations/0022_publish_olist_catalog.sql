create or replace function public.publish_olist_catalog(p_run uuid) returns void
language plpgsql set search_path=public as $$
begin
  perform pg_advisory_xact_lock(hashtext('publish_olist_catalog'));
  if not exists (select 1 from olist_catalog_runs where id=p_run and kind='catalog' and status='running')
     or exists (select 1 from olist_catalog_runs where kind='catalog' and status='done'
       and started_at > (select started_at from olist_catalog_runs where id=p_run)) then
    raise exception 'Esta leitura foi substituída. Leia o catálogo novamente.';
  end if;
  delete from olist_price_list_exceptions where run_id is distinct from p_run;
  delete from olist_price_lists where run_id is distinct from p_run;
  delete from olist_product_snapshot where run_id is distinct from p_run;
  insert into olist_product_snapshot select * from olist_product_snapshot_stage where run_id=p_run;
  delete from olist_product_snapshot_stage where run_id=p_run;
  insert into olist_price_lists select * from olist_price_lists_stage where run_id=p_run;
  delete from olist_price_lists_stage where run_id=p_run;
  insert into olist_price_list_exceptions select * from olist_price_list_exceptions_stage where run_id=p_run;
  delete from olist_price_list_exceptions_stage where run_id=p_run;

  update olist_catalog_runs set status='done', finished_at=now() where id=p_run;
end;
$$;
