import { useEffect, useMemo, useState } from 'react';
import {
  Hash,
  Shield,
  Search,
  Plus,
  Send,
  Flag,
  Check,
  X,
  AlertTriangle,
  Users,
  Settings,
  LogOut,
  ChevronDown,
  LockKeyhole,
  CircleHelp,
  LoaderCircle,
  Clock,
} from 'lucide-react';
import { configured, supabase } from './lib';

type Workspace = { id: string; name: string };
type Channel = { id: string; name: string; is_private: boolean };
type ProfileSummary = { display_name: string | null; email: string | null };
type Message = {
  id: string;
  content: string;
  created_at: string;
  author_id: string;
  profiles?: ProfileSummary;
  removed_at: string | null;
};
type Report = {
  id: string;
  reason: string;
  source: string;
  status: string;
  created_at: string;
  due_at?: string | null;
  resolved_at?: string | null;
  resolved_by?: string | null;
  resolved_within_sla?: boolean | null;
  messages?: Message;
  reporter?: ProfileSummary;
};
type MemberRow = {
  user_id: string;
  role: 'admin' | 'member' | 'guest';
  can_send_messages: boolean;
  can_report_messages: boolean;
  profiles?: ProfileSummary;
  warningCount: number;
};
type BannedWord = { id: string; word: string };
type Appeal = {
  id: string;
  message_id: string;
  appellant_id: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  decision_note?: string | null;
  reviewed_at?: string | null;
  created_at: string;
  messages?: { id: string; content: string; created_at: string; channel_id: string };
  appellant?: ProfileSummary;
};
type ReportFilter = 'pending' | 'overdue' | 'completed' | 'all';
type AuditFilter = 'all' | 'moderation' | 'admin' | 'appeals';

const initialMessages: Message[] = [];
const DAY_MS = 24 * 60 * 60 * 1000;

