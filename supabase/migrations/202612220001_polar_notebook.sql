begin;
create table polar_private.writers (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table polar_private.writers enable row level security;

create function public.polar_can_write() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from polar_private.writers where user_id = auth.uid())
$$;

create table polar_private.manuscripts (
  owner_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  revision integer not null,
  content jsonb not null check (jsonb_typeof(content) = 'object' and octet_length(content::text) <= 800000),
  updated_at timestamptz not null default now(),
  primary key(owner_id,id)
);
-- Keep drafts when access is revoked. Membership is checked on every operation.
create table polar_private.manuscript_versions (
  owner_id uuid not null,
  id uuid not null,
  revision integer not null,
  content jsonb not null,
  updated_at timestamptz not null,
  primary key(owner_id,id,revision),
  foreign key(owner_id,id) references polar_private.manuscripts(owner_id,id) on delete cascade
);
alter table polar_private.manuscripts enable row level security;
alter table polar_private.manuscript_versions enable row level security;

create function public.polar_notebook(p_action text, p_id uuid default null, p_revision integer default null, p_content jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  current_record polar_private.manuscripts;
  previous polar_private.manuscripts;
begin
  if not public.polar_can_write() then
    raise sqlstate 'PT403' using message = 'writer_required';
  end if;
  if p_action = 'list' then
    return coalesce((select jsonb_agg(jsonb_build_object('id',id,'revision',revision,
      'updated',updated_at,'title',content->>'title','kind',content->>'kind',
      'path',content->>'path','trashed',content->'trashed','published',content->'published',
      'words',content->'words') order by updated_at desc)
      from polar_private.manuscripts where owner_id = actor),'[]');
  elsif p_action = 'versions' then
    return coalesce((select jsonb_agg(jsonb_build_object('revision',revision,'updated',updated_at,
      'title',content->>'title') order by revision desc)
      from polar_private.manuscript_versions where owner_id = actor and id = p_id),'[]');
  elsif p_action = 'read' then
    if p_revision is not null then
      return (select content from polar_private.manuscript_versions
        where owner_id = actor and id = p_id and revision = p_revision);
    end if;
    return (select jsonb_build_object('revision',revision,'updated',updated_at,'content',content)
      from polar_private.manuscripts where owner_id = actor and id = p_id);
  elsif p_action <> 'save' or p_action is null or p_id is null or p_revision is null or p_content is null then
    raise sqlstate 'PT400' using message = 'invalid_request';
  end if;
  select * into previous from polar_private.manuscripts where owner_id = actor and id = p_id for update;
  if previous.content = p_content then return to_jsonb(previous.revision); end if;
  if p_revision = 0 then
    insert into polar_private.manuscripts(owner_id,id,revision,content)
      values(actor,p_id,1,p_content) on conflict do nothing returning * into current_record;
  elsif previous.revision = p_revision then
    insert into polar_private.manuscript_versions select previous.*;
    delete from polar_private.manuscript_versions
      where owner_id=actor and id=p_id and revision <= p_revision - 40;
    update polar_private.manuscripts set revision=p_revision+1, content=p_content, updated_at=now()
      where owner_id=actor and id=p_id returning * into current_record;
  end if;
  if current_record.id is null then raise sqlstate 'PT409' using message='stale_revision'; end if;
  return to_jsonb(current_record.revision);
end $$;
revoke all on function public.polar_can_write(), public.polar_notebook(text,uuid,integer,jsonb) from public, anon;
grant execute on function public.polar_can_write(), public.polar_notebook(text,uuid,integer,jsonb) to authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('polar-notebook','polar-notebook',false,5242880,array['image/png','image/webp','image/jpeg']);
create policy notebook_upload on storage.objects for insert to authenticated
with check (bucket_id='polar-notebook' and (storage.foldername(name))[1]=auth.uid()::text and public.polar_can_write());
create policy notebook_read on storage.objects for select to authenticated
using (bucket_id='polar-notebook' and (storage.foldername(name))[1]=auth.uid()::text and public.polar_can_write());
commit;
