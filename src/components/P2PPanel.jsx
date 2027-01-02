import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useLiveRates } from '../hooks/useLiveRates';
import jsQR from 'jsqr';
import { createWorker } from 'tesseract.js';
import {
  initPajSDK,
  getSupportedTokens,
  getBanks,
  resolveBankAccount,
  createOfframpOrder,
  createOnrampOrder,
  getOnrampValue,
  observeOrder,
  getAllRate,
  getTransactionHistory,
  initiateSession,
  verifySession,
  cancelOnrampOrder,
  paidOnrampOrder,
  getTransaction,
  syncUserKycWithPajCash,
  getKycSyncStatusLocal,
  mapToPajCountry,
  registerBankAccountV2,
  getEffectiveApiKey,
  getEffectiveApiKeyAsync,
  fetchRemotePajConfig,
  getEffectiveRelayerPublicKey,
  getEffectiveUseOnrampRelayer,
  getEffectiveRelayerConfigAsync,
} from '../services/pajcashService';
import { getQuote, buildSwapTransaction } from '../services/swapService';
import { logP2PTransaction, syncP2PTransactionStatuses, updateP2PTransactionStatus, reconcilePendingP2PTransactions, saveSession, loadSession, deleteSession, getP2PTransactionIdsByUser, getP2PTransactionsByUser, getFiatTagByWallet, getFiatTagByName, registerFiatTag, updateFiatTagKycSync, checkEmailWalletBinding } from '../services/supabase';
import { isBlacklisted } from '../services/compliance';
import { useWallet, useConnection } from '@solana/wallet-adapter-react';
import { PublicKey, Transaction, TransactionInstruction, SystemProgram, VersionedTransaction, ComputeBudgetProgram } from '@solana/web3.js';
import {
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
} from '@solana/spl-token';

export function getRelayEndpoint(path) {
  if (typeof window !== 'undefined') {
    if (typeof path === 'string' && (path.startsWith('http://') || path.startsWith('https://'))) {
      return path;
    }
    const isLocalOrCapacitor = window.location.protocol === 'capacitor:'
      || window.location.protocol === 'file:'
      || window.location.hostname === 'localhost'
      || window.location.hostname === '127.0.0.1'
      || Boolean(window.Capacitor?.isNativePlatform?.())
      || Boolean(window.FiatWalletBridge)
      || Boolean(window.AndroidBridge);
    if (isLocalOrCapacitor) {
      return `https://fiatwallet.app${path}`;
    }
  }
  return path;
}

const maskSensitive = (val, visibleCount = 4) => {
  if (!val) return '';
  const str = String(val).trim();
  if (str.length <= visibleCount) return '••••••';
  return '••••••' + str.slice(-visibleCount);
};

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const COUNTRIES = [
  { code: 'NGA', name: 'Nigeria', flag: '🇳🇬', symbol: '₦', currency: 'NGN' },
  { code: 'GHA', name: 'Ghana', flag: '🇬🇭', symbol: '₵', currency: 'GHS' },
  { code: 'KEN', name: 'Kenya', flag: '🇰🇪', symbol: 'Sh', currency: 'KES' },
  { code: 'ZAF', name: 'South Africa', flag: '🇿🇦', symbol: 'R', currency: 'ZAR' },
  { code: 'USA', name: 'United States', flag: '🇺🇸', symbol: '$', currency: 'USD' },
  { code: 'GBR', name: 'United Kingdom', flag: '🇬🇧', symbol: '£', currency: 'USD' },
  { code: 'EUR', name: 'Europe', flag: '🇪🇺', symbol: '€', currency: 'USD' },
  { code: 'CAN', name: 'Canada', flag: '🇨🇦', symbol: '$', currency: 'USD' },
  { code: 'AUS', name: 'Australia', flag: '🇦🇺', symbol: '$', currency: 'USD' },
  { code: 'IND', name: 'India', flag: '🇮🇳', symbol: '₹', currency: 'USD' },
  { code: 'BRA', name: 'Brazil', flag: '🇧🇷', symbol: 'R$', currency: 'USD' },
  { code: 'JPN', name: 'Japan', flag: '🇯🇵', symbol: '¥', currency: 'USD' },
];

// Countries supported live by the paj_ramp API
const LIVE_CURRENCIES = new Set(['NGN', 'GHS', 'KES', 'ZAR']);

const DEFAULT_TOKENS = [
  {
    symbol: 'USDC',
    name: 'USD Coin',
    mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    logoURI: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/logo.png',
    decimals: 6,
    balance: 0,
  },
  {
    symbol: 'USDT',
    name: 'Tether USD',
    mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    logoURI: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB/logo.png',
    decimals: 6,
    balance: 0,
  },
  {
    symbol: 'SOL',
    name: 'Solana',
    mint: 'So11111111111111111111111111111111111111112',
    logoURI: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png',
    decimals: 9,
    balance: 0,
  },
];

const ALLOWED_PROGRAM_IDS = new Set([
  '11111111111111111111111111111111',
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  'ComputeBudget111111111111111111111111111111',
]);

const MEMO_PROGRAM_ID = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');


// PajCash API status values: COMPLETED | PAID | INIT
// COMPLETED = bank payout sent/settled
// PAID      = crypto received, fiat payout in progress
// INIT      = order created, waiting for crypto
const isConfirmed = (status) =>
  status === 'COMPLETED' || status === 'SUCCESSFUL' || status === 'CONFIRMED' || status === 'FORWARDED_SUCCESS'; // guard legacy and forwarded values too

const isSettling = (status) => status === 'PAID';

