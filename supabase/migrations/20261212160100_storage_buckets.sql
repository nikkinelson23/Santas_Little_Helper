-- Private storage buckets for photos, voice notes and attachments.
-- Object keys MUST start with the owning account id: {account_id}/...
-- Nothing is public; clients get short-lived signed URLs.
-- The exports bucket is read-only for clients; only the server writes to it.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('photos', 'photos', false, 10485760,
    array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']),
  ('voice-notes', 'voice-notes', false, 52428800,
    array['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-m4a', 'audio/aac']),
  ('attachments', 'attachments', false, 26214400,
    array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf', 'text/plain', 'text/csv']),
  -- Generated data exports (written by the server, downloaded via signed URL, auto-deleted after 7 days)
  ('exports', 'exports', false, 524288000, array['application/zip', 'application/json'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy "members read own account files" on storage.objects
  for select to authenticated
  using (
    bucket_id in ('photos', 'voice-notes', 'attachments', 'exports')
    and app.is_account_member(app.try_uuid((storage.foldername(name))[1]))
  );

create policy "writers upload own account files" on storage.objects
  for insert to authenticated
  with check (
    bucket_id in ('photos', 'voice-notes', 'attachments')
    and app.can_write(app.try_uuid((storage.foldername(name))[1]))
  );

create policy "writers update own account files" on storage.objects
  for update to authenticated
  using (
    bucket_id in ('photos', 'voice-notes', 'attachments')
    and app.can_write(app.try_uuid((storage.foldername(name))[1]))
  )
  with check (
    bucket_id in ('photos', 'voice-notes', 'attachments')
    and app.can_write(app.try_uuid((storage.foldername(name))[1]))
  );

create policy "writers delete own account files" on storage.objects
  for delete to authenticated
  using (
    bucket_id in ('photos', 'voice-notes', 'attachments')
    and app.can_write(app.try_uuid((storage.foldername(name))[1]))
  );
