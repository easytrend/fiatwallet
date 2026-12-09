import { useState, useEffect } from 'react';
import { Transaction, VersionedTransaction } from '@solana/web3.js';
import { useWallet, useConnection } from '@solana/wallet-adapter-react';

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
  const { publicKey: adapterPublicKey, sendTransaction: adapterSendTransaction, signTransaction: adapterSignTransaction } = useWallet();
  const { connection } = useConnection();
  const effectiveWallet = walletAddress || adapterPublicKey?.toBase58() || '';
  const [token, setToken] = useState('USDC');
  const [phone, setPhone] = useState('');
  const [network, setNetwork] = useState({ id: '01', name: 'MTN' });
  const [checkingNet, setCheckingNet] = useState(false);
  const [phoneError, setPhoneError] = useState('');
  const [phoneValid, setPhoneValid] = useState(false);
  const [amount, setAmount] = useState('');
  const [items, setItems] = useState([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [accountRef, setAccountRef] = useState('');
  const [meterValidated, setMeterValidated] = useState(null);
  const [validatingMeter, setValidatingMeter] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [history, setHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [showHistoryOnly, setShowHistoryOnly] = useState(false);
  const [receiptTx, setReceiptTx] = useState(null);

  const loadHistory = () => {
    if (!effectiveWallet || !feature) return;
    setLoadingHistory(true);
    callAirbills({ action: 'history', userAddress: effectiveWallet, category: feature })
      .then((res) => {
        setHistory(Array.isArray(res.data) ? res.data : []);
      })
      .catch(() => {})
      .finally(() => setLoadingHistory(false));
  };

  useEffect(() => {
    loadHistory();
  }, [effectiveWallet, feature]);

  useEffect(() => {
    if (!cfg?.listType) return;
    let cancelled = false;
    setLoadingItems(true);
    setError('');
    callAirbills({ action: 'list', type: cfg.listType })
      .then((res) => {
        if (cancelled) return;
        const extractItems = (val, depth = 0) => {
          if (!val || depth > 4) return [];
          if (Array.isArray(val)) return val.flatMap((v) => extractItems(v, depth + 1));
          if (typeof val === 'object') {
            if (val.prodId || val.electId || val.prodAmount || val.name || val.prodName || val.productName || val.title || val.plan) {
              return [val];
            }
            return Object.values(val).flatMap((v) => extractItems(v, depth + 1));
          }
          return [];
        };
        const list = extractItems(res.data);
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
    if (feature !== 'Airtime' && feature !== 'Data') return;
    const cleaned = phone.trim();
    if (cleaned.length < 11) {
      setPhoneError('');
      setPhoneValid(false);
      return;
    }
    let cancelled = false;
    setCheckingNet(true);
    setPhoneError('');
    callAirbills({ action: 'network-checker', phone: cleaned })
      .then((res) => {
        if (cancelled) return;
        if (res.data?.error || !res.data?.network_id) {
          setPhoneValid(false);
          setPhoneError('Invalid Nigerian phone number');
        } else {
          setNetwork({ id: res.data.network_id, name: res.data.network || 'MTN' });
          setPhoneValid(true);
          setPhoneError('');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPhoneValid(false);
          setPhoneError('Unable to verify phone number');
        }
      })
      .finally(() => {
        if (!cancelled) setCheckingNet(false);
      });
    return () => { cancelled = true; };
  }, [feature, phone]);

  if (!cfg) return null;

  const handleSelectChange = (val) => {
    setSelectedId(val);
    setMeterValidated(null);
    const found = items.find((i) => (i.prodId || i.electId || i.id) === val);
    const amt = found?.prodAmount || found?.amount || found?.price;
    if (amt) setAmount(String(amt));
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
    if (submitting) return;
    setError('');
    setSuccess('');

    if (!effectiveWallet) {
      setError('Please connect or create a Solana wallet first.');
      return;
    }
    if ((feature === 'Airtime' || feature === 'Data') && (!phoneValid || phoneError)) {
      setError(phoneError || 'Please enter a valid 11-digit Nigerian phone number.');
      return;
    }
    if (feature === 'Electricity' && !meterValidated) {
      setError('Please validate your meter number first.');
      return;
    }

    setSubmitting(true);
    setStatusMsg('Initiating Airbills transaction...');
    let createdTxId = null;
    let sentSig = null;
    try {
      const dataPayload = { pubKey: effectiveWallet, token };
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
        meta: {
          category: feature,
          provider: feature === 'Airtime' || feature === 'Data' ? network.name : selectedId,
          recipient: phone.trim() || accountRef.trim() || null,
        },
      });

      const txId = initRes.data?.id;
      createdTxId = txId;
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

      let sig;
      if (adapterPublicKey && adapterSendTransaction && connection) {
        sig = await adapterSendTransaction(tx, connection);
      } else if (adapterPublicKey && adapterSignTransaction && connection) {
        const signed = await adapterSignTransaction(tx);
        sig = await connection.sendRawTransaction(signed.serialize());
      } else if (window?.fiatwallet?.signAndSendTransaction) {
        const sent = await window.fiatwallet.signAndSendTransaction(tx);
        sig = typeof sent === 'string' ? sent : sent?.signature;
      } else if (window?.solana?.signAndSendTransaction) {
        const sent = await window.solana.signAndSendTransaction(tx);
        sig = typeof sent === 'string' ? sent : sent?.signature;
      } else {
        throw new Error('Solana wallet signer is not available');
      }

      sentSig = sig;
      if (sig) {
        setStatusMsg('Waiting for Solana confirmation...');
        for (let i = 0; i < 15; i++) {
          await new Promise((r) => setTimeout(r, 1500));
          try {
            const rpcRes = await fetch('/api/rpc', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'getSignatureStatuses',
                params: [[sig], { searchTransactionHistory: true }],
              }),
            });
            const rpcJson = await rpcRes.json();
            const st = rpcJson?.result?.value?.[0];
            if (st?.err) throw new Error('Solana transaction failed on-chain');
            if (st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized') break;
          } catch (e) {
            if (e.message?.includes('failed on-chain')) throw e;
          }
        }
      } else {
        await new Promise((r) => setTimeout(r, 4000));
      }

      setStatusMsg('Confirming bill payment with Airbills...');
      let procRes;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          procRes = await callAirbills({
            action: 'process',
            productCode: cfg.code,
            id: txId,
            signature: sig || null,
          });
          break;
        } catch (err) {
          if (attempt === 2) throw err;
          await new Promise((r) => setTimeout(r, 2500));
        }
      }
      setSuccess(procRes.message || `${feature} payment successful!`);
      setStatusMsg('');
      setReceiptTx({
        category: feature,
        provider: feature === 'Airtime' || feature === 'Data' ? network.name : selectedId,
        recipient: phone.trim() || accountRef.trim() || '',
        fiat_amount: Number(amount),
        crypto_amount: initRes.data?.amountInToken || null,
        token_symbol: token,
        signature: sig || null,
        status: 'completed',
        receipt_data: procRes.data || null,
        created_at: new Date().toISOString(),
      });
      setPhone('');
      setPhoneValid(false);
      setPhoneError('');
      setAmount('');
      setAccountRef('');
      setMeterValidated(null);
      setDropdownOpen(false);
    } catch (err) {
      if (createdTxId) {
        callAirbills({
          action: 'mark-failed',
          id: createdTxId,
          signature: sentSig || null,
          errorMessage: err?.message || (typeof err === 'string' ? err : JSON.stringify(err)) || 'Payment failed',
        }).catch(() => {});
      }
      const errMsg = err?.message || (typeof err === 'string' ? err : JSON.stringify(err)) || 'Payment failed';
      setError(errMsg);
      setStatusMsg('');
    } finally {
      setSubmitting(false);
      loadHistory();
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
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              title="Transaction History"
              onClick={() => { setShowHistoryOnly((v) => !v); loadHistory(); }}
              style={{
                background: showHistoryOnly ? 'rgba(163,230,53,0.2)' : 'rgba(255,255,255,0.08)',
                border: showHistoryOnly ? '1px solid #a3e635' : 'none',
                borderRadius: '50%',
                width: '30px',
                height: '30px',
                color: showHistoryOnly ? '#a3e635' : 'white',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <polyline points="12 6 12 12 16 14" />
              </svg>
            </button>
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
        </div>

        {!showHistoryOnly && (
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
                <span>{checkingNet ? 'Detecting...' : phoneValid ? `${network.name} (${network.id})` : ''}</span>
              </div>
              <input
                type="tel"
                required
                placeholder="08012345678"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                style={inputStyle}
              />
              {phoneError && (
                <div style={{ fontSize: '11px', color: '#f87171', marginTop: '4px' }}>
                  {phoneError}
                </div>
              )}
            </div>
          )}

          {/* Provider / Plan selector */}
          {cfg.listType && (
            <div>
              <div style={{ fontSize: '12px', color: 'rgba(240,246,255,0.7)', marginBottom: '4px' }}>
                {feature === 'Electricity' ? 'Electricity Provider (DISCO)' : 'Select Plan / Service'}
              </div>
              {feature === 'Data' && !phoneValid ? (
                <div style={{ ...inputStyle, color: 'rgba(240,246,255,0.5)' }}>Enter a valid phone number first to load plans</div>
              ) : loadingItems ? (
                <div style={{ fontSize: '12px', color: 'rgba(240,246,255,0.55)', padding: '8px 0' }}>Loading options...</div>
              ) : items.length === 0 ? (
                <div style={{ ...inputStyle, color: 'rgba(240,246,255,0.5)' }}>No options available</div>
              ) : (() => {
                const getId = (item, idx) => {
                  if (typeof item !== 'object' || item === null) return String(item ?? idx);
                  return String(item.prodId || item.electId || item.id || item.code || item.serviceId || idx);
                };
                const BRAND_DOMAINS = {
                  ikedc: 'ikejaelectric.com',
                  ikeja: 'ikejaelectric.com',
                  ekedc: 'ekedp.com',
                  eko: 'ekedp.com',
                  aedc: 'abujaelectricity.com',
                  abuja: 'abujaelectricity.com',
                  ibedc: 'ibedc.com',
                  ibadan: 'ibedc.com',
                  eedc: 'enugudisco.com',
                  enugu: 'enugudisco.com',
                  phed: 'phed.com.ng',
                  'port harcourt': 'phed.com.ng',
                  kedco: 'kedco.ng',
                  kano: 'kedco.ng',
                  kaedco: 'kadunaelectric.com',
                  kaduna: 'kadunaelectric.com',
                  jed: 'jedplc.com',
                  jos: 'jedplc.com',
                  bedc: 'beninelectric.com',
                  benin: 'beninelectric.com',
                  yedc: 'yedc.com.ng',
                  yola: 'yedc.com.ng',
                  aba: 'abapower.com',
                  bet9ja: 'bet9ja.com',
                  sportybet: 'sportybet.com',
                  '1xbet': '1xbet.ng',
                  betking: 'betking.com',
                  msport: 'msport.com',
                  bangbet: 'bangbet.com',
                  betway: 'betway.com.ng',
                  nairabet: 'nairabet.com',
                  merrybet: 'merrybet.com',
                  betlion: 'betlion.ng',
                  paripesa: 'paripesa.ng',
                  melbet: 'melbet.ng',
                  dstv: 'dstv.com',
                  gotv: 'gotvafrica.com',
                  startimes: 'startimestv.com',
                  showmax: 'showmax.com',
                };
                const getLogo = (item, labelText = '') => {
                  if (typeof item === 'object' && item !== null) {
                    const direct = item.logo || item.image || item.icon || item.logoUrl || item.billerLogo || item.img || item.avatar;
                    if (direct) return direct;
                    const urlVal = Object.values(item).find((v) => typeof v === 'string' && /^https?:\/\//i.test(v));
                    if (urlVal) return urlVal;
                  }
                  const lower = String(labelText).toLowerCase();
                  const match = Object.entries(BRAND_DOMAINS).find(([k]) => lower.includes(k));
                  return match ? `https://www.google.com/s2/favicons?domain=${match[1]}&sz=64` : '';
                };
                const getLabel = (item, id) => {
                  if (typeof item !== 'object' || item === null) return String(item);
                  const direct = item.name || item.prodName || item.productName || item.title || item.plan || item.package || item.provider || item.company || item.biller || item.service || item.description || item.electName || item.cableName || item.betName || item.network;
                  if (direct) return direct;
                  const strVal = Object.entries(item).find(([k, v]) =>
                    typeof v === 'string' && v.trim() && !/^https?:\/\//i.test(v) && !/id$/i.test(k) && v !== id
                  );
                  return strVal ? strVal[1] : id;
                };
                const getPrice = (item) => (typeof item === 'object' && item !== null ? (item.prodAmount || item.amount || item.price || '') : '');
                const filteredItems = feature === 'Data' && phoneValid && network?.name
                  ? (() => {
                      const netLower = network.name.toLowerCase();
                      const matched = items.filter((it, i) => {
                        const txt = `${it.network || ''} ${it.provider || ''} ${getLabel(it, getId(it, i))}`.toLowerCase();
                        return txt.includes(netLower);
                      });
                      return matched.length > 0 ? matched : items;
                    })()
                  : items;
                const selectedItem = filteredItems.find((it, i) => getId(it, i) === selectedId) || filteredItems[0];
                const selId = getId(selectedItem, 0);
                const selLabel = getLabel(selectedItem, selId);
                const selLogo = getLogo(selectedItem, selLabel);
                const selPrice = getPrice(selectedItem);
                return (
                  <div style={{ position: 'relative' }}>
                    <button
                      type="button"
                      onClick={() => setDropdownOpen((o) => !o)}
                      style={{
                        ...inputStyle,
                        background: '#111e38',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: '8px', overflow: 'hidden' }}>
                        {selLogo && (
                          <img src={selLogo} alt="" style={{ width: '20px', height: '20px', borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }} onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                        )}
                        <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {selLabel}{selPrice ? ` ? ?${selPrice}` : ''}
                        </span>
                      </span>
                      <span style={{ fontSize: '11px', opacity: 0.7 }}>{dropdownOpen ? '?' : '?'}</span>
                    </button>
                    {dropdownOpen && (
                      <div style={{
                        position: 'absolute',
                        top: '100%',
                        left: 0,
                        right: 0,
                        marginTop: '4px',
                        maxHeight: '220px',
                        overflowY: 'auto',
                        background: '#111e38',
                        border: '1px solid rgba(255,255,255,0.15)',
                        borderRadius: '12px',
                        zIndex: 50,
                        boxShadow: '0 10px 25px rgba(0,0,0,0.5)',
                      }}>
                        {filteredItems.map((item, idx) => {
                          const id = getId(item, idx);
                          const label = getLabel(item, id);
                          const logo = getLogo(item, label);
                          const price = getPrice(item);
                          return (
                            <div
                              key={id}
                              onClick={() => {
                                handleSelectChange(id);
                                setDropdownOpen(false);
                              }}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '10px',
                                padding: '10px 12px',
                                cursor: 'pointer',
                                background: id === selectedId ? 'rgba(163,230,53,0.12)' : 'transparent',
                                borderBottom: '1px solid rgba(255,255,255,0.05)',
                                fontSize: '13px',
                              }}
                            >
                              {logo ? (
                                <img src={logo} alt="" style={{ width: '22px', height: '22px', borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }} onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                              ) : (
                                <div style={{ width: '22px', height: '22px', borderRadius: '50%', background: 'rgba(255,255,255,0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '10px', fontWeight: '700', flexShrink: 0 }}>
                                  {String(label).slice(0, 2).toUpperCase()}
                                </div>
                              )}
                              <span style={{ flex: 1 }}>{label}{price ? ` ? ?${price}` : ''}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })()}            </div>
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
        )}

        {/* Per-feature History */}
        <div style={{ marginTop: '18px', borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '14px' }}>
          <div style={{ fontSize: '12px', fontWeight: '700', color: 'rgba(240,246,255,0.75)', marginBottom: '8px' }}>
            Recent {feature} History
          </div>
          {loadingHistory ? (
            <div style={{ fontSize: '12px', color: 'rgba(240,246,255,0.45)' }}>Loading history...</div>
          ) : history.length === 0 ? (
            <div style={{ fontSize: '12px', color: 'rgba(240,246,255,0.45)' }}>No {feature.toLowerCase()} transactions yet.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {history.map((h) => {
                const stColor = h.status === 'completed' ? '#4ade80' : h.status === 'failed' ? '#f87171' : '#facc15';
                return (
                  <div
                    key={h.id || h.airbills_id}
                    onClick={() => setReceiptTx(h)}
                    style={{
                      cursor: 'pointer',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '9px 11px',
                      borderRadius: '12px',
                      background: 'rgba(255,255,255,0.04)',
                      border: '1px solid rgba(255,255,255,0.06)',
                      fontSize: '12px',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: '700', color: 'white' }}>
                        {h.recipient || h.provider || feature}
                      </div>
                      <div style={{ fontSize: '10.5px', color: 'rgba(240,246,255,0.5)' }}>
                        {h.created_at ? new Date(h.created_at).toLocaleString() : ''}
                      </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontWeight: '700', color: 'white' }}>
                        ₦{Number(h.fiat_amount || 0).toLocaleString()}
                      </div>
                      <div style={{ fontSize: '10.5px', fontWeight: '700', color: stColor, textTransform: 'capitalize' }}>
                        {h.status || 'pending'}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {receiptTx && (
        <div
          onClick={() => setReceiptTx(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 10000,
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
              maxWidth: '360px',
              background: '#0b1426',
              border: '1px solid rgba(163,230,53,0.35)',
              borderRadius: '22px',
              padding: '22px 20px',
              color: 'white',
              boxShadow: '0 20px 45px rgba(0,0,0,0.6)',
            }}
          >
            <div style={{ textAlign: 'center', marginBottom: '16px' }}>
              <div style={{
                width: '48px',
                height: '48px',
                borderRadius: '50%',
                background: receiptTx.status === 'failed' ? 'rgba(248,113,113,0.15)' : 'rgba(163,230,53,0.18)',
                color: receiptTx.status === 'failed' ? '#f87171' : '#a3e635',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '22px',
                fontWeight: '800',
                marginBottom: '10px',
              }}>
                {receiptTx.status === 'failed' ? '✕' : '✓'}
              </div>
              <div style={{ fontSize: '17px', fontWeight: '800' }}>
                {receiptTx.status === 'failed' ? 'Payment Failed' : receiptTx.status === 'pending' ? 'Payment Pending' : 'Payment Successful'}
              </div>
              <div style={{ fontSize: '22px', fontWeight: '800', color: '#a3e635', marginTop: '4px' }}>
                ₦{Number(receiptTx.fiat_amount || 0).toLocaleString()}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '12.5px', background: 'rgba(255,255,255,0.04)', borderRadius: '14px', padding: '12px', marginBottom: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: 'rgba(240,246,255,0.55)' }}>Service</span>
                <span style={{ fontWeight: '700' }}>{receiptTx.category || feature}</span>
              </div>
              {receiptTx.provider && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'rgba(240,246,255,0.55)' }}>Provider</span>
                  <span style={{ fontWeight: '700' }}>{receiptTx.provider}</span>
                </div>
              )}
              {receiptTx.recipient && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'rgba(240,246,255,0.55)' }}>Recipient</span>
                  <span style={{ fontWeight: '700' }}>{receiptTx.recipient}</span>
                </div>
              )}
              {receiptTx.crypto_amount && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'rgba(240,246,255,0.55)' }}>Paid</span>
                  <span style={{ fontWeight: '700' }}>{receiptTx.crypto_amount} {receiptTx.token_symbol || 'USDC'}</span>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: 'rgba(240,246,255,0.55)' }}>Status</span>
                <span style={{ fontWeight: '700', textTransform: 'capitalize', color: receiptTx.status === 'failed' ? '#f87171' : receiptTx.status === 'pending' ? '#facc15' : '#4ade80' }}>
                  {receiptTx.status || 'completed'}
                </span>
              </div>
              {receiptTx.created_at && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'rgba(240,246,255,0.55)' }}>Date</span>
                  <span style={{ fontWeight: '600' }}>{new Date(receiptTx.created_at).toLocaleString()}</span>
                </div>
              )}
              {receiptTx.receipt_data?.token && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'rgba(240,246,255,0.55)' }}>Meter Token</span>
                  <span style={{ fontWeight: '800', color: '#a3e635' }}>{receiptTx.receipt_data.token}</span>
                </div>
              )}
              {receiptTx.signature && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'rgba(240,246,255,0.55)' }}>Transaction</span>
                  <a
                    href={`https://solscan.io/tx/${receiptTx.signature}`}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: '#a3e635', fontWeight: '700', textDecoration: 'none' }}
                  >
                    View on Solscan ↗
                  </a>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setReceiptTx(null)}
              style={{
                width: '100%',
                padding: '11px',
                borderRadius: '12px',
                border: 'none',
                background: '#a3e635',
                color: '#050b14',
                fontWeight: '800',
                fontSize: '14px',
                cursor: 'pointer',
              }}
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
