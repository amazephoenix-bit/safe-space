-- 003_guest_and_sla.sql
-- Additive migration for:
-- 1. Guest Account Management (guest role, per-channel access, guest permissions)
-- 2. Report Handling 24-Hour SLA (due_at deadline, resolved_within_sla tracking, audit traceability)

-- 1) Add 'guest' to member_role enum
alter type public.member_role add value if not exists 'guest';

-- 2) Guest permission flags on workspace_members
alter table public.workspace_members
  add column if not exists can_send_messages boolean not null default true,
  add column if not exists can_report_messages boolean not null default true;

-- 3) Invite role & pre-assigned channel access on workspace_invites
alter table public.workspace_invites
  add column if not exists invited_role public.member_role not null default 'member',
  add column if not exists allowed_channel_ids uuid[] default null;

-- 4) 24-hour SLA tracking columns on reports and audit_logs
alter table public.reports
  add column if not exists due_at timestamptz not null default (now() + interval '24 hours'),
  add column if not exists resolved_within_sla boolean;

update public.reports
set due_at = created_at + interval '24 hours'
where due_at is distinct from created_at + interval '24 hours';

update public.reports
set resolved_within_sla = (resolved_at <= due_at)
where status = 'resolved' and resolved_at is not null and resolved_within_sla is null;

alter table public.audit_logs
  add column if not exists sla_status text;

-- 5) Helper: is_guest(wid)
create or replace function public.is_guest(wid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists(
    select 1 from workspace_members
    where workspace_id = wid and user_id = auth.uid() and role::text = 'guest'
  )
$$;

-- 6) Update can_read_channel(cid) so guests ONLY read channels they are granted in channel_members
create or replace function public.can_read_channel(cid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists(
    select 1
    from channels c
    join workspace_members wm on wm.workspace_id = c.workspace_id and wm.user_id = auth.uid()
    where c.id = cid
      and (
        (wm.role::text <> 'guest' and not c.is_private)
        or exists(select 1 from channel_members cm where cm.channel_id = c.id and cm.user_id = auth.uid())
      )
  )
$$;

-- 7) Update channels RLS policy to match guest channel restrictions
drop policy if exists channels_member_read on public.channels;
create policy channels_member_read on public.channels for select using (
  exists(
    select 1 from public.workspace_members wm
    where wm.workspace_id = channels.workspace_id
      and wm.user_id = auth.uid()
      and (
        (wm.role::text <> 'guest' and not channels.is_private)
        or exists(select 1 from public.channel_members cm where cm.channel_id = channels.id and cm.user_id = auth.uid())
      )
  )
);

-- 8) Allow admins to grant/revoke access on ANY channel (private or guest-restricted)
create or replace function public.set_channel_member(p_channel_id uuid, p_user_id uuid, p_can_access boolean)
returns void language plpgsql security definer set search_path = public as $$
declare wid uuid;
begin
  select workspace_id into wid from channels where id = p_channel_id;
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
end $$;

-- 9) Admin RPC to update guest/member role and guest permissions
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
end $$;

-- 10) Update create_invite to support role + pre-assigned channel IDs
create or replace function public.create_invite_with_access(
  p_workspace_id uuid,
  p_email text default null,
  p_role text default 'member',
  p_channel_ids uuid[] default null
)
returns text language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if not is_admin(p_workspace_id) then
    raise exception 'Admin access required';
  end if;
  if p_role not in ('member', 'guest') then
    raise exception 'Invalid invite role';
  end if;
  insert into workspace_invites(workspace_id, invited_email, invited_role, allowed_channel_ids, created_by)
  values(p_workspace_id, lower(nullif(trim(p_email), '')), p_role::public.member_role, p_channel_ids, auth.uid())
  returning code into c;
  return c;
end $$;

-- 11) Update accept_invite to apply invited_role and grant allowed_channel_ids
create or replace function public.accept_invite(p_code text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  wid uuid;
  em text;
  inv_role public.member_role;
  ch_ids uuid[];
  cid uuid;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  select workspace_id, invited_email, invited_role, allowed_channel_ids
  into wid, em, inv_role, ch_ids
  from workspace_invites
  where code = p_code and accepted_by is null and expires_at > now();

  if wid is null then raise exception 'Invite invalid or expired'; end if;
  if em is not null and lower((select email from auth.users where id = auth.uid())) <> em then
    raise exception 'Invite belongs to another email';
  end if;

  insert into workspace_members(workspace_id, user_id, role)
  values(wid, auth.uid(), coalesce(inv_role, 'member'))
  on conflict (workspace_id, user_id) do update
    set role = excluded.role;

  if ch_ids is not null then
    foreach cid in array ch_ids loop
      if exists(select 1 from channels where id = cid and workspace_id = wid) then
        insert into channel_members(channel_id, user_id) values(cid, auth.uid()) on conflict do nothing;
      end if;
    end loop;
  end if;

  update workspace_invites set accepted_by = auth.uid() where code = p_code;
  return wid;
end $$;

-- 12) Enforce guest permissions in send_message and create_report, and set 24h SLA due_at
create or replace function public.send_message(p_channel_id uuid, p_content text)
returns uuid language plpgsql security definer set search_path = public as $$
declare mid uuid; wid uuid; hit boolean; can_send boolean;
begin
  if not can_read_channel(p_channel_id) then raise exception 'Channel access denied'; end if;
  select workspace_id into wid from channels where id = p_channel_id;
  select can_send_messages into can_send from workspace_members where workspace_id = wid and user_id = auth.uid();
  if coalesce(can_send, false) = false then
    raise exception 'Guest account has read-only permission in this workspace';
  end if;
  insert into messages(channel_id, author_id, content) values(p_channel_id, auth.uid(), trim(p_content)) returning id into mid;
  select exists(select 1 from banned_words b where b.workspace_id = wid and position(lower(b.word) in lower(trim(p_content))) > 0) into hit;
  if hit then
    insert into reports(workspace_id, message_id, reporter_id, reason, source, due_at)
    values(wid, mid, null, 'Banned word detected', 'automatic', now() + interval '24 hours');
  end if;
  return mid;
