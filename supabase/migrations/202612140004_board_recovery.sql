alter table public.fm_board_posts add column if not exists owner_recovery_digest text, add column if not exists owner_recovery_expires timestamptz;
