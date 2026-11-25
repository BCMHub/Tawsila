begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
-- Spec 13 item 9 (AC6): no column of a new table and no argument of a new
-- function matches price|fare|cost|amount|currency|egp. 4 assertions; the
-- scans count only once every expected object is present, so they cannot pass
-- vacuously. Written by Claude under owner ruling R-5.
select plan(4);

create temp table taw30_expected_tables(name text primary key);
insert into taw30_expected_tables values ('seat_requests'), ('seat_holds'), ('cancellations'), ('pilot_events');
create temp table taw30_expected_functions(name text primary key);
insert into taw30_expected_functions values
  ('can_request'), ('request_seat'), ('withdraw_request'), ('decide_request'), ('cancel_my_seat'),
  ('cancel_my_ride'), ('get_my_ride_status'), ('list_ride_requests'), ('get_seat_request'),
  ('get_request_by_client_id'), ('list_my_series'), ('list_my_trips'), ('request_limits'),
  ('taw30_request_state'), ('taw30_request_view'), ('taw30_person_view'), ('taw30_open_at'),
  ('taw30_test_pause'), ('taw30_ride_projection'), ('expire_seat_requests'), ('taw30_no_future_cancel');

create function pg_temp.tables_present() returns boolean language sql stable as $$
  select (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name in (select name from pg_temp.taw30_expected_tables)) = 4
    and exists (select from information_schema.columns where table_schema = 'public'
      and table_name = 'pilot_events' and column_name = 'request_id')
$$;
create function pg_temp.functions_present() returns boolean language sql stable as $$
  select (select count(distinct p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in (select name from pg_temp.taw30_expected_functions)) = 21
$$;

select ok(pg_temp.tables_present(),
  'noprice:tables-present the three new tables and the changed pilot_events exist before the column scan');
select ok(pg_temp.functions_present(),
  'noprice:functions-present every TAW-30 function exists before the argument scan');
select ok(pg_temp.tables_present() and (select count(*) from information_schema.columns c
    join pg_temp.taw30_expected_tables t on t.name = c.table_name
    where c.table_schema = 'public' and c.column_name ~* '(price|fare|cost|amount|currency|egp)') = 0,
  'noprice:columns no column of a new or changed table has a price-like name');
select ok(pg_temp.functions_present() and (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    join pg_temp.taw30_expected_functions f on f.name = p.proname
    cross join lateral unnest(coalesce(p.proargnames, array[]::text[])) arg(name)
    where n.nspname = 'public' and arg.name ~* '(price|fare|cost|amount|currency|egp)') = 0,
  'noprice:arguments no argument of a TAW-30 function has a price-like name');

select * from finish();
rollback;
