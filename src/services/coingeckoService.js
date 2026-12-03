/**
 * coingeckoService.js
 *
 * CoinGecko API v3 integration (Main + Onchain/GeckoTerminal fallback)
 * for Wallet Token Detail, Price & Market Data, Historical Charts, and Token Info.
 * Completely isolated from P2P/PajCash flows.
 */

const CG_BASE = 'https://api.coingecko.com/api/v3';
const SOL_MINT = 'So11111111111111111111111111111111111111112';

const KNOWN_MINT_TO_CG_ID = {
  [SOL_MINT]: 'solana',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': 'usd-coin',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB': 'tether',
  'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263': 'bonk',
  'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN': 'jupiter-exchange-solana',
  '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R': 'raydium',
  'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm': 'dogwifcoin',
  'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3': 'pyth-network',
};

export function getKnownCoinIdByMint(mintAddress) {
  return KNOWN_MINT_TO_CG_ID[(mintAddress || '').trim()] || null;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const infoCache = new Map();
const chartCache = new Map();
const CACHE_TTL_MS = 120_000;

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
 * Falls back to CoinGecko Onchain API for long-tail SPL tokens.
 */
export async function fetchTokenDetailByMint(mintAddress) {
  const mint = (mintAddress || '').trim();
  if (!mint) return null;

  const cached = infoCache.get(mint);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.data;
  }

  // 1. Try main CoinGecko endpoint (includes description, NGN price, categories)
  try {
    const url =
      mint === SOL_MINT
        ? `${CG_BASE}/coins/solana?localization=false&tickers=false&community_data=false&developer_data=false`
        : `${CG_BASE}/coins/solana/contract/${mint}?localization=false&tickers=false&community_data=false&developer_data=false`;

    const res = await fetchWithTimeout(url, { headers: getHeaders() }, 5000);
    if (res.ok) {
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
  } catch (_) {}

  // 2. Fallback to CoinGecko Onchain (GeckoTerminal) for long-tail Solana tokens
  const onchainUrl = `${CG_BASE}/onchain/networks/solana/tokens/${mint}`;
  const res2 = await fetchWithTimeout(onchainUrl, { headers: getHeaders() }, 5000);
  if (!res2.ok) {
    throw new Error(`CoinGecko info error (${res2.status})`);
  }
  const json2 = await res2.json();
  const attr = json2?.data?.attributes || {};
  const result2 = {
    id: attr.coingecko_coin_id || null,
    symbol: (attr.symbol || '').toUpperCase(),
    name: attr.name || '',
    image: attr.image_url || null,
    description: '',
    categories: ['Solana On-Chain'],
    priceUsd: attr.price_usd != null ? Number(attr.price_usd) : null,
    priceNgn: null,
    change24h: null,
    marketCapUsd: attr.fdv_usd != null ? Number(attr.fdv_usd) : (attr.market_cap_usd != null ? Number(attr.market_cap_usd) : null),
    volume24hUsd: attr.volume_usd?.h24 != null ? Number(attr.volume_usd.h24) : null,
    high24hUsd: null,
    low24hUsd: null,
    homepage: null,
  };
  infoCache.set(mint, { ts: Date.now(), data: result2 });
  return result2;
}

/**
 * Fetch historical price points [timestamp, priceUsd] for a token.
 * @param {string} coinId - CoinGecko coin ID (e.g. 'solana', 'usd-coin')
 * @param {'1' | '7' | '30' | '365'} days
 */
export async function fetchTokenChart(coinId, days = '1') {
  if (!coinId) return [];
  const cacheKey = `${coinId}:${days}`;
  const cached = chartCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.data;
  }

  const url = `${CG_BASE}/coins/${encodeURIComponent(coinId)}/market_chart?vs_currency=usd&days=${days}`;
  const res = await fetchWithTimeout(url, { headers: getHeaders() }, 5000);
  if (!res.ok) {
    throw new Error(`CoinGecko chart error (${res.status})`);
  }
  const json = await res.json();
  const prices = Array.isArray(json.prices) ? json.prices : [];

  chartCache.set(cacheKey, { ts: Date.now(), data: prices });
  return prices;
}
