/**
 * coingeckoService.js
 *
 * CoinGecko API v3 integration for Wallet Token Detail, Price & Market Data,
 * Historical Charts, and Token Information.
 * Completely isolated from P2P/PajCash flows.
 */

const CG_BASE = 'https://api.coingecko.com/api/v3';
const SOL_MINT = 'So11111111111111111111111111111111111111112';

const infoCache = new Map();
const chartCache = new Map();
const CACHE_TTL_MS = 60_000;

function getHeaders() {
  const apiKey = import.meta.env.VITE_COINGECKO_API_KEY;
  const headers = { Accept: 'application/json' };
  if (apiKey && String(apiKey).trim()) {
    headers['x-cg-demo-api-key'] = String(apiKey).trim();
  }
  return headers;
}

/**
 * Fetch detailed token info + market data from CoinGecko by Solana mint address.
 */
export async function fetchTokenDetailByMint(mintAddress) {
  const mint = (mintAddress || '').trim();
  if (!mint) return null;

  const cached = infoCache.get(mint);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.data;
  }

  const url =
    mint === SOL_MINT
      ? `${CG_BASE}/coins/solana?localization=false&tickers=false&community_data=false&developer_data=false`
      : `${CG_BASE}/coins/solana/contract/${mint}?localization=false&tickers=false&community_data=false&developer_data=false`;

  const res = await fetch(url, { headers: getHeaders() });
  if (!res.ok) {
    throw new Error(`CoinGecko info error (${res.status})`);
  }
  const json = await res.json();

  const md = json.market_data || {};
  const result = {
    id: json.id,
    symbol: (json.symbol || '').toUpperCase(),
    name: json.name || '',
    image: json.image?.large || json.image?.small || null,
    description: (json.description?.en || '').replace(/<[^>]+>/g, '').trim(),
    categories: Array.isArray(json.categories) ? json.categories.filter(Boolean).slice(0, 4) : [],
    priceUsd: md.current_price?.usd ?? null,
    priceNgn: md.current_price?.ngn ?? null,
    change24h: md.price_change_percentage_24h ?? null,
    marketCapUsd: md.market_cap?.usd ?? null,
    volume24hUsd: md.total_volume?.usd ?? null,
    high24hUsd: md.high_24h?.usd ?? null,
    low24hUsd: md.low_24h?.usd ?? null,
    homepage: json.links?.homepage?.[0] || null,
  };

  infoCache.set(mint, { ts: Date.now(), data: result });
  return result;
}

/**
 * Fetch historical price points [timestamp, priceUsd] for a token.
 * @param {string} coinId - CoinGecko coin ID (e.g. 'solana', 'usd-coin')
 * @param {'1' | '7' | '30' | '365'} days
 */
export async function fetchTokenChart(coinId, days = '7') {
  if (!coinId) return [];
  const cacheKey = `${coinId}:${days}`;
  const cached = chartCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.data;
  }

  const url = `${CG_BASE}/coins/${encodeURIComponent(coinId)}/market_chart?vs_currency=usd&days=${days}`;
  const res = await fetch(url, { headers: getHeaders() });
  if (!res.ok) {
    throw new Error(`CoinGecko chart error (${res.status})`);
  }
  const json = await res.json();
  const prices = Array.isArray(json.prices) ? json.prices : [];

  chartCache.set(cacheKey, { ts: Date.now(), data: prices });
  return prices;
}
