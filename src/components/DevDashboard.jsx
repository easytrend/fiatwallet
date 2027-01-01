import { useState } from 'react';

function generateApiKey() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `fw_live_${hex}`;
}

export default function DevDashboard() {
  const [tab, setTab] = useState('keys'); // 'keys' | 'docs' | 'logs'
  const [partnerName, setPartnerName] = useState('Acme Pay');
  const [webhookUrl, setWebhookUrl] = useState('https://api.acmepay.com/webhooks/fiatwallet');
  const [keys, setKeys] = useState([
    {
      id: '1',
      label: 'Production Offramp',
      prefix: 'fw_live_9a4f2c...e81b',
      createdAt: new Date().toLocaleDateString(),
      active: true,
    },
  ]);
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [revealedKey, setRevealedKey] = useState('');
  const [copied, setCopied] = useState(false);

  const handleCreateKey = (e) => {
    e.preventDefault();
    const raw = generateApiKey();
    const prefix = `${raw.slice(0, 14)}...${raw.slice(-4)}`;
    setKeys((prev) => [
      {
        id: String(Date.now()),
        label: newKeyLabel.trim() || 'Offramp Key',
        prefix,
        createdAt: new Date().toLocaleDateString(),
        active: true,
      },
      ...prev,
    ]);
    setRevealedKey(raw);
    setNewKeyLabel('');
    setCopied(false);
  };

  const handleRevoke = (id) => {
    setKeys((prev) => prev.map((k) => (k.id === id ? { ...k, active: false } : k)));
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
              <span style={{ fontSize: '20px', fontWeight: '800', color: 'white' }}>FiatWallet</span>
              <span style={{ background: '#a3e635', color: '#050b14', fontSize: '11px', fontWeight: '800', padding: '2px 8px', borderRadius: '999px' }}>
                DEVELOPERS
              </span>
            </div>
            <div style={{ fontSize: '13px', color: 'rgba(240,246,255,0.6)', marginTop: '4px' }}>
              Partner Offramp API Dashboard · Crypto-to-NGN Payouts
            </div>
          </div>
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
            ← Back to Wallet
          </a>
        </div>

        {/* Navigation Tabs */}
        <div style={{ display: 'flex', gap: '8px', marginBottom: '20px' }}>
          {[
            { id: 'keys', label: 'API Keys' },
            { id: 'docs', label: 'Offramp API Docs' },
            { id: 'logs', label: 'Webhook & Logs' },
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
                        {k.prefix} · Created {k.createdAt}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <span style={{
                        fontSize: '11px',
                        fontWeight: '700',
                        color: k.active ? '#4ade80' : '#f87171',
                      }}>
                        {k.active ? 'Active' : 'Revoked'}
                      </span>
                      {k.active && (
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

        {/* Webhook & Logs Tab */}
        {tab === 'logs' && (
          <div style={cardStyle}>
            <div style={{ fontSize: '15px', fontWeight: '700', marginBottom: '12px' }}>Partner Webhook Settings</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '16px' }}>
              <div>
                <div style={{ fontSize: '12px', color: 'rgba(240,246,255,0.6)', marginBottom: '4px' }}>Partner Name</div>
                <input value={partnerName} onChange={(e) => setPartnerName(e.target.value)} style={inputStyle} />
              </div>
              <div>
                <div style={{ fontSize: '12px', color: 'rgba(240,246,255,0.6)', marginBottom: '4px' }}>Webhook URL</div>
                <input value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} style={inputStyle} />
              </div>
            </div>
            <div style={{ fontSize: '12.5px', color: 'rgba(240,246,255,0.5)' }}>
              Recent partner offramp transactions and webhook deliveries will appear here once live.
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