const initials = (name: string) =>
  name
    .split(' ')
    .map((s) => s[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

const time = (s: string) => new Date(s).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const getDueAtMs = (r: Report) =>
  r.due_at ? new Date(r.due_at).getTime() : new Date(r.created_at).getTime() + DAY_MS;

const formatDuration = (ms: number) => {
  const abs = Math.abs(ms);
  const totalMinutes = Math.floor(abs / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${Math.max(1, minutes)}m`;
  return `${hours}h ${minutes}m`;
};

const isReportOverdue = (r: Report, nowMs: number) =>
  r.status === 'pending' && nowMs > getDueAtMs(r);

const wasResolvedWithinSla = (r: Report) => {
  if (typeof r.resolved_within_sla === 'boolean') return r.resolved_within_sla;
  if (!r.resolved_at) return true;
  return new Date(r.resolved_at).getTime() <= getDueAtMs(r);
};

export default function App() {
  const [session, setSession] = useState<any>(null);
  const [profile, setProfile] = useState<any>(null);
  const [myPermissions, setMyPermissions] = useState<{
    role: 'admin' | 'member' | 'guest';
    canSend: boolean;
    canReport: boolean;
  }>({ role: 'member', canSend: true, canReport: true });
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [channel, setChannel] = useState<Channel | null>(null);
  const [channelMemberIds, setChannelMemberIds] = useState<string[]>([]);
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [reports, setReports] = useState<Report[]>([]);
  const [audits, setAudits] = useState<any[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [bannedWords, setBannedWords] = useState<BannedWord[]>([]);
  const [appeals, setAppeals] = useState<Appeal[]>([]);
  const [myRemovedMessages, setMyRemovedMessages] = useState<any[]>([]);
  const [tab, setTab] = useState<'chat' | 'moderation' | 'audit' | 'members' | 'appeals'>('chat');
  const [reportFilter, setReportFilter] = useState<ReportFilter>('pending');
  const [auditFilter, setAuditFilter] = useState<AuditFilter>('all');
  const [appealTargetId, setAppealTargetId] = useState<string>('');
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [draft, setDraft] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [modal, setModal] = useState('');
  const [modalValue, setModalValue] = useState('');
  const [inviteRole, setInviteRole] = useState<'member' | 'guest'>('member');
  const [selectedChannelIds, setSelectedChannelIds] = useState<string[]>([]);
  const [generatedInviteUrl, setGeneratedInviteUrl] = useState('');
  const [newChannelPrivate, setNewChannelPrivate] = useState(false);
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [toast, setToast] = useState('');

  const isAdmin = myPermissions.role === 'admin';
  const isGuest = myPermissions.role === 'guest';

  const notify = (s: string) => {
    setToast(s);
    window.setTimeout(() => setToast(''), 3000);
  };

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!configured) {
      setLoading(false);
      return;
    }
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session) {
      setProfile(null);
      setMyPermissions({ role: 'member', canSend: true, canReport: true });
      setWorkspaces([]);
      setWorkspace(null);
      setChannels([]);
      setChannel(null);
      setChannelMemberIds([]);
      setMessages([]);
      setReports([]);
      setAudits([]);
      setMembers([]);
      setBannedWords([]);
      setAppeals([]);
      setMyRemovedMessages([]);
      setSearchQuery('');
      setTab('chat');
      setLoading(false);
      return;
    }
    let alive = true;
    (async () => {
      setLoading(true);
      const { data: user } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', session.user.id)
        .maybeSingle();
      if (user) {
        setProfile(user);
      } else {
        const name = session.user.user_metadata?.display_name || session.user.email?.split('@')[0];
        const { data } = await supabase
          .from('profiles')
          .upsert({ id: session.user.id, display_name: name, email: session.user.email })
          .select()
          .single();
        if (data) setProfile(data);
      }

      const invite = new URLSearchParams(location.search).get('invite');
      if (invite) {
        const { error: inviteError } = await supabase.rpc('accept_invite', { p_code: invite });
        if (inviteError) setError(inviteError.message);
        else {
          history.replaceState({}, '', location.pathname);
          notify('You joined the workspace');
        }
      }

      const { data: memberRows } = await supabase
        .from('workspace_members')
        .select('workspace_id,role,workspaces(id,name)')
        .eq('user_id', session.user.id);
      if (!alive) return;
      const ws = (memberRows || []).map((m: any) => m.workspaces).filter(Boolean) as Workspace[];
      setWorkspaces(ws);
      if (ws.length) {
        setWorkspace(ws[0]);
        const wm = (memberRows || []).find((m: any) => m.workspace_id === ws[0].id);
        setMyPermissions((prev) => ({ ...prev, role: (wm?.role as any) || 'member' }));
      } else {
        setWorkspace(null);
      }
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [session]);

  const loadAdminExtras = async (workspaceId: string) => {
    const [{ data: wm, error: wmErr }, { data: warns }, { data: words }] = await Promise.all([
      supabase
        .from('workspace_members')
        .select('user_id,role,can_send_messages,can_report_messages')
        .eq('workspace_id', workspaceId),
      supabase.from('warnings').select('user_id').eq('workspace_id', workspaceId),
      supabase.from('banned_words').select('id,word').eq('workspace_id', workspaceId).order('word'),
    ]);

    let memberData = wm;
    if (wmErr) {
      const { data: fallbackWm } = await supabase
        .from('workspace_members')
        .select('user_id,role')
        .eq('workspace_id', workspaceId);
      memberData = (fallbackWm || []).map((m: any) => ({
        ...m,
        can_send_messages: true,
        can_report_messages: true,
      }));
    }

    const userIds = (memberData || []).map((m: any) => m.user_id);
    const profileMap = new Map<string, ProfileSummary>();
    if (userIds.length > 0) {
      const { data: profs } = await supabase
        .from('profiles')
        .select('id,display_name,email')
        .in('id', userIds);
      for (const p of profs || []) {
        profileMap.set(p.id, { display_name: p.display_name, email: p.email });
      }
    }

    const warnCounts = new Map<string, number>();
    for (const w of warns || []) {
      warnCounts.set(w.user_id, (warnCounts.get(w.user_id) || 0) + 1);
    }

    setMembers(
      (memberData || []).map((m: any) => ({
        user_id: m.user_id,
        role: m.role,
        can_send_messages: m.can_send_messages ?? true,
        can_report_messages: m.can_report_messages ?? true,
        profiles: profileMap.get(m.user_id),
        warningCount: warnCounts.get(m.user_id) || 0,
      }))
    );
    setBannedWords((words || []) as BannedWord[]);
  };

  useEffect(() => {
    if (!workspace || !session) return;
    let live = true;
    (async () => {
      const { data: mem, error: memErr } = await supabase
        .from('workspace_members')
        .select('role,can_send_messages,can_report_messages')
        .eq('workspace_id', workspace.id)
        .eq('user_id', session.user.id)
        .maybeSingle();

      let role: 'admin' | 'member' | 'guest' = 'member';
      let canSend = true;
      let canReport = true;

      if (!memErr && mem) {
        role = mem.role;
        canSend = mem.can_send_messages ?? true;
        canReport = mem.can_report_messages ?? true;
      } else {
        const { data: fallbackMem } = await supabase
          .from('workspace_members')
          .select('role')
          .eq('workspace_id', workspace.id)
          .eq('user_id', session.user.id)
          .maybeSingle();
        if (fallbackMem) role = fallbackMem.role;
      }

      if (!live) return;
      setMyPermissions({ role, canSend, canReport });

      const { data: cs } = await supabase
        .from('channels')
        .select('id,name,is_private')
        .eq('workspace_id', workspace.id)
        .order('name');
      if (!live) return;
      setChannels(cs || []);
      const first = (cs || [])[0] as Channel | undefined;
      setChannel(first || null);

      if (role === 'admin') {
        await loadAdminExtras(workspace.id);
      }
    })();
    return () => {
      live = false;
    };
  }, [workspace?.id, session?.user?.id]);

  const loadChannelMembers = async (channelId: string) => {
    const { data } = await supabase
      .from('channel_members')
      .select('user_id')
      .eq('channel_id', channelId);
    setChannelMemberIds((data || []).map((r: any) => r.user_id));
  };

  useEffect(() => {
    if (!workspace || !channel) return;
    let live = true;
    const load = async () => {
      const { data } = await supabase
        .from('messages')
        .select('id,content,created_at,author_id,removed_at,profiles(display_name,email)')
        .eq('channel_id', channel.id)
        .is('removed_at', null)
        .order('created_at');
      if (live) setMessages((data || []) as any);
    };
    load();
    if (isAdmin) loadChannelMembers(channel.id);
    const sub = supabase
      .channel('feed-' + channel.id)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'messages', filter: 'channel_id=eq.' + channel.id },
        load
      )
      .subscribe();
    return () => {
      live = false;
      supabase.removeChannel(sub);
    };
  }, [workspace?.id, channel?.id, isAdmin]);

  useEffect(() => {
    if (!workspace || !session) return;
    const loadUserAppeals = async () => {
      const [{ data: removed }, { data: myOrAllAppeals }] = await Promise.all([
        supabase
          .from('messages')
          .select('id,content,created_at,channel_id,removed_at')
          .eq('author_id', session.user.id)
          .not('removed_at', 'is', null)
          .order('removed_at', { ascending: false }),
        supabase
          .from('appeals')
          .select(
            '*,messages(id,content,created_at,channel_id),appellant:profiles!appeals_appellant_id_fkey(display_name,email)'
          )
          .eq('workspace_id', workspace.id)
          .order('created_at', { ascending: false }),
      ]);
      setMyRemovedMessages(removed || []);
      setAppeals((myOrAllAppeals || []) as any);
    };
    loadUserAppeals();
  }, [workspace?.id, session?.user?.id, tab]);

  useEffect(() => {
    if (!workspace || !isAdmin) return;
    const load = async () => {
      const { data } = await supabase
        .from('reports')
        .select(
          '*,messages(id,content,created_at,author_id,removed_at,profiles(display_name,email)),reporter:profiles!reports_reporter_id_fkey(display_name,email)'
        )
        .eq('workspace_id', workspace.id)
        .order('created_at', { ascending: false });
      setReports((data || []) as any);

      const { data: logs } = await supabase
        .from('audit_logs')
        .select(
          '*,moderator:profiles!audit_logs_moderator_id_fkey(display_name,email),affected:profiles!audit_logs_affected_user_id_fkey(display_name,email),messages(content)'
        )
        .eq('workspace_id', workspace.id)
        .order('created_at', { ascending: false });
      setAudits(logs || []);
    };
    load();
  }, [workspace?.id, isAdmin, tab]);

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim();
    if (!cleanEmail || password.length < 6) {
      setError('Enter a valid email address and a password of at least 6 characters.');
      return;
    }
    setError('');
    setBusy(true);
    if (authMode === 'signin') {
      const { error } = await supabase.auth.signInWithPassword({ email: cleanEmail, password });
      if (error) setError(error.message);
    } else {
      const { data, error } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
        options: { data: { display_name: cleanEmail.split('@')[0] } },
      });
      if (error) setError(error.message);
      else if (!data.session) setError('Check your email to confirm your account.');
    }
    setBusy(false);
  };

  const send = async (e: React.FormEvent | React.KeyboardEvent) => {
    e.preventDefault();
    if (!draft.trim() || !channel || !myPermissions.canSend) return;
    setBusy(true);
    const { error } = await supabase.rpc('send_message', {
      p_channel_id: channel.id,
      p_content: draft.trim(),
    });
    if (error) {
      setError(error.message);
    } else {
      setDraft('');
      notify('Message sent');
    }
    setBusy(false);
  };

  const report = async (m: Message) => {
    if (!myPermissions.canReport) return;
    const reason = window.prompt(
      'Report reason: Harassment, Spam, Confidential Leak, Offensive Language, or Other'
    );
    if (!reason) return;
    const { error } = await supabase.rpc('create_report', {
      p_message_id: m.id,
      p_reason: reason,
      p_source: 'manual',
    });
    if (error) setError(error.message);
    else notify('Report sent to moderators (24h SLA started)');
  };

  const action = async (r: Report, kind: 'approve' | 'remove' | 'warn') => {
    const { error } = await supabase.rpc('moderate_report', {
      p_report_id: r.id,
      p_action: kind,
      p_reason:
        kind === 'approve'
          ? 'Reviewed and approved'
          : kind === 'remove'
            ? 'Removed under community policy'
            : 'Warning issued',
    });
    if (error) setError(error.message);
    else {
      const resolvedAt = new Date().toISOString();
      const withinSla = Date.now() <= getDueAtMs(r);
      notify(kind === 'warn' ? 'Warning issued' : kind === 'remove' ? 'Message removed' : 'Report approved');
      setReports((rs) =>
        rs.map((x) =>
          x.id === r.id
            ? { ...x, status: 'resolved', resolved_at: resolvedAt, resolved_within_sla: withinSla }
            : x
        )
      );
      if (workspace) await loadAdminExtras(workspace.id);
    }
  };

  const createWorkspace = async () => {
    if (!modalValue.trim()) return;
    const { data, error } = await supabase.rpc('create_workspace', { p_name: modalValue.trim() });
    if (error) {
      setError(error.message);
      return;
    }
    const { data: ws } = await supabase.from('workspaces').select('id,name').eq('id', data).single();
    if (ws) {
      setWorkspaces((w) => [...w, ws]);
      setWorkspace(ws);
      notify('Workspace created');
    }
    setModal('');
    setModalValue('');
  };

  const createChannelWithAccess = async () => {
    if (!modalValue.trim() || !workspace) return;
    const { data: newChannelId, error } = await supabase.rpc('create_channel', {
      p_workspace_id: workspace.id,
      p_name: modalValue.trim(),
      p_private: newChannelPrivate,
    });
    if (error) {
      setError(error.message);
      return;
    }
    if (newChannelId && selectedUserIds.length > 0) {
      for (const uid of selectedUserIds) {
        await supabase.rpc('set_channel_member', {
          p_channel_id: newChannelId,
          p_user_id: uid,
          p_can_access: true,
        });
      }
    }
    const { data: cs } = await supabase
      .from('channels')
      .select('id,name,is_private')
      .eq('workspace_id', workspace.id)
      .order('name');
    setChannels(cs || []);
    const created = (cs || []).find((c: any) => c.id === newChannelId);
    if (created) setChannel(created);
    setModal('');
    setModalValue('');
    setSelectedUserIds([]);
    setNewChannelPrivate(false);
    notify(newChannelPrivate ? 'Private channel created' : 'Channel created');
  };

  const toggleChannelAccess = async (userId: string, currentlyHasAccess: boolean) => {
    if (!channel) return;
    const { error } = await supabase.rpc('set_channel_member', {
      p_channel_id: channel.id,
      p_user_id: userId,
      p_can_access: !currentlyHasAccess,
    });
    if (error) {
      if (channel.is_private && error.message.includes('Could not find the function')) {
        const fallback = await supabase.rpc('set_private_channel_member', {
          p_channel_id: channel.id,
          p_user_id: userId,
          p_can_access: !currentlyHasAccess,
        });
        if (fallback.error) {
          setError(fallback.error.message);
          return;
        }
      } else {
        setError(error.message);
        return;
      }
    }
    setChannelMemberIds((prev) =>
      currentlyHasAccess ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
    notify(currentlyHasAccess ? 'Channel access revoked' : 'Channel access granted');
  };

  const updateMemberPermissions = async (
    userId: string,
    role: 'member' | 'guest',
    canSend: boolean,
    canReport: boolean
  ) => {
    if (!workspace) return;
    const { error } = await supabase.rpc('update_member_permissions', {
      p_workspace_id: workspace.id,
      p_user_id: userId,
      p_role: role,
      p_can_send: canSend,
      p_can_report: canReport,
    });
    if (error) {
      setError(
        error.message.includes('Could not find the function')
          ? 'Run supabase/migrations/003_guest_and_sla.sql in Supabase SQL Editor to enable guest permissions.'
          : error.message
      );
      return;
    }
    setMembers((ms) =>
      ms.map((m) =>
        m.user_id === userId
          ? {
              ...m,
              role,
              can_send_messages: role === 'guest' ? canSend : true,
              can_report_messages: role === 'guest' ? canReport : true,
            }
          : m
      )
    );
    notify('Permissions updated');
  };

  const removeMember = async (userId: string) => {
    if (
      !workspace ||
      !window.confirm('Remove this member from the workspace? Their access will be revoked immediately.')
    )
      return;
    const { error } = await supabase.rpc('remove_member', {
      p_workspace_id: workspace.id,
      p_user_id: userId,
    });
    if (error) setError(error.message);
    else {
      setMembers((ms) => ms.filter((m) => m.user_id !== userId));
      notify('Member removed');
    }
  };

  const invite = async () => {
    if (!modalValue.trim() || !workspace) return;
    setError('');

    const direct = await supabase.rpc('add_or_invite_member', {
      p_workspace_id: workspace.id,
      p_email: modalValue.trim(),
      p_role: inviteRole,
      p_channel_ids: inviteRole === 'guest' ? selectedChannelIds : null,
    });

    if (!direct.error && direct.data) {
      if (direct.data.status === 'added') {
        await loadAdminExtras(workspace.id);
        notify(inviteRole === 'guest' ? 'Guest added to workspace' : 'Member added to workspace');
        setModal('');
        setModalValue('');
        setInviteRole('member');
        setSelectedChannelIds([]);
        setGeneratedInviteUrl('');
        return;
      }
      if (direct.data.code) {
        const url = location.origin + '/?invite=' + direct.data.code;
        setGeneratedInviteUrl(url);
        try {
          await navigator.clipboard.writeText(url);
          notify('Invite link copied');
        } catch {
          notify('Invite link created — copy it below');
        }
        return;
      }
    }

    if (direct.error && !direct.error.message.includes('Could not find the function')) {
      setError(direct.error.message);
      return;
    }

    let res = await supabase.rpc('create_invite_with_access', {
      p_workspace_id: workspace.id,
      p_email: modalValue.trim(),
      p_role: inviteRole,
      p_channel_ids: inviteRole === 'guest' ? selectedChannelIds : null,
    });

    if (res.error && res.error.message.includes('Could not find the function')) {
      if (inviteRole === 'guest') {
        setError('Run supabase/migrations/003_guest_and_sla.sql to invite guest accounts.');
        return;
      }
      res = await supabase.rpc('create_invite', {
        p_workspace_id: workspace.id,
        p_email: modalValue.trim(),
      });
    }

    if (res.error) setError(res.error.message);
    else {
      const url = location.origin + '/?invite=' + res.data;
      setGeneratedInviteUrl(url);
      try {
        await navigator.clipboard.writeText(url);
        notify(inviteRole === 'guest' ? 'Guest invite link copied' : 'Invite link copied');
      } catch {
        notify('Invite link created — copy it below');
      }
    }
  };

  const saveWords = async () => {
    if (!workspace) return;
    for (const word of modalValue
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean)) {
      const { error } = await supabase.rpc('manage_banned_word', {
        p_workspace_id: workspace.id,
        p_word: word,
        p_delete: false,
      });
      if (error) {
        setError(error.message);
        return;
      }
    }
    await loadAdminExtras(workspace.id);
    notify('Safety list saved');
    setModal('');
    setModalValue('');
  };

  const deleteWord = async (word: string) => {
    if (!workspace) return;
    const { error } = await supabase.rpc('manage_banned_word', {
      p_workspace_id: workspace.id,
      p_word: word,
      p_delete: true,
    });
    if (error) setError(error.message);
    else {
      setBannedWords((ws) => ws.filter((w) => w.word !== word));
      notify('Word removed');
    }
  };

  const submitAppeal = async () => {
    if (!appealTargetId || modalValue.trim().length < 3) return;
    const { error } = await supabase.rpc('submit_appeal', {
      p_message_id: appealTargetId,
      p_reason: modalValue.trim(),
    });
    if (error) {
      setError(
        error.message.includes('Could not find the function')
          ? 'Run supabase/migrations/004_admin_audit_and_appeals.sql in Supabase SQL Editor to enable appeals.'
          : error.message
      );
      return;
    }
    notify('Appeal submitted for review');
    setModal('');
    setModalValue('');
    setAppealTargetId('');
    setTab('appeals');
  };

  const reviewAppeal = async (appealId: string, decision: 'approved' | 'rejected') => {
    const note = window.prompt(
      decision === 'approved'
        ? 'Optional note for restoring this message:'
        : 'Reason for rejecting this appeal (optional):'
    );
    if (note === null) return;
    const { error } = await supabase.rpc('review_appeal', {
      p_appeal_id: appealId,
      p_decision: decision,
      p_note: note,
    });
    if (error) {
      setError(error.message);
      return;
    }
    setAppeals((as) =>
      as.map((a) =>
        a.id === appealId
          ? { ...a, status: decision, decision_note: note || null, reviewed_at: new Date().toISOString() }
          : a
      )
    );
    notify(decision === 'approved' ? 'Appeal approved — message restored' : 'Appeal rejected');
  };

  const pendingReports = useMemo(() => reports.filter((r) => r.status === 'pending'), [reports]);
  const overdueReports = useMemo(
    () => pendingReports.filter((r) => isReportOverdue(r, nowTick)),
    [pendingReports, nowTick]
  );
  const completedReports = useMemo(() => reports.filter((r) => r.status === 'resolved'), [reports]);
  const withinSlaCompletedCount = useMemo(
    () => completedReports.filter((r) => wasResolvedWithinSla(r)).length,
    [completedReports]
  );

  const filteredReports = useMemo(() => {
    if (reportFilter === 'pending') return pendingReports;
    if (reportFilter === 'overdue') return overdueReports;
    if (reportFilter === 'completed') return completedReports;
    return reports;
  }, [reports, pendingReports, overdueReports, completedReports, reportFilter]);

  const pendingAppeals = useMemo(() => appeals.filter((a) => a.status === 'pending'), [appeals]);

  const filteredAudits = useMemo(() => {
    if (auditFilter === 'all') return audits;
    if (auditFilter === 'moderation')
      return audits.filter((a: any) => ['approve', 'warn', 'remove'].includes(a.action));
    if (auditFilter === 'appeals')
      return audits.filter((a: any) => String(a.action).startsWith('appeal_'));
    return audits.filter(
      (a: any) =>
        !['approve', 'warn', 'remove'].includes(a.action) && !String(a.action).startsWith('appeal_')
    );
  }, [audits, auditFilter]);

  const visibleMessages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return messages;
    return messages.filter(
      (m) =>
        m.content.toLowerCase().includes(q) ||
        (m.profiles?.display_name || '').toLowerCase().includes(q) ||
        (m.profiles?.email || '').toLowerCase().includes(q)
    );
  }, [messages, searchQuery]);

  if (!configured)
    return (
      <div className="setup">
        <div className="brand">
          <div className="brand-mark">
            <Shield size={21} />
          </div>
          <span>SafeSpace</span>
        </div>
        <div className="setup-card">
          <div className="eyebrow">GETTING STARTED</div>
          <h1>Connect your workspace</h1>
          <p>SafeSpace needs a Supabase project to authenticate members and enforce channel access.</p>
          <ol>
            <li>Create a free Supabase project</li>
            <li>
              Copy <b>.env.example</b> to <b>.env.local</b>
            </li>
            <li>Add your project URL and publishable key</li>
            <li>
              Run <b>supabase/migrations/001_safespace.sql</b> in the SQL editor
            </li>
            <li>Restart the dev server and create your account</li>
          </ol>
          <div className="setup-note">
            <LockKeyhole size={16} /> Only the public publishable key belongs in the browser. Never add a
            service role key.
          </div>
          <div className="setup-cmd">
            npm install <span>·</span> npm run dev
          </div>
        </div>
        <div className="setup-footer">Control access. Protect conversations. Ensure accountability.</div>
      </div>
    );

  if (!session)
    return (
      <div className="auth">
        <div className="auth-top">
          <div className="brand">
            <div className="brand-mark">
              <Shield size={21} />
            </div>
            <span>SafeSpace</span>
          </div>
          <div className="secure">
            <LockKeyhole size={14} /> Secure workspace access
          </div>
        </div>
        <div className="auth-card">
          <div className="eyebrow">YOUR TEAM, SAFER</div>
          <h1>{authMode === 'signin' ? 'Welcome back' : 'Create your account'}</h1>
          <p>
            {authMode === 'signin'
              ? 'Sign in to your workspace to continue.'
              : 'Enter your email and a password (at least 6 characters).'}
          </p>
          <form onSubmit={handleAuth}>
            <label>
              Email address
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
              />
            </label>
            <label>
              Password
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
              />
            </label>
            {error && <div className="error">{error}</div>}
            <button className="primary full" disabled={busy}>
              {busy ? <LoaderCircle className="spin" size={17} /> : null}
              {authMode === 'signin' ? 'Sign in' : 'Create account'}
            </button>
          </form>
          <div className="auth-bottom">
            {authMode === 'signin' ? 'New to SafeSpace? ' : 'Already have an account? '}
            <button
              type="button"
              className="text-btn"
              onClick={() => {
                setError('');
                setAuthMode(authMode === 'signin' ? 'signup' : 'signin');
              }}
            >
              {authMode === 'signin' ? 'Create an account' : 'Sign in'}
            </button>
          </div>
          <div className="auth-trust">
            <Shield size={15} /> Your conversations stay protected by workspace access rules.
          </div>
        </div>
        <div className="auth-footer">
          TRUST & GOVERNANCE PLATFORM <span>•</span> BUILT FOR TEAMS
        </div>
      </div>
    );

  if (loading)
    return (
      <div className="loading">
        <LoaderCircle className="spin" />
        Loading workspace…
      </div>
    );

  const crumbTitle =
    tab === 'chat'
      ? `# ${channel?.name || 'channels'}`
      : tab === 'moderation'
        ? 'ModDesk'
        : tab === 'members'
          ? 'Members'
          : tab === 'appeals'
            ? 'Appeals'
            : 'Audit log';

  const hasGuests = members.some((m) => m.role === 'guest');

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand side-brand">
          <div className="brand-mark">
            <Shield size={19} />
          </div>
          <span>SafeSpace</span>
        </div>
        <button
          className="workspace-select"
          onClick={() =>
            workspaces.length > 1 &&
            setWorkspace(workspaces[(workspaces.indexOf(workspace!) + 1) % workspaces.length])
          }
        >
          <span className="workspace-icon">{workspace?.name?.[0]?.toUpperCase() || 'S'}</span>
          <span className="ws-name">{workspace?.name || 'No workspace'}</span>
          <ChevronDown size={15} />
        </button>
        <div className="side-section">
          <div className="section-title">
            WORKSPACE{' '}
            {!isGuest && (
              <button
                title="Create workspace"
                onClick={() => {
                  setModal('workspace');
                  setModalValue('');
                }}
              >
                <Plus size={15} />
              </button>
            )}
          </div>
          <button
            className={'nav-item ' + (tab === 'chat' ? 'active' : '')}
            onClick={() => setTab('chat')}
          >
            <Hash size={16} />
            Channels
          </button>
          <button
            className={'nav-item ' + (tab === 'appeals' ? 'active' : '')}
            onClick={() => setTab('appeals')}
          >
            <Flag size={16} />
            My Appeals
          </button>
          {isAdmin && (
            <button
              className="nav-item"
              onClick={() => {
                setModal('invite');
                setModalValue('');
                setInviteRole('member');
                setSelectedChannelIds([]);
                setGeneratedInviteUrl('');
              }}
            >
              <Users size={16} />
              Invite members
            </button>
          )}
          {isAdmin && (
            <button
              className={'nav-item ' + (tab === 'members' ? 'active' : '')}
              onClick={() => setTab('members')}
            >
              <Users size={16} />
              Members & Guests
            </button>
          )}
          <div className="section-title channel-label">
            CHANNELS{' '}
            {isAdmin && (
              <button
                title="Create channel"
                onClick={() => {
                  setModal('channel');
                  setModalValue('');
                  setNewChannelPrivate(false);
                  setSelectedUserIds([]);
                }}
              >
                <Plus size={15} />
              </button>
            )}
          </div>
          {channels.map((c) => (
            <button
              key={c.id}
              className={'nav-item ' + (channel?.id === c.id && tab === 'chat' ? 'channel-active' : '')}
              onClick={() => {
                setChannel(c);
                setTab('chat');
              }}
            >
              {c.is_private ? <LockKeyhole size={14} /> : <Hash size={15} />}
              <span>{c.name}</span>
            </button>
          ))}
          {!channels.length && (
            <div className="empty-side">
              {isGuest ? 'No channels assigned to you yet' : 'No channels yet'}
            </div>
          )}
        </div>
        <div className="side-spacer" />
        <div className="side-bottom">
          <div className="nav-item muted">
            <CircleHelp size={16} />
            Help center
          </div>
          <div className="user-chip">
            <div className="avatar me">{initials(profile?.display_name || session.user.email)}</div>
            <div className="user-meta">
              <b>{profile?.display_name || session.user.email?.split('@')[0]}</b>
              <small>
                {isAdmin
                  ? 'Workspace admin'
                  : isGuest
                    ? myPermissions.canSend
                      ? 'Guest · Limited'
                      : 'Guest · Read-only'
                    : 'Member'}
              </small>
            </div>
            <button title="Sign out" onClick={() => supabase.auth.signOut()}>
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="crumb">
            <span>{workspace?.name || 'Workspace'}</span>
            <span className="slash">/</span>
            <b>{crumbTitle}</b>
            {isGuest && <span className="guest-pill">Guest access</span>}
          </div>
          <div className="top-actions">
            <div className="search">
              <Search size={15} />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search messages"
              />
            </div>
            <div className="top-avatar">{initials(profile?.display_name || session.user.email)}</div>
          </div>
        </header>

        {error && (
          <div className="error-banner" onClick={() => setError('')}>
            {error}
            <X size={15} />
          </div>
        )}

        {tab === 'chat' ? (
          !workspace ? (
            <div className="no-workspace">
              <div className="empty-icon">
                <Users size={23} />
              </div>
              <h2>Bring your team together</h2>
              <p>Create a workspace to start protected conversations and invite your team.</p>
              <button
                className="primary"
                onClick={() => {
                  setModal('workspace');
                  setModalValue('');
                }}
              >
                <Plus size={15} /> Create workspace
              </button>
            </div>
          ) : (
            <>
              <div className="channel-head">
                <div>
                  <div className="eyebrow">CHANNEL</div>
                  <h1>
                    {channel?.is_private ? <LockKeyhole size={18} /> : <Hash size={20} />}
                    {channel?.name || 'Select a channel'}
                  </h1>
                  <p>Keep your team in the loop. Reports go directly to workspace moderators (24h SLA).</p>
                </div>
                <div className="head-right">
                  <span className="secure-pill">
                    <span /> {channel?.is_private ? 'Private' : 'Protected'}
                  </span>
                  {isAdmin && channel && (channel.is_private || hasGuests) && (
                    <button
                      className="secondary"
                      onClick={() => {
                        loadChannelMembers(channel.id);
                        setModal('access');
                      }}
                    >
                      Manage access
                    </button>
                  )}
                </div>
              </div>

              <div className="feed">
                {visibleMessages.length === 0 ? (
                  <div className="feed-empty">
                    <div className="empty-icon">
                      <Hash size={23} />
                    </div>
                    <h3>{searchQuery.trim() ? 'No matching messages' : 'It starts here'}</h3>
                    <p>
                      {searchQuery.trim() ? (
                        <>No messages matched "{searchQuery.trim()}".</>
                      ) : channel ? (
                        <>
                          This is the beginning of <b>#{channel.name}</b>. Send a message to start the
                          conversation.
                        </>
                      ) : (
                        <>Select an assigned channel from the sidebar.</>
                      )}
                    </p>
                  </div>
                ) : (
                  visibleMessages.map((m, i) => (
                    <article className="message" key={m.id}>
                      <div className={'avatar color-' + (i % 5)}>
                        {initials(m.profiles?.display_name || m.profiles?.email || 'U')}
                      </div>
                      <div className="message-body">
                        <div className="message-meta">
                          <b>{m.profiles?.display_name || m.profiles?.email?.split('@')[0] || 'Member'}</b>
                          <time>{time(m.created_at)}</time>
                        </div>
                        <p>{m.content}</p>
                        {myPermissions.canReport && (
                          <button className="report-btn" onClick={() => report(m)}>
                            <Flag size={13} /> Report message
                          </button>
                        )}
                      </div>
                    </article>
                  ))
                )}
              </div>

              {myPermissions.canSend ? (
                <form className="composer" onSubmit={send}>
                  <div className="composer-box">
                    <textarea
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          send(e);
                        }
                      }}
                      placeholder={`Message #${channel?.name || 'channel'}`}
                      rows={2}
                    />
                    <div className="composer-foot">
                      <span>Messages are checked against workspace safety rules.</span>
                      <button className="send-btn" disabled={!draft.trim() || busy || !channel} title="Send message">
                        <Send size={16} />
                      </button>
                    </div>
                  </div>
                </form>
              ) : (
                <div className="readonly-banner">
                  <LockKeyhole size={15} /> Read-only guest access — you can view messages in this channel.
                </div>
              )}
            </>
          )
        ) : (
          <div className="console">
            <div className="console-title">
              <div>
                <div className="eyebrow">SAFETY OPERATIONS</div>
                <h1>
                  {tab === 'moderation'
                    ? 'Moderation queue'
                    : tab === 'members'
                      ? 'Members & Guest Access'
                      : tab === 'appeals'
                        ? 'Content Removal Appeals'
                        : 'Audit log'}
                </h1>
                <p>
                  {tab === 'moderation'
                    ? 'Every submitted report must be acted upon within 24 hours.'
                    : tab === 'members'
                      ? 'Manage workspace roles, guest permissions, and channel access.'
                      : tab === 'appeals'
                        ? 'Review removed messages and submit or track restoration appeals.'
                        : 'An immutable, SLA-tracked record of moderation and admin actions.'}
                </p>
              </div>
              {tab === 'moderation' && (
                <div className="queue-badges">
                  {overdueReports.length > 0 && (
                    <div className="queue-count overdue-pill">
                      <Clock size={13} />
                      {overdueReports.length} overdue (&gt;24h)
                    </div>
                  )}
                  <div className="queue-count">
                    <span className="dot-orange" />
                    {pendingReports.length} pending
                  </div>
                </div>
              )}
            </div>

            {tab === 'appeals' ? (
              <section className="appeals-panel">
                <div className="queue-head">
                  <b>Your removed messages</b>
                  <span>{myRemovedMessages.length} removed</span>
                </div>
                <div className="report-list">
                  {myRemovedMessages.map((m) => {
                    const existing = appeals.find((a) => a.message_id === m.id);
                    return (
                      <div className="report-card" key={m.id}>
                        <div className="report-top">
                          <span className="status pending">Removed</span>
                          <time>{new Date(m.removed_at).toLocaleString()}</time>
                        </div>
                        <blockquote>{m.content}</blockquote>
                        {existing ? (
                          <div className="report-meta">
                            <span>
                              Appeal status: <b>{existing.status}</b>
                            </span>
                            <span>Your reason: {existing.reason}</span>
                            {existing.decision_note && <span>Note: {existing.decision_note}</span>}
                          </div>
                        ) : (
                          <div className="report-actions">
                            <button
                              className="primary"
                              onClick={() => {
                                setAppealTargetId(m.id);
                                setModal('appeal');
                                setModalValue('');
                              }}
                            >
                              <Flag size={13} /> Appeal removal
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {!myRemovedMessages.length && (
                    <div className="queue-empty">
                      <div className="empty-icon">
                        <Check size={22} />
                      </div>
                      <h3>No removed messages</h3>
                      <p>If a moderator removes one of your messages, you can appeal it here.</p>
                    </div>
                  )}
                </div>

                {appeals.filter((a) => a.appellant_id === session.user.id).length > 0 && (
                  <>
                    <div className="queue-head" style={{ marginTop: 24 }}>
                      <b>Appeal history</b>
                      <span>{appeals.filter((a) => a.appellant_id === session.user.id).length} submitted</span>
                    </div>
                    <div className="report-list">
                      {appeals
                        .filter((a) => a.appellant_id === session.user.id)
                        .map((a) => (
                          <div className="report-card" key={a.id}>
                            <div className="report-top">
                              <span
                                className={
                                  'status ' + (a.status === 'approved' ? 'resolved' : 'pending')
                                }
                              >
                                {a.status}
                              </span>
                              <time>{new Date(a.created_at).toLocaleString()}</time>
                            </div>
                            <div className="report-reason">Reason: {a.reason}</div>
                            {a.messages?.content && <blockquote>{a.messages.content}</blockquote>}
                            {a.decision_note && (
                              <div className="report-meta">
                                <span>Moderator note: {a.decision_note}</span>
                              </div>
                            )}
                          </div>
                        ))}
                    </div>
                  </>
                )}
              </section>
            ) : tab === 'members' ? (
              <section className="members-panel">
                <div className="queue-head">
                  <b>Workspace members & guests</b>
                  <div className="queue-badges">
                    <span>
                      {members.length} total · {members.filter((m) => m.role === 'guest').length} guests
                    </span>
                    <button
                      className="primary"
                      onClick={() => {
                        setModal('invite');
                        setModalValue('');
                        setInviteRole('member');
                        setSelectedChannelIds([]);
                        setGeneratedInviteUrl('');
                      }}
                    >
                      <Plus size={14} /> Add / Invite
                    </button>
                  </div>
                </div>
                {members.map((m) => (
                  <div className="member-row" key={m.user_id}>
                    <div className="avatar">
                      {initials(m.profiles?.display_name || m.profiles?.email || 'U')}
                    </div>
                    <div className="member-info">
                      <div className="member-name-row">
                        <b>{m.profiles?.display_name || m.profiles?.email || m.user_id}</b>
                        <span className={'role-badge ' + m.role}>{m.role}</span>
                      </div>
                      <small>
                        {m.warningCount} {m.warningCount === 1 ? 'warning' : 'warnings'}
                        {m.role === 'guest' &&
                          ` · ${m.can_send_messages ? 'Can send' : 'Read-only'} · ${
                            m.can_report_messages ? 'Can report' : 'No reporting'
                          }`}
                      </small>
                    </div>
                    {m.user_id !== session.user.id && m.role !== 'admin' && (
                      <div className="member-controls">
                        <select
                          aria-label="Member role"
                          value={m.role}
                          onChange={(e) =>
                            updateMemberPermissions(
                              m.user_id,
                              e.target.value as 'member' | 'guest',
                              m.can_send_messages,
                              m.can_report_messages
                            )
                          }
                        >
                          <option value="member">Member</option>
                          <option value="guest">Guest</option>
                        </select>
                        {m.role === 'guest' && (
                          <>
                            <label className="perm-toggle">
                              <input
                                type="checkbox"
                                checked={m.can_send_messages}
                                onChange={(e) =>
                                  updateMemberPermissions(
                                    m.user_id,
                                    'guest',
                                    e.target.checked,
                                    m.can_report_messages
                                  )
                                }
                              />
                              Send
                            </label>
                            <label className="perm-toggle">
                              <input
                                type="checkbox"
                                checked={m.can_report_messages}
                                onChange={(e) =>
                                  updateMemberPermissions(
                                    m.user_id,
                                    'guest',
                                    m.can_send_messages,
                                    e.target.checked
                                  )
                                }
                              />
                              Report
                            </label>
                          </>
                        )}
                        <button className="remove" onClick={() => removeMember(m.user_id)}>
                          Remove
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </section>
            ) : tab === 'moderation' ? (
              <>
                <div className="metrics metrics-4">
                  <div>
                    <span>Pending review</span>
                    <b>{pendingReports.length}</b>
                    <small>Awaiting moderator action</small>
                  </div>
                  <div className={overdueReports.length > 0 ? 'metric-alert' : ''}>
                    <span>Overdue (&gt;24h)</span>
                    <b>{overdueReports.length}</b>
                    <small>Past 24-hour SLA deadline</small>
                  </div>
                  <div>
                    <span>Completed</span>
                    <b>{completedReports.length}</b>
                    <small>{withinSlaCompletedCount} resolved within 24h</small>
                  </div>
                  <div>
                    <span>Auto-flagged</span>
                    <b>{reports.filter((r) => r.source === 'automatic').length}</b>
                    <small>Detected by safety rules</small>
                  </div>
                </div>

                <div className="queue-head">
                  <div className="filter-pills">
                    {(
                      [
                        ['pending', `Pending (${pendingReports.length})`],
                        ['overdue', `Overdue (${overdueReports.length})`],
                        ['completed', `Completed (${completedReports.length})`],
                        ['all', `All (${reports.length})`],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        className={'filter-pill ' + (reportFilter === key ? 'active' : '')}
                        onClick={() => setReportFilter(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <span>24-hour action SLA</span>
                </div>

                <div className="report-list">
                  {filteredReports.map((r) => {
                    const dueMs = getDueAtMs(r);
                    const remainingMs = dueMs - nowTick;
                    const overdue = isReportOverdue(r, nowTick);
                    const withinSla = wasResolvedWithinSla(r);

                    return (
                      <div className={'report-card ' + (overdue ? 'report-overdue' : '')} key={r.id}>
                        <div className="report-top">
                          <span className={'status ' + (r.status === 'pending' ? 'pending' : 'resolved')}>
                            {r.status === 'pending' ? 'Needs review' : 'Completed'}
                          </span>
                          <span className={'source ' + (r.source === 'automatic' ? 'auto' : 'manual')}>
                            {r.source === 'automatic' ? <AlertTriangle size={13} /> : <Flag size={13} />}{' '}
                            {r.source === 'automatic' ? 'Automatic flag' : 'Member report'}
                          </span>
                          {r.status === 'pending' ? (
                            <span className={'sla-badge ' + (overdue ? 'sla-breached' : 'sla-ok')}>
                              <Clock size={12} />
                              {overdue
                                ? `Overdue by ${formatDuration(remainingMs)}`
                                : `Due in ${formatDuration(remainingMs)}`}
                            </span>
                          ) : (
                            <span className={'sla-badge ' + (withinSla ? 'sla-met' : 'sla-breached')}>
                              <Clock size={12} />
                              {withinSla ? 'Resolved within 24h' : 'Resolved overdue'}
                            </span>
                          )}
                          <time>{time(r.created_at)}</time>
                        </div>
                        <div className="report-reason">{r.reason}</div>
                        <blockquote>{r.messages?.content || '[Message unavailable]'}</blockquote>
                        <div className="report-meta">
                          <span>
                            By{' '}
                            <b>
                              {r.messages?.profiles?.display_name ||
                                r.messages?.profiles?.email ||
                                'Member'}
                            </b>
                          </span>
                          <span>
                            {r.source === 'automatic'
                              ? 'Flagged automatically'
                              : `Reported by ${r.reporter?.display_name || r.reporter?.email || 'member'}`}
                          </span>
                          <span>
                            Deadline: {new Date(dueMs).toLocaleString()}
                            {r.resolved_at ? ` · Resolved ${new Date(r.resolved_at).toLocaleString()}` : ''}
                          </span>
                        </div>
                        {r.status === 'pending' && (
                          <div className="report-actions">
                            <button className="approve" onClick={() => action(r, 'approve')}>
                              <Check size={14} />
                              Approve
                            </button>
                            <button className="warn" onClick={() => action(r, 'warn')}>
                              <AlertTriangle size={14} />
                              Warn user
                            </button>
                            <button className="remove" onClick={() => action(r, 'remove')}>
                              <X size={14} />
                              Remove message
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {!filteredReports.length && (
                    <div className="queue-empty">
                      <div className="empty-icon">
                        <Shield size={22} />
                      </div>
                      <h3>No reports in this view</h3>
                      <p>Switch filters or check back when new reports are submitted.</p>
                    </div>
                  )}
                </div>
                <div className="banned">
                  <div>
                    <b>
                      <Shield size={16} /> Safety word list
                    </b>
                    <p>
                      {bannedWords.length
                        ? `${bannedWords.length} active detection ${bannedWords.length === 1 ? 'term' : 'terms'}.`
                        : 'Messages containing these words are automatically sent for review.'}
                    </p>
                  </div>
                  <button
                    className="secondary"
                    onClick={() => {
                      setModal('words');
                      setModalValue('');
                    }}
                  >
                    Manage words
                  </button>
                </div>

                <div className="queue-head" style={{ marginTop: 28 }}>
                  <b>Content removal appeals</b>
                  <span>{pendingAppeals.length} pending review</span>
                </div>
                <div className="report-list">
                  {appeals.map((a) => (
                    <div className="report-card" key={a.id}>
                      <div className="report-top">
                        <span
                          className={'status ' + (a.status === 'pending' ? 'pending' : 'resolved')}
                        >
                          {a.status === 'pending'
                            ? 'Pending appeal'
                            : a.status === 'approved'
                              ? 'Approved & Restored'
                              : 'Rejected'}
                        </span>
                        <time>{new Date(a.created_at).toLocaleString()}</time>
                      </div>
                      <div className="report-reason">Appeal: {a.reason}</div>
                      <blockquote>{a.messages?.content || '[Message unavailable]'}</blockquote>
                      <div className="report-meta">
                        <span>
                          By{' '}
                          <b>{a.appellant?.display_name || a.appellant?.email || 'Member'}</b>
                        </span>
                        {a.decision_note && <span>Decision note: {a.decision_note}</span>}
                      </div>
                      {a.status === 'pending' && (
                        <div className="report-actions">
                          <button
                            className="approve"
                            onClick={() => reviewAppeal(a.id, 'approved')}
                          >
                            <Check size={14} /> Approve & Restore
                          </button>
                          <button
                            className="remove"
                            onClick={() => reviewAppeal(a.id, 'rejected')}
                          >
                            <X size={14} /> Reject appeal
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                  {!appeals.length && (
                    <div className="queue-empty">
                      <h3>No appeals submitted</h3>
                      <p>User appeals for removed messages will appear here.</p>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="queue-head" style={{ marginTop: 22 }}>
                  <div className="filter-pills">
                    {(
                      [
                        ['all', `All (${audits.length})`],
                        ['moderation', 'Moderation'],
                        ['admin', 'Admin actions'],
                        ['appeals', 'Appeals'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        className={'filter-pill ' + (auditFilter === key ? 'active' : '')}
                        onClick={() => setAuditFilter(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <span>Append-only audit trail</span>
                </div>
                <div className="audit-table">
                  <div className="audit-row audit-header audit-row-6">
                    <span>ACTOR</span>
                    <span>ACTION</span>
                    <span>AFFECTED USER</span>
                    <span>DETAILS</span>
                    <span>24H SLA</span>
                    <span>TIME</span>
                  </div>
                  {filteredAudits.map((r: any) => (
                    <div className="audit-row audit-row-6" key={r.id}>
                      <span>{r.moderator?.display_name || r.moderator?.email || 'Admin'}</span>
                      <span>
                        <span className="audit-action">
                          <Check size={13} />
                          {r.action}
                        </span>
                      </span>
                      <span>{r.affected?.display_name || r.affected?.email || '—'}</span>
                      <span>{r.reason}</span>
                      <span>
                        {r.sla_status === 'within_24h' ? (
                          <span className="sla-badge sla-met">Within 24h</span>
                        ) : r.sla_status === 'overdue' ? (
                          <span className="sla-badge sla-breached">Overdue</span>
                        ) : (
                          '—'
                        )}
                      </span>
                      <span>{new Date(r.created_at).toLocaleString()}</span>
                    </div>
                  ))}
                  {!filteredAudits.length && (
                    <div className="queue-empty">
                      <h3>No audit activity in this view</h3>
                      <p>Moderation and administrative actions will appear here automatically.</p>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        <footer className="main-footer">
          <span>
            <span className="live-dot" />
            All systems operational
          </span>
          <span>SafeSpace Trust & Governance</span>
        </footer>
      </main>

      {isAdmin && (
        <nav className="admin-tabs">
          <button
            className={tab === 'moderation' ? 'selected' : ''}
            onClick={() => setTab('moderation')}
          >
            <Shield size={16} /> ModDesk
            {pendingReports.length > 0 && <i />}
          </button>
          <button className={tab === 'audit' ? 'selected' : ''} onClick={() => setTab('audit')}>
            <Settings size={16} /> Audit log
          </button>
        </nav>
      )}

      {modal && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setModal('');
          }}
        >
          <div className="modal">
            <button className="modal-close" onClick={() => setModal('')}>
              <X size={17} />
            </button>
            <div className="eyebrow">WORKSPACE TOOLS</div>
            <h2>
              {modal === 'workspace'
                ? 'Create a workspace'
                : modal === 'channel'
                  ? 'Create a channel'
                  : modal === 'invite'
                    ? 'Invite a teammate or guest'
                    : modal === 'access'
                      ? `Manage #${channel?.name || 'channel'} access`
                      : modal === 'appeal'
                        ? 'Appeal content removal'
                        : 'Manage safety words'}
            </h2>
            <p>
              {modal === 'workspace'
                ? 'A workspace brings your team and conversations together.'
                : modal === 'channel'
                  ? 'Choose whether this channel is open to all members or restricted to selected users.'
                  : modal === 'invite'
                    ? 'Create a single-use invite link with Member or restricted Guest access.'
                    : modal === 'access'
                      ? 'Grant or revoke access for guests and private channel members.'
                      : modal === 'appeal'
                        ? 'Explain why you believe this message was removed in error.'
                        : 'Add words to your case-insensitive detection list, one per line.'}
            </p>

            {modal === 'access' ? (
              <div className="access-list">
                {members
                  .filter((m) => m.role !== 'admin')
                  .map((m) => {
                    const hasAccess = channelMemberIds.includes(m.user_id);
                    const effectiveAccess =
                      m.role === 'guest' ? hasAccess : !channel?.is_private || hasAccess;
                    return (
                      <div className="access-row" key={m.user_id}>
                        <div>
                          <b>{m.profiles?.display_name || m.profiles?.email || m.user_id}</b>
                          <small>
                            {m.role} ·{' '}
                            {effectiveAccess
                              ? 'Has access'
                              : m.role === 'guest'
                                ? 'Restricted'
                                : 'No access'}
                          </small>
                        </div>
                        {m.role === 'guest' || channel?.is_private ? (
                          <button
                            type="button"
                            className={hasAccess ? 'remove' : 'approve'}
                            onClick={() => toggleChannelAccess(m.user_id, hasAccess)}
                          >
                            {hasAccess ? 'Revoke' : 'Grant access'}
                          </button>
                        ) : (
                          <span className="muted-tag">Public access</span>
                        )}
                      </div>
                    );
                  })}
                {members.filter((m) => m.role !== 'admin').length === 0 && (
                  <p className="empty-side">No non-admin members or guests in this workspace yet.</p>
                )}
                <div className="modal-buttons">
                  <button type="button" className="primary" onClick={() => setModal('')}>
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <>
                {modal === 'words' && bannedWords.length > 0 && (
                  <div className="word-chips">
                    {bannedWords.map((w) => (
                      <span className="word-chip" key={w.id}>
                        {w.word}
                        <button type="button" title="Remove word" onClick={() => deleteWord(w.word)}>
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (modal === 'workspace') createWorkspace();
                    else if (modal === 'channel') createChannelWithAccess();
                    else if (modal === 'invite') invite();
                    else if (modal === 'appeal') submitAppeal();
                    else saveWords();
                  }}
                >
                  {modal === 'words' || modal === 'appeal' ? (
                    <textarea
                      className="word-input"
                      autoFocus
                      value={modalValue}
                      onChange={(e) => setModalValue(e.target.value)}
                      placeholder={
                        modal === 'appeal'
                          ? 'Provide context or explain why this message should be restored...'
                          : 'word one\nword two'
                      }
                      rows={5}
                    />
                  ) : (
                    <input
                      autoFocus
                      value={modalValue}
                      onChange={(e) => setModalValue(e.target.value)}
                      placeholder={modal === 'invite' ? 'teammate@company.com' : 'Name'}
                      type={modal === 'invite' ? 'email' : 'text'}
                    />
                  )}

                  {modal === 'invite' && (
                    <div className="modal-extra">
                      <div className="role-picker">
                        <button
                          type="button"
                          className={'role-opt ' + (inviteRole === 'member' ? 'active' : '')}
                          onClick={() => setInviteRole('member')}
                        >
                          <b>Member</b>
                          <small>Full access to public channels</small>
                        </button>
                        <button
                          type="button"
                          className={'role-opt ' + (inviteRole === 'guest' ? 'active' : '')}
                          onClick={() => setInviteRole('guest')}
                        >
                          <b>Guest</b>
                          <small>Restricted to selected channels</small>
                        </button>
                      </div>
                      {inviteRole === 'guest' && channels.length > 0 && (
                        <div className="check-group">
                          <span className="check-label">Allowed channels for this guest:</span>
                          {channels.map((c) => (
                            <label className="check-item" key={c.id}>
                              <input
                                type="checkbox"
                                checked={selectedChannelIds.includes(c.id)}
                                onChange={(e) =>
                                  setSelectedChannelIds((prev) =>
                                    e.target.checked
                                      ? [...prev, c.id]
                                      : prev.filter((id) => id !== c.id)
                                  )
                                }
                              />
                              <span>#{c.name}</span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {modal === 'channel' && (
                    <div className="modal-extra">
                      <div className="role-picker">
                        <button
                          type="button"
                          className={'role-opt ' + (!newChannelPrivate ? 'active' : '')}
                          onClick={() => setNewChannelPrivate(false)}
                        >
                          <b>Public</b>
                          <small>All members (guests only if granted)</small>
                        </button>
                        <button
                          type="button"
                          className={'role-opt ' + (newChannelPrivate ? 'active' : '')}
                          onClick={() => setNewChannelPrivate(true)}
                        >
                          <b>Private / Restricted</b>
                          <small>Only explicitly granted users</small>
                        </button>
                      </div>
                      {members.filter((m) => m.role !== 'admin').length > 0 && (
                        <div className="check-group">
                          <span className="check-label">
                            Grant initial access to members / guests:
                          </span>
                          {members
                            .filter((m) => m.role !== 'admin')
                            .map((m) => (
                              <label className="check-item" key={m.user_id}>
                                <input
                                  type="checkbox"
                                  checked={selectedUserIds.includes(m.user_id)}
                                  onChange={(e) =>
                                    setSelectedUserIds((prev) =>
                                      e.target.checked
                                        ? [...prev, m.user_id]
                                        : prev.filter((id) => id !== m.user_id)
                                    )
                                  }
                                />
                                <span>
                                  {m.profiles?.display_name || m.profiles?.email} ({m.role})
                                </span>
                              </label>
                            ))}
                        </div>
                      )}
                    </div>
                  )}

                  {modal === 'invite' && generatedInviteUrl && (
                    <div className="invite-result">
                      <span className="check-label">Invite link ready — share with your teammate:</span>
                      <div className="invite-link-row">
                        <input readOnly value={generatedInviteUrl} onFocus={(e) => e.currentTarget.select()} />
                        <button
                          type="button"
                          className="secondary"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(generatedInviteUrl);
                              notify('Invite link copied');
                            } catch {
                              notify('Select and copy the link');
                            }
                          }}
                        >
                          Copy
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="modal-buttons">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setModal('');
                        setGeneratedInviteUrl('');
                      }}
                    >
                      {generatedInviteUrl ? 'Done' : 'Cancel'}
                    </button>
                    <button className="primary" disabled={!modalValue.trim()}>
                      {modal === 'invite'
                        ? 'Add / Create invite'
                        : modal === 'words'
                          ? 'Save list'
                          : modal === 'appeal'
                            ? 'Submit appeal'
                            : 'Create'}
                    </button>
                  </div>
                </form>
              </>
            )}
          </div>
        </div>
      )}

      {toast && (
        <div className="toast">
          <Check size={16} />
          {toast}
        </div>
      )}
    </div>
  );
}
