import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Ban,
  CheckCircle2,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { authFetch } from '../utils/authClient';

interface ManagedAccount {
  id: string;
  name: string;
  role: 'owner' | 'family';
  relationship: 'owner' | 'father' | 'brother' | 'family';
  disabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastLoginAt: number | null;
}

interface ActivityLogItem {
  id: number;
  accountId: string | null;
  accountName: string;
  eventType: string;
  detail: string;
  createdAt: number;
}

function formatTime(ms: number | null): string {
  if (!ms) return 'Never';
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return 'Unknown';
  }
}

function roleLabel(acc: ManagedAccount): string {
  if (acc.role === 'owner') return 'Owner';
  if (acc.relationship === 'father') return 'Family · Father';
  if (acc.relationship === 'brother') return 'Family · Brother';
  return 'Family';
}

export function FamilyAccountsPanel() {
  const [accounts, setAccounts] = useState<ManagedAccount[]>([]);
  const [expectedCount, setExpectedCount] = useState<number>(0);
  const [logs, setLogs] = useState<ActivityLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRel, setNewRel] = useState<'father' | 'brother' | 'family'>('family');
  const [newPassword, setNewPassword] = useState('');
  const [newConfirm, setNewConfirm] = useState('');

  // Per-account action states
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [resetId, setResetId] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [accResp, actResp] = await Promise.all([
        authFetch('/api/admin/accounts'),
        authFetch('/api/admin/activity'),
      ]);
      const accData = await accResp.json().catch(() => ({}));
      const actData = await actResp.json().catch(() => ({}));

      if (!accResp.ok) {
        setError(accData.error || 'Could not load registered accounts.');
        return;
      }
      setAccounts(Array.isArray(accData.accounts) ? accData.accounts : []);
      setExpectedCount(Number(accData.expectedFamilyCount) || 0);
      setLogs(Array.isArray(actData.logs) ? actData.logs : []);
    } catch {
      setError('Network error while loading account data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) {
      setError('Account name is required.');
      return;
    }
    if (newPassword.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (newPassword !== newConfirm) {
      setError('Password confirmation does not match.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await authFetch('/api/admin/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName.trim(),
          relationship: newRel,
          password: newPassword,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data.error || 'Failed to add family account.');
        return;
      }
      setNotice(`Added family account "${data.account?.name ?? newName.trim()}".`);
      setNewName('');
      setNewPassword('');
      setNewConfirm('');
      setNewRel('family');
      setShowAddForm(false);
      await loadData();
    } finally {
      setBusy(false);
    }
  };

  const handleRename = async (id: string) => {
    if (!editName.trim()) {
      setError('Account name cannot be empty.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await authFetch(`/api/admin/accounts/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: editName.trim() }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data.error || 'Failed to update account name.');
        return;
      }
      setNotice(`Updated account name to "${data.account?.name ?? editName.trim()}".`);
      setEditingId(null);
      setEditName('');
      await loadData();
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async (id: string, name: string) => {
    if (resetPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await authFetch(`/api/admin/accounts/${encodeURIComponent(id)}/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: resetPassword }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data.error || 'Failed to reset password.');
        return;
      }
      setResetPassword('');
      setResetId(null);
      setNotice(`Password reset for "${name}". Active sessions for that account have been revoked.`);
      await loadData();
    } finally {
      setBusy(false);
    }
  };

  const handleToggleDisabled = async (acc: ManagedAccount) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await authFetch(`/api/admin/accounts/${encodeURIComponent(acc.id)}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ disabled: !acc.disabled }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data.error || 'Failed to update account status.');
        return;
      }
      setNotice(
        !acc.disabled
          ? `Disabled "${acc.name}" and revoked active sessions.`
          : `Reactivated "${acc.name}".`
      );
      await loadData();
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (acc: ManagedAccount) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await authFetch(`/api/admin/accounts/${encodeURIComponent(acc.id)}`, {
        method: 'DELETE',
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data.error || 'Failed to remove account.');
        return;
      }
      setConfirmDeleteId(null);
      setNotice(`Removed family account "${acc.name}".`);
      await loadData();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="cyber-card-border-subtle space-y-5 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2b1215] pb-3">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-[#ff2e3d]" aria-hidden="true" />
          <div>
            <h3 className="font-display text-base font-semibold text-white">
              Owner Security &amp; Family Accounts
            </h3>
            <p className="text-[11px] text-[#9ca3af]">
              {accounts.length} registered account{accounts.length === 1 ? '' : 's'}
              {expectedCount > 0 ? ` · Setup family count: ${expectedCount}` : ''}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData()}
            className="cyber-btn-sm inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-[#d1d5db]"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => {
              setShowAddForm((v) => !v);
              setError(null);
            }}
            className="cyber-btn-sm inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-white"
          >
            {showAddForm ? <X className="h-3.5 w-3.5" /> : <UserPlus className="h-3.5 w-3.5 text-[#ff2e3d]" />}
            {showAddForm ? 'Cancel' : 'Add Account'}
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="border border-[#991b1b] bg-[#21090d] px-3 py-2 text-xs text-[#fca5a5]">
          {error}
        </div>
      )}

      {notice && (
        <div role="status" className="flex items-center gap-2 border border-[#166534] bg-[#052e16]/70 px-3 py-2 text-xs text-[#bbf7d0]">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-[#4ade80]" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {/* Add Family Account Form */}
      {showAddForm && (
        <form onSubmit={handleAdd} autoComplete="off" className="space-y-3 border border-[#4a1218] bg-[#0a0608] p-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
            <Plus className="h-3.5 w-3.5 text-[#ff2e3d]" aria-hidden="true" />
            <span>Add Family Account</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              type="text"
              placeholder="Account name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="border border-[#4b1820] bg-[#050507] px-3 py-2 text-xs text-white placeholder-[#6b7280] focus:border-[#ff2e3d] focus:outline-none"
            />
            <select
              value={newRel}
              onChange={(e) => setNewRel(e.target.value as 'father' | 'brother' | 'family')}
              className="border border-[#4b1820] bg-[#050507] px-3 py-2 text-xs text-white focus:border-[#ff2e3d] focus:outline-none"
            >
              <option value="family">Family Member</option>
              <option value="father">Father</option>
              <option value="brother">Brother</option>
            </select>
            <input
              type="password"
              autoComplete="new-password"
              placeholder="Private password (min 8 chars)"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="border border-[#4b1820] bg-[#050507] px-3 py-2 font-mono text-xs text-white placeholder-[#6b7280] focus:border-[#ff2e3d] focus:outline-none"
            />
            <input
              type="password"
              autoComplete="new-password"
              placeholder="Confirm private password"
              value={newConfirm}
              onChange={(e) => setNewConfirm(e.target.value)}
              className="border border-[#4b1820] bg-[#050507] px-3 py-2 font-mono text-xs text-white placeholder-[#6b7280] focus:border-[#ff2e3d] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="cyber-btn px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
          >
            {busy ? 'Creating...' : 'Create Family Account'}
          </button>
        </form>
      )}

      {/* Registered Accounts List */}
      <div className="divide-y divide-[#221114] border border-[#2b1215] bg-[#060609]">
        {loading && accounts.length === 0 ? (
          <div className="px-4 py-5 text-center text-xs text-[#9ca3af]">Loading accounts...</div>
        ) : accounts.length === 0 ? (
          <div className="px-4 py-5 text-center text-xs text-[#9ca3af]">
            No database accounts registered (environment hash override may be active).
          </div>
        ) : (
          accounts.map((acc) => (
            <div key={acc.id} className="space-y-3 p-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-white">{acc.name}</span>
                    <span
                      className={`border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                        acc.role === 'owner'
                          ? 'border-[#e11d2e]/70 bg-[#2b090e] text-[#fca5a5]'
                          : 'border-[#374151] bg-[#111827] text-[#d1d5db]'
                      }`}
                    >
                      {roleLabel(acc)}
                    </span>
                    <span
                      className={`text-[10px] font-semibold ${
                        acc.disabled ? 'text-[#f87171]' : 'text-[#4ade80]'
                      }`}
                    >
                      {acc.disabled ? 'Disabled' : 'Active'}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-[#6b7280]">
                    Last login: <span className="text-[#9ca3af]">{formatTime(acc.lastLoginAt)}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(editingId === acc.id ? null : acc.id);
                      setEditName(acc.name);
                      setResetId(null);
                      setConfirmDeleteId(null);
                    }}
                    className="inline-flex items-center gap-1 border border-[#3a1216] bg-[#120709] px-2 py-1 text-[11px] text-[#d1d5db] hover:border-[#ff2e3d] hover:text-white"
                  >
                    <Pencil className="h-3 w-3" aria-hidden="true" />
                    Rename
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setResetId(resetId === acc.id ? null : acc.id);
                      setResetPassword('');
                      setEditingId(null);
                      setConfirmDeleteId(null);
                    }}
                    className="inline-flex items-center gap-1 border border-[#3a1216] bg-[#120709] px-2 py-1 text-[11px] text-[#d1d5db] hover:border-[#ff2e3d] hover:text-white"
                  >
                    <KeyRound className="h-3 w-3" aria-hidden="true" />
                    Reset Password
                  </button>
                  {acc.role !== 'owner' && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleDisabled(acc)}
                        className="inline-flex items-center gap-1 border border-[#3a1216] bg-[#120709] px-2 py-1 text-[11px] text-[#d1d5db] hover:border-[#ff2e3d] hover:text-white disabled:opacity-50"
                      >
                        <Ban className="h-3 w-3" aria-hidden="true" />
                        {acc.disabled ? 'Reactivate' : 'Disable'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(confirmDeleteId === acc.id ? null : acc.id)}
                        className="inline-flex items-center gap-1 border border-[#6e151d] bg-[#1a080b] px-2 py-1 text-[11px] text-[#fca5a5] hover:border-[#ff2e3d] hover:text-white"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                        Remove
                      </button>
                    </>
                  )}
                </div>
              </div>

              {editingId === acc.id && (
                <div className="flex flex-wrap items-center gap-2 border-t border-[#1e1012] pt-2.5">
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="New account name"
                    className="border border-[#4b1820] bg-[#050507] px-2.5 py-1.5 text-xs text-white focus:border-[#ff2e3d] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRename(acc.id)}
                    className="bg-[#e11d2e] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#b91c1c] disabled:opacity-50"
                  >
                    Save Name
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    className="border border-[#3a1216] px-2.5 py-1.5 text-[11px] text-[#d1d5db]"
                  >
                    Cancel
                  </button>
                </div>
              )}

              {resetId === acc.id && (
                <div className="flex flex-wrap items-center gap-2 border-t border-[#1e1012] pt-2.5">
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={resetPassword}
                    onChange={(e) => setResetPassword(e.target.value)}
                    placeholder="New password (min 8 chars)"
                    className="border border-[#4b1820] bg-[#050507] px-2.5 py-1.5 font-mono text-xs text-white focus:border-[#ff2e3d] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResetPassword(acc.id, acc.name)}
                    className="bg-[#e11d2e] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#b91c1c] disabled:opacity-50"
                  >
                    Update Password
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setResetId(null);
                      setResetPassword('');
                    }}
                    className="border border-[#3a1216] px-2.5 py-1.5 text-[11px] text-[#d1d5db]"
                  >
                    Cancel
                  </button>
                </div>
              )}

              {confirmDeleteId === acc.id && (
                <div className="flex flex-wrap items-center justify-between gap-2 border border-[#7f1d1d] bg-[#1a070a] px-3 py-2">
                  <span className="text-[11px] text-[#fecaca]">
                    Permanently remove &ldquo;{acc.name}&rdquo; and revoke their sessions?
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDelete(acc)}
                      className="bg-[#dc2626] px-3 py-1 text-[11px] font-semibold text-white hover:bg-[#b91c1c] disabled:opacity-50"
                    >
                      Confirm Remove
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="border border-[#4a1218] px-2.5 py-1 text-[11px] text-[#d1d5db]"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Recent Account & Security Activity */}
      <div className="space-y-2 border-t border-[#2b1215] pt-4">
        <div className="flex items-center gap-2 text-xs font-semibold text-white">
          <Activity className="h-3.5 w-3.5 text-[#ff2e3d]" aria-hidden="true" />
          <span>Recent Security &amp; Login Activity</span>
        </div>
        <div className="max-h-56 divide-y divide-[#1a1012] overflow-y-auto border border-[#2b1215] bg-[#050507]">
          {logs.length === 0 ? (
            <div className="px-3 py-3 text-[11px] text-[#6b7280]">No activity recorded yet.</div>
          ) : (
            logs.slice(0, 30).map((entry) => (
              <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11px]">
                <div className="min-w-0">
                  <span className="font-semibold text-[#e5e7eb]">{entry.accountName}</span>
                  <span className="mx-1.5 text-[#4b5563]">·</span>
                  <span className="text-[#9ca3af]">{entry.detail}</span>
                </div>
                <span className="shrink-0 font-mono text-[10px] text-[#6b7280] tabular-nums">
                  {formatTime(entry.createdAt)}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      <p className="flex items-center gap-1.5 text-[11px] text-[#6b7280]">
        <Shield className="h-3.5 w-3.5 shrink-0 text-[#9ca3af]" aria-hidden="true" />
        Passwords and hashes are never returned to the browser or stored in activity logs.
      </p>
    </section>
  );
}
