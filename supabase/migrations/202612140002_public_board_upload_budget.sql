-- Reserve a conservative cumulative 500 MB before accepting any public upload.
-- The count intentionally does not fall on repeated failed or removed uploads.
create or replace function public.fm_board_reserve_upload(p_bytes int) returns boolean
language plpgsql set search_path = '' as $$
declare n int;
begin
  if p_bytes is null or p_bytes < 1 or p_bytes > 10000000 then return false; end if;
  insert into public.fm_board_limits (slot, scope, hits)
  values ('infinity'::timestamptz, 'attachment-bytes', p_bytes)
  on conflict (slot, scope) do update set hits = public.fm_board_limits.hits + excluded.hits
  where public.fm_board_limits.hits <= 500000000 - excluded.hits
  returning hits into n;
  return n is not null;
end $$;
revoke all on function public.fm_board_reserve_upload(int) from public, anon, authenticated;
grant execute on function public.fm_board_reserve_upload(int) to service_role;