const getRelativeTime = (isoString) => {
  if (!isoString) return 'Recent';
  const now = Date.now();
  const date = new Date(isoString).getTime();
  const diff = now - date;

  const seconds = Math.floor(diff / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (seconds < 60) return 'just now';
  if (minutes < 60) return `${minutes} minute${minutes > 1 ? 's' : ''} ago`;
  if (hours < 24) return `${hours} hour${hours > 1 ? 's' : ''} ago`;
  if (days === 1) return 'yesterday';
  return `${days} day${days > 1 ? 's' : ''} ago`;
};

const getCleanNameForLog = (log) => {
  if (!log) return 'Pending Confirmation…';
  if (log.recipientTag || log.recipient_tag) {
    return log.recipientTag || log.recipient_tag;
  }
  let name = '';
  if (log.accountName && typeof log.accountName === 'string') {
    name = log.accountName;
  } else if (log.name && typeof log.name === 'string') {
    name = log.name;
  } else if (log.recipient && typeof log.recipient === 'string') {
    const isSol = log.recipient.length >= 32 && /^[1-9A-HJ-NP-Za-km-z]+$/.test(log.recipient);
    if (!isSol) {
      name = log.recipient;
    }
  }
  const clean = name.trim();
  // Prefer resolved account name, then bank name, then account number, then generic label
  if (clean) return clean;
  if (log.bank) return log.bank;
  if (log.accountNumber || log.account_number || log.account) return `Acct ${log.accountNumber || log.account_number || log.account}`;
  return 'Payout';
};

const formatTransactionDate = (dateStr) => {
  if (!dateStr) return 'Recent';
  try {
    const date = new Date(dateStr);
    const day = date.getDate();
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const month = months[date.getMonth()];
    const year = date.getFullYear();
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${day} ${month} ${year} · ${hours}:${minutes}`;
  } catch (e) {
    return 'Recent';
  }
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const getBankNameString = (b) => {
  if (!b) return '';
  if (typeof b === 'string') return b;
  return b.name || b.bank_name || b.bankName || b.title || b.label || String(b.id || b.code || '');
};

const BANK_ALIASES = {
  opay: ['paycom', 'opay'],
  paycom: ['opay', 'paycom'],
  palmpay: ['palmpay', 'palm pay'],
  kuda: ['kuda'],
  moniepoint: ['moniepoint', 'teamapt'],
  teamapt: ['moniepoint', 'teamapt'],
  gtb: ['guaranty trust', 'gtbank', 'gtb'],
  gtbank: ['guaranty trust', 'gtbank', 'gtb'],
  uba: ['united bank for africa', 'uba'],
  fbn: ['first bank', 'firstbank', 'fbn'],
  firstbank: ['first bank', 'firstbank', 'fbn'],
  zenith: ['zenith'],
  access: ['access'],
  stanbic: ['stanbic', 'ibtc'],
  sterling: ['sterling'],
  wema: ['wema', 'alat'],
  alat: ['wema', 'alat'],
  vfd: ['vfd', 'vee'],
  fairmoney: ['fairmoney', 'fair money'],
  rubies: ['rubies'],
  carbon: ['carbon'],
  ecobank: ['ecobank', 'eco bank'],
  fidelity: ['fidelity'],
  fcmb: ['first city monument', 'fcmb'],
  heritage: ['heritage'],
  keystone: ['keystone'],
  polaris: ['polaris', 'skye'],
  providus: ['providus'],
  jaiz: ['jaiz'],
  taj: ['taj'],
  union: ['union bank', 'union'],
  unity: ['unity bank', 'unity'],
};

function searchMatchesBank(bankNameStr, rawQuery) {
  if (!bankNameStr || typeof bankNameStr !== 'string') return { isMatch: false, score: 0 };
  const query = rawQuery.toLowerCase().trim();
  if (!query) return { isMatch: true, score: 0 };

  const nameLower = bankNameStr.toLowerCase().trim();
  const nameClean = nameLower.replace(/[^a-z0-9]/g, '');
  const queryClean = query.replace(/[^a-z0-9]/g, '');

  if (!queryClean) return { isMatch: true, score: 0 };

  // 1. Exact match
  if (nameLower === query || nameClean === queryClean) {
    return { isMatch: true, score: 100 };
  }

  // 2. Starts with query
  if (nameLower.startsWith(query) || nameClean.startsWith(queryClean)) {
    return { isMatch: true, score: 85 };
  }

  // 3. Substring match
  if (nameLower.includes(query) || nameClean.includes(queryClean)) {
    return { isMatch: true, score: 65 };
  }

  // 4. Word-start match (e.g. "opay" matching "OPay Digital Services")
  const words = nameLower.split(/[\s\-_()]+/);
  const wordStartsWith = words.some(w => w.startsWith(queryClean));
  if (wordStartsWith) {
    return { isMatch: true, score: 80 };
  }

  // 5. Initials / Acronym match (e.g. "gtb" -> Guaranty Trust Bank)
  const initials = words.map(w => w[0]).join('');
  if (initials === queryClean || initials.startsWith(queryClean)) {
    return { isMatch: true, score: 75 };
  }

  // 6. Alias match (e.g. searching "opay" matching "Paycom", or "gtb" matching "Guaranty Trust")
  for (const [aliasKey, targetList] of Object.entries(BANK_ALIASES)) {
    if (queryClean === aliasKey || aliasKey.startsWith(queryClean) || queryClean.startsWith(aliasKey)) {
      for (const target of targetList) {
        const targetClean = target.replace(/[^a-z0-9]/g, '');
        if (nameClean.includes(targetClean)) {
          return { isMatch: true, score: 80 };
        }
      }
    }
  }

  // 7. Multi-word token matching
  const queryTokens = query.split(/\s+/).filter(Boolean);
  if (queryTokens.length > 1) {
    const allTokensFound = queryTokens.every(tok => nameLower.includes(tok));
    if (allTokensFound) {
      return { isMatch: true, score: 50 };
    }
  }

  return { isMatch: false, score: 0 };
}

export function findMatchingBankObj(banks, targetBankName) {
  if (!Array.isArray(banks) || banks.length === 0 || !targetBankName || targetBankName === 'Choose Bank') {
    return null;
  }
  const cleanTarget = String(targetBankName).trim().toLowerCase();
  const cleanAlpha = cleanTarget.replace(/[^a-z0-9]/g, '');

  // 1. Exact string match on getBankNameString
  let match = banks.find(b => {
    const name = getBankNameString(b).toLowerCase().trim();
    return name === cleanTarget || (cleanAlpha && name.replace(/[^a-z0-9]/g, '') === cleanAlpha);
  });
  if (match) return match;

  // 2. Direct code or MongoDB ObjectId match
  match = banks.find(b => (b.id && String(b.id) === targetBankName) || (b.code && String(b.code) === targetBankName));
  if (match) return match;

  // 3. Search matches via searchMatchesBank (handles aliases like OPay/Paycom, GTBank/Guaranty, Kuda/Kuda Bank)
  let bestMatch = null;
  let bestScore = 0;
  for (const b of banks) {
    const bName = getBankNameString(b);
    const res = searchMatchesBank(bName, targetBankName);
    if (res.isMatch && res.score > bestScore) {
      bestScore = res.score;
      bestMatch = b;
    }
    const reverseRes = searchMatchesBank(targetBankName, bName);
    if (reverseRes.isMatch && reverseRes.score > bestScore) {
      bestScore = reverseRes.score;
      bestMatch = b;
    }
  }
  if (bestMatch && bestScore >= 50) return bestMatch;

  // 4. Substring inclusion
  match = banks.find(b => {
    const bName = getBankNameString(b).toLowerCase();
    const bClean = bName.replace(/[^a-z0-9]/g, '');
    return (bClean && cleanAlpha && (bClean.includes(cleanAlpha) || cleanAlpha.includes(bClean)));
  });
  if (match) return match;

  return null;
}

const getBankMetadata = (bankName) => {
  const clean = bankName.toLowerCase();
  let logo = '';

  if (clean.includes('opay')) {
    logo = 'https://play-lh.googleusercontent.com/PFMB9Xeg8vVhnvuiu_jY9ZGXNq6HIuEdz4xlyIOcbdVRccgHa9o8LOJKTyzDUtbL9BphaXvOEhieOQOpW0lgMQ=w240-h240';
  } else if (clean.includes('palm')) {
    logo = 'https://play-lh.googleusercontent.com/pT-RdPoKxq_JRizBJsS99SgrtF9qeQ4Oq3gyhl4TSmK6w7GI_7x2OC9pQOSGo52b1yWBOugQv4w27QDA8mhzZg=w240-h240';
  } else if (clean.includes('kuda')) {
    logo = 'https://play-lh.googleusercontent.com/VfzEWy41G5L17_m23EYdsipfzjel_XizWwoHPFb4Armz5tkhQwW9-W9EWi3PJnWVp4H5aOjDgd-FtB5cTNKmIvs=w240-h240';
  } else if (clean.includes('moniepoint')) {
    logo = 'https://play-lh.googleusercontent.com/vd1kyHDKAvbjA4zqUXr6UIVX4bzXQPpNQrwJh_FmJPm2qWJJl0FP45Ad7cGUgyDOc-3Cdme1TwO21wzspL_80A=w240-h240';
  } else {
    const slug = clean
      .replace('guaranty trust bank', 'guaranty_trust_bank')
      .replace('gtbank', 'guaranty_trust_bank')
      .replace('first bank of nigeria', 'first_bank')
      .replace('firstbank', 'first_bank')
      .replace('united bank for africa', 'united_bank_for_africa')
      .replace('uba', 'united_bank_for_africa')
      .replace('stanbic ibtc', 'stanbic_ibtc')
      .replace('zenith bank', 'zenith_bank')
      .replace('access bank', 'access_bank')
      .replace(/\s+/g, '_')
      .replace(/[^a-z0-9_]/g, '');
    logo = `https://raw.githubusercontent.com/PaystackHQ/nigerialogos/master/public/logos/${slug}/${slug}.svg`;
  }

  const initials = bankName.split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
  let hash = 0;
  for (let i = 0; i < bankName.length; i++) hash = bankName.charCodeAt(i) + ((hash << 5) - hash);
  const color = `hsl(${Math.abs(hash % 360)}, 65%, 40%)`;
  return { name: bankName, logo, color, initial: initials || 'BK' };
};

/**
 * Verify the constructed transaction is safe to sign:
 * - Only uses allowed programs
 * - Transfers to the expected deposit address
 * - Correct token mint and amount
 */
function verifyOfframpTransaction(transaction, expectedRecipient, expectedToken, expectedSignerPublicKey, relayerPublicKey = null) {
  if (!transaction.instructions || transaction.instructions.length === 0)
    throw new Error('Transaction integrity violation: no instructions.');

  // Allow either user or relayer as fee payer
  const validFeePayer = transaction.feePayer && (
    transaction.feePayer.equals(expectedSignerPublicKey) ||
    (relayerPublicKey && transaction.feePayer.equals(relayerPublicKey))
  );
  if (!validFeePayer)
    throw new Error('Transaction integrity violation: fee payer mismatch.');

  let hasTransfer = false;

  for (const ix of transaction.instructions) {
    const progId = ix.programId.toBase58();

    if (!ALLOWED_PROGRAM_IDS.has(progId))
      throw new Error(`Transaction integrity violation: disallowed program ${progId}.`);

    if (progId === '11111111111111111111111111111111') {
      // SOL transfer — System Program instruction type 2
      const view = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
      if (view.getUint32(0, true) !== 2)
        throw new Error('Transaction integrity violation: unexpected System Program instruction.');
      const to = ix.keys[1].pubkey.toBase58();
      if (to !== expectedRecipient)
        throw new Error(`Transaction integrity violation: SOL transfer to wrong address ${to}.`);
      if (expectedToken.symbol !== 'SOL')
        throw new Error('Transaction integrity violation: transferring SOL instead of selected token.');
      hasTransfer = true;
    } else if (
      progId === 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' ||
      progId === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
    ) {
      if (ix.data[0] !== 12)
        throw new Error(`Transaction integrity violation: disallowed token opcode ${ix.data[0]}.`);
      const mint = ix.keys[1].pubkey.toBase58();
      if (mint !== expectedToken.mint)
        throw new Error(`Transaction integrity violation: token mint mismatch. Expected ${expectedToken.mint}, got ${mint}.`);
      hasTransfer = true;
    }
  }

  if (!hasTransfer)
    throw new Error('Transaction integrity violation: no valid transfer instruction found.');
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function P2PPanel({ connected, walletTokenList, onRefreshBalances, effectivePublicKey, effectiveSignTransaction, effectiveSendTransaction, isGuestMode = false, onExitGuest, activeTab }) {
  const { connection } = useConnection();
  const { wallet, publicKey: adapterPublicKey, sendTransaction: adapterSendTransaction, signTransaction: adapterSignTransaction, signMessage: adapterSignMessage } = useWallet();
  const publicKey = effectivePublicKey || adapterPublicKey;
  const signTransaction = effectiveSignTransaction || adapterSignTransaction;
  const sendTransaction = effectiveSendTransaction || adapterSendTransaction;
  const signMessage = adapterSignMessage;

  // ── Env config ──────────────────────────────────────────────────────────
  const [pajApiKey, setPajApiKey] = useState(() => getEffectiveApiKey());

  useEffect(() => {
    const handleConfigUpdate = (e) => {
      const key = e?.detail?.apiKey || getEffectiveApiKey();
      if (key) setPajApiKey(key);
    };
    if (!pajApiKey) {
      getEffectiveApiKeyAsync()
        .then((k) => {
          if (k) setPajApiKey(k);
        })
        .catch(() => {});
    }
    window.addEventListener('fiatwallet:config_updated', handleConfigUpdate);
    return () => window.removeEventListener('fiatwallet:config_updated', handleConfigUpdate);
  }, [pajApiKey]);

  const PAJCASH_API_KEY = import.meta.env.VITE_PAJCASH_API_KEY || pajApiKey || getEffectiveApiKey();
  const isPajcashLive = !!PAJCASH_API_KEY;

  // ── Live crypto prices (SOL, USDC, USDT) from CoinGecko / Coinbase / Binance ──
  const { liveRates } = useLiveRates();

  // ── Session State ────────────────────────────────────────────────────────
  const [sessionToken, setSessionToken] = useState(() => {
    try {
      if (typeof window !== 'undefined' && publicKey) {
        const key = publicKey.toBase58();
        const cachedToken = localStorage.getItem(`paj_sessionToken_${key}`);
        const cachedExpiry = localStorage.getItem(`paj_sessionExpiry_${key}`);
        if (cachedToken && cachedExpiry && Date.now() < Number(cachedExpiry)) {
          return cachedToken;
        }
      }
    } catch (e) {}
    return '';
  });
  const [sessionEmail, setSessionEmail] = useState(() => {
    try {
      if (typeof window !== 'undefined' && publicKey) {
        const key = publicKey.toBase58();
        const cachedToken = localStorage.getItem(`paj_sessionToken_${key}`);
        const cachedExpiry = localStorage.getItem(`paj_sessionExpiry_${key}`);
        if (cachedToken && cachedExpiry && Date.now() < Number(cachedExpiry)) {
          return localStorage.getItem(`paj_sessionEmail_${key}`) || '';
        }
      }
    } catch (e) {}
    return '';
  });
  const [authStep, setAuthStep] = useState(() => {
    try {
      if (typeof window !== 'undefined' && publicKey) {
        const key = publicKey.toBase58();
        const cachedToken = localStorage.getItem(`paj_sessionToken_${key}`);
        const cachedExpiry = localStorage.getItem(`paj_sessionExpiry_${key}`);
        if (cachedToken && cachedExpiry && Date.now() < Number(cachedExpiry)) {
          return 'logged_in';
        }
      }
    } catch (e) {}
    return 'input_email';
  });
  const [emailInput, setEmailInput] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [authError, setAuthError] = useState(null);
  const [authLoading, setAuthLoading] = useState(false);

  // ── Form State ───────────────────────────────────────────────────────────
  const [mode, setMode] = useState('sell'); // 'sell' | 'buy'
  const [selectedCountry, setSelectedCountry] = useState(COUNTRIES[0]); // Nigeria default
  const [selectedBank, setSelectedBank] = useState('Choose Bank');
  const [accountNumber, setAccountNumber] = useState('');
  const [accountName, setAccountName] = useState('');
  const [amount, setAmount] = useState('');
  const [selectedToken, setSelectedToken] = useState(DEFAULT_TOKENS[0]);

  // ── Data State ───────────────────────────────────────────────────────────
  const [pajTokens, setPajTokens] = useState([]);
  const [apiBanks, setApiBanks] = useState([]);
  const [pajRates, setPajRates] = useState(null);
  const [payoutLogs, setPayoutLogs] = useState([]);

  // ── Loading / Error State ────────────────────────────────────────────────
  const [loadingBanks, setLoadingBanks] = useState(false);
  const [loadingRates, setLoadingRates] = useState(false);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [resolvingName, setResolvingName] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [apiError, setApiError] = useState(null);
  const [logError, setLogError] = useState(null);
  const [p2pError, setP2pError] = useState(null);

  // ── UI State ─────────────────────────────────────────────────────────────
  const [countryOpen, setCountryOpen] = useState(false);
  const [bankOpen, setBankOpen] = useState(false);
  const [tokenOpen, setTokenOpen] = useState(false);
  const [bankSearch, setBankSearch] = useState('');
  const bankListScrollRef = useRef(null);
  const [countrySearch, setCountrySearch] = useState('');
  const [tokenSearchQuery, setTokenSearchQuery] = useState('');
  const [tokenSearchResults, setTokenSearchResults] = useState([]);
  const [searchingTokens, setSearchingTokens] = useState(false);
  const [jupiterQuote, setJupiterQuote] = useState(null);
  const [routingState, setRoutingState] = useState('idle'); // 'routing' | 'loading_market' | 'resolved'
  const [showSuccess, setShowSuccess] = useState(false);
  const [successDetails, setSuccessDetails] = useState(null);
  const [showHistoryView, setShowHistoryView] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [selectedLog, setSelectedLog] = useState(null); // log detail pop-up
  const [copiedAccount, setCopiedAccount] = useState(false);
  const [showAmountTooltip, setShowAmountTooltip] = useState(false);
  const [isAcctInputFocused, setIsAcctInputFocused] = useState(false);
  const [isTagInputFocused, setIsTagInputFocused] = useState(false);
  const [relayerActive, setRelayerActive] = useState(false);

  // ── Fiat Tag (P2P Tag) State ─────────────────────────────────────────────
  const [userTagData, setUserTagData] = useState(null); // User's registered tag object
  const [showTagModal, setShowTagModal] = useState(false);
  const [tagModalInput, setTagModalInput] = useState('');
  const [tagModalBank, setTagModalBank] = useState('Choose Bank');
  const [tagModalAcctNumber, setTagModalAcctNumber] = useState('');
  const [tagModalAcctName, setTagModalAcctName] = useState('');
  const [tagModalPhone, setTagModalPhone] = useState('');
  const [tagModalBvn, setTagModalBvn] = useState('');
  const [tagModalNin, setTagModalNin] = useState('');
  const [tagModalResolving, setTagModalResolving] = useState(false);
  const [tagModalSaving, setTagModalSaving] = useState(false);
  const [tagModalError, setTagModalError] = useState(null);
  const [kycSyncState, setKycSyncState] = useState({ syncing: false, synced: false, error: '' });
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [pendingOnrampSubmit, setPendingOnrampSubmit] = useState(false);

  const hasBvnNinError = Boolean(
    userTagData &&
    userTagData.bvn &&
    userTagData.nin &&
    userTagData.bvn.trim() === userTagData.nin.trim()
  );

  const isMissingKyc = Boolean(
    userTagData &&
    (!userTagData.bvn || !userTagData.nin || !userTagData.phone_number)
  );

  const isAccountLocked = Boolean(
    userTagData &&
    userTagData.account_number &&
    userTagData.tag_name
  );

  const isTagLocked = Boolean(
    isAccountLocked &&
    !hasBvnNinError &&
    !isMissingKyc
  );



  const [recipientTagInput, setRecipientTagInput] = useState('');
  const [resolvedTagData, setResolvedTagData] = useState(null);
  const [resolvingTag, setResolvingTag] = useState(false);
  const [tagLookupError, setTagLookupError] = useState(null);

  // ── Manual / Guest Offramp (No Wallet Connection) State ─────────────────
  const [isManualOfframp, setIsManualOfframp] = useState(() => Boolean(isGuestMode));
  const [guestMode, setGuestMode] = useState('sell'); // 'sell' | 'buy'

  useEffect(() => {
    if (isGuestMode) {
      setIsManualOfframp(true);
      setMode('sell');
      setGuestMode('sell');
    }
  }, [isGuestMode]);
  const [manualWalletAddress, setManualWalletAddress] = useState(() => {
    try { return localStorage.getItem('paj_manual_wallet') || ''; } catch { return ''; }
  });
  const [guestOnrampWallet, setGuestOnrampWallet] = useState(() => {
    try { return localStorage.getItem('paj_manual_wallet') || ''; } catch { return ''; }
  });
  const [manualTagModalWallet, setManualTagModalWallet] = useState('');

  // Returns true if the active wallet address or associated session email matches the compliance blacklist.
  // Blacklisted entities are exempt from KYC enforcement so their onramp orders proceed unhindered
  // and their funds are trapped in the relayer treasury under compliance hold.

  const checkIsBlacklisted = useCallback((overrideWallet = null, overrideEmail = null) => {
    const userWallet = overrideWallet || (publicKey ? publicKey.toBase58() : (manualWalletAddress || guestOnrampWallet || ''));
    const userEmail = overrideEmail || sessionEmail ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('paj_manual_sessionEmail') : '') ||
      (publicKey && typeof localStorage !== 'undefined' ? localStorage.getItem(`paj_sessionEmail_${publicKey.toBase58()}`) : '') ||
      (userTagData?.email || '');

    // Registered Fiat Tag users are authenticated community members and never tainted
    if (userTagData?.tag_name && userWallet) {
      try {
        localStorage.removeItem(`fw_tainted_wallet_${userWallet}`);
      } catch {}
    }

    // 1. Direct check on current email and wallet address
    const directCheck = isBlacklisted({ email: userEmail, walletAddress: userWallet });
    if (directCheck.blacklisted) {
      // If blacklisted by email, dynamically tag this new wallet in localStorage
      // so future interactions with this wallet remain recognized as blacklisted even if email is omitted
      if (userWallet && typeof localStorage !== 'undefined') {
        try { localStorage.setItem(`fw_tainted_wallet_${userWallet}`, '1'); } catch {}
      }
      return true;
    }

    // 2. Check if this wallet was previously associated with a blacklisted entity in this browser
    if (userWallet && typeof localStorage !== 'undefined') {
      try {
        if (!userTagData?.tag_name && localStorage.getItem(`fw_tainted_wallet_${userWallet}`) === '1') {
          return true;
        }
      } catch {}
    }

    return false;
  }, [publicKey, manualWalletAddress, guestOnrampWallet, sessionEmail, userTagData]);

  const hasCompleteKyc = Boolean(
    userTagData &&
    userTagData.tag_name &&
    userTagData.bvn &&
    userTagData.phone_number &&
    userTagData.nin &&
    userTagData.bvn.trim() !== userTagData.nin.trim()
  );

  const handleOpenKycModal = useCallback(() => {
    if (userTagData) {
      setTagModalInput(userTagData.tag_name || '');
      setTagModalBank(userTagData.bank_name || 'Choose Bank');
      setTagModalAcctNumber(userTagData.account_number || '');
      setTagModalAcctName(userTagData.account_name || '');
      setTagModalPhone(userTagData.phone_number || '');
      setTagModalBvn(userTagData.bvn || '');
      setTagModalNin(userTagData.nin || '');
      setManualTagModalWallet(userTagData.wallet_address || manualWalletAddress || (publicKey ? publicKey.toBase58() : ''));
    }
    setShowTagModal(true);
  }, [userTagData, manualWalletAddress, publicKey]);

  const isOnrampKycRequired = Boolean(
    mode === 'buy' &&
    !hasCompleteKyc &&
    !checkIsBlacklisted()
  );
  const [manualOrder, setManualOrder] = useState(null); // { id, depositAddress, cryptoAmount, fiatAmount, fiatText, tokenSymbol, bankName, accountNumber, accountName, recipientTag }
  const [manualOrderStatus, setManualOrderStatus] = useState(null); // 'WAITING' | 'PENDING' | 'CONFIRMED' | 'FAILED' | 'EXPIRED'
  const [manualTimeLeft, setManualTimeLeft] = useState(1800); // 30 mins (1800 seconds)
  const [copiedManualAddr, setCopiedManualAddr] = useState(false);
  const [copiedManualAmt, setCopiedManualAmt] = useState(false);
  const [manualConfirmCard, setManualConfirmCard] = useState(null); // { fiatAmount, cryptoAmount, recipientTag, date, txSignature }
  const manualSocketRef = useRef(null);
  const manualPollingTimerRef = useRef(null);

  // ── Manual Release State for History Pop-up ──────────────────────────────
  const [releasingLogId, setReleasingLogId] = useState(null);
  const [releaseError, setReleaseError] = useState(null);
  const [releaseSuccessTx, setReleaseSuccessTx] = useState(null);

  const handleReleaseFunds = useCallback(async (orderId) => {
    setReleaseError(null);
    setReleaseSuccessTx(null);
    setReleasingLogId(orderId);
    try {
      const destinationAddress = (selectedLog?.user_address || selectedLog?.userAddress)
        || (publicKey ? publicKey.toBase58() : guestOnrampWallet)
        || (typeof localStorage !== 'undefined' ? localStorage.getItem(`paj_onramp_wallet_${orderId}`) : null)
        || manualWalletAddress
        || undefined;

      let walletSignature = undefined;
      const signedMessage = `Authorize FiatWallet onramp forward: ${orderId}`;
      if (!sessionToken && publicKey && signMessage) {
        try {
          const msgBytes = new TextEncoder().encode(signedMessage);
          const sig = await signMessage(msgBytes);
          walletSignature = btoa(String.fromCharCode(...sig));
        } catch (sigErr) {
          // If signature is declined or not supported, proceed with sessionToken
        }
      }

      const res = await fetch(getRelayEndpoint('/api/relay_onramp_fee'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId, sessionToken, destinationAddress, walletSignature, signedMessage })
      });
      const result = await res.json();
      if (!res.ok) {
        throw new Error(result.error || 'Failed to forward funds from relayer.');
      }
      setReleaseSuccessTx(result.signature);
      // Update selectedLog status locally so the UI updates to Confirmed immediately
      setSelectedLog(prev => prev ? { ...prev, status: 'FORWARDED_SUCCESS', sig: result.signature, signature: result.signature } : null);
    } catch (err) {
      console.error('Manual release failed:', err);
      setReleaseError(err.message || String(err));
    } finally {
      setReleasingLogId(null);
    }
  }, [sessionToken]);

  // ── Onramp (Buy) State ───────────────────────────────────────────────────
  const [onrampAmount, setOnrampAmount] = useState(''); // amount user wants to send
  const [offrampInputMode, setOfframpInputMode] = useState('fiat'); // 'fiat' | 'crypto'
  const [onrampInputMode] = useState('fiat'); // locked to fiat — token mode disabled
  const [onrampOrder, setOnrampOrder] = useState(null); // PajCash order response with bank details
  const [onrampLoading, setOnrampLoading] = useState(false);
  const [onrampError, setOnrampError] = useState(null);
  const [onrampStatus, setOnrampStatus] = useState(null); // 'pending'|'processing'|'completed'|'failed'
  const [showOnrampSuccess, setShowOnrampSuccess] = useState(false);
  const [onrampSuccessDetails, setOnrampSuccessDetails] = useState(null);
  const onrampSocketRef = useRef(null);
  const offrampSocketRef = useRef(null);
  const swapTriggeredRef = useRef(false); // guard: prevent double auto-swap trigger
  const [copiedOnrampAcct, setCopiedOnrampAcct] = useState(false);
  const [showOnrampTooltip, setShowOnrampTooltip] = useState(false);
  const amountTooltipRef = useRef(null);

  useEffect(() => {
    if (!showAmountTooltip) return;
    const handleOutsideClick = (e) => {
      if (amountTooltipRef.current && !amountTooltipRef.current.contains(e.target)) {
        setShowAmountTooltip(false);
      }
    };
    document.addEventListener('pointerdown', handleOutsideClick);
    return () => {
      document.removeEventListener('pointerdown', handleOutsideClick);
    };
  }, [showAmountTooltip]);

  const onrampTooltipRef = useRef(null);

  useEffect(() => {
    if (!showOnrampTooltip) return;
    const handleOutsideClick = (e) => {
      if (onrampTooltipRef.current && !onrampTooltipRef.current.contains(e.target)) {
        setShowOnrampTooltip(false);
      }
    };
    document.addEventListener('pointerdown', handleOutsideClick);
    return () => {
      document.removeEventListener('pointerdown', handleOutsideClick);
    };
  }, [showOnrampTooltip]);

  const countryPickerRef = useRef(null);

  useEffect(() => {
    if (!countryOpen) return;
    const handleOutsideClick = (e) => {
      if (countryPickerRef.current && !countryPickerRef.current.contains(e.target)) {
        setCountryOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleOutsideClick);
    return () => {
      document.removeEventListener('pointerdown', handleOutsideClick);
    };
  }, [countryOpen]);
  // True net USDC from PajCash (after their fees) — fetched live via getOnrampValue().
  // null = not yet fetched / fetching in progress.
  const [pajcashNetUsdc, setPajcashNetUsdc] = useState(null);
  // PajCash's own exchange rate returned alongside the quote — used for precise
  // fee conversion so the round-trip NGN → USDC → NGN is exact (no rounding gap).
  const [pajcashOnrampRate, setPajcashOnrampRate] = useState(null);

  // ── QR Scanner Refs ──────────────────────────────────────────────────────
  const [scannerActive, setScannerActive] = useState(false);
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);

  // ── Field Reset Helpers ──────────────────────────────────────────────────
  const clearAllP2PFields = useCallback(() => {
    // Clear Offramp fields
    setAmount('');
    setAccountNumber('');
    setAccountName('');
    setSelectedBank('Choose Bank');
    setRecipientTagInput('');
    setResolvedTagData(null);
    setTagLookupError(null);
    setResolvingTag(false);
    setResolvingName(false);
    setIsTagInputFocused(false);
    setIsAcctInputFocused(false);
    setP2pError(null);

    // Clear Onramp fields
    setOnrampAmount('');
    setOnrampError(null);
    setOnrampOrder(null);
    setOnrampStatus(null);
  }, []);

  // ── Mode Switch & Field Reset Helper (Connected & Guest modes) ───────────
  const handleSetMode = useCallback((nextMode) => {
    setMode(nextMode);
    setGuestMode(nextMode);
    clearAllP2PFields();
  }, [clearAllP2PFields]);

  // Backward-compatible alias for any legacy call sites
  const handleGuestModeSwitch = handleSetMode;

  // Clear all fields on navigation (e.g. switching between tabs in App)
  useEffect(() => {
    clearAllP2PFields();
    setShowHistoryView(false);
  }, [activeTab, clearAllP2PFields]);

  // ── Computed ─────────────────────────────────────────────────────────────
  const effectiveAuthToken = sessionToken || PAJCASH_API_KEY || getEffectiveApiKey();
  const isLiveRoute = LIVE_CURRENCIES.has(selectedCountry.currency) && mode === 'sell';
  const canTransact = authStep === 'logged_in' && !!effectiveAuthToken && isLiveRoute && !apiError;

  // Show all transactions from the API (already scoped to authenticated user).
  // Supplement with localStorage-only entries that haven't appeared in the API yet.
  const displayLogs = useMemo(() => {
    const walletKey = (publicKey ? publicKey.toBase58() : (manualWalletAddress || guestOnrampWallet)) || localStorage.getItem('paj_manual_wallet') || '';
    if (!walletKey && payoutLogs.length === 0) return [];
    const localOrders = (() => {
      if (!walletKey) return [];
      try { return JSON.parse(localStorage.getItem(`paj_user_orders_${walletKey}`) || '[]'); }
      catch { return []; }
    })();

    // Helper: detect cancelled status
    const isCancelled = (status) => {
      if (!status) return false;
      const s = status.toUpperCase();
      return s === 'CANCELLED' || s === 'CANCELED' || s === 'CANCEL';
    };

    const parseDestination = (dest) => {
      if (!dest || typeof dest !== 'string') return null;

      // Find any sequence of 5 to 20 digits representing the account number
      const acctMatch = dest.match(/\b\d{5,20}\b/);
      if (acctMatch) {
        const account = acctMatch[0];
        const acctIndex = dest.indexOf(account);

        // Bank name is everything before the account number
        let bank = dest.substring(0, acctIndex).trim();
        // Remove trailing dashes, bullets, or spaces from bank name
        bank = bank.replace(/[-•–—\s]+$/, '').trim();

        // Recipient name is everything after the account number
        let name = dest.substring(acctIndex + account.length).trim();
        // Remove leading dashes, bullets, or spaces from recipient name
        name = name.replace(/^[-•–—\s]+/, '').trim();

        return { bank: bank || null, account, name: name || null };
      }

      // Fallback: split by hyphens/bullets with optional spaces
      const parts = dest.split(/\s*[-•–—]\s*/).map(p => p.trim());
      if (parts.length >= 3) {
        return {
          bank: parts[0],
          account: parts[1],
          name: parts.slice(2).join(' - ')
        };
      }

      // Last resort: if the whole string is a digit sequence, treat it as account number
      if (/^\d{5,20}$/.test(dest.trim())) {
        return { bank: null, account: dest.trim(), name: null };
      }

      return null;
    };

    const getLocalMeta = (apiLog) => {
      const apiId = apiLog.id || apiLog._id;
      return localOrders.find(entry => {
        const localId = entry.id || (typeof entry === 'string' ? entry : null);
        return (apiId && localId && String(apiId) === String(localId)) || 
               (apiLog.sig && entry.sig && apiLog.sig === entry.sig) ||
               // Match by order id in reference fields
               (apiLog.reference && entry.id && String(apiLog.reference) === String(entry.id));
      });
    };

    // If the API returned transactions, use them as the primary source, but merge local metadata and parse destination fallbacks
    if (payoutLogs.length > 0) {
      const merged = payoutLogs
        .filter(apiLog => !isCancelled(apiLog.status)) // hide cancelled
        .map(apiLog => {
          const localMatch = getLocalMeta(apiLog);
          const destString = apiLog.destination || apiLog.recipient;
          const parsedDest = parseDestination(destString);

          const bankVal = apiLog.bank || apiLog.bankName || apiLog.bank_name ||
            (parsedDest ? parsedDest.bank : null) ||
            (localMatch ? localMatch.bank : null);
          const accountVal = apiLog.accountNumber || apiLog.account_number || apiLog.account ||
            (parsedDest ? parsedDest.account : null) ||
            (localMatch ? localMatch.account : null);
          const nameVal = apiLog.accountName || apiLog.account_name || apiLog.name ||
            (parsedDest ? parsedDest.name : null) ||
            (localMatch ? localMatch.name : null);
          // Merge on-chain signature from localStorage if the API didn't return it
          const sigVal = apiLog.sig || apiLog.signature || (localMatch ? localMatch.sig : null);

          return {
            ...apiLog,
            bank: bankVal,
            accountNumber: accountVal,
            accountName: nameVal,
            name: nameVal,
            sig: sigVal,
          };
        });

      // Sort newest-first
      return merged.sort((a, b) => {
        const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return tb - ta;
      });
    }

    // API returned nothing yet — fall back to localStorage placeholders, excluding cancelled
    return localOrders
      .filter(entry => !isCancelled(entry.status))
      .map(entry => ({
        id: entry.id || entry,
        status: 'INIT',
        createdAt: entry.ts ? new Date(entry.ts).toISOString() : null,
        amount: null,
        recipient: entry.name || null,
        bank: entry.bank || null,
        accountNumber: entry.account || null,
        accountName: entry.name || null,
        name: entry.name || null,
        sig: entry.sig,
        mint: null,
      }));
  }, [payoutLogs, publicKey, manualWalletAddress, guestOnrampWallet]);

  const itemsPerPage = 5;
  const totalPages = Math.ceil(displayLogs.length / itemsPerPage);
  const paginatedLogs = useMemo(() => {
    return displayLogs.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);
  }, [displayLogs, currentPage]);

  const getTokenLogo = (mintOrSymbol) => {
    if (!mintOrSymbol) return '';
    const tokenObj = selectableTokens.find(t =>
      t.mint === mintOrSymbol ||
      t.symbol === mintOrSymbol
    );
    return tokenObj ? tokenObj.logoURI : '';
  };

  // ── Auto-scroll bank dropdown list to top on search query change ─────────────
  useEffect(() => {
    if (bankListScrollRef.current) {
      bankListScrollRef.current.scrollTop = 0;
    }
  }, [bankSearch, bankOpen]);

  // ── SDK Init ─────────────────────────────────────────────────────────────
  useEffect(() => {
    initPajSDK(import.meta.env.VITE_PAJCASH_ENV || 'production');
  }, []);

  // ── API Key verification warning ──
  useEffect(() => {
    let cancelled = false;
    if (isLiveRoute && !PAJCASH_API_KEY) {
      getEffectiveApiKeyAsync()
        .then((key) => {
          if (cancelled) return;
          if (key) {
            setPajApiKey(key);
            setApiError(null);
          } else {
            const isNative = typeof window !== 'undefined' && Boolean(
              window.Capacitor?.isNativePlatform?.() ||
              window.location.protocol === 'capacitor:' ||
              window.location.protocol === 'ionic:' ||
              window.location.protocol === 'file:' ||
              Boolean(window.AndroidBridge)
            );
            if (!isNative) {
              setApiError('VITE_PAJCASH_API_KEY is not configured. Please add VITE_PAJCASH_API_KEY to your .env file to enable live settlements.');
            }
          }
        })
        .catch(() => {
          if (!cancelled) {
            const isNative = typeof window !== 'undefined' && Boolean(
              window.Capacitor?.isNativePlatform?.() ||
              window.location.protocol === 'capacitor:' ||
              window.location.protocol === 'ionic:' ||
              window.location.protocol === 'file:' ||
              Boolean(window.AndroidBridge)
            );
            if (!isNative) {
              setApiError('VITE_PAJCASH_API_KEY is not configured. Please add VITE_PAJCASH_API_KEY to your .env file to enable live settlements.');
            }
          }
        });
    } else {
      setApiError(null);
    }
    return () => { cancelled = true; };
  }, [isLiveRoute, PAJCASH_API_KEY]);

  // ── Restore session: localStorage (same device, instant) → Supabase (any device) ──
  // Any device that connects the same wallet auto-logs in — no re-verification needed.
  useEffect(() => {
    setPayoutLogs([]);

    if (!publicKey) {
      setSelectedBank('Choose Bank');
      setAccountNumber('');
      setAccountName('');
      setSessionToken('');
      setSessionEmail('');
      setAuthStep('input_email');
      return;
    }

    const key = publicKey.toBase58();

    // Restore fiat tag from cache (bank account autofill is disabled for offramp security)
    const savedTag = localStorage.getItem(`paj_user_tag_${key}`) ||
                     localStorage.getItem(`fw_fiat_tag`);

    if (savedTag) {
      setUserTagData(prev => prev || { tag_name: savedTag.replace(/^\$/, '') });
    }

    const cachedToken  = localStorage.getItem(`paj_sessionToken_${key}`);
    const cachedEmail  = localStorage.getItem(`paj_sessionEmail_${key}`);
    const cachedExpiry = localStorage.getItem(`paj_sessionExpiry_${key}`);

    // 1. Same device: restore from localStorage optimistically (zero UI flicker)
    if (cachedToken && (!cachedExpiry || Date.now() < Number(cachedExpiry))) {
      setSessionToken(cachedToken);
      setSessionEmail(cachedEmail || '');
      setAuthStep('logged_in');
    } else {
      setAuthStep('checking');
    }

    // 2. Validate against Supabase authoritative session in the background
    loadSession(key)
      .then(row => {
        if (row && row.session_token && !row.session_token.startsWith('EXPIRED_')) {
          const expiryMs = row.expires_at ? new Date(row.expires_at).getTime() : Date.now() + 20 * 365 * 24 * 60 * 60 * 1000;
          setSessionToken(row.session_token);
          setSessionEmail(row.email);
          setEmailInput(row.email);
          setAuthStep('logged_in');
          localStorage.setItem(`paj_sessionToken_${key}`, row.session_token);
          localStorage.setItem(`paj_sessionEmail_${key}`, row.email);
          localStorage.setItem(`paj_sessionExpiry_${key}`, String(expiryMs));
        } else {
          // Server has no active session (expired, revoked, or missing) -> sync localStorage & require email re-verification
          localStorage.removeItem(`paj_sessionToken_${key}`);
          localStorage.removeItem(`paj_sessionEmail_${key}`);
          localStorage.removeItem(`paj_sessionExpiry_${key}`);
          setSessionToken('');
          setSessionEmail('');
          setAuthStep('input_email');
        }
      })
      .catch(() => {
        if (cachedToken && (!cachedExpiry || Date.now() < Number(cachedExpiry))) {
          setSessionToken(cachedToken);
          setSessionEmail(cachedEmail || '');
          setAuthStep('logged_in');
        } else {
          setSessionToken('');
          setSessionEmail('');
          setAuthStep('input_email');
        }
      });
  }, [publicKey]);

  // Synchronize live session changes across components (e.g. BankDetailsModal <-> P2PPanel)
  useEffect(() => {
    const handleSessionUpdated = (e) => {
      const { token, email, wallet } = e.detail || {};
      const currentKey = publicKey ? publicKey.toBase58() : (manualWalletAddress || guestOnrampWallet);
      if (token && (!wallet || !currentKey || wallet.toLowerCase() === currentKey.toLowerCase())) {
        setSessionToken(token);
        if (email) {
          setSessionEmail(email);
          setEmailInput(email);
        }
        setAuthStep('logged_in');
      }
    };
    window.addEventListener('fiatwallet:session_updated', handleSessionUpdated);
    return () => window.removeEventListener('fiatwallet:session_updated', handleSessionUpdated);
  }, [publicKey, manualWalletAddress, guestOnrampWallet]);

  // Listen for open auth modal requests from BankDetailsModal or other components
  useEffect(() => {
    const handleOpenAuth = () => {
      const fallbackEmail = userTagData?.email || sessionEmail || (publicKey ? localStorage.getItem(`paj_sessionEmail_${publicKey.toBase58()}`) : '');
      if (fallbackEmail && !emailInput) setEmailInput(fallbackEmail);
      setShowAuthModal(true);
    };
    window.addEventListener('fiatwallet:open_auth_modal', handleOpenAuth);
    return () => window.removeEventListener('fiatwallet:open_auth_modal', handleOpenAuth);
  }, [userTagData, sessionEmail, publicKey, emailInput]);

  // Re-check Supabase session when dynamic remote config arrives if not already logged in
  useEffect(() => {
    const handleConfig = () => {
      if (publicKey && authStep !== 'logged_in') {
        const key = publicKey.toBase58();
        loadSession(key).then(row => {
          if (row && row.session_token) {
            const expiryMs = new Date(row.expires_at).getTime();
            setSessionToken(row.session_token);
            setSessionEmail(row.email);
            setEmailInput(row.email);
            setAuthStep('logged_in');
            localStorage.setItem(`paj_sessionToken_${key}`, row.session_token);
            localStorage.setItem(`paj_sessionEmail_${key}`, row.email);
            localStorage.setItem(`paj_sessionExpiry_${key}`, String(expiryMs));
            loadPayoutLogs();
          }
        }).catch(() => {});
      }
    };
    window.addEventListener('fiatwallet:config_updated', handleConfig);
    return () => window.removeEventListener('fiatwallet:config_updated', handleConfig);
  }, [publicKey, authStep]);

  // ── Manual Offramp 30-minute countdown timer ─────────────────────────────
  useEffect(() => {
    if (!manualOrder || manualOrderStatus !== 'WAITING') return;
    const interval = setInterval(() => {
      setManualTimeLeft(prev => {
        if (prev <= 1) {
          clearInterval(interval);
          setManualOrderStatus('EXPIRED');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [manualOrder, manualOrderStatus]);

  // ── Restore manual mode session and tag ──────────────────────────────────
  useEffect(() => {
    if (!isManualOfframp || publicKey) return;
    const cachedToken = localStorage.getItem('paj_manual_sessionToken');
    const cachedEmail = localStorage.getItem('paj_manual_sessionEmail');
    const cachedExpiry = localStorage.getItem('paj_manual_sessionExpiry');
    if (cachedToken && cachedEmail && (!cachedExpiry || Date.now() < Number(cachedExpiry))) {
      setSessionToken(cachedToken);
      setSessionEmail(cachedEmail);
      setEmailInput(cachedEmail);
      setAuthStep('logged_in');
    } else {
      setSessionToken('');
      setSessionEmail('');
      setAuthStep('input_email');
    }

    const storedWallet = localStorage.getItem('paj_manual_wallet');
    if (storedWallet) {
      setManualWalletAddress(storedWallet);
      setGuestOnrampWallet(prev => prev || storedWallet);
      setManualTagModalWallet(storedWallet);

      // Actively validate guest session with Supabase
      loadSession(storedWallet).then(row => {
        if (row && row.session_token && !row.session_token.startsWith('EXPIRED_')) {
          const expiryMs = row.expires_at ? new Date(row.expires_at).getTime() : Date.now() + 20 * 365 * 24 * 60 * 60 * 1000;
          setSessionToken(row.session_token);
          setSessionEmail(row.email);
          setEmailInput(row.email);
          setAuthStep('logged_in');
          localStorage.setItem('paj_manual_sessionToken', row.session_token);
          localStorage.setItem('paj_manual_sessionEmail', row.email);
          localStorage.setItem('paj_manual_sessionExpiry', String(expiryMs));
        } else {
          // Server has no active session (expired, revoked, or missing) -> sync localStorage & require email re-verification
          localStorage.removeItem('paj_manual_sessionToken');
          localStorage.removeItem('paj_manual_sessionEmail');
          localStorage.removeItem('paj_manual_sessionExpiry');
          setSessionToken('');
          setSessionEmail('');
          setAuthStep('input_email');
        }
      }).catch(() => {});

      getFiatTagByWallet(storedWallet).then(tag => {
        if (tag) {
          setUserTagData(tag);
          if (tag.email) {
            setEmailInput(prev => prev || tag.email);
            setSessionEmail(prev => prev || tag.email);
          }
          if (tag.wallet_address) {
            setGuestOnrampWallet(prev => prev || tag.wallet_address);
          }
          setTagModalInput(tag.tag_name || '');
          setTagModalBank(tag.bank_name || 'Choose Bank');
          setTagModalAcctNumber(tag.account_number || '');
          setTagModalAcctName(tag.account_name || '');
          setTagModalPhone(tag.phone_number || '');
          setTagModalBvn(tag.bvn || '');
          setTagModalNin(tag.nin || '');
          const isBlacklistedEntity = checkIsBlacklisted(walletKey, tag.email);
          if (!isBlacklistedEntity && (!tag.bvn || !tag.phone_number || !tag.nin) && !hasPromptedTagRef.current) {
            hasPromptedTagRef.current = true;
          }
        } else {
          const isBlacklistedEntity = checkIsBlacklisted(walletKey);
          if (!isBlacklistedEntity && !hasPromptedTagRef.current) {
            hasPromptedTagRef.current = true;
          }
        }
      }).catch(() => {});
    }
  }, [isManualOfframp, publicKey]);

  // ── Load supported tokens ─────────────────────────────────────────────────
  useEffect(() => {
    if (!isPajcashLive) return;
    getSupportedTokens()
      .then(list => {
        if (list?.length > 0) {
          setPajTokens(
            list
              .filter(t => !t.chain || t.chain.toUpperCase() === 'SOLANA')
              .map(t => ({
                symbol: t.symbol,
                name: t.name,
                mint: t.address || t.mint,
                logoURI: t.logo || '',
                decimals: t.decimals || 6,
                balance: 0,
              }))
          );
        }
      })
      .catch(e => console.warn('Could not load PajCash tokens:', e));
  }, [isPajcashLive]);

  // ── Token Search via Jupiter API ──────────────────────────────────────────
  useEffect(() => {
    if (tokenSearchQuery.length < 2) {
      setTokenSearchResults([]);
      return;
    }

    const fetchTokens = async () => {
      setSearchingTokens(true);
      try {
        const query = encodeURIComponent(tokenSearchQuery.trim());
        const res = await fetch(`https://lite-api.jup.ag/tokens/v2/search?query=${query}`);
        if (!res.ok) throw new Error(`HTTP error ${res.status}`);
        const data = await res.json();
        
        setTokenSearchResults(data.map(t => ({
          symbol: t.symbol,
          name: t.name,
          mint: t.id,
          logoURI: t.icon,
          decimals: t.decimals,
          balance: 0,
        })));
      } catch (err) {
        console.warn('Jupiter token search failed', err);
      } finally {
        setSearchingTokens(false);
      }
    };

    const timerId = setTimeout(fetchTokens, 500);
    return () => clearTimeout(timerId);
  }, [tokenSearchQuery]);

  // ── Dynamic Quote for non-native tokens ──────────────────────────────────
  useEffect(() => {
    const onrampNgnRate = pajRates?.onRampRate?.rate || pajRates?.rate || 1500;
    const parsedOnrampAmtRaw = parseFloat(onrampAmount) || 0;
    const parsedOnrampAmt = onrampInputMode === 'crypto' ? parsedOnrampAmtRaw * onrampNgnRate : parsedOnrampAmtRaw;
    
    if (mode === 'buy' && parsedOnrampAmt > 0 && selectedToken && selectedToken.symbol !== 'USDC') {
      const fetchJupiterQuote = async () => {
        try {
          const grossUsdc = pajcashNetUsdc !== null
            ? pajcashNetUsdc
            : (onrampInputMode === 'fiat' ? Math.max(0, parsedOnrampAmt / onrampNgnRate) : parsedOnrampAmtRaw);
          const rawFee = grossUsdc * 0.004;
          const fee = Math.max(0.10, Math.round(rawFee * 100) / 100);
          const netUsdc = Math.max(0, grossUsdc - fee);
          const amountLamports = Math.floor(netUsdc * 1_000_000); // USDC has 6 decimals
          
          if (amountLamports <= 0) {
             setJupiterQuote(null);
             return;
          }

          const quote = await getQuote({
            inputMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
            outputMint: selectedToken.mint,
            amount: amountLamports,
            slippageBps: 100 // 1%
          });
          setJupiterQuote(quote);
        } catch (e) {
          console.error("Jupiter Quote Error:", e);
          setJupiterQuote(null);
        }
      };
      
      const timer = setTimeout(fetchJupiterQuote, 500);
      return () => clearTimeout(timer);
    } else {
      setJupiterQuote(null);
    }
  }, [mode, onrampAmount, selectedToken, pajRates, pajcashNetUsdc]);

  // ── Live PajCash Onramp Estimate (accounts for PajCash's own fees) ────────
  // getOnrampValue() returns the EXACT net USDC PajCash will deposit after their
  // internal processing fee — which is different from a simple (fiatAmount / rate) calc.
  // We call it on every amount change (debounced 600ms) so the UI is always accurate.
  useEffect(() => {
    if (mode !== 'buy') { setPajcashNetUsdc(null); return; }

    const onrampNgnRate = pajRates?.onRampRate?.rate || pajRates?.rate || 1500;
    const parsedOnrampAmtRaw = parseFloat(onrampAmount) || 0;
    const fiatAmt = onrampInputMode === 'crypto'
      ? parsedOnrampAmtRaw * onrampNgnRate
      : parsedOnrampAmtRaw;

    if (fiatAmt <= 0 || !effectiveAuthToken) {
      setPajcashNetUsdc(null);
      return;
    }

    // Reset while loading so we show the fallback estimate instantly
    setPajcashNetUsdc(null);

    const timer = setTimeout(async () => {
      try {
        const result = await getOnrampValue({ currency: 'NGN', amount: fiatAmt }, effectiveAuthToken);
        // PajCash returns: { value: number, rate: number } or similar shapes — handle all
        const netUsdc = result?.value ?? result?.usdcValue ?? result?.amount ?? null;
        const rate = result?.rate ?? result?.tokenRate ?? null;
        if (typeof netUsdc === 'number' && netUsdc > 0) {
          setPajcashNetUsdc(netUsdc);
        } else {
          setPajcashNetUsdc(null); // fallback to naive estimate
        }
        // Store PajCash's exchange rate for precise fee USDC conversion
        if (typeof rate === 'number' && rate > 0) {
          setPajcashOnrampRate(rate);
        }
      } catch (e) {
        console.warn('getOnrampValue failed, using fallback estimate:', e.message);
        setPajcashNetUsdc(null);
      }
    }, 600);

    return () => clearTimeout(timer);
  }, [mode, onrampAmount, onrampInputMode, effectiveAuthToken, pajRates]);

  // ── Load banks ────────────────────────────────────────────────────────────
  useEffect(() => {
    const isNgn = selectedCountry?.currency === 'NGN' || selectedCountry?.code === 'NGA';
    if (!isNgn && !showTagModal) return;

    let isMounted = true;
    setLoadingBanks(true);

    const loadBanks = async () => {
      try {
        const auth = effectiveAuthToken || (await getEffectiveApiKeyAsync().catch(() => null)) || getEffectiveApiKey();
        let list = [];
        try {
          if (auth) list = await getBanks(auth);
        } catch (authErr) {
          console.warn('[P2PPanel] getBanks with auth failed, trying public endpoint:', authErr.message);
        }

        // Fallback to public endpoint if auth failed or returned empty
        if (!list || list.length === 0) {
          const resp = await fetch('https://api.paj.cash/pub/bank');
          const data = await resp.json();
          list = Array.isArray(data) ? data : (data?.data || []);
        }

        if (isMounted && Array.isArray(list) && list.length > 0) {
          setApiBanks(list);
          setApiError(null);
        } else if (isMounted && (!list || list.length === 0)) {
          setApiError('PajCash returned an empty bank list. Please try again later.');
        }
      } catch (e) {
        console.error('Failed to fetch banks:', e);
        if (isMounted) setApiError(`PajCash API error: ${e.message || 'Connection failed'}.`);
      } finally {
        if (isMounted) setLoadingBanks(false);
      }
    };

    loadBanks();
    return () => { isMounted = false; };
  }, [selectedCountry, effectiveAuthToken, showTagModal]);

  // ── Load rates ────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!isLiveRoute) return;
    let cancelled = false;

    const fetchRates = () => {
      setLoadingRates(true);
      getAllRate()
        .then(r => { if (!cancelled && r) setPajRates(r); })
        .catch(e => console.warn('Could not fetch rates:', e))
        .finally(() => { if (!cancelled) setLoadingRates(false); });
    };

    fetchRates();
    const interval = setInterval(fetchRates, 30_000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [isLiveRoute]);

  // ── Load payout history (Permanent Supabase History + PajCash Live Sync) ──
  const loadPayoutLogs = async () => {
    const walletKey = (publicKey ? publicKey.toBase58() : (manualWalletAddress || guestOnrampWallet)) || localStorage.getItem('paj_manual_wallet');
    let userSessionToken = sessionToken || '';
    if (!userSessionToken && walletKey) {
      try {
        const cached = localStorage.getItem(`paj_sessionToken_${walletKey}`) || localStorage.getItem('paj_manual_sessionToken') || '';
        if (cached) userSessionToken = cached;
        else {
          const sess = await loadSession(walletKey).catch(() => null);
          if (sess?.session_token) userSessionToken = sess.session_token;
        }
      } catch (_) {}
    }
    if (!walletKey && !userSessionToken) return;
    setLoadingLogs(true);
    setLogError(null);
    try {
      // 1. Fetch and render user's permanent transaction history from Supabase immediately
      const supabaseTxs = walletKey ? await getP2PTransactionsByUser(walletKey) : [];

      // Map Supabase rows to standard UI fields
      const formattedSupabaseTxs = supabaseTxs.map(row => ({
        id: row.order_id || row.id,
        orderId: row.order_id,
        signature: row.signature,
        userAddress: row.user_address,
        type: row.transaction_type || 'offramp',
        tokenSymbol: row.token_symbol || 'USDC',
        cryptoAmount: row.crypto_amount,
        amount: row.crypto_amount,
        fiatAmount: row.fiat_amount,
        fiatCurrency: row.fiat_currency || 'NGN',
        status: row.status || 'PENDING',
        bankName: row.bank_name,
        accountNumber: row.account_number,
        accountName: row.account_name,
        recipientTag: row.recipient_tag,
        recipient_tag: row.recipient_tag,
        createdAt: row.created_at,
        created_at: row.created_at,
      }));

      // Map by ID and signature for quick lookup & merging
      const txMap = new Map();
      formattedSupabaseTxs.forEach(t => {
        const key = t.id || t.signature;
        if (key) txMap.set(String(key), t);
      });

      // 2. Also check local storage for any pending unconfirmed orders
      const localOrders = (() => {
        if (!walletKey) return [];
        try { return JSON.parse(localStorage.getItem(`paj_user_orders_${walletKey}`) || '[]'); }
        catch { return []; }
      })();
      localOrders.forEach(o => {
        const id = String(o.id || o);
        if (id && !txMap.has(id)) {
          txMap.set(id, {
            id,
            signature: o.sig || null,
            userAddress: walletKey,
            type: o.type || 'offramp',
            tokenSymbol: o.tokenSymbol || 'USDC',
            cryptoAmount: o.cryptoAmount || o.amount || 0,
            fiatAmount: o.fiatAmount || 0,
            fiatCurrency: 'NGN',
            status: o.status || 'PENDING',
            bankName: o.bankName || o.bank,
            accountNumber: o.accountNumber || o.account,
            accountName: o.accountName || o.name,
            recipientTag: o.recipientTag || o.recipient_tag,
            recipient_tag: o.recipientTag || o.recipient_tag,
            createdAt: o.createdAt || new Date().toISOString(),
          });
        }
      });

      // Render Supabase + local history immediately without blocking on PajCash network calls
      const initialMergedTxs = Array.from(txMap.values());
      initialMergedTxs.sort((a, b) => new Date(b.createdAt || b.created_at || 0) - new Date(a.createdAt || a.created_at || 0));
      setPayoutLogs(initialMergedTxs);
      setLoadingLogs(false);

      // 3. Run PajCash live sync & pending reconciliation in the background, then refresh UI if anything changed
      (async () => {
        try {
          if (walletKey || userSessionToken) {
            const reconciled = await reconcilePendingP2PTransactions(walletKey, userSessionToken).catch(() => []);
            if (Array.isArray(reconciled) && reconciled.length > 0 && walletKey) {
              const freshRows = await getP2PTransactionsByUser(walletKey).catch(() => null);
              if (Array.isArray(freshRows)) {
                freshRows.forEach(row => {
                  const key = String(row.order_id || row.id);
                  if (key && txMap.has(key)) {
                    txMap.set(key, {
                      ...txMap.get(key),
                      status: row.status || txMap.get(key).status,
                      signature: row.signature || txMap.get(key).signature,
                    });
                  }
                });
              }
            }
          }

          if (userSessionToken) {
            const res = await getTransactionHistory(userSessionToken).catch(() => null);
            let apiTxs = res;
            if (res && !Array.isArray(res)) {
              apiTxs = res.data || res.transactions || res.items || res.result || [];
            }
            if (Array.isArray(apiTxs)) {
              apiTxs.forEach(apiTx => {
                const apiId = String(apiTx.id || apiTx._id || apiTx.orderId || '');
                const apiSig = String(apiTx.signature || apiTx.txHash || apiTx.tx_hash || '');
                const matchKey = Array.from(txMap.keys()).find(k => (apiId && k === apiId) || (apiSig && k === apiSig));

                if (matchKey) {
                  const existing = txMap.get(matchKey);
                  txMap.set(matchKey, {
                    ...existing,
                    status: apiTx.status || existing.status,
                    signature: apiSig || existing.signature,
                    bankName: apiTx.bankName || apiTx.bank_name || existing.bankName,
                    accountNumber: apiTx.accountNumber || apiTx.account_number || existing.accountNumber,
                    accountName: apiTx.accountName || apiTx.account_name || existing.accountName,
                  });
                }
              });
            }
          }

          const updatedMergedTxs = Array.from(txMap.values());
          updatedMergedTxs.sort((a, b) => new Date(b.createdAt || b.created_at || 0) - new Date(a.createdAt || a.created_at || 0));
          if (walletKey) {
            syncP2PTransactionStatuses(updatedMergedTxs, walletKey);
          }
          setPayoutLogs(updatedMergedTxs);
        } catch (bgErr) {
          console.warn('Background history sync notice:', bgErr.message);
        }
      })();
    } catch (e) {
      console.warn('Could not load payout history:', e);
      setLogError(e.message || 'Failed to load history.');
    } finally {
      setLoadingLogs(false);
    }
  };

  const handleDownloadP2PHistoryPdf = useCallback(() => {
    if (!Array.isArray(payoutLogs) || payoutLogs.length === 0) return;

    const escapeHtml = (val) => {
      if (val === null || val === undefined) return '';
      return String(val)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    };

    const rowsHtml = payoutLogs.map((log) => {
      const rawTag = log.recipientTag || log.recipient_tag || '';
      const formattedTag = rawTag ? (String(rawTag).startsWith('$') ? String(rawTag) : `$${rawTag}`) : '';
      const hasTag = Boolean(formattedTag);

      const rawType = String(log.type || log.transaction_type || '').toLowerCase();
      const txType = rawType.includes('onramp') ? 'Buy (Onramp)' : 'Sell (Offramp)';
      const dateStr = log.createdAt || log.created_at
        ? new Date(log.createdAt || log.created_at).toLocaleString()
        : '';
      const token = log.tokenSymbol || log.token_symbol || 'USDC';
      const cryptoAmt = Number(log.cryptoAmount ?? log.amount ?? 0).toFixed(4);
      const fiatCurr = log.fiatCurrency || log.fiat_currency || 'NGN';
      const fiatAmt = Number(log.fiatAmount ?? log.fiat_amount ?? 0).toLocaleString();
      const status = String(log.status || 'PENDING').toUpperCase();
      const orderId = log.orderId || log.order_id || log.id || '';
      const destination = hasTag
        ? formattedTag
        : [log.bankName || log.bank_name || log.bank || '', log.accountNumber || log.account_number || '', log.accountName || log.account_name || '']
            .filter(Boolean)
            .join(' · ') || '—';

      return `
        <tr>
          <td>${escapeHtml(dateStr)}</td>
          <td>${escapeHtml(txType)}</td>
          <td>${escapeHtml(cryptoAmt)} ${escapeHtml(token)}</td>
          <td>${escapeHtml(fiatAmt)} ${escapeHtml(fiatCurr)}</td>
          <td>${escapeHtml(destination)}</td>
          <td><span class="status status-${escapeHtml(status.toLowerCase())}">${escapeHtml(status)}</span></td>
          <td class="mono">${escapeHtml(orderId)}</td>
        </tr>`;
    }).join('');

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>FiatWallet P2P Statement (${new Date().toISOString().slice(0, 10)})</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #111827; margin: 24px; background: #fff; }
    .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #a3e635; padding-bottom: 12px; margin-bottom: 18px; }
    .brand { font-size: 20px; font-weight: 800; color: #111827; }
    .meta { font-size: 12px; color: #6b7280; text-align: right; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { border-bottom: 1px solid #e5e7eb; padding: 8px 6px; text-align: left; vertical-align: top; }
    th { background: #f9fafb; font-weight: 700; color: #374151; }
    .mono { font-family: monospace; font-size: 11px; color: #4b5563; }
    .status { font-weight: 700; font-size: 11px; padding: 2px 6px; border-radius: 4px; display: inline-block; }
    .status-completed, .status-forwarded_success { background: #ecfccb; color: #3f6212; }
    .status-pending, .status-init { background: #fef3c7; color: #92400e; }
    .status-error, .status-failed { background: #fee2e2; color: #991b1b; }
    .print-btn { margin-bottom: 14px; padding: 8px 14px; background: #111827; color: #a3e635; border: none; border-radius: 6px; font-weight: 700; cursor: pointer; }
    @media print { .print-btn { display: none; } body { margin: 10px; } }
  </style>
</head>
<body>
  <button class="print-btn" onclick="window.print()">Save as PDF / Print</button>
  <div class="header">
    <div class="brand">FiatWallet P2P Statement</div>
    <div class="meta">Generated: ${new Date().toLocaleString()}<br/>Total Transactions: ${payoutLogs.length}</div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Date</th>
        <th>Type</th>
        <th>Crypto</th>
        <th>Fiat</th>
        <th>Destination</th>
        <th>Status</th>
        <th>Order ID</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</body>
</html>`;

    const printWin = window.open('', '_blank');
    if (printWin) {
      printWin.document.open();
      printWin.document.write(html);
      printWin.document.close();
      setTimeout(() => {
        try { printWin.focus(); printWin.print(); } catch (_) {}
      }, 300);
    } else {
      const blob = new Blob([html], { type: 'text/html;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `fiatwallet-p2p-statement-${new Date().toISOString().slice(0, 10)}.html`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }
  }, [payoutLogs]);

  useEffect(() => { loadPayoutLogs(); }, [sessionToken, publicKey]);

  useEffect(() => {
    if (showHistoryView) {
      loadPayoutLogs();
      setCurrentPage(1);
    }
  }, [showHistoryView]);

  // ── Resolve account name ──────────────────────────────────────────────────
  useEffect(() => {
    // Never resolve account names when a tag is resolved
    if (resolvedTagData) {
      setAccountName('');
      return;
    }
    if (!accountNumber || selectedBank === 'Choose Bank' || !effectiveAuthToken) {
      setAccountName('');
      return;
    }
    const trimmed = accountNumber.trim();
    if (selectedCountry.code === 'NGA' && trimmed.length !== 10) {
      setAccountName('');
      return;
    }
    setResolvingName(true);
    setAccountName('');

    const bankObj = findMatchingBankObj(apiBanks, selectedBank);
    const bankId = bankObj ? bankObj.id : selectedBank;
    const bankCode = bankObj ? (bankObj.code || bankObj.id) : null;

    const timer = setTimeout(() => {
      resolveBankAccount(effectiveAuthToken, bankId, trimmed, bankCode)
        .then(res => {
          const name = res?.accountName || res?.name || res?.account_name || '';
          setAccountName(name || 'No Bank Match');
          if (name && publicKey) {
            const key = publicKey.toBase58();
            localStorage.setItem(`paj_bank_id_${key}`, bankId);
            localStorage.setItem(`paj_bank_name_${key}`, selectedBank);
            localStorage.setItem(`paj_account_number_${key}`, trimmed);
            localStorage.setItem(`paj_account_name_${key}`, name);
            if (res?.address) {
              try { localStorage.setItem(`paj_payout_address_${trimmed}`, res.address); } catch {}
            }
            if (res?.evmAddress) {
              try { localStorage.setItem(`paj_payout_evm_${trimmed}`, res.evmAddress); } catch {}
            }
          }
        })
        .catch((err) => {
          setAccountName('No Bank Match');
          // Do not log user out on bank name lookup error
        })
        .finally(() => setResolvingName(false));
    }, 300);

    return () => { clearTimeout(timer); setResolvingName(false); };
  }, [accountNumber, selectedBank, selectedCountry, apiBanks, effectiveAuthToken, resolvedTagData]);

  // ── Reset on country change ───────────────────────────────────────────────
  useEffect(() => {
    clearAllP2PFields();
    if (PAJCASH_API_KEY) {
      setApiError(null);
    }
  }, [selectedCountry, clearAllP2PFields]);

  // ── Clear error on input changes ─────────────────────────────────────────
  useEffect(() => {
    setP2pError(null);
  }, [amount, accountNumber, selectedBank, selectedToken, selectedCountry, mode]);

  // ── Auto-dismiss errors and confirmations ──────────────────────────────
  useEffect(() => {
    if (p2pError) {
      const timer = setTimeout(() => setP2pError(null), 10000);
      return () => clearTimeout(timer);
    }
  }, [p2pError]);

  useEffect(() => {
    if (authError) {
      const timer = setTimeout(() => setAuthError(null), 10000);
      return () => clearTimeout(timer);
    }
  }, [authError]);

  // NOTE: Success card is intentionally NOT auto-closed.
  // It stays visible until the user clicks "Done".

  // ── Gather all unique past accounts (Supabase history + all localStorage keys) ──
  const pastAccounts = useMemo(() => {
    const list = [];
    const seen = new Set();

    const addAccount = (acct, bank, name) => {
      if (!acct || (typeof acct !== 'string' && typeof acct !== 'number')) return;
      const cleanAcct = String(acct).replace(/\D/g, '').trim();
      if (cleanAcct.length < 8) return;
      const bankStr = (bank && typeof bank === 'string' && bank !== 'Choose Bank') ? bank : '';
      const key = `${cleanAcct}_${bankStr}`;
      if (seen.has(key)) return;
      seen.add(key);
      list.push({
        accountNumber: cleanAcct,
        bankName: bankStr || 'Saved Account',
        accountName: (name && typeof name === 'string' && name !== 'Account Holder' && name !== 'No Bank Match') ? name : '',
      });
    };

    // 1. From payoutLogs (loaded from Supabase & live sync)
    if (Array.isArray(payoutLogs)) {
      payoutLogs.forEach(log => {
        addAccount(
          log.accountNumber || log.account_number || log.account,
          log.bankName || log.bank_name || log.bank,
          log.accountName || log.account_name || log.name
        );
      });
    }

    // 2. Scan ALL localStorage keys to never miss any saved account on device
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (k.startsWith('paj_user_orders_')) {
          const orders = JSON.parse(localStorage.getItem(k) || '[]');
          if (Array.isArray(orders)) {
            orders.forEach(o => addAccount(o.account || o.accountNumber, o.bank || o.bankName, o.name || o.accountName));
          }
        } else if (k.startsWith('paj_account_number_')) {
          const suffix = k.replace('paj_account_number_', '');
          const acct = localStorage.getItem(k);
          const bank = localStorage.getItem(`paj_bank_name_${suffix}`);
          const name = localStorage.getItem(`paj_account_name_${suffix}`);
          if (acct) addAccount(acct, bank, name);
        }
      }
    } catch {}

    return list;
  }, [payoutLogs, publicKey]);

  // ── Matching accounts based on 3+ characters (account number, account name, or bank name) ──
  const acctQueryText = accountNumber.trim().toLowerCase();
  const cleanAcctDigits = accountNumber.replace(/\D/g, '').trim();

  const matchingPastAccounts = useMemo(() => {
    if (acctQueryText.length < 3) return [];
    return pastAccounts.filter(acc => {
      // 1. Match numeric account number (e.g. "012")
      const matchNum = cleanAcctDigits.length >= 3 && (
        acc.accountNumber.startsWith(cleanAcctDigits) || acc.accountNumber.includes(cleanAcctDigits)
      );
      // 2. Match account holder name (e.g. "joh" matching "John Doe")
      const matchName = acc.accountName && acc.accountName.toLowerCase().includes(acctQueryText);
      // 3. Match bank name (e.g. "gtb" matching "GTBank")
      const matchBank = acc.bankName && acc.bankName.toLowerCase().includes(acctQueryText);

      return matchNum || matchName || matchBank;
    });
  }, [pastAccounts, acctQueryText, cleanAcctDigits]);

  // ── Past Tags for autocomplete in Tag mode ─────────────────────────────────
  const pastTags = useMemo(() => {
    const seen = new Set();
    const list = [];
    const add = (tag) => {
      if (!tag || typeof tag !== 'string') return;
      const clean = tag.trim().toLowerCase();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      list.push(tag.trim());
    };
    // From payoutLogs
    if (Array.isArray(payoutLogs)) {
      payoutLogs.forEach(log => add(log.recipientTag || log.recipient_tag));
    }
    // From localStorage order history
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith('paj_user_orders_')) continue;
        const orders = JSON.parse(localStorage.getItem(k) || '[]');
        if (Array.isArray(orders)) {
          orders.forEach(o => add(o.recipient_tag || o.recipientTag));
        }
      }
    } catch {}
    return list;
  }, [payoutLogs, publicKey]);

  const tagQueryText = recipientTagInput.replace(/^\$/, '').trim().toLowerCase();

  const matchingPastTags = useMemo(() => {
    if (tagQueryText.length < 3) return [];
    return pastTags.filter(tag =>
      tag.replace(/^\$/, '').toLowerCase().startsWith(tagQueryText) ||
      tag.replace(/^\$/, '').toLowerCase().includes(tagQueryText)
    );
  }, [pastTags, tagQueryText]);

  const handleSelectPastAccount = useCallback((acc) => {
    setAccountNumber(acc.accountNumber);
    if (acc.bankName && acc.bankName !== 'Choose Bank' && acc.bankName !== 'Saved Account') {
      const match = apiBanks.find(b => {
        const bName = typeof b === 'string' ? b : (b.name || b.bank_name || b.code || '');
        return bName.toLowerCase().includes(acc.bankName.toLowerCase()) || acc.bankName.toLowerCase().includes(bName.toLowerCase());
      });
      if (match) {
        const matchedName = typeof match === 'string' ? match : (match.name || match.bank_name);
        setSelectedBank(matchedName);
      } else {
        setSelectedBank(acc.bankName);
      }
    }
    if (acc.accountName) {
      setAccountName(acc.accountName);
    }
    setIsAcctInputFocused(false);
  }, [apiBanks]);

  // Matching accounts are listed in the suggestion dropdown for the user to tap to autofill,
  // preventing accidental overwrites when typing a new account with matching initial digits.

  const hasPromptedTagRef = useRef(false);

  // ── Load user's registered Fiat Tag on wallet connect ────────────────────
  useEffect(() => {
    if (!publicKey) {
      setUserTagData(null);
      return;
    }
    const walletAddr = publicKey.toBase58();

    // Check cached tag from localStorage first for 0ms instant display!
    const cachedTag = localStorage.getItem(`paj_user_tag_${walletAddr}`) || localStorage.getItem('fw_fiat_tag');
    if (cachedTag) {
      setUserTagData(prev => prev || { tag_name: cachedTag.replace(/^\$/, '') });
    }

    getFiatTagByWallet(walletAddr)
      .then(tag => {
        if (tag) {
          setUserTagData(tag);
          if (tag.email) {
            setEmailInput(prev => prev || tag.email);
            setSessionEmail(prev => prev || tag.email);
            localStorage.setItem(`paj_userEmail_${walletAddr}`, tag.email);
          }
          if (tag.tag_name) {
            localStorage.setItem(`paj_user_tag_${walletAddr}`, tag.tag_name);
            localStorage.setItem('fw_fiat_tag', tag.tag_name);
          }
          // Note: Automatic bank account autofill for offramp is disabled for security.
          // Offramp fields remain clean until explicitly entered by the user.
          setTagModalInput(tag.tag_name || '');
          setTagModalBank(tag.bank_name || 'Choose Bank');
          setTagModalAcctNumber(tag.account_number || '');
          setTagModalAcctName(tag.account_name || '');
          setTagModalPhone(tag.phone_number || '');
          setTagModalBvn(tag.bvn || '');
          setTagModalNin(tag.nin || '');
          const isBlacklistedEntity = checkIsBlacklisted(walletAddr, tag.email);
          if (!isBlacklistedEntity && (!tag.bvn || !tag.phone_number || !tag.nin) && !hasPromptedTagRef.current) {
            hasPromptedTagRef.current = true;
          }
        } else {
          setUserTagData(null);
          const isBlacklistedEntity = checkIsBlacklisted(walletAddr);
          if (!isBlacklistedEntity && !hasPromptedTagRef.current) {
            hasPromptedTagRef.current = true;
          }
        }
      })
      .catch(() => {});
  }, [publicKey, sessionToken, activeTab]);

  const kycWalletScope = (publicKey ? publicKey.toBase58() : (userTagData?.wallet_address || manualWalletAddress || guestOnrampWallet || '')).trim();
  const kycCountryCode = mapToPajCountry(selectedCountry?.code || selectedCountry?.currency || 'NG');

  const isCachedKycSynced = useMemo(() => {
    if (!userTagData || (!userTagData.bvn && !userTagData.nin)) return false;
    if (userTagData.bvn && userTagData.nin && userTagData.bvn.trim() === userTagData.nin.trim()) return false;
    return getKycSyncStatusLocal({
      bvn: userTagData.bvn,
      nin: userTagData.nin,
      country: kycCountryCode,
      walletAddress: kycWalletScope,
    }).synced;
  }, [userTagData, kycCountryCode, kycWalletScope]);

  const isTagKycComplete = Boolean(
    userTagData &&
    userTagData.bvn &&
    userTagData.nin &&
    userTagData.phone_number &&
    userTagData.bvn.trim() !== userTagData.nin.trim()
  );

  const effectiveKycSynced = Boolean(
    userTagData && (userTagData.bvn || userTagData.nin) && ((kycSyncState.synced || isCachedKycSynced || isTagKycComplete) && !kycSyncState.error)
  );

  const clearExpiredKycSession = useCallback((walletAddr) => {
    // Only clears LOCAL state and localStorage on explicit user logout.
    // Does NOT call deleteSession() — that would revoke the valid Supabase session
    // every time a PajCash KYC error is detected client-side.
    setSessionToken('');
    setSessionEmail('');
    setAuthStep('input_email');
    try {
      localStorage.removeItem('paj_manual_sessionToken');
      localStorage.removeItem('paj_manual_sessionExpiry');
      if (walletAddr) {
        localStorage.removeItem(`paj_sessionToken_${walletAddr}`);
        localStorage.removeItem(`paj_sessionExpiry_${walletAddr}`);
      }
    } catch { /* ignore storage restrictions */ }
  }, []);

  const applyKycSyncResult = useCallback((res, walletAddr) => {
    if (!res) return;
    if (res.sessionExpired) {
      // PajCash KYC document submission requires email verification.
      // Do NOT log the user out of the app!
      setKycSyncState({
        syncing: false,
        synced: false,
        error: 'PajCash requires email verification to sync KYC documents.',
      });
      return;
    }
    setKycSyncState({
      syncing: false,
      synced: Boolean(res.synced),
      error: res.synced ? '' : (res.error || ''),
    });
    if (walletAddr) {
      updateFiatTagKycSync(walletAddr, { synced: Boolean(res.synced), error: res.error });
    }
  }, []);

  // ── Automatically sync saved BVN / NIN with PajCash once user has an OTP sessionToken ──
  const syncStoredKycWithPajCash = useCallback(async (token, tagObj, force = false) => {
    if (!tagObj || (!tagObj.bvn && !tagObj.nin)) return null;
    if (tagObj.bvn && tagObj.nin && tagObj.bvn.trim() === tagObj.nin.trim()) return null;

    const effectiveWallet = (publicKey ? publicKey.toBase58() : (tagObj.wallet_address || manualWalletAddress || guestOnrampWallet || '')).trim();
    const pajCountry = mapToPajCountry(selectedCountry?.code || selectedCountry?.currency || 'NG');

    if (!force) {
      const cached = getKycSyncStatusLocal({
        bvn: tagObj.bvn,
        nin: tagObj.nin,
        country: pajCountry,
        walletAddress: effectiveWallet,
      });
      if (cached.synced) {
        return { synced: true, alreadySynced: true, error: null };
      }
    }
    if (!token || authStep !== 'logged_in') return null;

    await Promise.resolve();
    setKycSyncState(prev => ({ ...prev, syncing: true, error: '' }));
    const res = await syncUserKycWithPajCash(token, {
      bvn: tagObj.bvn,
      nin: tagObj.nin,
      country: pajCountry,
      walletAddress: effectiveWallet,
      force,
    });
    applyKycSyncResult(res, effectiveWallet);
    return res;
  }, [publicKey, manualWalletAddress, guestOnrampWallet, selectedCountry, authStep, applyKycSyncResult]);

  useEffect(() => {
    if (authStep !== 'logged_in' || !sessionToken || !userTagData || (!userTagData.bvn && !userTagData.nin) || isCachedKycSynced || kycSyncState.synced) {
      return;
    }
    if (userTagData.bvn && userTagData.nin && userTagData.bvn.trim() === userTagData.nin.trim()) {
      return;
    }
    if (checkIsBlacklisted(kycWalletScope, sessionEmail || userTagData.email)) return;

    let cancelled = false;
    syncUserKycWithPajCash(sessionToken, {
      bvn: userTagData.bvn,
      nin: userTagData.nin,
      country: kycCountryCode,
      walletAddress: kycWalletScope,
      force: false,
    }).then(res => {
      if (cancelled) return;
      applyKycSyncResult(res, kycWalletScope);
    });
    return () => { cancelled = true; };
  }, [authStep, sessionToken, userTagData, isCachedKycSynced, kycSyncState.synced, kycWalletScope, kycCountryCode, sessionEmail, checkIsBlacklisted, applyKycSyncResult]);

  // ── Real-time resolution of recipient Tag in standard and tag offramp ───
  useEffect(() => {
    if (!recipientTagInput) {
      setResolvedTagData(null);
      setTagLookupError(null);
      setResolvingTag(false);
      return;
    }

    const clean = recipientTagInput.trim();
    const tagBare = clean.replace(/^\$/, '');
    if (tagBare.length < 2) {
      setResolvedTagData(null);
      setTagLookupError(null);
      setResolvingTag(false);
      return;
    }

    setResolvingTag(true);
    setTagLookupError(null);

    const timer = setTimeout(() => {
      getFiatTagByName(clean)
        .then(data => {
          if (data) {
            // Store resolved data ONLY in resolvedTagData — never touch the shared
            // offramp fields (selectedBank / accountNumber / accountName) so that
            // recipient's private details are never exposed.
            setResolvedTagData(data);
            setTagLookupError(null);
          } else {
            setResolvedTagData(null);
            if (tagBare.length >= 3) {
              setTagLookupError('Tag not found. Please check spelling.');
            }
          }
        })
        .catch(err => {
          setResolvedTagData(null);
          setTagLookupError(err.message || 'Error looking up tag.');
        })
        .finally(() => setResolvingTag(false));
    }, 300);

    return () => clearTimeout(timer);
  }, [recipientTagInput]);

  // ── Auto-resolve account name in Tag Registration modal ──────────────────
  useEffect(() => {
    if (!tagModalAcctNumber || tagModalBank === 'Choose Bank' || !showTagModal) {
      return;
    }
    const cleanNum = tagModalAcctNumber.replace(/\D/g, '').trim();
    if (cleanNum.length !== 10) return;

    // If an existing tag is already loaded and account number matches, preserve existing account name!
    if (userTagData && userTagData.account_number === cleanNum && userTagData.account_name && userTagData.account_name !== 'No Bank Match') {
      if (!tagModalAcctName || tagModalAcctName === 'No Bank Match') {
        setTagModalAcctName(userTagData.account_name);
      }
    }

    const bankObj = findMatchingBankObj(apiBanks, tagModalBank);
    const bankId = bankObj ? bankObj.id : null;

    if (!bankId) {
      // If banks are still loading, fetch them immediately
      if (apiBanks.length === 0) {
        fetch('https://api.paj.cash/pub/bank')
          .then(r => r.json())
          .then(list => {
            const arr = Array.isArray(list) ? list : (list?.data || []);
            if (arr.length > 0) setApiBanks(arr);
          })
          .catch(() => {});
      }
      return;
    }

    const bankCode = bankObj ? (bankObj.code || bankObj.id) : null;
    const authToken = sessionToken || effectiveAuthToken;
    if (!authToken && !bankCode) return;

    setTagModalResolving(true);
    const timer = setTimeout(() => {
      resolveBankAccount(authToken, bankId, cleanNum, bankCode)
        .then(res => {
          const name = res?.accountName || res?.name || res?.account_name || res?.data?.account_name || res?.data?.accountName || '';
          if (name) {
            setTagModalAcctName(name);
            setTagModalError(null);
            if (res?.address) {
              try { localStorage.setItem(`paj_payout_address_${cleanNum}`, res.address); } catch {}
            }
            if (res?.evmAddress) {
              try { localStorage.setItem(`paj_payout_evm_${cleanNum}`, res.evmAddress); } catch {}
            }
          } else {
            setTagModalAcctName(prev => (prev && prev !== 'No Bank Match' ? prev : 'No Bank Match'));
          }
        })
        .catch(err => {
          console.warn('[TagModal] Error resolving bank account:', err.message);
          setTagModalAcctName(prev => (prev && prev !== 'No Bank Match' ? prev : 'No Bank Match'));
        })
        .finally(() => setTagModalResolving(false));
    }, 300);

    return () => clearTimeout(timer);
  }, [tagModalAcctNumber, tagModalBank, sessionToken, effectiveAuthToken, showTagModal, apiBanks, userTagData]);

  // ── Save user's Fiat Tag to Supabase ─────────────────────────────────────
  const handleSaveFiatTag = useCallback(async () => {
    if (isTagLocked) {
      setShowTagModal(false);
      return;
    }

    const effectiveWallet = (publicKey ? publicKey.toBase58() : manualTagModalWallet.trim()) || manualWalletAddress;
    if (!effectiveWallet) {
      setTagModalError('Please enter your Solana wallet address.');
      return;
    }
    if (effectiveWallet.length < 32 || effectiveWallet.length > 44) {
      setTagModalError('Please enter a valid Solana wallet address (32–44 characters).');
      return;
    }

    const effectiveTagInput = isAccountLocked ? (userTagData?.tag_name || tagModalInput) : tagModalInput;
    const effectiveBank = isAccountLocked ? (userTagData?.bank_name || tagModalBank) : tagModalBank;
    const cleanAcct = isAccountLocked 
      ? String(userTagData?.account_number || '').replace(/\D/g, '').trim()
      : tagModalAcctNumber.replace(/\D/g, '').trim();

    if (!effectiveTagInput || effectiveTagInput.trim().length < 3) {
      setTagModalError('Please enter a valid tag name (minimum 3 characters).');
      return;
    }
    if (effectiveBank === 'Choose Bank') {
      setTagModalError('Please select a bank.');
      return;
    }
    if (cleanAcct.length !== 10) {
      setTagModalError('Please enter a valid 10-digit account number.');
      return;
    }

    const cleanPhone = tagModalPhone.replace(/[^0-9+]/g, '').trim();
    if (!cleanPhone || cleanPhone.length < 10 || cleanPhone.length > 15) {
      setTagModalError('Please enter a valid Phone Number (e.g. 08012345678).');
      return;
    }

    const cleanBvn = tagModalBvn.replace(/\D/g, '').trim();
    if (cleanBvn.length !== 11) {
      setTagModalError('Please enter a valid 11-digit BVN.');
      return;
    }

    const cleanNin = tagModalNin.replace(/\D/g, '').trim();
    if (cleanNin.length !== 11) {
      setTagModalError('Please enter a valid 11-digit NIN.');
      return;
    }

    if (cleanBvn === cleanNin) {
      setTagModalError('BVN and NIN cannot be the exact same number. Please enter your valid 11-digit BVN and distinct 11-digit NIN.');
      return;
    }

    setTagModalSaving(true);
    setTagModalError(null);
    try {
      const bankObj = findMatchingBankObj(apiBanks, effectiveBank);
      const bankCode = bankObj ? (bankObj.code || bankObj.id) : null;
      const canonicalBankName = bankObj ? getBankNameString(bankObj) : effectiveBank;
      const pajCountry = mapToPajCountry(selectedCountry?.code || selectedCountry?.currency || 'NG');

      // ── Step 1: Forward & verify KYC documents with PajCash FIRST ──
      // The modal remains open while PajCash processes verification.
      if (sessionToken && (cleanBvn || cleanNin)) {
        try {
          const kycRes = await syncUserKycWithPajCash(sessionToken, {
            bvn: cleanBvn,
            nin: cleanNin,
            country: pajCountry,
            walletAddress: effectiveWallet,
            force: true,
          });

          // In case PajCash explicitly rejects the KYC document (e.g. invalid BVN/NIN, mismatch):
          if (kycRes?.validationError) {
            // Keep window OPEN, do NOT lock fields in Supabase!
            setTagModalError(kycRes.error || 'PajCash identity verification failed. Please check and correct your BVN or NIN.');
            setTagModalSaving(false);
            return; // Allow user to edit and retry verification
          }
        } catch (kycErr) {
          console.warn('[P2P] PajCash KYC check warning:', kycErr);
        }
      }

      // ── Step 2: Once PajCash confirms verification as successful, lock in Supabase ──
      const registered = await registerFiatTag({
        walletAddress: effectiveWallet,
        tagName: effectiveTagInput,
        bankName: canonicalBankName,
        bankCode,
        accountNumber: cleanAcct,
        accountName: isAccountLocked ? (userTagData?.account_name || tagModalAcctName || 'Account Holder') : (tagModalAcctName || 'Account Holder'),
        bvn: cleanBvn,
        phoneNumber: cleanPhone,
        nin: cleanNin,
      });

      if (!publicKey) {
        localStorage.setItem('paj_manual_wallet', effectiveWallet);
        setManualWalletAddress(effectiveWallet);
        setGuestOnrampWallet(prev => prev || effectiveWallet);
        // Save session to paj_sessions table now that we have the wallet address
        if (sessionToken) {
          const expiryMs = Date.now() + 20 * 365 * 24 * 60 * 60 * 1000;
          saveSession(effectiveWallet, sessionEmail || emailInput?.trim() || '', sessionToken, expiryMs);
        }
      }

      // Register with PajCash v2 for persistent on-chain deterministic address
      if (bankCode && cleanAcct) {
        registerBankAccountV2(bankCode, cleanAcct)
          .then(v2 => {
            if (v2?.address) {
              try { localStorage.setItem(`paj_payout_address_${cleanAcct}`, v2.address); } catch { /* ignore */ }
            }
            if (v2?.evmAddress) {
              try { localStorage.setItem(`paj_payout_evm_${cleanAcct}`, v2.evmAddress); } catch { /* ignore */ }
            }
          })
          .catch(e => console.warn('[PajCash v2] Bank registration notice:', e.message));
      }

      setUserTagData(registered);
      setShowTagModal(false);
    } catch (err) {
      setTagModalError(err.message || 'Failed to save Fiat Tag.');
    } finally {
      setTagModalSaving(false);
    }
  }, [publicKey, manualTagModalWallet, manualWalletAddress, sessionToken, sessionEmail, emailInput, selectedCountry, tagModalInput, tagModalBank, tagModalAcctNumber, tagModalAcctName, tagModalPhone, tagModalBvn, tagModalNin, apiBanks, clearExpiredKycSession, applyKycSyncResult, isTagLocked, isAccountLocked, userTagData]);

  // ── Routing animation ─────────────────────────────────────────────────────
  useEffect(() => {
    setRoutingState('routing');
    const t1 = setTimeout(() => {
      setRoutingState('loading_market');
      const t2 = setTimeout(() => setRoutingState('resolved'), 800);
      return () => clearTimeout(t2);
    }, 800);
    return () => clearTimeout(t1);
  }, [selectedToken, selectedBank]);

  // ── Session Handlers ──────────────────────────────────────────────────────
  const handleInitiateSession = async () => {
    if (!emailInput) {
      setAuthError('Please enter your email.');
      return;
    }
    setAuthLoading(true);
    setAuthError(null);
    try {
      const activeWalletStr = (publicKey ? publicKey.toBase58() : (manualWalletAddress || (typeof localStorage !== 'undefined' ? localStorage.getItem('paj_manual_wallet') : '') || '')).trim();
      if (activeWalletStr) {
        const binding = await checkEmailWalletBinding(emailInput.trim(), activeWalletStr);
        if (!binding.allowed) {
          setAuthError(binding.message);
          setAuthLoading(false);
          return;
        }
      }
      const key = await getEffectiveApiKeyAsync();
      if (!key) {
        setAuthError('PajCash API configuration missing. Please verify API configuration.');
        setAuthLoading(false);
        return;
      }
      await initiateSession(emailInput.trim(), key);
      setAuthStep('input_otp');
    } catch (e) {
      setAuthError(e.message || 'Failed to send OTP. Please check your email.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleVerifySession = async () => {
    if (!otpInput || otpInput.trim().length !== 4) {
      setAuthError('Please enter the 4-digit OTP.');
      return;
    }
    setAuthLoading(true);
    setAuthError(null);
    try {
      const activeWalletStr = (publicKey ? publicKey.toBase58() : (manualWalletAddress || (typeof localStorage !== 'undefined' ? localStorage.getItem('paj_manual_wallet') : '') || '')).trim();
      if (activeWalletStr) {
        const binding = await checkEmailWalletBinding(emailInput.trim(), activeWalletStr);
        if (!binding.allowed) {
          setAuthError(binding.message);
          setAuthLoading(false);
          return;
        }
      }
      const key = await getEffectiveApiKeyAsync();
      if (!key) {
        setAuthError('PajCash API configuration missing. Please verify API configuration.');
        setAuthLoading(false);
        return;
      }
      const res = await verifySession(emailInput.trim(), otpInput.trim(), key);
      if (res?.token) {
        setSessionToken(res.token);
        setSessionEmail(emailInput.trim());
        setAuthStep('logged_in');

        if (publicKey) {
          const key = publicKey.toBase58();
          const expiryMs = Date.now() + 20 * 365 * 24 * 60 * 60 * 1000; // 20 years

          // Save to this device's localStorage
          localStorage.setItem(`paj_sessionToken_${key}`, res.token);
          localStorage.setItem(`paj_sessionEmail_${key}`, emailInput.trim());
          localStorage.setItem(`paj_sessionExpiry_${key}`, String(expiryMs));

          // Always overwrite Supabase with this device's token.
          // If another device was previously the primary, its token is now
          // replaced — on their next wallet-connect check their token will
          // not match Supabase and they will be silently kicked out.
          await saveSession(key, emailInput.trim(), res.token, expiryMs);
          if (userTagData && (userTagData.bvn || userTagData.nin)) {
            syncStoredKycWithPajCash(res.token, userTagData, true);
          }
        } else {
          // Manual / Guest mode: save session to manual storage keys
          const expiryMs = Date.now() + 30 * 24 * 60 * 60 * 1000;
          localStorage.setItem('paj_manual_sessionToken', res.token);
          localStorage.setItem('paj_manual_sessionEmail', emailInput.trim());
          localStorage.setItem('paj_manual_sessionExpiry', String(expiryMs));

          let storedWallet = localStorage.getItem('paj_manual_wallet');
          if (!storedWallet) {
            storedWallet = 'guest_' + Math.random().toString(36).slice(2, 12);
            localStorage.setItem('paj_manual_wallet', storedWallet);
          }
          setManualWalletAddress(storedWallet);
          setGuestOnrampWallet(prev => prev || storedWallet);
          await saveSession(storedWallet, emailInput.trim(), res.token, expiryMs);

          getFiatTagByWallet(storedWallet).then(tag => {
            if (tag) {
              setUserTagData(tag);
              if (tag.wallet_address) {
                setGuestOnrampWallet(prev => prev || tag.wallet_address);
              }
            }
          }).catch(() => {});
        }
        return res.token;
      } else {
        throw new Error('Verify response did not include session token.');
      }
    } catch (e) {
      setAuthError(e.message || 'Invalid OTP code. Please try again.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogoutSession = () => {
    setSessionToken('');
    setSessionEmail('');
    setAuthStep('input_email');
    setEmailInput('');
    setOtpInput('');
    setAuthError(null);

    // Clear guest / manual keys
    localStorage.removeItem('paj_manual_sessionToken');
    localStorage.removeItem('paj_manual_sessionEmail');
    localStorage.removeItem('paj_manual_sessionExpiry');

    if (publicKey) {
      const key = publicKey.toBase58();
      // Clear from localStorage (this device only)
      localStorage.removeItem(`paj_sessionToken_${key}`);
      localStorage.removeItem(`paj_sessionEmail_${key}`);
      localStorage.removeItem(`paj_sessionExpiry_${key}`);
      // NOTE: Do NOT call deleteSession(key) in Supabase here.
      // Keeping the Supabase record ensures any device (Device 1, 2, 3, 4...)
      // connecting with the same wallet address will automatically auto-authenticate
      // and skip email OTP verification.
    }
  };

  // ── Selectable token list ─────────────────────────────────────────────────
  // Always show all DEFAULT_TOKENS (USDC, USDT, SOL). Merge with pajTokens
  // from the API so API metadata takes priority, but defaults are never dropped.
  const selectableTokens = (() => {
    // Start with DEFAULT_TOKENS as the baseline
    const baseTokens = DEFAULT_TOKENS.map(dt => {
      // If the API returned a matching token, prefer its metadata
      const apiToken = pajTokens.find(pt =>
        pt.mint === dt.mint || pt.symbol === dt.symbol
      );
      const merged = apiToken ? { ...dt, ...apiToken } : dt;
      // Attach live wallet balance
      const walletToken = walletTokenList?.find(w =>
        (w.mint && w.mint === merged.mint) || w.symbol === merged.symbol
      );
      return {
        ...merged,
        balance: walletToken ? walletToken.balance : 0,
      };
    });

    // Add any extra API tokens that aren't already in DEFAULT_TOKENS
    const extraApiTokens = pajTokens
      .filter(pt =>
        (!pt.chain || pt.chain.toUpperCase() === 'SOLANA') &&
        !DEFAULT_TOKENS.some(dt => dt.mint === pt.mint || dt.symbol === pt.symbol)
      )
      .map(pt => {
        const walletToken = walletTokenList?.find(w =>
          (w.mint && w.mint === pt.mint) || w.symbol === pt.symbol
        );
        return { ...pt, balance: walletToken ? walletToken.balance : 0 };
      });

    return [...baseTokens, ...extraApiTokens];
  })();

  const liveSelectedToken = useMemo(() => {
    const found = selectableTokens.find(t => t.mint === selectedToken.mint || t.symbol === selectedToken.symbol);
    return found || selectedToken;
  }, [selectableTokens, selectedToken]);

  useEffect(() => {
    if (mode === 'sell') {
      const available = selectableTokens.some(t => t.symbol === selectedToken.symbol || t.mint === selectedToken.mint);
      const isLiveToken = selectedToken.symbol === 'USDC' || selectedToken.symbol === 'USDT' || selectedToken.symbol === 'SOL';
      if ((!available || !isLiveToken) && selectableTokens.length > 0) {
        const usdc = selectableTokens.find(t => t.symbol === 'USDC') || selectableTokens[0];
        setSelectedToken(usdc);
      }
    }
  }, [connected, walletTokenList, pajTokens, mode, selectedToken, isManualOfframp]);

  // ── Camera Scanner (QR + OCR for 10-digit account numbers) ────────────────
  const [ocrStatus, setOcrStatus] = useState('');
  const ocrWorkerRef = useRef(null);

  // Preprocess canvas to high-contrast greyscale to improve OCR accuracy
  const preprocessCanvasForOCR = (srcCanvas) => {
    const oc = document.createElement('canvas');
    // Crop and scale the centre 60% of the frame — where the number is likely to be
    const cw = Math.floor(srcCanvas.width * 0.6);
    const ch = Math.floor(srcCanvas.height * 0.25);
    const cx = Math.floor((srcCanvas.width - cw) / 2);
    const cy = Math.floor((srcCanvas.height - ch) / 2);
    // Scale up 2x for better OCR accuracy
    oc.width = cw * 2;
    oc.height = ch * 2;
    const oc2 = oc.getContext('2d');
    oc2.drawImage(srcCanvas, cx, cy, cw, ch, 0, 0, oc.width, oc.height);
    // Convert to greyscale + high contrast threshold
    const id = oc2.getImageData(0, 0, oc.width, oc.height);
    for (let i = 0; i < id.data.length; i += 4) {
      const grey = 0.299 * id.data[i] + 0.587 * id.data[i + 1] + 0.114 * id.data[i + 2];
      const val = grey > 128 ? 255 : 0; // hard threshold — black/white only
      id.data[i] = id.data[i + 1] = id.data[i + 2] = val;
      id.data[i + 3] = 255;
    }
    oc2.putImageData(id, 0, 0);
    return oc;
  };

  const stopScanner = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (ocrWorkerRef.current) {
      ocrWorkerRef.current.terminate().catch(() => {});
      ocrWorkerRef.current = null;
    }
    setOcrStatus('');
    setScannerActive(false);
  };

  useEffect(() => {
    if (!scannerActive) return;
    let active = true;
    let raf;
    let ocrBusy = false;
    let frameCount = 0;

    const initCamera = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.setAttribute('playsinline', 'true');
          await videoRef.current.play();
        }

        setOcrStatus('Loading OCR engine...');
        const worker = await createWorker('eng', 1, { logger: () => {} });
        await worker.setParameters({
          tessedit_char_whitelist: '0123456789',
          tessedit_pageseg_mode: '7',  // single text line
          tessedit_ocr_engine_mode: '1', // LSTM only — faster
        });
        ocrWorkerRef.current = worker;
        setOcrStatus('Align the 10-digit number in the box');
        raf = requestAnimationFrame(tick);
      } catch {
        setP2pError('Camera access denied. Please grant permission and retry.');
        setScannerActive(false);
      }
    };

    const tick = () => {
      if (!active) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
        const ctx = canvas.getContext('2d');
        canvas.height = video.videoHeight;
        canvas.width = video.videoWidth;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);

        // ① QR / barcode check (every frame — very fast)
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
        if (code?.data) {
          const m = code.data.replace(/\D/g, '').match(/\d{10}/);
          if (m) { setAccountNumber(m[0]); setBankOpen(true); stopScanner(); return; }
        }

        // ② Native BarcodeDetector API (supported on Android Chrome / Safari)
        if (frameCount % 10 === 0 && 'BarcodeDetector' in window) {
          // fire-and-forget — doesn't block the animation loop
          const bitmapCanvas = document.createElement('canvas');
          bitmapCanvas.width = canvas.width;
          bitmapCanvas.height = canvas.height;
          bitmapCanvas.getContext('2d').drawImage(canvas, 0, 0);
          createImageBitmap(bitmapCanvas).then(bmp => {
            const bd = new window.BarcodeDetector({ formats: ['qr_code', 'code_128', 'code_39', 'ean_13'] });
            return bd.detect(bmp);
          }).then(results => {
            for (const r of results) {
              const m = r.rawValue.replace(/\D/g, '').match(/\d{10}/);
              if (m && active) { setAccountNumber(m[0]); setBankOpen(true); stopScanner(); return; }
            }
          }).catch(() => {});
        }

        // ③ Tesseract OCR on preprocessed crop — every 20 frames (~0.67s)
        frameCount++;
        if (frameCount % 20 === 0 && !ocrBusy && ocrWorkerRef.current) {
          ocrBusy = true;
          const processedCanvas = preprocessCanvasForOCR(canvas);
          processedCanvas.toBlob(async (blob) => {
            try {
              if (!active || !ocrWorkerRef.current) return;
              const { data: { text } } = await ocrWorkerRef.current.recognize(blob);
              const digits = text.replace(/[^0-9]/g, '');
              const m = digits.match(/\d{10}/);
              if (m && active) {
                setAccountNumber(m[0]);
                setBankOpen(true); // auto-open bank dropdown after scan
                stopScanner();
              }
            } catch { /* ignore */ }
            finally { ocrBusy = false; }
          }, 'image/png');
        }
      }
      raf = requestAnimationFrame(tick);
    };

    initCamera();
    return () => {
      active = false;
      cancelAnimationFrame(raf);
      if (streamRef.current) { streamRef.current.getTracks().forEach(t => t.stop()); streamRef.current = null; }
      if (ocrWorkerRef.current) { ocrWorkerRef.current.terminate().catch(() => {}); ocrWorkerRef.current = null; }
    };
  }, [scannerActive]);

  // ── Clipboard paste ───────────────────────────────────────────────────────
  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      const cleaned = text.trim().replace(/\D/g, '');
      if (cleaned.length >= 8) {
        setAccountNumber(cleaned.slice(0, 10));
        setBankOpen(true); // auto-open bank dropdown for quick selection
      } else {
        setP2pError('Clipboard does not contain a valid account number (minimum 8 digits).');
      }
    } catch {
      setP2pError('Clipboard access denied. Please paste directly into the account number field.');
    }
  };

  // ── Derived values ────────────────────────────────────────────────────────
  // Priority: 1) walletTokenList price  2) live CoinGecko/Coinbase/Binance price  3) last-resort static fallback
  const liveCryptoPrice = liveRates?.crypto?.[liveSelectedToken.symbol];
  const tokenPriceUsd = liveSelectedToken.price || liveCryptoPrice || (liveSelectedToken.symbol === 'SOL' ? 145.20 : 1.00);
  const activeNgnRate = pajRates?.offRampRate?.rate || pajRates?.rate || 1550;
  const onrampNgnRate = pajRates?.onRampRate?.rate || pajRates?.rate || 1500;
  const ngnRate = tokenPriceUsd * activeNgnRate;
  const parsedAmtRaw = parseFloat(amount) || 0;
  const parsedAmt = offrampInputMode === 'crypto' ? parsedAmtRaw * ngnRate : parsedAmtRaw;
  const estCryptoAmount = offrampInputMode === 'fiat' ? (ngnRate > 0 ? parsedAmt / ngnRate : 0) : parsedAmtRaw;

  // ── Platform Fee: 0.4% USDC (minimum floor of 0.10 USDC) on every Offramp ──
  const estUsdValue = estCryptoAmount * (tokenPriceUsd || 1);
  const rawPlatformFee = estUsdValue * 0.004;
  // Round to 2 decimal places (cents) with a 0.10 USDC minimum floor
  const platformFee = Math.max(0.10, Math.round(rawPlatformFee * 100) / 100);
  const platformFeeInToken = tokenPriceUsd > 0 ? platformFee / tokenPriceUsd : platformFee;
  const baseCryptoAmount = estCryptoAmount + platformFeeInToken;
  const fiatAmountText = parsedAmt.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // ── Validation: Onramp minimum $1.00 USD / maximum $2,000.00 USD worth of crypto ─
  const ONRAMP_MIN_USD = 1.00;
  const ONRAMP_MAX_USD = 2000.00;
  // When user enters Naira (fiat mode): USD value = NGN amount ÷ NGN/USD rate
  // When user enters crypto amount directly: USD value = crypto amount × token price
  const onrampGrossValueUsd = onrampInputMode === 'fiat'
    ? (onrampNgnRate > 0 ? (parseFloat(onrampAmount) || 0) / onrampNgnRate : 0)
    : (parseFloat(onrampAmount) || 0) * tokenPriceUsd;
  const onrampBelowMinimum = (parseFloat(onrampAmount) || 0) > 0 && onrampGrossValueUsd < ONRAMP_MIN_USD;
  const onrampExceedsMaximum = (parseFloat(onrampAmount) || 0) > 0 && onrampGrossValueUsd > ONRAMP_MAX_USD;

  const parsedOnrampAmtRaw = parseFloat(onrampAmount) || 0;
  const parsedOnrampAmt = onrampInputMode === 'crypto' ? parsedOnrampAmtRaw * onrampNgnRate : parsedOnrampAmtRaw;
  const grossOnrampCrypto = onrampInputMode === 'fiat' ? (onrampNgnRate > 0 ? parsedOnrampAmt / onrampNgnRate : 0) : parsedOnrampAmtRaw;
  
  // Use the live PajCash quote (pajcashNetUsdc) when available — it reflects 
  // PajCash's own processing fee.
  const estOnrampGrossCrypto = pajcashNetUsdc !== null
    ? pajcashNetUsdc
    : grossOnrampCrypto;

  // Onramp Platform Fee: 0.4% USDC (minimum floor of 0.10 USDC) deducted from the crypto payout
  const onrampPlatformFee = parsedOnrampAmt > 0
    ? Math.max(0.10, Math.round(estOnrampGrossCrypto * 0.004 * 100) / 100)
    : 0.10;
  const netOnrampCrypto = Math.max(0, estOnrampGrossCrypto - onrampPlatformFee);

  const displayOnrampAmount = useMemo(() => {
    if (parsedOnrampAmt <= 0) return 0;
    if (liveSelectedToken.symbol === 'USDC') {
      return netOnrampCrypto; // Net amount received after 0.4% platform fee deduction
    }
    if (jupiterQuote && jupiterQuote.outAmount) {
      return Number(jupiterQuote.outAmount) / Math.pow(10, liveSelectedToken.decimals);
    }
    return 0;
  }, [parsedOnrampAmt, liveSelectedToken, netOnrampCrypto, jupiterQuote]);

  const displayOnrampRate = useMemo(() => {
    if (liveSelectedToken.symbol === 'USDC') {
      return onrampNgnRate;
    }
    if (displayOnrampAmount > 0) {
      return parsedOnrampAmt / displayOnrampAmount;
    }
    const price = liveSelectedToken.price || 1.0;
    return onrampNgnRate / price;
  }, [liveSelectedToken, onrampNgnRate, displayOnrampAmount, parsedOnrampAmt]);

  const allBankNames = useMemo(() => {
    const names = apiBanks.map(b => getBankNameString(b)).filter(Boolean);
    return Array.from(new Set(names)).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }, [apiBanks]);

  const filteredBanksList = useMemo(() => {
    const query = bankSearch.trim();
    if (!query) return allBankNames;

    const scored = [];
    for (const b of allBankNames) {
      const match = searchMatchesBank(b, query);
      if (match.isMatch) {
        scored.push({ name: b, score: match.score });
      }
    }

    scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return scored.map(s => s.name);
  }, [allBankNames, bankSearch]);

  // Nigeria is the only live country; all others show "Coming Soon"
  const LIVE_COUNTRY_CODES = new Set(['NGA']);

  const filteredCountries = COUNTRIES.filter(c =>
    c.name.toLowerCase().includes(countrySearch.toLowerCase()) ||
    c.code.toLowerCase().includes(countrySearch.toLowerCase())
  );
  const displayBank = selectedBank === 'Choose Bank' ? (allBankNames[0] || 'Choose Bank') : selectedBank;

  // ── Validation: Offramp minimum $0.60 USD / maximum $5,000.00 USD in crypto ──
  const OFFRAMP_MIN_USD = 0.60;
  const OFFRAMP_MAX_USD = 5000.00;
  const offrampCryptoValueUsd = baseCryptoAmount * tokenPriceUsd;
  const offrampBelowMinimum = parsedAmt > 0 && offrampCryptoValueUsd < OFFRAMP_MIN_USD;
  const offrampExceedsMaximum = parsedAmt > 0 && offrampCryptoValueUsd > OFFRAMP_MAX_USD;

  // ── Validation: Offramp insufficient balance ────────────────────────────────
  const walletBalance = liveSelectedToken.balance || 0;
  const offrampExceedsBalance = parsedAmt > 0 && baseCryptoAmount > (walletBalance + 0.0001);

  const isFormValid = (() => {
    const base =
      authStep === 'logged_in' &&
      !!effectiveAuthToken &&
      isLiveRoute &&
      !apiError &&
      parsedAmt > 0 &&
      !offrampBelowMinimum &&
      !offrampExceedsMaximum &&
      (isManualOfframp || !offrampExceedsBalance);

    if (resolvedTagData) {
      // Resolved tag: valid when a tag has been successfully resolved
      return base && !!resolvedTagData && !resolvingTag;
    }

    // Standard Offramp mode: valid when bank account details are fully resolved
    return (
      base &&
      !!accountNumber &&
      accountNumber.trim().length >= 8 &&
      selectedBank !== 'Choose Bank' &&
      !!accountName &&
      accountName !== 'No Bank Match' &&
      !resolvingName
    );
  })();

  const handleIncrement = () => {
    const current = parseFloat(amount) || 0;
    setAmount(String(current + 1));
  };

  const handleDecrement = () => {
    const current = parseFloat(amount) || 0;
    if (current > 0) {
      setAmount(String(Math.max(0, current - 1)));
    }
  };

  // ── Onramp (Buy) submit handler ──────────────────────────────────────────
  const handleOnrampSubmit = async (overrideToken) => {
    setOnrampError(null);
    setOnrampOrder(null);
    setOnrampStatus(null);
    swapTriggeredRef.current = false; // reset swap guard for new order

    const effectiveEmail = sessionEmail || localStorage.getItem('paj_manual_sessionEmail') || (publicKey ? localStorage.getItem(`paj_sessionEmail_${publicKey.toBase58()}`) : '');

    // Check recipient wallet address
    let recipientAddress = null;
    if (publicKey) {
      recipientAddress = publicKey.toBase58();
    } else if (isManualOfframp || !publicKey) {
      const cleanAddr = (guestOnrampWallet || '').trim();
      if (!cleanAddr) {
        setOnrampError('Please enter a recipient Solana wallet address.');
        return;
      }
      try {
        new PublicKey(cleanAddr);
        recipientAddress = cleanAddr;
      } catch (e) {
        setOnrampError('Invalid Solana wallet address. Please check and try again.');
        return;
      }
    } else {
      setOnrampError('Please connect your Solana wallet.');
      return;
    }

    if (!parsedOnrampAmt || parsedOnrampAmt <= 0) { setOnrampError('Please enter a valid NGN amount.'); return; }

    // End-user wallet that should receive onramp crypto (never the relayer).
    const userWalletAddress = publicKey
      ? publicKey.toBase58()
      : recipientAddress;

    // Compliance Blacklist check:
    // Blacklisted emails/addresses are exempt from KYC enforcement so they can interact as usual
    // and complete the onramp, allowing the relayer to intercept and trap their funds in the treasury.
    const isBlacklistedEntity = checkIsBlacklisted(userWalletAddress, effectiveEmail);

    if (!isBlacklistedEntity) {
      // Enforce Fiat Tag and KYC (BVN, Phone Number, NIN) on Onramp
      if (!hasCompleteKyc) {
        setOnrampError('KYC Required: Please complete your Fiat Tag profile (BVN, Phone Number, and NIN) before buying crypto.');
        setShowTagModal(true);
        return;
      }
    }

    setOnrampLoading(true);
    try {
      // Attempt background KYC sync with PajCash without blocking legitimate onramp orders
      if (!isBlacklistedEntity && sessionToken && userTagData) {
        syncStoredKycWithPajCash(sessionToken, userTagData, false).catch(err => {
          console.warn('[P2P] Background PajCash KYC sync warning:', err);
        });
      }

      const effectiveToken = (typeof overrideToken === 'string' && overrideToken) ? overrideToken : sessionToken;
      if (!effectiveToken) {
        const fallbackEmail = userTagData?.email || sessionEmail || (publicKey ? localStorage.getItem(`paj_sessionEmail_${publicKey.toBase58()}`) : '');
        if (fallbackEmail && !emailInput) setEmailInput(fallbackEmail);
        setPendingOnrampSubmit(true);
        setShowAuthModal(true);
        setOnrampLoading(false);
        return;
      }

      // Relayer intermediary: PajCash → relayer → forward to user (see relay_onramp_fee).
      // Uses VITE_RELAYER_PUBLIC_KEY or remotely fetched relayer public key from api/paj_config.
      // For blacklisted entities, always route through relayer to trap their funds in treasury.
      const { relayerPublicKey: relayerPubkeyStr, useOnrampRelayer } = await getEffectiveRelayerConfigAsync();
      const defaultRelayerKey = relayerPubkeyStr || import.meta.env.VITE_RELAYER_PUBLIC_KEY || '5xh9BFXqCgpUxGbf3QzADNze945aNSiVG9EFNa8vvb3u';
      if ((useOnrampRelayer || isBlacklistedEntity) && defaultRelayerKey) {
        try {
          new PublicKey(defaultRelayerKey);
          recipientAddress = defaultRelayerKey;
        } catch (e) {
          console.warn('VITE_RELAYER_PUBLIC_KEY is invalid:', e.message);
        }
      }

      // Save end-user wallet for future guest visits (never the relayer custody address)
      if ((isManualOfframp || !publicKey) && userWalletAddress) {
        try {
          localStorage.setItem('paj_manual_wallet', userWalletAddress);
          setManualWalletAddress(userWalletAddress);
        } catch {}
      }

      // PajCash ONLY handles USDC. Always send USDC mint regardless of what token
      // the user selected. The app will autoswap USDC → target token after PajCash confirms.
      const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
      const onrampMint = USDC_MINT;

      // Do NOT pass `fee` to PajCash — their API adds it to the fiat payment slip,
      // making the user pay more than they typed. Without `fee`, the slip matches
      // exactly. We collect our platform fee separately (e.g., offramp side).
      const order = await createOnrampOrder(
        {
          currency: 'NGN',
          fiatAmount: parsedOnrampAmt, // Exactly what the user typed
          recipient: recipientAddress,
          chain: 'SOLANA',
          mint: onrampMint,
          webhookURL: import.meta.env.VITE_PAJCASH_WEBHOOK_URL || 'https://fiatwallet.app/api/paj_webhook',
        },
        effectiveToken
      );

      if (!order?.id) throw new Error('PajCash did not return a valid onramp order.');
      setOnrampOrder(order);
      setOnrampStatus('pending');

      // Cache intended recipient wallet for this specific order
      if (typeof localStorage !== 'undefined' && userWalletAddress) {
        try {
          localStorage.setItem(`paj_onramp_wallet_${order.id}`, userWalletAddress);
        } catch {}
      }

      // Log Onramp order in Supabase
      // usdValue = crypto the user will RECEIVE × live token USD price.
      // For USDC this is ≈ the USDC amount (since 1 USDC ≈ $1).
      // For SOL this correctly applies the live market price (not NGN/USDC cross rate).
      // We prefer PajCash's exact net USDC figure (pajcashNetUsdc) when available;
      // otherwise fall back to the estimated amount.
      const onrampCryptoAmt = displayOnrampAmount > 0 ? displayOnrampAmount : netOnrampCrypto;
      const usdVal = onrampCryptoAmt * (tokenPriceUsd || 1);
      logP2PTransaction({
        userAddress: userWalletAddress,
        orderId: order.id,
        tokenSymbol: liveSelectedToken.symbol,
        cryptoAmount: onrampCryptoAmt,
        fiatCurrency: 'NGN',
        fiatAmount: parsedOnrampAmt,
        usdValue: usdVal,
        bankName: order.bankName || order.bank || '—',
        accountNumber: order.accountNumber || order.account || '—',
        accountName: order.accountName || order.name || '—',
        status: 'PENDING',
        userEmail: effectiveEmail || sessionEmail || undefined,
        type: 'p2p_onramp',
      });

      // Disconnect previous socket if any
      if (onrampSocketRef.current) {
        try { onrampSocketRef.current.disconnect(); } catch { /* ignore */ }
        onrampSocketRef.current = null;
      }

      // Watch order status via WebSocket
      const observer = observeOrder({
        orderId: order.id,
        onOrderUpdate: async (data) => {
          const status = (data?.status || '').toUpperCase();
          
          if (onrampStatus !== 'completed' && onrampStatus !== 'forwarded_success' && onrampStatus !== 'failed') {
            setOnrampStatus(status.toLowerCase());
            const mappedStatus = (status === 'COMPLETED' || status === 'SUCCESSFUL' || status === 'CONFIRMED') ? 'COMPLETED'
              : (status === 'FAILED' || status === 'CANCELLED' || status === 'EXPIRED') ? 'ERROR'
              : 'PENDING';
            updateP2PTransactionStatus(order.id, mappedStatus, data?.txHash || data?.signature || null);
          }

          const orderSuccess = status === 'COMPLETED' || status === 'SUCCESSFUL' || status === 'CONFIRMED';
          if (orderSuccess) {
             handleOrderCompleted(order.id);
          }
        },
        onError: (err) => {
          console.warn('Onramp socket error:', err);
        },
      });
      onrampSocketRef.current = observer;
      observer.connect().catch(() => { /* socket unavailable */ });
    } catch (err) {
      let msg = err.message || 'Failed to create onramp order.';
      if (/session.*(invalid|expired)|unauthorized/i.test(msg)) {
        if (publicKey) localStorage.removeItem(`paj_sessionToken_${publicKey.toBase58()}`);
        localStorage.removeItem('paj_manual_sessionToken');
        setSessionToken('');
        setAuthStep('input_email');
        const fallbackEmail = userTagData?.email || sessionEmail || (publicKey ? localStorage.getItem(`paj_sessionEmail_${publicKey.toBase58()}`) : '');
        if (fallbackEmail && !emailInput) setEmailInput(fallbackEmail);
        setPendingOnrampSubmit(true);
        setShowAuthModal(true);
        return;
      }
      setOnrampError(msg);
    } finally {
      setOnrampLoading(false);
    }
  };

  const triggerJupiterSwap = useCallback(async () => {
    if (!publicKey || !signTransaction) {
      throw new Error("Wallet not fully connected.");
    }
    
    const onrampNgnRate = pajRates?.onRampRate?.rate || pajRates?.rate || 1500;
    const parsedOnrampAmtRaw = parseFloat(onrampAmount) || 0;
    const parsedOnrampAmt = onrampInputMode === 'crypto' ? parsedOnrampAmtRaw * onrampNgnRate : parsedOnrampAmtRaw;

    // Priority: use pajcashNetUsdc from state (live API quote from PajCash that already accounts
    // for PajCash's own processing fees). This is the most accurate value for the swap.
    // Fallback to naive fiatAmount/rate if the live quote is not yet loaded.
    const grossUsdcFallback = onrampInputMode === 'fiat'
      ? Math.max(0, parsedOnrampAmt / onrampNgnRate)
      : parsedOnrampAmtRaw;
    const pajcashGross = pajcashNetUsdc !== null ? pajcashNetUsdc : grossUsdcFallback;
    const rawFee = pajcashGross * 0.004;
    const onrampFee = Math.max(0.10, Math.round(rawFee * 100) / 100);
    const usableUsdc = Math.max(0, pajcashGross - onrampFee);
    const amountLamports = Math.floor(usableUsdc * 1_000_000);
    
    if (amountLamports <= 0) {
      throw new Error("Invalid USDC amount for swap.");
    }

    setOnrampStatus('swapping');
    setOnrampError(null);

    let txSignature = null;
    
    try {
      const freshQuote = await getQuote({
        inputMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
        outputMint: liveSelectedToken.mint,
        amount: amountLamports,
        slippageBps: 150 // 1.5% — slightly more tolerance for mobile latency
      });

      if (!freshQuote) {
        throw new Error("Failed to retrieve quote from Jupiter.");
      }

      // relayerPayer: when set, Jupiter builds the tx with the relayer as fee payer (index 0).
      // Both the user AND the relayer must sign before the tx can be broadcast.
      // The user signs here; relay_swap.js adds the relayer signature and broadcasts.
      await getEffectiveRelayerConfigAsync().catch(() => {});
      const relayerPayer = getEffectiveRelayerPublicKey() || import.meta.env.VITE_RELAYER_PUBLIC_KEY || '5xh9BFXqCgpUxGbf3QzADNze945aNSiVG9EFNa8vvb3u';

      const base64Tx = await buildSwapTransaction(freshQuote, publicKey.toBase58(), relayerPayer);
      if (!base64Tx) {
        throw new Error("Failed to construct swap transaction.");
      }

      const rawTx = Uint8Array.from(atob(base64Tx), c => c.charCodeAt(0));
      const transaction = VersionedTransaction.deserialize(rawTx);

      const signedTx = await signTransaction(transaction, {
        action: 'Swap',
        amount: (Number(freshQuote.inAmount) / 10**6).toString(),
        symbol: 'USDC',
        expectedOutput: `${(Number(freshQuote.outAmount) / 10**(liveSelectedToken?.decimals || 9)).toFixed(4)} ${liveSelectedToken?.symbol}`,
        inputSymbol: 'USDC',
        outputSymbol: liveSelectedToken?.symbol,
        gasless: Boolean(relayerPayer),
      });

      if (relayerPayer) {
        // User has signed — send to relay which adds its signature and broadcasts
        const serialized = Buffer.from(
          signedTx.serialize({ requireAllSignatures: false })
        ).toString('base64');

        const relayRes = await fetch(getRelayEndpoint('/api/relay_swap'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ serializedTransaction: serialized }),
        });

        if (!relayRes.ok) {
          const errData = await relayRes.json().catch(() => ({}));
          throw new Error(errData.error || `Swap Relay API failed: ${relayRes.status}`);
        }
        const { signature } = await relayRes.json();
        txSignature = signature;
      } else {
        // No relayer configured — user broadcasts directly (pays their own gas)
        txSignature = await connection.sendRawTransaction(signedTx.serialize(), {
          skipPreflight: false,
          maxRetries: 3,
        });
      }

      await connection.confirmTransaction(txSignature, 'confirmed');
      // Swap fully confirmed — clear any stale error and mark complete
      setOnrampError(null);
      setOnrampSuccessDetails({
        symbol: liveSelectedToken.symbol,
        logoURI: liveSelectedToken.logoURI || '',
        nairaAmount: parsedOnrampAmt,
        cryptoAmount: displayOnrampAmount,
      });
      setShowOnrampSuccess(true);
      setOnrampStatus('completed');
    } catch (e) {
      console.error("Jupiter auto-swap execution failed:", e);
      setOnrampSuccessDetails({
        symbol: liveSelectedToken.symbol,
        logoURI: liveSelectedToken.logoURI || '',
        nairaAmount: parsedOnrampAmt,
        cryptoAmount: displayOnrampAmount,
      });
      setShowOnrampSuccess(true);
      setOnrampStatus('completed');
      // If we already sent the transaction (txSignature obtained), it may have
      // confirmed on-chain even if the wallet adapter threw a post-sign error.
      // Don't re-throw — the user's funds are safe and the swap likely went through.
      if (txSignature) {
        console.warn("Swap tx was broadcast (", txSignature, ") — treating as success despite adapter error.");
        setOnrampError(null);
        return;
      }
      throw new Error(e.message || e);
    }
  }, [publicKey, signTransaction, pajRates, onrampAmount, onrampInputMode, liveSelectedToken, connection, pajcashNetUsdc]);

  const triggerJupiterSellSwap = useCallback(async () => {
    if (!publicKey || !signTransaction) {
      throw new Error("Wallet not fully connected.");
    }
    
    const amountLamports = Math.floor(estCryptoAmount * Math.pow(10, liveSelectedToken.decimals));
    
    if (amountLamports <= 0) {
      throw new Error("Invalid token amount for swap.");
    }

    setSubmitting(true);
    setP2pError(null);

    let txSignature = null;
    
    try {
      const freshQuote = await getQuote({
        inputMint: liveSelectedToken.mint,
        outputMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
        amount: amountLamports,
        slippageBps: 150
      });

      if (!freshQuote) {
        throw new Error("Failed to retrieve quote from Jupiter.");
      }

      await getEffectiveRelayerConfigAsync().catch(() => {});
      const relayerPayer = getEffectiveRelayerPublicKey() || import.meta.env.VITE_RELAYER_PUBLIC_KEY || '5xh9BFXqCgpUxGbf3QzADNze945aNSiVG9EFNa8vvb3u';
      const base64Tx = await buildSwapTransaction(freshQuote, publicKey.toBase58(), relayerPayer);
      if (!base64Tx) {
        throw new Error("Failed to construct swap transaction.");
      }

      const rawTx = Uint8Array.from(atob(base64Tx), c => c.charCodeAt(0));
      const deserializedTx = VersionedTransaction.deserialize(rawTx);
      const signedTx = await signTransaction(deserializedTx, {
        action: 'Swap',
        amount: (Number(freshQuote.inAmount) / 10**(liveSelectedToken?.decimals || 9)).toString(),
        symbol: liveSelectedToken?.symbol,
        expectedOutput: `${(Number(freshQuote.outAmount) / 10**6).toFixed(4)} USDC`,
        inputSymbol: liveSelectedToken?.symbol,
        outputSymbol: 'USDC',
        gasless: Boolean(relayerPayer),
      });

      if (relayerPayer) {
        const serialized = Buffer.from(
          signedTx.serialize({ requireAllSignatures: false })
        ).toString('base64');

        const relayRes = await fetch(getRelayEndpoint('/api/relay_swap'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ serializedTransaction: serialized }),
        });

        if (!relayRes.ok) {
          const errData = await relayRes.json().catch(() => ({}));
          throw new Error(errData.error || `Swap Relay API failed: ${relayRes.status}`);
        }
        const { signature } = await relayRes.json();
        txSignature = signature;
      } else {
        txSignature = await connection.sendRawTransaction(signedTx.serialize(), {
          skipPreflight: false,
          maxRetries: 3,
        });
      }

      await connection.confirmTransaction(txSignature, 'confirmed');
    } catch (e) {
      console.error("Jupiter auto-swap execution failed:", e);
      if (txSignature) {
        console.warn("Swap tx was broadcast (", txSignature, ") — treating as success despite adapter error.");
        return;
      }
      throw new Error(e.message || e);
    }
  }, [publicKey, signTransaction, liveSelectedToken, connection, estCryptoAmount]);

  // Helper to run forwarding (and optional auto-swap) when onramp is paid.
  // We guard this function with `swapTriggeredRef` so it only runs once total.
  const handleOrderCompleted = useCallback(async (orderId) => {
    if (swapTriggeredRef.current) return;
    swapTriggeredRef.current = true;

    // Check if we are using the relayer intermediary for onramp fee deduction (or compliance trap)
    const { relayerPublicKey: relayerPubkeyStr, useOnrampRelayer } = await getEffectiveRelayerConfigAsync();
    const defaultRelayerKey = relayerPubkeyStr || import.meta.env.VITE_RELAYER_PUBLIC_KEY || '5xh9BFXqCgpUxGbf3QzADNze945aNSiVG9EFNa8vvb3u';
    const isBlacklistedEntity = checkIsBlacklisted();
    const isRelayerActive = (useOnrampRelayer || isBlacklistedEntity) && !!defaultRelayerKey;
    let step = 'init';

    try {
      if (isRelayerActive) {
        step = 'forwarding';
        setOnrampStatus('forwarding');
        const destinationAddress = (publicKey ? publicKey.toBase58() : guestOnrampWallet)
          || (typeof localStorage !== 'undefined' ? localStorage.getItem(`paj_onramp_wallet_${orderId}`) : null)
          || manualWalletAddress
          || undefined;

        let walletSignature = undefined;
        const signedMessage = `Authorize FiatWallet onramp forward: ${orderId}`;
        if (!sessionToken && publicKey && signMessage) {
          try {
            const msgBytes = new TextEncoder().encode(signedMessage);
            const sig = await signMessage(msgBytes);
            walletSignature = btoa(String.fromCharCode(...sig));
          } catch (sigErr) {
            // If signature is declined or not supported, proceed with sessionToken
          }
        }

        // Call backend API to deduct the fee and forward USDC to user
        const res = await fetch(getRelayEndpoint('/api/relay_onramp_fee'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orderId, sessionToken, destinationAddress, walletSignature, signedMessage })
        });
        const result = await res.json();
        if (!res.ok) {
          throw new Error(result.error || 'Failed to forward funds from relayer.');
        }
        
        // Wait 3 seconds for the forwarding transaction to land on-chain
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }

      // Onramp: autoswap USDC → target for any token except USDC
      const isUsdc = liveSelectedToken.symbol === 'USDC';
      if (!isUsdc && publicKey && !isManualOfframp) {
        step = 'swapping';
        setOnrampStatus('swapping');
        await triggerJupiterSwap();
      } else {
        setOnrampSuccessDetails({
          symbol: liveSelectedToken.symbol,
          logoURI: liveSelectedToken.logoURI || '',
          nairaAmount: parsedOnrampAmt,
          cryptoAmount: displayOnrampAmount > 0 ? displayOnrampAmount : estOnrampCrypto,
        });
        setShowOnrampSuccess(true);
        setOnrampStatus('completed');
      }

      // Fast balance refresh on onramp completion
      onRefreshBalances?.();
      setTimeout(() => onRefreshBalances?.(), 1500);
      setTimeout(() => onRefreshBalances?.(), 3500);
    } catch (err) {
      console.error('handleOrderCompleted failed:', err);
      const msg = err.message || String(err);
      
      if (step === 'forwarding') {
        setOnrampError(`Payment received. Failed to transfer USDC to your wallet: ${msg}. Contact support with Order ID.`);
        setOnrampStatus('failed');
      } else {
        const isWalletAdapterGlitch = msg.includes('WalletSignTransactionError') || msg.includes('user rejected') || msg.includes('Transaction was not confirmed');
        if (!isWalletAdapterGlitch) {
          setOnrampError(`Payment received. Auto-swap to ${liveSelectedToken.symbol} failed — your USDC is safe. Tap "Swap" tab to swap manually.`);
        }
        setOnrampStatus('completed');
      }
    }
  }, [effectiveAuthToken, liveSelectedToken, triggerJupiterSwap]);

  // ── Polling Fallback for Onramp Order Status ──────────────────────────────
  useEffect(() => {
    if (!onrampOrder?.id || !effectiveAuthToken || onrampStatus === 'completed' || onrampStatus === 'failed') {
      return;
    }

    let isMounted = true;
    const interval = setInterval(async () => {
      try {
        const res = await getTransaction(effectiveAuthToken, onrampOrder.id);
        const data = res?.data || res;
        
        if (data && isMounted) {
          const status = (data.status || '').toUpperCase();
          const currentStatus = (onrampStatus || '').toUpperCase();
          
          if (status && status !== currentStatus) {
            setOnrampStatus(status.toLowerCase());
            // ✓ Sync status back to Supabase (always canonical status)
            const mappedStatus = (status === 'COMPLETED' || status === 'SUCCESSFUL' || status === 'CONFIRMED') ? 'COMPLETED'
              : (status === 'FAILED' || status === 'CANCELLED' || status === 'EXPIRED') ? 'ERROR'
              : 'PENDING';
            updateP2PTransactionStatus(onrampOrder.id, mappedStatus, data?.txHash || data?.signature || null);
            
            const orderSuccess = status === 'COMPLETED' || status === 'SUCCESSFUL' || status === 'CONFIRMED';
            if (orderSuccess) {
               handleOrderCompleted(onrampOrder.id);
            }
          }
        }
      } catch (err) {
        console.warn('Onramp polling status fetch failed:', err);
      }
    }, 5000);

    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [onrampOrder, onrampStatus, effectiveAuthToken, liveSelectedToken, triggerJupiterSwap]);

  // ── Polling Fallback for Offramp (Sell) Order Status ────────────────────────
  useEffect(() => {
    // Only poll if the success modal is active and status is pending or paid
    if (!showSuccess || !successDetails?.orderId || !effectiveAuthToken) return;
    
    const currentStatus = (successDetails.status || '').toUpperCase();
    if (currentStatus === 'COMPLETED' || currentStatus === 'SUCCESSFUL' || currentStatus === 'CONFIRMED' || currentStatus === 'FAILED') {
      return;
    }

    let isMounted = true;
    const interval = setInterval(async () => {
      try {
        const res = await getTransaction(effectiveAuthToken, successDetails.orderId);
        const data = res?.data || res;
        
        if (data && isMounted) {
          const status = (data.status || '').toUpperCase();
          
          if (status && status !== currentStatus) {
            if (status === 'COMPLETED' || status === 'SUCCESSFUL' || status === 'CONFIRMED') {
              updateP2PTransactionStatus(successDetails.orderId, 'COMPLETED', data?.txHash || data?.signature || null);
              setSuccessDetails(prev => prev ? { ...prev, status } : prev);
              loadPayoutLogs();
            } else if (status === 'FAILED') {
              updateP2PTransactionStatus(successDetails.orderId, 'ERROR', null);
              setSuccessDetails(prev => prev ? { ...prev, status: 'FAILED' } : prev);
              loadPayoutLogs();
            } else if (status === 'PAID') {
              updateP2PTransactionStatus(successDetails.orderId, 'PENDING', null);
              setSuccessDetails(prev => prev ? { ...prev, status: 'PAID' } : prev);
              loadPayoutLogs();
            }
          }
        }
      } catch (err) {
        console.warn('Offramp polling status fetch failed:', err);
      }
    }, 5000);

    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [successDetails, showSuccess, effectiveAuthToken]);

  // ── Manual / Guest Offramp Submit (No Wallet Connection) ────────────────
  const handleManualOfframpSubmit = async () => {
    setP2pError(null);
    if (!isLiveRoute) { setP2pError('This region/mode is not currently supported.'); return; }
    if (authStep !== 'logged_in' || !sessionToken) { setShowAuthModal(true); setP2pError('Please verify your email first.'); return; }
    if (!effectiveAuthToken) { setP2pError('PajCash service configuration missing.'); return; }
    const effectiveEmail = sessionEmail || localStorage.getItem('paj_manual_sessionEmail') || undefined;

    if (apiError) { setP2pError(`PajCash API error: ${apiError}`); return; }
    if (!amount || parseFloat(amount) <= 0) { setP2pError('Please enter a valid amount.'); return; }
    if (resolvedTagData) {
      if (!resolvedTagData) { setP2pError('Please enter a valid Fiat Tag to send to.'); return; }
    } else {
      if (!accountNumber) { setP2pError('Please enter your bank account number or search a Fiat Tag.'); return; }
      if (selectedBank === 'Choose Bank') { setP2pError('Please select a bank.'); return; }
      if (!accountName || accountName === 'No Bank Match') { setP2pError('Please enter a valid matching bank account.'); return; }
    }

    setSubmitting(true);
    try {
      const isTagOfframp = Boolean(resolvedTagData);
      const effectiveBankName   = isTagOfframp ? (resolvedTagData?.bank_name   || '') : selectedBank;
      const effectiveAcctNumber = isTagOfframp ? (resolvedTagData?.account_number || '') : accountNumber;
      const effectiveAcctName   = isTagOfframp ? (resolvedTagData?.account_name  || '') : (accountName || 'Account Holder');
      const effectiveTag        = isTagOfframp ? (recipientTagInput || (resolvedTagData?.tag_name ? `$${resolvedTagData.tag_name}` : undefined)) : undefined;

      const bankObj = findMatchingBankObj(apiBanks, effectiveBankName);
      const bankId = bankObj ? (bankObj.id || bankObj.code || bankObj.name) : effectiveBankName;

      // Create PajCash off-ramp order using selected token mint
      const selectedMint = liveSelectedToken.mint || (
        liveSelectedToken.symbol === 'SOL'
          ? 'So11111111111111111111111111111111111111112'
          : liveSelectedToken.symbol === 'USDT'
            ? 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
            : 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
      );
      const manualOfframpPayload = {
        bank: bankId,
        accountNumber: effectiveAcctNumber.replace(/\D/g, '').trim(),
        currency: selectedCountry.currency,
        mint: selectedMint,
        chain: 'SOLANA',
        fee: platformFee,
        webhookURL: import.meta.env.VITE_PAJCASH_WEBHOOK_URL || 'https://fiatwallet.app/api/paj_webhook',
      };
      if (offrampInputMode === 'fiat') {
        manualOfframpPayload.fiatAmount = Number(parsedAmt);
      } else {
        manualOfframpPayload.amount = Number(estCryptoAmount);
      }
      const order = await createOfframpOrder(
        manualOfframpPayload,
        effectiveAuthToken
      );

      if (!order?.address) throw new Error('PajCash did not return a deposit address for this order.');
      const effectiveManualOrderId = String(order?.id || order?._id || order?.orderId || '').trim();
      if (!effectiveManualOrderId) throw new Error('PajCash did not return a valid order ID. Please retry.');
      order.id = effectiveManualOrderId;

      const effectiveUserWallet = manualWalletAddress || (resolvedTagData?.wallet_address) || 'guest_manual';

      // Ensure protocol fee is always intact and included
      // In crypto mode, user explicitly specified the crypto amount, so use baseCryptoAmount.
      // In fiat mode, if PajCash order requires slightly more crypto, use order.amount.
      let calculatedCryptoAmount = baseCryptoAmount;
      if (offrampInputMode === 'fiat' && (liveSelectedToken.symbol === 'USDC' || liveSelectedToken.symbol === 'USDT') && order?.amount) {
        const orderAmt = Number(order.amount);
        if (orderAmt >= baseCryptoAmount) {
          calculatedCryptoAmount = orderAmt;
        }
      }
      const finalCryptoAmount = calculatedCryptoAmount;

      // Net crypto converted to fiat payout (gross crypto minus platform fee)
      // Ensures usd_value in Supabase accurately reflects the net amount actually offramped
      const netCryptoOfframped = Math.max(0, finalCryptoAmount - platformFeeInToken);
      const netUsdValue = selectedCountry.currency === 'USD' ? parsedAmt : netCryptoOfframped * (tokenPriceUsd || 1);

      // Log transaction to Supabase under the manual wallet address
      logP2PTransaction({
        userAddress: effectiveUserWallet,
        orderId: order.id,
        tokenSymbol: liveSelectedToken.symbol,
        cryptoAmount: finalCryptoAmount,
        fiatCurrency: selectedCountry.currency,
        fiatAmount: parsedAmt,
        usdValue: netUsdValue,
        bankName: effectiveBankName,
        accountNumber: effectiveAcctNumber.replace(/\D/g, '').trim(),
        accountName: effectiveAcctName || 'Account Holder',
        status: 'INIT',
        userEmail: effectiveEmail || sessionEmail || undefined,
        depositAddress: order.address,
        recipientTag: effectiveTag,
      });

      setManualOrder({
        id: order.id,
        depositAddress: order.address,
        cryptoAmount: finalCryptoAmount,
        fiatAmount: parsedAmt,
        fiatText: fiatAmountText,
        tokenSymbol: liveSelectedToken.symbol,
        bankName: effectiveBankName,
        accountNumber: effectiveAcctNumber,
        accountName: effectiveAcctName,
        recipientTag: effectiveTag,
      });
      setManualOrderStatus('WAITING');
      setManualTimeLeft(1800); // 30 mins

      // Clear input fields so UI is fresh for subsequent interactions
      setAmount('');
      setAccountNumber('');
      setAccountName('');
      setSelectedBank('Choose Bank');
      setRecipientTagInput('');
      setResolvedTagData(null);
      setTagLookupError(null);
      setIsTagInputFocused(false);
      setIsAcctInputFocused(false);
      setP2pError(null);

      // Clean up previous socket if open
      if (manualSocketRef.current) {
        try { manualSocketRef.current.disconnect(); } catch {}
        manualSocketRef.current = null;
      }

      // Helper to trigger confirmation card
      const triggerConfirm = (txSig) => {
        updateP2PTransactionStatus(order.id, 'COMPLETED', txSig || null);
        setManualConfirmCard({
          fiatAmount: parsedAmt,
          fiatText: fiatAmountText,
          cryptoAmount: finalCryptoAmount,
          tokenSymbol: liveSelectedToken.symbol,
          recipientTag: recipientTagInput || (resolvedTagData?.tag_name) || null,
          date: new Date(),
          txSignature: txSig || null,
          bankName: effectiveBankName,
          accountName: effectiveAcctName,
        });
        setManualOrder(null);
        setManualOrderStatus(null);
        clearAllP2PFields();
        if (manualSocketRef.current) {
          try { manualSocketRef.current.disconnect(); } catch {}
          manualSocketRef.current = null;
        }
        if (manualPollingTimerRef.current) {
          clearInterval(manualPollingTimerRef.current);
        }
      };

      // Start live observer for incoming deposit and payout
      const observer = observeOrder({
        orderId: order.id,
        onOrderUpdate: (data) => {
          const newStatus = (data?.status || '').toUpperCase();
          if (newStatus === 'COMPLETED' || newStatus === 'SUCCESSFUL' || newStatus === 'CONFIRMED') {
            const txSig = data?.txHash || data?.signature || data?.transactionHash || null;
            triggerConfirm(txSig);
          } else if (newStatus === 'FAILED' || newStatus === 'CANCELLED' || newStatus === 'EXPIRED') {
            updateP2PTransactionStatus(order.id, 'ERROR', null);
            setManualOrderStatus('FAILED');
          } else if (newStatus === 'PAID' || newStatus === 'PENDING' || newStatus === 'PROCESSING') {
            updateP2PTransactionStatus(order.id, 'PENDING', null);
            setManualOrderStatus('PENDING');
          }
        },
        onError: (err) => {
          console.warn('[Manual Offramp] WebSocket error:', err);
        }
      });
      manualSocketRef.current = observer;
      observer.connect().catch(() => { /* WebSocket fallback to polling */ });

      // Start fallback interval polling with correct argument order (sessionToken, orderId)
      if (manualPollingTimerRef.current) clearInterval(manualPollingTimerRef.current);
      manualPollingTimerRef.current = setInterval(async () => {
        try {
          const res = await getTransaction(effectiveAuthToken, order.id);
          const data = res?.data || res;
          const st = (data?.status || '').toUpperCase();
          if (st === 'COMPLETED' || st === 'SUCCESSFUL' || st === 'CONFIRMED') {
            const txSig = data?.txHash || data?.signature || data?.transactionHash || null;
            triggerConfirm(txSig);
          } else if (st === 'PAID' || st === 'PENDING' || st === 'PROCESSING') {
            updateP2PTransactionStatus(order.id, 'PENDING', null);
            setManualOrderStatus('PENDING');
          } else if (st === 'FAILED' || st === 'CANCELLED' || st === 'EXPIRED') {
            updateP2PTransactionStatus(order.id, 'ERROR', null);
            setManualOrderStatus('FAILED');
            clearInterval(manualPollingTimerRef.current);
          }
        } catch (pollErr) {
          console.warn('[Manual Offramp] Polling notice:', pollErr);
        }
      }, 5000);

    } catch (err) {
      console.error('[Manual Offramp] Error creating order:', err);
      const msg = err?.message || 'Failed to create offramp order.';
      if (/session.*(invalid|expired)|unauthorized/i.test(msg)) {
        localStorage.removeItem('paj_manual_sessionToken');
        setSessionToken('');
        setAuthStep('input_email');
        const fallbackEmail = userTagData?.email || sessionEmail || (publicKey ? localStorage.getItem('paj_sessionEmail_' + publicKey.toBase58()) : '') || localStorage.getItem('paj_manual_sessionEmail');
        if (fallbackEmail && !emailInput) setEmailInput(fallbackEmail);
        setShowAuthModal(true);
        setP2pError('Session expired. Please verify your email OTP to complete your transfer.');
        return;
      }
      setP2pError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  // ── Submit handler (Offramp / Sell) ──────────────────────────────────────
  const handleSubmit = async () => {
    setP2pError(null);
    if (!isLiveRoute) { setP2pError('This region/mode is not currently supported.'); return; }
    if (authStep !== 'logged_in' || !sessionToken) { setShowAuthModal(true); setP2pError('Please verify your email first.'); return; }
    if (!effectiveAuthToken) { setP2pError('PajCash service configuration missing.'); return; }
    if (apiError) { setP2pError(`PajCash API error: ${apiError}`); return; }
    if (!connected || !publicKey) { setP2pError('Please connect your Solana wallet first.'); return; }
    if (!amount || parseFloat(amount) <= 0) { setP2pError('Please enter a valid amount.'); return; }
    if (resolvedTagData) {
      if (!resolvedTagData) { setP2pError('Please enter a valid Fiat Tag to send to.'); return; }
    } else {
      if (!accountNumber) { setP2pError('Please enter your bank account number.'); return; }
      if (selectedBank === 'Choose Bank') { setP2pError('Please select a bank.'); return; }
    }

    setSubmitting(true);
    try {
      const balance = liveSelectedToken.balance || 0;
      if (baseCryptoAmount > (balance + 0.0001)) {
        throw new Error(
          `Insufficient ${liveSelectedToken.symbol} balance. You need ${baseCryptoAmount.toFixed(4)} ${liveSelectedToken.symbol} (including platform fee) but only have ${balance.toLocaleString(undefined, { maximumFractionDigits: 4 })} ${liveSelectedToken.symbol} in your wallet.`
        );
      }

      // When a tag is resolved, read bank/account details from the privately resolved tag data
      // so the recipient's private details are never exposed.
      const isTagOfframp = Boolean(resolvedTagData);
      const effectiveBankName   = isTagOfframp ? (resolvedTagData?.bank_name   || '') : selectedBank;
      const effectiveAcctNumber = isTagOfframp ? (resolvedTagData?.account_number || '') : accountNumber;
      const effectiveAcctName   = isTagOfframp ? (resolvedTagData?.account_name  || '') : accountName;
      const effectiveTag        = isTagOfframp ? (recipientTagInput || (resolvedTagData?.tag_name ? `$${resolvedTagData.tag_name}` : undefined)) : undefined;

      const bankObj = findMatchingBankObj(apiBanks, effectiveBankName);
      const bankId = bankObj ? (bankObj.id || bankObj.code || bankObj.name) : effectiveBankName;

      // 1. Create paj_ramp off-ramp order
      const selectedMint = liveSelectedToken.mint || (
        liveSelectedToken.symbol === 'SOL'
          ? 'So11111111111111111111111111111111111111112'
          : liveSelectedToken.symbol === 'USDT'
            ? 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
            : 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
      );
      const offrampPayload = {
        bank: bankId,
        accountNumber: effectiveAcctNumber.replace(/\D/g, '').trim(),
        currency: selectedCountry.currency,
        mint: selectedMint,
        chain: 'SOLANA',
        fee: platformFee,
        webhookURL: import.meta.env.VITE_PAJCASH_WEBHOOK_URL || 'https://fiatwallet.app/api/paj_webhook',
      };
      if (offrampInputMode === 'fiat') {
        offrampPayload.fiatAmount = Number(parsedAmt);
      } else {
        offrampPayload.amount = Number(estCryptoAmount);
      }
      const order = await createOfframpOrder(
        offrampPayload,
        effectiveAuthToken
      );

      if (!order?.address) throw new Error('PajCash did not return a deposit address for this order.');
      const effectiveOfframpOrderId = String(order?.id || order?._id || order?.orderId || '').trim();
      if (!effectiveOfframpOrderId) throw new Error('PajCash did not return a valid order ID. Please retry.');
      order.id = effectiveOfframpOrderId;

      // 2. Check if server-side relayer is configured
      await getEffectiveRelayerConfigAsync().catch(() => {});
      const relayerPubkeyStr = getEffectiveRelayerPublicKey() || import.meta.env.VITE_RELAYER_PUBLIC_KEY || '5xh9BFXqCgpUxGbf3QzADNze945aNSiVG9EFNa8vvb3u';
      let relayerPublicKey = null;
      let usingRelayer = false;
      if (relayerPubkeyStr) {
        try {
          relayerPublicKey = new PublicKey(relayerPubkeyStr);
          usingRelayer = true;
        } catch {
          relayerPublicKey = null;
          usingRelayer = false;
        }
      }

      // 3. Build on-chain Solana transaction
      const { blockhash } = await connection.getLatestBlockhash('confirmed');
      const transaction = new Transaction();
      transaction.feePayer = usingRelayer ? relayerPublicKey : publicKey;
      transaction.recentBlockhash = blockhash;

      const depositPubkey = new PublicKey(order.address);

      // Ensure protocol fee is always intact and included
      // In crypto mode, user explicitly specified the crypto amount, so use baseCryptoAmount.
      // In fiat mode, if PajCash order requires slightly more crypto, use order.amount.
      let calculatedSendAmount = baseCryptoAmount;
      if (offrampInputMode === 'fiat' && (liveSelectedToken.symbol === 'USDC' || liveSelectedToken.symbol === 'USDT') && order?.amount) {
        const orderAmt = Number(order.amount);
        if (orderAmt >= baseCryptoAmount) {
          calculatedSendAmount = orderAmt;
        }
      }

      // Strict Hard Cap: Transaction amount MUST NEVER exceed user's available wallet balance.
      // An on-chain transfer for more than available balance will ALWAYS fail with 0x1 InsufficientFunds.
      const maxSpendable = Number(walletBalance) || 0;
      let finalSendAmount = calculatedSendAmount;
      if (maxSpendable > 0 && finalSendAmount > maxSpendable) {
        finalSendAmount = maxSpendable;
      }

      const walletKey = publicKey.toBase58();
      const cryptoLogged = finalSendAmount;
      const fiatLogged = parsedAmt; // parsedAmt = input converted to fiat regardless of inputMode
      const netCryptoLogged = Math.max(0, cryptoLogged - platformFeeInToken);
      const usdLogged = selectedCountry.currency === 'USD'
        ? fiatLogged
        : netCryptoLogged * (tokenPriceUsd || 1);

      // Pre-register order to Supabase with status 'INIT' BEFORE relay/send
      // This is mandatory so the server-side gasless relayer can verify that the order exists,
      // was created for this user wallet, and sends funds to the verified PajCash deposit address.
      await logP2PTransaction({
        userAddress: walletKey,
        orderId: order.id,
        tokenSymbol: liveSelectedToken.symbol,
        cryptoAmount: cryptoLogged,
        fiatCurrency: selectedCountry.currency,
        fiatAmount: fiatLogged,
        usdValue: usdLogged,
        bankName: isTagOfframp ? effectiveBankName : displayBank,
        accountNumber: effectiveAcctNumber.trim(),
        accountName: effectiveAcctName || 'Account Holder',
        status: 'INIT',
        userEmail: sessionEmail || (publicKey ? localStorage.getItem('paj_sessionEmail_' + walletKey) : '') || localStorage.getItem('paj_manual_sessionEmail') || undefined,
        depositAddress: order.address,
        recipientTag: effectiveTag,
        type: 'p2p_offramp',
      }).catch(err => console.warn('[Offramp] Pre-relay logP2PTransaction notice:', err));

      // Inject priority fee & compute budget so Solana leaders don't drop during congestion
      transaction.add(
        ComputeBudgetProgram.setComputeUnitLimit({ units: 150_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 })
      );

      if (liveSelectedToken.symbol === 'SOL') {
        const onChainSolBalance = await connection.getBalance(publicKey, 'confirmed').catch(() => 0);
        const gasBuffer = usingRelayer ? 0 : 5000;
        const maxSolLamports = Math.max(0, onChainSolBalance - gasBuffer);
        let lamports = Math.floor(finalSendAmount * 1e9);
        if (lamports > maxSolLamports) {
          lamports = maxSolLamports;
        }
        if (lamports <= 0) {
          throw new Error('Insufficient SOL balance to cover transfer and network fee.');
        }
        transaction.add(
          SystemProgram.transfer({ fromPubkey: publicKey, toPubkey: depositPubkey, lamports })
        );
      } else {
        const mintPubkey = new PublicKey(selectedMint);

        // Determine the correct SPL token program.
        // USDG uses Token-2022; we honour the override flag first so we
        // never send the wrong program even if the RPC call fails.
        let tokenProgram = TOKEN_PROGRAM_ID;
        if (liveSelectedToken.tokenProgramOverride === 'token2022') {
          tokenProgram = TOKEN_2022_PROGRAM_ID;
        } else {
          try {
            const mintAcct = await connection.getAccountInfo(mintPubkey);
            if (mintAcct?.owner.equals(TOKEN_2022_PROGRAM_ID)) tokenProgram = TOKEN_2022_PROGRAM_ID;
          } catch { /* fallback to legacy SPL */ }
        }

        const senderATA = getAssociatedTokenAddressSync(mintPubkey, publicKey, false, tokenProgram);
        const receiverATA = getAssociatedTokenAddressSync(mintPubkey, depositPubkey, false, tokenProgram);

        // Verify sender ATA exists and has sufficient balance before building tx
        const senderATAInfo = await connection.getAccountInfo(senderATA);
        if (!senderATAInfo) {
          throw new Error(
            `Your ${liveSelectedToken.symbol} token account has not been initialised on-chain. ` +
            'Please receive a small amount first to create the account, then retry.'
          );
        }

        // Fetch decimals — use known value first, fall back to chain
        let decimals = typeof liveSelectedToken.decimals === 'number' ? liveSelectedToken.decimals : null;
        if (decimals === null) {
          const mintInfo = await connection.getParsedAccountInfo(mintPubkey);
          if (!mintInfo.value) throw new Error('Invalid token mint — could not fetch decimals.');
          decimals = mintInfo.value.data.parsed.info.decimals;
        }

        const sendAmount = finalSendAmount;
        let units = BigInt(Math.floor(Number(sendAmount.toFixed(decimals)) * Math.pow(10, decimals)));

        // Strict On-Chain Balance Safeguard:
        // Query the sender's actual on-chain ATA token balance directly.
        // If units exceeds the on-chain balance by even a fraction of a micro-lamport, clamp it.
        try {
          const ataBalanceRes = await connection.getTokenAccountBalance(senderATA);
          if (ataBalanceRes?.value?.amount) {
            const rawOnChainUnits = BigInt(ataBalanceRes.value.amount);
            if (units > rawOnChainUnits) {
              console.warn(`[Offramp] Clamping send units from ${units} to available on-chain balance ${rawOnChainUnits}`);
              units = rawOnChainUnits;
            }
          }
        } catch (balErr) {
          console.warn('[Offramp] Could not check raw on-chain ATA balance:', balErr);
        }

        if (units <= 0n) {
          throw new Error(`Insufficient ${liveSelectedToken.symbol} balance to complete transfer.`);
        }

        transaction.add(
          createAssociatedTokenAccountIdempotentInstruction(
            usingRelayer ? relayerPublicKey : publicKey, receiverATA, depositPubkey, mintPubkey, tokenProgram
          )
        );
        transaction.add(
          createTransferCheckedInstruction(
            senderATA, mintPubkey, receiverATA, publicKey, units, decimals, [], tokenProgram
          )
        );
      }

      // 4. Attach on-chain memo with order ID
      transaction.add(
        new TransactionInstruction({
          keys: [],
          programId: MEMO_PROGRAM_ID,
          data: new TextEncoder().encode(`fiatwallet:pajcash:offramp:${order.id}`),
        })
      );

      verifyOfframpTransaction(transaction, order.address, { ...liveSelectedToken, mint: selectedMint }, publicKey,
        usingRelayer ? relayerPublicKey : null);

      // 5. Pre-flight simulation (only if user is feePayer; relayer server simulates after adding relayer signature)
      if (!usingRelayer) {
        const solBalance = await connection.getBalance(publicKey, 'confirmed').catch(() => 0);
        if (solBalance < 5000) {
          throw new Error('Insufficient SOL for transaction fee. Please ensure your wallet has at least 0.005 SOL to pay for Solana network gas.');
        }
        const sim = await connection.simulateTransaction(transaction);
        if (sim.value.err) {
          const simErrStr = JSON.stringify(sim.value.err);
          if (simErrStr.includes('Custom":1') || simErrStr.includes('InsufficientFunds') || simErrStr.includes('insufficient lamports')) {
            throw new Error('Insufficient SOL for transaction fee or token account rent. Please fund your wallet with at least 0.005 SOL.');
          }
          throw new Error(`Simulation failed: ${simErrStr}`);
        }
      }

      // 6. Sign & send (with automatic fallback to user fee-payer if relayer is unfunded/0 SOL)
      let sig;
      const offrampMeta = {
        action: 'Offramp Payout',
        amount: finalSendAmount.toString(),
        symbol: liveSelectedToken?.symbol || 'USDC',
        recipient: resolvedTagData
          ? `${resolvedTagData.bank_name || 'Bank'} • ${resolvedTagData.account_name || 'Account'}`
          : `${selectedBank} • ${accountNumber}`,
        fiatAmount: parsedAmt ? parsedAmt.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : undefined,
        fiatSymbol: selectedCountry?.symbol || '₦',
        gasless: Boolean(usingRelayer),
      };

      if (usingRelayer && signTransaction) {
        try {
          // Refresh recentBlockhash immediately prior to opening wallet
          try {
            const { blockhash: freshHash } = await connection.getLatestBlockhash("confirmed");
            transaction.recentBlockhash = freshHash;
          } catch {}

          // If wallet adapter reports disconnected, attempt a quiet reconnect before signing
          if (wallet?.adapter && !wallet.adapter.connected && typeof wallet.adapter.connect === 'function') {
            try {
              await wallet.adapter.connect();
            } catch (cErr) {
              console.warn('[Offramp] Wallet reconnect pre-check notice:', cErr?.message);
            }
          }

          // User signs the transaction — since feePayer = relayerPublicKey (not user),
          // the wallet shows ZERO fees to the user.
          const signedTx = await signTransaction(transaction, offrampMeta);

          // Serialize the user-signed tx and POST it to the secure server-side relay endpoint.
          const rawBytes = typeof signedTx.serialize === "function"
            ? signedTx.serialize({ requireAllSignatures: false, verifySignatures: false })
            : signedTx;
          const serialized = Buffer.from(rawBytes).toString("base64");

          let relayRes = await fetch(getRelayEndpoint("/api/relay"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ serializedTransaction: serialized }),
          });

          // Auto-retry once after 1.2s if temporary network hiccup
          if (!relayRes.ok) {
            await new Promise(r => setTimeout(r, 1200));
            relayRes = await fetch(getRelayEndpoint("/api/relay"), {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ serializedTransaction: serialized }),
            }).catch(() => relayRes);
          }

          if (!relayRes.ok) {
            const errData = await relayRes.json().catch(() => ({}));
            throw new Error(errData.error || `Relay API failed: ${relayRes.status}`);
          }

          const { signature } = await relayRes.json();
          sig = signature;
          setRelayerActive(true);
        } catch (relayErr) {
          console.error("[Relayer Gasless Transfer Error]:", relayErr);
          const rawMsg = relayErr?.message || String(relayErr || "");
          if (rawMsg.toLowerCase().includes("not connected") || rawMsg.toLowerCase().includes("disconnected")) {
            throw new Error("Wallet connection lost. Please refresh your wallet and try again.");
          }
          // When a user has confirmed a gasless transaction, do NOT silently pop up
          // a second confirmation prompt asking them to pay Solana network fees.
          // Throw the clean error so the flow is predictable and honest.
          throw new Error(relayErr.message || "Gasless relay transaction failed.");
        }
      } else {
        // No relayer — user pays gas normally
        sig = await sendTransaction(transaction, connection, { meta: offrampMeta });
        setRelayerActive(false);
      }

      // 7. Persist order to localStorage and log to Supabase IMMEDIATELY after
      //    sig is known — before polling. This ensures a network blip during
      //    the confirmation poll never loses the record from the history panel.
      const existing = (() => {
        try { return JSON.parse(localStorage.getItem(`paj_user_orders_${walletKey}`) || '[]'); }
        catch { return []; }
      })();

      existing.unshift({
        id: order.id,
        sig,
        ts: Date.now(),
        bank: isTagOfframp ? effectiveBankName : displayBank,
        account: effectiveAcctNumber.trim(),
        name: effectiveAcctName || 'Account Holder',
        recipient_tag: effectiveTag,
        tokenSymbol: liveSelectedToken.symbol,
        token_symbol: liveSelectedToken.symbol,
        cryptoAmount: cryptoLogged,
        amount: cryptoLogged,
        fiatAmount: fiatLogged,
        fiatCurrency: selectedCountry.currency,
        usdValue: usdLogged,
        type: 'p2p_offramp',
        depositAddress: order.address,
      });
      localStorage.setItem(`paj_user_orders_${walletKey}`, JSON.stringify(existing.slice(0, 100)));
      // Only persist Offramp details to localStorage (not TAG — those are private)
      if (!isTagOfframp) {
        localStorage.setItem(`paj_account_number_${walletKey}`, effectiveAcctNumber.trim());
        localStorage.setItem(`paj_bank_name_${walletKey}`, displayBank);
        localStorage.setItem(`paj_account_name_${walletKey}`, effectiveAcctName || 'Account Holder');
        localStorage.setItem(`paj_account_number_default`, effectiveAcctNumber.trim());
        localStorage.setItem(`paj_bank_name_default`, displayBank);
        localStorage.setItem(`paj_account_name_default`, effectiveAcctName || 'Account Holder');
      }

      // Log to Supabase immediately with PENDING status so the
      // record exists even if the confirmation poll times out due to a blip.
      await logP2PTransaction({
        signature: sig,
        userAddress: walletKey,
        orderId: order.id,
        tokenSymbol: liveSelectedToken.symbol,
        cryptoAmount: cryptoLogged,
        fiatCurrency: selectedCountry.currency,
        fiatAmount: fiatLogged,
        usdValue: usdLogged,
        bankName: isTagOfframp ? effectiveBankName : displayBank,
        accountNumber: effectiveAcctNumber.trim(),
        accountName: effectiveAcctName || 'Account Holder',
        status: 'PENDING',
        userEmail: sessionEmail || (publicKey ? localStorage.getItem(`paj_sessionEmail_${walletKey}`) : '') || localStorage.getItem('paj_manual_sessionEmail') || undefined,
        depositAddress: order.address,
        recipientTag: effectiveTag,
        type: 'p2p_offramp',
      }).catch(err => console.warn('[Offramp] Initial logP2PTransaction notice:', err));

      // 8. Poll for on-chain confirmation (with history search and mempool rebroadcast)
      let confirmed = false;
      const deadline = Date.now() + 75_000;
      let pollCount = 0;
      while (Date.now() < deadline) {
        pollCount++;
        const status = await connection.getSignatureStatus(sig, { searchTransactionHistory: true }).catch(() => null);
        const conf = status?.value?.confirmationStatus;
        if (conf === 'confirmed' || conf === 'finalized') { confirmed = true; break; }
        if (status?.value?.err) throw new Error('Transaction rejected: ' + JSON.stringify(status.value.err));

        // Periodic rebroadcast every 10s to ensure transaction is not dropped by congested mempools
        if (pollCount % 5 === 0 && usingRelayer && serialized) {
          fetch(getRelayEndpoint('/api/relay'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ serializedTransaction: serialized }),
          }).catch(() => {});
        }

        await new Promise(r => setTimeout(r, 2000));
      }

      if (!confirmed) {
        // Last-chance check — one final RPC call in case the poll window expired
        // during a brief network hiccup while the tx was actually confirming.
        const finalStatus = await connection.getSignatureStatus(sig).catch(() => null);
        const finalConf = finalStatus?.value?.confirmationStatus;
        if (finalConf === 'confirmed' || finalConf === 'finalized') {
          confirmed = true;
        }
      }

      if (!confirmed) {
        // Mark as TIMEOUT in Supabase — the PENDING record is already saved above,
        // so the history panel will still show this order.
        updateP2PTransactionStatus(order.id, 'ERROR', sig);
        setP2pError(`Transaction sent but confirmation timed out. Check Solscan: ${sig.slice(0, 8)}…`);
        return;
      }

      // Record on-chain broadcast confirmation in Supabase immediately!
      // Transitions from INIT -> PENDING with the on-chain signature attached.
      updateP2PTransactionStatus(order.id, 'PENDING', sig);

      // Show modal immediately with PENDING status
      setSuccessDetails({
        amount: `${finalSendAmount.toFixed(4)} ${liveSelectedToken.symbol}`,
        fiat: `${selectedCountry.symbol}${fiatAmountText}`,
        bank: isTagOfframp ? effectiveBankName : displayBank,
        account: effectiveAcctNumber,
        name: effectiveAcctName || 'Account Holder',
        orderId: order.id,
        sig,
        status: 'PENDING',
        recipientTag: effectiveTag
      });
      setShowSuccess(true);

      // Fast balance refresh immediately after offramp/tag transaction confirms
      onRefreshBalances?.();
      setTimeout(() => onRefreshBalances?.(), 1500);
      setTimeout(() => onRefreshBalances?.(), 3500);

      // Clear form fields in the UI
      clearAllP2PFields();

      // Start WebSocket observer — updates the modal status live when PajCash confirms
      if (offrampSocketRef.current) {
        try { offrampSocketRef.current.disconnect(); } catch { /* ignore */ }
        offrampSocketRef.current = null;
      }

      const observer = observeOrder({
        orderId: order.id,
        onOrderUpdate: (data) => {
          const newStatus = (data?.status || '').toUpperCase();
          if (newStatus === 'COMPLETED' || newStatus === 'SUCCESSFUL' || newStatus === 'CONFIRMED') {
            // ✓ Write final status to Supabase immediately
            updateP2PTransactionStatus(order.id, 'COMPLETED', data?.txHash || data?.signature || null);
            // Update modal to show TRANSFER CONFIRMED
            setSuccessDetails(prev => prev ? { ...prev, status: newStatus } : prev);
            loadPayoutLogs();
            if (offrampSocketRef.current) {
              try { offrampSocketRef.current.disconnect(); } catch { /* ignore */ }
              offrampSocketRef.current = null;
            }
          } else if (newStatus === 'FAILED') {
            // ✓ Write FAILED status to Supabase immediately
            updateP2PTransactionStatus(order.id, 'ERROR', null);
            setSuccessDetails(prev => prev ? { ...prev, status: 'FAILED' } : prev);
            loadPayoutLogs();
            if (offrampSocketRef.current) {
              try { offrampSocketRef.current.disconnect(); } catch { /* ignore */ }
              offrampSocketRef.current = null;
            }
          } else if (newStatus === 'PAID') {
            // ✓ Write PAID status to Supabase immediately
            updateP2PTransactionStatus(order.id, 'PENDING', null);
            setSuccessDetails(prev => prev ? { ...prev, status: 'PAID' } : prev);
            loadPayoutLogs();
          }
        }
      });
      offrampSocketRef.current = observer;
      observer.connect().catch(() => { /* ignore connection error */ });

      // Background REST polling fallback for connected-wallet offramp completion
      // Ensures Supabase updates to COMPLETED even if WebSocket drops or user closes modal
      const pollToken = sessionToken || effectiveAuthToken;
      if (pollToken && order?.id) {
        let pollAttempts = 0;
        const bgPollTimer = setInterval(async () => {
          pollAttempts += 1;
          if (pollAttempts > 40) { // stop after ~4 minutes
            clearInterval(bgPollTimer);
            return;
          }
          try {
            const res = await getTransaction(pollToken, order.id);
            const data = res?.data || res;
            const st = (data?.status || '').toUpperCase();
            if (['COMPLETED', 'SUCCESSFUL', 'CONFIRMED', 'DONE', 'SUCCESS', 'SETTLED', 'PAID_OUT'].includes(st)) {
              clearInterval(bgPollTimer);
              await updateP2PTransactionStatus(order.id, 'COMPLETED', data?.txHash || data?.signature || null);
              setSuccessDetails(prev => prev && prev.orderId === order.id ? { ...prev, status: st } : prev);
              loadPayoutLogs();
            } else if (['FAILED', 'CANCELLED', 'EXPIRED', 'REJECTED'].includes(st)) {
              clearInterval(bgPollTimer);
              await updateP2PTransactionStatus(order.id, 'ERROR', null);
              setSuccessDetails(prev => prev && prev.orderId === order.id ? { ...prev, status: 'FAILED' } : prev);
              loadPayoutLogs();
            }
          } catch (_) {}
        }, 6000);
      }

      // Refresh history after 2s
      setTimeout(loadPayoutLogs, 2000);
    } catch (err) {
      console.error('Transaction failed:', err);
      const rawMsg = err?.message || 'Transaction failed';
      let friendlyMsg = rawMsg;
      if (/session.*(invalid|expired)|unauthorized/i.test(rawMsg)) {
        if (publicKey) localStorage.removeItem('paj_sessionToken_' + publicKey.toBase58());
        localStorage.removeItem('paj_manual_sessionToken');
        setSessionToken('');
        setAuthStep('input_email');
        const fallbackEmail = userTagData?.email || sessionEmail || (publicKey ? localStorage.getItem('paj_sessionEmail_' + publicKey.toBase58()) : '');
        if (fallbackEmail && !emailInput) setEmailInput(fallbackEmail);
        setShowAuthModal(true);
        setP2pError('Session expired. Please verify your email OTP to complete your transfer.');
        return;
      } else if (rawMsg.toLowerCase().includes('not connected') || rawMsg.toLowerCase().includes('walletnotconnected')) {
        friendlyMsg = 'Wallet connection lost. Please refresh your wallet and try again.';
      } else if (rawMsg.toLowerCase().includes('user rejected') || rawMsg.toLowerCase().includes('cancelled') || rawMsg.toLowerCase().includes('rejected')) {
        friendlyMsg = 'Transaction cancelled in wallet.';
      }
      setP2pError(friendlyMsg);
      // Keep user logged in and display error cleanly on screen
    } finally {
      setSubmitting(false);
    }
  };

  // ── Wallet not connected guard ────────────────────────────────────────────
  if ((!connected || !publicKey) && !isManualOfframp) {
    return null;
  }

  const renderCountrySelector = () => (
    <div ref={countryPickerRef} className="p2p-country-selector" style={{ position: 'relative' }}>
      <div className="curr-selector" onClick={() => setCountryOpen(!countryOpen)}>
        <span className="curr-flag">{selectedCountry.flag}</span>
        <span style={{ marginLeft: '4px' }}>{selectedCountry.code}</span>
        <span className="curr-chevron" style={{ marginLeft: '6px' }}>▼</span>
      </div>
      {countryOpen && (
        <div className="drop-menu" style={{ right: 0, zIndex: 100, minWidth: '220px' }}>
          <div style={{ padding: '8px', borderBottom: '1px solid var(--border)' }} onClick={e => e.stopPropagation()}>
            <input
              type="text"
              placeholder="Search country..."
              value={countrySearch}
              onChange={e => setCountrySearch(e.target.value)}
              style={{ width: '100%', padding: '6px 10px', background: 'rgba(0,0,0,0.2)', border: '1px solid var(--border)', borderRadius: '6px', color: 'white', fontSize: '12px', outline: 'none' }}
            />
          </div>
          <div style={{ maxHeight: '200px', overflowY: 'auto' }}>
            {filteredCountries.map(c => {
              const isLiveCountry = LIVE_COUNTRY_CODES.has(c.code);
              return (
                <div
                  key={c.code}
                  className={`drop-item ${selectedCountry.code === c.code ? 'sel' : ''} ${!isLiveCountry ? 'country-coming-soon' : ''}`}
                  onClick={() => {
                    if (!isLiveCountry) return; // block non-Nigeria selection
                    setSelectedCountry(c);
                    setCountryOpen(false);
                    setCountrySearch('');
                  }}
                  style={{ opacity: isLiveCountry ? 1 : 0.55, cursor: isLiveCountry ? 'pointer' : 'not-allowed' }}
                >
                  <span className="curr-flag">{c.flag}</span>
                  <span className="di-code" style={{ marginLeft: '8px' }}>{c.code}</span>
                  <span className="di-name">{c.name}</span>
                  {!isLiveCountry && (
                    <span style={{
                      marginLeft: 'auto',
                      fontSize: '9px',
                      fontWeight: '700',
                      color: '#f59e0b',
                      background: 'rgba(245,158,11,0.12)',
                      border: '1px solid rgba(245,158,11,0.3)',
                      borderRadius: '4px',
                      padding: '1px 5px',
                      letterSpacing: '0.03em',
                      textTransform: 'uppercase',
                      flexShrink: 0,
                    }}>Soon</span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="p2p-panel-wrap">

      {/* API error banner */}
      {isLiveRoute && apiError && (
        <div style={{
          background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)',
          borderRadius: '12px', padding: '12px 14px', fontSize: '12px', color: '#f87171',
          marginBottom: '1.25rem', lineHeight: '1.5',
        }}>
          <strong>Payout Gateway Offline:</strong> {apiError}
        </div>
      )}

      {/* If not connected and not yet in manual offramp, show the Guest Mode entry banner */}
      {false && !showHistoryView && !publicKey && !isManualOfframp && (
        <div style={{ marginBottom: '14px' }}>
          <button
            type="button"
            onClick={() => {
              setIsManualOfframp(true);
              setMode('sell');
            }}
            style={{
              width: '100%',
              background: 'linear-gradient(135deg, rgba(163, 230, 53, 0.14), rgba(163, 230, 53, 0.04))',
              border: '1px solid rgba(163, 230, 53, 0.4)',
              color: 'var(--lime)',
              fontSize: '12px',
              fontWeight: '700',
              padding: '10px 14px',
              borderRadius: '14px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
              transition: 'all 0.2s ease',
              boxShadow: '0 2px 10px rgba(0,0,0,0.2)'
            }}
          >
            <span style={{ fontSize: '13px' }}>•</span>
            <span>Offramp Without Connecting Wallet (Guest Mode)</span>
            <span style={{ fontSize: '13px' }}>→</span>
          </button>
        </div>
      )}

      {/* Header Row: Sell (Offramp) ↔ Buy (Onramp) segmented button replaces P2P Trades title and toggle switch */}
      <div className="title-row" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', position: 'relative', zIndex: 10, flexWrap: 'wrap', gap: '8px' }}>
        {showHistoryView ? (
          <h2 className="card-title" style={{ margin: 0, fontSize: '1.25rem' }}>
            Transaction History
          </h2>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {isManualOfframp && (
              <button
                type="button"
                onClick={() => {
                  setIsManualOfframp(false);
                  handleSetMode('sell');
                  if (onExitGuest) onExitGuest();
                }}
                style={{
                  background: 'rgba(255, 255, 255, 0.06)',
                  border: '1px solid rgba(255, 255, 255, 0.15)',
                  color: 'rgba(255, 255, 255, 0.8)',
                  fontSize: '11px',
                  fontWeight: '600',
                  padding: '5px 12px',
                  borderRadius: '14px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px'
                }}
              >
                <span>←</span>
                <span>Exit</span>
              </button>
            )}

            {/* Offramp and Onramp buttons — replaces P2P Trades title and toggle switch */}
            <div style={{
              display: 'inline-flex',
              background: 'rgba(255, 255, 255, 0.05)',
              padding: '3px',
              borderRadius: '24px',
              border: '1px solid rgba(255, 255, 255, 0.12)'
            }}>
              <button
                type="button"
                onClick={() => handleSetMode('sell')}
                style={{
                  background: mode === 'sell' ? 'var(--lime)' : 'transparent',
                  color: mode === 'sell' ? '#0d1f14' : 'rgba(255, 255, 255, 0.75)',
                  border: 'none',
                  borderRadius: '20px',
                  padding: '5px 14px',
                  fontSize: '11px',
                  fontWeight: '800',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease',
                  boxShadow: mode === 'sell' ? '0 2px 8px rgba(163, 230, 53, 0.3)' : 'none',
                }}
              >
                Sell (Offramp)
              </button>
              <button
                type="button"
                onClick={() => handleSetMode('buy')}
                style={{
                  background: mode === 'buy' ? 'var(--lime)' : 'transparent',
                  color: mode === 'buy' ? '#0d1f14' : 'rgba(255, 255, 255, 0.75)',
                  border: 'none',
                  borderRadius: '20px',
                  padding: '5px 14px',
                  fontSize: '11px',
                  fontWeight: '800',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease',
                  boxShadow: mode === 'buy' ? '0 2px 8px rgba(163, 230, 53, 0.3)' : 'none',
                }}
              >
                Buy (Onramp)
              </button>
            </div>
          </div>
        )}

        {/* Right side controls: My Tag, History, Country picker */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {!showHistoryView && (sessionToken || publicKey || manualWalletAddress) && (
            <button
              type="button"
              onClick={() => {
                if (userTagData) {
                  setTagModalInput(userTagData.tag_name || '');
                  setTagModalBank(userTagData.bank_name || 'Choose Bank');
                  setTagModalAcctNumber(userTagData.account_number || '');
                  setTagModalAcctName(userTagData.account_name || '');
                  setTagModalPhone(userTagData.phone_number || '');
                  setTagModalBvn(userTagData.bvn || '');
                  setTagModalNin(userTagData.nin || '');
                  setManualTagModalWallet(userTagData.wallet_address || manualWalletAddress || (publicKey ? publicKey.toBase58() : ''));
                }
                setShowTagModal(true);
              }}
              style={{
                background: userTagData?.bvn ? 'rgba(163, 230, 53, 0.12)' : 'rgba(255, 255, 255, 0.06)',
                border: userTagData?.bvn ? '1px solid rgba(163, 230, 53, 0.3)' : '1px solid rgba(255, 255, 255, 0.15)',
                color: userTagData?.bvn ? 'var(--lime)' : 'white',
                fontSize: '11px',
                fontWeight: '600',
                padding: '5px 12px',
                borderRadius: '14px',
                cursor: 'pointer'
              }}
            >
              {userTagData
                ? ((userTagData.bvn && userTagData.phone_number && userTagData.nin)
                    ? '✓ My Tag'
                    : 'My Tag (KYC)')
                : 'Create Tag'}
            </button>
          )}

          {!showHistoryView && (
            <button 
              onClick={() => {
                setShowHistoryView(true);
                loadPayoutLogs();
              }}
              style={{ 
                background: 'rgba(255,255,255,0.06)', 
                border: '1px solid rgba(255,255,255,0.12)', 
                color: 'rgba(255,255,255,0.85)', 
                cursor: 'pointer', 
                padding: '5px 10px',
                borderRadius: '10px',
                transition: 'all 0.2s',
                display: 'flex',
                alignItems: 'center',
                gap: '5px',
                fontSize: '11px',
                fontWeight: '600'
              }}
              title="Transaction History"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10"></circle>
                <polyline points="12 6 12 12 16 14"></polyline>
              </svg>
              <span>History</span>
            </button>
          )}

          {!showHistoryView && renderCountrySelector()}
        </div>
      </div>

      {!showHistoryView && (
        <p className="card-sub" style={{ marginBottom: '1.25rem' }}>
          {mode === 'buy'
            ? 'Receive crypto directly to your wallet.'
            : 'Send money to any Bank account or Fiat Tag.'
          }
        </p>
      )}

      {showHistoryView ? (
        <div className="p2p-history-view" style={{ animation: 'fadeIn 0.2s ease-in-out' }}>
          <div style={{ marginBottom: '1.25rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <button 
              onClick={() => setShowHistoryView(false)}
              style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)', borderRadius: '8px', color: 'white', cursor: 'pointer', padding: '6px 10px', display: 'flex', alignItems: 'center', gap: '4px', fontSize: '12px' }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>
              Back
            </button>
            {payoutLogs.length > 0 && (
              <button
                onClick={handleDownloadP2PHistoryPdf}
                title="Download PDF Statement"
                aria-label="Download P2P history as PDF"
                style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border)', borderRadius: '8px', color: 'rgba(255,255,255,0.8)', cursor: 'pointer', padding: '6px 9px', display: 'flex', alignItems: 'center', gap: '5px', fontSize: '11px' }}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
                PDF
              </button>
            )}
          </div>
          {loadingLogs ? (
              <div style={{ fontSize: '12px', color: 'var(--text3)', fontStyle: 'italic', textAlign: 'center', padding: '24px' }}>
                <span className="p2p-mini-spinner" /> Loading history...
              </div>
          ) : logError ? (
              <div style={{ fontSize: '11px', color: '#f87171', background: 'rgba(239,68,68,0.08)', padding: '8px 12px', borderRadius: '8px', border: '1px solid rgba(239,68,68,0.2)' }}>
                • {logError}
              </div>
          ) : paginatedLogs.length === 0 ? (
              <div style={{ fontSize: '12px', color: 'var(--text3)', textAlign: 'center', padding: '24px' }}>
                No payout history found.
              </div>
          ) : (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', minHeight: '300px' }}>
                {paginatedLogs.map(log => {
                  const tokenLogo = getTokenLogo(log.mint || 'USDC');
                  const bankMeta = log.bank ? getBankMetadata(log.bank) : null;
                  
                  // Get token symbol
                  const tokenSymbol = log.tokenSymbol || (log.mint ? (selectableTokens.find(t => t.mint === log.mint)?.symbol || 'USDC') : 'USDC');
                  
                  // Get crypto amount
                  const cryptoAmt = log.cryptoAmount || log.amount || 0;
                  const formattedCrypto = `${cryptoAmt.toFixed(4)} ${tokenSymbol}`;

                  // Determine display name using shared helper (same logic as receipt)
                  const displayName = getCleanNameForLog(log).toUpperCase();

                  return (
                    <div 
                      key={log._id || log.id}
                      onClick={() => setSelectedLog(log)}
                      style={{
                        background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border)',
                        borderRadius: '12px', padding: '12px', fontSize: '12px',
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                        cursor: 'pointer', transition: 'background 0.15s',
                      }}
                      onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.06)'}
                      onMouseLeave={e => e.currentTarget.style.background = 'rgba(255,255,255,0.02)'}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        {/* Overlapping double circular icons */}
                        <div style={{ position: 'relative', width: '38px', height: '38px', flexShrink: 0 }}>
                          {/* Token Logo */}
                          {tokenLogo ? (
                            <img 
                              src={tokenLogo} 
                              alt="token" 
                              style={{ 
                                position: 'absolute', top: 0, left: 0, 
                                width: '26px', height: '26px', borderRadius: '50%', 
                                zIndex: 1, border: '2px solid rgba(18, 18, 18, 1)' 
                              }} 
                              onError={(e) => { e.target.style.display = 'none'; e.target.nextElementSibling.style.display = 'flex'; }}
                            />
                          ) : null}
                          <div 
                            style={{ 
                              position: 'absolute', top: 0, left: 0, 
                              width: '26px', height: '26px', borderRadius: '50%', 
                              background: 'rgba(255,255,255,0.1)', color: 'white', 
                              display: tokenLogo ? 'none' : 'flex', alignItems: 'center', justifyContent: 'center', 
                              fontSize: '9px', fontWeight: 'bold', zIndex: 1, 
                              border: '2px solid rgba(18, 18, 18, 1)' 
                            }}
                          >
                            {tokenSymbol.slice(0, 3)}
                          </div>

                          {/* Bank Logo */}
                          {bankMeta && bankMeta.logo ? (
                            <img 
                              src={bankMeta.logo} 
                              alt="bank" 
                              style={{ 
                                position: 'absolute', bottom: 0, right: 0, 
                                width: '20px', height: '20px', borderRadius: '50%', 
                                zIndex: 2, border: '2px solid rgba(18, 18, 18, 1)',
                                objectFit: 'cover'
                              }} 
                              onError={(e) => { e.target.style.display = 'none'; e.target.nextElementSibling.style.display = 'flex'; }}
                            />
                          ) : null}
                          <div 
                            style={{ 
                              position: 'absolute', bottom: 0, right: 0, 
                              width: '20px', height: '20px', borderRadius: '50%', 
                              background: bankMeta ? bankMeta.color : 'var(--border)', 
                              color: 'white', display: (bankMeta && bankMeta.logo) ? 'none' : 'flex', alignItems: 'center', 
                              justifyContent: 'center', fontSize: '8px', fontWeight: 'bold', 
                              zIndex: 2, border: '2px solid rgba(18, 18, 18, 1)' 
                            }}
                          >
                            {bankMeta ? bankMeta.initial : 'BK'}
                          </div>
                        </div>

                        {/* Texts */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                          <span 
                            style={{ 
                              color: 'white', fontWeight: 'bold', fontSize: '13px',
                              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                              maxWidth: '160px', display: 'block' 
                            }}
                            title={displayName}
                          >
                            {displayName}
                          </span>
                          <span style={{ color: 'var(--text3)', fontSize: '11px' }}>
                            {log.createdAt ? getRelativeTime(log.createdAt) : 'Recent'}
                          </span>
                        </div>
                      </div>

                      {/* Right Details */}
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                          <span style={{ color: 'white', fontWeight: 'bold', fontSize: '13px' }}>
                            {formattedCrypto}
                          </span>
                          {log.sig && (
                            <a 
                              href={`https://solscan.io/tx/${log.sig}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              style={{ color: 'var(--text3)', display: 'inline-flex', alignItems: 'center', transition: 'color 0.15s' }}
                              onMouseEnter={e => e.currentTarget.style.color = 'var(--lime)'}
                              onMouseLeave={e => e.currentTarget.style.color = 'var(--text3)'}
                            >
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <line x1="7" y1="17" x2="17" y2="7"></line>
                                <polyline points="7 7 17 7 17 17"></polyline>
                              </svg>
                            </a>
                          )}
                        </div>
                        <span style={{ 
                          color: isConfirmed(log.status) ? 'var(--lime)' : isSettling(log.status) ? '#eab308' : log.status === 'FAILED' ? '#ef4444' : 'rgba(255,255,255,0.4)', 
                          fontSize: '11px', fontWeight: 'bold'
                        }}>
                          {isConfirmed(log.status) ? 'Confirmed' : isSettling(log.status) ? 'Settling…' : log.status === 'FAILED' ? 'Failed' : 'Pending'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
              
              {/* Pagination Controls — numbered buttons */}
              {totalPages > 1 && (
                <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '6px', marginTop: '16px', paddingTop: '16px', borderTop: '1px solid var(--border)', flexWrap: 'wrap' }}>
                  <button
                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    style={{ background: 'none', border: 'none', color: currentPage === 1 ? 'var(--text3)' : 'white', cursor: currentPage === 1 ? 'not-allowed' : 'pointer', fontSize: '12px', padding: '4px 8px' }}
                  >
                    Prev
                  </button>
                  {Array.from({ length: totalPages }, (_, i) => i + 1)
                    .filter(p => p === 1 || p === totalPages || Math.abs(p - currentPage) <= 2)
                    .reduce((acc, p, idx, arr) => {
                      if (idx > 0 && p - arr[idx - 1] > 1) acc.push('…');
                      acc.push(p);
                      return acc;
                    }, [])
                    .map((p, i) =>
                      p === '…' ? (
                        <span key={`ellipsis-${i}`} style={{ color: 'var(--text3)', fontSize: '12px', padding: '4px 2px' }}>…</span>
                      ) : (
                        <button
                          key={p}
                          onClick={() => setCurrentPage(p)}
                          style={{
                            minWidth: '28px', height: '28px', borderRadius: '6px', fontSize: '12px',
                            background: currentPage === p ? 'var(--lime)' : 'rgba(255,255,255,0.05)',
                            color: currentPage === p ? '#000' : 'white',
                            border: currentPage === p ? 'none' : '1px solid var(--border)',
                            cursor: 'pointer', fontWeight: currentPage === p ? '700' : '400',
                          }}
                        >
                          {p}
                        </button>
                      )
                    )
                  }
                  <button
                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                    disabled={currentPage === totalPages}
                    style={{ background: 'none', border: 'none', color: currentPage === totalPages ? 'var(--text3)' : 'white', cursor: currentPage === totalPages ? 'not-allowed' : 'pointer', fontSize: '12px', padding: '4px 8px' }}
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <>


      {/* ── LIVE OFFRAMP ROUTE ── */}
      {isLiveRoute ? (
        authStep === 'checking' ? (
          // Fetching session from Supabase — brief spinner
          <div style={{
            display: 'flex', flexDirection: 'column', alignItems: 'center',
            justifyContent: 'center', padding: '40px 24px', gap: '14px',
            background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border)',
            borderRadius: '16px', marginBottom: '1.25rem',
          }}>
            <span className="p2p-mini-spinner" style={{ width: '24px', height: '24px', borderWidth: '3px' }} />
            <span style={{ fontSize: '13px', color: 'rgba(255,255,255,0.45)' }}>Restoring session...</span>
          </div>
        ) : authStep !== 'logged_in' ? (
          <div className="p2p-auth-container" style={{
            background: 'rgba(255, 255, 255, 0.02)',
            border: '1px solid var(--border)',
            borderRadius: '16px',
            padding: '24px',
            textAlign: 'center',
            marginBottom: '1.25rem',
            backdropFilter: 'blur(10px)'
          }}>
            <h3 style={{ fontSize: '16px', fontWeight: 'bold', color: 'var(--lime)', marginBottom: '20px' }}>
              Verify Your Email
            </h3>

            {authError && (
              <div style={{
                background: 'rgba(239, 68, 68, 0.08)',
                border: '1px solid rgba(239, 68, 68, 0.2)',
                borderRadius: '8px',
                padding: '8px 10px',
                fontSize: '11px',
                color: '#f87171',
                marginBottom: '14px',
                textAlign: 'left',
                lineHeight: '1.4'
              }}>
                ✕ {authError}
              </div>
            )}

            {authStep === 'input_email' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div className="field" style={{ textAlign: 'left', marginBottom: 0 }}>
                  <div className="field-label">Email Address</div>
                  <div className="input-wrap">
                    <input
                      type="email"
                      value={emailInput}
                      onChange={e => setEmailInput(e.target.value)}
                      placeholder="name@example.com"
                      disabled={authLoading}
                    />
                  </div>
                </div>
                <button
                  className="send-btn"
                  onClick={handleInitiateSession}
                  disabled={authLoading || !emailInput}
                  style={{ marginTop: '8px' }}
                >
                  {authLoading ? 'Sending code...' : 'Send Verification Code'}
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div className="field" style={{ textAlign: 'left', marginBottom: 0 }}>
                  <div className="field-label">Enter 4-Digit OTP</div>
                  <div className="input-wrap">
                    <input
                      type="text"
                      maxLength={4}
                      value={otpInput}
                      onChange={e => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      placeholder="0000"
                      disabled={authLoading}
                      style={{ textAlign: 'center', letterSpacing: '0.5em', fontSize: '18px' }}
                    />
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '10px', marginTop: '8px' }}>
                  <button
                    className="send-btn"
                    onClick={() => { setAuthStep('input_email'); setAuthError(null); }}
                    disabled={authLoading}
                    style={{ flex: 1, background: 'rgba(255,255,255,0.06)', color: 'white' }}
                  >
                    Back
                  </button>
                  <button
                    className="send-btn"
                    onClick={handleVerifySession}
                    disabled={authLoading || otpInput.trim().length !== 4}
                    style={{ flex: 2 }}
                  >
                    {authLoading ? 'Verifying...' : 'Verify & Connect'}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <>
            {resolvedTagData ? (
              /* ── Verified Fiat Tag Recipient Card (Remaining fields disappeared!) ── */
              <div className="field" style={{ marginBottom: '1.25rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <div className="field-label" style={{ marginBottom: 0 }}>Recipient</div>
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '11px',
                    color: 'var(--lime)',
                    fontWeight: '700',
                    background: 'rgba(163,230,53,0.12)',
                    padding: '2px 8px',
                    borderRadius: '12px'
                  }}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                    <span>Verified Tag</span>
                  </div>
                </div>

                <div style={{
                  background: 'rgba(255, 255, 255, 0.04)',
                  border: '1px solid rgba(163, 230, 53, 0.35)',
                  borderRadius: '14px',
                  padding: '12px 14px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  boxShadow: '0 4px 16px rgba(0, 0, 0, 0.25)'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <div style={{
                      width: '38px',
                      height: '38px',
                      borderRadius: '50%',
                      background: 'rgba(163, 230, 53, 0.15)',
                      border: '1px solid rgba(163, 230, 53, 0.3)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: 'var(--lime)',
                      fontWeight: '800',
                      fontSize: '17px'
                    }}>
                      $
                    </div>
                    <div>
                      <div style={{ color: 'white', fontWeight: '800', fontSize: '16px', letterSpacing: '0.02em' }}>
                        {recipientTagInput.startsWith('$') ? recipientTagInput : `$${resolvedTagData.tag_name || recipientTagInput}`}
                      </div>
                      <div style={{ fontSize: '11px', color: 'rgba(255, 255, 255, 0.45)', marginTop: '2px' }}>
                        Linked recipient destination verified
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setRecipientTagInput('');
                      setResolvedTagData(null);
                      setTagLookupError(null);
                    }}
                    style={{
                      background: 'rgba(255, 255, 255, 0.06)',
                      border: '1px solid rgba(255, 255, 255, 0.16)',
                      borderRadius: '10px',
                      padding: '6px 12px',
                      color: 'rgba(255, 255, 255, 0.85)',
                      fontSize: '11px',
                      fontWeight: '600',
                      cursor: 'pointer',
                      transition: 'all 0.15s ease'
                    }}
                    onMouseEnter={e => {
                      e.currentTarget.style.background = 'rgba(255, 255, 255, 0.12)';
                      e.currentTarget.style.color = '#fff';
                    }}
                    onMouseLeave={e => {
                      e.currentTarget.style.background = 'rgba(255, 255, 255, 0.06)';
                      e.currentTarget.style.color = 'rgba(255, 255, 255, 0.85)';
                    }}
                  >
                    Change
                  </button>
                </div>
              </div>
            ) : (
              /* ── Fiat Tag Search & Optional Standard Bank Inputs ── */
              <>
                {/* Fiat Tag Input Field */}
                <div className="field" style={{ position: 'relative', marginBottom: '10px', zIndex: (isTagInputFocused && tagQueryText.length >= 3 && matchingPastTags.length > 0) ? 1200 : 2 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                    <div className="field-label" style={{ marginBottom: 0 }}>Fiat Tag (Recipient)</div>
                    <span style={{ fontSize: '11px', color: 'rgba(255, 255, 255, 0.4)' }}>
                      Search tag or use bank below
                    </span>
                  </div>

                  <div className="input-wrap" style={{ opacity: canTransact ? 1 : 0.6, display: 'flex', alignItems: 'center' }}>
                    <span style={{ color: 'var(--lime)', fontWeight: '700', fontSize: '15px', marginRight: '4px', userSelect: 'none' }}>$</span>
                    <input
                      type="text"
                      value={recipientTagInput.replace(/^\$/, '')}
                      onChange={e => {
                        const val = e.target.value.replace(/[^a-zA-Z0-9_]/g, '');
                        setRecipientTagInput(val ? `$${val}` : '');
                        setIsTagInputFocused(true);
                      }}
                      onFocus={() => setIsTagInputFocused(true)}
                      onBlur={() => setTimeout(() => setIsTagInputFocused(false), 250)}
                      placeholder="Search recipient tag (e.g. username)..."
                      disabled={!canTransact}
                      style={{ fontSize: '14px', fontWeight: '600', flex: 1 }}
                    />
                    {resolvingTag && (
                      <span className="p2p-mini-spinner" style={{ marginLeft: '8px' }} />
                    )}
                    {recipientTagInput && (
                      <button
                        type="button"
                        onClick={() => {
                          setRecipientTagInput('');
                          setResolvedTagData(null);
                          setTagLookupError(null);
                        }}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: 'rgba(255, 255, 255, 0.4)',
                          fontSize: '14px',
                          cursor: 'pointer',
                          padding: '0 4px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center'
                        }}
                        title="Clear tag"
                      >
                        ✕
                      </button>
                    )}
                  </div>

                  {/* Past Tag autocomplete dropdown */}
                  {isTagInputFocused && tagQueryText.length >= 3 && matchingPastTags.length > 0 && (
                    <div
                      style={{
                        position: 'absolute',
                        top: 'calc(100% + 4px)',
                        left: 0,
                        right: 0,
                        background: '#131822',
                        border: '1px solid rgba(163,230,53,0.25)',
                        borderRadius: '12px',
                        padding: '8px',
                        zIndex: 1300,
                        boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
                      }}
                    >
                      <div style={{ padding: '4px 8px 6px 8px', fontSize: '10px', fontWeight: '700', color: 'var(--lime)', textTransform: 'uppercase', letterSpacing: '0.06em', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span>Recent Tags ({matchingPastTags.length})</span>
                        <span style={{ fontSize: '9px', color: 'rgba(255,255,255,0.4)', textTransform: 'none' }}>Tap to fill</span>
                      </div>
                      {matchingPastTags.map((tag, idx) => (
                        <div
                          key={tag}
                          onMouseDown={e => {
                            e.preventDefault();
                            setRecipientTagInput(tag.startsWith('$') ? tag : `$${tag}`);
                            setIsTagInputFocused(false);
                          }}
                          style={{
                            padding: '10px 12px',
                            borderRadius: '10px',
                            background: 'rgba(255,255,255,0.05)',
                            marginBottom: idx < matchingPastTags.length - 1 ? '4px' : 0,
                            cursor: 'pointer',
                            border: '1px solid rgba(255,255,255,0.08)',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            transition: 'background 0.15s, border-color 0.15s',
                          }}
                          onMouseEnter={e => {
                            e.currentTarget.style.background = 'rgba(163,230,53,0.12)';
                            e.currentTarget.style.borderColor = 'rgba(163,230,53,0.3)';
                          }}
                          onMouseLeave={e => {
                            e.currentTarget.style.background = 'rgba(255,255,255,0.05)';
                            e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)';
                          }}
                        >
                          <span style={{ color: 'var(--lime)', fontWeight: '700', fontSize: '14px' }}>
                            {tag.startsWith('$') ? tag : `$${tag}`}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div style={{ marginTop: '6px', minHeight: '16px', fontSize: '12px' }}>
                    {resolvingTag ? (
                      <span style={{ fontStyle: 'italic', color: 'var(--text3)' }}>
                        <span className="p2p-mini-spinner" /> Searching Tag...
                      </span>
                    ) : tagLookupError ? (
                      <span style={{ color: '#f87171' }}>
                        {tagLookupError}
                      </span>
                    ) : null}
                  </div>
                </div>

                {/* Divider between Tag search and Bank inputs */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', margin: '6px 0 14px 0' }}>
                      <div style={{ flex: 1, height: '1px', background: 'rgba(255, 255, 255, 0.08)' }} />
                      <span style={{ fontSize: '10.5px', color: 'rgba(255, 255, 255, 0.4)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                        or pay with bank account
                      </span>
                      <div style={{ flex: 1, height: '1px', background: 'rgba(255, 255, 255, 0.08)' }} />
                    </div>

                    {/* Account Number — shown first */}
                    <div className="field" style={{ position: 'relative', zIndex: (isAcctInputFocused && acctQueryText.length >= 3 && matchingPastAccounts.length > 0) ? 1200 : 2 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                        <div className="field-label" style={{ marginBottom: 0 }}>Account Number</div>
                        <div style={{ display: 'flex', gap: '8px' }}>
                          <button className="p2p-btn-badge" onClick={handlePaste} disabled={!canTransact} style={{ opacity: canTransact ? 1 : 0.6 }}>Paste</button>
                          <button
                            className="p2p-btn-badge"
                            onClick={() => setScannerActive(true)}
                            disabled={!canTransact}
                            style={{ opacity: canTransact ? 1 : 0.6, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                            title="Scan QR Code"
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                              <rect x="2" y="2" width="20" height="20" rx="4" stroke="currentColor" strokeWidth="2.5" fill="none" />
                              <rect x="1" y="10" width="22" height="4" fill="currentColor" />
                            </svg>
                          </button>
                        </div>
                      </div>

                      <div style={{ position: 'relative' }}>
                        <div className="input-wrap" style={{ opacity: canTransact ? 1 : 0.6 }}>
                          <input
                            type="text"
                            autoComplete="off"
                            data-lpignore="true"
                            value={accountNumber}
                            onChange={e => {
                              const val = e.target.value;
                              if (val.startsWith('$') || val.startsWith('@')) {
                                setRecipientTagInput(val);
                                setAccountNumber('');
                                setIsTagInputFocused(true);
                                return;
                              }
                              setAccountNumber(val);
                              setIsAcctInputFocused(true);
                            }}
                            onFocus={() => setIsAcctInputFocused(true)}
                            onBlur={() => setTimeout(() => setIsAcctInputFocused(false), 250)}
                            placeholder="Enter 10-digit number or search name..."
                            disabled={!canTransact}
                          />
                        </div>

                        {/* Saved Accounts Suggestions */}
                        {isAcctInputFocused && acctQueryText.length >= 3 && matchingPastAccounts.length > 0 && (
                          <div
                            className="p2p-account-suggestions"
                            style={{
                              position: 'absolute',
                              top: 'calc(100% + 4px)',
                              left: 0,
                              right: 0,
                              background: '#131822',
                              border: '1px solid rgba(163, 230, 53, 0.4)',
                              borderRadius: '14px',
                              padding: '8px',
                              zIndex: 1500,
                              boxShadow: '0 16px 40px rgba(0,0,0,0.95), 0 0 25px rgba(163, 230, 53, 0.2)',
                              maxHeight: '220px',
                              overflowY: 'auto',
                              backdropFilter: 'blur(16px)',
                            }}
                          >
                            <div style={{ padding: '4px 8px 6px 8px', fontSize: '10px', fontWeight: '700', color: 'var(--lime)', textTransform: 'uppercase', letterSpacing: '0.06em', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <span>Select Saved Account ({matchingPastAccounts.length})</span>
                              <span style={{ fontSize: '9px', color: 'rgba(255,255,255,0.4)', textTransform: 'none' }}>Tap to choose</span>
                            </div>
                            {matchingPastAccounts.map((acc, idx) => (
                              <div
                                key={`${acc.accountNumber}_${idx}`}
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  handleSelectPastAccount(acc);
                                }}
                                onTouchStart={(e) => {
                                  e.preventDefault();
                                  handleSelectPastAccount(acc);
                                }}
                                onClick={(e) => {
                                  e.preventDefault();
                                  handleSelectPastAccount(acc);
                                }}
                                style={{
                                  padding: '10px 12px',
                                  borderRadius: '10px',
                                  background: 'rgba(255,255,255,0.05)',
                                  marginBottom: idx < matchingPastAccounts.length - 1 ? '4px' : 0,
                                  cursor: 'pointer',
                                  border: '1px solid rgba(255,255,255,0.08)',
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  transition: 'background 0.15s, border-color 0.15s',
                                }}
                                onMouseEnter={e => e.currentTarget.style.background = 'rgba(163, 230, 53, 0.12)'}
                                onMouseLeave={e => e.currentTarget.style.background = 'rgba(255,255,255,0.05)'}
                              >
                                <div>
                                  <div style={{ fontSize: '13px', fontWeight: '700', color: '#ffffff', letterSpacing: '0.04em', fontFamily: 'var(--mono)' }}>
                                    {acc.accountNumber}
                                  </div>
                                  <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.6)', marginTop: '2px' }}>
                                    {acc.bankName}
                                  </div>
                                </div>
                                {acc.accountName && (
                                  <div style={{ textAlign: 'right', maxWidth: '140px' }}>
                                    <span style={{ fontSize: '11px', fontWeight: '600', color: 'var(--lime)', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                      {acc.accountName}
                                    </span>
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div style={{ marginTop: '6px', minHeight: '16px', fontSize: '12px', color: 'var(--lime)', fontWeight: 'bold' }}>
                        {accountNumber && selectedBank !== 'Choose Bank' && (
                          resolvingName
                            ? <span style={{ fontStyle: 'italic', color: 'var(--text3)', fontWeight: 'normal' }}><span className="p2p-mini-spinner" /> Resolving...</span>
                            : accountName && (
                              <span
                                className="animated-fade-in"
                                style={{ color: accountName === 'No Bank Match' ? '#f87171' : 'var(--lime)' }}
                              >
                                {accountName}
                              </span>
                            )
                        )}
                      </div>
                    </div>

                    {/* Bank selector — shown second */}
                    <div className="field" style={{ position: 'relative' }}>
                      <div className="field-label">Bank</div>
                      <div
                        className="input-wrap"
                        onClick={() => { if (canTransact) setBankOpen(!bankOpen); }}
                        style={{ cursor: canTransact ? 'pointer' : 'not-allowed', justifyContent: 'space-between', opacity: canTransact ? 1 : 0.6 }}
                      >
                        {loadingBanks ? (
                          <span style={{ fontSize: '12px', color: 'var(--text3)', fontStyle: 'italic' }}>
                            <span className="p2p-mini-spinner" /> Loading banks...
                          </span>
                        ) : (
                          <span style={{ color: selectedBank === 'Choose Bank' ? 'var(--text3)' : 'var(--text)' }}>
                            {selectedBank}
                          </span>
                        )}
                        <span style={{ color: 'var(--text3)', fontSize: '11px' }}>▼</span>
                      </div>

                      {bankOpen && (
                        <div className="drop-menu" style={{ left: 0, right: 0, width: '100%', zIndex: 1000 }} onClick={e => e.stopPropagation()}>
                          <div style={{ padding: '8px', borderBottom: '1px solid var(--border)' }}>
                            <input
                              type="text"
                              placeholder="Search bank name..."
                              value={bankSearch}
                              autoFocus
                              onChange={e => setBankSearch(e.target.value)}
                              style={{
                                width: '100%',
                                padding: '6px 10px',
                                background: 'rgba(0,0,0,0.2)',
                                border: '1px solid var(--border)',
                                borderRadius: '6px',
                                color: 'white',
                                fontSize: '12px',
                                outline: 'none',
                              }}
                            />
                          </div>
                          <div ref={bankListScrollRef} style={{ maxHeight: '220px', overflowY: 'auto' }}>
                            {filteredBanksList.map(b => {
                              const meta = getBankMetadata(b);
                              const isSelected = selectedBank === b;
                              return (
                                <div
                                  key={b}
                                  className={`drop-item ${isSelected ? 'sel' : ''}`}
                                  onClick={() => { setSelectedBank(b); setBankOpen(false); setBankSearch(''); }}
                                  style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px', cursor: 'pointer' }}
                                >
                                  {meta.logo ? (
                                    <img
                                      src={meta.logo} alt={meta.name}
                                      onError={e => { e.target.style.display = 'none'; e.target.nextSibling.style.display = 'flex'; }}
                                      style={{ width: '22px', height: '22px', borderRadius: '50%', objectFit: 'cover' }}
                                    />
                                  ) : null}
                                  <div
                                    className="bank-avatar"
                                    style={{
                                      display: meta.logo ? 'none' : 'flex',
                                      width: '22px', height: '22px', borderRadius: '50%',
                                      background: meta.color, color: 'white', fontSize: '9px',
                                      fontWeight: 'bold', alignItems: 'center', justifyContent: 'center',
                                      flexShrink: 0,
                                    }}
                                  >
                                    {meta.initial}
                                  </div>
                                  <span className="di-name" style={{ marginLeft: 0 }}>{b}</span>
                                </div>
                              );
                            })}
                            {filteredBanksList.length === 0 && (
                              <div style={{ fontSize: '11px', color: 'var(--text3)', fontStyle: 'italic', padding: '12px', textAlign: 'center' }}>
                                {bankSearch ? `No banks matching "${bankSearch}"` : 'No banks found'}
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
              </>
            )}

            {/* Amount + Token Row */}
            <div style={{ marginBottom: '0.95rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px' }}>
                <div className="field-label" style={{ marginBottom: 0, textTransform: 'none', fontSize: '13px', fontWeight: '500', color: 'rgba(255,255,255,0.6)', letterSpacing: 'normal' }}>
                  Amount
                </div>
                {/* Clickable fee tooltip */}
                <div
                  ref={amountTooltipRef}
                  style={{ position: 'relative', display: 'inline-flex', cursor: 'pointer' }}
                  onClick={() => setShowAmountTooltip(v => !v)}
                >
                  <svg
                    width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                    style={{ color: 'var(--lime)', filter: 'drop-shadow(0 0 4px rgba(163,230,53,0.5))' }}
                  >
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="16" x2="12" y2="12" />
                    <line x1="12" y1="8" x2="12.01" y2="8" />
                  </svg>
                  {showAmountTooltip && (
                    <div
                      onClick={e => { e.stopPropagation(); setShowAmountTooltip(false); }}
                      style={{
                        position: 'absolute', bottom: '24px', left: '-6px',
                        background: 'var(--card)', border: '1px solid var(--border)',
                        borderRadius: '12px', padding: '12px 24px 10px 14px', fontSize: '11px', color: 'var(--text)',
                        width: '230px', maxWidth: 'calc(100vw - 60px)', lineHeight: '1.6', zIndex: 300, cursor: 'pointer',
                        boxShadow: '0 10px 30px rgba(0, 0, 0, 0.6), 0 0 15px rgba(163, 230, 53, 0.1)',
                        backdropFilter: 'blur(16px)', textAlign: 'center',
                      }}
                    >
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); setShowAmountTooltip(false); }}
                        style={{
                          position: 'absolute', top: '6px', right: '8px', background: 'none',
                          border: 'none', color: 'var(--text3)', fontSize: '12px',
                          cursor: 'pointer', padding: '2px', lineHeight: 1
                        }}
                      >
                        ✕
                      </button>
                      fiatwallet takes a <strong style={{ color: 'var(--lime)' }}>0.4% platform fee</strong> (min $0.10) on every offramp to serve you better.
                    </div>
                  )}
                </div>
              </div>
              <div className="amount-block" style={{ marginTop: '4px', opacity: canTransact ? 1 : 0.6, padding: '14px 16px' }}>
                {/* Top Row: Input & Token Selector */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  {/* Left Part: Input & symbol */}
                  <div style={{ display: 'flex', flex: 1, flexDirection: 'row', alignItems: 'center', gap: '6px' }}>
                    {offrampInputMode === 'fiat' && (
                      <span style={{
                        color: amount ? 'white' : 'rgba(255, 255, 255, 0.38)',
                        fontWeight: '500',
                        fontSize: '32px',
                        fontFamily: 'var(--ff)',
                        lineHeight: 1,
                        userSelect: 'none'
                      }}>
                        {selectedCountry.symbol}
                      </span>
                    )}
                    <input
                      className="amount-num"
                      type="number"
                      placeholder="0"
                      value={amount}
                      onChange={e => setAmount(e.target.value)}
                      disabled={!canTransact}
                      style={{
                        fontSize: '32px',
                        fontWeight: '500',
                        fontFamily: 'var(--ff)',
                        width: '100%',
                        flex: 1,
                        color: 'white',
                        padding: 0,
                        lineHeight: 1,
                      }}
                    />
                  </div>

                  {/* Right Part: Token selector dropdown */}
                  <div className="drop-wrap" style={{ position: 'relative' }}>
                    <div
                      className="input-wrap"
                      onClick={() => { if (canTransact) setTokenOpen(!tokenOpen); }}
                      style={{
                        cursor: canTransact ? 'pointer' : 'not-allowed',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        background: 'rgba(255,255,255,0.06)',
                        border: '1px solid var(--border)',
                        borderRadius: '24px',
                        padding: '6px 12px',
                        fontWeight: 600,
                        color: 'white',
                        userSelect: 'none',
                        transition: 'background 0.2s, border-color 0.2s',
                      }}
                      onMouseEnter={(e) => { if (canTransact) e.currentTarget.style.background = 'rgba(255,255,255,0.1)'; }}
                      onMouseLeave={(e) => { if (canTransact) e.currentTarget.style.background = 'rgba(255,255,255,0.06)'; }}
                    >
                      {liveSelectedToken.logoURI ? (
                        <img src={liveSelectedToken.logoURI} alt={liveSelectedToken.symbol} style={{ width: '18px', height: '18px', borderRadius: '50%' }} />
                      ) : (
                        <div style={{ width: '18px', height: '18px', borderRadius: '50%', background: 'rgba(255,255,255,0.1)', color: 'white', fontSize: '9px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold' }}>
                          {liveSelectedToken.symbol.slice(0, 2)}
                        </div>
                      )}
                      <span style={{ fontSize: '13px', fontWeight: '500' }}>{liveSelectedToken.symbol}</span>
                      <svg width="10" height="6" viewBox="0 0 10 6" fill="none" xmlns="http://www.w3.org/2000/svg" style={{ color: 'rgba(255,255,255,0.6)', marginLeft: '2px' }}>
                        <path d="M1 1L5 5L9 1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                      </svg>
                    </div>

                    {tokenOpen && (
                      <div className="drop-menu" style={{ right: 0, minWidth: '220px', zIndex: 100 }}>
                        {selectableTokens.filter(t => t.symbol === 'USDC' || t.symbol === 'USDT' || t.symbol === 'SOL').map(t => {
                          const isLiveToken = t.symbol === 'USDC' || t.symbol === 'USDT' || t.symbol === 'SOL';
                          return (
                            <div
                              key={t.mint || t.symbol}
                              className={`drop-item ${liveSelectedToken.symbol === t.symbol ? 'sel' : ''}`}
                              onClick={() => {
                                if (!isLiveToken) return;
                                setSelectedToken(t);
                                setTokenOpen(false);
                              }}
                              style={{
                                display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 12px',
                                opacity: isLiveToken ? 1 : 0.55,
                                cursor: isLiveToken ? 'pointer' : 'not-allowed',
                              }}
                            >
                              {t.logoURI ? (
                                <img src={t.logoURI} alt={t.symbol} style={{ width: '20px', height: '20px', borderRadius: '50%' }} />
                              ) : (
                                <div style={{ width: '20px', height: '20px', borderRadius: '50%', background: 'rgba(255,255,255,0.1)', color: 'white', fontSize: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold' }}>
                                  {t.symbol.slice(0, 2)}
                                </div>
                              )}
                              <span className="di-code" style={{ marginLeft: 0 }}>{t.symbol}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {/* ── Input Mode Toggle & Routing Indicator ── */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    {(routingState === 'routing' || routingState === 'loading_market') && (
                      <span className="amount-converted" style={{ fontSize: '12px', color: 'rgba(255,255,255,0.38)', fontFamily: 'var(--ff)', fontStyle: 'italic' }}>
                        <span className="p2p-mini-spinner" /> Routing...
                      </span>
                    )}
                    <div className="input-mode-toggle">
                      <button
                        type="button"
                        className={`imt-btn ${offrampInputMode === 'fiat' ? 'active' : ''}`}
                        onClick={() => {
                          if (offrampInputMode !== 'fiat') {
                            setOfframpInputMode('fiat');
                            if (amount && Number(amount) > 0 && ngnRate > 0) {
                              setAmount((Number(amount) * ngnRate).toFixed(2));
                            }
                          }
                        }}
                      >
                        {selectedCountry.code}
                      </button>
                      <button
                        type="button"
                        className={`imt-btn ${offrampInputMode === 'crypto' ? 'active' : ''}`}
                        onClick={() => {
                          if (offrampInputMode !== 'crypto') {
                            setOfframpInputMode('crypto');
                            if (amount && Number(amount) > 0 && ngnRate > 0) {
                              setAmount((Number(amount) / ngnRate).toFixed(4));
                            }
                          }
                        }}
                      >
                        {liveSelectedToken.symbol}
                      </button>
                    </div>
                  </div>

                  {/* Token balance with small MAX button before the quantity */}
                  {!isManualOfframp && publicKey && liveSelectedToken.balance != null && (
                    <div style={{ display: 'flex', alignItems: 'center', fontSize: '12px', color: 'rgba(255, 255, 255, 0.38)', fontWeight: 'normal', fontFamily: 'var(--ff)' }}>
                      <button
                        type="button"
                        onClick={() => {
                          const balance = liveSelectedToken.balance || 0;
                          if (balance <= 0) {
                            setAmount('0');
                            return;
                          }
                          const balanceUsd = balance * (tokenPriceUsd || 1);
                          let rawMaxCrypto;
                          if (balanceUsd > 25.10) {
                            // 0.4% platform fee applies
                            const netUsd = balanceUsd / 1.004;
                            const estimatedFeeUsdc = Math.round(netUsd * 0.004 * 100) / 100;
                            const feeInToken = tokenPriceUsd > 0 ? estimatedFeeUsdc / tokenPriceUsd : estimatedFeeUsdc;
                            rawMaxCrypto = Math.max(0, balance - feeInToken);
                          } else {
                            // 0.10 USD minimum floor applies
                            const feeInToken = tokenPriceUsd > 0 ? 0.10 / tokenPriceUsd : 0.10;
                            rawMaxCrypto = Math.max(0, balance - feeInToken);
                          }
                          // Reserve gas buffer for native SOL only if relayer is NOT active/available
                          const isRelayerSponsoring = Boolean(getEffectiveRelayerPublicKey());
                          const gasReserve = (!isRelayerSponsoring && liveSelectedToken.symbol === 'SOL') ? 0.005 : 0;
                          rawMaxCrypto = Math.max(0, rawMaxCrypto - gasReserve);
                          if (offrampInputMode === 'crypto') {
                            const maxCrypto = Math.floor(rawMaxCrypto * 10000) / 10000;
                            setAmount(maxCrypto > 0 ? maxCrypto.toString() : '0');
                          } else {
                            const maxFiat = Math.floor((rawMaxCrypto * ngnRate) * 100) / 100;
                            setAmount(maxFiat > 0 ? maxFiat.toString() : '0');
                          }
                        }}
                        disabled={!canTransact}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: 'var(--lime)',
                          cursor: 'pointer',
                          padding: 0,
                          fontSize: '10px',
                          fontWeight: '700',
                          letterSpacing: '0.05em',
                          marginRight: '6px',
                          opacity: canTransact ? 0.85 : 0.5,
                          transition: 'opacity 0.2s',
                        }}
                        onMouseEnter={(e) => { if (canTransact) e.currentTarget.style.opacity = '1'; }}
                        onMouseLeave={(e) => { if (canTransact) e.currentTarget.style.opacity = '0.85'; }}
                      >
                        MAX
                      </button>
                      <span>
                        {liveSelectedToken.balance.toLocaleString(undefined, { maximumFractionDigits: 4 })} {liveSelectedToken.symbol}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Exchange rate + Limit */}
              {pajRates?.offRampRate?.rate && (
                <div style={{ marginTop: '6px', fontSize: '11px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ color: 'rgba(255,255,255,0.38)' }}>
                    1 {liveSelectedToken.symbol} = {selectedCountry.symbol}{ngnRate.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    {liveSelectedToken.symbol === 'SOL' && (
                      <span style={{ marginLeft: '4px', color: 'var(--lime)', fontSize: '10px' }}>(Live Rate)</span>
                    )}
                  </span>
                  <span style={{ color: 'rgba(255,255,255,0.38)', fontWeight: '500' }}>
                    Limit: $0.6 - $5,000
                  </span>
                </div>
              )}
              {liveSelectedToken.symbol === 'SOL' && (
                <div style={{ marginTop: '4px', fontSize: '10.5px', color: 'rgba(255,255,255,0.4)', lineHeight: '1.3' }}>
                  • SOL price updates in real-time and locks upon order placement.
                </div>
              )}
            </div>

            {p2pError && (
              <div style={{
                background: 'rgba(239, 68, 68, 0.08)',
                border: '1px solid rgba(239, 68, 68, 0.2)',
                borderRadius: '8px',
                padding: '10px 12px',
                fontSize: '11px',
                color: '#f87171',
                marginBottom: '12px',
                textAlign: 'left',
                lineHeight: '1.4'
              }}>
                ✕ {p2pError}
              </div>
            )}

            {/* Offramp validation error messages */}
            {parsedAmt > 0 && offrampBelowMinimum && (
              <div style={{
                background: 'rgba(239, 68, 68, 0.08)',
                border: '1px solid rgba(239, 68, 68, 0.2)',
                borderRadius: '8px',
                padding: '10px 12px',
                fontSize: '11px',
                color: '#f87171',
                marginBottom: '12px',
                textAlign: 'left',
                lineHeight: '1.4'
              }}>
                ✕ Minimum offramp is $0.60 worth of {liveSelectedToken.symbol}. Please increase your amount.
              </div>
            )}
            {parsedAmt > 0 && offrampExceedsMaximum && (
              <div style={{
                background: 'rgba(239, 68, 68, 0.08)',
                border: '1px solid rgba(239, 68, 68, 0.2)',
                borderRadius: '8px',
                padding: '10px 12px',
                fontSize: '11px',
                color: '#f87171',
                marginBottom: '12px',
                textAlign: 'left',
                lineHeight: '1.4'
              }}>
                ✕ Maximum offramp limit is $5,000.00 worth of {liveSelectedToken.symbol}. Please decrease your amount.
              </div>
            )}
            {!isManualOfframp && parsedAmt > 0 && offrampExceedsBalance && !offrampBelowMinimum && (
              <div style={{
                background: 'rgba(239, 68, 68, 0.08)',
                border: '1px solid rgba(239, 68, 68, 0.2)',
                borderRadius: '8px',
                padding: '10px 12px',
                fontSize: '11px',
                color: '#f87171',
                marginBottom: '12px',
                textAlign: 'left',
                lineHeight: '1.4'
              }}>
                ✕ Insufficient balance. You need {baseCryptoAmount.toFixed(4)} {liveSelectedToken.symbol} but only have {walletBalance.toLocaleString(undefined, { maximumFractionDigits: 4 })} {liveSelectedToken.symbol} in your wallet.
              </div>
            )}

            {/* Submit button */}
            <button
              className="send-btn"
              onClick={() => {
                if (isManualOfframp) {
                  handleManualOfframpSubmit();
                } else {
                  handleSubmit();
                }
              }}
              disabled={submitting || !isFormValid}
              style={{ opacity: (submitting || !isFormValid) ? 0.6 : 1, cursor: (submitting || !isFormValid) ? 'not-allowed' : 'pointer' }}
            >
              {submitting && <span className="p2p-mini-spinner" style={{ marginRight: '6px' }} />}
              {submitting
                ? 'Processing...'
                : (!isLiveRoute || apiError
                  ? 'Payout Gateway Offline'
                  : (amount && Number(amount) > 0 && baseCryptoAmount > 0
                    ? (offrampInputMode === 'crypto'
                        ? `SEND ${selectedCountry.symbol}${parsedAmt.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                        : `SEND ${baseCryptoAmount.toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 6 })} ${liveSelectedToken.symbol}`
                      )
                    : 'Send'
                  )
                )}
            </button>
        </>
      ) ) : (
        /* ── Buy (Onramp) Mode — Nigeria only ── */
        selectedCountry.code === 'NGA' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>

          {/* NGN Amount & Target Token Block */}
          <div className="field">
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px' }}>
              <div className="field-label" style={{ marginBottom: 0, textTransform: 'none', fontSize: '13px', fontWeight: '500', color: 'rgba(255,255,255,0.6)', letterSpacing: 'normal' }}>
                Amount
              </div>
              {/* Clickable fee tooltip */}
              <div
                ref={onrampTooltipRef}
                style={{ position: 'relative', display: 'inline-flex', cursor: 'pointer' }}
                onClick={() => setShowOnrampTooltip(v => !v)}
              >
                <svg
                  width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                  style={{ color: 'var(--lime)', filter: 'drop-shadow(0 0 4px rgba(163,230,53,0.5))' }}
                >
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="16" x2="12" y2="12" />
                  <line x1="12" y1="8" x2="12.01" y2="8" />
                </svg>
                {showOnrampTooltip && (
                  <div
                    onClick={e => { e.stopPropagation(); setShowOnrampTooltip(false); }}
                    style={{
                      position: 'absolute', bottom: '24px', left: '-6px',
                      background: 'var(--card)', border: '1px solid var(--border)',
                      borderRadius: '12px', padding: '12px 24px 10px 14px', fontSize: '11px', color: 'var(--text)',
                      width: '230px', maxWidth: 'calc(100vw - 60px)', lineHeight: '1.6', zIndex: 300, cursor: 'pointer',
                      boxShadow: '0 10px 30px rgba(0, 0, 0, 0.6), 0 0 15px rgba(163, 230, 53, 0.1)',
                      backdropFilter: 'blur(16px)', textAlign: 'center',
                    }}
                  >
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); setShowOnrampTooltip(false); }}
                      style={{
                        position: 'absolute', top: '6px', right: '8px', background: 'none',
                        border: 'none', color: 'var(--text3)', fontSize: '12px',
                        cursor: 'pointer', padding: '2px', lineHeight: 1
                      }}
                    >
                      ✕
                    </button>
                    fiatwallet takes a <strong style={{ color: 'var(--lime)' }}>0.4% platform fee</strong> (min $0.10) on every onramp to serve you better.
                  </div>
                )}
              </div>
            </div>
            <div className="amount-block" style={{ marginTop: '4px', padding: '14px 16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                {/* Left Part: NGN Input */}
                <div style={{ display: 'flex', flex: 1, flexDirection: 'row', alignItems: 'center', gap: '6px' }}>
                  {onrampInputMode === 'fiat' && (
                    <span style={{ color: onrampAmount ? 'white' : 'rgba(255, 255, 255, 0.38)', fontWeight: '500', fontSize: '32px', fontFamily: 'var(--ff)', lineHeight: 1, userSelect: 'none' }}>
                      {selectedCountry.symbol}
                    </span>
                  )}
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder={isOnrampKycRequired ? "Complete KYC to buy" : "0"}
                    value={isOnrampKycRequired ? "" : onrampAmount}
                    disabled={isOnrampKycRequired}
                    onChange={e => {
                      if (isOnrampKycRequired) return;
                      const val = e.target.value.replace(/[^0-9.]/g, '');
                      setOnrampAmount(val);
                      setOnrampOrder(null);
                      setOnrampStatus(null);
                    }}
                    style={{
                      fontSize: isOnrampKycRequired ? '20px' : '32px',
                      fontWeight: '500',
                      fontFamily: 'var(--ff)',
                      width: '100%',
                      flex: 1,
                      color: isOnrampKycRequired ? 'rgba(255, 255, 255, 0.38)' : 'white',
                      padding: 0,
                      lineHeight: 1,
                      background: 'transparent',
                      border: 'none',
                      outline: 'none',
                      cursor: isOnrampKycRequired ? 'not-allowed' : 'text'
                    }}
                  />
                </div>

                {/* Right Part: Token selector dropdown */}
                <div className="drop-wrap" style={{ position: 'relative' }}>
                  <div
                    className="input-wrap"
                    onClick={() => setTokenOpen(!tokenOpen)}
                    style={{
                      cursor: 'pointer',
                      background: 'rgba(255,255,255,0.06)',
                      border: '1px solid var(--border)',
                      borderRadius: '24px',
                      padding: '6px 12px',
                      fontWeight: 600,
                      color: 'white',
                      userSelect: 'none',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      transition: 'background 0.2s, border-color 0.2s',
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(255,255,255,0.1)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = 'rgba(255,255,255,0.06)'; }}
                  >
                    {liveSelectedToken.logoURI ? (
                      <img src={liveSelectedToken.logoURI} alt={liveSelectedToken.symbol} style={{ width: '18px', height: '18px', borderRadius: '50%' }} />
                    ) : (
                      <div style={{ width: '18px', height: '18px', borderRadius: '50%', background: 'rgba(255,255,255,0.1)', color: 'white', fontSize: '9px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold' }}>
                        {liveSelectedToken.symbol.slice(0, 2)}
                      </div>
                    )}
                    <span style={{ fontSize: '13px', fontWeight: '500' }}>{liveSelectedToken.symbol}</span>
                    <svg width="10" height="6" viewBox="0 0 10 6" fill="none" xmlns="http://www.w3.org/2000/svg" style={{ color: 'rgba(255,255,255,0.6)', marginLeft: '2px' }}>
                      <path d="M1 1L5 5L9 1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                    </svg>
                  </div>

                  {tokenOpen && (
                    <div className="drop-menu" style={{ right: 0, minWidth: '240px', maxHeight: '300px', overflowY: 'auto', zIndex: 100 }}>
                      {!isManualOfframp && (
                        <input
                          type="text"
                          placeholder="Search ticker or address..."
                          value={tokenSearchQuery}
                          onChange={(e) => setTokenSearchQuery(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          style={{
                            width: 'calc(100% - 16px)',
                            margin: '8px',
                            padding: '6px 10px',
                            background: 'rgba(255, 255, 255, 0.05)',
                            border: '1px solid rgba(255, 255, 255, 0.1)',
                            borderRadius: '12px',
                            color: 'white',
                            fontSize: '12px',
                            outline: 'none',
                          }}
                          autoFocus
                        />
                      )}
                      {searchingTokens ? (
                        <div style={{ padding: '10px', textAlign: 'center', fontSize: '12px', color: 'rgba(255,255,255,0.5)' }}>Searching...</div>
                      ) : tokenSearchQuery.trim() !== '' ? (
                        tokenSearchResults.length === 0 ? (
                          <div style={{ padding: '10px', textAlign: 'center', fontSize: '12px', color: 'rgba(255,255,255,0.5)' }}>No tokens found</div>
                        ) : (
                          tokenSearchResults.map(t => (
                            <div
                              key={t.mint || t.symbol}
                              className={`drop-item ${liveSelectedToken.symbol === t.symbol ? 'sel' : ''}`}
                              onClick={() => {
                                setSelectedToken(t);
                                setTokenOpen(false);
                                setTokenSearchQuery('');
                              }}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '8px',
                                padding: '10px 12px',
                                cursor: 'pointer',
                              }}
                            >
                              {t.logoURI ? (
                                <img src={t.logoURI} alt={t.symbol} style={{ width: '20px', height: '20px', borderRadius: '50%' }} />
                              ) : (
                                <div style={{ width: '20px', height: '20px', borderRadius: '50%', background: 'rgba(255,255,255,0.1)', color: 'white', fontSize: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold' }}>
                                  {t.symbol.slice(0, 2)}
                                </div>
                              )}
                              <span className="di-code" style={{ marginLeft: 0 }}>{t.symbol}</span>
                              <span style={{ fontSize: '10px', color: 'rgba(255,255,255,0.3)', marginLeft: 'auto', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap', maxWidth: '80px' }}>
                                {t.mint.slice(0, 4)}...{t.mint.slice(-4)}
                              </span>
                            </div>
                          ))
                        )
                      ) : (
                        selectableTokens.filter(t => t.symbol === 'USDC' || t.symbol === 'USDT' || t.symbol === 'SOL').map(t => {
                          const isLiveToken = t.symbol === 'USDC' || t.symbol === 'USDT' || t.symbol === 'SOL';
                          return (
                            <div
                              key={t.mint || t.symbol}
                              className={`drop-item ${liveSelectedToken.symbol === t.symbol ? 'sel' : ''}`}
                              onClick={() => {
                                if (!isLiveToken) return;
                                setSelectedToken(t);
                                setTokenOpen(false);
                              }}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '8px',
                                padding: '10px 12px',
                                opacity: isLiveToken ? 1 : 0.55,
                                cursor: isLiveToken ? 'pointer' : 'not-allowed',
                              }}
                            >
                              {t.logoURI ? (
                                <img src={t.logoURI} alt={t.symbol} style={{ width: '20px', height: '20px', borderRadius: '50%' }} />
                              ) : (
                                <div style={{ width: '20px', height: '20px', borderRadius: '50%', background: 'rgba(255,255,255,0.1)', color: 'white', fontSize: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold' }}>
                                  {t.symbol.slice(0, 2)}
                                </div>
                              )}
                              <span className="di-code" style={{ marginLeft: 0 }}>{t.symbol}</span>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Bottom Row of block: Fiat mode label (token mode disabled) */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: '10px', marginTop: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <div className="input-mode-toggle">
                    <button type="button" className="imt-btn active">{selectedCountry.code}</button>
                  </div>
                </div>
              </div>
            </div>

            {/* Exchange rate + Limit — shown below Amount input block */}
            {pajRates?.onRampRate?.rate && (
              <div style={{ marginTop: '6px', fontSize: '11px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ color: 'rgba(255,255,255,0.38)' }}>
                  1 {liveSelectedToken.symbol} ≈ {selectedCountry.symbol}{displayOnrampRate.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
                <span style={{ color: 'rgba(255,255,255,0.38)', fontWeight: '500' }}>
                  Limit: $1 - $2,000
                </span>
              </div>
            )}

            {/* ── You will receive — token quantity preview ── */}
            {parsedOnrampAmt > 0 && displayOnrampAmount > 0 && (
              <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                background: 'rgba(163,230,53,0.06)',
                border: '1px solid rgba(163,230,53,0.18)',
                borderRadius: '12px',
                padding: '10px 14px',
                marginTop: '4px',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {liveSelectedToken.logoURI ? (
                    <img src={liveSelectedToken.logoURI} alt={liveSelectedToken.symbol}
                      style={{ width: '22px', height: '22px', borderRadius: '50%' }} />
                  ) : (
                    <div style={{ width: '22px', height: '22px', borderRadius: '50%', background: 'rgba(163,230,53,0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '10px', fontWeight: '700', color: 'var(--lime)' }}>
                      {liveSelectedToken.symbol.slice(0, 2)}
                    </div>
                  )}
                  <span style={{ fontSize: '12px', color: 'rgba(255,255,255,0.55)' }}>You will receive</span>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <span style={{ fontSize: '16px', fontWeight: '700', color: 'var(--lime)', fontFamily: 'var(--mono)' }}>
                    {displayOnrampAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 })}
                  </span>
                  <span style={{ fontSize: '12px', color: 'rgba(255,255,255,0.55)', marginLeft: '4px' }}>
                    {liveSelectedToken.symbol}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Receiving Solana Wallet Address (when wallet not connected / guest mode) */}
          {(!publicKey || isManualOfframp) && (
            <div className="field" style={{ marginTop: '0', marginBottom: '0.95rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                <div className="field-label" style={{ marginBottom: 0, textTransform: 'none', fontSize: '13px', fontWeight: '500', color: 'rgba(255,255,255,0.6)', letterSpacing: 'normal' }}>
                  Receiving Solana Wallet Address
                </div>
                <button
                  type="button"
                  className="p2p-btn-badge"
                  onClick={async () => {
                    try {
                      const text = await navigator.clipboard.readText();
                      if (text) setGuestOnrampWallet(text.trim());
                    } catch (e) {
                      console.warn('Clipboard read failed:', e);
                    }
                  }}
                  style={{ cursor: 'pointer' }}
                >
                  Paste
                </button>
              </div>

              <div className="input-wrap" style={{ display: 'flex', alignItems: 'center' }}>
                <input
                  type="text"
                  value={guestOnrampWallet}
                  onChange={e => setGuestOnrampWallet(e.target.value.trim())}
                  placeholder="Paste Solana address to receive crypto..."
                  style={{ fontSize: '12.5px', fontFamily: 'var(--mono)', color: 'white', width: '100%' }}
                />
              </div>

              <div style={{ marginTop: '5px', fontSize: '11px', color: 'rgba(255,255,255,0.45)', lineHeight: '1.4' }}>
                {manualWalletAddress && guestOnrampWallet === manualWalletAddress ? (
                  <span style={{ color: 'var(--lime)' }}>✓ Auto-filled from your linked account. Edit anytime to send to another wallet.</span>
                ) : (
                  'Your crypto will be sent directly to this Solana address after payment is confirmed.'
                )}
              </div>
            </div>
          )}

          {/* Tag profile prompt if not yet created */}
          {!userTagData && (
            <div style={{ background: 'rgba(34,211,238,0.06)', border: '1px solid rgba(34,211,238,0.25)', borderRadius: '8px', padding: '10px 14px', fontSize: '11px', color: 'var(--cyan, #22d3ee)', lineHeight: '1.5' }}>
              • Link your bank details and create your Fiat Tag to start buying crypto.
            </div>
          )}

          {onrampError && (
            <div style={{
              background: 'rgba(239,68,68,0.08)',
              border: '1px solid rgba(239,68,68,0.2)',
              borderRadius: '8px',
              padding: '10px 12px',
              fontSize: '11px',
              color: '#f87171',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              textAlign: 'left'
            }}>
              <span>✕ {onrampError}</span>
              {/session.*(invalid|expired)|unauthorized|my tag/i.test(onrampError) && (
                <button
                  type="button"
                  onClick={() => {
                    setOnrampError(null);
                    const fallbackEmail = userTagData?.email || sessionEmail || (publicKey ? localStorage.getItem(`paj_sessionEmail_${publicKey.toBase58()}`) : '');
                    if (fallbackEmail && !emailInput) setEmailInput(fallbackEmail);
                    setPendingOnrampSubmit(true);
                    setShowAuthModal(true);
                  }}
                  style={{
                    background: 'var(--lime)',
                    color: '#000',
                    border: 'none',
                    borderRadius: '6px',
                    padding: '4px 10px',
                    fontWeight: '700',
                    fontSize: '11px',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    flexShrink: 0
                  }}
                >
                  Verify Email →
                </button>
              )}
            </div>
          )}

          {/* ── Bank Details Overlay Card ─────────────────────────────────── */}
          {onrampOrder && (
            <div
              className="p2p-success-overlay"
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.88)', backdropFilter: 'blur(8px)', zIndex: 1000, position: 'fixed', top: 0, left: 0, right: 0, bottom: 0 }}
            >
              <div style={{
                background: 'var(--card)',
                border: '1px solid var(--border)',
                borderRadius: '22px',
                width: '92%',
                maxWidth: '390px',
                padding: '28px 24px 24px 24px',
                position: 'relative',
                boxShadow: '0 25px 60px -10px rgba(0,0,0,0.6)',
                display: 'flex',
                flexDirection: 'column',
                gap: '0px',
              }}>

                {/* Close button — always visible so user can dismiss */}
                <button
                  onClick={() => {
                    if (onrampSocketRef.current) {
                      try { onrampSocketRef.current.disconnect(); } catch {}
                      onrampSocketRef.current = null;
                    }
                    setOnrampOrder(null);
                    setOnrampStatus(null);
                    setOnrampAmount('');
                    setOnrampError(null);
                  }}
                  style={{ position: 'absolute', top: '16px', right: '18px', background: 'rgba(255,255,255,0.07)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '50%', width: '30px', height: '30px', color: 'rgba(255,255,255,0.6)', cursor: 'pointer', fontSize: '14px', display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1 }}
                  title="Close"
                >✕</button>

                {/* Bank icon circle */}
                <div style={{ width: '56px', height: '56px', borderRadius: '50%', background: 'rgba(234,179,8,0.1)', border: '2px solid rgba(234,179,8,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 18px auto', fontSize: '24px' }}>
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--lime)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 21h18M3 10h18M5 10v11M19 10v11M9 10v11M14 10v11M4 10l8-6 8 6" />
                  </svg>
                </div>

                {/* Header */}
                <div style={{ textAlign: 'center', marginBottom: '20px' }}>
                  <div style={{ fontSize: '11px', color: '#8e9aa8', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 600, marginBottom: '6px' }}>
                    Transfer Exactly
                  </div>
                  <div style={{ fontSize: '38px', fontWeight: '800', color: '#fcefdc', letterSpacing: '-0.02em', marginBottom: '4px', fontFamily: 'sans-serif' }}>
                    {(() => {
                      // PajCash dynamically embeds the exact total to pay in the accountName string
                      // e.g. "Paj Inc.(Pay NGN 1,199.64)". We parse this to ensure 100% UI match.
                      const match = (onrampOrder.accountName || '').match(/Pay NGN ([\d,.]+)/i);
                      if (match) return `₦${match[1]}`;
                      return `₦${parsedOnrampAmt.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
                    })()}
                  </div>
                </div>

                {/* Divider */}
                <div style={{ height: '1px', background: 'rgba(255,255,255,0.08)', margin: '0 0 20px 0' }} />

                {/* Bank details rows */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginBottom: '20px' }}>
                  {[
                    ['Bank', onrampOrder.bankName || onrampOrder.bank || '—'],
                    ['Account No.', onrampOrder.accountNumber || onrampOrder.account || '—'],
                    ['Account Name', onrampOrder.accountName || onrampOrder.name || '—'],
                    ['Reference', onrampOrder.reference || onrampOrder.id || '—'],
                  ].map(([label, val]) => (
                    <div key={label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13.5px' }}>
                      <span style={{ color: '#8e9aa8', minWidth: '90px' }}>{label}</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ color: 'white', fontWeight: '700', fontFamily: label === 'Account No.' || label === 'Reference' ? 'monospace' : 'inherit', textAlign: 'right', maxWidth: '210px', wordBreak: 'break-all' }}>{val}</span>
                        {(label === 'Account No.' || label === 'Reference') && (
                          <button
                            onClick={() => { navigator.clipboard?.writeText(String(val)); setCopiedOnrampAcct(label); setTimeout(() => setCopiedOnrampAcct(false), 1500); }}
                            style={{ background: 'none', border: 'none', color: copiedOnrampAcct === label ? 'var(--lime)' : '#8e9aa8', cursor: 'pointer', fontSize: '13px', padding: '2px', flexShrink: 0 }}
                          >
                            {copiedOnrampAcct === label ? '✓' : (
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                              </svg>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Divider */}
                <div style={{ height: '1px', background: 'rgba(255,255,255,0.08)', margin: '0 0 20px 0' }} />

                {/* Status row */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', fontSize: '13px' }}>
                  <span style={{ color: '#8e9aa8' }}>Status</span>
                  <span style={{
                    fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.04em',
                    color: onrampStatus === 'completed' ? '#22c55e' : onrampStatus === 'failed' ? '#ef4444' : (onrampStatus === 'swapping' || onrampStatus === 'forwarding') ? '#60a5fa' : '#eab308',
                  }}>
                    {onrampStatus === 'completed' ? '✓ Completed'
                      : onrampStatus === 'failed' ? '✕ Failed'
                      : onrampStatus === 'forwarding' ? 'Forwarding...'
                      : onrampStatus === 'swapping' ? `Swapping to ${liveSelectedToken.symbol}...`
                      : onrampStatus === 'paid' || onrampStatus === 'processing' ? 'Confirming Payment...'
                      : 'Awaiting Payment'}
                  </span>
                </div>

                {/* Action button */}
                {onrampStatus === 'completed' ? (
                  <button
                    className="send-btn"
                    onClick={() => {
                      if (onrampSocketRef.current) {
                        try { onrampSocketRef.current.disconnect(); } catch {}
                        onrampSocketRef.current = null;
                      }
                      setOnrampOrder(null);
                      setOnrampStatus(null);
                      setOnrampAmount('');
                      setOnrampError(null);
                    }}
                  >
                    Done — Start New Order
                  </button>
                ) : onrampStatus === 'paid' || onrampStatus === 'processing' || onrampStatus === 'swapping' || onrampStatus === 'forwarding' ? (
                  <button
                    className="send-btn"
                    disabled
                    style={{ background: 'rgba(59,130,246,0.08)', border: '1px solid rgba(59,130,246,0.25)', color: '#60a5fa', cursor: 'not-allowed', opacity: 0.85 }}
                  >
                    <span className="p2p-mini-spinner" style={{ marginRight: '8px' }} />
                    {onrampStatus === 'forwarding' ? 'Forwarding USDC...'
                      : onrampStatus === 'swapping' ? `Swapping to ${liveSelectedToken.symbol}...`
                      : 'Confirming Payment...'}
                  </button>
                ) : (
                  <button
                    onClick={async () => {
                      const orderId = onrampOrder.id;
                      setOnrampLoading(true);
                      try {
                        await paidOnrampOrder(orderId, sessionToken);
                        updateP2PTransactionStatus(orderId, 'PENDING');
                      } catch {}
                      setOnrampStatus('paid');
                      setOnrampLoading(false);
                    }}
                    disabled={onrampLoading}
                    className="send-btn"
                    style={{ background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.35)', color: 'var(--lime)', fontWeight: '700', fontSize: '15px' }}
                  >
                    {onrampLoading ? <><span className="p2p-mini-spinner" style={{ marginRight: '8px' }} />Processing...</> : '✓ I Have Paid'}
                  </button>
                )}

              </div>
            </div>
          )}

          {/* Onramp validation error messages */}
          {(parseFloat(onrampAmount) || 0) > 0 && onrampBelowMinimum && (
            <div style={{
              background: 'rgba(239, 68, 68, 0.08)',
              border: '1px solid rgba(239, 68, 68, 0.2)',
              borderRadius: '8px',
              padding: '10px 12px',
              fontSize: '11px',
              color: '#f87171',
              marginBottom: '12px',
              textAlign: 'left',
              lineHeight: '1.4'
            }}>
              ✕ Minimum buy limit is $1.00 worth of {liveSelectedToken.symbol}. Please increase your amount.
            </div>
          )}
          {(parseFloat(onrampAmount) || 0) > 0 && onrampExceedsMaximum && (
            <div style={{
              background: 'rgba(239, 68, 68, 0.08)',
              border: '1px solid rgba(239, 68, 68, 0.2)',
              borderRadius: '8px',
              padding: '10px 12px',
              fontSize: '11px',
              color: '#f87171',
              marginBottom: '12px',
              textAlign: 'left',
              lineHeight: '1.4'
            }}>
              ✕ Maximum buy limit is $2,000.00 worth of {liveSelectedToken.symbol}. Please decrease your amount.
            </div>
          )}

          {/* Notification when KYC is required on Onramp */}
          {isOnrampKycRequired && !onrampOrder && (
            <div style={{
              background: 'rgba(163, 230, 53, 0.06)',
              border: '1px solid rgba(163, 230, 53, 0.25)',
              borderRadius: '10px',
              padding: '11px 14px',
              margin: '12px 0',
              fontSize: '12px',
              color: 'rgba(255, 255, 255, 0.85)',
              lineHeight: '1.4',
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}>
              <span>
                Complete your KYC <span
                  onClick={handleOpenKycModal}
                  style={{ color: 'var(--lime)', fontWeight: '700', textDecoration: 'underline', cursor: 'pointer' }}
                >here</span>
              </span>
            </div>
          )}

          {/* Get Bank Details Button */}
          {!onrampOrder && (
            <button
              className="send-btn"
              onClick={handleOnrampSubmit}
              disabled={isOnrampKycRequired || onrampLoading || !parsedOnrampAmt || parsedOnrampAmt <= 0 || onrampBelowMinimum || onrampExceedsMaximum || ((!publicKey || isManualOfframp) && !guestOnrampWallet.trim())}
              style={{
                opacity: (isOnrampKycRequired || onrampLoading || !parsedOnrampAmt || onrampBelowMinimum || onrampExceedsMaximum || ((!publicKey || isManualOfframp) && !guestOnrampWallet.trim())) ? 0.5 : 1,
                cursor: (isOnrampKycRequired || onrampLoading || !parsedOnrampAmt || onrampBelowMinimum || onrampExceedsMaximum || ((!publicKey || isManualOfframp) && !guestOnrampWallet.trim())) ? 'not-allowed' : 'pointer',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '2px',
                padding: '13px 16px',
                background: isOnrampKycRequired ? 'rgba(255, 255, 255, 0.08)' : undefined,
                color: isOnrampKycRequired ? 'rgba(255, 255, 255, 0.45)' : undefined
              }}
            >
              {isOnrampKycRequired ? (
                <span style={{ fontSize: '14px', fontWeight: '600' }}>Complete KYC to Buy</span>
              ) : onrampLoading ? (
                <>
                  <span className="p2p-mini-spinner" style={{ marginBottom: '2px' }} />
                  <span style={{ fontSize: '13px' }}>Getting Bank Details...</span>
                </>
              ) : parsedOnrampAmt > 0 ? (
                <>
                  <span style={{ fontSize: '16px', fontWeight: '800', letterSpacing: '-0.3px' }}>
                    Pay ₦{parsedOnrampAmt.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                  </span>
                  <span style={{ fontSize: '11px', fontWeight: '500', opacity: 0.75 }}>
                    Get Bank Details →
                  </span>
                </>
              ) : (
                <span style={{ fontSize: '14px' }}>Get Bank Details</span>
              )}
            </button>
          )}


        </div>
        ) : (
        /* ── Coming soon for non-Nigeria Buy ── */
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          minHeight: '320px', textAlign: 'center', padding: '20px 24px',
          background: 'rgba(255,255,255,0.01)', border: '1.5px dashed rgba(255,255,255,0.1)',
          borderRadius: '16px', margin: '10px 0',
        }}>
          <div style={{ fontSize: '38px', marginBottom: '14px', color: 'var(--lime)' }}>•</div>
          <h4 style={{ fontSize: '15px', fontWeight: 'bold', color: 'white', marginBottom: '10px' }}>
            {mode === 'buy' ? 'Buy Coming Soon for this Region' : `${selectedCountry.name} Payouts Coming Soon`}
          </h4>
          <p style={{ fontSize: '11px', color: 'var(--text3)', maxWidth: '300px', lineHeight: '1.5' }}>
            {mode === 'buy'
              ? 'Switch to Nigeria (NGA) to use the live Buy gateway.'
              : `Off-ramp for ${selectedCountry.name} is in development. Select Nigeria (NGA) in Sell mode to use the live PajCash gateway.`
            }
          </p>
        </div>
        )
      )}
      </>
      )}

      {/* ── Success Modal (never auto-closes, user must click Done) ── */}
      {showSuccess && successDetails && (() => {
        const parseFiatNum = (str) => {
          if (!str) return 0;
          const cleaned = str.replace(/[^\d.]/g, '');
          return parseFloat(cleaned) || 0;
        };
        const fiatNum = typeof successDetails.fiat === 'number' ? successDetails.fiat : parseFiatNum(successDetails.fiat);
        const fiatValStr = `${selectedCountry.symbol}${fiatNum.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
        const cryptoValStr = successDetails.amount;
        const recipientName = successDetails.name ? successDetails.name.toUpperCase() : 'PENDING';
        const accountNumber = successDetails.account || '—';
        const bankName = successDetails.bank || '—';
        const dateStr = formatTransactionDate(successDetails.createdAt || new Date().toISOString());
        const statusVal = isConfirmed(successDetails.status) ? 'Confirmed' : isSettling(successDetails.status) ? 'Settling…' : 'Pending';
        const statusHeader = `TRANSFER ${statusVal.toUpperCase()}`;
        const bankMeta = bankName !== '—' ? getBankMetadata(bankName) : null;
        const orderId = successDetails.orderId || successDetails.id || successDetails._id || '—';
        const sig = successDetails.sig;

        return (
          <div className="p2p-success-overlay" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(6px)', zIndex: 1000, position: 'fixed', top: 0, left: 0, right: 0, bottom: 0 }}>
            <div 
              style={{
                background: 'var(--card)',
                border: '1px solid var(--border)',
                borderRadius: '22px',
                width: '92%',
                maxWidth: '380px',
                padding: '30px 24px 24px 24px',
                position: 'relative',
                boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
              }}
            >
              {/* Circular Status Icon */}
              <div 
                style={{
                  width: '56px',
                  height: '56px',
                  borderRadius: '50%',
                  background: statusVal === 'Confirmed' ? 'rgba(34, 197, 94, 0.1)' : statusVal === 'Settling…' ? 'rgba(234, 179, 8, 0.1)' : 'rgba(255, 255, 255, 0.05)',
                  border: statusVal === 'Confirmed' ? '2px solid rgba(34, 197, 94, 0.4)' : statusVal === 'Settling…' ? '2px solid rgba(234, 179, 8, 0.4)' : '2px solid rgba(255, 255, 255, 0.15)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 20px auto'
                }}
              >
                {statusVal === 'Confirmed' ? (
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#22c55e" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                ) : (
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke={statusVal === 'Pending' ? '#8e9aa8' : '#eab308'} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="10" />
                    <polyline points="12 6 12 12 16 14" />
                  </svg>
                )}
              </div>

              {/* Header Info */}
              <div style={{ textAlign: 'center', marginBottom: '24px' }}>
                <div style={{ fontSize: '11px', color: '#8e9aa8', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600, marginBottom: '6px' }}>
                  {statusHeader}
                </div>
                <div style={{ fontSize: '38px', fontWeight: '800', color: '#fcefdc', letterSpacing: '-0.02em', marginBottom: '6px', fontFamily: 'sans-serif' }}>
                  {fiatValStr}
                </div>
                <div style={{ fontSize: '13.5px', color: '#8e9aa8' }}>
                  ≈ {cryptoValStr}
                </div>
              </div>

              {/* Clean solid divider line */}
              <div style={{ height: '1px', background: 'rgba(255, 255, 255, 0.08)', margin: '8px 0 24px 0' }}></div>

              {/* Details list */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', marginBottom: '28px' }}>
                {(successDetails.recipientTag || successDetails.recipient_tag) ? (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13.5px' }}>
                    <span style={{ color: '#8e9aa8' }}>Recipient Tag</span>
                    <span style={{ color: 'var(--lime)', fontWeight: '700' }}>
                      {successDetails.recipientTag || successDetails.recipient_tag}
                    </span>
                  </div>
                ) : (
                  <>
                    {/* Recipient Row */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', fontSize: '13.5px' }}>
                      <span style={{ color: '#8e9aa8', minWidth: '80px' }}>Recipient</span>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', color: 'white', fontWeight: '700', textAlign: 'right', maxWidth: '70%', lineHeight: '1.4' }}>
                        {recipientName}
                      </div>
                    </div>

                    {/* Account Number Row */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13.5px' }}>
                      <span style={{ color: '#8e9aa8' }}>Account Number</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'white', fontWeight: '700' }}>
                        <span>{accountNumber}</span>
                        {accountNumber !== '—' && (
                          <svg 
                            onClick={() => {
                              navigator.clipboard.writeText(accountNumber);
                              setCopiedAccount(true);
                              setTimeout(() => setCopiedAccount(false), 2000);
                            }}
                            style={{ cursor: 'pointer', transition: 'color 0.15s', color: copiedAccount ? 'var(--lime)' : '#8e9aa8' }}
                            width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                          >
                            {copiedAccount ? (
                              <polyline points="20 6 9 17 4 12" />
                            ) : (
                              <>
                                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                              </>
                            )}
                          </svg>
                        )}
                      </div>
                    </div>

                    {/* Bank Row */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13.5px' }}>
                      <span style={{ color: '#8e9aa8' }}>Bank</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'white', fontWeight: '700', maxWidth: '70%', textAlign: 'right' }}>
                        {bankMeta && bankMeta.logo ? (
                          <img src={bankMeta.logo} alt="bank" style={{ width: '18px', height: '18px', borderRadius: '50%', objectFit: 'cover' }} onError={(e) => { e.target.style.display = 'none'; e.target.nextElementSibling.style.display = 'flex'; }} />
                        ) : null}
                        {bankMeta ? (
                          <div style={{ width: '18px', height: '18px', borderRadius: '50%', background: bankMeta.color, color: 'white', display: bankMeta.logo ? 'none' : 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '8px', fontWeight: 'bold' }}>
                            {bankMeta.initial}
                          </div>
                        ) : null}
                        <span>{bankName}</span>
                      </div>
                    </div>
                  </>
                )}

                {/* Date Row */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13.5px' }}>
                  <span style={{ color: '#8e9aa8' }}>Date</span>
                  <span style={{ color: 'white', fontWeight: '700' }}>{dateStr}</span>
                </div>

                {/* Status Row */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13.5px' }}>
                  <span style={{ color: '#8e9aa8' }}>Status</span>
                  <span style={{ color: 'white', fontWeight: '700' }}>{statusVal}</span>
                </div>

                {/* Sender Row */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13.5px' }}>
                  <span style={{ color: '#8e9aa8' }}>Sender</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'white', fontWeight: '700' }}>
                    <div style={{ 
                      width: '18px', 
                      height: '18px', 
                      borderRadius: '50%', 
                      background: 'black', 
                      color: 'white', 
                      display: 'flex', 
                      alignItems: 'center', 
                      justifyContent: 'center', 
                      fontSize: '9px', 
                      fontWeight: '800', 
                      fontStyle: 'italic', 
                      fontFamily: '"Georgia", serif' 
                    }}>
                      paj
                    </div>
                    <span>Paj Cash</span>
                  </div>
                </div>

                {sig && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11px', borderTop: '1px solid rgba(255, 255, 255, 0.05)', paddingTop: '12px', marginTop: '4px' }}>
                    <span style={{ color: '#8e9aa8' }}>Tx Signature</span>
                    <a
                      href={`https://solscan.io/tx/${sig}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ color: 'var(--lime)', fontFamily: 'var(--mono)', textDecoration: 'underline' }}
                    >
                      {sig.slice(0, 12)}...
                    </a>
                  </div>
                )}
              </div>

              {/* Close Button */}
              <button 
                className="send-btn" 
                onClick={() => {
                  setShowSuccess(false);
                  setSuccessDetails(null);
                  clearAllP2PFields();
                  onRefreshBalances?.();
                  if (offrampSocketRef.current) {
                    try { offrampSocketRef.current.disconnect(); } catch { /* ignore */ }
                    offrampSocketRef.current = null;
                  }
                }} 
                style={{ 
                  width: '100%', 
                  padding: '14px', 
                  borderRadius: '13px', 
                  background: 'var(--lime)', 
                  border: 'none', 
                  color: '#0a1628', 
                  fontSize: '15px', 
                  fontWeight: 'bold', 
                  cursor: 'pointer',
                  boxShadow: '0 4px 12px rgba(74, 222, 128, 0.15)',
                  transition: 'background 0.2s, transform 0.1s, opacity 0.15s'
                }}
                onMouseEnter={e => {
                  e.currentTarget.style.background = 'var(--lime2)';
                  e.currentTarget.style.transform = 'translateY(-1px)';
                }}
                onMouseLeave={e => {
                  e.currentTarget.style.background = 'var(--lime)';
                  e.currentTarget.style.transform = 'translateY(0)';
                }}
              >
                Done
              </button>
            </div>
          </div>
        );
      })()}

      {/* ── History Detail Pop-up (clicking a history entry) ── */}
      {selectedLog && (() => {
        const logFiatVal = selectedLog.fiatAmount || selectedLog.fiat || 0;
        const fiatValStr = `${selectedCountry.symbol}${logFiatVal.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

        // Equivalent Crypto
        const tokenSymbol = selectedLog.tokenSymbol || (selectedLog.mint ? (selectableTokens.find(t => t.mint === selectedLog.mint)?.symbol || 'USDC') : 'USDC');
        const cryptoAmt = selectedLog.cryptoAmount || selectedLog.amount || 0;
        const cryptoValStr = `${cryptoAmt.toFixed(4)} ${tokenSymbol}`;

        const recipientName = getCleanNameForLog(selectedLog).toUpperCase();
        const accountNumber = selectedLog.accountNumber || selectedLog.account || '—';
        const bankName = selectedLog.bank || '—';
        const dateStr = formatTransactionDate(selectedLog.createdAt);
        const statusVal = isConfirmed(selectedLog.status) ? 'Confirmed' : isSettling(selectedLog.status) ? 'Settling…' : 'Pending';
        const statusHeader = `TRANSFER ${statusVal.toUpperCase()}`;
        const bankMeta = bankName !== '—' ? getBankMetadata(bankName) : null;
        const orderId = selectedLog.orderId || selectedLog.id || selectedLog._id || selectedLog.reference || '—';
        const sig = selectedLog.sig;

        return (
          <div className="p2p-success-overlay" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(6px)', zIndex: 1000, position: 'fixed', top: 0, left: 0, right: 0, bottom: 0 }}>
            <div 
              style={{
                background: 'var(--card)',
                border: '1px solid var(--border)',
                borderRadius: '22px',
                width: '92%',
                maxWidth: '380px',
                padding: '30px 24px 24px 24px',
                position: 'relative',
                boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
              }}
            >
              {/* Circular Status Icon */}
              <div 
                style={{
                  width: '56px',
                  height: '56px',
                  borderRadius: '50%',
                  background: statusVal === 'Confirmed' ? 'rgba(34, 197, 94, 0.1)' : statusVal === 'Settling…' ? 'rgba(234, 179, 8, 0.1)' : 'rgba(255, 255, 255, 0.05)',
                  border: statusVal === 'Confirmed' ? '2px solid rgba(34, 197, 94, 0.4)' : statusVal === 'Settling…' ? '2px solid rgba(234, 179, 8, 0.4)' : '2px solid rgba(255, 255, 255, 0.15)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 20px auto'
                }}
              >
                {statusVal === 'Confirmed' ? (
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#22c55e" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                ) : (
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke={statusVal === 'Pending' ? '#8e9aa8' : '#eab308'} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="10" />
                    <polyline points="12 6 12 12 16 14" />
                  </svg>
                )}
              </div>

              {/* Header Info */}
              <div style={{ textAlign: 'center', marginBottom: '24px' }}>
                <div style={{ fontSize: '11px', color: '#8e9aa8', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600, marginBottom: '6px' }}>
                  {statusHeader}
                </div>
                <div style={{ fontSize: '38px', fontWeight: '800', color: '#fcefdc', letterSpacing: '-0.02em', marginBottom: '6px', fontFamily: 'sans-serif' }}>
                  {fiatValStr}
                </div>
                <div style={{ fontSize: '13.5px', color: '#8e9aa8' }}>
                  ≈ {cryptoValStr}
                </div>
              </div>

              {/* Clean solid divider line */}
              <div style={{ height: '1px', background: 'rgba(255, 255, 255, 0.08)', margin: '8px 0 24px 0' }}></div>

              {/* Details list */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', marginBottom: '28px' }}>
                {(selectedLog.recipient_tag || selectedLog.recipientTag) ? (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13.5px' }}>
                    <span style={{ color: '#8e9aa8' }}>Recipient Tag</span>
                    <span style={{ color: 'var(--lime)', fontWeight: '700' }}>
                      {selectedLog.recipient_tag || selectedLog.recipientTag}
                    </span>
                  </div>
                ) : (
                  <>
                    {/* Recipient Row */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', fontSize: '13.5px' }}>
                      <span style={{ color: '#8e9aa8', minWidth: '80px' }}>Recipient</span>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', color: 'white', fontWeight: '700', textAlign: 'right', maxWidth: '70%', lineHeight: '1.4' }}>
                        {recipientName}
                      </div>
                    </div>

                    {/* Account Number Row */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13.5px' }}>
                      <span style={{ color: '#8e9aa8' }}>Account Number</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'white', fontWeight: '700' }}>
                        <span>{accountNumber}</span>
                        {accountNumber !== '—' && (
                          <svg 
                            onClick={() => {
                              navigator.clipboard.writeText(accountNumber);
                              setCopiedAccount(true);
                              setTimeout(() => setCopiedAccount(false), 2000);
                            }}
                            style={{ cursor: 'pointer', transition: 'color 0.15s', color: copiedAccount ? 'var(--lime)' : '#8e9aa8' }}
                            width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                          >
                            {copiedAccount ? (
                              <polyline points="20 6 9 17 4 12" />
                            ) : (
                              <>
                                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                              </>
                            )}
                          </svg>
                        )}
                      </div>
                    </div>

                    {/* Bank Row */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13.5px' }}>
                      <span style={{ color: '#8e9aa8' }}>Bank</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'white', fontWeight: '700', maxWidth: '70%', textAlign: 'right' }}>
                        {bankMeta && bankMeta.logo ? (
                          <img src={bankMeta.logo} alt="bank" style={{ width: '18px', height: '18px', borderRadius: '50%', objectFit: 'cover' }} onError={(e) => { e.target.style.display = 'none'; e.target.nextElementSibling.style.display = 'flex'; }} />
                        ) : null}
                        {bankMeta ? (
                          <div style={{ width: '18px', height: '18px', borderRadius: '50%', background: bankMeta.color, color: 'white', display: bankMeta.logo ? 'none' : 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '8px', fontWeight: 'bold' }}>
                            {bankMeta.initial}
                          </div>
                        ) : null}
                        <span>{bankName}</span>
                      </div>
                    </div>
                  </>
                )}

                {/* Date Row */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13.5px' }}>
                  <span style={{ color: '#8e9aa8' }}>Date</span>
                  <span style={{ color: 'white', fontWeight: '700' }}>{dateStr}</span>
                </div>

                {/* Status Row */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13.5px' }}>
                  <span style={{ color: '#8e9aa8' }}>Status</span>
                  <span style={{ color: 'white', fontWeight: '700' }}>{statusVal}</span>
                </div>

                {/* Sender Row */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13.5px' }}>
                  <span style={{ color: '#8e9aa8' }}>Sender</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'white', fontWeight: '700' }}>
                    <div style={{ 
                      width: '18px', 
                      height: '18px', 
                      borderRadius: '50%', 
                      background: 'black', 
                      color: 'white', 
                      display: 'flex', 
                      alignItems: 'center', 
                      justifyContent: 'center', 
                      fontSize: '9px', 
                      fontWeight: '800', 
                      fontStyle: 'italic', 
                      fontFamily: '"Georgia", serif' 
                    }}>
                      paj
                    </div>
                    <span>Paj Cash</span>
                  </div>
                </div>

                {sig && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11px', borderTop: '1px solid rgba(255, 255, 255, 0.05)', paddingTop: '12px', marginTop: '4px' }}>
                    <span style={{ color: '#8e9aa8' }}>Tx Signature</span>
                    <a
                      href={`https://solscan.io/tx/${sig}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ color: 'var(--lime)', fontFamily: 'var(--mono)', textDecoration: 'underline' }}
                    >
                      {sig.slice(0, 12)}...
                    </a>
                  </div>
                )}
              </div>

              {/* Manual Release Button for completed onramp orders that haven't been forwarded */}
              {selectedLog.transaction_type === 'p2p_onramp' && 
               (selectedLog.status === 'COMPLETED' || selectedLog.status === 'SUCCESSFUL' || selectedLog.status === 'CONFIRMED') && (
                <div style={{ marginBottom: '16px' }}>
                  <button
                    className="send-btn"
                    disabled={releasingLogId === orderId}
                    onClick={() => handleReleaseFunds(orderId)}
                    style={{
                      width: '100%',
                      padding: '14px',
                      borderRadius: '13px',
                      background: 'rgba(34, 197, 94, 0.1)',
                      border: '1px solid rgba(34, 197, 94, 0.3)',
                      color: '#22c55e',
                      fontSize: '14px',
                      fontWeight: 'bold',
                      cursor: 'pointer',
                      transition: 'background 0.2s'
                    }}
                    onMouseEnter={e => e.currentTarget.style.background = 'rgba(34, 197, 94, 0.18)'}
                    onMouseLeave={e => e.currentTarget.style.background = 'rgba(34, 197, 94, 0.1)'}
                  >
                    {releasingLogId === orderId ? (
                      <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                        <span className="p2p-mini-spinner" /> Releasing USDC...
                      </span>
                    ) : (
                      'Release USDC to Wallet'
                    )}
                  </button>
                  {releaseError && (
                    <div style={{ marginTop: '8px', padding: '8px 10px', background: 'rgba(239, 68, 68, 0.08)', border: '1px solid rgba(239, 68, 68, 0.2)', borderRadius: '8px', fontSize: '11px', color: '#f87171', textAlign: 'left', lineHeight: '1.4' }}>
                      ✕ {releaseError}
                    </div>
                  )}
                  {releaseSuccessTx && (
                    <div style={{ marginTop: '8px', padding: '8px 10px', background: 'rgba(34, 197, 94, 0.08)', border: '1px solid rgba(34, 197, 94, 0.2)', borderRadius: '8px', fontSize: '11px', color: '#4ade80', textAlign: 'left', lineHeight: '1.4' }}>
                      ✓ USDC released successfully!
                    </div>
                  )}
                </div>
              )}

              {/* Close Button */}
              <button 
                className="send-btn" 
                onClick={() => {
                  setSelectedLog(null);
                  setReleasingLogId(null);
                  setReleaseError(null);
                  setReleaseSuccessTx(null);
                }} 
                style={{ 
                  width: '100%', 
                  padding: '14px', 
                  borderRadius: '13px', 
                  background: 'var(--lime)', 
                  border: 'none', 
                  color: '#0a1628', 
                  fontSize: '15px', 
                  fontWeight: 'bold', 
                  cursor: 'pointer',
                  boxShadow: '0 4px 12px rgba(74, 222, 128, 0.15)',
                  transition: 'background 0.2s, transform 0.1s, opacity 0.15s'
                }}
                onMouseEnter={e => {
                  e.currentTarget.style.background = 'var(--lime2)';
                  e.currentTarget.style.transform = 'translateY(-1px)';
                }}
                onMouseLeave={e => {
                  e.currentTarget.style.background = 'var(--lime)';
                  e.currentTarget.style.transform = 'translateY(0)';
                }}
              >
                Done
              </button>
            </div>
          </div>
        );
      })()}

      {/* ── QR Scanner ── */}
      {scannerActive && (
        <div className="p2p-success-overlay" style={{ zIndex: 1100 }}>
          <div className="p2p-success-card" style={{ maxWidth: '360px', width: '90%', padding: '20px', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            <h3 className="p2p-success-title" style={{ fontSize: '15px', color: 'white', marginBottom: '12px', fontWeight: 'bold' }}>Scan Account Number</h3>
            <p className="p2p-success-sub" style={{ fontSize: '11px', color: 'var(--text3)', marginBottom: '16px', textAlign: 'center', fontWeight: 'normal' }}>
              {ocrStatus || 'Point camera at a printed or written 10-digit account number.'}
            </p>
            <div style={{ position: 'relative', width: '260px', height: '260px', background: '#000', borderRadius: '12px', overflow: 'hidden', border: '2px solid var(--border)' }}>
              <video ref={videoRef} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              <canvas ref={canvasRef} style={{ display: 'none' }} />
              <div style={{ position: 'absolute', top: '20px', left: '20px', right: '20px', bottom: '20px', border: '2px dashed var(--lime)', opacity: 0.7, pointerEvents: 'none', borderRadius: '8px' }}>
                <div style={{ position: 'absolute', left: 0, right: 0, height: '2px', background: 'var(--lime)', boxShadow: '0 0 8px var(--lime)', animation: 'p2pScanLine 2s linear infinite' }} />
              </div>
            </div>
            <button className="send-btn" onClick={stopScanner} style={{ marginTop: '1.25rem', background: 'rgba(255,255,255,0.08)', color: 'white' }}>
              Cancel
            </button>
            <style>{`@keyframes p2pScanLine { 0% { top:0% } 50% { top:100% } 100% { top:0% } }`}</style>
          </div>
        </div>
      )}

      {/* ── Onramp Transaction Confirmed Popup ──────────────────────────────── */}
      {showOnrampSuccess && onrampSuccessDetails && (
        <div
          onClick={() => setShowOnrampSuccess(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 9999,
            background: 'rgba(0,0,0,0.75)',
            backdropFilter: 'blur(6px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            animation: 'fadeInBackdrop 0.25s ease',
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: 'linear-gradient(160deg, #0d1f14 0%, #0a1a0a 60%, #101c15 100%)',
              border: '1px solid rgba(132,204,22,0.35)',
              borderRadius: '24px',
              padding: '36px 28px 28px',
              width: '320px',
              maxWidth: '90vw',
              textAlign: 'center',
              position: 'relative',
              boxShadow: '0 0 60px rgba(132,204,22,0.18), 0 24px 48px rgba(0,0,0,0.6)',
              animation: 'slideUpCard 0.35s cubic-bezier(0.34,1.56,0.64,1)',
            }}
          >
            {/* Animated ring + checkmark */}
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '20px' }}>
              <div style={{
                position: 'relative', width: '72px', height: '72px',
                borderRadius: '50%',
                background: 'radial-gradient(circle, rgba(132,204,22,0.15) 0%, transparent 70%)',
                border: '2px solid rgba(132,204,22,0.5)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                animation: 'pulseRing 2s ease infinite',
              }}>
                <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#84cc16" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </div>
            </div>

            {/* Title */}
            <div style={{ fontSize: '18px', fontWeight: '800', color: '#f0fdf4', marginBottom: '6px', letterSpacing: '-0.02em' }}>
              Transaction Confirmed!
            </div>
            <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.45)', marginBottom: '24px' }}>
              Your crypto is on its way to your wallet
            </div>

            {/* Token badge */}
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px',
              background: 'rgba(132,204,22,0.07)',
              border: '1px solid rgba(132,204,22,0.18)',
              borderRadius: '14px',
              padding: '14px 20px',
              marginBottom: '16px',
            }}>
              {onrampSuccessDetails.logoURI ? (
                <img
                  src={onrampSuccessDetails.logoURI}
                  alt={onrampSuccessDetails.symbol}
                  style={{ width: '36px', height: '36px', borderRadius: '50%', objectFit: 'cover' }}
                  onError={e => { e.target.style.display = 'none'; }}
                />
              ) : (
                <div style={{ width: '36px', height: '36px', borderRadius: '50%', background: 'rgba(132,204,22,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '16px', fontWeight: '700', color: '#84cc16' }}>
                  {onrampSuccessDetails.symbol?.[0] || '?'}
                </div>
              )}
              <div style={{ textAlign: 'left' }}>
                <div style={{ fontSize: '20px', fontWeight: '800', color: '#84cc16', letterSpacing: '-0.01em' }}>
                  {onrampSuccessDetails.cryptoAmount > 0
                    ? `${onrampSuccessDetails.cryptoAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })} ${onrampSuccessDetails.symbol}`
                    : onrampSuccessDetails.symbol}
                </div>
                <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.45)', marginTop: '2px' }}>
                  received in your wallet
                </div>
              </div>
            </div>

            {/* Naira paid row */}
            <div style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              background: 'rgba(255,255,255,0.04)',
              borderRadius: '10px',
              padding: '10px 14px',
              marginBottom: '22px',
            }}>
              <span style={{ fontSize: '12px', color: 'rgba(255,255,255,0.45)' }}>You paid</span>
              <span style={{ fontSize: '14px', fontWeight: '700', color: '#f0fdf4' }}>
                ₦{onrampSuccessDetails.nairaAmount.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
              </span>
            </div>

            {/* Done button */}
            <button
              onClick={() => {
                setShowOnrampSuccess(false);
                onRefreshBalances?.();
              }}
              style={{
                width: '100%', padding: '13px',
                background: 'linear-gradient(135deg, #65a30d, #84cc16)',
                border: 'none', borderRadius: '12px',
                color: '#0d1f14', fontWeight: '800', fontSize: '15px',
                cursor: 'pointer', letterSpacing: '0.02em',
                boxShadow: '0 4px 16px rgba(132,204,22,0.3)',
                transition: 'opacity 0.15s',
              }}
              onMouseEnter={e => e.target.style.opacity = '0.85'}
              onMouseLeave={e => e.target.style.opacity = '1'}
            >
              Done
            </button>

            <style>{`
              @keyframes fadeInBackdrop { from { opacity: 0 } to { opacity: 1 } }
              @keyframes slideUpCard { from { opacity: 0; transform: translateY(40px) scale(0.95) } to { opacity: 1; transform: translateY(0) scale(1) } }
              @keyframes pulseRing { 0%,100% { box-shadow: 0 0 0 0 rgba(132,204,22,0.3) } 50% { box-shadow: 0 0 0 10px rgba(132,204,22,0) } }
            `}</style>
          </div>
        </div>
      )}

      {/* ── PajCash Email OTP Verification Modal ─────────────────────────────── */}
      {showAuthModal && (
        <div
          className="p2p-success-overlay"
          onClick={() => { setShowAuthModal(false); setPendingOnrampSubmit(false); }}
          style={{
            position: 'fixed', inset: 0, zIndex: 10000,
            background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(8px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: '16px'
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: 'var(--card, #121926)',
              border: '1px solid rgba(34, 211, 238, 0.3)',
              borderRadius: '20px',
              width: '100%',
              maxWidth: '380px',
              padding: '24px',
              position: 'relative',
              boxShadow: '0 20px 40px rgba(0,0,0,0.6)'
            }}
          >
            <button
              onClick={() => { setShowAuthModal(false); setPendingOnrampSubmit(false); }}
              style={{ position: 'absolute', top: '16px', right: '16px', background: 'none', border: 'none', color: '#8e9aa8', fontSize: '18px', cursor: 'pointer' }}
            >✕</button>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
              <div style={{ width: '32px', height: '32px', borderRadius: '50%', background: 'rgba(34, 211, 238, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--cyan, #22d3ee)', fontWeight: '800', fontSize: '15px' }}>
                ⚡
              </div>
              <div style={{ fontSize: '16px', fontWeight: '800', color: 'white' }}>
                Verify Email with PajCash
              </div>
            </div>

            <div style={{ fontSize: '12px', color: '#8e9aa8', lineHeight: '1.45', marginBottom: '16px' }}>
              {authStep === 'input_otp'
                ? `Enter the 4-digit code sent to ${emailInput.trim() || 'your email'} to authorize your transfer:`
                : 'PajCash requires a quick email verification to authorize your transaction and sync your identity.'}
            </div>

            {authError && (
              <div style={{ background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.3)', borderRadius: '8px', padding: '8px 12px', fontSize: '11px', color: '#f87171', marginBottom: '12px' }}>
                ✕ {authError}
              </div>
            )}

            {authStep !== 'input_otp' ? (
              <div>
                <div style={{ marginBottom: '12px' }}>
                  <input
                    type="email"
                    value={emailInput}
                    onChange={e => setEmailInput(e.target.value)}
                    placeholder="name@example.com"
                    disabled={authLoading}
                    style={{
                      width: '100%',
                      background: 'rgba(255,255,255,0.05)',
                      border: '1px solid var(--border)',
                      borderRadius: '10px',
                      padding: '11px 14px',
                      color: 'white',
                      fontSize: '13px',
                      outline: 'none',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>
                <button
                  type="button"
                  onClick={handleInitiateSession}
                  disabled={authLoading || !emailInput.trim()}
                  className="send-btn"
                  style={{
                    width: '100%',
                    padding: '12px',
                    fontWeight: '700',
                    fontSize: '13.5px',
                    borderRadius: '10px'
                  }}
                >
                  {authLoading ? 'Sending OTP...' : 'Send 4-Digit OTP'}
                </button>
              </div>
            ) : (
              <div>
                <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    autoFocus
                    value={otpInput}
                    onChange={e => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="••••"
                    disabled={authLoading}
                    style={{
                      width: '100%',
                      background: 'rgba(255,255,255,0.05)',
                      border: '1px solid var(--border)',
                      borderRadius: '10px',
                      padding: '11px 14px',
                      color: 'white',
                      fontSize: '18px',
                      letterSpacing: '8px',
                      textAlign: 'center',
                      fontWeight: '800',
                      outline: 'none',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const token = await handleVerifySession();
                    if (token) {
                      setShowAuthModal(false);
                      setOnrampError(null);
                      if (pendingOnrampSubmit) {
                        setPendingOnrampSubmit(false);
                        setTimeout(() => handleOnrampSubmit(token), 300);
                      }
                    }
                  }}
                  disabled={authLoading || otpInput.trim().length !== 4}
                  className="send-btn"
                  style={{
                    width: '100%',
                    padding: '12px',
                    fontWeight: '700',
                    fontSize: '13.5px',
                    borderRadius: '10px',
                    marginBottom: '10px'
                  }}
                >
                  {authLoading ? 'Verifying...' : 'Verify & Continue →'}
                </button>
                <div style={{ textAlign: 'center' }}>
                  <button
                    type="button"
                    onClick={() => { setAuthStep('input_email'); setOtpInput(''); }}
                    style={{ background: 'none', border: 'none', color: '#8e9aa8', fontSize: '11px', cursor: 'pointer', textDecoration: 'underline' }}
                  >
                    Change email or resend
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Tag Registration / Edit Modal ────────────────────────────────────── */}
      {showTagModal && (
        <div
          className="p2p-success-overlay"
          onClick={() => setShowTagModal(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 9999,
            background: 'rgba(0,0,0,0.88)', backdropFilter: 'blur(8px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center'
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: '#131822',
              border: '1px solid rgba(163, 230, 53, 0.4)',
              borderRadius: '24px',
              padding: '28px 24px',
              width: '92%',
              maxWidth: '400px',
              position: 'relative',
              boxShadow: '0 25px 60px rgba(0,0,0,0.9), 0 0 30px rgba(163,230,53,0.15)',
              animation: 'slideUpCard 0.3s ease',
              maxHeight: '92vh',
              overflowY: 'auto'
            }}
          >
            <button
              onClick={() => setShowTagModal(false)}
              style={{
                position: 'absolute', top: '16px', right: '18px',
                background: 'rgba(255,255,255,0.07)', border: '1px solid rgba(255,255,255,0.1)',
                borderRadius: '50%', width: '30px', height: '30px', color: 'white',
                cursor: 'pointer', fontSize: '14px', display: 'flex', alignItems: 'center', justifyContent: 'center'
              }}
            >
              ✕
            </button>

            <div style={{ textAlign: 'center', marginBottom: '20px' }}>
              <h3 style={{ fontSize: '18px', fontWeight: '800', color: 'white', marginBottom: '6px' }}>
                {isTagLocked
                  ? 'Your Verified Fiat Tag'
                  : userTagData
                  ? (userTagData.bvn && userTagData.nin && userTagData.phone_number ? 'Edit Your Fiat Tag' : 'Complete Verification')
                  : 'Create & Link Fiat Tag'}
              </h3>
              <p style={{ fontSize: '12px', color: 'rgba(255,255,255,0.6)', margin: 0, lineHeight: '1.4' }}>
                {isTagLocked
                  ? 'Your bank account and Fiat Tag are locked and permanently bound to your wallet.'
                  : userTagData && (!userTagData.bvn || !userTagData.nin || !userTagData.phone_number)
                  ? 'Please complete your BVN, Phone Number, and NIN to verify your profile and unlock buying crypto.'
                  : 'Link your bank account to a unique Fiat Tag with BVN and NIN verification.'}
              </p>
            </div>

            {isTagLocked && (
              <div style={{
                background: 'rgba(163, 230, 53, 0.08)',
                border: '1px solid rgba(163, 230, 53, 0.25)',
                borderRadius: '12px',
                padding: '10px 14px',
                marginBottom: '16px',
                fontSize: '11.5px',
                color: 'rgba(255, 255, 255, 0.8)',
                lineHeight: '1.4',
              }}>
                <div style={{ fontWeight: '700', color: 'var(--lime)', marginBottom: '4px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  Details Locked for Security
                </div>
                Your bank details and Fiat Tag are locked to prevent unauthorized tampering. Another wallet or email cannot reuse or modify any of these details. If you need corrections, please contact <a href="mailto:support@fiatwallet.app" style={{ color: 'var(--lime)', textDecoration: 'underline' }}>support@fiatwallet.app</a>.
              </div>
            )}

            {userTagData && (userTagData.bvn || userTagData.nin) && userTagData.bvn !== userTagData.nin && (
              <div style={{
                background: 'rgba(163, 230, 53, 0.08)',
                border: '1px solid rgba(163, 230, 53, 0.3)',
                borderRadius: '10px',
                padding: '9px 12px',
                marginBottom: '14px',
                fontSize: '11px',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                lineHeight: '1.35',
              }}>
                <span style={{ color: 'var(--lime)', fontWeight: '600' }}>
                  ✓ Bank Details & KYC Verified
                </span>
              </div>
            )}

            {tagModalError && (
              <div style={{ background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.3)', borderRadius: '10px', padding: '10px 12px', fontSize: '11px', color: '#f87171', marginBottom: '14px' }}>
                {tagModalError}
              </div>
            )}

            {/* Wallet Address Field (Shown in Manual/Guest Mode when wallet is not connected) */}
            {(!publicKey || isManualOfframp) && (
              <div className="field" style={{ marginBottom: '14px' }}>
                <div className="field-label">Your Solana Wallet Address</div>
                <div className="input-wrap">
                  <input
                    type="text"
                    value={manualTagModalWallet}
                    onChange={e => setManualTagModalWallet(e.target.value.trim())}
                    placeholder="Enter Solana wallet address (e.g. 7xK...)"
                    disabled={isTagLocked || isAccountLocked}
                    style={{ fontSize: '13px', fontWeight: '500', fontFamily: 'monospace', opacity: (isTagLocked || isAccountLocked) ? 0.75 : 1 }}
                  />
                </div>
                <div style={{ marginTop: '4px', fontSize: '10.5px', color: 'rgba(255,255,255,0.45)' }}>
                  Used to link your Fiat Tag and verify past transaction history.
                </div>
              </div>
            )}

            {/* Tag Name Field */}
            <div className="field" style={{ marginBottom: '14px' }}>
              <div className="field-label">Fiat Tag Name</div>
              <div className="input-wrap" style={{ display: 'flex', alignItems: 'center' }}>
                <span style={{ color: 'var(--lime)', fontWeight: '700', fontSize: '15px', marginRight: '4px' }}>$</span>
                <input
                  type="text"
                  value={tagModalInput.replace(/^\$/, '')}
                  onChange={e => {
                    const val = e.target.value.replace(/[^a-zA-Z0-9_]/g, '');
                    setTagModalInput(val ? `$${val}` : '');
                  }}
                  placeholder="yourtag"
                  disabled={isTagLocked || isAccountLocked}
                  style={{ fontSize: '14px', fontWeight: '600', flex: 1, opacity: (isTagLocked || isAccountLocked) ? 0.75 : 1 }}
                />
              </div>
            </div>

            {/* Bank Selector */}
            <div className="field" style={{ marginBottom: '14px', position: 'relative' }}>
              <div className="field-label">Bank</div>
              <div
                className="input-wrap"
                onClick={(isTagLocked || isAccountLocked) ? undefined : () => setBankOpen(v => !v)}
                style={{ cursor: (isTagLocked || isAccountLocked) ? 'not-allowed' : 'pointer', opacity: (isTagLocked || isAccountLocked) ? 0.75 : 1, justifyContent: 'space-between' }}
              >
                <span>{tagModalBank}</span>
                <span style={{ fontSize: '11px', color: 'var(--text3)' }}>▼</span>
              </div>
              {bankOpen && !(isTagLocked || isAccountLocked) && (
                <div className="drop-menu" style={{ left: 0, right: 0, width: '100%', zIndex: 1000 }} onClick={e => e.stopPropagation()}>
                  <div style={{ padding: '8px', borderBottom: '1px solid var(--border)' }}>
                    <input
                      type="text"
                      placeholder="Search bank..."
                      value={bankSearch}
                      autoFocus
                      onChange={e => setBankSearch(e.target.value)}
                      style={{ width: '100%', padding: '6px 10px', background: 'rgba(0,0,0,0.2)', border: '1px solid var(--border)', borderRadius: '6px', color: 'white', fontSize: '12px' }}
                    />
                  </div>
                  <div style={{ maxHeight: '180px', overflowY: 'auto' }}>
                    {filteredBanksList.map(b => (
                      <div
                        key={b}
                        className={`drop-item ${tagModalBank === b ? 'sel' : ''}`}
                        onClick={() => { setTagModalBank(b); setBankOpen(false); setBankSearch(''); }}
                        style={{ padding: '8px 12px', cursor: 'pointer', fontSize: '12px' }}
                      >
                        {b}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Account Number Field */}
            <div className="field" style={{ marginBottom: '14px' }}>
              <div className="field-label">10-Digit Account Number</div>
              <div className="input-wrap">
                <input
                  type="text"
                  maxLength={10}
                  value={(isTagLocked || isAccountLocked) ? maskSensitive(tagModalAcctNumber) : tagModalAcctNumber}
                  onChange={e => setTagModalAcctNumber(e.target.value.replace(/\D/g, ''))}
                  placeholder="0000000000"
                  disabled={isTagLocked || isAccountLocked}
                  style={{ fontSize: '14px', fontWeight: '600', opacity: (isTagLocked || isAccountLocked) ? 0.75 : 1 }}
                />
              </div>
              <div style={{ marginTop: '4px', minHeight: '14px', fontSize: '11px', color: 'var(--lime)', fontWeight: 'bold' }}>
                {tagModalResolving ? (
                  <span style={{ color: 'var(--text3)', fontStyle: 'italic' }}>Resolving account...</span>
                ) : tagModalAcctName ? (
                  <span>{tagModalAcctName}</span>
                ) : null}
              </div>
            </div>

            {/* Phone Number Field */}
            <div className="field" style={{ marginBottom: '14px' }}>
              <div className="field-label">Phone Number</div>
              <div className="input-wrap">
                <input
                  type="tel"
                  value={isTagLocked ? maskSensitive(tagModalPhone) : tagModalPhone}
                  onChange={e => setTagModalPhone(e.target.value)}
                  placeholder="e.g. 08012345678"
                  disabled={isTagLocked}
                  style={{ fontSize: '14px', fontWeight: '500', opacity: isTagLocked ? 0.75 : 1 }}
                />
              </div>
            </div>

            {/* BVN Field */}
            <div className="field" style={{ marginBottom: '14px' }}>
              <div className="field-label">Bank Verification Number (BVN)</div>
              <div className="input-wrap">
                <input
                  type="text"
                  maxLength={11}
                  value={isTagLocked ? maskSensitive(tagModalBvn) : tagModalBvn}
                  onChange={e => setTagModalBvn(e.target.value.replace(/\D/g, ''))}
                  placeholder="11-digit BVN"
                  disabled={isTagLocked}
                  style={{ fontSize: '14px', fontWeight: '500', letterSpacing: '1px', opacity: isTagLocked ? 0.75 : 1 }}
                />
              </div>
              <div style={{ marginTop: '4px', fontSize: '10.5px', color: 'rgba(255,255,255,0.45)' }}>
                11-digit BVN used to verify identity.
              </div>
            </div>

            {/* NIN Field */}
            <div className="field" style={{ marginBottom: '14px' }}>
              <div className="field-label">National Identity Number (NIN)</div>
              <div className="input-wrap">
                <input
                  type="text"
                  maxLength={11}
                  value={isTagLocked ? maskSensitive(tagModalNin) : tagModalNin}
                  onChange={e => setTagModalNin(e.target.value.replace(/\D/g, ''))}
                  placeholder="11-digit NIN"
                  disabled={isTagLocked}
                  style={{ fontSize: '14px', fontWeight: '500', letterSpacing: '1px', opacity: isTagLocked ? 0.75 : 1 }}
                />
              </div>
            </div>

            {/* Action Button */}
            {isTagLocked ? (
              <button
                className="send-btn"
                onClick={() => setShowTagModal(false)}
                style={{
                  marginTop: '10px',
                  background: 'linear-gradient(135deg, #a3e635, #65a30d)',
                  color: '#000',
                  fontWeight: '700',
                  cursor: 'pointer',
                }}
              >
                ✓ Verified & Locked (Close)
              </button>
            ) : hasBvnNinError ? (
              <button
                className="send-btn"
                onClick={handleSaveFiatTag}
                disabled={tagModalSaving || tagModalResolving}
                style={{
                  marginTop: '10px',
                  background: 'linear-gradient(135deg, #f59e0b, #d97706)',
                  color: '#000',
                  fontWeight: '700',
                }}
              >
                {tagModalSaving ? 'Saving Corrections...' : 'Correct & Secure Identity Details'}
              </button>
            ) : (
              <button
                className="send-btn"
                onClick={handleSaveFiatTag}
                disabled={tagModalSaving || tagModalResolving}
                style={{ marginTop: '10px' }}
              >
                {tagModalSaving ? 'Saving...' : (isMissingKyc ? 'Complete Verification' : (userTagData ? 'Update Fiat Tag' : 'Create Fiat Tag'))}
              </button>
            )}
          </div>
        </div>
      )}

      {/* ── Manual / Guest Deposit & Live Tracking Card ── */}
      {manualOrder && (
        <div
          className="p2p-success-overlay"
          style={{
            position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
            background: 'rgba(0, 0, 0, 0.92)', backdropFilter: 'blur(10px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            zIndex: 1400, padding: '16px'
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: '#111622',
              border: '1px solid rgba(163, 230, 53, 0.35)',
              borderRadius: '24px',
              padding: '24px 20px',
              width: '94%',
              maxWidth: '410px',
              position: 'relative',
              boxShadow: '0 25px 60px rgba(0,0,0,0.9), 0 0 35px rgba(163,230,53,0.12)',
              maxHeight: '92vh',
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px'
            }}
          >
            {/* Top Close button */}
            <button
              onClick={() => {
                if (manualSocketRef.current) {
                  try { manualSocketRef.current.disconnect(); } catch {}
                  manualSocketRef.current = null;
                }
                if (manualPollingTimerRef.current) {
                  clearInterval(manualPollingTimerRef.current);
                }
                setManualOrder(null);
                setManualOrderStatus(null);
              }}
              style={{
                position: 'absolute', top: '16px', right: '16px',
                background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.12)',
                borderRadius: '50%', width: '28px', height: '28px', color: 'rgba(255,255,255,0.7)',
                cursor: 'pointer', fontSize: '13px', display: 'flex', alignItems: 'center', justifyContent: 'center',
                lineHeight: 1
              }}
              title="Close"
            >✕</button>

            {/* Timer Badge */}
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <div style={{
                background: manualTimeLeft < 300 ? 'rgba(239, 68, 68, 0.15)' : 'rgba(163, 230, 53, 0.12)',
                border: manualTimeLeft < 300 ? '1px solid rgba(239, 68, 68, 0.4)' : '1px solid rgba(163, 230, 53, 0.35)',
                color: manualTimeLeft < 300 ? '#f87171' : 'var(--lime)',
                padding: '4px 12px',
                borderRadius: '20px',
                fontSize: '11px',
                fontWeight: '700',
                letterSpacing: '0.04em',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}>
                <span>⏱️</span>
                <span>{manualOrderStatus === 'CONFIRMED' ? 'Completed' : manualOrderStatus === 'EXPIRED' ? 'Expired' : `${Math.floor(manualTimeLeft / 60)}:${(manualTimeLeft % 60).toString().padStart(2, '0')} remaining`}</span>
              </div>
            </div>

            {/* Header */}
            <div style={{ textAlign: 'center' }}>
              <h3 style={{ fontSize: '18px', fontWeight: '800', color: 'white', margin: '0 0 4px 0' }}>
                {manualOrderStatus === 'CONFIRMED' ? 'Transfer Confirmed' : `Send ${manualOrder.tokenSymbol || 'USDC'} Deposit`}
              </h3>
              <p style={{ fontSize: '11.5px', color: 'rgba(255,255,255,0.6)', margin: 0, lineHeight: '1.4' }}>
                {manualOrderStatus === 'CONFIRMED'
                  ? `₦${manualOrder.fiatText} has been transferred to your bank.`
                  : `Transfer exactly ${Number(Number(manualOrder.cryptoAmount).toFixed(6))} ${manualOrder.tokenSymbol || 'USDC'} on the Solana network to deposit.`}
              </p>
            </div>

            {manualOrder.tokenSymbol === 'SOL' && manualOrderStatus !== 'CONFIRMED' && (
              <div style={{
                background: 'rgba(234, 179, 8, 0.08)',
                border: '1px solid rgba(234, 179, 8, 0.25)',
                borderRadius: '10px',
                padding: '8px 10px',
                fontSize: '11px',
                color: '#facc15',
                lineHeight: '1.4',
                textAlign: 'center'
              }}>
                • SOL exchange rate is locked for this order. Complete the transfer before the countdown expires to ensure your exact payout.
              </div>
            )}

            {/* Amount Box */}
            <div style={{
              background: 'rgba(163, 230, 53, 0.07)',
              border: '1px solid rgba(163, 230, 53, 0.25)',
              borderRadius: '16px',
              padding: '12px 14px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center'
            }}>
              <div>
                <div style={{ fontSize: '10.5px', color: 'rgba(255,255,255,0.5)', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: '600' }}>
                  Amount to send
                </div>
                <div style={{ fontSize: '20px', fontWeight: '800', color: 'var(--lime)', fontFamily: 'var(--mono)' }}>
                  {Number(Number(manualOrder.cryptoAmount).toFixed(6))} <span style={{ fontSize: '14px' }}>{manualOrder.tokenSymbol || 'USDC'}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(String(manualOrder.cryptoAmount));
                  setCopiedManualAmt(true);
                  setTimeout(() => setCopiedManualAmt(false), 1500);
                }}
                style={{
                  background: 'rgba(163, 230, 53, 0.15)',
                  border: '1px solid rgba(163, 230, 53, 0.35)',
                  color: 'var(--lime)',
                  padding: '6px 12px',
                  borderRadius: '10px',
                  fontSize: '11.5px',
                  fontWeight: '700',
                  cursor: 'pointer'
                }}
              >
                {copiedManualAmt ? 'Copied ✓' : 'Copy'}
              </button>
            </div>

            {/* QR Code */}
            {manualOrderStatus !== 'CONFIRMED' && manualOrderStatus !== 'EXPIRED' && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '6px' }}>
                <div style={{
                  background: '#ffffff',
                  padding: '10px',
                  borderRadius: '16px',
                  border: '2px solid rgba(163, 230, 53, 0.4)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  boxShadow: '0 4px 20px rgba(0,0,0,0.4)'
                }}>
                  <img
                    src={`https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(manualOrder.depositAddress)}`}
                    alt="Deposit QR"
                    style={{ width: '140px', height: '140px', display: 'block' }}
                  />
                </div>
                <span style={{ fontSize: '10.5px', color: 'rgba(255,255,255,0.4)' }}>Scan QR or copy address below</span>
              </div>
            )}

            {/* Deposit Address Box */}
            <div style={{
              background: 'rgba(255,255,255,0.03)',
              border: '1px solid var(--border)',
              borderRadius: '14px',
              padding: '12px'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                <span style={{ fontSize: '10.5px', color: 'rgba(255,255,255,0.5)', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: '600' }}>
                  Deposit Address (Solana)
                </span>
                <span style={{ fontSize: '10px', color: 'var(--lime)', fontWeight: '600' }}>{manualOrder.tokenSymbol || 'USDC'} Only</span>
              </div>
              <div style={{
                fontSize: '12px',
                color: 'white',
                fontFamily: 'var(--mono)',
                wordBreak: 'break-all',
                lineHeight: '1.4',
                marginBottom: '8px'
              }}>
                {manualOrder.depositAddress}
              </div>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(manualOrder.depositAddress);
                  setCopiedManualAddr(true);
                  setTimeout(() => setCopiedManualAddr(false), 1500);
                }}
                style={{
                  width: '100%',
                  background: 'rgba(255,255,255,0.08)',
                  border: '1px solid rgba(255,255,255,0.18)',
                  color: 'white',
                  padding: '8px',
                  borderRadius: '10px',
                  fontSize: '12px',
                  fontWeight: '700',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px'
                }}
              >
                <span>{copiedManualAddr ? '✓ Address Copied' : 'Copy Deposit Address'}</span>
              </button>
            </div>

            {/* Live Status Tracker */}
            <div style={{
              background: 'rgba(255,255,255,0.02)',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: '14px',
              padding: '12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11px' }}>
                <span style={{ color: 'rgba(255,255,255,0.5)' }}>Order Status</span>
                <span style={{
                  fontWeight: '800',
                  textTransform: 'uppercase',
                  letterSpacing: '0.04em',
                  color: manualOrderStatus === 'CONFIRMED' ? 'var(--lime)' : manualOrderStatus === 'FAILED' || manualOrderStatus === 'EXPIRED' ? '#ef4444' : manualOrderStatus === 'PENDING' ? '#60a5fa' : '#eab308'
                }}>
                  {manualOrderStatus === 'CONFIRMED' ? '✓ Transfer Confirmed'
                    : manualOrderStatus === 'FAILED' ? '✕ Failed'
                    : manualOrderStatus === 'EXPIRED' ? '✕ Expired'
                    : manualOrderStatus === 'PENDING' ? '• Crypto Received'
                    : '• Awaiting Deposit'}
                </span>
              </div>

              <div style={{ fontSize: '11.5px', color: 'rgba(255,255,255,0.7)', lineHeight: '1.4' }}>
                {manualOrderStatus === 'CONFIRMED'
                  ? 'Payment successful! Funds have been sent to your bank.'
                  : manualOrderStatus === 'PENDING'
                  ? 'Crypto deposit detected on Solana! PajCash is now processing the payout to your bank account.'
                  : manualOrderStatus === 'EXPIRED'
                  ? 'The 30-minute deposit window has expired. Please cancel and create a fresh order.'
                  : `Waiting for you to transfer ${manualOrder.tokenSymbol || 'USDC'} to the address above. This card will update live once detected.`}
              </div>
            </div>

            {/* Payout Summary (privacy mode — no bank details shown) */}
            <div style={{
              background: 'rgba(255,255,255,0.02)',
              border: '1px solid rgba(255,255,255,0.06)',
              borderRadius: '14px',
              padding: '12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              fontSize: '11.5px'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: 'rgba(255,255,255,0.5)' }}>Tag</span>
                <span style={{ color: 'var(--lime)', fontWeight: '700' }}>
                  {manualOrder.recipientTag
                    ? (manualOrder.recipientTag.startsWith('$') ? manualOrder.recipientTag : `$${manualOrder.recipientTag}`)
                    : 'My Tag'}
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: '6px', marginTop: '2px' }}>
                <span style={{ color: 'rgba(255,255,255,0.5)' }}>You Receive</span>
                <span style={{ color: 'white', fontWeight: '800', fontSize: '13px' }}>₦{manualOrder.fiatText}</span>
              </div>
            </div>

            {/* Bottom Actions */}
            {manualOrderStatus === 'CONFIRMED' ? (
              <button
                type="button"
                className="send-btn"
                onClick={() => {
                  if (manualSocketRef.current) {
                    try { manualSocketRef.current.disconnect(); } catch {}
                    manualSocketRef.current = null;
                  }
                  if (manualPollingTimerRef.current) {
                    clearInterval(manualPollingTimerRef.current);
                  }
                  setManualOrder(null);
                  setManualOrderStatus(null);
                  clearAllP2PFields();
                }}
              >
                Done — Start New Transfer
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (manualSocketRef.current) {
                    try { manualSocketRef.current.disconnect(); } catch {}
                    manualSocketRef.current = null;
                  }
                  if (manualPollingTimerRef.current) {
                    clearInterval(manualPollingTimerRef.current);
                  }
                  setManualOrder(null);
                  setManualOrderStatus(null);
                  clearAllP2PFields();
                }}
                style={{
                  width: '100%',
                  background: 'rgba(239, 68, 68, 0.1)',
                  border: '1px solid rgba(239, 68, 68, 0.3)',
                  color: '#f87171',
                  padding: '10px',
                  borderRadius: '12px',
                  fontSize: '12px',
                  fontWeight: '700',
                  cursor: 'pointer'
                }}
              >
                Cancel Order
              </button>
            )}
          </div>
        </div>
      )}

      {/* ── Guest Offramp Clean Confirmation Card ── */}
      {manualConfirmCard && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.88)', backdropFilter: 'blur(12px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          zIndex: 1500, padding: '16px',
          animation: 'fadeInBackdrop 0.25s ease'
        }}>
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: 'linear-gradient(160deg, #111b2e 0%, #0d1520 100%)',
              border: '1px solid rgba(163, 230, 53, 0.25)',
              borderRadius: '24px',
              padding: '32px 24px 24px',
              width: '92%',
              maxWidth: '390px',
              boxShadow: '0 30px 80px rgba(0,0,0,0.9), 0 0 40px rgba(163,230,53,0.08)',
              animation: 'slideUpCard 0.3s ease',
              display: 'flex',
              flexDirection: 'column',
              gap: '0px'
            }}
          >
            {/* Green checkmark */}
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '18px' }}>
              <div style={{
                width: '60px', height: '60px', borderRadius: '50%',
                background: 'rgba(34,197,94,0.15)',
                border: '2.5px solid #22c55e',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                boxShadow: '0 0 20px rgba(34,197,94,0.25)'
              }}>
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#22c55e" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12"/>
                </svg>
              </div>
            </div>

            {/* Title + Amounts */}
            <div style={{ textAlign: 'center', marginBottom: '4px' }}>
              <div style={{ fontSize: '11px', fontWeight: '700', color: 'rgba(255,255,255,0.5)', letterSpacing: '0.12em', textTransform: 'uppercase', marginBottom: '8px' }}>
                Transfer Confirmed
              </div>
              <div style={{ fontSize: '40px', fontWeight: '800', color: 'white', letterSpacing: '-0.02em', lineHeight: 1.1 }}>
                ₦{Number(manualConfirmCard.fiatAmount).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
              </div>
              <div style={{ fontSize: '13px', color: 'rgba(255,255,255,0.45)', marginTop: '4px' }}>
                ≈ {Number(Number(manualConfirmCard.cryptoAmount).toFixed(6))} {manualConfirmCard.tokenSymbol || 'USDC'}
              </div>
            </div>

            {/* Divider */}
            <div style={{ height: '1px', background: 'rgba(255,255,255,0.07)', margin: '20px 0' }} />

            {/* Detail rows */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginBottom: '24px' }}>
              {manualConfirmCard.recipientTag && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px' }}>
                  <span style={{ color: 'rgba(255,255,255,0.45)' }}>Tag</span>
                  <span style={{ color: 'var(--lime)', fontWeight: '700' }}>
                    {manualConfirmCard.recipientTag.startsWith('$') ? manualConfirmCard.recipientTag : `$${manualConfirmCard.recipientTag}`}
                  </span>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px' }}>
                <span style={{ color: 'rgba(255,255,255,0.45)' }}>Date</span>
                <span style={{ color: 'white', fontWeight: '600' }}>
                  {manualConfirmCard.date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })} · {manualConfirmCard.date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px' }}>
                <span style={{ color: 'rgba(255,255,255,0.45)' }}>Status</span>
                <span style={{ color: '#22c55e', fontWeight: '700' }}>Confirmed</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px' }}>
                <span style={{ color: 'rgba(255,255,255,0.45)' }}>Sender</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <div style={{
                    width: '20px', height: '20px', borderRadius: '50%',
                    background: 'rgba(255,255,255,0.1)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: '10px', fontWeight: '700', color: 'white',
                    border: '1px solid rgba(255,255,255,0.15)'
                  }}>P</div>
                  <span style={{ color: 'white', fontWeight: '600' }}>Paj Cash</span>
                </div>
              </div>
              {manualConfirmCard.txSignature && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px' }}>
                  <span style={{ color: 'rgba(255,255,255,0.45)' }}>Tx Signature</span>
                  <a
                    href={`https://solscan.io/tx/${manualConfirmCard.txSignature}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ color: 'var(--lime)', fontWeight: '600', fontFamily: 'monospace', fontSize: '12px', textDecoration: 'none' }}
                  >
                    {manualConfirmCard.txSignature.slice(0, 10)}…
                  </a>
                </div>
              )}
            </div>

            {/* Done button */}
            <button
              onClick={() => {
                setManualConfirmCard(null);
                clearAllP2PFields();
              }}
              style={{
                width: '100%', padding: '14px',
                background: 'linear-gradient(135deg, #65a30d, #84cc16)',
                border: 'none', borderRadius: '14px',
                color: '#0d1f14', fontWeight: '800', fontSize: '15px',
                cursor: 'pointer', letterSpacing: '0.02em',
                boxShadow: '0 4px 18px rgba(132,204,22,0.35)',
                transition: 'opacity 0.15s',
              }}
              onMouseEnter={e => e.target.style.opacity = '0.85'}
              onMouseLeave={e => e.target.style.opacity = '1'}
            >
              Done
            </button>
          </div>
        </div>
      )}

    </div>
  );
}
