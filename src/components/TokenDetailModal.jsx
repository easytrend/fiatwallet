import React, { useEffect, useMemo, useState } from 'react';
import { fetchTokenDetailByMint, fetchTokenChart, getKnownCoinIdByMint } from '../services/coingeckoService';

const TIMEFRAMES = [
  { label: '24H', days: '1' },
  { label: '7D', days: '7' },
  { label: '30D', days: '30' },
  { label: '1Y', days: '365' },
];

function formatCompactUsd(val) {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  if (val >= 1e9) return `$${(val / 1e9).toFixed(2)}B`;
  if (val >= 1e6) return `$${(val / 1e6).toFixed(2)}M`;
  if (val >= 1e3) return `$${(val / 1e3).toFixed(1)}K`;
  return `$${Number(val).toFixed(2)}`;
}

export default function TokenDetailModal({ token, onClose, onSend, onSwap }) {
  const [detail, setDetail] = useState(null);
  const [loadingInfo, setLoadingInfo] = useState(true);
  const [infoError, setInfoError] = useState(null);

  const [days, setDays] = useState('1');
  const [chartPoints, setChartPoints] = useState([]);
  const [loadingChart, setLoadingChart] = useState(false);
  const [copiedMint, setCopiedMint] = useState(false);

  const mint = token?.mint || 'So11111111111111111111111111111111111111112';
  const effectiveCoinId = detail?.id || getKnownCoinIdByMint(mint);

  useEffect(() => {
    let cancelled = false;
    setLoadingInfo(true);
    setInfoError(null);
    fetchTokenDetailByMint(mint)
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch((err) => {
        if (!cancelled) setInfoError(err.message || 'Unable to load token details');
      })
      .finally(() => {
        if (!cancelled) setLoadingInfo(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mint]);

  useEffect(() => {
    if (!effectiveCoinId) return;
    let cancelled = false;
    setLoadingChart(true);
    fetchTokenChart(effectiveCoinId, days)
      .then((pts) => {
        if (!cancelled && Array.isArray(pts) && pts.length > 0) {
          setChartPoints(pts);
        }
      })
      .catch(() => {
        // Keep existing chart points on transient error instead of breaking UI
      })
      .finally(() => {
        if (!cancelled) setLoadingChart(false);
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveCoinId, days]);

  const svgData = useMemo(() => {
    if (!chartPoints || chartPoints.length < 2) return null;
    const vals = chartPoints.map((p) => p[1]);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || max * 0.01 || 1;
    const W = 320;
    const H = 110;
    const coords = vals.map((v, i) => {
      const x = (i / (vals.length - 1)) * W;
      const y = H - ((v - min) / span) * (H - 16) - 8;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const linePath = `M ${coords.join(' L ')}`;
    const areaPath = `${linePath} L ${W},${H} L 0,${H} Z`;
    const isUp = vals[vals.length - 1] >= vals[0];
    return { linePath, areaPath, isUp, min, max };
  }, [chartPoints]);

  const displayPriceUsd = detail?.priceUsd ?? token?.price ?? 0;
  const change24h = detail?.change24h;
  const isPositive = change24h === null || change24h === undefined ? true : change24h >= 0;
  const strokeColor = svgData ? (svgData.isUp ? '#a3e635' : '#f87171') : '#a3e635';

  const handleCopyMint = () => {
    navigator.clipboard?.writeText(mint).then(() => {
      setCopiedMint(true);
      setTimeout(() => setCopiedMint(false), 1500);
    }).catch(() => {});
  };

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(5, 11, 20, 0.82)',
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
          maxHeight: '90vh',
          overflowY: 'auto',
          background: '#0b1426',
          border: '1px solid rgba(255,255,255,0.1)',
          borderRadius: '22px',
          padding: '20px',
          color: 'white',
          boxShadow: '0 24px 60px rgba(0,0,0,0.6)',
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            {(detail?.image || token?.logoURI) && (
              <img
                src={detail?.image || token?.logoURI}
                alt={token?.symbol}
                style={{ width: '36px', height: '36px', borderRadius: '50%' }}
              />
            )}
            <div>
              <div style={{ fontSize: '16px', fontWeight: '800' }}>{detail?.name || token?.name || token?.symbol}</div>
              <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.5)' }}>{token?.symbol} · Powered by CoinGecko</div>
            </div>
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

        {/* Price & 24h Change */}
        <div style={{ marginBottom: '14px' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '28px', fontWeight: '800', letterSpacing: '-0.5px' }}>
              ${Number(displayPriceUsd).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: displayPriceUsd < 1 ? 6 : 2 })}
            </span>
            {change24h !== null && change24h !== undefined && (
              <span
                style={{
                  fontSize: '12px',
                  fontWeight: '700',
                  padding: '3px 8px',
                  borderRadius: '999px',
                  background: isPositive ? 'rgba(163, 230, 53, 0.14)' : 'rgba(248, 113, 113, 0.14)',
                  color: isPositive ? '#a3e635' : '#f87171',
                }}
              >
                {isPositive ? '+' : ''}{change24h.toFixed(2)}% (24h)
              </span>
            )}
          </div>
          {detail?.priceNgn != null && (
            <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.55)', marginTop: '2px' }}>
              ≈ ₦{Number(detail.priceNgn).toLocaleString(undefined, { maximumFractionDigits: 2 })} NGN
            </div>
          )}
        </div>

        {/* Historical Chart */}
        <div
          style={{
            background: 'rgba(255,255,255,0.025)',
            border: '1px solid rgba(255,255,255,0.07)',
            borderRadius: '14px',
            padding: '12px',
            marginBottom: '14px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <span style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)', fontWeight: '600' }}>PRICE HISTORY</span>
            <div style={{ display: 'flex', gap: '4px' }}>
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf.days}
                  onClick={() => setDays(tf.days)}
                  style={{
                    padding: '4px 8px',
                    fontSize: '11px',
                    fontWeight: '700',
                    borderRadius: '6px',
                    border: 'none',
                    cursor: 'pointer',
                    background: days === tf.days ? '#a3e635' : 'rgba(255,255,255,0.06)',
                    color: days === tf.days ? '#050b14' : 'rgba(255,255,255,0.65)',
                  }}
                >
                  {tf.label}
                </button>
              ))}
            </div>
          </div>

          {svgData ? (
            <svg viewBox="0 0 320 110" style={{ width: '100%', height: '110px', display: 'block', opacity: loadingChart ? 0.55 : 1, transition: 'opacity 0.15s' }}>
              <defs>
                <linearGradient id="cgAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={strokeColor} stopOpacity="0.28" />
                  <stop offset="100%" stopColor={strokeColor} stopOpacity="0.0" />
                </linearGradient>
              </defs>
              <path d={svgData.areaPath} fill="url(#cgAreaGrad)" />
              <path d={svgData.linePath} fill="none" stroke={strokeColor} strokeWidth="2.2" strokeLinejoin="round" />
            </svg>
          ) : loadingChart ? (
            <div style={{ height: '110px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '12px', color: 'rgba(255,255,255,0.45)' }}>
              Loading chart...
            </div>
          ) : (
            <div style={{ height: '110px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '12px', color: 'rgba(255,255,255,0.4)' }}>
              {infoError ? 'Chart unavailable for this token' : 'No historical chart data'}
            </div>
          )}
        </div>

        {/* Market Stats */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '14px' }}>
          <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: '10px', padding: '10px' }}>
            <div style={{ fontSize: '10.5px', color: 'rgba(255,255,255,0.5)' }}>Market Cap</div>
            <div style={{ fontSize: '13px', fontWeight: '700', marginTop: '2px' }}>{formatCompactUsd(detail?.marketCapUsd)}</div>
          </div>
          <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: '10px', padding: '10px' }}>
            <div style={{ fontSize: '10.5px', color: 'rgba(255,255,255,0.5)' }}>24h Volume</div>
            <div style={{ fontSize: '13px', fontWeight: '700', marginTop: '2px' }}>{formatCompactUsd(detail?.volume24hUsd)}</div>
          </div>
        </div>

        {/* Token Info */}
        {(detail?.description || detail?.categories?.length > 0) && (
          <div style={{ background: 'rgba(255,255,255,0.025)', borderRadius: '12px', padding: '12px', marginBottom: '14px' }}>
            {detail.categories?.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: detail.description ? '8px' : 0 }}>
                {detail.categories.map((cat) => (
                  <span key={cat} style={{ fontSize: '10px', padding: '2px 7px', borderRadius: '999px', background: 'rgba(163,230,53,0.1)', color: '#a3e635' }}>
                    {cat}
                  </span>
                ))}
              </div>
            )}
            {detail.description && (
              <p style={{ fontSize: '11.5px', color: 'rgba(255,255,255,0.68)', lineHeight: '1.45', margin: 0 }}>
                {detail.description.length > 220 ? `${detail.description.slice(0, 220)}…` : detail.description}
              </p>
            )}
          </div>
        )}

        {/* Mint Address */}
        <div
          onClick={handleCopyMint}
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: '11px',
            color: 'rgba(255,255,255,0.55)',
            background: 'rgba(255,255,255,0.03)',
            padding: '8px 12px',
            borderRadius: '10px',
            marginBottom: '16px',
            cursor: 'pointer',
          }}
        >
          <span style={{ fontFamily: 'monospace' }}>
            {mint.slice(0, 6)}...{mint.slice(-6)}
          </span>
          <span style={{ color: '#a3e635', fontWeight: '700' }}>{copiedMint ? 'Copied!' : 'Copy Mint'}</span>
        </div>

        {/* Quick Actions */}
        <div style={{ display: 'flex', gap: '10px' }}>
          <button
            onClick={() => {
              onClose();
              if (onSend) onSend(token);
            }}
            style={{
              flex: 1,
              padding: '12px',
              borderRadius: '12px',
              border: '1px solid rgba(255,255,255,0.14)',
              background: 'rgba(255,255,255,0.06)',
              color: 'white',
              fontWeight: '700',
              fontSize: '13px',
              cursor: 'pointer',
            }}
          >
            Send
          </button>
          <button
            onClick={() => {
              onClose();
              if (onSwap) onSwap(token);
            }}
            style={{
              flex: 1,
              padding: '12px',
              borderRadius: '12px',
              border: 'none',
              background: '#a3e635',
              color: '#050b14',
              fontWeight: '800',
              fontSize: '13px',
              cursor: 'pointer',
            }}
          >
            Swap
          </button>
        </div>
      </div>
    </div>
  );
}
