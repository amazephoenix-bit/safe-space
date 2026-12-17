create extension if not exists pgcrypto;
create type public.member_role as enum ('admin','member');
create type public.report_status as enum ('pending','resolved');

create table public.profiles (
 id uuid primary key references auth.users(id) on delete cascade,
 display_name text, email text, created_at timestamptz not null default now()
);
create table public.workspaces (
 id uuid primary key default gen_random_uuid(), name text not null check(length(name) between 1 and 80), created_by uuid not null references auth.users(id), created_at timestamptz not null default now()
);
create table public.workspace_members (
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 role public.member_role not null default 'member', joined_at timestamptz not null default now(),
 primary key(workspace_id,user_id)
);
create table public.workspace_invites (
 id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade,
 code text not null unique default encode(gen_random_bytes(18),'hex'), invited_email text,
 created_by uuid not null references auth.users(id), expires_at timestamptz not null default now()+interval '7 days', accepted_by uuid references auth.users(id), created_at timestamptz not null default now()
);
create table public.channels (
 id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade,
 name text not null check(length(name) between 1 and 80), is_private boolean not null default false,
 created_by uuid not null references auth.users(id), created_at timestamptz not null default now(), unique(workspace_id,name)
);
create table public.channel_members (
 channel_id uuid not null references public.channels(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 primary key(channel_id,user_id)
);
create table public.messages (
 id uuid primary key default gen_random_uuid(), channel_id uuid not null references public.channels(id) on delete cascade,
 author_id uuid not null references public.profiles(id), content text not null check(length(content) between 1 and 5000),
 created_at timestamptz not null default now(), removed_at timestamptz, removed_by uuid references auth.users(id)
);
create table public.reports (
 id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade,
 message_id uuid not null references public.messages(id) on delete cascade, reporter_id uuid references public.profiles(id),
 reason text not null check(reason in ('Harassment','Spam','Confidential Leak','Offensive Language','Other','Banned word detected')),
 source text not null check(source in ('manual','automatic')), status public.report_status not null default 'pending',
 created_at timestamptz not null default now(), resolved_at timestamptz, resolved_by uuid references auth.users(id)
);
create table public.warnings (
 id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade,
 user_id uuid not null references public.profiles(id), message_id uuid references public.messages(id), report_id uuid references public.reports(id),
 reason text not null, issued_by uuid not null references auth.users(id), created_at timestamptz not null default now()
);
create table public.banned_words (
 id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade,
 word text not null check(length(word) between 1 and 100), created_by uuid not null references auth.users(id), created_at timestamptz not null default now(), unique(workspace_id,word)
);
create table public.audit_logs (
 id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade,
 moderator_id uuid not null references public.profiles(id), action text not null, message_id uuid references public.messages(id),
 affected_user_id uuid references public.profiles(id), reason text not null, created_at timestamptz not null default now()
);
create index messages_channel_created on public.messages(channel_id,created_at desc);
create index reports_workspace_status on public.reports(workspace_id,status,created_at desc);
create index audit_workspace_time on public.audit_logs(workspace_id,created_at desc);
create index warnings_workspace_user on public.warnings(workspace_id,user_id);

create function public.is_member(wid uuid) returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from workspace_members where workspace_id=wid and user_id=auth.uid()) $$;
create function public.is_admin(wid uuid) returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from workspace_members where workspace_id=wid and user_id=auth.uid() and role='admin') $$;
create function public.can_read_channel(cid uuid) returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from channels c where c.id=cid and is_member(c.workspace_id) and (not c.is_private or exists(select 1 from channel_members cm where cm.channel_id=c.id and cm.user_id=auth.uid()))) $$;

alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.workspace_invites enable row level security;
alter table public.channels enable row level security;
alter table public.channel_members enable row level security;
alter table public.messages enable row level security;
alter table public.reports enable row level security;
alter table public.warnings enable row level security;
alter table public.banned_words enable row level security;
alter table public.audit_logs enable row level security;

