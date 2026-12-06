import { useState, useMemo, useEffect } from 'react';
import fiatpayLogo from '../assets/fiatpay.png';
import { TOKENS, KNOWN_MINTS } from '../data/tokens';
import TokenDetailModal from './TokenDetailModal';

const KNOWN_LOGOS = {
  USDC: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/logo.png',
  USDT: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB/logo.png',
  SOL:  'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png',
};

function getCurrencySymbol(code) {
  const map = {
    USD: '$',
    NGN: '₦',
    EUR: '€',
    GBP: '£',
    JPY: '¥',
    INR: '₹',
    GHS: '₵',
    KES: 'KSh ',
    ZAR: 'R',
    BRL: 'R$',
    CAD: 'CA$',
    AUD: 'A$',
    AED: 'AED ',
  };
  return map[String(code || 'USD').toUpperCase()] || '$';
}

// ── SVG icons for each feature ───────────────────────────────────────────────

function IconP2P() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
      <circle cx="9" cy="7" r="4"/>
      <path d="M23 21v-2a4 4 0 0 0-3-3.87"/>
      <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
    </svg>
  );
}

function IconBulkSend() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="22" y1="2" x2="11" y2="13"/>
      <polygon points="22 2 15 22 11 13 2 9 22 2"/>
    </svg>
  );
}

function ClaimSolLogo() {
  return (
    <div style={{
      position: 'relative',
      width: '30px',
      height: '18px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
    }}>
      {/* Official Solana S Logo */}
      <svg viewBox="0 0 21 18" fill="none" xmlns="http://www.w3.org/2000/svg" style={{ width: '15px', height: '13px', display: 'block' }}>
        <path d="M 3.8 1 H 20.2 L 17.4 5 H 1 Z" fill="url(#grid-solana-gradient)" />
        <path d="M 1 7 H 17.4 L 20.2 11 H 3.8 Z" fill="url(#grid-solana-gradient)" />
        <path d="M 3.8 13 H 20.2 L 17.4 17 H 1 Z" fill="url(#grid-solana-gradient)" />
        <defs>
          <linearGradient id="grid-solana-gradient" x1="0" y1="18" x2="21" y2="0" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#9945FF" />
            <stop offset="100%" stopColor="#14F195" />
          </linearGradient>
        </defs>
      </svg>
      {/* Custom Green/White Medicine Capsule */}
      <div style={{
        position: 'absolute',
        right: '-1px',
        top: '1px',
        width: '16px',
        height: '9px',
        borderRadius: '9999px',
        transform: 'rotate(-35deg)',
        background: 'linear-gradient(90deg, #fff 50%, #14F195 50%)',
        border: '1px solid rgba(0,0,0,0.25)',
        boxShadow: '0 2px 4px rgba(0,0,0,0.4)',
      }} />
    </div>
  );
}

