import { useState, useEffect } from 'react';

function generateApiKey() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `fw_live_${hex}`;
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function callPartnerApi(payload) {
  const res = await fetch('/api/paj_config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ partner: true, ...payload }),
  });
  return res.json();
}

export default function DevDashboard() {
  const [partner, setPartner] = useState(() => {
    try {
      const saved = localStorage.getItem('fw_dev_partner');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [authMode, setAuthMode] = useState('signup'); // 'signup' | 'signin'
  const [projectName, setProjectName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [verifyPassword, setVerifyPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [otpInput, setOtpInput] = useState('');
  const [otpMsg, setOtpMsg] = useState('');

  const [tab, setTab] = useState('keys'); // 'keys' | 'docs' | 'logs'
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookSaved, setWebhookSaved] = useState(false);
  const [keys, setKeys] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [revealedKey, setRevealedKey] = useState('');
  const [copied, setCopied] = useState(false);

  const loadDashboard = async (partnerId) => {
    if (!partnerId) return;
    try {
      const res = await callPartnerApi({ action: 'dashboard', partnerId });
      if (res.ok) {
        setKeys(Array.isArray(res.keys) ? res.keys : []);
        setTransactions(Array.isArray(res.transactions) ? res.transactions : []);
      }
    } catch {}
  };

  useEffect(() => {
    if (partner?.id) {
      setWebhookUrl(partner.webhook_url || '');
      loadDashboard(partner.id);
    }
  }, [partner?.id]);

  const handleAuth = async (e) => {
    e.preventDefault();
    setAuthError('');
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !password) {
      setAuthError('Email and password are required.');
      return;
    }
    if (authMode === 'signup') {
      if (!projectName.trim()) {
        setAuthError('Project name is required.');
        return;
      }
      if (password.length < 6) {
        setAuthError('Password must be at least 6 characters.');
        return;
      }
      if (password !== verifyPassword) {
        setAuthError('Passwords do not match.');
        return;
      }
    }
    setAuthLoading(true);
    try {
      const passwordHash = await sha256Hex(password);
      const res = await callPartnerApi({
        action: authMode,
        name: projectName.trim(),
        email: cleanEmail,
        passwordHash,
      });
      if (!res.ok || !res.partner?.id) {
        setAuthError(res.message || 'Authentication failed.');
        return;
      }
      const userObj = {
        id: res.partner.id,
        name: res.partner.name,
        email: res.partner.email,
        webhook_url: res.partner.webhook_url || '',
        email_verified: Boolean(res.partner.email_verified),
      };
      try { localStorage.setItem('fw_dev_partner', JSON.stringify(userObj)); } catch {}
      setPartner(userObj);
    } catch {
      setAuthError('Network error. Please try again.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogout = () => {
    try { localStorage.removeItem('fw_dev_partner'); } catch {}
    setPartner(null);
    setPassword('');
    setVerifyPassword('');
    setKeys([]);
    setTransactions([]);
  };

  const handleCreateKey = async (e) => {
    e.preventDefault();
    if (!partner?.id) return;
    const raw = generateApiKey();
    const keyPrefix = `${raw.slice(0, 14)}...${raw.slice(-4)}`;
    const keyHash = await sha256Hex(raw);
    const res = await callPartnerApi({
      action: 'create_key',
      partnerId: partner.id,
      label: newKeyLabel.trim() || 'Offramp Key',
      keyPrefix,
      keyHash,
    });
    if (res.ok && res.key) {
      setKeys((prev) => [res.key, ...prev]);
      setRevealedKey(raw);
      setNewKeyLabel('');
      setCopied(false);
    }
  };

  const handleRevoke = async (keyId) => {
    await callPartnerApi({ action: 'revoke_key', keyId });
    setKeys((prev) => prev.map((k) => (k.id === keyId ? { ...k, is_active: false } : k)));
  };

  const handleSaveWebhook = async () => {
    if (!partner?.id) return;
    await callPartnerApi({ action: 'update_webhook', partnerId: partner.id, webhookUrl });
    setWebhookSaved(true);
    setTimeout(() => setWebhookSaved(false), 2000);
  };

  const copyText = (txt) => {
    navigator.clipboard?.writeText(txt);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const cardStyle = {
    background: 'rgba(17, 30, 56, 0.65)',
    border: '1px solid rgba(255, 255, 255, 0.09)',
    borderRadius: '18px',
    padding: '20px',
  };

  const inputStyle = {
    width: '100%',
    padding: '10px 12px',
    borderRadius: '10px',
    border: '1px solid rgba(255,255,255,0.12)',
    background: 'rgba(255,255,255,0.05)',
    color: 'white',
    fontSize: '13.5px',
    boxSizing: 'border-box',
    outline: 'none',
  };

  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    setOtpMsg('');
    const res = await callPartnerApi({ action: 'verify_email', partnerId: partner.id, code: otpInput });
    if (!res.ok) {
      setOtpMsg(res.message || 'Invalid code');
      return;
    }
    const updated = { ...partner, email_verified: true };
    try { localStorage.setItem('fw_dev_partner', JSON.stringify(updated)); } catch {}
    setPartner(updated);
  };

  const handleResendOtp = async () => {
    setOtpMsg('Sending...');
    await callPartnerApi({ action: 'resend_code', partnerId: partner.id, email: partner.email, name: partner.name });
    setOtpMsg('A new 6-digit code has been sent to your email.');
  };

  if (partner && !partner.email_verified) {
    return (
      <div style={{ minHeight: '100vh', background: '#050b14', color: '#f0f6ff', fontFamily: "'Space Grotesk', sans-serif", display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px 16px' }}>
        <div style={{ ...cardStyle, width: '100%', maxWidth: '400px', padding: '26px 22px' }}>
          <div style={{ fontSize: '18px', fontWeight: '800', marginBottom: '6px' }}>Verify Your Email</div>
          <div style={{ fontSize: '13px', color: 'rgba(240,246,255,0.65)', marginBottom: '16px' }}>
            We sent a 6-digit verification code to <strong>{partner.email}</strong>.
          </div>
          <form onSubmit={handleVerifyOtp} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <input
              type="text"
              required
              maxLength={6}
              placeholder="Enter 6-digit code"
              value={otpInput}
              onChange={(e) => setOtpInput(e.target.value)}
              style={{ ...inputStyle, textAlign: 'center', fontSize: '18px', letterSpacing: '4px', fontWeight: '700' }}
            />
            {otpMsg && <div style={{ fontSize: '12px', color: '#a3e635', textAlign: 'center' }}>{otpMsg}</div>}
            <button type="submit" style={{ width: '100%', padding: '11px', borderRadius: '12px', border: 'none', background: '#a3e635', color: '#050b14', fontWeight: '800', fontSize: '14px', cursor: 'pointer' }}>
              Verify Email
            </button>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '4px' }}>
              <button type="button" onClick={handleResendOtp} style={{ background: 'none', border: 'none', color: '#a3e635', fontSize: '12px', fontWeight: '700', cursor: 'pointer' }}>
                Resend Code
              </button>
              <button type="button" onClick={handleLogout} style={{ background: 'none', border: 'none', color: '#f87171', fontSize: '12px', fontWeight: '700', cursor: 'pointer' }}>
                Log Out
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  if (!partner) {
    return (
      <div style={{
        minHeight: '100vh',
        background: '#050b14',
        color: '#f0f6ff',
        fontFamily: "'Space Grotesk', sans-serif",
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px 16px',
      }}>
        <div style={{ ...cardStyle, width: '100%', maxWidth: '420px', padding: '26px 22px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px' }}>
            <span style={{ fontSize: '20px', fontWeight: '800', color: 'white' }}>FiatWallet</span>
            <span style={{ background: '#a3e635', color: '#050b14', fontSize: '10.5px', fontWeight: '800', padding: '2px 8px', borderRadius: '999px' }}>
              DEVELOPERS
            </span>
          </div>
          <div style={{ fontSize: '13px', color: 'rgba(240,246,255,0.6)', marginBottom: '18px' }}>
            {authMode === 'signup'
              ? 'Create a partner account to manage Offramp API keys and transaction history.'
              : 'Sign in to your partner dashboard.'}
          </div>

          <div style={{ display: 'flex', gap: '8px', marginBottom: '16px' }}>
            {[
              { id: 'signup', label: 'Sign Up' },
              { id: 'signin', label: 'Sign In' },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => { setAuthMode(m.id); setAuthError(''); }}
                style={{
                  flex: 1,
                  padding: '9px',
                  borderRadius: '10px',
                  border: authMode === m.id ? '1px solid #a3e635' : '1px solid rgba(255,255,255,0.1)',
                  background: authMode === m.id ? 'rgba(163,230,53,0.15)' : 'rgba(255,255,255,0.04)',
                  color: authMode === m.id ? '#a3e635' : 'rgba(240,246,255,0.75)',
                  fontWeight: '700',
                  fontSize: '13px',
                  cursor: 'pointer',
                }}
              >
                {m.label}
              </button>
            ))}
          </div>

          <form onSubmit={handleAuth} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {authMode === 'signup' && (
              <div>
                <div style={{ fontSize: '12px', color: 'rgba(240,246,255,0.7)', marginBottom: '4px' }}>Project Name</div>
                <input
                  type="text"
                  required
                  placeholder="e.g. Acme Pay"
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  style={inputStyle}
                />
              </div>
            )}
            <div>
              <div style={{ fontSize: '12px', color: 'rgba(240,246,255,0.7)', marginBottom: '4px' }}>Email</div>
              <input
                type="email"
                required
                placeholder="dev@yourproject.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                style={inputStyle}
              />
            </div>
            <div>
              <div style={{ fontSize: '12px', color: 'rgba(240,246,255,0.7)', marginBottom: '4px' }}>Password</div>
              <input
                type="password"
                required
                placeholder="Minimum 6 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                style={inputStyle}
              />
            </div>
            {authMode === 'signup' && (
              <div>
                <div style={{ fontSize: '12px', color: 'rgba(240,246,255,0.7)', marginBottom: '4px' }}>Verify Password</div>
                <input
                  type="password"
                  required
                  placeholder="Re-enter password"
                  value={verifyPassword}
                  onChange={(e) => setVerifyPassword(e.target.value)}
                  style={inputStyle}
                />
              </div>
            )}

            {authError && (
              <div style={{ fontSize: '12px', color: '#f87171', background: 'rgba(248,113,113,0.1)', padding: '8px 10px', borderRadius: '10px' }}>
                {authError}
              </div>
            )}

            <button
              type="submit"
              disabled={authLoading}
              style={{
                width: '100%',
                padding: '11px',
                borderRadius: '12px',
                border: 'none',
                background: '#a3e635',
                color: '#050b14',
                fontWeight: '800',
                fontSize: '14px',
                cursor: authLoading ? 'not-allowed' : 'pointer',
                marginTop: '4px',
              }}
            >
              {authLoading ? 'Please wait...' : authMode === 'signup' ? 'Create Partner Account' : 'Sign In'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div style={{
      minHeight: '100vh',
      background: '#050b14',
      color: '#f0f6ff',
      fontFamily: "'Space Grotesk', sans-serif",
      padding: '24px 16px',
    }}>
      <div style={{ maxWidth: '860px', margin: '0 auto' }}>
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '24px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ fontSize: '20px', fontWeight: '800', color: 'white' }}>{partner.name}</span>
              <span style={{ background: '#a3e635', color: '#050b14', fontSize: '11px', fontWeight: '800', padding: '2px 8px', borderRadius: '999px' }}>
                DEVELOPERS
              </span>
            </div>
            <div style={{ fontSize: '13px', color: 'rgba(240,246,255,0.6)', marginTop: '4px' }}>
              {partner.email} · Partner Offramp API Dashboard
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <a
              href="/"
              style={{
                padding: '8px 14px',
                borderRadius: '10px',
                border: '1px solid rgba(255,255,255,0.14)',
                color: 'white',
                textDecoration: 'none',
                fontSize: '12.5px',
                fontWeight: '600',
              }}
            >
              ← Wallet
            </a>
            <button
              type="button"
              onClick={handleLogout}
              style={{
                padding: '8px 14px',
                borderRadius: '10px',
                border: '1px solid rgba(248,113,113,0.35)',
                background: 'transparent',
                color: '#f87171',
                fontSize: '12.5px',
                fontWeight: '700',
                cursor: 'pointer',
              }}
            >
              Log Out
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div style={{ display: 'flex', gap: '8px', marginBottom: '20px', flexWrap: 'wrap' }}>
          {[
            { id: 'keys', label: 'API Keys' },
            { id: 'docs', label: 'Offramp API Docs' },
            { id: 'logs', label: 'Transaction History & Webhooks' },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              style={{
                padding: '9px 16px',
                borderRadius: '10px',
                border: tab === t.id ? '1px solid #a3e635' : '1px solid rgba(255,255,255,0.1)',
                background: tab === t.id ? 'rgba(163,230,53,0.15)' : 'rgba(255,255,255,0.04)',
                color: tab === t.id ? '#a3e635' : 'rgba(240,246,255,0.75)',
                fontWeight: '700',
                fontSize: '13px',
                cursor: 'pointer',
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* API Keys Tab */}
        {tab === 'keys' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={cardStyle}>
              <div style={{ fontSize: '15px', fontWeight: '700', marginBottom: '12px' }}>Create New API Key</div>
              <form onSubmit={handleCreateKey} style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <input
                  type="text"
                  placeholder="Key label (e.g. Production Offramp)"
                  value={newKeyLabel}
                  onChange={(e) => setNewKeyLabel(e.target.value)}
                  style={{ ...inputStyle, flex: 1, minWidth: '200px' }}
                />
                <button
                  type="submit"
                  style={{
                    padding: '10px 18px',
                    borderRadius: '10px',
                    border: 'none',
                    background: '#a3e635',
                    color: '#050b14',
                    fontWeight: '800',
                    fontSize: '13px',
                    cursor: 'pointer',
                  }}
                >
                  + Generate Key
                </button>
              </form>

              {revealedKey && (
                <div style={{
                  marginTop: '14px',
                  padding: '12px',
                  borderRadius: '12px',
                  background: 'rgba(163,230,53,0.08)',
                  border: '1px solid rgba(163,230,53,0.35)',
                }}>
                  <div style={{ fontSize: '11.5px', color: '#a3e635', fontWeight: '700', marginBottom: '6px' }}>
                    Copy your secret key now — it won&apos;t be shown again:
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <code style={{ fontSize: '12.5px', wordBreak: 'break-all', color: 'white' }}>{revealedKey}</code>
                    <button
                      type="button"
                      onClick={() => copyText(revealedKey)}
                      style={{
                        padding: '6px 12px',
                        borderRadius: '8px',
                        border: 'none',
                        background: '#a3e635',
                        color: '#050b14',
                        fontWeight: '700',
                        fontSize: '12px',
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      {copied ? 'Copied!' : 'Copy'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div style={cardStyle}>
              <div style={{ fontSize: '15px', fontWeight: '700', marginBottom: '12px' }}>Your API Keys</div>
              {keys.length === 0 ? (
                <div style={{ fontSize: '13px', color: 'rgba(240,246,255,0.5)' }}>
                  No API keys yet. Generate one above to get started.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {keys.map((k) => (
                    <div
                      key={k.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '12px',
                        borderRadius: '12px',
                        background: 'rgba(255,255,255,0.04)',
                        border: '1px solid rgba(255,255,255,0.07)',
                        gap: '10px',
                        flexWrap: 'wrap',
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: '700', fontSize: '13.5px' }}>{k.label}</div>
                        <div style={{ fontSize: '12px', color: 'rgba(240,246,255,0.55)', fontFamily: 'monospace' }}>
                          {k.key_prefix} · Created {k.created_at ? new Date(k.created_at).toLocaleDateString() : ''}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <span style={{
                          fontSize: '11px',
                          fontWeight: '700',
                          color: k.is_active ? '#4ade80' : '#f87171',
                        }}>
                          {k.is_active ? 'Active' : 'Revoked'}
                        </span>
                        {k.is_active && (
                          <button
                            type="button"
                            onClick={() => handleRevoke(k.id)}
                            style={{
                              padding: '5px 10px',
                              borderRadius: '8px',
                              border: '1px solid rgba(248,113,113,0.4)',
                              background: 'transparent',
                              color: '#f87171',
                              fontSize: '11.5px',
                              fontWeight: '700',
                              cursor: 'pointer',
                            }}
                          >
                            Revoke
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Offramp API Docs Tab */}
        {tab === 'docs' && (
          <div style={cardStyle}>
            <div style={{ fontSize: '16px', fontWeight: '800', marginBottom: '6px' }}>POST /api/partner/offramp</div>
            <div style={{ fontSize: '13px', color: 'rgba(240,246,255,0.65)', marginBottom: '14px' }}>
              Initiate a crypto-to-NGN offramp payout and receive a Solana deposit address.
            </div>
            <pre style={{
              background: '#050b14',
              border: '1px solid rgba(255,255,255,0.1)',
              borderRadius: '12px',
              padding: '14px',
              overflowX: 'auto',
              fontSize: '12px',
              lineHeight: 1.5,
              color: '#a3e635',
            }}>{`curl -X POST https://dev.fiatwallet.app/api/partner/offramp \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: fw_live_your_api_key" \\
  -d '{
    "token": "USDC",
    "amount": 50,
    "bank_code": "999992",
    "account_number": "8140321635",
    "account_name": "JOHN DOE",
    "reference": "order_12345"
  }'`}</pre>
          </div>
        )}

        {/* Transaction History & Webhooks Tab */}
        {tab === 'logs' && (
          <div style={cardStyle}>
            <div style={{ fontSize: '15px', fontWeight: '700', marginBottom: '8px' }}>Webhook URL</div>
            <div style={{ display: 'flex', gap: '8px', marginBottom: '20px', flexWrap: 'wrap' }}>
              <input
                placeholder="https://api.yourproject.com/webhooks/fiatwallet"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                style={{ ...inputStyle, flex: 1, minWidth: '220px' }}
              />
              <button
                type="button"
                onClick={handleSaveWebhook}
                style={{
                  padding: '10px 16px',
                  borderRadius: '10px',
                  border: 'none',
                  background: '#a3e635',
                  color: '#050b14',
                  fontWeight: '800',
                  fontSize: '13px',
                  cursor: 'pointer',
                }}
              >
                {webhookSaved ? 'Saved!' : 'Save'}
              </button>
            </div>
            <div style={{ fontSize: '15px', fontWeight: '700', marginBottom: '10px' }}>Partner Transaction History</div>
            {transactions.length === 0 ? (
              <div style={{ fontSize: '12.5px', color: 'rgba(240,246,255,0.5)' }}>
                No offramp transactions yet for {partner.name}. All partner transactions are logged exclusively to partner_transactions.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {transactions.map((tx) => (
                  <div
                    key={tx.id || tx.order_id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '10px 12px',
                      borderRadius: '12px',
                      background: 'rgba(255,255,255,0.04)',
                      border: '1px solid rgba(255,255,255,0.06)',
                      fontSize: '12.5px',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: '700' }}>{tx.account_name || tx.order_id}</div>
                      <div style={{ fontSize: '11px', color: 'rgba(240,246,255,0.5)' }}>
                        {tx.crypto_amount} {tx.token_symbol} · {tx.created_at ? new Date(tx.created_at).toLocaleString() : ''}
                      </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontWeight: '700' }}>₦{Number(tx.fiat_amount || 0).toLocaleString()}</div>
                      <div style={{ fontSize: '11px', fontWeight: '700', color: tx.status === 'completed' ? '#4ade80' : tx.status === 'failed' ? '#f87171' : '#facc15' }}>
                        {tx.status}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
