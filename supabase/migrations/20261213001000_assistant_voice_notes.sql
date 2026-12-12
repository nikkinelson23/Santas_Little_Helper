-- Santa's Notebook: typed or dictated notes and their AI review state.
-- The AI's proposal lives in `review` and changes nothing until the user saves
-- the items they accept. A note is private to the person who recorded it.
--
-- Links to people, offices and interactions are plain uuids so this migration
-- doesn't depend on the order the Nice List migrations land in.

create type public.voice_note_status as enum
  ('transcribing', 'extracting', 'review_ready', 'saved', 'discarded', 'failed');

create table public.voice_notes (
  id                  uuid primary key default gen_random_uuid(),
  account_id          uuid not null default app.current_account_id()
                      references public.accounts(id) on delete cascade,
  created_by          uuid not null default auth.uid() references auth.users(id) on delete cascade,
  status              public.voice_note_status not null default 'transcribing',
  -- Object path in the private voice-notes bucket ({account_id}/...). Null for typed notes or once deleted.
  audio_path          text check (audio_path is null or audio_path like account_id::text || '/%'),
  audio_delete_after  timestamptz,  -- set from profiles.audio_retention_days
  transcript          text check (char_length(transcript) <= 20000),
  started_from_type   text check (started_from_type in ('person', 'organization')),
  started_from_id     uuid,
  extraction          jsonb,        -- the model's raw proposal (kept for quality checks)
  review              jsonb,        -- the checked proposal shown on the review screen
  result              jsonb,        -- what was saved, with record ids
  ai_summary          text,
  linked_interaction_id uuid,
  error               text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index on public.voice_notes (account_id, created_at desc);
create index voice_notes_audio_cleanup on public.voice_notes (audio_delete_after) where audio_path is not null;

alter table public.voice_notes enable row level security;
create policy "owner reads"   on public.voice_notes for select to authenticated
  using (app.is_account_member(account_id) and created_by = auth.uid());
create policy "owner inserts" on public.voice_notes for insert to authenticated
  with check (app.can_write(account_id) and created_by = auth.uid());
create policy "owner updates" on public.voice_notes for update to authenticated
  using (app.can_write(account_id) and created_by = auth.uid())
  with check (app.can_write(account_id) and created_by = auth.uid());
create policy "owner deletes" on public.voice_notes for delete to authenticated
  using (app.can_write(account_id) and created_by = auth.uid());
revoke all on public.voice_notes from anon;
grant select, insert, update, delete on public.voice_notes to authenticated;

create trigger set_updated_at before update on public.voice_notes
  for each row execute function app.set_updated_at();

comment on table public.voice_notes is
  'Typed or dictated notes. AI proposals in review change nothing until the user saves accepted items.';