export default function NativeWalletHome({
  walletAddress,
  isActiveTab = true,
  isInternal,
  walletTokenList,
  solBalance,
  liveSolPrice,
  liveRates,
  currency,
  currRate,
  onOpenMenu,
  onOpenReceive,
  onNavigateTab,
  onRefreshBalances,
  walletLoading,
  onSelectToken,
}) {
  const [showAllTokensPage, setShowAllTokensPage] = useState(false);
  const [detailToken, setDetailToken] = useState(null);
  const [comingSoonFeature, setComingSoonFeature] = useState(null);
  const [tokenChanges24h, setTokenChanges24h] = useState({});

  useEffect(() => {
    let cancelled = false;
    const SOL_MINT = 'So11111111111111111111111111111111111111112';
    const extraMints = (walletTokenList || [])
      .map(t => t.mint)
      .filter(Boolean)
      .slice(0, 25);
    const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
    const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
    const mints = Array.from(new Set([SOL_MINT, USDC_MINT, USDT_MINT, ...extraMints]));

    const fetchChanges = async () => {
      try {
        const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${mints.join(',')}`);
        if (!res.ok) return;
        const data = await res.json();
        const bestByMint = {};
        for (const pair of data?.pairs || []) {
          if (pair.chainId !== 'solana') continue;
          const addr = pair.baseToken?.address;
          const h24 = pair.priceChange?.h24;
          if (!addr || typeof h24 !== 'number') continue;
          const liq = pair.liquidity?.usd || 0;
          if (!bestByMint[addr] || liq > bestByMint[addr].liq) {
            bestByMint[addr] = { h24, liq };
          }
        }
        if (!cancelled) {
          const next = {};
          for (const [addr, info] of Object.entries(bestByMint)) {
            next[addr] = info.h24;
          }
          if (typeof bestByMint[SOL_MINT]?.h24 === 'number') {
            next.SOL = bestByMint[SOL_MINT].h24;
          }
          if (typeof next[USDC_MINT] !== 'number' || typeof next[USDT_MINT] !== 'number') {
            try {
              const cgRes = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=usd-coin,tether&vs_currencies=usd&include_24hr_change=true');
              if (cgRes.ok) {
                const cg = await cgRes.json();
                if (typeof next[USDC_MINT] !== 'number' && typeof cg['usd-coin']?.usd_24h_change === 'number') {
                  next[USDC_MINT] = cg['usd-coin'].usd_24h_change;
                }
                if (typeof next[USDT_MINT] !== 'number' && typeof cg['tether']?.usd_24h_change === 'number') {
                  next[USDT_MINT] = cg['tether'].usd_24h_change;
                }
              }
            } catch (_) {}
          }
          setTokenChanges24h(next);
        }
      } catch (_) {}
    };

    fetchChanges();
    const id = setInterval(fetchChanges, 30000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [walletTokenList]);
  const [hideBalance, setHideBalance] = useState(() => {
    try {
      return localStorage.getItem('fiat_hide_balance') === 'true';
    } catch (_) {
      return false;
    }
  });

  const toggleHideBalance = (e) => {
    e?.stopPropagation?.();
    setHideBalance(prev => {
      const next = !prev;
      try {
        localStorage.setItem('fiat_hide_balance', String(next));
      } catch (_) {}
      return next;
    });
  };

  // ── Token data ───────────────────────────────────────────────────────────
  const usdcToken = useMemo(() => {
    const found = walletTokenList?.find(t => t.symbol === 'USDC');
    return {
      symbol:   'USDC',
      name:     'USD Coin',
      balance:  found?.balance  || 0,
      price:    found?.price    || 1.0,
      logoURI:  found?.logoURI  || KNOWN_LOGOS.USDC,
      mint:     found?.mint     || 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      change24h: tokenChanges24h[found?.mint || 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'] ?? null,
    };
  }, [walletTokenList, tokenChanges24h]);

  const usdtToken = useMemo(() => {
    const found = walletTokenList?.find(t => t.symbol === 'USDT');
    return {
      symbol:   'USDT',
      name:     'Tether USD',
      balance:  found?.balance  || 0,
      price:    found?.price    || 1.0,
      logoURI:  found?.logoURI  || KNOWN_LOGOS.USDT,
      mint:     found?.mint     || 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
      change24h: tokenChanges24h[found?.mint || 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'] ?? null,
    };
  }, [walletTokenList, tokenChanges24h]);

  const solToken = useMemo(() => ({
    symbol:   'SOL',
    name:     'Solana',
    balance:  solBalance   || 0,
    price:    liveSolPrice || 150,
    logoURI:  KNOWN_LOGOS.SOL,
    mint:     null,
    change24h: tokenChanges24h.SOL ?? null,
  }), [solBalance, liveSolPrice, tokenChanges24h]);

  const moreTokens = useMemo(() => {
    if (!walletTokenList) return [];
    // Only tokens actually available on the user's imported/created wallet with balance > 0
    return walletTokenList
      .filter(t => t.symbol !== 'SOL' && t.symbol !== 'USDC' && t.symbol !== 'USDT' && Number(t.balance || 0) > 0)
      .map(t => {
        const knownMint = Object.values(KNOWN_MINTS).find(k => k.symbol === t.symbol);
        const logoURI = t.logoURI || knownMint?.logoURI || KNOWN_LOGOS[t.symbol] || '';
        const price = liveRates?.crypto?.[t.symbol] || t.price || 0;
        return {
          symbol: t.symbol,
          name: t.name || t.symbol,
          balance: Number(t.balance || 0),
          price: price,
          logoURI: logoURI,
          mint: t.mint || null,
          change24h: t.mint ? (tokenChanges24h[t.mint] ?? null) : null,
        };
      })
      .sort((a, b) => {
        const bBal = (b.balance || 0) * (b.price || 1);
        const aBal = (a.balance || 0) * (a.price || 1);
        if (bBal !== aBal) return bBal - aBal;
        return a.symbol.localeCompare(b.symbol);
      });
  }, [walletTokenList, liveRates, tokenChanges24h]);

  // ── Portfolio in USD (not USDC label) ───────────────────────────────────
  const totalPortfolioUSD = useMemo(() => {
    let total = 0;
    total += (usdcToken.balance || 0) * (usdcToken.price || 1);
    total += (usdtToken.balance || 0) * (usdtToken.price || 1);
    total += (solToken.balance  || 0) * (solToken.price  || 0);
    moreTokens.forEach(t => { total += (t.balance || 0) * (t.price || 0); });
    return total;
  }, [usdcToken, usdtToken, solToken, moreTokens]);

  // local-currency equivalent
  const fiatValue = totalPortfolioUSD * (currRate || 1);

  // ── Feature grid items ───────────────────────────────────────────────────
  const features = [
    {
      key:     'p2p',
      label:   'P2P Trade',
      icon:    <IconP2P />,
      onClick: () => onNavigateTab('p2p'),
    },
    {
      key:     'send-bulk',
      label:   'Bulk Send',
      icon:    <IconBulkSend />,
      onClick: () => onNavigateTab('send-bulk'),
    },
    {
      key:     'claim',
      label:   'Claim SOL',
      icon:    <ClaimSolLogo />,
      onClick: () => onNavigateTab('claim'),
    },
    {
      key:     'fiatpay',
      label:   'FiatPay',
      // Use the actual FiatPay logo image instead of an SVG
      icon:    (
        <img
          src={fiatpayLogo}
          alt="FiatPay"
          style={{ width: '22px', height: '22px', objectFit: 'contain' }}
        />
      ),
      onClick: () => onNavigateTab('fiatpay'),
    },
    {
      key:     'airtime',
      badge:   'NEW',
      label:   'Airtime',
      icon:    (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
        </svg>
      ),
      onClick: () => setComingSoonFeature('Airtime'),
    },
    {
      key:     'data',
      badge:   'NEW',
      label:   'Data',
      icon:    (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 12.55a11 11 0 0 1 14.08 0" />
          <path d="M1.42 9a16 16 0 0 1 21.16 0" />
          <path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
          <line x1="12" y1="20" x2="12.01" y2="20" />
        </svg>
      ),
      onClick: () => setComingSoonFeature('Data'),
    },
    {
      key:     'betting',
      badge:   'NEW',
      label:   'Betting',
      icon:    (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="10" />
          <polygon points="12 7 15.5 9.8 14.2 14 9.8 14 8.5 9.8 12 7" />
          <line x1="12" y1="2" x2="12" y2="7" />
          <line x1="21.5" y1="9" x2="15.5" y2="9.8" />
          <line x1="17.8" y1="20.1" x2="14.2" y2="14" />
          <line x1="6.2" y1="20.1" x2="9.8" y2="14" />
          <line x1="2.5" y1="9" x2="8.5" y2="9.8" />
        </svg>
      ),
      onClick: () => setComingSoonFeature('Betting'),
    },
    {
      key:     'electricity',
      badge:   'NEW',
      label:   'Electricity',
      icon:    (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9 18h6" />
          <path d="M10 22h4" />
          <path d="M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14" />
        </svg>
      ),
      onClick: () => setComingSoonFeature('Electricity'),
    },
    {
      key:     'cable-tv',
      badge:   'NEW',
      label:   'Cable TV',
      icon:    (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2" y="7" width="20" height="15" rx="2" ry="2" />
          <polyline points="17 2 12 7 7 2" />
        </svg>
      ),
      onClick: () => setComingSoonFeature('Cable TV'),
    },
    {
      key:     'transport',
      badge:   'NEW',
      label:   'Transport',
      icon:    (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2" />
          <circle cx="7" cy="17" r="2" />
          <path d="M9 17h6" />
          <circle cx="17" cy="17" r="2" />
        </svg>
      ),
      onClick: () => setComingSoonFeature('Transport'),
    },
  ];

  return (
    <div style={{
      width:      '100%',
      maxWidth:   '480px',
      margin:     '0 auto',
      padding:    '8px 14px 24px 14px',
      fontFamily: 'var(--ff, sans-serif)',
      color:      'var(--text, #f0f6ff)',
      boxSizing:  'border-box',
    }}>

      {/* ── PORTFOLIO VALUE CARD ── */}
      <div style={{
        background:    'linear-gradient(180deg, rgba(17,30,56,0.65) 0%, rgba(10,22,40,0.85) 100%)',
        border:        '1px solid var(--border, rgba(255,255,255,0.09))',
        borderRadius:  '22px',
        padding:       '24px 20px',
        textAlign:     'center',
        marginBottom:  '20px',
        position:      'relative',
        boxShadow:     '0 12px 32px rgba(0,0,0,0.35)',
      }}>
        {/* Label row */}
        <div style={{
          display:        'flex',
          alignItems:     'center',
          justifyContent: 'center',
          gap:            '8px',
          fontSize:       '11px',
          fontWeight:     '700',
          color:          'var(--text3, rgba(240,246,255,0.5))',
          textTransform:  'uppercase',
          letterSpacing:  '0.06em',
          marginBottom:   '8px',
        }}>
          <span>Total Balance</span>
          <button
            type="button"
            onClick={toggleHideBalance}
            title={hideBalance ? 'Show balance' : 'Hide balance'}
            aria-label={hideBalance ? 'Show balance' : 'Hide balance'}
            style={{
              background:     'none',
              border:         'none',
              color:          'var(--text3, rgba(240,246,255,0.5))',
              cursor:         'pointer',
              display:        'inline-flex',
              alignItems:     'center',
              justifyContent: 'center',
              padding:        '0 2px',
              transition:     'color 0.15s',
            }}
            onMouseEnter={e => { e.currentTarget.style.color = '#fff'; }}
            onMouseLeave={e => { e.currentTarget.style.color = 'var(--text3, rgba(240,246,255,0.5))'; }}
          >
            {hideBalance ? (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                <line x1="1" y1="1" x2="23" y2="23" />
              </svg>
            ) : (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            )}
          </button>
          <button
            onClick={onRefreshBalances}
            disabled={walletLoading}
            title="Refresh balance"
            style={{
              background: 'none',
              border:     'none',
              color:      'var(--text3)',
              cursor:     'pointer',
              fontSize:   '13px',
              padding:    '0 2px',
              opacity:    walletLoading ? 0.5 : 1,
            }}
          >
            {walletLoading ? '...' : '↻'}
          </button>
        </div>

        {/* Primary value in selected currency */}
        <div style={{
          fontSize:      '36px',
          fontWeight:    '800',
          letterSpacing: '-0.02em',
          color:         'white',
          marginBottom:  '4px',
          lineHeight:    1.1,
        }}>
          {hideBalance ? (
            '***'
          ) : (
            <>
              <span style={{ fontSize: '22px', fontWeight: '600', color: 'var(--text2)', verticalAlign: 'super', marginRight: '2px' }}>
                {getCurrencySymbol(currency)}
              </span>
              {fiatValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </>
          )}
        </div>
        <div style={{ fontSize: '12px', color: 'var(--text3)', fontWeight: '500', marginBottom: '4px' }}>
          {currency || 'USD'}
        </div>

        {/* ── ACTION BUTTONS ROW (Send, Receive, Swap, History) ── */}
        <div style={{
          display:       'flex',
          justifyContent:'space-around',
          alignItems:    'center',
          maxWidth:      '380px',
          margin:        '22px auto 0 auto',
          paddingTop:    '18px',
          borderTop:     '1px solid rgba(255,255,255,0.06)',
        }}>
          {/* Send */}
          <button
            onClick={() => onNavigateTab('send')}
            style={{
              display:       'flex',
              flexDirection: 'column',
              alignItems:    'center',
              gap:           '6px',
              background:    'none',
              border:        'none',
              cursor:        'pointer',
              color:         'white',
            }}
          >
            <div style={{
              width:          '48px',
              height:         '48px',
              borderRadius:   '50%',
              background:     'linear-gradient(135deg, rgba(163,230,53,0.2), rgba(163,230,53,0.08))',
              border:         '1px solid rgba(163,230,53,0.4)',
              display:        'flex',
              alignItems:     'center',
              justifyContent: 'center',
              fontSize:       '20px',
              color:          'var(--lime, #a3e635)',
              fontWeight:     '800',
              transition:     'transform 0.15s',
            }}>
              ↑
            </div>
            <span style={{ fontSize: '12px', fontWeight: '700' }}>Send</span>
          </button>

          {/* Receive */}
          <button
            onClick={onOpenReceive}
            style={{
              display:       'flex',
              flexDirection: 'column',
              alignItems:    'center',
              gap:           '6px',
              background:    'none',
              border:        'none',
              cursor:        'pointer',
              color:         'white',
            }}
          >
            <div style={{
              width:          '48px',
              height:         '48px',
              borderRadius:   '50%',
              background:     'rgba(255,255,255,0.06)',
              border:         '1px solid var(--border2, rgba(255,255,255,0.15))',
              display:        'flex',
              alignItems:     'center',
              justifyContent: 'center',
              fontSize:       '20px',
              color:          'var(--cyan, #22d3ee)',
              fontWeight:     '800',
              transition:     'transform 0.15s',
            }}>
              ↓
            </div>
            <span style={{ fontSize: '12px', fontWeight: '700' }}>Receive</span>
          </button>

          {/* Swap */}
          <button
            onClick={() => onNavigateTab('swap')}
            style={{
              display:       'flex',
              flexDirection: 'column',
              alignItems:    'center',
              gap:           '6px',
              background:    'none',
              border:        'none',
              cursor:        'pointer',
              color:         'white',
            }}
          >
            <div style={{
              width:          '48px',
              height:         '48px',
              borderRadius:   '50%',
              background:     'rgba(255,255,255,0.06)',
              border:         '1px solid var(--border2, rgba(255,255,255,0.15))',
              display:        'flex',
              alignItems:     'center',
              justifyContent: 'center',
              fontSize:       '18px',
              color:          '#ffffff',
              fontWeight:     '800',
              transition:     'transform 0.15s',
            }}>
              ⇄
            </div>
            <span style={{ fontSize: '12px', fontWeight: '700' }}>Swap</span>
          </button>

          {/* History */}
          <button
            onClick={() => onNavigateTab('history')}
            style={{
              display:       'flex',
              flexDirection: 'column',
              alignItems:    'center',
              gap:           '6px',
              background:    'none',
              border:        'none',
              cursor:        'pointer',
              color:         'white',
            }}
          >
            <div style={{
              width:          '48px',
              height:         '48px',
              borderRadius:   '50%',
              background:     'rgba(255,255,255,0.06)',
              border:         '1px solid var(--border2, rgba(255,255,255,0.15))',
              display:        'flex',
              alignItems:     'center',
              justifyContent: 'center',
              fontSize:       '18px',
              color:          '#a78bfa',
              fontWeight:     '800',
              transition:     'transform 0.15s',
            }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                <path d="M3 3v5h5"/>
                <polyline points="12 7 12 12 15 15"/>
              </svg>
            </div>
            <span style={{ fontSize: '12px', fontWeight: '700' }}>History</span>
          </button>
        </div>
      </div>

      {/* ── APP FEATURES GRID (4 columns) ── */}
      <div style={{ marginBottom: '24px' }}>
        <div style={{
          fontSize:      '11px',
          fontWeight:    '700',
          textTransform: 'uppercase',
          letterSpacing: '0.06em',
          color:         'var(--text3, rgba(240,246,255,0.45))',
          marginBottom:  '10px',
        }}>
          App Features
        </div>

        <div style={{
          display:               'grid',
          gridTemplateColumns:   'repeat(4, 1fr)',
          gap:                   '8px',
        }}>
          {features.map(f => (
            <div
              key={f.key}
              onClick={f.onClick}
              style={{
                background:    'rgba(17, 30, 56, 0.55)',
                border:        '1px solid rgba(255, 255, 255, 0.08)',
                borderRadius:  '16px',
                padding:       '14px 4px',
                cursor:        'pointer',
                display:       'flex',
                flexDirection: 'column',
                alignItems:    'center',
                gap:           '8px',
                textAlign:     'center',
                position:      'relative',
              }}
            >
              {f.badge && (
                <span style={{
                  position:     'absolute',
                  top:          '6px',
                  right:        '6px',
                  background:   '#a3e635',
                  color:        '#050b14',
                  fontSize:     '8px',
                  fontWeight:   '800',
                  padding:      '1px 5px',
                  borderRadius: '999px',
                  lineHeight:   1.3,
                  letterSpacing:'0.3px',
                }}>
                  {f.badge}
                </span>
              )}
              {/* Simple uniform icon circle */}
              <div style={{
                width:          '42px',
                height:         '42px',
                borderRadius:   '50%',
                background:     'rgba(255, 255, 255, 0.05)',
                border:         '1px solid rgba(255, 255, 255, 0.08)',
                display:        'flex',
                alignItems:     'center',
                justifyContent: 'center',
                color:          '#ffffff',
                flexShrink:     0,
              }}>
                {f.icon}
              </div>

              {/* Simple uniform label — no neon colors */}
              <span style={{
                fontSize:   '11px',
                fontWeight: '600',
                color:      '#ffffff',
                lineHeight: 1.2,
              }}>
                {f.label}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* ── ASSETS LIST ── */}
      <div>
        <div style={{
          display:        'flex',
          alignItems:     'center',
          justifyContent: 'space-between',
          marginBottom:   '12px',
        }}>
          <span style={{
            fontSize:      '11px',
            fontWeight:    '700',
            textTransform: 'uppercase',
            letterSpacing: '0.06em',
            color:         'var(--text3, rgba(240,246,255,0.45))',
          }}>
            Assets
          </span>
          <button
            onClick={() => setShowAllTokensPage(true)}
            title="View all available tokens"
            aria-label="View all available tokens"
            style={{
              background: 'rgba(255,255,255,0.06)',
              border: '1px solid rgba(255,255,255,0.1)',
              borderRadius: '8px',
              color: '#a3e635',
              fontSize: '13px',
              fontWeight: '800',
              padding: '2px 9px',
              cursor: 'pointer',
              lineHeight: 1.3,
            }}
          >
            &gt;
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {/* 1. SOL — always first */}
          <AssetRow
            asset={solToken}
            hideBalance={hideBalance}
            currency={currency}
            currRate={currRate}
            onSelect={() => setDetailToken(solToken)}
          />

          {/* 2. USDC */}
          <AssetRow
            asset={usdcToken}
            hideBalance={hideBalance}
            currency={currency}
            currRate={currRate}
            onSelect={() => setDetailToken(usdcToken)}
          />

          {/* 3. USDT */}
          <AssetRow
            asset={usdtToken}
            hideBalance={hideBalance}
            currency={currency}
            currRate={currRate}
            onSelect={() => setDetailToken(usdtToken)}
          />

                  </div>
      </div>

      {showAllTokensPage && isActiveTab && (
        <div
          onClick={() => setShowAllTokensPage(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9998,
            background: 'rgba(5, 11, 20, 0.88)',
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
              maxWidth: '420px',
              maxHeight: '85vh',
              overflowY: 'auto',
              background: '#0b1426',
              border: '1px solid rgba(255,255,255,0.1)',
              borderRadius: '22px',
              padding: '20px',
              color: 'white',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div style={{ fontSize: '16px', fontWeight: '800' }}>All Available Tokens</div>
              <button
                onClick={() => setShowAllTokensPage(false)}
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
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {[solToken, usdcToken, usdtToken, ...moreTokens].map((t, idx) => (
                <AssetRow
                  key={t.mint || t.symbol || idx}
                  asset={t}
                  hideBalance={hideBalance}
                  currency={currency}
                  currRate={currRate}
                  onSelect={() => setDetailToken(t)}
                />
              ))}
            </div>
          </div>
        </div>
      )}

      {comingSoonFeature && (
        <div
          onClick={() => setComingSoonFeature(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(5, 11, 20, 0.8)',
            backdropFilter: 'blur(6px)',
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
              maxWidth: '320px',
              background: '#0b1426',
              border: '1px solid rgba(255,255,255,0.12)',
              borderRadius: '20px',
              padding: '24px 20px',
              textAlign: 'center',
              color: 'white',
            }}
          >
            <div style={{ fontSize: '18px', fontWeight: '800', marginBottom: '8px' }}>
              {comingSoonFeature}
            </div>
            <div style={{ fontSize: '13px', color: 'rgba(240,246,255,0.7)', marginBottom: '20px' }}>
              Coming Soon
            </div>
            <button
              onClick={() => setComingSoonFeature(null)}
              style={{
                width: '100%',
                padding: '10px 16px',
                borderRadius: '12px',
                border: 'none',
                background: '#a3e635',
                color: '#050b14',
                fontWeight: '700',
                fontSize: '14px',
                cursor: 'pointer',
              }}
            >
              OK
            </button>
          </div>
        </div>
      )}

      {detailToken && isActiveTab && (
        <TokenDetailModal
          token={detailToken}
          onClose={() => setDetailToken(null)}
          onSend={(t) => {
            if (onSelectToken) onSelectToken(t.symbol);
            onNavigateTab('send');
          }}
          onSwap={(t) => {
            if (onSelectToken) onSelectToken(t.symbol);
            onNavigateTab('swap');
          }}
        />
      )}
    </div>
  );
}

// ── AssetRow sub-component ───────────────────────────────────────────────────
function AssetRow({ asset, onSelect, hideBalance, currency = 'USD', currRate = 1 }) {
  const usdValue = (asset.balance || 0) * (asset.price || 0);
  const displayValue = usdValue * (currRate || 1);
  const unitPrice = (asset.price || 0) * (currRate || 1);
  const sym = getCurrencySymbol(currency);
  const formattedUnitPrice = unitPrice > 0
    ? `${sym}${unitPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: unitPrice < 0.01 ? 6 : (unitPrice < 1 ? 4 : 2) })}`
    : asset.name;

  return (
    <div
      onClick={onSelect}
      style={{
        display:        'flex',
        alignItems:     'center',
        justifyContent: 'space-between',
        padding:        '14px 16px',
        background:     'rgba(17,30,56,0.55)',
        border:         '1px solid var(--border, rgba(255,255,255,0.08))',
        borderRadius:   '16px',
        cursor:         'pointer',
        transition:     'background 0.2s',
      }}
    >
      {/* Left: logo + name */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
        {asset.logoURI ? (
          <img
            src={asset.logoURI}
            alt={asset.symbol}
            style={{ width: '36px', height: '36px', borderRadius: '50%', objectFit: 'cover' }}
            onError={(e) => { e.currentTarget.style.display = 'none'; }}
          />
        ) : (
          <div style={{
            width:          '36px',
            height:         '36px',
            borderRadius:   '50%',
            background:     'rgba(255,255,255,0.1)',
            display:        'flex',
            alignItems:     'center',
            justifyContent: 'center',
            fontSize:       '12px',
            fontWeight:     '700',
          }}>
            {asset.symbol.slice(0, 3)}
          </div>
        )}
        <div>
          <div style={{ fontWeight: '700', fontSize: '14px', color: 'white' }}>
            {asset.symbol}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '1px' }}>
            <span style={{ fontSize: '11.5px', fontWeight: '600', color: 'var(--text2, rgba(240,246,255,0.65))' }}>
              {formattedUnitPrice}
            </span>
            {typeof asset.change24h === 'number' && !Number.isNaN(asset.change24h) && (
              <span style={{ fontSize: '10.5px', fontWeight: '700', color: asset.change24h >= 0 ? '#4ade80' : '#f87171' }}>
                {asset.change24h >= 0 ? '+' : ''}{asset.change24h.toFixed(2)}%
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Right: balance + USD value */}
      <div style={{ textAlign: 'right' }}>
        <div style={{ fontWeight: '700', fontSize: '14px', color: 'white', fontFamily: 'var(--mono, monospace)' }}>
          {hideBalance ? '***' : parseFloat((asset.balance || 0).toFixed(4))}
        </div>
        <div style={{ fontSize: '11px', color: 'var(--text2, rgba(240,246,255,0.55))' }}>
          {hideBalance ? '***' : `${sym}${displayValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
        </div>
      </div>
    </div>
  );
}