end $$;

create or replace function public.create_report(p_message_id uuid, p_reason text, p_source text default 'manual')
returns uuid language plpgsql security definer set search_path = public as $$
declare rid uuid; wid uuid; can_rep boolean;
begin
  select c.workspace_id into wid
  from messages m join channels c on c.id = m.channel_id
  where m.id = p_message_id and can_read_channel(c.id) and m.removed_at is null;
  if wid is null then raise exception 'Message unavailable'; end if;
  select can_report_messages into can_rep from workspace_members where workspace_id = wid and user_id = auth.uid();
  if coalesce(can_rep, false) = false then
    raise exception 'Guest account does not have permission to submit reports';
  end if;
  if p_source <> 'manual' then raise exception 'Invalid report source'; end if;
  if p_reason not in ('Harassment', 'Spam', 'Confidential Leak', 'Offensive Language', 'Other') then
    raise exception 'Invalid reason';
  end if;
  insert into reports(workspace_id, message_id, reporter_id, reason, source, due_at)
  values(wid, p_message_id, auth.uid(), p_reason, 'manual', now() + interval '24 hours')
  returning id into rid;
  return rid;
end $$;

-- 13) Update moderate_report to record resolved_within_sla and audit sla_status
create or replace function public.moderate_report(p_report_id uuid, p_action text, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  r reports%rowtype;
  mid uuid;
  uid uuid;
  within_sla boolean;
begin
  select * into r from reports where id = p_report_id for update;
  if not found or not is_admin(r.workspace_id) then raise exception 'Report unavailable'; end if;
  if r.status = 'resolved' then raise exception 'Report already resolved'; end if;
  select m.id, m.author_id into mid, uid from messages m where m.id = r.message_id;
  if p_action not in ('approve', 'remove', 'warn') then raise exception 'Invalid moderation action'; end if;

  within_sla := now() <= coalesce(r.due_at, r.created_at + interval '24 hours');

  if p_action = 'remove' then
    update messages set removed_at = now(), removed_by = auth.uid() where id = mid;
  end if;
  if p_action = 'warn' then
    insert into warnings(workspace_id, user_id, message_id, report_id, reason, issued_by)
    values(r.workspace_id, uid, mid, r.id, p_reason, auth.uid());
  end if;

  update reports
  set status = 'resolved',
      resolved_at = now(),
      resolved_by = auth.uid(),
      resolved_within_sla = (now() <= coalesce(due_at, created_at + interval '24 hours'))
  where message_id = mid and status = 'pending';

  insert into audit_logs(workspace_id, moderator_id, action, message_id, affected_user_id, reason, sla_status)
  values(
    r.workspace_id,
    auth.uid(),
    p_action,
    mid,
    uid,
    p_reason,
    case when within_sla then 'within_24h' else 'overdue' end
  );
end $$;

revoke all on function public.set_channel_member(uuid, uuid, boolean),
  public.update_member_permissions(uuid, uuid, text, boolean, boolean),
  public.create_invite_with_access(uuid, text, text, uuid[]) from public, anon;
grant execute on function public.set_channel_member(uuid, uuid, boolean),
  public.update_member_permissions(uuid, uuid, text, boolean, boolean),
  public.create_invite_with_access(uuid, text, text, uuid[]) to authenticated;

-- 14) Add an existing user directly by email, or create an invite link if they haven't signed up yet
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

    return jsonb_build_object('status', 'added', 'user_id', target_uid);
  end if;

  insert into workspace_invites(workspace_id, invited_email, invited_role, allowed_channel_ids, created_by)
  values(p_workspace_id, clean_email, p_role::public.member_role, p_channel_ids, auth.uid())
  returning code into inv_code;

  return jsonb_build_object('status', 'invited', 'code', inv_code);
end $$;

revoke all on function public.add_or_invite_member(uuid, text, text, uuid[]) from public, anon;
grant execute on function public.add_or_invite_member(uuid, text, text, uuid[]) to authenticated;
