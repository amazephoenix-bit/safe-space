-- Additive controls for private channel grants and workspace member administration.
drop policy if exists channel_members_admin_manage on public.channel_members;
create policy channel_members_admin_manage on public.channel_members
 for all using (
   exists(select 1 from public.channels c where c.id=channel_id and public.is_admin(c.workspace_id))
 ) with check (
   exists(select 1 from public.channels c where c.id=channel_id and public.is_admin(c.workspace_id))
 );

create function public.set_private_channel_member(p_channel_id uuid,p_user_id uuid,p_can_access boolean)
returns void language plpgsql security definer set search_path=public as $$
declare wid uuid; private_flag boolean;
begin
 select workspace_id,is_private into wid,private_flag from channels where id=p_channel_id;
 if wid is null or not private_flag or not is_admin(wid) then raise exception 'Admin access required for private channel'; end if;
 if not exists(select 1 from workspace_members where workspace_id=wid and user_id=p_user_id) then raise exception 'User is not a workspace member'; end if;
 if p_can_access then insert into channel_members(channel_id,user_id) values(p_channel_id,p_user_id) on conflict do nothing;
 else delete from channel_members where channel_id=p_channel_id and user_id=p_user_id;
 end if;
end $$;
revoke all on function public.set_private_channel_member(uuid,uuid,boolean) from public,anon;
grant execute on function public.set_private_channel_member(uuid,uuid,boolean) to authenticated;

-- Membership deletion removes channel grants in the same transaction. is_member() and
-- can_read_channel() are checked on every query, so removed users lose access immediately.
create or replace function public.remove_member(p_workspace_id uuid,p_user_id uuid) returns void
language plpgsql security definer set search_path=public as $$
begin
 if not is_admin(p_workspace_id) or p_user_id=auth.uid() then raise exception 'Admin access required'; end if;
 delete from channel_members cm using channels c where cm.channel_id=c.id and c.workspace_id=p_workspace_id and cm.user_id=p_user_id;
 delete from workspace_members where workspace_id=p_workspace_id and user_id=p_user_id;
end $$;
revoke all on function public.remove_member(uuid,uuid) from public,anon;
grant execute on function public.remove_member(uuid,uuid) to authenticated;
