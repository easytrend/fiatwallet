import { useState, useEffect } from 'react';
import { Transaction, VersionedTransaction } from '@solana/web3.js';

const PRODUCT_CONFIG = {
  Airtime: { code: '100', listType: null, title: 'Buy Airtime' },
  Electricity: { code: '101', listType: 'elect', title: 'Pay Electricity' },
  Data: { code: '102', listType: 'internet', title: 'Buy Data Bundle' },
  Betting: { code: '103', listType: 'bet', title: 'Fund Betting Wallet' },
  'Cable TV': { code: '104', listType: 'cable', title: 'Pay Cable TV' },
  Transport: { code: '105', listType: 'transport', title: 'Transport Ticket' },
};

async function callAirbills(payload) {
  const res = await fetch('/api/paj_config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ airbills: true, ...payload }),
  });
  const json = await res.json();
  if (!res.ok || (json.status && json.status !== '00')) {
    throw new Error(json.message || 'Airbills request failed');
  }
  return json;
}

export default function AirbillsModal({ feature, walletAddress, onClose }) {
  const cfg = PRODUCT_CONFIG[feature];
  const [token, setToken] = useState('USDC');
  const [phone, setPhone] = useState('');
  const [network, setNetwork] = useState({ id: '01', name: 'MTN' });
  const [checkingNet, setCheckingNet] = useState(false);
  const [amount, setAmount] = useState('');
  const [items, setItems] = useState([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [accountRef, setAccountRef] = useState('');
  const [meterValidated, setMeterValidated] = useState(null);
  const [validatingMeter, setValidatingMeter] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    if (!cfg?.listType) return;
    let cancelled = false;
    setLoadingItems(true);
    setError('');
    callAirbills({ action: 'list', type: cfg.listType })
      .then((res) => {
        if (cancelled) return;
        const rawData = res.data;
        let list = [];
        if (Array.isArray(rawData)) {
          list = rawData;
        } else if (rawData && typeof rawData === 'object') {
          const nested = Object.values(rawData).find(v => Array.isArray(v));
          if (nested) {
            list = Object.values(rawData).filter(v => Array.isArray(v)).flat();
          } else {
            list = Object.values(rawData).filter(v => v && typeof v === 'object');
          }
        }
        setItems(list);
        if (list.length > 0) {
          const first = list[0];
          setSelectedId(first.prodId || first.electId || '');
          if (first.prodAmount) setAmount(String(first.prodAmount));
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoadingItems(false);
      });
    return () => { cancelled = true; };
  }, [cfg?.listType]);

  useEffect(() => {
    if ((feature !== 'Airtime' && feature !== 'Data') || phone.trim().length < 11) return;
    let cancelled = false;
    setCheckingNet(true);
    callAirbills({ action: 'network-checker', phone: phone.trim() })
      .then((res) => {
        if (!cancelled && res.data?.network_id && !res.data?.error) {
          setNetwork({ id: res.data.network_id, name: res.data.network || 'MTN' });
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setCheckingNet(false);
      });
    return () => { cancelled = true; };
  }, [feature, phone]);

  if (!cfg) return null;

  const handleSelectChange = (val) => {
    setSelectedId(val);
    setMeterValidated(null);
    const found = items.find((i) => (i.prodId || i.electId) === val);
    if (found?.prodAmount) setAmount(String(found.prodAmount));
  };

  const handleValidateMeter = async () => {
    if (!accountRef.trim() || !selectedId) return;
    setValidatingMeter(true);
    setError('');
    setMeterValidated(null);
    try {
      const res = await callAirbills({
        action: 'validate-elect',
        meterNo: accountRef.trim(),
        electId: selectedId,
      });
      setMeterValidated(res.data || { valid: true });
    } catch (err) {
      setError(err.message || 'Meter validation failed');
    } finally {
      setValidatingMeter(false);
    }
  };

  const handlePay = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!walletAddress) {
      setError('Please connect or create a Solana wallet first.');
      return;
    }
    if (feature === 'Electricity' && !meterValidated) {
      setError('Please validate your meter number first.');
      return;
    }

    setSubmitting(true);
    setStatusMsg('Initiating Airbills transaction...');
    try {
      const dataPayload = { pubKey: walletAddress, token };
      if (feature === 'Airtime') {
        dataPayload.amount = Number(amount);
        dataPayload.phoneNumber = phone.trim();
        dataPayload.networkId = network.id;
      } else if (feature === 'Data') {
        dataPayload.prodId = selectedId;
        dataPayload.amount = Number(amount);
        dataPayload.phoneNumber = phone.trim();
        dataPayload.networkId = network.id;
      } else if (feature === 'Electricity') {
        dataPayload.electId = selectedId;
        dataPayload.meterNo = accountRef.trim();
        dataPayload.amount = Number(amount);
      } else {
        dataPayload.prodId = selectedId;
        dataPayload.amount = Number(amount);
        if (accountRef.trim()) dataPayload.customerId = accountRef.trim();
      }

      const initRes = await callAirbills({
        action: 'transact',
        productCode: cfg.code,
        payWith: 'default',
        data: dataPayload,
      });

      const txId = initRes.data?.id;
      const txB64 = initRes.data?.transactionIx;
      if (!txId || !txB64) {
        throw new Error('Missing transaction instruction from Airbills');
      }

      setStatusMsg('Please approve the Solana transaction in your wallet...');
      const raw = Uint8Array.from(atob(txB64), (c) => c.charCodeAt(0));
      let tx;
      try {
        tx = VersionedTransaction.deserialize(raw);
      } catch {
        tx = Transaction.from(raw);
      }

      const provider = window?.solana;
      if (!provider?.signAndSendTransaction) {
        throw new Error('Solana wallet signer is not available');
      }
      await provider.signAndSendTransaction(tx);

      setStatusMsg('Confirming bill payment with Airbills...');
      const procRes = await callAirbills({
        action: 'process',
        productCode: cfg.code,
        id: txId,
      });
      setSuccess(procRes.message || `${feature} payment successful!`);
      setStatusMsg('');
    } catch (err) {
      setError(err.message || 'Payment failed');
      setStatusMsg('');
    } finally {
      setSubmitting(false);
    }
  };

  const inputStyle = {
    width: '100%',
    padding: '11px 12px',
    borderRadius: '12px',
    border: '1px solid rgba(255,255,255,0.12)',
    background: 'rgba(255,255,255,0.05)',
    color: 'white',
    fontSize: '14px',
    boxSizing: 'border-box',
    outline: 'none',
  };

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(5, 11, 20, 0.85)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '400px',
          maxHeight: '88vh',
          overflowY: 'auto',
          background: '#0b1426',
          border: '1px solid rgba(255,255,255,0.12)',
          borderRadius: '22px',
          padding: '20px',
          color: 'white',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
          <div>
            <div style={{ fontSize: '17px', fontWeight: '800' }}>{cfg.title}</div>
            <div style={{ fontSize: '11px', color: 'rgba(240,246,255,0.55)' }}>Powered by Airbills · Pay with {token}</div>
          </div>
          <button
            onClick={onClose}
            style={{
              background: 'rgba(255,255,255,0.08)',
              border: 'none',
              borderRadius: '50%',
              width: '30px',
              height: '30px',
              color: 'white',
              cursor: 'pointer',
              fontSize: '14px',
            }}
          >
            ✕
          </button>
        </div>

        <form onSubmit={handlePay} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {/* Payment Token */}
          <div style={{ display: 'flex', gap: '8px' }}>
            {['USDC', 'USDT'].map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setToken(t)}
                style={{
                  flex: 1,
                  padding: '8px',
                  borderRadius: '10px',
                  border: token === t ? '1px solid #a3e635' : '1px solid rgba(255,255,255,0.1)',
                  background: token === t ? 'rgba(163,230,53,0.15)' : 'rgba(255,255,255,0.04)',
                  color: token === t ? '#a3e635' : 'white',
                  fontWeight: '700',
                  fontSize: '13px',
                  cursor: 'pointer',
                }}
              >
                {t}
              </button>
            ))}
          </div>

          {/* Phone for Airtime & Data */}
          {(feature === 'Airtime' || feature === 'Data') && (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: 'rgba(240,246,255,0.7)', marginBottom: '4px' }}>
                <span>Phone Number</span>
                <span>{checkingNet ? 'Detecting...' : `${network.name} (${network.id})`}</span>
              </div>
              <input
                type="tel"
                required
                placeholder="08012345678"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                style={inputStyle}
              />
            </div>
          )}

          {/* Provider / Plan selector */}
          {cfg.listType && (
            <div>
              <div style={{ fontSize: '12px', color: 'rgba(240,246,255,0.7)', marginBottom: '4px' }}>
                {feature === 'Electricity' ? 'Electricity Provider (DISCO)' : 'Select Plan / Service'}
              </div>
              {loadingItems ? (
                <div style={{ fontSize: '12px', color: 'rgba(240,246,255,0.55)', padding: '8px 0' }}>Loading options...</div>
              ) : (
                <select
                  value={selectedId}
                  onChange={(e) => handleSelectChange(e.target.value)}
                  style={{ ...inputStyle, background: '#111e38' }}
                >
                  {items.length === 0 && <option value="">No options available</option>}
                  {items.map((item, idx) => {
                    const id = item.prodId || item.electId || String(idx);
                    const label = item.name || item.prodName || item.title || id;
                    const price = item.prodAmount ? ` — ₦${item.prodAmount}` : '';
                    return (
                      <option key={id} value={id}>
                        {label}{price}
                      </option>
                    );
                  })}
                </select>
              )}
            </div>
          )}

          {/* Meter / Smartcard / Account ID */}
          {(feature === 'Electricity' || feature === 'Betting' || feature === 'Cable TV' || feature === 'Transport') && (
            <div>
              <div style={{ fontSize: '12px', color: 'rgba(240,246,255,0.7)', marginBottom: '4px' }}>
                {feature === 'Electricity' ? 'Meter Number' : feature === 'Cable TV' ? 'Smartcard / IUC Number' : 'Account / User ID'}
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input
                  type="text"
                  required={feature !== 'Transport'}
                  placeholder={feature === 'Electricity' ? '12345678901' : 'Enter ID'}
                  value={accountRef}
                  onChange={(e) => { setAccountRef(e.target.value); setMeterValidated(null); }}
                  style={inputStyle}
                />
                {feature === 'Electricity' && (
                  <button
                    type="button"
                    onClick={handleValidateMeter}
                    disabled={validatingMeter || !accountRef.trim()}
                    style={{
                      padding: '0 12px',
                      borderRadius: '12px',
                      border: 'none',
                      background: 'rgba(163,230,53,0.2)',
                      color: '#a3e635',
                      fontWeight: '700',
                      fontSize: '12px',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {validatingMeter ? '...' : 'Verify'}
                  </button>
                )}
              </div>
              {meterValidated && (
                <div style={{ fontSize: '11px', color: '#4ade80', marginTop: '4px' }}>
                  Verified: {meterValidated.customerName || meterValidated.name || 'Valid Meter'}
                </div>
              )}
            </div>
          )}

          {/* Amount in NGN */}
          <div>
            <div style={{ fontSize: '12px', color: 'rgba(240,246,255,0.7)', marginBottom: '4px' }}>
              Amount (NGN)
            </div>
            <input
              type="number"
              required
              min="50"
              placeholder="500"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              style={inputStyle}
            />
          </div>

          {statusMsg && (
            <div style={{ fontSize: '12px', color: '#a3e635', textAlign: 'center' }}>{statusMsg}</div>
          )}
          {error && (
            <div style={{ fontSize: '12px', color: '#f87171', background: 'rgba(248,113,113,0.1)', padding: '8px 10px', borderRadius: '10px' }}>
              {error}
            </div>
          )}
          {success && (
            <div style={{ fontSize: '12px', color: '#4ade80', background: 'rgba(74,222,128,0.1)', padding: '8px 10px', borderRadius: '10px' }}>
              {success}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            style={{
              width: '100%',
              padding: '12px',
              borderRadius: '14px',
              border: 'none',
              background: '#a3e635',
              color: '#050b14',
              fontWeight: '800',
              fontSize: '14px',
              cursor: submitting ? 'not-allowed' : 'pointer',
              opacity: submitting ? 0.7 : 1,
              marginTop: '4px',
            }}
          >
            {submitting ? 'Processing...' : `Pay with ${token}`}
          </button>
        </form>
      </div>
    </div>
  );
}
