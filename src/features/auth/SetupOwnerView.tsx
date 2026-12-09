import { useState } from 'react';
import { Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';

interface SetupOwnerViewProps {
  onSuccess: () => void;
}

export function SetupOwnerView({ onSuccess }: SetupOwnerViewProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.auth) return;

    setSubmitting(true);
    setError(null);

    try {
      const res = await window.poshak.auth.setupOwner({
        email,
        password,
        confirmPassword,
      });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create owner account.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        background: 'var(--bg-app)',
      }}
    >
      <div style={{ width: '100%', maxWidth: 440 }}>
        <Card
          title="POSHAK — First-Time Owner Setup"
          subtitle="Create the offline shop owner account to secure this desktop terminal."
          actions={<Badge variant="accent">Offline</Badge>}
        >
          <form
            onSubmit={(e) => void handleSubmit(e)}
            style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
          >
            {error && <Badge variant="danger">{error}</Badge>}

            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 13 }}>
              <span style={{ fontWeight: 500 }}>Owner Email</span>
              <input
                type="email"
                required
                autoFocus
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="owner@example.com"
                style={{
                  padding: '8px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  fontFamily: 'inherit',
                }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 13 }}>
              <span style={{ fontWeight: 500 }}>Password</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 12 characters"
                  style={{
                    flex: 1,
                    padding: '8px 10px',
                    borderRadius: 6,
                    border: '1px solid var(--border-strong)',
                    fontFamily: 'inherit',
                  }}
                />
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                At least 12 characters (max 72 bytes), including uppercase, lowercase, and a number
                or symbol.
              </span>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 13 }}>
              <span style={{ fontWeight: 500 }}>Confirm Password</span>
              <input
                type={showPassword ? 'text' : 'password'}
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                style={{
                  padding: '8px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  fontFamily: 'inherit',
                }}
              />
            </label>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={submitting}
              style={{ justifyContent: 'center', marginTop: 4 }}
            >
              <ShieldCheck size={15} />
              {submitting ? 'Creating Account...' : 'Create Owner Account'}
            </button>
          </form>
        </Card>
      </div>
    </div>
  );
}
