create table public.fm_board_posts (
 id uuid primary key, category text not null check (category in ('Idea','Question','Comment','Let’s collaborate')),
 author text not null check (char_length(author) between 1 and 40),
 message text not null check (char_length(message) between 1 and 500),
 created_at timestamptz not null default now(),
 link text, file_name text, file_type text check (file_type in ('image/jpeg','application/pdf')),
 hidden boolean not null default false,
 check ((file_name is null) = (file_type is null))
);
create index fm_board_posts_created on public.fm_board_posts (created_at desc);
create table public.fm_board_replies (
 id uuid primary key default gen_random_uuid(),
 post_id uuid not null references public.fm_board_posts(id) on delete cascade,
 author text not null check (char_length(author) between 1 and 40),
 message text not null check (char_length(message) between 1 and 500),
 created_at timestamptz not null default now(),
 hidden boolean not null default false
);
create index fm_board_replies_post on public.fm_board_replies (post_id, created_at);
create table public.fm_board_limits (
 slot timestamptz not null, scope text not null, hits int not null, primary key (slot, scope)
);
alter table public.fm_board_posts enable row level security;
alter table public.fm_board_replies enable row level security;
alter table public.fm_board_limits enable row level security;
revoke all on public.fm_board_posts, public.fm_board_replies, public.fm_board_limits from public, anon, authenticated;
grant select, insert, update, delete on public.fm_board_posts, public.fm_board_replies, public.fm_board_limits to service_role;
create function public.fm_board_consume(p_scope text, p_cap int) returns boolean language plpgsql set search_path = '' as $$
declare n int;
begin
  delete from public.fm_board_limits where slot < date_trunc('hour', now()) - interval '2 hours';
  insert into public.fm_board_limits (slot,scope,hits) values (date_trunc('hour',now()),p_scope,1)
  on conflict (slot,scope) do update set hits = public.fm_board_limits.hits + 1
  where public.fm_board_limits.hits < p_cap returning hits into n;
  return n is not null;
end $$;
revoke all on function public.fm_board_consume(text,int) from public, anon, authenticated;
grant execute on function public.fm_board_consume(text,int) to service_role;
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('fm-board-attachments','fm-board-attachments',false,10000000,array['image/jpeg','application/pdf']);