create policy profiles_read_workspace on public.profiles for select using (id=auth.uid() or exists(select 1 from workspace_members a join workspace_members b using(workspace_id) where a.user_id=auth.uid() and b.user_id=profiles.id));
create policy profiles_self_insert on public.profiles for insert with check(id=auth.uid());
create policy profile_self_update on public.profiles for update using(id=auth.uid()) with check(id=auth.uid());
create policy workspace_read on public.workspaces for select using(public.is_member(id));
create policy workspace_member_read on public.workspace_members for select using(public.is_member(workspace_id));
create policy invite_admin_read on public.workspace_invites for select using(public.is_admin(workspace_id));
create policy channels_member_read on public.channels for select using(public.is_member(workspace_id) and (not is_private or exists(select 1 from channel_members cm where cm.channel_id=id and cm.user_id=auth.uid())));
create policy channel_members_read on public.channel_members for select using(public.can_read_channel(channel_id));
create policy messages_read on public.messages for select using(public.can_read_channel(channel_id) and removed_at is null);
create policy reports_admin_read on public.reports for select using(public.is_admin(workspace_id));
create policy warnings_member_read on public.warnings for select using(public.is_admin(workspace_id) or user_id=auth.uid());
create policy banned_words_admin_read on public.banned_words for select using(public.is_admin(workspace_id));
create policy audit_admin_read on public.audit_logs for select using(public.is_admin(workspace_id));
revoke insert,update,delete on public.workspaces,public.workspace_members,public.workspace_invites,public.channels,public.channel_members,public.messages,public.reports,public.warnings,public.banned_words,public.audit_logs from anon,authenticated;
revoke update,delete on public.audit_logs from public;

