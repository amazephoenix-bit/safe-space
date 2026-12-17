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
  messages?: Message;
  reporter?: ProfileSummary;
};
type MemberRow = {
  user_id: string;
  role: 'admin' | 'member';
  profiles?: ProfileSummary;
  warningCount: number;
};
type BannedWord = { id: string; word: string };

const initialMessages: Message[] = [];
const initials = (name: string) =>
  name
    .split(' ')
    .map((s) => s[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
const time = (s: string) => new Date(s).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export default function App() {
  const [session, setSession] = useState<any>(null);
  const [profile, setProfile] = useState<any>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [channel, setChannel] = useState<Channel | null>(null);
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [reports, setReports] = useState<Report[]>([]);
  const [audits, setAudits] = useState<any[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [bannedWords, setBannedWords] = useState<BannedWord[]>([]);
  const [tab, setTab] = useState<'chat' | 'moderation' | 'audit' | 'members'>('chat');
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
  const [toast, setToast] = useState('');

  const isAdmin = profile?.role === 'admin';
  const notify = (s: string) => {
    setToast(s);
    window.setTimeout(() => setToast(''), 3000);
  };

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
      setWorkspaces([]);
      setWorkspace(null);
      setChannels([]);
      setChannel(null);
      setMessages([]);
      setReports([]);
      setAudits([]);
      setMembers([]);
      setBannedWords([]);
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
        setProfile((p: any) => ({ ...p, role: wm?.role || 'member' }));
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
    const [{ data: wm }, { data: warns }, { data: words }] = await Promise.all([
      supabase.from('workspace_members').select('user_id,role').eq('workspace_id', workspaceId),
      supabase.from('warnings').select('user_id').eq('workspace_id', workspaceId),
      supabase.from('banned_words').select('id,word').eq('workspace_id', workspaceId).order('word'),
    ]);

    const userIds = (wm || []).map((m: any) => m.user_id);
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
      (wm || []).map((m: any) => ({
        user_id: m.user_id,
        role: m.role,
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
      const { data: mem } = await supabase
        .from('workspace_members')
        .select('role')
        .eq('workspace_id', workspace.id)
        .eq('user_id', session.user.id)
        .maybeSingle();
      if (mem) setProfile((p: any) => ({ ...p, role: mem.role }));

      const { data: cs } = await supabase
        .from('channels')
        .select('id,name,is_private')
        .eq('workspace_id', workspace.id)
        .order('name');
      if (!live) return;
      setChannels(cs || []);
      const first = (cs || [])[0] as Channel | undefined;
      setChannel(first || null);

      if (mem?.role === 'admin' || isAdmin) {
        await loadAdminExtras(workspace.id);
      }
    })();
    return () => {
      live = false;
    };
  }, [workspace?.id, isAdmin, session?.user?.id]);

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
  }, [workspace?.id, channel?.id]);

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
    if (!draft.trim() || !channel) return;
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
    else notify('Report sent to moderators');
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
      notify(kind === 'warn' ? 'Warning issued' : kind === 'remove' ? 'Message removed' : 'Report approved');
      setReports((rs) => rs.map((x) => (x.id === r.id ? { ...x, status: 'resolved' } : x)));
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

  const createChannel = async () => {
    if (!modalValue.trim() || !workspace) return;
    const { error } = await supabase.rpc('create_channel', {
      p_workspace_id: workspace.id,
      p_name: modalValue.trim(),
      p_private: false,
    });
    if (error) setError(error.message);
    else {
      const { data: cs } = await supabase
        .from('channels')
        .select('id,name,is_private')
        .eq('workspace_id', workspace.id)
        .order('name');
      setChannels(cs || []);
      setModal('');
      setModalValue('');
      notify('Channel created');
    }
  };

  const createPrivateChannel = async () => {
    if (!modalValue.trim() || !workspace) return;
    const { data, error } = await supabase.rpc('create_channel', {
      p_workspace_id: workspace.id,
      p_name: modalValue.trim(),
      p_private: true,
    });
    if (error) {
      setError(error.message);
      return;
    }
    const { data: cs } = await supabase
      .from('channels')
      .select('id,name,is_private')
      .eq('workspace_id', workspace.id)
      .order('name');
    setChannels(cs || []);
    setChannel((cs || []).find((c: any) => c.id === data) || null);
    setModal('');
    setModalValue('');
    notify('Private channel created');
  };

  const managePrivateMembers = async () => {
    if (!channel?.is_private) return;
    const memberEmail = window.prompt(
      'Enter the workspace member email to add or remove from this private channel.'
    );
    if (!memberEmail) return;
    const { data: person } = await supabase
      .from('profiles')
      .select('id')
      .eq('email', memberEmail.trim())
      .maybeSingle();
    if (!person) {
      setError('Member not found');
      return;
    }
    const add = window.confirm('Press OK to grant access. Press Cancel to remove access.');
    const { error } = await supabase.rpc('set_private_channel_member', {
      p_channel_id: channel.id,
      p_user_id: person.id,
      p_can_access: add,
    });
    if (error) {
      setError(
        error.message.includes('Could not find the function')
          ? 'Private channel member management is not enabled in the current database schema.'
          : error.message
      );
    } else {
      notify(add ? 'Private channel access granted' : 'Private channel access removed');
    }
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
    const { data, error } = await supabase.rpc('create_invite', {
      p_workspace_id: workspace.id,
      p_email: modalValue.trim(),
    });
    if (error) setError(error.message);
    else {
      await navigator.clipboard.writeText(location.origin + '/?invite=' + data);
      notify('Invite link copied');
      setModal('');
      setModalValue('');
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

  const filteredReports = useMemo(
    () => reports.filter((r) => (tab === 'moderation' ? r.status === 'pending' : true)),
    [reports, tab]
  );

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
          : 'Audit log';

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
            <button
              title="Create workspace"
              onClick={() => {
                setModal('workspace');
                setModalValue('');
              }}
            >
              <Plus size={15} />
            </button>
          </div>
          <button
            className={'nav-item ' + (tab === 'chat' ? 'active' : '')}
            onClick={() => setTab('chat')}
          >
            <Hash size={16} />
            Channels
          </button>
          {isAdmin && (
            <button
              className="nav-item"
              onClick={() => {
                setModal('invite');
                setModalValue('');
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
              Members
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
          {!channels.length && <div className="empty-side">No channels yet</div>}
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
              <small>{isAdmin ? 'Workspace admin' : 'Member'}</small>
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
                    <Hash size={20} />
                    {channel?.name || 'Select a channel'}
                  </h1>
                  <p>Keep your team in the loop. Reports go directly to workspace moderators.</p>
                </div>
                <div className="head-right">
                  <span className="secure-pill">
                    <span /> Protected
                  </span>
                  {isAdmin && channel?.is_private && (
                    <button className="secondary" onClick={managePrivateMembers}>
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
                      ) : (
                        <>
                          This is the beginning of <b>#{channel?.name}</b>. Send a message to start the
                          conversation.
                        </>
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
                        <button className="report-btn" onClick={() => report(m)}>
                          <Flag size={13} /> Report message
                        </button>
                      </div>
                    </article>
                  ))
                )}
              </div>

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
                    <button className="send-btn" disabled={!draft.trim() || busy} title="Send message">
                      <Send size={16} />
                    </button>
                  </div>
                </div>
              </form>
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
                      ? 'Workspace members'
                      : 'Audit log'}
                </h1>
                <p>
                  {tab === 'moderation'
                    ? 'Review reports and keep your community safe.'
                    : tab === 'members'
                      ? 'Manage workspace members and review warning counts.'
                      : 'A read-only record of moderator actions.'}
                </p>
              </div>
              {tab === 'moderation' && (
                <div className="queue-count">
                  <span className="dot-orange" />
                  {reports.filter((r) => r.status === 'pending').length} pending
                </div>
              )}
            </div>

            {tab === 'members' ? (
              <section className="members-panel">
                <div className="queue-head">
                  <b>Workspace members</b>
                  <span>{members.length} members</span>
                </div>
                {members.map((m) => (
                  <div className="member-row" key={m.user_id}>
                    <div className="avatar">
                      {initials(m.profiles?.display_name || m.profiles?.email || 'U')}
                    </div>
                    <div className="member-info">
                      <b>{m.profiles?.display_name || m.profiles?.email || m.user_id}</b>
                      <small>
                        {m.role} · {m.warningCount} {m.warningCount === 1 ? 'warning' : 'warnings'}
                      </small>
                    </div>
                    {m.user_id !== session.user.id && (
                      <button className="remove" onClick={() => removeMember(m.user_id)}>
                        Remove
                      </button>
                    )}
                  </div>
                ))}
              </section>
            ) : tab === 'moderation' ? (
              <>
                <div className="metrics">
                  <div>
                    <span>Pending review</span>
                    <b>{reports.filter((r) => r.status === 'pending').length}</b>
                    <small>Awaiting moderator action</small>
                  </div>
                  <div>
                    <span>Automatically flagged</span>
                    <b>{reports.filter((r) => r.source === 'automatic').length}</b>
                    <small>Detected by safety rules</small>
                  </div>
                  <div>
                    <span>Resolved</span>
                    <b>{reports.filter((r) => r.status === 'resolved').length}</b>
                    <small>Reviewed by your team</small>
                  </div>
                </div>
                <div className="queue-head">
                  <b>Reports</b>
                  <span>Newest first</span>
                </div>
                <div className="report-list">
                  {filteredReports.map((r) => (
                    <div className="report-card" key={r.id}>
                      <div className="report-top">
                        <span className={'status ' + (r.status === 'pending' ? 'pending' : 'resolved')}>
                          {r.status === 'pending' ? 'Needs review' : 'Resolved'}
                        </span>
                        <span className={'source ' + (r.source === 'automatic' ? 'auto' : 'manual')}>
                          {r.source === 'automatic' ? <AlertTriangle size={13} /> : <Flag size={13} />}{' '}
                          {r.source === 'automatic' ? 'Automatic flag' : 'Member report'}
                        </span>
                        <time>{time(r.created_at)}</time>
                      </div>
                      <div className="report-reason">{r.reason}</div>
                      <blockquote>{r.messages?.content || '[Message unavailable]'}</blockquote>
                      <div className="report-meta">
                        <span>
                          By <b>{r.messages?.profiles?.display_name || r.messages?.profiles?.email || 'Member'}</b>
                        </span>
                        <span>
                          {r.source === 'automatic'
                            ? 'Flagged automatically'
                            : `Reported by ${r.reporter?.display_name || r.reporter?.email || 'member'}`}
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
                  ))}
                  {!filteredReports.length && (
                    <div className="queue-empty">
                      <div className="empty-icon">
                        <Shield size={22} />
                      </div>
                      <h3>Queue is clear</h3>
                      <p>New reports will appear here for review.</p>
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
              </>
            ) : (
              <div className="audit-table">
                <div className="audit-row audit-header">
                  <span>MODERATOR</span>
                  <span>ACTION</span>
                  <span>AFFECTED USER</span>
                  <span>REASON</span>
                  <span>TIME</span>
                </div>
                {audits.map((r: any) => (
                  <div className="audit-row" key={r.id}>
                    <span>{r.moderator?.display_name || r.moderator?.email || 'Moderator'}</span>
                    <span>
                      <span className="audit-action">
                        <Check size={13} />
                        {r.action}
                      </span>
                    </span>
                    <span>{r.affected?.display_name || r.affected?.email || 'Member'}</span>
                    <span>{r.reason}</span>
                    <span>{new Date(r.created_at).toLocaleString()}</span>
                  </div>
                ))}
                {!audits.length && (
                  <div className="queue-empty">
                    <h3>No audit activity yet</h3>
                    <p>Moderation actions will be recorded here automatically.</p>
                  </div>
                )}
              </div>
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
            {reports.some((r) => r.status === 'pending') && <i />}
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
                    ? 'Invite a teammate'
                    : 'Manage safety words'}
            </h2>
            <p>
              {modal === 'workspace'
                ? 'A workspace brings your team and conversations together.'
                : modal === 'channel'
                  ? 'Create a public or private channel for your workspace.'
                  : modal === 'invite'
                    ? 'Create a single use invite link for a teammate.'
                    : 'Add words to your case-insensitive detection list, one per line.'}
            </p>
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
                else if (modal === 'channel') createChannel();
                else if (modal === 'invite') invite();
                else saveWords();
              }}
            >
              {modal === 'words' ? (
                <textarea
                  className="word-input"
                  autoFocus
                  value={modalValue}
                  onChange={(e) => setModalValue(e.target.value)}
                  placeholder={'word one\nword two'}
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
              <div className="modal-buttons">
                <button type="button" className="secondary" onClick={() => setModal('')}>
                  Cancel
                </button>
                {modal === 'channel' && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={!modalValue.trim()}
                    onClick={createPrivateChannel}
                  >
                    Create private
                  </button>
                )}
                <button className="primary" disabled={!modalValue.trim()}>
                  {modal === 'invite' ? 'Create invite' : modal === 'words' ? 'Save list' : 'Create'}
                </button>
              </div>
            </form>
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
