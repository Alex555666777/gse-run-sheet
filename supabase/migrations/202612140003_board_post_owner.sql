alter table public.fm_board_posts add column if not exists owner_digest text check (owner_digest is null or owner_digest ~ '^[a-f0-9]{64}$');
