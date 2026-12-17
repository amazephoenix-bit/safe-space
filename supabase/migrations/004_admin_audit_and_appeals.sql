-- 004_admin_audit_and_appeals.sql
-- Additive migration for:
-- 1. Admin Activity Audit Logs (logging all administrative actions)
-- 2. Content Removal Appeals (appeals table, RLS, submit_appeal, review_appeal with restoration)

-- 1) Allow message authors to read their own removed messages so they can appeal them
drop policy if exists messages_author_removed_read on public.messages;
create policy messages_author_removed_read on public.messages for select using (
  author_id = auth.uid()
  and removed_at is not null
  and public.can_read_channel(channel_id)
);

-- 2) Appeals table
create table if not exists public.appeals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  message_id uuid not null references public.messages(id) on delete cascade,
  appellant_id uuid not null references public.profiles(id),
  reason text not null check (length(trim(reason)) between 3 and 2000),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decision_note text,
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (message_id, appellant_id)
);

create index if not exists appeals_workspace_status on public.appeals(workspace_id, status, created_at desc);

alter table public.appeals enable row level security;

drop policy if exists appeals_read on public.appeals;
create policy appeals_read on public.appeals for select using (
  public.is_admin(workspace_id) or appellant_id = auth.uid()
);

revoke insert, update, delete on public.appeals from anon, authenticated;

