-- Yaddaş dəftəri (online): Mərhələ 5 — paylaşma (dostlar / hamı), lent, paylaşılan şəkillər.
-- 001–004-dən sonra Supabase SQL Editor-a bütövlükdə yapışdırın. 006-dan əvvəl təkrar işlətmək təhlükəsizdir; 006-dan sonra fayl özü dayanır.
--
-- Who may read a record:
--   private  only the owner (001)
--   friends  the owner and their friends (are_friends, 004)
--   public   every signed-in user (never anon)
-- Deleted records are never shown to anyone else. Only the owner writes (001's policies stay).
--
-- The app keeps the choice inside the record (data.visibility), so it travels with the record
-- to other devices and to GitHub. The column is DERIVED from it by a trigger: the column and
-- the record can never disagree, and a client cannot share a record by sending only the column.
-- Only facts, materials and questions can be shared (not drafts, books or review sessions).

-- 006_hardening.sql artıq işlədilibsə, bu fayl dayanır: o, 006-nın qorumalarını geri qaytarardı
-- (items cədvəlini başqalarına açan policy-lər və köhnə items_share). Lazım olsa, yalnız 006-nı yenidən işlədin.
do $$ begin
  if to_regclass('public.item_usage') is not null then
    raise exception '006_hardening.sql artıq işlədilib: bu faylı (005) yenidən işlətməyin, lazım olsa 006-nı işlədin.';
  end if;
end $$;


-- When the record was shared (private -> friends/public): the feed's order, "new" marks.
-- Set only by the trigger; editing a shared record does not move it to the top again.
alter table public.items add column if not exists shared_at timestamptz;

create or replace function public.items_share()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  wanted text := new.data ->> 'visibility';
begin
  new.visibility := case
    when new.type in ('fact', 'quote', 'question') and not new.deleted and wanted in ('friends', 'public') then wanted
    else 'private' end;
  if new.visibility = 'private' then
    new.shared_at := null;
  elsif tg_op = 'INSERT' or old.visibility = 'private' or old.deleted or old.shared_at is null then
    new.shared_at := now();
  else
    new.shared_at := old.shared_at;   -- whatever the client sent
  end if;
  return new;
end;
$$;
revoke execute on function public.items_share() from public, anon, authenticated;
drop trigger if exists items_share on public.items;
create trigger items_share
  before insert or update on public.items
  for each row execute function public.items_share();

-- Rows written before this file: derive the column once (the trigger runs on this update;
-- items_touch keeps them, since `updated` does not go down).
update public.items set visibility = visibility
  where visibility <> 'private' or data ->> 'visibility' in ('friends', 'public');

-- ---------- Reading others' records ----------
drop policy if exists "items: public records" on public.items;
create policy "items: public records" on public.items
  for select to authenticated
  using (visibility = 'public' and not deleted);

drop policy if exists "items: friends' records" on public.items;
create policy "items: friends' records" on public.items
  for select to authenticated
  using (visibility = 'friends' and not deleted and public.are_friends(owner, (select auth.uid())));

-- Feed: newest shared first, paged by shared_at.
create index if not exists items_shared_idx on public.items (shared_at desc)
  where visibility <> 'private' and not deleted;
create index if not exists items_owner_shared_idx on public.items (owner, shared_at desc)
  where visibility <> 'private' and not deleted;
-- Pictures of shared records (the storage policy below looks a path up in data->'images').
create index if not exists items_shared_images_idx on public.items using gin ((data -> 'images'))
  where visibility <> 'private' and not deleted;

-- ---------- Pictures of shared records ----------
-- A file '<owner>/images/<name>' in the private "images" bucket may be read by someone else
-- when a record of THAT owner points at 'images/<name>' and the reader may read that record.
-- security invoker: the lookup goes through the reader's own RLS on items (the policies above),
-- so this can never show more than the reader may see. Books (books/…) are never shared.
create or replace function public.can_read_shared_image(object_name text)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select object_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/images/[^/]+$'
    and exists (
      select 1 from public.items i
      where i.owner = split_part(object_name, '/', 1)::uuid
        and i.visibility <> 'private' and not i.deleted
        and (i.data -> 'images') ? substr(object_name, 38)
    );
$$;
revoke execute on function public.can_read_shared_image(text) from public, anon;
grant execute on function public.can_read_shared_image(text) to authenticated;

drop policy if exists "images: shared records' pictures" on storage.objects;
create policy "images: shared records' pictures" on storage.objects
  for select to authenticated
  using (bucket_id = 'images' and public.can_read_shared_image(name));
