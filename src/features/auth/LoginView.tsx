import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Eye, EyeOff, Lock, Mail, ShieldCheck } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';

interface LoginViewProps {
  onSuccess: () => void;
}

export function LoginView({ onSuccess }: LoginViewProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<'hidden' | 'center' | 'settled'>('hidden');
  const emailInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const rafId = window.requestAnimationFrame(() => {
      setStage('center');
    });
    const settleTimer = window.setTimeout(() => {
      setStage('settled');
    }, 1050);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer);
    };
  }, []);

  useEffect(() => {
    if (stage !== 'settled') return;
    const focusTimer = window.setTimeout(() => {
      emailInputRef.current?.focus();
    }, 450);
    return () => window.clearTimeout(focusTimer);
  }, [stage]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.auth) return;

    setSubmitting(true);
    setError(null);

    try {
      const res = await window.poshak.auth.login({ email, password });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setPassword('');
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="poshak-login-stage">
      {/* Bright Sunlit Sky & Soft Clouds Backdrop */}
      <div className="poshak-sky-clouds" aria-hidden="true">
        <svg
          className="poshak-cloud-layer-back"
          viewBox="0 0 1440 420"
          preserveAspectRatio="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <linearGradient id="cloudBackGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.95" />
              <stop offset="65%" stopColor="#F5F7FC" stopOpacity="0.82" />
              <stop offset="100%" stopColor="#F8E2C4" stopOpacity="0.6" />
            </linearGradient>
          </defs>
          <path
            d="M0,290 C80,235 160,215 245,245 C295,180 390,175 460,225 C530,170 645,180 715,245 C790,200 905,210 970,255 C1035,175 1175,155 1265,220 C1330,185 1395,200 1440,235 L1440,420 L0,420 Z"
            fill="url(#cloudBackGrad)"
          />
        </svg>

        <svg
          className="poshak-cloud-layer-front"
          viewBox="0 0 1440 340"
          preserveAspectRatio="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <linearGradient id="cloudFrontGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.96" />
              <stop offset="100%" stopColor="#FFF5E6" stopOpacity="0.9" />
            </linearGradient>
          </defs>
          <path
            d="M0,220 C95,180 185,205 260,240 C340,195 450,205 530,255 C625,210 760,215 845,255 C945,205 1075,195 1165,245 C1245,190 1360,185 1440,230 L1440,340 L0,340 Z"
            fill="url(#cloudFrontGrad)"
          />
        </svg>
      </div>

      <div className="poshak-login-shell">
        {/* Iconic PoShak Golden Hanger + Royal Navy Serif Wordmark + Golden Swoosh */}
        <div
          className={`poshak-brand-hero${
            stage === 'center'
              ? ' poshak-brand-center'
              : stage === 'settled'
                ? ' poshak-brand-settled'
                : ''
          }`}
          aria-label="PoShak"
        >
          <svg
            className="poshak-logo-svg"
            width="164"
            height="66"
            viewBox="0 0 220 88"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="hangerGold" x1="25" y1="8" x2="195" y2="82" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#FFD24C" />
                <stop offset="50%" stopColor="#F0A800" />
                <stop offset="100%" stopColor="#D68600" />
              </linearGradient>
            </defs>
            {/* Golden Hanger Hook */}
            <path
              d="M103 22C103 14.8 108.8 9 116 9C123.2 9 129 14.8 129 21.5C129 27.5 124.2 31.5 117.5 34.2L114 35.8V42"
              stroke="url(#hangerGold)"
              strokeWidth="6.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Stylized Curved Hanger Shoulders */}
            <path
              d="M114 40L32 76C27.5 78 28.5 84 34 82.8C68 74.5 114 70.5 186 83.2C191.5 84.2 192.8 78 188 75.8L114 40Z"
              stroke="url(#hangerGold)"
              strokeWidth="6.5"
              strokeLinejoin="round"
              fill="none"
            />
          </svg>

          <h1 className="poshak-brand-wordmark">PoShak</h1>

          {/* Golden Wave Swoosh */}
          <svg
            width="172"
            height="20"
            viewBox="0 0 190 22"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
            style={{ marginTop: 4 }}
          >
            <defs>
              <linearGradient id="swooshGold" x1="10" y1="12" x2="180" y2="12" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#D98A00" />
                <stop offset="50%" stopColor="#F5B800" />
                <stop offset="100%" stopColor="#E09400" />
              </linearGradient>
            </defs>
            <path
              d="M8 18C52 2 106 3 182 14C132 10 66 11 8 18Z"
              fill="url(#swooshGold)"
            />
          </svg>

          <p className="poshak-brand-tagline">Ready-Made Garments &amp; POS</p>
        </div>

        {/* Frosted-Glass Login Card Revealed Smoothly Underneath */}
        <div
          className={`poshak-login-card-wrap${stage === 'settled' ? ' poshak-login-card-visible' : ''}`}
        >
          <div className="poshak-login-card">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 20,
              }}
            >
              <div>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#0a2b63' }}>
                  Welcome Back
                </h2>
                <p style={{ margin: '2px 0 0', fontSize: 12.5, color: '#475569' }}>
                  Sign in to open your PoShak shop counter
                </p>
              </div>
              <Badge variant="accent">Offline Ready</Badge>
            </div>

            <form
              onSubmit={(e) => void handleSubmit(e)}
              style={{ display: 'flex', flexDirection: 'column', gap: 15 }}
            >
              {error && <Badge variant="danger">{error}</Badge>}

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5 }}>
                <span style={{ fontWeight: 600, color: '#1e293b' }}>Owner Email</span>
                <div className="poshak-field-wrap">
                  <span className="poshak-field-icon">
                    <Mail size={16} />
                  </span>
                  <input
                    ref={emailInputRef}
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="owner@poshak.pk"
                    className="poshak-login-input"
                  />
                </div>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5 }}>
                <span style={{ fontWeight: 600, color: '#1e293b' }}>Password</span>
                <div className="poshak-field-wrap">
                  <span className="poshak-field-icon">
                    <Lock size={16} />
                  </span>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="poshak-login-input has-right-btn"
                  />
                  <button
                    type="button"
                    className="poshak-eye-btn"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </label>

              <button
                type="submit"
                className="btn poshak-login-submit"
                disabled={submitting}
                style={{ marginTop: 4 }}
              >
                {submitting ? 'Signing In...' : 'Sign In to PoShak'}
                {!submitting && <ArrowRight size={16} />}
              </button>
            </form>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                marginTop: 18,
                paddingTop: 13,
                borderTop: '1px solid rgba(10, 43, 99, 0.1)',
                fontSize: 11.5,
                color: '#475569',
              }}
            >
              <ShieldCheck size={14} color="#d68600" />
              <span>100% Local Offline Database · Encrypted Session</span>
            </div>
          </div>

          <div className="login-dev-footer">
            <div>
              <span className="dev-white">Developed by </span>
              <span className="dev-red">Awais Ghani</span>
            </div>
            <div className="login-dev-url">www.codxpy.com</div>
          </div>
        </div>
      </div>
    </div>
  );
}
