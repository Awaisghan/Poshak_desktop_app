import { useCallback, useEffect, useState } from 'react';
import { Eye, EyeOff, KeyRound, Save } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import type { AppSettingItem } from '../../types/ipc';

interface SettingsViewProps {
  onPasswordChanged: () => void;
}

const CATEGORY_TITLES: Record<string, string> = {
  shop: 'Shop Profile',
  pos: 'POS & Receipts',
  backup: 'Backups & Safety',
};

export function SettingsView({ onPasswordChanged }: SettingsViewProps) {
  const [settings, setSettings] = useState<AppSettingItem[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const fetchSettings = useCallback(async () => {
    if (!window.poshak?.settings) {
      return { items: [] as AppSettingItem[], error: 'Settings IPC bridge is unavailable.' };
    }
    const res = await window.poshak.settings.list();
    if (!res.ok) {
      return { items: [] as AppSettingItem[], error: res.error.message };
    }
    return { items: res.data, error: null };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchSettings()
      .then((res) => {
        if (cancelled) return;
        setSettings(res.items);
        const initialDrafts: Record<string, string> = {};
        for (const item of res.items) {
          initialDrafts[item.key] = item.value;
        }
        setDrafts(initialDrafts);
        setError(res.error);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load settings.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchSettings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.settings) return;

    const changed = settings
      .filter((s) => (drafts[s.key] ?? s.value) !== s.value)
      .map((s) => ({ key: s.key, value: drafts[s.key] ?? s.value }));

    if (changed.length === 0) {
      setStatusMessage('No changes to save.');
      return;
    }

    setSaving(true);
    setError(null);
    setStatusMessage(null);

    try {
      const res = await window.poshak.settings.update(changed);
      if (!res.ok) {
        setError(res.error.message);
        return;
      }

      const refreshed = await fetchSettings();
      setSettings(refreshed.items);
      const nextDrafts: Record<string, string> = {};
      for (const item of refreshed.items) {
        nextDrafts[item.key] = item.value;
      }
      setDrafts(nextDrafts);
      setStatusMessage(`Saved ${res.data.updatedKeys.length} setting(s) and recorded audit log.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.auth) return;

    setChangingPassword(true);
    setPasswordError(null);

    try {
      const res = await window.poshak.auth.changePassword({
        currentPassword,
        newPassword,
        confirmPassword,
      });
      if (!res.ok) {
        setPasswordError(res.error.message);
        return;
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onPasswordChanged();
    } catch (err) {
      setPasswordError(err instanceof Error ? err.message : 'Failed to change password.');
    } finally {
      setChangingPassword(false);
    }
  };

  if (loading) {
    return (
      <Card title="Application Settings">
        <p style={{ margin: 0, color: 'var(--text-muted)' }}>Loading settings...</p>
      </Card>
    );
  }

  const categories = Array.from(new Set(settings.map((s) => s.category)));

  return (
    <form onSubmit={(e) => void handleSave(e)} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title="Application Settings"
        subtitle="Validated against the settings registry. Every change is recorded in Audit Logs."
        actions={
          <button type="submit" className="btn btn-primary" disabled={saving}>
            <Save size={14} />
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        }
      >
        {error && <Badge variant="danger">{error}</Badge>}
        {statusMessage && <Badge variant="success">{statusMessage}</Badge>}
      </Card>

      {categories.map((category) => (
        <Card key={category} title={CATEGORY_TITLES[category] ?? category}>
          <table className="kv-table">
            <tbody>
              {settings
                .filter((s) => s.category === category)
                .map((setting) => {
                  const val = drafts[setting.key] ?? setting.value;
                  return (
                    <tr key={setting.key}>
                      <th style={{ width: 240 }}>
                        <div>{setting.label}</div>
                        {setting.description && (
                          <div style={{ fontSize: 12, fontWeight: 400, color: 'var(--text-muted)' }}>
                            {setting.description}
                          </div>
                        )}
                      </th>
                      <td>
                        {setting.valueType === 'boolean' ? (
                          <select
                            value={val}
                            onChange={(e) =>
                              setDrafts((prev) => ({ ...prev, [setting.key]: e.target.value }))
                            }
                            style={{
                              padding: '6px 10px',
                              borderRadius: 6,
                              border: '1px solid var(--border-strong)',
                              background: 'var(--bg-surface)',
                              fontFamily: 'inherit',
                            }}
                          >
                            <option value="false">Disabled</option>
                            <option value="true">Enabled</option>
                          </select>
                        ) : (
                          <input
                            type={setting.valueType === 'number' ? 'number' : 'text'}
                            value={val}
                            readOnly={setting.key === 'pos.defaultCurrency'}
                            onChange={(e) =>
                              setDrafts((prev) => ({ ...prev, [setting.key]: e.target.value }))
                            }
                            style={{
                              width: '100%',
                              maxWidth: 420,
                              padding: '6px 10px',
                              borderRadius: 6,
                              border: '1px solid var(--border-strong)',
                              background:
                                setting.key === 'pos.defaultCurrency'
                                  ? 'var(--bg-subtle)'
                                  : 'var(--bg-surface)',
                              fontFamily: 'inherit',
                            }}
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </Card>
      ))}

      <Card
        title="Owner Security — Change Password"
        subtitle="Changing your password invalidates the current session and requires a fresh sign-in."
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 420 }}>
          {passwordError && <Badge variant="danger">{passwordError}</Badge>}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ fontWeight: 500 }}>Current Password</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type={showPasswords ? 'text' : 'password'}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                style={{
                  flex: 1,
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  fontFamily: 'inherit',
                }}
              />
              <button
                type="button"
                className="btn"
                onClick={() => setShowPasswords((prev) => !prev)}
                aria-label={showPasswords ? 'Hide passwords' : 'Show passwords'}
              >
                {showPasswords ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ fontWeight: 500 }}>New Password (min 12 chars, max 72 bytes)</span>
            <input
              type={showPasswords ? 'text' : 'password'}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              style={{
                padding: '6px 10px',
                borderRadius: 6,
                border: '1px solid var(--border-strong)',
                fontFamily: 'inherit',
              }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ fontWeight: 500 }}>Confirm New Password</span>
            <input
              type={showPasswords ? 'text' : 'password'}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              style={{
                padding: '6px 10px',
                borderRadius: 6,
                border: '1px solid var(--border-strong)',
                fontFamily: 'inherit',
              }}
            />
          </label>
          <div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={changingPassword}
              onClick={(e) => void handlePasswordChange(e)}
            >
              <KeyRound size={14} />
              {changingPassword ? 'Updating Password...' : 'Update Password'}
            </button>
          </div>
        </div>
      </Card>
    </form>
  );
}