create function public.create_workspace(p_name text) returns uuid language plpgsql security definer set search_path=public as $$ declare wid uuid; begin if auth.uid() is null then raise exception 'Sign in required'; end if; insert into workspaces(name,created_by) values(trim(p_name),auth.uid()) returning id into wid; insert into workspace_members(workspace_id,user_id,role) values(wid,auth.uid(),'admin'); insert into channels(workspace_id,name,created_by) values(wid,'general',auth.uid()); return wid; end $$;
create function public.create_channel(p_workspace_id uuid,p_name text,p_private boolean default false) returns uuid language plpgsql security definer set search_path=public as $$ declare cid uuid; begin if not is_admin(p_workspace_id) then raise exception 'Admin access required'; end if; insert into channels(workspace_id,name,is_private,created_by) values(p_workspace_id,trim(p_name),p_private,auth.uid()) returning id into cid; if p_private then insert into channel_members(channel_id,user_id) values(cid,auth.uid()); end if; return cid; end $$;
create function public.create_invite(p_workspace_id uuid,p_email text default null) returns text language plpgsql security definer set search_path=public as $$ declare c text; begin if not is_admin(p_workspace_id) then raise exception 'Admin access required'; end if; insert into workspace_invites(workspace_id,invited_email,created_by) values(p_workspace_id,lower(p_email),auth.uid()) returning code into c; return c; end $$;
create function public.accept_invite(p_code text) returns uuid language plpgsql security definer set search_path=public as $$ declare wid uuid; em text; begin if auth.uid() is null then raise exception 'Sign in required'; end if; select workspace_id,invited_email into wid,em from workspace_invites where code=p_code and accepted_by is null and expires_at>now(); if wid is null then raise exception 'Invite invalid or expired'; end if; if em is not null and lower((select email from auth.users where id=auth.uid()))<>em then raise exception 'Invite belongs to another email'; end if; insert into workspace_members(workspace_id,user_id) values(wid,auth.uid()) on conflict do nothing; update workspace_invites set accepted_by=auth.uid() where code=p_code; return wid; end $$;
create function public.send_message(p_channel_id uuid,p_content text) returns uuid language plpgsql security definer set search_path=public as $$ declare mid uuid; wid uuid; hit boolean; begin if not can_read_channel(p_channel_id) then raise exception 'Channel access denied'; end if; select workspace_id into wid from channels where id=p_channel_id; insert into messages(channel_id,author_id,content) values(p_channel_id,auth.uid(),trim(p_content)) returning id into mid; select exists(select 1 from banned_words b where b.workspace_id=wid and position(lower(b.word) in lower(trim(p_content)))>0) into hit; if hit then insert into reports(workspace_id,message_id,reporter_id,reason,source) values(wid,mid,null,'Banned word detected','automatic'); end if; return mid; end $$;
create function public.create_report(p_message_id uuid,p_reason text,p_source text default 'manual') returns uuid language plpgsql security definer set search_path=public as $$ declare rid uuid; wid uuid; begin select c.workspace_id into wid from messages m join channels c on c.id=m.channel_id where m.id=p_message_id and can_read_channel(c.id) and m.removed_at is null; if wid is null then raise exception 'Message unavailable'; end if; if p_source<>'manual' then raise exception 'Invalid report source'; end if; if p_reason not in ('Harassment','Spam','Confidential Leak','Offensive Language','Other') then raise exception 'Invalid reason'; end if; insert into reports(workspace_id,message_id,reporter_id,reason,source) values(wid,p_message_id,auth.uid(),p_reason,'manual') returning id into rid; return rid; end $$;
create function public.moderate_report(p_report_id uuid,p_action text,p_reason text) returns void language plpgsql security definer set search_path=public as $$ declare r reports%rowtype; mid uuid; uid uuid; wid uuid; begin select * into r from reports where id=p_report_id for update; if not found or not is_admin(r.workspace_id) then raise exception 'Report unavailable'; end if; if r.status='resolved' then raise exception 'Report already resolved'; end if; select m.id,m.author_id into mid,uid from messages m where m.id=r.message_id; if p_action not in ('approve','remove','warn') then raise exception 'Invalid moderation action'; end if; if p_action='remove' then update messages set removed_at=now(),removed_by=auth.uid() where id=mid; end if; if p_action='warn' then insert into warnings(workspace_id,user_id,message_id,report_id,reason,issued_by) values(r.workspace_id,uid,mid,r.id,p_reason,auth.uid()); end if; update reports set status='resolved',resolved_at=now(),resolved_by=auth.uid() where message_id=mid and status='pending'; insert into audit_logs(workspace_id,moderator_id,action,message_id,affected_user_id,reason) values(r.workspace_id,auth.uid(),p_action,mid,uid,p_reason); end $$;
create function public.manage_banned_word(p_workspace_id uuid,p_word text,p_delete boolean default false) returns void language plpgsql security definer set search_path=public as $$ begin if not is_admin(p_workspace_id) then raise exception 'Admin access required'; end if; if p_delete then delete from banned_words where workspace_id=p_workspace_id and lower(word)=lower(trim(p_word)); else insert into banned_words(workspace_id,word,created_by) values(p_workspace_id,lower(trim(p_word)),auth.uid()) on conflict(workspace_id,word) do nothing; end if; end $$;
create function public.remove_member(p_workspace_id uuid,p_user_id uuid) returns void language plpgsql security definer set search_path=public as $$ begin if not is_admin(p_workspace_id) or p_user_id=auth.uid() then raise exception 'Admin access required'; end if; delete from workspace_members where workspace_id=p_workspace_id and user_id=p_user_id; delete from channel_members cm using channels c where cm.channel_id=c.id and c.workspace_id=p_workspace_id and cm.user_id=p_user_id; end $$;

create function public.no_audit_mutation() returns trigger language plpgsql as $$ begin raise exception 'Audit logs are append-only'; end $$;
create trigger audit_immutable before update or delete on public.audit_logs for each row execute function public.no_audit_mutation();
revoke execute on function public.create_workspace(text),public.create_channel(uuid,text,boolean),public.create_invite(uuid,text),public.accept_invite(text),public.send_message(uuid,text),public.create_report(uuid,text,text),public.moderate_report(uuid,text,text),public.manage_banned_word(uuid,text,boolean),public.remove_member(uuid,uuid) from public,anon;
grant execute on function public.create_workspace(text),public.create_channel(uuid,text,boolean),public.create_invite(uuid,text),public.accept_invite(text),public.send_message(uuid,text),public.create_report(uuid,text,text),public.moderate_report(uuid,text,text),public.manage_banned_word(uuid,text,boolean),public.remove_member(uuid,uuid) to authenticated;

-- Add sample banned words after creating a workspace: select manage_banned_word(workspace_id,'sample_bad_word') from workspaces;