-- 3) Submit an appeal for a removed message
create or replace function public.submit_appeal(p_message_id uuid, p_reason text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  wid uuid;
  aid uuid;
begin
  select c.workspace_id into wid
  from messages m
  join channels c on c.id = m.channel_id
  where m.id = p_message_id
    and m.author_id = auth.uid()
    and m.removed_at is not null
    and is_member(c.workspace_id);

  if wid is null then
    raise exception 'Removed message not found or cannot be appealed';
  end if;

  if length(trim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Please provide an explanation of at least 3 characters';
  end if;

  insert into appeals(workspace_id, message_id, appellant_id, reason)
  values(wid, p_message_id, auth.uid(), trim(p_reason))
  returning id into aid;

  return aid;
end $$;

-- 4) Review an appeal (approved restores the message; rejected keeps it removed)
create or replace function public.review_appeal(p_appeal_id uuid, p_decision text, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  a appeals%rowtype;
begin
  select * into a from appeals where id = p_appeal_id for update;
  if not found or not is_admin(a.workspace_id) then
    raise exception 'Appeal unavailable';
  end if;
  if a.status <> 'pending' then
    raise exception 'Appeal already reviewed';
  end if;
  if p_decision not in ('approved', 'rejected') then
    raise exception 'Decision must be approved or rejected';
  end if;

  if p_decision = 'approved' then
    update messages
    set removed_at = null,
        removed_by = null
    where id = a.message_id;
  end if;

  update appeals
  set status = p_decision,
      decision_note = nullif(trim(coalesce(p_note, '')), ''),
      reviewed_by = auth.uid(),
      reviewed_at = now()
  where id = p_appeal_id;

  insert into audit_logs(workspace_id, moderator_id, action, message_id, affected_user_id, reason)
  values(
    a.workspace_id,
    auth.uid(),
    'appeal_' || p_decision,
    a.message_id,
    a.appellant_id,
    coalesce(nullif(trim(coalesce(p_note, '')), ''), 'Appeal ' || p_decision)
  );
end $$;

-- 5) Record administrative actions in audit_logs
create or replace function public.create_channel(p_workspace_id uuid, p_name text, p_private boolean default false)
returns uuid language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  if not is_admin(p_workspace_id) then raise exception 'Admin access required'; end if;
  insert into channels(workspace_id, name, is_private, created_by)
  values(p_workspace_id, trim(p_name), p_private, auth.uid())
  returning id into cid;
  if p_private then
    insert into channel_members(channel_id, user_id) values(cid, auth.uid());
  end if;
  insert into audit_logs(workspace_id, moderator_id, action, reason)
  values(
    p_workspace_id,
    auth.uid(),
    'channel_created',
    (case when p_private then 'Private' else 'Public' end) || ' channel #' || trim(p_name)
  );
  return cid;
end $$;

create or replace function public.set_channel_member(p_channel_id uuid, p_user_id uuid, p_can_access boolean)
returns void language plpgsql security definer set search_path = public as $$
declare wid uuid; cname text;
begin
  select workspace_id, name into wid, cname from channels where id = p_channel_id;
  if wid is null or not is_admin(wid) then
    raise exception 'Admin access required';
  end if;
  if not exists(select 1 from workspace_members where workspace_id = wid and user_id = p_user_id) then
    raise exception 'User is not a workspace member';
  end if;
  if p_can_access then
    insert into channel_members(channel_id, user_id) values(p_channel_id, p_user_id) on conflict do nothing;
  else
    delete from channel_members where channel_id = p_channel_id and user_id = p_user_id;
  end if;
  insert into audit_logs(workspace_id, moderator_id, action, affected_user_id, reason)
  values(
    wid,
    auth.uid(),
    case when p_can_access then 'channel_access_granted' else 'channel_access_revoked' end,
    p_user_id,
    'Channel #' || coalesce(cname, '')
  );
end $$;

create or replace function public.update_member_permissions(
  p_workspace_id uuid,
  p_user_id uuid,
  p_role text,
  p_can_send boolean default true,
  p_can_report boolean default true
)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin(p_workspace_id) then
    raise exception 'Admin access required';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'Cannot modify your own role';
  end if;
  if p_role not in ('member', 'guest') then
    raise exception 'Role must be member or guest';
  end if;
  update workspace_members
  set role = p_role::public.member_role,
      can_send_messages = case when p_role = 'guest' then p_can_send else true end,
      can_report_messages = case when p_role = 'guest' then p_can_report else true end
  where workspace_id = p_workspace_id and user_id = p_user_id;

  insert into audit_logs(workspace_id, moderator_id, action, affected_user_id, reason)
  values(
    p_workspace_id,
    auth.uid(),
    'permissions_updated',
    p_user_id,
    'Role: ' || p_role || case when p_role = 'guest' then ' (send=' || p_can_send::text || ', report=' || p_can_report::text || ')' else '' end
  );
end $$;

create or replace function public.remove_member(p_workspace_id uuid, p_user_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin(p_workspace_id) or p_user_id = auth.uid() then raise exception 'Admin access required'; end if;
  delete from channel_members cm using channels c where cm.channel_id = c.id and c.workspace_id = p_workspace_id and cm.user_id = p_user_id;
  delete from workspace_members where workspace_id = p_workspace_id and user_id = p_user_id;
  insert into audit_logs(workspace_id, moderator_id, action, affected_user_id, reason)
  values(p_workspace_id, auth.uid(), 'member_removed', p_user_id, 'Removed from workspace');
end $$;

create or replace function public.manage_banned_word(p_workspace_id uuid, p_word text, p_delete boolean default false)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin(p_workspace_id) then raise exception 'Admin access required'; end if;
  if p_delete then
    delete from banned_words where workspace_id = p_workspace_id and lower(word) = lower(trim(p_word));
    insert into audit_logs(workspace_id, moderator_id, action, reason)
    values(p_workspace_id, auth.uid(), 'safety_word_removed', 'Removed term: ' || lower(trim(p_word)));
  else
    insert into banned_words(workspace_id, word, created_by)
    values(p_workspace_id, lower(trim(p_word)), auth.uid())
    on conflict(workspace_id, word) do nothing;
    insert into audit_logs(workspace_id, moderator_id, action, reason)
    values(p_workspace_id, auth.uid(), 'safety_word_added', 'Added term: ' || lower(trim(p_word)));
  end if;
end $$;

create or replace function public.add_or_invite_member(
  p_workspace_id uuid,
  p_email text,
  p_role text default 'member',
  p_channel_ids uuid[] default null
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  clean_email text := lower(trim(p_email));
  target_uid uuid;
  cid uuid;
  inv_code text;
begin
  if not is_admin(p_workspace_id) then
    raise exception 'Admin access required';
  end if;
  if clean_email = '' or clean_email is null then
    raise exception 'Email is required';
  end if;
  if p_role not in ('member', 'guest') then
    raise exception 'Role must be member or guest';
  end if;

  select id into target_uid from auth.users where lower(email) = clean_email limit 1;

  if target_uid is not null then
    insert into profiles(id, display_name, email)
    values(target_uid, split_part(clean_email, '@', 1), clean_email)
    on conflict (id) do nothing;

    insert into workspace_members(workspace_id, user_id, role)
    values(p_workspace_id, target_uid, p_role::public.member_role)
    on conflict (workspace_id, user_id) do update
      set role = excluded.role;

    if p_channel_ids is not null then
      foreach cid in array p_channel_ids loop
        if exists(select 1 from channels where id = cid and workspace_id = p_workspace_id) then
          insert into channel_members(channel_id, user_id) values(cid, target_uid) on conflict do nothing;
        end if;
      end loop;
    end if;

    insert into audit_logs(workspace_id, moderator_id, action, affected_user_id, reason)
    values(p_workspace_id, auth.uid(), 'member_added', target_uid, 'Added as ' || p_role);

    return jsonb_build_object('status', 'added', 'user_id', target_uid);
  end if;

  insert into workspace_invites(workspace_id, invited_email, invited_role, allowed_channel_ids, created_by)
  values(p_workspace_id, clean_email, p_role::public.member_role, p_channel_ids, auth.uid())
  returning code into inv_code;

  insert into audit_logs(workspace_id, moderator_id, action, reason)
  values(p_workspace_id, auth.uid(), 'invite_created', 'Invited ' || clean_email || ' as ' || p_role);

  return jsonb_build_object('status', 'invited', 'code', inv_code);
end $$;

revoke all on function public.submit_appeal(uuid, text),
  public.review_appeal(uuid, text, text) from public, anon;
grant execute on function public.submit_appeal(uuid, text),
  public.review_appeal(uuid, text, text) to authenticated;
