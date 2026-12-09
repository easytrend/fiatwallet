import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { useWallet, useConnection } from '@solana/wallet-adapter-react';
import { useWalletModal } from '@solana/wallet-adapter-react-ui';
import { PublicKey, Transaction, SystemProgram, Connection, Keypair, SystemInstruction, TransactionInstruction, ComputeBudgetProgram } from '@solana/web3.js';
import { getDomainKeySync, NameRegistryState, performReverseLookup, getPrimaryDomain, getFavoriteDomain, resolve } from '@bonfida/spl-name-service';
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, AccountLayout } from '@solana/spl-token';
import jsQR from 'jsqr';
import logoImg from './assets/logo.png';
import fiatpayLogo from './assets/fiatpay.png';
import { TOKENS, KNOWN_MINTS } from './data/tokens';
import { CURRENCIES } from './data/currencies';
import { useLiveRates } from './hooks/useLiveRates';
import { fmtTok, fmtFiat, fmtRate, robustResolve, robustReverseLookup } from './utils';
import CurrDrop from './components/CurrDrop';
import AmountInput from './components/AmountInput';
import BulkSendPanel from './components/BulkSendPanel';
import TokenModal from './components/TokenModal';
import Toast from './components/Toast';
import FloatClaimWidget from './components/FloatClaimWidget';
import SwapWidget from './components/SwapWidget';
import P2PPanel, { getRelayEndpoint } from './components/P2PPanel';
import SupportChat from './components/SupportChat';
import { logTransaction, getFiatTagByWallet, recordWalletRegistration, reconcilePendingP2PTransactions } from './services/supabase';
import WalletOnboard from './components/WalletOnboard';
import WalletUnlock from './components/WalletUnlock';
import { useInternalWallet } from './hooks/useInternalWallet';
import NativeWalletHome from './components/NativeWalletHome';
import ReceiveModal from './components/ReceiveModal';
import BankDetailsModal from './components/BankDetailsModal';
import SecurityModal from './components/SecurityModal';
import TermsPrivacyModal from './components/TermsPrivacyModal';
import WalletMenuDrawer from './components/WalletMenuDrawer';
import DAppExplorer from './components/DAppExplorer';
import { fiatwalletProvider } from './services/fiatwalletProvider';
import DAppApprovalModal from './components/DAppApprovalModal';
import LogoutConfirmModal from './components/LogoutConfirmModal';
import NativeWalletApprovalModal from './components/NativeWalletApprovalModal';
import { parseTransactionBreakdown } from './utils/txParser';
import HistoryPanel from './components/HistoryPanel';
import LeaderboardModal from './components/LeaderboardModal';
import ReferralLeaderboardModal from './components/ReferralLeaderboardModal';
import { bindReferral } from './services/referralService';
import { sweepPendingBridgesForUser } from './services/bridgeService';



// SNS_LINK must not embed referral/tracking parameters.
// TOKEN_PROGRAM_ID declared as a module-level frozen constant — never re-instantiated inside a component body.
const SNS_LINK = 'https://www.sns.id';
const TOKEN_PROGRAM_ID = Object.freeze(new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'));
const TOKEN_2022_PROGRAM_ID = Object.freeze(new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'));

const RELAYER_PUBKEY_STR = import.meta.env.VITE_RELAYER_PUBLIC_KEY || '5xh9BFXqCgpUxGbf3QzADNze945aNSiVG9EFNa8vvb3u';
const RELAYER_PUBKEY = Object.freeze(new PublicKey(RELAYER_PUBKEY_STR));

// Whitelisted wallets authorized for gasless transactions (relayer sponsors fee & rent)
const GASLESS_WHITELISTED_WALLETS = new Set([
  'HmMiQADnMniXTnFzBGr3691sGEUCrC4vHoTCRfiGR469',
  ...(import.meta.env.VITE_GASLESS_WHITELISTED_WALLETS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
]);
// Rate staleness threshold — warn user if rates are older than 5 minutes
const RATE_STALENESS_MS = 5 * 60 * 1000;

// Enforce https-only and restrict image sources to trusted CDN domains.
// Prevents malicious SVG injection, tracking pixels, and data exfiltration from untrusted origins.
const TRUSTED_IMAGE_HOSTS = [
  'raw.githubusercontent.com',
  'arweave.net',
  'ipfs.io',
  'nftstorage.link',
  'shdw-drive.genesysgo.net',
  'tokens.jup.ag',
  'cdn.jsdelivr.net',
  'assets.coingecko.com',
];
function isTrustedImageOrigin(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    return TRUSTED_IMAGE_HOSTS.some(host => parsed.hostname === host || parsed.hostname.endsWith('.' + host));
  } catch { return false; }
}

// Strict allowlist of program IDs permitted in any transaction.
// Any instruction whose programId is not in this set will cause an immediate rejection.
const ALLOWED_PROGRAM_IDS = new Set([
  SystemProgram.programId.toBase58(),                        // System Program
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',           // SPL Token Program
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',           // Token-2022 Program
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',          // Associated Token Program
  // Memo program was missing — caused verifyTransactionIntegrity to throw on
  // every transaction because handleSend() appends a Memo instruction before calling verify.
  // Memo carries no account keys and moves no funds, so it is safe to allowlist.
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',           // SPL Memo Program
  'ComputeBudget111111111111111111111111111111',           // Compute Budget Program
]);

// Permitted opcodes for SPL Token / Token-2022 programs.
// Only TransferChecked (12) is allowed — all others (Approve=4, SetAuthority=6, etc.) are rejected.
const ALLOWED_TOKEN_OPCODES = new Set([12]); // TransferChecked only

// Permitted opcodes for the Associated Token Program.
// Only CreateIdempotent (1) is allowed for ATA creation.
const ALLOWED_ATA_OPCODES = new Set([1]); // CreateAssociatedTokenAccountIdempotent only

/**
 * Verifies that the built transaction has not been tampered with before signing/sending.
 * Asserts:
 *   1. feePayer matches the connected wallet (prevents fee-payer hijacking).
 *   2. Every instruction belongs to a strict program allowlist (prevents hidden Approve/SetAuthority injection).
 *   3. Token program instructions use only TransferChecked (opcode 12).
 *   4. Recipient addresses and transfer amounts match expected values.
 *
 * @param {Transaction} transaction - Solana Transaction object
 * @param {Array<{ recipient: string, amountBaseUnits: bigint, mint?: string }>} expectedTransfers - List of expected transfers
 * @param {PublicKey} expectedSignerPublicKey - The connected wallet's public key
 */
function verifyTransactionIntegrity(transaction, expectedTransfers, expectedSignerPublicKey) {
  if (!transaction.instructions || transaction.instructions.length === 0) {
    throw new Error('Transaction integrity violation: Transaction contains no instructions.');
  }

  // Assert the fee payer is the connected wallet or the authorized relayer.
  if (!transaction.feePayer) {
    throw new Error('Transaction integrity violation: Transaction has no fee payer set.');
  }
  const isRelayerFeePayer = transaction.feePayer.equals(RELAYER_PUBKEY);
  if (!transaction.feePayer.equals(expectedSignerPublicKey) && !isRelayerFeePayer) {
    throw new Error(
      `Transaction integrity violation: Fee payer mismatch. ` +
      `Expected ${expectedSignerPublicKey.toBase58()}, got ${transaction.feePayer.toBase58()}.`
    );
  }

  let transferCheckedCount = 0;
  let systemTransferCount = 0;

  for (const ix of transaction.instructions) {
    const programIdStr = ix.programId.toBase58();

    // Reject any instruction from a program not in the strict allowlist.
    // This closes the silent-ignore hole where Approve (opcode 4), SetAuthority (opcode 6),
    // or arbitrary CPI calls to unknown programs would pass through without raising an error.
    if (!ALLOWED_PROGRAM_IDS.has(programIdStr)) {
      throw new Error(
        `Transaction integrity violation: Instruction from disallowed program ${programIdStr}. ` +
        `Only System Program, Token Program, Token-2022, Associated Token Program, Memo, and Compute Budget are permitted.`
      );
    }

    if (ix.programId.equals(SystemProgram.programId)) {
      try {
        const decoded = SystemInstruction.decodeTransfer(ix);
        const toPubkeyStr = decoded.toPubkey.toBase58();
        const lamports = BigInt(decoded.lamports);

        const match = expectedTransfers.find(expected => 
          !expected.mint &&
          expected.recipient === toPubkeyStr &&
          expected.amountBaseUnits === lamports
        );

        if (!match) {
          throw new Error(`Transaction integrity violation: Unexpected SOL transfer of ${lamports} lamports to ${toPubkeyStr}.`);
        }
        systemTransferCount++;
      } catch (err) {
        throw new Error(`Transaction integrity violation: Failed to validate System Program instruction: ${err.message}`);
      }
    } else if (
      programIdStr === 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr' // SPL Memo Program
    ) {
      // Memo instructions carry no account keys and move no funds.
      // They are safe to allow through without further validation.
      // Do NOT increment transferCheckedCount or systemTransferCount — memo is not a transfer.
    } else if (
      programIdStr === 'ComputeBudget111111111111111111111111111111' // Compute Budget Program
    ) {
      // ComputeBudget instructions (setComputeUnitLimit, setComputeUnitPrice) carry no account keys
      // and move no funds. They are safe to allow through.
      // Do NOT increment transferCheckedCount or systemTransferCount — compute budget is not a transfer.
    } else if (
      programIdStr === 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL' // Associated Token Program
    ) {
      // Only CreateAssociatedTokenAccountIdempotent (opcode 1) is permitted.
      // Any other ATA instruction (e.g. undocumented opcodes) is rejected.
      const ixType = ix.data[0];
      if (!ALLOWED_ATA_OPCODES.has(ixType)) {
        throw new Error(
          `Transaction integrity violation: Disallowed Associated Token Program instruction opcode ${ixType}. ` +
          `Only CreateAssociatedTokenAccountIdempotent (opcode 1) is permitted.`
        );
      }
      // CreateIdempotent is safe to allow through — it only creates ATAs, never moves funds.
    } else if (
      programIdStr === 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' || // Token Program
      programIdStr === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'     // Token-2022 Program
    ) {
      const ixType = ix.data[0];

      // Allowlist gate: only TransferChecked (opcode 12) is permitted.
      // This explicitly blocks Approve (4), SetAuthority (6), MintTo (7), Burn (8),
      // legacy Transfer (3), and any other opcode — none can reach the validation below.
      if (!ALLOWED_TOKEN_OPCODES.has(ixType)) {
        throw new Error(
          `Transaction integrity violation: Disallowed Token Program instruction opcode ${ixType}. ` +
          `Only TransferChecked (opcode 12) is permitted. ` +
          `Legacy Transfer (3), Approve (4), SetAuthority (6), and all others are rejected.`
        );
      }

      // ── TransferChecked (opcode 12) full validation ──────────────────────────
      // Instruction layout (SPL Token spec):
      //   data[0]      = opcode (12)
      //   data[1..8]   = amount (u64 LE)
      //   data[9]      = decimals (u8)
      //   keys[0]      = source ATA        (writable)
      //   keys[1]      = mint              (read-only)
      //   keys[2]      = destination ATA   (writable)
      //   keys[3]      = owner/authority   (signer)
      // ─────────────────────────────────────────────────────────────────────────

      // Step 1 — data size: need at least opcode(1) + amount(8) + decimals(1) = 10 bytes
      if (ix.data.length < 10) {
        throw new Error(
          'Transaction integrity violation: TransferChecked instruction data is too short ' +
          `(got ${ix.data.length} bytes, expected at least 10).`
        );
      }

      // Step 2 — decode fields from instruction data and account keys
      const mint           = ix.keys[1].pubkey.toBase58(); // keys[1] = mint
      const destinationATA = ix.keys[2].pubkey.toBase58(); // keys[2] = destination ATA
      const sourceATA      = ix.keys[0].pubkey.toBase58(); // keys[0] = source ATA
      const ownerKey       = ix.keys[3]?.pubkey.toBase58(); // keys[3] = owner/authority

      // Decode amount (u64, little-endian, bytes 1-8)
      let amount = 0n;
      for (let idx = 0; idx < 8; idx++) {
        amount += BigInt(ix.data[idx + 1]) << BigInt(idx * 8);
      }

      // Decode decimals (u8, byte 9)
      const decimals = ix.data[9];

      // Step 3 — match against expectedTransfers (mint + amount + destination ATA must all match)
      const match = expectedTransfers.find(expected => {
        if (expected.mint !== mint || expected.amountBaseUnits !== amount) return false;
        const expectedATA = getAssociatedTokenAddressSync(
          new PublicKey(mint),
          new PublicKey(expected.recipient),
          false,
          ix.programId
        ).toBase58();
        return destinationATA === expectedATA;
      });

      if (!match) {
        throw new Error(
          `Transaction integrity violation: No expected transfer matches ` +
          `mint=${mint}, amount=${amount}, destination=${destinationATA}. ` +
          `Possible token substitution or amount tampering.`
        );
      }

      // Step 4 — verify the destination ATA is derived from the expected recipient + mint
      const expectedATA = getAssociatedTokenAddressSync(
        new PublicKey(mint),
        new PublicKey(match.recipient),
        false,
        ix.programId
      ).toBase58();

      if (destinationATA !== expectedATA) {
        throw new Error(
          `Transaction integrity violation: Token destination ATA mismatch. ` +
          `Expected ${expectedATA} (for recipient ${match.recipient}), ` +
          `got ${destinationATA}.`
        );
      }

      // Step 5 — verify the owner/signer is the connected wallet (prevents authority hijacking)
      if (ownerKey && ownerKey !== expectedSignerPublicKey.toBase58()) {
        throw new Error(
          `Transaction integrity violation: TransferChecked owner/authority mismatch. ` +
          `Expected ${expectedSignerPublicKey.toBase58()}, got ${ownerKey}.`
        );
      }

      // Step 6 — sanity-check amount is non-zero (zero-value transfers serve no legitimate purpose)
      if (amount === 0n) {
        throw new Error(
          'Transaction integrity violation: TransferChecked instruction has zero amount.'
        );
      }

      // All checks passed — count this as a verified transfer
      transferCheckedCount++;
    }
  }

  const totalExpectedTransfers = expectedTransfers.length;
  const totalFoundTransfers = systemTransferCount + transferCheckedCount;
  if (totalFoundTransfers !== totalExpectedTransfers) {
    throw new Error(`Transaction integrity violation: Expected ${totalExpectedTransfers} transfer instructions, but found ${totalFoundTransfers}.`);
  }
}

/**
 * Strips solana: URI prefixes, query parameters, or Web URLs to return ONLY the raw address or domain.
 * @param {string} raw
 * @returns {string}
 */
export function cleanSolanaRecipient(raw) {
  if (!raw) return '';
  let str = String(raw).trim();

  // Strip solana: or solana:// prefix (case-insensitive)
  str = str.replace(/^solana:(\/\/)?/i, '');

  // If it is an HTTP/HTTPS URL, extract address from query params or path segments
  if (str.startsWith('http://') || str.startsWith('https://')) {
    try {
      const url = new URL(str);
      const qRecipient = url.searchParams.get('recipient') || url.searchParams.get('address') || url.searchParams.get('to');
      if (qRecipient && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(qRecipient.trim())) {
        return qRecipient.trim();
      }
      const parts = url.pathname.split('/').filter(Boolean);
      for (const p of parts) {
        if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(p)) {
          return p;
        }
      }
    } catch (e) {}
  }

  // Strip query params if present, checking query parameters for recipient/address first
  if (str.includes('?')) {
    try {
      const qs = new URLSearchParams(str.slice(str.indexOf('?')));
      const qRecipient = qs.get('recipient') || qs.get('address') || qs.get('to');
      if (qRecipient && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(qRecipient.trim())) {
        return qRecipient.trim();
      }
    } catch (e) {}
    str = str.split('?')[0];
  }

  // Strip trailing slashes
  str = str.replace(/\/+$/, '').trim();

  // If domain (.sol or .sns)
  if (str.endsWith('.sol') || str.endsWith('.sns')) {
    return str;
  }

  // Find exact base58 Solana address (32 to 44 characters)
  const match = str.match(/[1-9A-HJ-NP-Za-km-z]{32,44}/);
  if (match) {
    return match[0];
  }

  return str;
}

export default function App() {
  const { connection } = useConnection();
  const { publicKey, connected, wallet, disconnect, sendTransaction, signTransaction, signAllTransactions } = useWallet();
  const { setVisible } = useWalletModal();

  // ── Internal (self-custodial) wallet ─────────────────────────────────────────
  const internalWallet = useInternalWallet();

  // Allow browsing in guest mode if user explicitly chooses
  const [guestBypass, setGuestBypass] = useState(false);
  const [isGuestMode, setIsGuestMode] = useState(false);
  const [showConnectModal, setShowConnectModal] = useState(false);
  const [showOnboardModal, setShowOnboardModal] = useState(null); // null | 'create' | 'import' | 'choose'
  const [showMenuDrawer, setShowMenuDrawer] = useState(false);
  const [showReceiveModal, setShowReceiveModal] = useState(false);
  const [showBankDetailsModal, setShowBankDetailsModal] = useState(false);
  const [showSecurityModal, setShowSecurityModal] = useState(false);
  const [showTermsModal, setShowTermsModal] = useState(false);
  const [showLeaderboardModal, setShowLeaderboardModal] = useState(false);
  const [showReferralLeaderboardModal, setShowReferralLeaderboardModal] = useState(false);
  const [showClaimModal, setShowClaimModal] = useState(false);
  const [showSwapModal, setShowSwapModal] = useState(false);

  // Clear stale/revoked PajCash sessions from localStorage if missing in Supabase paj_sessions
  useEffect(() => {
    const w = effectivePublicKey ? effectivePublicKey.toBase58() : (localStorage.getItem('paj_manual_wallet') || '');
    if (!w) return;
    const hasCached = localStorage.getItem('paj_manual_sessionToken') || localStorage.getItem(`paj_sessionToken_${w}`);
    if (!hasCached) return;
    import('./services/supabase').then(({ loadSession }) => {
      if (!loadSession) return;
      loadSession(w).then((row) => {
        if (!row) {
          localStorage.removeItem('paj_manual_sessionToken');
          localStorage.removeItem('paj_manual_sessionExpiry');
          localStorage.removeItem(`paj_sessionToken_${w}`);
          localStorage.removeItem(`paj_sessionExpiry_${w}`);
        }
      }).catch(() => {});
    }).catch(() => {});
  }, [effectivePublicKey]);
  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const [walletApprovalRequest, setWalletApprovalRequest] = useState(null);
  const [showApkInstallModal, setShowApkInstallModal] = useState(false);
  const [explorerSearchQuery, setExplorerSearchQuery] = useState('');
  const explorerRef = useRef(null);

  const handleExplorerSearchSubmit = (e) => {
    e?.preventDefault();
    if (explorerRef.current && typeof explorerRef.current.handleUrlSubmit === 'function') {
      explorerRef.current.handleUrlSubmit(explorerSearchQuery);
    }
  };

  // Unified wallet connection state
  const isFiatWalletAdapter = wallet?.adapter?.name === 'FiatWallet';
  const effectiveConnected = (connected && !isFiatWalletAdapter) || internalWallet.isActive;
  const effectivePublicKey = useMemo(() => {
    if (publicKey) return publicKey;
    if (internalWallet.publicKey) {
      try {
        return new PublicKey(internalWallet.publicKey);
      } catch (e) {
        console.warn('Invalid internal wallet public key:', e);
        return null;
      }
    }
    return null;
  }, [publicKey, internalWallet.publicKey]);

  // Self-Custodial Wallet Approval Request Hook
  const requestInternalWalletSign = useCallback((transaction, meta = {}) => {
    if (!internalWallet.isActive) {
      throw new Error('Wallet is locked or not active.');
    }
    const breakdown = parseTransactionBreakdown(transaction, effectivePublicKey?.toBase58());
    return new Promise((resolve, reject) => {
      setWalletApprovalRequest({
        transaction,
        meta,
        breakdown,
        resolve: () => {
          setWalletApprovalRequest(null);
          resolve(transaction);
        },
        reject: (err) => {
          setWalletApprovalRequest(null);
          reject(err || new Error('User rejected the transaction.'));
        },
      });
    });
  }, [internalWallet.isActive, effectivePublicKey]);

  const effectiveSignTransaction = internalWallet.isActive ? async (tx, meta) => {
    await requestInternalWalletSign(tx, meta);
    return internalWallet.signTransaction(tx);
  } : signTransaction;

  const effectiveSignAllTransactions = internalWallet.isActive ? async (txs, meta) => {
    await requestInternalWalletSign(txs[0], { ...(meta || {}), recipientsCount: txs.length });
    return internalWallet.signAllTransactions(txs);
  } : signAllTransactions;

  const effectiveSendTransaction = internalWallet.isActive ? async (tx, conn, opts) => {
    const targetConn = (conn && typeof conn.sendRawTransaction === 'function') ? conn : connection;
    const sendOpts = (opts && typeof opts === 'object') ? opts : ((conn && typeof conn === 'object' && !conn.sendRawTransaction) ? conn : undefined);
    
    // Prompt Native Wallet Approval Popup
    await requestInternalWalletSign(tx, sendOpts?.meta || sendOpts);

    // Sign and broadcast on-chain with multi-endpoint fallback
    const signed = await internalWallet.signTransaction(tx);
    const rawTx = signed.serialize();

    const broadcastEndpoints = [
      targetConn?.rpcEndpoint,
      getRelayEndpoint('/api/rpc'),
      'https://api.mainnet-beta.solana.com',
      'https://rpc.ankr.com/solana',
    ].filter(Boolean);
    const uniqueBroadcastEndpoints = [...new Set(broadcastEndpoints)];

    let lastError = null;
    for (const ep of uniqueBroadcastEndpoints) {
      try {
        const c = (ep === targetConn?.rpcEndpoint) ? targetConn : new Connection(ep, 'confirmed');
        const sig = await c.sendRawTransaction(rawTx, sendOpts);
        if (sig) return sig;
      } catch (err) {
        lastError = err;
        console.warn(`sendRawTransaction failed on ${ep}:`, err.message);
      }
    }
    throw lastError || new Error('Transaction broadcast failed across all RPC endpoints.');
  } : sendTransaction;

  // Sync Injected Web3 Provider State (window.solana, window.fiatwallet, Solana Wallet Standard)
  useEffect(() => {
    fiatwalletProvider.updateWalletState({
      publicKey: effectivePublicKey ? effectivePublicKey.toBase58() : null,
      isActive: effectiveConnected,
      signTransaction: effectiveSignTransaction,
      signAllTransactions: effectiveSignAllTransactions,
      sendTransaction: effectiveSendTransaction,
    });
  }, [effectivePublicKey, effectiveConnected, effectiveSignTransaction, effectiveSignAllTransactions, effectiveSendTransaction]);

  // Keep fw_wallet_pubkey in localStorage and Android FiatWalletBridge in sync with active wallet
  useEffect(() => {
    const key = effectivePublicKey?.toBase58?.() ||
                (typeof effectivePublicKey === 'string' ? effectivePublicKey : null) ||
                internalWallet?.publicKey ||
                internalWallet?.walletMeta?.publicKey ||
                '';
    if (key) {
      try { localStorage.setItem('fw_wallet_pubkey', key); } catch (e) {}
    }
    const isInternal = Boolean(internalWallet?.isActive);
    const isConn = Boolean(effectiveConnected);
    if (typeof window !== 'undefined' && window.FiatWalletBridge?.syncActiveWallet) {
      try {
        window.FiatWalletBridge.syncActiveWallet(key, isInternal, isConn);
      } catch (e) {
        console.warn('FiatWalletBridge sync error:', e);
      }
    }
    if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.FiatWalletBridge?.syncActiveWallet) {
      try {
        window.Capacitor.Plugins.FiatWalletBridge.syncActiveWallet({
          publicKey: key,
          isInternal,
          isConnected: isConn,
        });
      } catch (e) {}
    }
  }, [effectivePublicKey, effectiveConnected, internalWallet?.isActive, internalWallet?.publicKey, internalWallet?.walletMeta?.publicKey]);

  // Capture referral link parameter (?ref=... or ?referrer=...) on initial load
  useEffect(() => {
    try {
      if (typeof window === 'undefined') return;
      const params = new URLSearchParams(window.location.search);
      const refParam = params.get('ref') || params.get('referrer');
      if (refParam && typeof refParam === 'string') {
        const cleanRef = refParam.trim();
        if (cleanRef.length >= 2) {
          localStorage.setItem('fw_referrer', cleanRef);
        }
        // Clean query parameter from URL without reloading
        const url = new URL(window.location.href);
        url.searchParams.delete('ref');
        url.searchParams.delete('referrer');
        window.history.replaceState({}, document.title, url.pathname + (url.search ? url.search : '') + url.hash);
      }
    } catch (e) {
      console.warn('[Referral] URL parse warning:', e);
    }
  }, []);

  // Bind referral when wallet is active and referrer is present in localStorage
  useEffect(() => {
    const key = effectivePublicKey?.toBase58?.() ||
                (typeof effectivePublicKey === 'string' ? effectivePublicKey : null) ||
                internalWallet?.publicKey ||
                internalWallet?.walletMeta?.publicKey ||
                '';
    if (!key) return;

    try {
      const storedRef = localStorage.getItem('fw_referrer');
      if (storedRef && storedRef.toLowerCase() !== key.toLowerCase()) {
        bindReferral(key, storedRef);
      }
    } catch (e) {}
  }, [effectivePublicKey, internalWallet?.publicKey, internalWallet?.walletMeta?.publicKey]);

  // Listen for FiatWallet adapter events and onboarding requests
  useEffect(() => {
    // Legacy manual-flow events (still used by other code paths)
    const handleOpenOnboard = (e) => {
      setVisible(false);
      setShowOnboardModal(e.detail?.mode || 'choose');
    };
    const handleOpenUnlock = () => {
      setVisible(false);
      setShowOnboardModal(null);
      setGuestBypass(false);
    };

    // New adapter-driven events — adapter.connect() is waiting on these
    const handleAdapterNeedsUnlock = () => {
      // User selected FiatWallet in adapter modal; vault exists but is locked
      setVisible(false);
      setShowOnboardModal(null);
      setGuestBypass(false); // clears guestBypass so needsUnlock becomes true
    };
    const handleAdapterNeedsOnboard = () => {
      // User selected FiatWallet in adapter modal; no vault yet — start onboarding
      setVisible(false);
      setShowOnboardModal('create');
    };
    const handleAdapterNeedsInstall = () => {
      // User selected FiatWallet on mobile web browser without APK detected
      setVisible(false);
      setShowOnboardModal(null);
      setShowApkInstallModal(true);
    };

    // Handle MWA solana-wallet:// deeplinks routed back from the native dApp WebView.
    // When a dApp inside the DApp Explorer fires a MWA connection request, MainActivity.java
    // intercepts the solana-wallet:// URI and dispatches this event to the Capacitor WebView.
    // We respond by showing the connection approval modal directly inside the app.
    const handleMwaDeepLink = (e) => {
      const uri = e.detail?.uri || '';
      const origin = e.detail?.origin || 'Solana dApp (in-app browser)';
      // Extract a human-readable dApp name from the origin URL if available
      let dAppTitle = 'Solana dApp';
      try {
        const host = new URL(origin).hostname.replace(/^www\./, '');
        dAppTitle = host.split('.')[0];
        dAppTitle = dAppTitle.charAt(0).toUpperCase() + dAppTitle.slice(1);
      } catch {}

      // If wallet is not active, prompt unlock/onboard first
      if (!effectiveConnected) {
        if (internalWallet.hasVault) {
          // Has vault — just show the unlock screen; after unlocking the dApp will still be open
          setVisible(false);
          setShowOnboardModal(null);
          setGuestBypass(false);
        } else {
          setVisible(true); // Open external wallet connect modal
        }
        return;
      }

      // Wallet is active — dispatch a native connect request approval event
      // so DAppApprovalModal shows and the user can approve/reject
      window.dispatchEvent(new CustomEvent('fiatwallet:native-connect-request', {
        detail: {
          reqId: 'mwa_' + Date.now(),
          origin,
          title: dAppTitle + ' (Mobile Wallet Adapter)',
        }
      }));
    };

    window.addEventListener('fiatwallet:open-onboard', handleOpenOnboard);
    window.addEventListener('fiatwallet:open-unlock', handleOpenUnlock);
    window.addEventListener('fiatwallet:adapter-needs-unlock', handleAdapterNeedsUnlock);
    window.addEventListener('fiatwallet:adapter-needs-onboard', handleAdapterNeedsOnboard);
    window.addEventListener('fiatwallet:adapter-needs-install', handleAdapterNeedsInstall);
    window.addEventListener('fiatwallet:deep-link-mwa', handleMwaDeepLink);
    return () => {
      window.removeEventListener('fiatwallet:open-onboard', handleOpenOnboard);
      window.removeEventListener('fiatwallet:open-unlock', handleOpenUnlock);
      window.removeEventListener('fiatwallet:adapter-needs-unlock', handleAdapterNeedsUnlock);
      window.removeEventListener('fiatwallet:adapter-needs-onboard', handleAdapterNeedsOnboard);
      window.removeEventListener('fiatwallet:adapter-needs-install', handleAdapterNeedsInstall);
      window.removeEventListener('fiatwallet:deep-link-mwa', handleMwaDeepLink);
    };
  }, [setVisible, effectiveConnected, internalWallet.hasVault]);

  // Gate flags (evaluated at render time at the bottom of the component — NEVER return early before hooks!)
  // Only show full-screen unlock if the user already has a saved encrypted vault on this device and hasn't bypassed.
  const needsUnlock = !effectiveConnected && !guestBypass && internalWallet.hasVault;
  // If the user has no saved vault, is not connected, and hasn't chosen guest mode -> Show Onboarding Screen (matching Image 2)
  const needsOnboard = !effectiveConnected && !guestBypass && !internalWallet.hasVault;


  const [inputMode, setInputMode] = useState('fiat'); // fiat or crypto
  // Detect if no private RPC endpoint is configured — user is on the default
  // rate-limited public endpoint. Only show warning in web development environments,
  // never in mobile APK or when custom RPC is cached/fetched from fiatwallet.app.
  const [isUsingPublicRpc, setIsUsingPublicRpc] = useState(() => {
    if (typeof window === 'undefined') return false;
    const isMobileApp = Boolean(
      window.Capacitor?.isNativePlatform?.() ||
      window.location.protocol === 'capacitor:' ||
      window.location.protocol === 'file:' ||
      navigator?.userAgent?.includes('Solana Mobile Web Shell') ||
      navigator?.userAgent?.includes('wv')
    );
    if (isMobileApp) return false;
    const cachedRpc = typeof localStorage !== 'undefined' ? localStorage.getItem('fiatwallet_rpc_url') : null;
    return !import.meta.env.VITE_RPC_URL && !cachedRpc;
  });

  useEffect(() => {
    const handleConfig = (e) => {
      const rpc = e?.detail?.rpcUrl || (typeof localStorage !== 'undefined' ? localStorage.getItem('fiatwallet_rpc_url') : null);
      if (rpc || import.meta.env.VITE_RPC_URL) {
        setIsUsingPublicRpc(false);
      }
    };
    window.addEventListener('fiatwallet:config_updated', handleConfig);
    return () => window.removeEventListener('fiatwallet:config_updated', handleConfig);
  }, []);

  const [rpcWarnDismissed, setRpcWarnDismissed] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState(false);

  // ── App Update Detection ─────────────────────────────────────────────────────────────
  // Polls /build-version.txt (written by buildVersionPlugin at build time) every 60s.
  // A timestamp mismatch means a new deployment is live → show the refresh banner.
  useEffect(() => {
    let knownVersion = null;
    let intervalId = null;

    const check = async () => {
      try {
        const res = await fetch(`/build-version.txt?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const version = (await res.text()).trim();
        if (!version) return;
        if (knownVersion === null) {
          knownVersion = version; // capture version on first load
        } else if (version !== knownVersion) {
          setUpdateAvailable(true);
          clearInterval(intervalId); // stop polling — banner is already showing
        }
      } catch {
        // Network blip — ignore and try again next tick
      }
    };

    check(); // run immediately on mount
    intervalId = setInterval(check, 60 * 1000); // then every 60 seconds
    return () => clearInterval(intervalId);
  }, []);

  const [activeTab, setActiveTab] = useState('wallet');

  // When user connects wallet, clear guest mode and bypass, close all overlays, and show wallet dashboard
  useEffect(() => {
    if (effectiveConnected || connected) {
      setIsGuestMode(false);
      setGuestBypass(false);
      setShowOnboardModal(null);
      setShowConnectModal(false);
      setShowApkInstallModal(false);
      setVisible(false);
      setActiveTab('wallet');
    }
  }, [effectiveConnected, connected, setVisible]);

  const [showModal, setShowModal] = useState(false);

  // ── PWA / APK Install Banner State ──
  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState(null);
  const [showInstallBanner, setShowInstallBanner] = useState(() => {
    const isStandalone = typeof window !== 'undefined' && (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true);
    return !isStandalone && !sessionStorage.getItem('fiat_apk_banner_dismissed');
  });

  useEffect(() => {
    const handleBeforeInstallPrompt = (e) => {
      e.preventDefault();
      setDeferredInstallPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    return () => window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
  }, []);

  const handleDownloadApk = async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice.catch(() => null);
      if (choice?.outcome === 'accepted') {
        setDeferredInstallPrompt(null);
        setShowInstallBanner(false);
        return;
      }
    }
    const a = document.createElement('a');
    a.href = `/fiatwallet.apk?v=${Date.now()}`;
    a.download = 'fiatwallet.apk';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleDismissInstallBanner = () => {
    sessionStorage.setItem('fiat_apk_banner_dismissed', 'true');
    setShowInstallBanner(false);
  };

  // walletPubkey string state removed — use `publicKey` from useWallet() directly to
  // avoid exposing a redundant plaintext string that malicious extensions can enumerate via React fiber.
  const [walletDomain, setWalletDomain] = useState(null);
  const [walletLoading, setWalletLoading] = useState(false);
  const [walletError, setWalletError] = useState(null);
  const [solBalance, setSolBalance] = useState(null);
  const [splTokens, setSplTokens] = useState([]);
  const [recipient, setRecipient] = useState('');
  const [resolvedAddress, setResolvedAddress] = useState(null);
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState(null);
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState(null); // { type, title, message, link }
  const [rentFeeInfo, setRentFeeInfo] = useState(null); // null | 'network' | 'rent'
  const [amount, setAmount] = useState('');
  const [currency, setCurrencyState] = useState(() => {
    try {
      return localStorage.getItem('fiatwallet_preferred_currency') || 'USD';
    } catch (_) {
      return 'USD';
    }
  });
  const setCurrency = useCallback((nextCurr) => {
    setCurrencyState(nextCurr);
    try {
      localStorage.setItem('fiatwallet_preferred_currency', nextCurr);
    } catch (_) {}
  }, []);
  const [token, setToken] = useState('');
  const [bulkToken, setBulkToken] = useState('SOL');
  const [tokenModalTarget, setTokenModalTarget] = useState('single'); // 'single' | 'bulk'
  const [sendStep, setSendStep] = useState(1); // 1 = recipient & QR scan, 2 = token, amount & send
  const [showQrScanner, setShowQrScanner] = useState(false);
  const qrVideoRef = useRef(null);
  const qrCanvasRef = useRef(null);
  const qrStreamRef = useRef(null);

  const stopQrScanner = useCallback(() => {
    if (qrStreamRef.current) {
      try {
        qrStreamRef.current.getTracks().forEach(t => t.stop());
      } catch (e) {}
      qrStreamRef.current = null;
    }
    setShowQrScanner(false);
  }, []);

  // Clear input fields and errors whenever navigating between tabs
  useEffect(() => {
    setAmount('');
    setRecipient('');
    setResolvedAddress(null);
    setResolveError(null);
    setWalletError(null);
    setToken('');
    setSendStep(1);
    stopQrScanner();
  }, [activeTab, stopQrScanner]);

  // Camera QR scanner effect for recipient address (high-res, autofocus, clean address extraction)
  useEffect(() => {
    if (!showQrScanner) return;
    let active = true;
    let raf;

    const startCamera = async () => {
      try {
        if (!navigator?.mediaDevices?.getUserMedia) {
          setToast({
            type: 'error',
            title: 'Camera Not Supported',
            message: 'Camera access is not supported on this browser or connection.'
          });
          setShowQrScanner(false);
          return;
        }

        let stream;
        try {
          // Request 1080p back camera with continuous focus
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1920, min: 1080 },
              height: { ideal: 1080, min: 720 },
            }
          });
        } catch (strictErr) {
          // Fallback if device restricts high-res constraint
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'environment' }
          });
        }

        if (!active) {
          stream.getTracks().forEach(t => t.stop());
          return;
        }

        qrStreamRef.current = stream;

        // Apply continuous autofocus if hardware supports it
        const track = stream.getVideoTracks()[0];
        if (track) {
          try {
            const caps = track.getCapabilities ? track.getCapabilities() : {};
            const adv = {};
            if (caps.focusMode && Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
              adv.focusMode = 'continuous';
            }
            if (Object.keys(adv).length > 0) {
              await track.applyConstraints({ advanced: [adv] });
            }
          } catch (focusErr) {}
        }

        if (qrVideoRef.current) {
          qrVideoRef.current.srcObject = stream;
          qrVideoRef.current.setAttribute('playsinline', 'true');
          qrVideoRef.current.setAttribute('muted', 'true');
          qrVideoRef.current.playsInline = true;
          qrVideoRef.current.muted = true;
          await qrVideoRef.current.play();
        }
        raf = requestAnimationFrame(scanTick);
      } catch (err) {
        setToast({
          type: 'error',
          title: 'Camera Access Denied',
          message: 'Please allow camera access in your browser settings to scan QR codes.'
        });
        setShowQrScanner(false);
      }
    };

    const scanTick = () => {
      if (!active) return;
      const video = qrVideoRef.current;
      const canvas = qrCanvasRef.current;
      if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
        const ctx = canvas.getContext('2d');
        // Scale scanning canvas to optimal recognition width (~800px max) for high FPS
        const maxScanDim = 800;
        let sWidth = video.videoWidth;
        let sHeight = video.videoHeight;
        if (sWidth > maxScanDim) {
          const ratio = maxScanDim / sWidth;
          sWidth = Math.round(sWidth * ratio);
          sHeight = Math.round(sHeight * ratio);
        }
        canvas.width = sWidth;
        canvas.height = sHeight;
        ctx.drawImage(video, 0, 0, sWidth, sHeight);
        const img = ctx.getImageData(0, 0, sWidth, sHeight);
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
        if (code?.data) {
          const cleaned = cleanSolanaRecipient(code.data);
          if (cleaned) {
            setRecipient(cleaned);
            stopQrScanner();
            return;
          }
        }
      }
      if (active) {
        raf = requestAnimationFrame(scanTick);
      }
    };

    startCamera();

    return () => {
      active = false;
      if (raf) cancelAnimationFrame(raf);
      if (qrStreamRef.current) {
        try {
          qrStreamRef.current.getTracks().forEach(t => t.stop());
        } catch (e) {}
        qrStreamRef.current = null;
      }
    };
  }, [showQrScanner, stopQrScanner]);

  // Track when rates were last successfully fetched to detect staleness
  const [ratesTimestamp, setRatesTimestamp] = useState(null);

  const { liveRates, ratesLoading } = useLiveRates();

  // Update timestamp whenever live rates successfully arrive
  useEffect(() => {
    if (liveRates.updatedAt) setRatesTimestamp(Date.now());
  }, [liveRates.updatedAt]);

  // Detect stale rates — warn user if rates are older than RATE_STALENESS_MS
  const ratesAreStale = ratesTimestamp != null && (Date.now() - ratesTimestamp) > RATE_STALENESS_MS;

  // Resolve .sol / .sns domains with fast multi-RPC resolution and on-chain ownership re-verification
  useEffect(() => {
    let cancelled = false;
    async function checkDomain() {
      if (recipient.endsWith('.sol') || recipient.endsWith('.sns')) {
        setResolving(true);
        setResolveError(null);
        setResolvedAddress(null);
        try {
          const address = await robustResolve(recipient, connection);
          if (cancelled) return;
          // Secondary on-chain ownership verification to prevent MITM substitution
          try {
            const cleanDomain = recipient.replace(/\.(sol|sns)$/, '').trim();
            const { pubkey: domainKey } = getDomainKeySync(cleanDomain);
            const registry = await NameRegistryState.retrieve(connection, domainKey);
            if (cancelled) return;
            const resolvedBase58 = address.toBase58();
            const ownerBase58 = registry.owner.toBase58();
            if (ownerBase58 !== resolvedBase58) {
              setResolveError('Domain ownership mismatch — possible spoofing attempt');
              setResolving(false);
              return;
            }
          } catch (verifyErr) {
            // Registry verification unavailable — still proceed
          }
          if (!cancelled) setResolvedAddress(address.toBase58());
        } catch (err) {
          if (!cancelled) setResolveError('Domain not found or invalid');
        }
        if (!cancelled) setResolving(false);
      } else if (recipient.length >= 32) {
        // Validate raw public key with try/catch + isOnCurve to reject garbage strings
        try {
          const pk = new PublicKey(recipient);
          if (!PublicKey.isOnCurve(pk.toBytes())) {
            throw new Error('Address is not on the Ed25519 curve (program address not allowed)');
          }
          if (!cancelled) {
            setResolvedAddress(pk.toBase58());
            setResolveError(null);
          }
        } catch (e) {
          if (!cancelled) {
            setResolvedAddress(null);
            setResolveError('Invalid Solana address');
          }
        }
      } else {
        setResolvedAddress(null);
        setResolveError(null);
      }
    }
    const t = setTimeout(checkDomain, 200);
    return () => { cancelled = true; clearTimeout(t); };
  }, [recipient, connection]);

  function getLiveCurrRate(code) {
    const s = CURRENCIES.find(c => c.code === code) || CURRENCIES[0];
    const live = liveRates.fiat[code];
    const staticRate = s.rate;
    return live || staticRate;
  }
  function getLiveTokPrice(symbol) {
    const s = TOKENS.find(t => t.symbol === symbol);
    const live = liveRates.crypto[symbol];
    const staticPrice = s?.price || 0;
    return live || staticPrice;
  }

  const liveSolPrice = liveRates.crypto['SOL'] || 72.70;

  // Build wallet token list — SOL + real SPL tokens from chain
  const walletTokenList = useMemo(() => {
    if (!effectiveConnected) return null;
    const solEntry = {
      symbol: 'SOL', name: 'Solana', color: '#9945FF', bg: '#2d1a4e',
      price: liveSolPrice, balance: solBalance,
      logoURI: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png'
    };
    const splEntries = splTokens.map(t => {
      const meta = TOKENS.find(x => x.symbol === t.symbol) || { color: '#aaa', bg: 'rgba(255,255,255,0.08)' };
      return { ...meta, ...t, price: liveRates.crypto[t.symbol] || t.price || meta.price || 0, balance: t.uiAmount };
    });
    return [solEntry, ...splEntries];
  }, [effectiveConnected, solBalance, splTokens, liveRates]);

  // Show all supported tokens merged with actual wallet balances, plus any extra held tokens
  const selectableTokens = useMemo(() => {
    const heldMap = new Map();
    if (effectiveConnected && walletTokenList) {
      walletTokenList.forEach(t => {
        if (t.symbol) heldMap.set(t.symbol, t);
      });
    }

    const supportedList = TOKENS.map(t => {
      let logoURI = '';
      if (t.symbol === 'SOL') {
        logoURI = 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png';
      } else {
        const knownMint = Object.values(KNOWN_MINTS).find(k => k.symbol === t.symbol);
        logoURI = (knownMint?.logoURI && isTrustedImageOrigin(knownMint.logoURI)) ? knownMint.logoURI : '';
      }
      const held = heldMap.get(t.symbol);
      return {
        ...t,
        price: getLiveTokPrice(t.symbol) || t.price || 0,
        balance: held ? held.balance : (effectiveConnected ? 0 : undefined),
        logoURI: held?.logoURI || logoURI,
        mint: held?.mint || Object.keys(KNOWN_MINTS).find(k => KNOWN_MINTS[k].symbol === t.symbol) || undefined,
      };
    });

    const extraTokens = [];
    if (effectiveConnected && walletTokenList) {
      walletTokenList.forEach(t => {
        if (!TOKENS.some(x => x.symbol === t.symbol)) {
          extraTokens.push(t);
        }
      });
    }

    const all = [...supportedList, ...extraTokens];
    if (effectiveConnected) {
      return all.sort((a, b) => {
        const aHas = (a.balance || 0) > 0 ? 1 : 0;
        const bHas = (b.balance || 0) > 0 ? 1 : 0;
        if (bHas !== aHas) return bHas - aHas;
        return 0;
      });
    }
    return all;
  }, [effectiveConnected, walletTokenList, liveRates]);

  const tok = token ? ((walletTokenList && walletTokenList.find(t => t.symbol === token))
    || TOKENS.find(t => t.symbol === token)) : null;
  const curr = CURRENCIES.find(c => c.code === currency) || CURRENCIES[0];
  const currRate = getLiveCurrRate(currency);
  const tokPrice = tok ? (getLiveTokPrice(tok.symbol) || tok.price || 1) : 1;
  const num = parseFloat(amount) || 0;
  const tokAmt = inputMode === 'fiat' ? (num / currRate) / tokPrice : num;
  const dispTok = fmtTok(tokAmt);
  const tokLive = tok ? { ...tok, price: tokPrice } : null;

  // Separate token resolution for Bulk Send so it never intersects with Single Send
  const bulkTok = bulkToken ? ((walletTokenList && walletTokenList.find(t => t.symbol === bulkToken))
    || TOKENS.find(t => t.symbol === bulkToken)) : null;
  const bulkTokPrice = bulkTok ? (getLiveTokPrice(bulkTok.symbol) || bulkTok.price || 1) : 1;
  const bulkTokLive = bulkTok ? { ...bulkTok, price: bulkTokPrice } : null;

  // Check if receiver already has the ATA for the selected SPL token.
  // AbortController cancellation flag prevents stale in-flight responses from writing back
  // after the recipient/token has already changed (race condition fix).
  useEffect(() => {
    let cancelled = false;
    async function checkReceiverATA() {
      if (!connection || !tokLive || tokLive.symbol === 'SOL' || !tokLive.mint || !publicKey) {
        setRentFeeInfo(null);
        return;
      }
      const addrStr = resolvedAddress || (recipient.length >= 32 ? recipient : null);
      if (!addrStr) { setRentFeeInfo(null); return; }
      try {
        const recipientPubkey = new PublicKey(addrStr);
        const mintPubkey = new PublicKey(tokLive.mint);
        // Detect Token-2022 mints by checking the mint account owner
        // to compute the correct ATA. Token-2022 ATAs differ from legacy Token ATAs.
        let tokenProgramId = TOKEN_PROGRAM_ID;
        try {
          const mintAcct = await connection.getAccountInfo(mintPubkey);
          if (mintAcct && mintAcct.owner.equals(TOKEN_2022_PROGRAM_ID)) {
            tokenProgramId = TOKEN_2022_PROGRAM_ID;
          }
        } catch (e) { /* default to legacy */ }

        const ata = getAssociatedTokenAddressSync(mintPubkey, recipientPubkey, false, tokenProgramId);
        const testTransaction = new Transaction();
        testTransaction.add(
          createAssociatedTokenAccountIdempotentInstruction(
            effectivePublicKey, ata, recipientPubkey, mintPubkey, tokenProgramId
          )
        );
        const { value: { err } } = await connection.simulateTransaction(testTransaction, [effectivePublicKey]);
        if (!cancelled) setRentFeeInfo(err ? 'network' : 'rent');
      } catch (e) {
        
        if (!cancelled) setRentFeeInfo(null);
      }
    }
    const t = setTimeout(checkReceiverATA, 400);
    return () => { cancelled = true; clearTimeout(t); };
  }, [resolvedAddress, recipient, tokLive, connection, effectivePublicKey]);

  // Fetch real on-chain balances with multi-RPC fallback & per-asset fault tolerance
  const fetchBalances = useCallback(async () => {
    const activeKey = effectivePublicKey;
    if (!activeKey || !effectiveConnected) return;
    setWalletLoading(true);
    setWalletError(null);

    const cachedRpc = typeof localStorage !== 'undefined' ? localStorage.getItem('fiatwallet_rpc_url') : null;
    const proxyRpc = getRelayEndpoint('/api/rpc');
    const rpcEndpoints = [
      cachedRpc,
      proxyRpc,
      connection?.rpcEndpoint,
      'https://solana-rpc.publicnode.com',
      'https://rpc.ankr.com/solana',
      'https://api.mainnet-beta.solana.com',
    ].filter(Boolean);
    const uniqueRpcs = [...new Set(rpcEndpoints)];

    try {
      // 1. Fetch SOL balance with fallback
      let solAmount = null;
      for (const rpc of uniqueRpcs) {
        try {
          const conn = (rpc === connection?.rpcEndpoint) ? connection : new Connection(rpc, 'confirmed');
          const lamports = await conn.getBalance(activeKey, 'confirmed');
          if (typeof lamports === 'number') {
            solAmount = lamports / 1e9;
            setSolBalance(solAmount);
            break;
          }
        } catch (e) {
          console.warn(`getBalance failed on ${rpc}:`, e?.message);
        }
      }

      // 2. Fetch SPL token accounts
      const mintMap = {};

      for (const rpc of uniqueRpcs) {
        try {
          const conn = (rpc === connection?.rpcEndpoint) ? connection : new Connection(rpc, 'confirmed');
          const [resp1, resp2] = await Promise.all([
            conn.getParsedTokenAccountsByOwner(activeKey, { programId: TOKEN_PROGRAM_ID }).catch(() => null),
            conn.getParsedTokenAccountsByOwner(activeKey, { programId: TOKEN_2022_PROGRAM_ID }).catch(() => null),
          ]);

          if (resp1?.value || resp2?.value) {
            const results = [...(resp1?.value || []), ...(resp2?.value || [])];
            results.forEach(account => {
              const parsed = account?.account?.data?.parsed?.info;
              if (!parsed) return;
              const mint = parsed.mint;
              const amt = parsed.tokenAmount?.uiAmount || 0;
              if (amt > 0) mintMap[mint] = (mintMap[mint] || 0) + amt;
            });
            break;
          }
        } catch (e) {
          console.warn(`getParsedTokenAccountsByOwner failed on ${rpc}:`, e?.message);
        }
      }

      // 3. Fallback: Query primary tokens (USDC, USDT) ATAs directly via getAccountInfo
      const criticalMints = [
        { symbol: 'USDC', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6 },
        { symbol: 'USDT', mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', decimals: 6 },
      ];
      for (const cm of criticalMints) {
        if (mintMap[cm.mint] !== undefined) continue;
        try {
          const ata = getAssociatedTokenAddressSync(new PublicKey(cm.mint), activeKey, false, TOKEN_PROGRAM_ID);
          for (const rpc of uniqueRpcs) {
            try {
              const conn = (rpc === connection?.rpcEndpoint) ? connection : new Connection(rpc, 'confirmed');
              const info = await conn.getAccountInfo(ata);
              if (info?.data) {
                const decoded = AccountLayout.decode(info.data);
                const amount = Number(decoded.amount) / Math.pow(10, cm.decimals);
                if (amount > 0) mintMap[cm.mint] = amount;
              }
              break;
            } catch {}
          }
        } catch {}
      }

      const allMints = Object.keys(mintMap);

      // 4. Immediately build portfolio tokens from static KNOWN_MINTS + TOKENS
      const initialToks = allMints.map(mint => {
        const balance = mintMap[mint];
        const staticMeta = KNOWN_MINTS[mint] || {};
        const fallbackTok = TOKENS.find(t => t.symbol === staticMeta.symbol) || {};
        const candidateLogoURI = staticMeta.logoURI || `https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/${mint}/logo.png`;

        return {
          mint,
          uiAmount: balance,
          symbol:   staticMeta.symbol || mint.slice(0, 6),
          name:     staticMeta.name   || fallbackTok.name || 'Unknown Token',
          price:    parseFloat(staticMeta.price || fallbackTok.price || 0),
          color:    staticMeta.color  || '#aaa',
          bg:       staticMeta.bg     || 'rgba(255,255,255,0.08)',
          logoURI:  isTrustedImageOrigin(candidateLogoURI) ? candidateLogoURI : null,
        };
      });

      initialToks.sort((a, b) => (b.uiAmount * b.price) - (a.uiAmount * a.price));

      setSplTokens(initialToks);
      setWalletLoading(false);

      // Cache for instant next load
      const walletKey = activeKey.toBase58();
      try {
        localStorage.setItem(`fiat_cached_balance_${walletKey}`, JSON.stringify({
          sol: typeof solAmount === 'number' ? solAmount : 0,
          spl: initialToks,
          ts: Date.now()
        }));
      } catch {}

      // 5. Asynchronously fetch live prices from Jupiter in background (non-blocking)
      if (allMints.length > 0) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 4000);

        fetch(`https://api.jup.ag/price/v2?ids=${allMints.join(',')}`, { signal: controller.signal })
          .then(r => r.json())
          .then(priceData => {
            clearTimeout(timeoutId);
            const jupPrices = priceData.data || {};
            setSplTokens(prevToks => {
              const updated = prevToks.map(t => {
                const p = jupPrices[t.mint]?.price;
                return p ? { ...t, price: parseFloat(p) } : t;
              });
              updated.sort((a, b) => (b.uiAmount * b.price) - (a.uiAmount * a.price));
              try {
                localStorage.setItem(`fiat_cached_balance_${walletKey}`, JSON.stringify({
                  sol: typeof solAmount === 'number' ? solAmount : 0,
                  spl: updated,
                  ts: Date.now()
                }));
              } catch {}
              return updated;
            });
          })
          .catch(() => {
            clearTimeout(timeoutId);
          });
      }
    } catch (e) {
      console.warn('fetchBalances error:', e);
      setWalletError(e.message || 'Failed to fetch balances');
      setWalletLoading(false);
    }
  }, [connection, effectivePublicKey, effectiveConnected]);

  // Auto-fetch when wallet connects or changes, with instant cache hydration and live WebSocket listener
  useEffect(() => {
    if (effectiveConnected && effectivePublicKey) {
      const pubkeyStr = effectivePublicKey.toBase58();
      // 1. Instant hydration from cache (0ms UI render)
      try {
        const cachedRaw = localStorage.getItem(`fiat_cached_balance_${pubkeyStr}`);
        if (cachedRaw) {
          const cached = JSON.parse(cachedRaw);
          if (typeof cached.sol === 'number') setSolBalance(cached.sol);
          if (Array.isArray(cached.spl) && cached.spl.length > 0) setSplTokens(cached.spl);
        }
      } catch {}

      // 2. Fetch fresh on-chain balances
      fetchBalances();

      // 3. Real-time on-chain WebSocket listener for SOL balance changes
      let subId = null;
      try {
        subId = connection.onAccountChange(
          effectivePublicKey,
          (accountInfo) => {
            const newSol = accountInfo.lamports / 1e9;
            setSolBalance(newSol);
            fetchBalances();
          },
          'confirmed'
        );
      } catch (err) {
        console.warn('WebSocket account subscription error:', err);
      }

      // 4. Fast re-fetch on window focus / tab visibility
      const handleFocus = () => {
        if (document.visibilityState === 'visible') {
          fetchBalances();
          reconcilePendingP2PTransactions(pubkeyStr).catch(() => []);
          sweepPendingBridgesForUser(pubkeyStr).then(swept => {
            if (swept && swept.length > 0) fetchBalances();
          }).catch(() => {});
        }
      };
      window.addEventListener('focus', handleFocus);
      document.addEventListener('visibilitychange', handleFocus);

      // 5. Periodic background refresh
      const interval = setInterval(() => {
        if (document.visibilityState === 'visible') {
          fetchBalances();
        }
      }, 15000);

      // 6. Automatic background sweeper for pending cross-chain bridge deposits (BTC, ETH, Base, etc.)
      sweepPendingBridgesForUser(pubkeyStr).then(swept => {
        if (swept && swept.length > 0) {
          fetchBalances();
        }
      }).catch(() => {});

      const bridgeSweepInterval = setInterval(() => {
        if (document.visibilityState === 'visible') {
          sweepPendingBridgesForUser(pubkeyStr).then(swept => {
            if (swept && swept.length > 0) {
              fetchBalances();
            }
          }).catch(() => {});
        }
      }, 25000);

      // 7. Frequent background auto-reconciliation to log confirmed P2P trades automatically
      reconcilePendingP2PTransactions(pubkeyStr).catch(() => []);

      const p2pReconcileInterval = setInterval(() => {
        if (document.visibilityState === 'visible') {
          reconcilePendingP2PTransactions(pubkeyStr).then(reconciled => {
            if (reconciled && reconciled.length > 0) {
              fetchBalances();
            }
          }).catch(() => {});
        }
      }, 30000);

      return () => {
        if (subId !== null) {
          try { connection.removeAccountChangeListener(subId); } catch {}
        }
        window.removeEventListener('focus', handleFocus);
        document.removeEventListener('visibilitychange', handleFocus);
        clearInterval(interval);
        clearInterval(bridgeSweepInterval);
        clearInterval(p2pReconcileInterval);
      };
    } else {
      setSolBalance(null);
      setSplTokens([]);
      setWalletError(null);
      setWalletDomain(null);
      setResolvedAddress(null);
      setRecipient('');
      setAmount('');
    }
  }, [effectiveConnected, effectivePublicKey?.toBase58(), connection, fetchBalances]);

  // Auto-dismiss walletError after 10 seconds
  useEffect(() => {
    if (walletError) {
      const timer = setTimeout(() => {
        setWalletError(null);
      }, 10000);
      return () => clearTimeout(timer);
    }
  }, [walletError]);

  // Separate domain lookup
  useEffect(() => {
    if (effectiveConnected && effectivePublicKey) {
      const pubkeyStr = effectivePublicKey.toBase58();
      // Check cached domain or tag from localStorage immediately for 0ms instant display on connect!
      const cachedDomain = localStorage.getItem('fw_domain');
      const cachedTag = localStorage.getItem('fw_fiat_tag');
      if (cachedDomain) {
        setWalletDomain(cachedDomain.endsWith('.sol') || cachedDomain.endsWith('.sns') ? cachedDomain : `${cachedDomain}.sol`);
      } else if (cachedTag) {
        setWalletDomain(cachedTag.startsWith('$') ? cachedTag : `$${cachedTag}`);
      }

      // Use sessionStorage (tab-scoped) with a 1-hour TTL to limit persistence.
      const TTL_MS = 60 * 60 * 1000; // 1 hour
      try {
        const raw = sessionStorage.getItem(`sns_${pubkeyStr}`);
        if (raw) {
          const { domain, ts } = JSON.parse(raw);
          if (Date.now() - ts < TTL_MS) {
            setWalletDomain(domain); // show cached value immediately while re-verifying
          } else {
            sessionStorage.removeItem(`sns_${pubkeyStr}`); // expired — discard
          }
        }
      } catch {
        sessionStorage.removeItem(`sns_${pubkeyStr}`);
      }

      const lookupDomain = async () => {
        try {
          // 1. Check live Bonfida v2 API (favorite domains first, then owned domains)
          const apiPromise = fetch(`https://sns-api.bonfida.com/v2/user/fav-domains/${pubkeyStr}`)
            .then(r => (r.ok ? r.json() : Promise.reject()))
            .then(data => {
              const fav = data?.[pubkeyStr];
              if (fav) return fav.endsWith('.sol') || fav.endsWith('.sns') ? fav : `${fav}.sol`;
              return fetch(`https://sns-api.bonfida.com/v2/user/domains/${pubkeyStr}`)
                .then(r => (r.ok ? r.json() : Promise.reject()))
                .then(d2 => {
                  const list = d2?.[pubkeyStr];
                  if (list && list.length > 0) {
                    const first = list[0];
                    return first.endsWith('.sol') || first.endsWith('.sns') ? first : `${first}.sol`;
                  }
                  return Promise.reject();
                });
            })
            .catch(() => Promise.reject());

          // 2. On-chain reverse lookup
          const rpcPromise = (async () => {
            const domain = await robustReverseLookup(connection, effectivePublicKey);
            if (domain) return domain;
            throw new Error('Not found');
          })();

          // 3. Resolve SNS first
          let winner = await Promise.any([apiPromise, rpcPromise]).catch(() => null);

          // 4. Fall back to user's registered Fiat Tag (e.g. $easytrend) if no .sol or .sns domain
          if (!winner) {
            try {
              const tagData = await getFiatTagByWallet(pubkeyStr);
              if (tagData?.tag_name) {
                const tag = tagData.tag_name.trim();
                winner = tag.startsWith('$') ? tag : `$${tag}`;
              }
            } catch (tagErr) {
              // Supabase tag lookup failed or table empty
            }
          }

          if (winner) {
            setWalletDomain(winner);
            sessionStorage.setItem(`sns_${pubkeyStr}`, JSON.stringify({ domain: winner, ts: Date.now() }));
            // Persist for native connect dialog (showNativeConnectDialog in MainActivity.java)
            if (winner.startsWith('$')) {
              localStorage.setItem('fw_fiat_tag', winner.slice(1));
              localStorage.removeItem('fw_domain');
            } else {
              localStorage.setItem('fw_domain', winner.replace(/\.(sol|sns)$/, ''));
              localStorage.removeItem('fw_fiat_tag');
            }
          }
        } catch (e) {
          
        }
      };
      lookupDomain();
    }
  }, [effectiveConnected, effectivePublicKey?.toBase58(), connection]);

  function handleDisconnect() {
    if (connected) {
      try {
        disconnect();
      } catch (e) {
        console.warn('Disconnect error:', e);
      }
    }
    if (internalWallet.isActive) {
      internalWallet.lock();
    }
    localStorage.removeItem('fw_wallet_pubkey');
    localStorage.removeItem('fw_fiat_tag');
    localStorage.removeItem('fw_domain');
    setGuestBypass(false);
    setIsGuestMode(false);
  }

  function handleLogoutReset() {
    if (connected) {
      try {
        disconnect();
      } catch (e) {
        console.warn('Disconnect error:', e);
      }
    }
    internalWallet.reset();
    setGuestBypass(false);
    setIsGuestMode(false);
  }

  function handlePromptLogout() {
    if (internalWallet.isActive || internalWallet.hasVault) {
      setShowLogoutModal(true);
    } else {
      handleLogoutReset();
    }
  }

  async function handleSend() {
    if (sending) return;
    const activeKey = effectivePublicKey;
    if (!activeKey || !connection || !num) return;
    setToast(null);
    
    setSending(true);
    setWalletError(null);
    try {
      // SECURITY FIX: Re-validate SNS domain resolution immediately before transaction
      // to prevent TOCTOU (Time-of-Check-Time-of-Use) race condition where a domain
      // could be transferred to another address between resolution and transaction submission
      let finalRecipient;
      if (recipient.endsWith('.sol') || recipient.endsWith('.sns')) {
        // Re-resolve the domain atomically at transaction build time
        try {
          const freshAddress = await robustResolve(recipient, connection);
          const freshAddrStr = freshAddress.toBase58();
          // Validate the re-resolved address matches the cached one
          if (freshAddrStr !== resolvedAddress) {
            throw new Error('Recipient changed! Domain was transferred during transaction preparation. Please verify the recipient and try again.');
          }
          finalRecipient = freshAddress;
        } catch (err) {
          throw new Error(`Domain re-validation failed: ${err.message}`);
        }
      } else {
        const addrStr = resolvedAddress || recipient;
        try {
          finalRecipient = new PublicKey(addrStr);
        } catch (err) {
          throw new Error(`Invalid recipient address: ${err.message}`);
        }
      }

      // Validate the resolved/raw recipient with PublicKey + isOnCurve.
      // Rejects program/off-curve addresses from receiving directly.
      if (!PublicKey.isOnCurve(finalRecipient.toBytes())) {
        throw new Error('Recipient address is not a valid Ed25519 public key (program/off-curve addresses cannot receive funds directly)');
      }

      // Guard against self-sends — sending to your own address is almost always a user error.
      if (finalRecipient.equals(activeKey)) {
        throw new Error('Cannot send to your own wallet address.');
      }

      // Validate transfer amount is a positive finite number before any arithmetic.
      if (!Number.isFinite(tokAmt) || tokAmt <= 0) {
        throw new Error('Invalid transfer amount. Please enter a positive number.');
      }

      // ─────────────────────────────────────────────
      // Step 1: Fetch latest blockhash ONCE up front.
      // This is set explicitly on the transaction so that
      // feePayer and recentBlockhash are ALWAYS present
      // on every instruction path — required for auditing.
      // ─────────────────────────────────────────────
      const latestBlockhash = await connection.getLatestBlockhash('confirmed');

      const isWhitelistedGasless = Boolean(
        activeKey &&
        tokLive?.symbol === 'USDC' &&
        GASLESS_WHITELISTED_WALLETS.has(activeKey.toBase58())
      );

      const transaction = new Transaction();
      transaction.feePayer = isWhitelistedGasless ? RELAYER_PUBKEY : activeKey;
      transaction.recentBlockhash = latestBlockhash.blockhash;

      // Solana Agave / SIMD-0096: Set compute unit limit and baseline priority fee
      // This prevents transactions from being dropped during network congestion.
      transaction.add(
        ComputeBudgetProgram.setComputeUnitLimit({ units: 150_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 })
      );

      let senderATA = null;
      let needsAtaCreation = false;
      let solTransferLamports = 0n;
      let amountUnits = 0n;
      let estimatedFee = 6500n;

      if (tokLive.symbol === 'SOL') {
        let lamports = BigInt(Math.round(tokAmt * 1e9));

        if (lamports <= 0n) {
          throw new Error('Transfer amount must be greater than zero.');
        }

        // Fetch fresh SOL balance to calculate final send lamports if sending max
        const freshLamports = await connection.getBalance(activeKey, 'confirmed');
        const solBalanceLamports = BigInt(freshLamports);

        // If trying to send everything or very close to everything, estimate and subtract the exact fee
        if (lamports >= solBalanceLamports - BigInt(50000)) {
          // Build a probe transaction to estimate the fee accurately
          const probeTx = new Transaction();
          probeTx.feePayer = activeKey;
          probeTx.recentBlockhash = latestBlockhash.blockhash;
          probeTx.add(
            ComputeBudgetProgram.setComputeUnitLimit({ units: 150_000 }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
            SystemProgram.transfer({
              fromPubkey: activeKey,
              toPubkey: finalRecipient,
              lamports: Number(1000n)
            })
          );

          let fee = 6500n;
          try {
            const feeResponse = await probeTx.getEstimatedFee(connection);
            if (feeResponse !== null && feeResponse !== undefined) fee = BigInt(feeResponse);
          } catch (e) {
            
          }

          estimatedFee = fee;
          lamports = solBalanceLamports - fee;
          if (lamports <= 0n) {
            throw new Error(`Insufficient SOL balance to cover the network fee of ${Number(fee) / 1e9} SOL.`);
          }
        }

        solTransferLamports = lamports;

        transaction.add(
          SystemProgram.transfer({
            fromPubkey: activeKey,
            toPubkey: finalRecipient,
            lamports: Number(lamports)
          })
        );
      } else {
        // ── SPL Token transfer ──
        const mintPubkey = new PublicKey(tokLive.mint);

        // Detect Token-2022 mints to pass correct programId to ATA functions
        let tokenProgramId = TOKEN_PROGRAM_ID;
        try {
          const mintAcct = await connection.getAccountInfo(mintPubkey);
          if (mintAcct && mintAcct.owner.equals(TOKEN_2022_PROGRAM_ID)) {
            tokenProgramId = TOKEN_2022_PROGRAM_ID;
          }
        } catch (e) { /* default to legacy Token program */ }

        senderATA = getAssociatedTokenAddressSync(mintPubkey, activeKey, false, tokenProgramId);
        const receiverATA = getAssociatedTokenAddressSync(mintPubkey, finalRecipient, false, tokenProgramId);

        // Check if recipient's ATA needs to be created
        try {
          const ataInfo = await connection.getAccountInfo(receiverATA);
          if (!ataInfo) needsAtaCreation = true;
        } catch (e) {
          needsAtaCreation = true;
        }

        // Fetch decimals from on-chain mint info or cached metadata
        let decimals = tokLive.decimals;
        if (typeof decimals !== 'number') {
          try {
            const mintInfo = await connection.getParsedAccountInfo(mintPubkey);
            if (mintInfo?.value?.data?.parsed?.info?.decimals !== undefined) {
              decimals = mintInfo.value.data.parsed.info.decimals;
            }
          } catch (e) {
            console.warn('getParsedAccountInfo error:', e.message);
          }
        }
        if (typeof decimals !== 'number') {
          decimals = (tokLive.symbol === 'USDC' || tokLive.symbol === 'USDT') ? 6 : 9;
        }

        // Use safe BigInt integer math to avoid floating-point rounding errors
        amountUnits = BigInt(Math.round(tokAmt * Math.pow(10, decimals)));
        if (amountUnits <= 0n) {
          throw new Error('Transfer amount must be greater than zero token units.');
        }

        // Instruction 1: Idempotently create the receiver's ATA if it doesn't exist yet.
        if (needsAtaCreation) {
          transaction.add(
            createAssociatedTokenAccountIdempotentInstruction(
              isWhitelistedGasless ? RELAYER_PUBKEY : activeKey, // payer of rent (relayer sponsors rent for whitelisted wallet)
              receiverATA,    // ATA to create
              finalRecipient, // owner of ATA
              mintPubkey,     // mint
              tokenProgramId  // Token-2022 or legacy
            )
          );
        }

        // Instruction 2: Transfer tokens using TransferChecked
        transaction.add(
          createTransferCheckedInstruction(
            senderATA,      // source token account
            mintPubkey,     // mint (verified by instruction)
            receiverATA,    // destination token account
            activeKey,      // authority (owner of source ATA)
            amountUnits,    // amount in base units
            decimals,       // decimals (verified by instruction)
            [],             // multisigners (none)
            tokenProgramId  // Token-2022 or legacy
          )
        );
      }

      // Add custom on-chain memo instruction
      const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
      transaction.add(
        new TransactionInstruction({
          keys: [],
          programId: MEMO_PROGRAM_ID,
          data: new TextEncoder().encode(`fiatwallet:send:${tokLive.symbol}:${tokAmt}`)
        })
      );

      // Instruction injection guard — reject transaction if it has more instructions.
      // With ComputeBudget instructions (limit + unit price), expected max is 4 for SOL, 5 for SPL token.
      const expectedMaxInstructions = tokLive.symbol === 'SOL' ? 4 : 5;
      if (transaction.instructions.length > expectedMaxInstructions) {
        throw new Error(`Transaction has unexpected instructions (${transaction.instructions.length}). Refusing to sign.`);
      }

      // Verify feePayer and recentBlockhash are explicitly set before signing.
      if (!transaction.feePayer || !transaction.recentBlockhash) {
        throw new Error('INTERNAL: Transaction is missing feePayer or recentBlockhash. Refusing to sign.');
      }

      // ────────────────────────────────────────────────────────────────────────
      // ATOMIC BALANCE CHECK GUARD (Before simulation/send to minimize race window)
      // ────────────────────────────────────────────────────────────────────────
      if (tokLive.symbol === 'SOL') {
        const latestBalance = await connection.getBalance(activeKey, 'confirmed');

        if (BigInt(latestBalance) < solTransferLamports + estimatedFee) {
          throw new Error(`Insufficient SOL balance. You have ${(Number(latestBalance) / 1e9).toFixed(6)} SOL but need at least ${((Number(solTransferLamports) + estimatedFee) / 1e9).toFixed(6)} SOL.`);
        }
      } else {
        if (!senderATA) {
          throw new Error('Internal Error: sender ATA is null');
        }
        // Fetch fresh SPL token balance using confirmed commitment
        let freshTokenBalance = typeof tokLive.balance === 'number' ? tokLive.balance : null;
        try {
          const tokenBalanceResp = await connection.getTokenAccountBalance(senderATA, 'confirmed');
          if (tokenBalanceResp?.value?.uiAmount !== undefined) {
            freshTokenBalance = tokenBalanceResp.value.uiAmount;
          }
        } catch (balErr) {
          console.warn('getTokenAccountBalance check failed, using portfolio balance:', balErr?.message);
        }
        if (freshTokenBalance !== null && tokAmt > freshTokenBalance) {
          throw new Error(`Insufficient ${tokLive.symbol} balance. You have ${freshTokenBalance} but tried to send ${tokAmt}.`);
        }

        // Fetch fresh SOL balance for rent and transaction fee using confirmed commitment
        if (!isWhitelistedGasless) {
          const latestSolBalance = await connection.getBalance(activeKey, 'confirmed');
          const requiredSOL = (needsAtaCreation ? 0.00203928 : 0) + 0.00001;
          if ((latestSolBalance / 1e9) < requiredSOL) {
            if (needsAtaCreation) {
              throw new Error(`Insufficient SOL balance. Creating a new recipient account requires 0.002039 SOL for rent, but you only have ${(latestSolBalance / 1e9).toFixed(6)} SOL.`);
            } else {
              throw new Error(`Insufficient SOL balance. You need at least 0.00001 SOL to cover network transaction fees, but only have ${(latestSolBalance / 1e9).toFixed(6)} SOL.`);
            }
          }
        }
      }

      // Verify transaction integrity before simulation/submission
      const expectedTransfers = [{
        recipient: finalRecipient.toBase58(),
        amountBaseUnits: tokLive.symbol === 'SOL' ? solTransferLamports : amountUnits,
        mint: tokLive.symbol === 'SOL' ? null : tokLive.mint
      }];
      verifyTransactionIntegrity(transaction, expectedTransfers, activeKey);

      // Pre-flight simulation immediately before sendTransaction
      try {
        const simResult = await connection.simulateTransaction(transaction);
        if (simResult?.value?.err) {
          const simErr = JSON.stringify(simResult.value.err);
          const logs = simResult.value.logs?.slice(0, 3).join(' | ') || '';
          throw new Error(`Transaction simulation failed: ${simErr}${logs ? ' — ' + logs : ''}`);
        }
      } catch (simErr) {
        if (simErr.message && simErr.message.includes('Transaction simulation failed:')) {
          throw simErr;
        }
        console.warn('Simulation network warning (proceeding to wallet sign):', simErr.message);
      }

      // All checks passed — submit to wallet for signing and broadcast.
      let signature;
      if (isWhitelistedGasless) {
        // Gasless Send via Relayer:
        const sendMeta = {
          action: 'Send',
          amount: dispTok,
          symbol: tokLive?.symbol || 'USDC',
          recipient: resolvedAddress || recipient,
          fiatAmount: curr && (num > 0) ? (inputMode === 'fiat' ? fmtFiat(num) : fmtFiat(num * tokPrice * currRate)) : null,
          fiatSymbol: curr?.symbol || '$',
          gasless: true,
        };

        const signedTx = await effectiveSignTransaction(transaction, sendMeta);

        const serialized = Buffer.from(
          signedTx.serialize({ requireAllSignatures: false })
        ).toString('base64');

        const relayRes = await fetch(getRelayEndpoint('/api/relay'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ serializedTransaction: serialized }),
        });

        if (!relayRes.ok) {
          const errData = await relayRes.json().catch(() => ({}));
          throw new Error(errData.error || `Gasless relay failed: ${relayRes.status}`);
        }

        const relayData = await relayRes.json();
        signature = relayData.signature;
      } else {
        signature = await effectiveSendTransaction(transaction, connection, {
          meta: {
            action: 'Send',
            amount: dispTok,
            symbol: tokLive?.symbol || 'SOL',
            recipient: resolvedAddress || recipient,
            fiatAmount: curr && (num > 0) ? (inputMode === 'fiat' ? fmtFiat(num) : fmtFiat(num * tokPrice * currRate)) : null,
            fiatSymbol: curr?.symbol || '$',
          }
        });
      }
      

      // Poll for confirmation instead of relying on the WS subscription.
      // This prevents false "failed" messages when the RPC drops the WS but
      // the transaction is already finalized on-chain.
      let confirmed = false;
      const deadline = Date.now() + 60_000; // 60 second timeout
      while (Date.now() < deadline) {
        try {
          const status = await connection.getSignatureStatus(signature);
          const conf = status?.value?.confirmationStatus;
          if (conf === 'confirmed' || conf === 'finalized') {
            confirmed = true;
            break;
          }
          // If the transaction errored on-chain, throw immediately
          if (status?.value?.err) {
            throw new Error('Transaction rejected by network: ' + JSON.stringify(status.value.err));
          }
        } catch (pollErr) {
          if (pollErr.message.startsWith('Transaction rejected')) throw pollErr;
          // RPC blip — keep polling
        }
        await new Promise(r => setTimeout(r, 2000));
      }

      if (!confirmed) {
        // Last resort — check once more; if it's there, treat as success
        const finalStatus = await connection.getSignatureStatus(signature);
        const finalConf = finalStatus?.value?.confirmationStatus;
        if (finalConf === 'confirmed' || finalConf === 'finalized') {
          confirmed = true;
        }
      }

      if (confirmed) {
        setWalletError(null);

        logTransaction({
          signature,
          userAddress: activeKey.toBase58(),
          type: 'send',
          symbol: tokLive.symbol,
          tokenAmount: tokAmt,
          usdValue: tokAmt * (tokLive.price || 0),
        });

        setToast({
          type: 'success',
          title: `✓ Sent ${dispTok} ${tokLive.symbol}`,
          message: `Transaction confirmed on Solana.`,
          link: { href: `https://solscan.io/tx/${signature}`, label: `${signature.slice(0,8)}… View on Solscan` }
        });
        fetchBalances();
        setAmount('');
        setRecipient('');
        setResolvedAddress(null);
        setToken('');
        setSendStep(1);
      } else {
        setWalletError(`Transaction submitted but confirmation timed out. Check Solscan: ${signature.slice(0,8)}…`);
      }

    } catch (err) {
      console.error('Send error:', err);
      let msg = err.message || 'Transaction failed';
      if (msg.includes('Indexed requests require a personal token') || msg.includes('403')) {
        msg = 'RPC connection was busy. Switched to private relayer RPC, please tap Send again.';
        try { localStorage.removeItem('fiatwallet_rpc_url'); } catch (e) {}
      } else if (msg.includes('User rejected') || msg.includes('Transaction cancelled')) {
        msg = 'Transaction cancelled.';
      } else if (msg.includes('Simulation failed')) {
        msg = 'Transaction simulation failed. Check your token/SOL balance and try again.';
      } else if (msg.includes('blockhash')) {
        msg = 'Network was busy and transaction timed out. Please try again.';
      }
      setWalletError(msg);
    }
    setSending(false);
  }

  // ── Render gate for unlock (only for returning users who have an encrypted vault on this device) ─────────
  if (needsUnlock) {
    return (
      <div className="page" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div className="hex-bg" />
        <WalletUnlock
          walletMeta={internalWallet.walletMeta}
          onUnlocked={(walletData) => {
            internalWallet.activate(walletData);
            recordWalletRegistration(walletData?.publicKey, walletData?.source || internalWallet.walletMeta?.source);
            setGuestBypass(false);
            // Also complete the adapter connection so wallet.connected is true for dApps
            if (wallet?.adapter?._completeConnect) {
              wallet.adapter._completeConnect(walletData.publicKey);
            }
          }}
          onReset={internalWallet.reset}
          onConnectExternal={() => {
            setVisible(true);
          }}
          onContinueGuest={(guestData) => {
            const guestWallet = guestData?.guestWallet || localStorage.getItem('paj_manual_wallet');
            const token = guestData?.token || localStorage.getItem('paj_manual_sessionToken');
            const expiry = localStorage.getItem('paj_manual_sessionExpiry');
            if (guestWallet && ((token && (!expiry || Date.now() < Number(expiry))) || guestData?.guestWallet)) {
              setIsGuestMode(true);
              setGuestBypass(true);
              setActiveTab('p2p');
            } else {
              setShowOnboardModal('guest');
            }
          }}
        />
      </div>
    );
  }

  // ── Render gate for onboard (plane background, 3 stacked options matching Image 2) ─────────
  if (needsOnboard) {
    return (
      <div className="page" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div className="hex-bg" />
        <WalletOnboard
          onWalletReady={(walletData) => {
            internalWallet.activate(walletData);
            recordWalletRegistration(walletData?.publicKey, walletData?.source);
            setGuestBypass(false);
            setIsGuestMode(false);
            setActiveTab('wallet');
            // Also complete the adapter connection so wallet.connected is true for dApps
            if (wallet?.adapter?._completeConnect) {
              wallet.adapter._completeConnect(walletData.publicKey);
            }
          }}
          onConnectExternal={() => {
            setVisible(true);
          }}
          onContinueGuest={(guestData) => {
            const guestWallet = guestData?.guestWallet || localStorage.getItem('paj_manual_wallet');
            const token = guestData?.token || localStorage.getItem('paj_manual_sessionToken');
            const expiry = localStorage.getItem('paj_manual_sessionExpiry');
            if (guestWallet && ((token && (!expiry || Date.now() < Number(expiry))) || guestData?.guestWallet)) {
              setIsGuestMode(true);
              setGuestBypass(true);
              setActiveTab('p2p');
            }
          }}
        />
      </div>
    );
  }

  return (
    <div className="page">
      <div className="hex-bg" />

      {/* ── App Update Notification Banner ── */}
      {updateAvailable && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9999,
          background: 'linear-gradient(90deg, #0d9488, #065f46)',
          color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center',
          gap: '14px', padding: '10px 20px', fontSize: '13px', fontWeight: '500',
          boxShadow: '0 2px 12px rgba(0,0,0,0.4)',
        }}>
          <span>• A new version of Fiatwallet is available — refresh to get the latest features and fixes.</span>
          <button
            onClick={() => window.location.reload()}
            style={{
              background: 'white', color: '#065f46', border: 'none', borderRadius: '6px',
              padding: '5px 14px', fontWeight: '700', fontSize: '12px', cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            Refresh
          </button>
          <button
            onClick={() => setUpdateAvailable(false)}
            style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,0.7)', cursor: 'pointer', fontSize: '18px', padding: '0 4px', lineHeight: 1 }}
            title="Dismiss"
          >
            ×
          </button>
        </div>
      )}

      {/* ── Install PWA / Download APK Prompt Banner ── */}
      {showInstallBanner && (
        <div style={{
          background: 'rgba(15, 23, 42, 0.95)',
          borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
          color: '#e2e8f0',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 16px',
          fontSize: '12px',
          fontWeight: '500',
          backdropFilter: 'blur(8px)',
          position: 'relative',
          zIndex: 998,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ color: 'var(--lime)', fontWeight: 'bold' }}>•</span>
            <span>Get the native Android app for the best P2P experience.</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              onClick={handleDownloadApk}
              style={{
                background: 'linear-gradient(135deg, #84cc16, #65a30d)',
                color: '#090d16',
                border: 'none',
                borderRadius: '6px',
                padding: '5px 12px',
                fontWeight: '700',
                fontSize: '11px',
                cursor: 'pointer',
                boxShadow: '0 2px 6px rgba(132, 204, 22, 0.3)',
              }}
            >
              {deferredInstallPrompt ? 'Install App' : 'Download APK'}
            </button>
            <button
              onClick={handleDismissInstallBanner}
              style={{
                background: 'none',
                border: 'none',
                color: 'rgba(255,255,255,0.5)',
                cursor: 'pointer',
                fontSize: '16px',
                lineHeight: 1,
                padding: '2px 4px',
              }}
              title="Dismiss"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      <nav>
        <div className="nav-logo-wrap" style={{ display: 'flex', alignItems: 'center', marginRight: activeTab === 'explorer' ? '8px' : 'auto' }}>
          <button
            onClick={() => setShowMenuDrawer(true)}
            aria-label="Menu"
            title="Wallet Menu"
            style={{
              background: 'rgba(255, 255, 255, 0.06)',
              border: '1px solid var(--border, rgba(255, 255, 255, 0.12))',
              borderRadius: '10px',
              color: 'white',
              width: '38px',
              height: '38px',
              fontSize: '18px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginRight: '10px',
              flexShrink: 0,
            }}
          >
            ☰
          </button>
          <img src={logoImg} alt="Fiatwallet Logo" className="nav-logo" onClick={() => setActiveTab(isGuestMode ? 'p2p' : 'wallet')} style={{ cursor: 'pointer' }} />
        </div>

        {activeTab === 'explorer' && (
          <div className="nav-browser-search-wrap">
            <form onSubmit={handleExplorerSearchSubmit} style={{ margin: 0, width: '100%' }}>
              <div className="nav-browser-search-box">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text3)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <input
                  type="text"
                  value={explorerSearchQuery}
                  onChange={e => setExplorerSearchQuery(e.target.value)}
                  placeholder="Search dApps or enter URL..."
                  className="nav-browser-input"
                  autoCapitalize="none"
                  autoCorrect="off"
                />
                {explorerSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setExplorerSearchQuery('')}
                    className="nav-browser-clear"
                    aria-label="Clear search"
                  >
                    ✕
                  </button>
                )}
                <button
                  type="submit"
                  className="nav-browser-go-btn"
                >
                  Go →
                </button>
              </div>
            </form>
          </div>
        )}

        <div className="nav-actions">
          {effectiveConnected && effectivePublicKey && (
            <span className="nav-addr" title={effectivePublicKey.toBase58()}>
              {walletDomain || (effectivePublicKey.toBase58().slice(0,4) + '…' + effectivePublicKey.toBase58().slice(-4))}
              {internalWallet.isActive && (
                <span style={{ fontSize: '10px', color: 'var(--lime)', marginLeft: '5px', fontWeight: 'bold' }}>
                  • Local
                </span>
              )}
            </span>
          )}
          {!effectiveConnected && !isGuestMode && (
            <button className="btn-connect" onClick={() => setShowConnectModal(true)}>
              Connect Wallet
            </button>
          )}
        </div>
      </nav>

      <FloatClaimWidget
        liveSolPrice={liveSolPrice}
        onClaimSuccess={fetchBalances}
        effectivePublicKey={effectivePublicKey}
        effectiveConnected={effectiveConnected}
        effectiveSendTransaction={effectiveSendTransaction}
        effectiveSignAllTransactions={effectiveSignAllTransactions}
        isOpen={showClaimModal}
        onOpen={() => setShowClaimModal(true)}
        onClose={() => setShowClaimModal(false)}
        activeTab={activeTab}
        isHome={isGuestMode ? activeTab === 'p2p' : activeTab === 'wallet'}
      />

      <div className={`main tab-${activeTab}`}>
        {/* ── Native Wallet Dashboard Card ── */}
        <div className="app-card wallet-card" style={{ animation: 'fadeIn 0.2s ease-in-out' }}>
          <div className="card-body" style={{ padding: '4px 0' }}>
            <NativeWalletHome
              walletAddress={effectivePublicKey?.toBase58()}
              isActiveTab={activeTab === 'wallet' && !showSwapModal}
              isInternal={internalWallet.isActive}
              walletTokenList={walletTokenList}
              solBalance={solBalance}
              liveSolPrice={liveSolPrice}
              liveRates={liveRates}
              currency={currency}
              currRate={currRate}
              onOpenMenu={() => setShowMenuDrawer(true)}
              onOpenReceive={() => setShowReceiveModal(true)}
              onNavigateTab={(tab) => {
                if (tab === 'claim') {
                  setShowClaimModal(true);
                } else if (tab === 'swap') {
                  setShowSwapModal(true);
                } else {
                  setActiveTab(tab);
                }
              }}
              onRefreshBalances={fetchBalances}
              walletLoading={walletLoading}
              onSelectToken={(sym) => {
                setToken(sym);
                setInputMode('crypto');
              }}
            />
          </div>
        </div>

        <div className="app-card p2p-card">
          <div className="card-body">
            {!isGuestMode && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' }}>
                <button
                  onClick={() => setActiveTab('wallet')}
                  style={{
                    background: 'rgba(255, 255, 255, 0.06)',
                    border: '1px solid var(--border)',
                    borderRadius: '10px',
                    color: 'white',
                    padding: '6px 12px',
                    fontSize: '12px',
                    fontWeight: '700',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    fontFamily: 'var(--ff)',
                  }}
                >
                  ← Wallet
                </button>
                <span style={{ fontSize: '13px', fontWeight: '700', color: 'var(--text2)' }}>
                  P2P Trading
                </span>
                <div style={{ width: '60px' }} />
              </div>
            )}
            <P2PPanel
              connected={effectiveConnected}
              walletTokenList={walletTokenList}
              onRefreshBalances={fetchBalances}
              effectivePublicKey={effectivePublicKey}
              effectiveSignTransaction={effectiveSignTransaction}
              effectiveSendTransaction={effectiveSendTransaction}
              isGuestMode={isGuestMode}
              activeTab={activeTab}
              onExitGuest={() => {
                setIsGuestMode(false);
                setGuestBypass(false);
              }}
            />
          </div>
        </div>

        {/* ── dApp Explorer Card ── */}
        <div className="app-card explorer-card" style={{ animation: 'fadeIn 0.2s ease-in-out' }}>
          <div className="card-body">
            <DAppExplorer
              ref={explorerRef}
              searchQuery={explorerSearchQuery}
              onSearchQueryChange={setExplorerSearchQuery}
              connection={connection}
              effectivePublicKey={effectivePublicKey}
              effectiveConnected={effectiveConnected}
              effectiveSignTransaction={effectiveSignTransaction}
              effectiveSendTransaction={effectiveSendTransaction}
              isInternal={internalWallet.isActive}
              solBalance={solBalance}
              isGuestMode={isGuestMode}
              onOpenConnect={() => setShowConnectModal(true)}
              onNavigateTab={(tab) => {
                if (tab === 'claim') {
                  setShowClaimModal(true);
                } else if (tab === 'swap') {
                  setShowSwapModal(true);
                } else {
                  setActiveTab(tab);
                }
              }}
            />
          </div>
        </div>

        {/* FiatPay Card (Mobile Only Tab) */}
        <div className="app-card fiatpay-card" style={{ animation: 'fadeIn 0.2s ease-in-out' }}>
          <div className="card-body" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '300px', textAlign: 'center', padding: '30px 24px' }}>
            <button
              onClick={() => setActiveTab('wallet')}
              style={{
                alignSelf: 'flex-start',
                background: 'rgba(255, 255, 255, 0.06)',
                border: '1px solid var(--border)',
                borderRadius: '10px',
                color: 'white',
                padding: '6px 12px',
                fontSize: '12px',
                fontWeight: '700',
                cursor: 'pointer',
                marginBottom: '16px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                fontFamily: 'var(--ff)',
              }}
            >
              ← Wallet
            </button>
            <img src={fiatpayLogo} alt="FiatPay" style={{ width: '64px', height: '64px', objectFit: 'contain', marginBottom: '16px' }} />
            <h2 className="card-title" style={{ fontSize: '1.25rem', fontWeight: 'bold', color: 'white', marginBottom: '6px' }}>FiatPay</h2>
            <p className="card-sub" style={{ fontSize: '11px', color: 'var(--text3)', maxWidth: '280px', lineHeight: '1.6', margin: 0 }}>
              FiatPay is your On-chain <b style={{ color: 'var(--lime)' }}>PayPal</b> coming soon.
            </p>
          </div>
        </div>

        {/* Single Send Card */}
        <div className="app-card send-card">
          <div className="card-body">
            {sendStep === 1 ? (
              /* ── STEP 1: Address / Domain & QR Scan ── */
              <>
                <div style={{ marginBottom: '14px' }}>
                  <button
                    onClick={() => setActiveTab(isGuestMode ? 'p2p' : 'wallet')}
                    style={{
                      background: 'rgba(255, 255, 255, 0.06)',
                      border: '1px solid var(--border)',
                      borderRadius: '10px',
                      color: 'white',
                      padding: '6px 12px',
                      fontSize: '12px',
                      fontWeight: '700',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      fontFamily: 'var(--ff)',
                    }}
                  >
                    {isGuestMode ? '← Offramp' : '← Wallet'}
                  </button>
                </div>

                <div className="title-row">
                  <div className="card-title">Send Crypto</div>
                </div>
                <p className="card-sub">Send tokens easily using .sol, .sns domains or Solana addresses.</p>

                <div className="field">
                  <div className="field-label">Send To</div>
                  <div className="input-wrap" style={{ position: 'relative' }}>
                    <span className="sol-icon">◎</span>
                    <input
                      value={recipient}
                      onChange={e => {
                        const val = e.target.value.trim();
                        if (/^(solana:|https?:\/\/)/i.test(val)) {
                          setRecipient(cleanSolanaRecipient(val));
                        } else {
                          setRecipient(val);
                        }
                      }}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && resolvedAddress && !resolving && !resolveError) {
                          setToken('');
                          setAmount('');
                          setSendStep(2);
                        }
                      }}
                      placeholder="example.sol, example.sns or address"
                      autoFocus
                    />
                    <button
                      type="button"
                      onClick={() => setShowQrScanner(true)}
                      title="Scan QR Code"
                      style={{
                        background: 'rgba(255, 255, 255, 0.08)',
                        border: '1px solid rgba(255, 255, 255, 0.12)',
                        borderRadius: '8px',
                        color: 'var(--lime)',
                        width: '32px',
                        height: '32px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                        flexShrink: 0,
                        padding: 0,
                        transition: 'all 0.2s ease',
                      }}
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="3" y="3" width="7" height="7"></rect>
                        <rect x="14" y="3" width="7" height="7"></rect>
                        <rect x="14" y="14" width="7" height="7"></rect>
                        <rect x="3" y="14" width="7" height="7"></rect>
                        <line x1="7" y1="7" x2="7.01" y2="7"></line>
                        <line x1="17" y1="17" x2="17.01" y2="7"></line>
                        <line x1="7" y1="17" x2="7.01" y2="7"></line>
                        <line x1="17" y1="17" x2="17.01" y2="7"></line>
                      </svg>
                    </button>
                  </div>

                  {resolving && <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 6 }}>Resolving domain…</div>}
                  {resolveError && <div style={{ fontSize: 11, color: '#f87171', marginTop: 6 }}>✕ {resolveError}</div>}
                  {resolvedAddress && (recipient.endsWith('.sol') || recipient.endsWith('.sns')) && (
                    <div style={{ fontSize: 11, color: 'var(--lime)', marginTop: 6 }}>
                      ✓ Resolved: {resolvedAddress.slice(0, 6)}…{resolvedAddress.slice(-6)}
                    </div>
                  )}
                  {resolvedAddress && !recipient.endsWith('.sol') && !recipient.endsWith('.sns') && (
                    <div style={{ fontSize: 11, color: 'var(--lime)', marginTop: 6 }}>
                      ✓ Valid Solana address
                    </div>
                  )}
                </div>

                <button
                  className="send-btn"
                  style={{ marginTop: '16px' }}
                  disabled={!resolvedAddress || resolving || !!resolveError}
                  onClick={() => {
                    if (resolvedAddress && !resolving && !resolveError) {
                      setToken('');
                      setAmount('');
                      setSendStep(2);
                    }
                  }}
                >
                  {resolving
                    ? 'Resolving domain…'
                    : !recipient
                    ? 'Enter recipient to continue'
                    : resolveError
                    ? 'Invalid recipient'
                    : 'Continue →'}
                </button>
              </>
            ) : (
              /* ── STEP 2: Token, Amount & Send (No address/domain display) ── */
              <>
                <div style={{ marginBottom: '14px' }}>
                  <button
                    onClick={() => {
                      setToken('');
                      setAmount('');
                      setSendStep(1);
                    }}
                    style={{
                      background: 'rgba(255, 255, 255, 0.06)',
                      border: '1px solid var(--border)',
                      borderRadius: '10px',
                      color: 'white',
                      padding: '6px 12px',
                      fontSize: '12px',
                      fontWeight: '700',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      fontFamily: 'var(--ff)',
                    }}
                  >
                    ← Back
                  </button>
                </div>

                <div className="title-row">
                  <div className="card-title">Send Crypto</div>
                </div>

                <div className="field">
                  <div className="field-label">Select Token</div>
                  <div className="token-row" onClick={() => { setTokenModalTarget('single'); setShowModal(true); }}>
                    {tokLive ? (
                      <>
                        <div className="tok-left">
                          <img
                            src={tokLive.logoURI || ''}
                            alt={tokLive.symbol}
                            className="tok-icon"
                            style={{width:32, height:32, borderRadius:'50%', display: tokLive.logoURI ? 'block' : 'none'}}
                            onError={(e) => { e.target.style.display='none'; e.target.nextElementSibling.style.display='flex'; }}
                          />
                          <div className="tok-icon" style={{background:tokLive.bg, color:tokLive.color, display: tokLive.logoURI ? 'none' : 'flex'}}>{tokLive.symbol.slice(0,4)}</div>
                          <div>
                            <span className="tok-sym">{tokLive.symbol}</span>
                            <span style={{fontSize:11,color:'var(--text3)',marginLeft:6}}>${tokLive.price < 0.01 ? tokLive.price.toFixed(6) : tokLive.price.toLocaleString()}</span>
                            {tokLive.balance != null && tokLive.balance > 0 && (
                              <div style={{fontSize:10, color:'var(--lime)', fontFamily:'var(--mono)', marginTop:2}}>
                                {tokLive.balance.toLocaleString(undefined, {maximumFractionDigits: 4})} {tokLive.symbol} 
                                {tokLive.price > 0 && ` ($${(tokLive.balance * tokLive.price).toFixed(2)})`}
                              </div>
                            )}
                          </div>
                        </div>
                        <div style={{display:'flex',alignItems:'center',gap:8}}>
                          <span className="tok-chevron">›</span>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="tok-left">
                          <div className="tok-icon" style={{background:'rgba(255,255,255,0.05)',color:'var(--text3)'}}>?</div>
                          <div>
                            <span className="tok-sym" style={{color:'var(--text2)'}}>Select Token</span>
                          </div>
                        </div>
                        <div style={{display:'flex',alignItems:'center',gap:8}}>
                          <span className="tok-chevron">›</span>
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {/* Display staleness warning when live rates exceed threshold */}
                {ratesAreStale && (
                  <div style={{fontSize:11,color:'#f87171',padding:'6px 10px',background:'rgba(248,113,113,0.12)',borderRadius:8,marginBottom:8,display:'flex',alignItems:'center',gap:6}}>
                    • Rate data may be stale — send button disabled until rates refresh.
                  </div>
                )}

                {tokLive && (
                  <div className="rate-badge" style={{marginBottom:'0.75rem'}}>
                    <span className="rate-dot" />
                    1 {tokLive.symbol} = <strong>${tokLive.price < 0.0001 ? tokLive.price.toFixed(8) : tokLive.price < 1 ? tokLive.price.toFixed(4) : tokLive.price.toLocaleString()}</strong> USD
                    <span className="rate-sep">·</span>
                    1 USD = <strong>{fmtRate(currRate)}</strong> {currency}
                    {liveRates.updatedAt && !ratesAreStale && <span style={{color:'var(--text3)',fontSize:10}}> · live</span>}
                    {ratesAreStale && <span style={{color:'#f87171',fontSize:10}}> · stale</span>}
                  </div>
                )}

                <div className="field">
                  <div className="field-label">Amount</div>
                  <AmountInput amount={amount} setAmount={setAmount} inputMode={inputMode} setInputMode={setInputMode}
                    currency={currency} setCurrency={setCurrency} tok={tokLive} currRate={currRate} />
                </div>
                {walletError && <div style={{fontSize:12, color:'#f87171', marginBottom:12, padding:'8px 12px', background:'rgba(248,113,113,0.1)', borderRadius:8}}>{walletError}</div>}

                <button className="send-btn"
                  disabled={!effectiveConnected || !tokLive || !recipient || !num || !resolvedAddress || sending || ratesAreStale}
                  onClick={handleSend}>
                  {sending ? 'Sending…'
                    : !effectiveConnected ? 'Connect wallet to send'
                    : !tokLive ? 'Select a token to continue'
                    : ratesAreStale ? 'Waiting for fresh rates…'
                    : !resolvedAddress ? 'Enter a valid recipient'
                    : !amount || num <= 0 ? 'Enter an amount'
                    : `Send ${dispTok} ${tokLive.symbol}`}
                </button>
              </>
            )}
          </div>
        </div>

        {/* QR Code Scanner Overlay Modal */}
        {showQrScanner && (
          <div
            onClick={stopQrScanner}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 9999,
              background: 'rgba(0, 0, 0, 0.88)',
              backdropFilter: 'blur(8px)',
              WebkitBackdropFilter: 'blur(8px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '16px',
            }}
          >
            <div
              onClick={e => e.stopPropagation()}
              style={{
                maxWidth: '380px',
                width: '100%',
                background: '#111913',
                border: '1px solid rgba(255, 255, 255, 0.12)',
                borderRadius: '20px',
                padding: '24px 20px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                boxShadow: '0 24px 60px rgba(0,0,0,0.7)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', marginBottom: '10px' }}>
                <h3 style={{ fontSize: '16px', color: 'white', fontWeight: '700', margin: 0 }}>
                  Scan Solana Address
                </h3>
                <button
                  type="button"
                  onClick={stopQrScanner}
                  style={{
                    background: 'rgba(255, 255, 255, 0.08)',
                    border: 'none',
                    borderRadius: '50%',
                    color: 'var(--text3)',
                    width: '30px',
                    height: '30px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    fontSize: '14px',
                  }}
                >
                  ✕
                </button>
              </div>

              <p style={{ fontSize: '12px', color: 'var(--text3)', marginBottom: '18px', textAlign: 'center', lineHeight: '1.4' }}>
                Center the QR code in the viewfinder to autofill the recipient address.
              </p>

              <div style={{
                position: 'relative',
                width: '100%',
                maxWidth: '290px',
                aspectRatio: '1 / 1',
                background: '#000',
                borderRadius: '16px',
                overflow: 'hidden',
                border: '2px solid rgba(163,230,53,0.3)',
                boxShadow: '0 8px 32px rgba(0,0,0,0.5)',
              }}>
                <video
                  ref={qrVideoRef}
                  autoPlay
                  playsInline
                  muted
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
                <canvas ref={qrCanvasRef} style={{ display: 'none' }} />
                
                {/* Viewfinder reticle & animated scanning beam */}
                <div style={{ position: 'absolute', inset: '28px', border: '2px dashed var(--lime)', opacity: 0.85, pointerEvents: 'none', borderRadius: '12px' }}>
                  <div style={{ position: 'absolute', left: 0, right: 0, height: '2px', background: 'var(--lime)', boxShadow: '0 0 12px var(--lime)', animation: 'sendQrScanBeam 2s linear infinite' }} />
                </div>
              </div>

              <button
                type="button"
                className="send-btn"
                onClick={stopQrScanner}
                style={{ marginTop: '1.25rem', background: 'rgba(255, 255, 255, 0.08)', color: 'white' }}
              >
                Cancel
              </button>

              <style>{`@keyframes sendQrScanBeam { 0% { top:0% } 50% { top:100% } 100% { top:0% } }`}</style>
            </div>
          </div>
        )}

        {/* Bulk Send Card */}
        <div className="app-card bulk-send-card">
          <div className="card-body">
              <div style={{ marginBottom: '14px' }}>
                <button
                  onClick={() => setActiveTab(isGuestMode ? 'p2p' : 'wallet')}
                  style={{
                    background: 'rgba(255, 255, 255, 0.06)',
                    border: '1px solid var(--border)',
                    borderRadius: '10px',
                    color: 'white',
                    padding: '6px 12px',
                    fontSize: '12px',
                    fontWeight: '700',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    fontFamily: 'var(--ff)',
                  }}
                >
                  {isGuestMode ? '← Offramp' : '← Wallet'}
                </button>
              </div>


            <div className="title-row">
              <div className="card-title">Bulk Send</div>
            </div>
            <p className="card-sub">Send to up to 1,000 wallets, .sol or .sns domains at once.</p>

            <div className="field">
              <div className="field-label">Select Token</div>
              <div className="token-row" onClick={() => { setTokenModalTarget('bulk'); setShowModal(true); }}>
                {bulkTokLive ? (
                  <>
                    <div className="tok-left">
                      <img
                        src={bulkTokLive.logoURI || ''}
                        alt={bulkTokLive.symbol}
                        className="tok-icon"
                        style={{width:32, height:32, borderRadius:'50%', display: bulkTokLive.logoURI ? 'block' : 'none'}}
                        onError={(e) => { e.target.style.display='none'; e.target.nextElementSibling.style.display='flex'; }}
                      />
                      <div className="tok-icon" style={{background:bulkTokLive.bg, color:bulkTokLive.color, display: bulkTokLive.logoURI ? 'none' : 'flex'}}>{bulkTokLive.symbol.slice(0,4)}</div>
                      <div>
                        <span className="tok-sym">{bulkTokLive.symbol}</span>
                        <span style={{fontSize:11,color:'var(--text3)',marginLeft:6}}>${bulkTokLive.price < 0.01 ? bulkTokLive.price.toFixed(6) : bulkTokLive.price.toLocaleString()}</span>
                        {bulkTokLive.balance != null && bulkTokLive.balance > 0 && (
                          <div style={{fontSize:10, color:'var(--lime)', fontFamily:'var(--mono)', marginTop:2}}>
                            {bulkTokLive.balance.toLocaleString(undefined, {maximumFractionDigits: 4})} {bulkTokLive.symbol} 
                            {bulkTokLive.price > 0 && ` ($${(bulkTokLive.balance * bulkTokLive.price).toFixed(2)})`}
                          </div>
                        )}
                      </div>
                    </div>
                    <div style={{display:'flex',alignItems:'center',gap:8}}>
                      <span className="tok-chevron">›</span>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="tok-left">
                      <div className="tok-icon" style={{background:'rgba(255,255,255,0.05)',color:'var(--text3)'}}>?</div>
                      <div>
                        <span className="tok-sym" style={{color:'var(--text2)'}}>Select Token</span>
                      </div>
                    </div>
                    <div style={{display:'flex',alignItems:'center',gap:8}}>
                      <span className="tok-chevron">›</span>
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Display staleness warning when live rates exceed threshold */}
            {ratesAreStale && (
              <div style={{fontSize:11,color:'#f87171',padding:'6px 10px',background:'rgba(248,113,113,0.12)',borderRadius:8,marginBottom:8,display:'flex',alignItems:'center',gap:6}}>
                • Rate data may be stale — bulk send disabled until rates refresh.
              </div>
            )}

            {bulkTokLive && (
              <div className="rate-badge" style={{marginBottom:'0.75rem'}}>
                <span className="rate-dot" />
                1 {bulkTokLive.symbol} = <strong>${bulkTokLive.price < 0.0001 ? bulkTokLive.price.toFixed(8) : bulkTokLive.price < 1 ? bulkTokLive.price.toFixed(4) : bulkTokLive.price.toLocaleString()}</strong> USD
                <span className="rate-sep">·</span>
                1 USD = <strong>{fmtRate(currRate)}</strong> {currency}
                {liveRates.updatedAt && !ratesAreStale && <span style={{color:'var(--text3)',fontSize:10}}> · live</span>}
                {ratesAreStale && <span style={{color:'#f87171',fontSize:10}}> · stale</span>}
              </div>
            )}

            <BulkSendPanel tok={bulkTokLive} connected={effectiveConnected} getLiveRate={getLiveCurrRate}
              connection={connection} publicKey={effectivePublicKey}
              sendTransaction={effectiveSendTransaction} signAllTransactions={effectiveSignAllTransactions} />
          </div>
        </div>

        {/* ── Transaction History (Activity) Card ── */}
        <div className="app-card history-card" style={{ animation: 'fadeIn 0.2s ease-in-out' }}>
          <div className="card-body">
            <HistoryPanel
              connection={connection}
              effectivePublicKey={effectivePublicKey}
              onBack={() => setActiveTab(isGuestMode ? 'p2p' : 'wallet')}
              currency={currency?.code || currency || 'USD'}
              currRate={currRate}
            />
          </div>
        </div>

        <SwapWidget
          walletTokenList={walletTokenList}
          onSwapSuccess={fetchBalances}
          currency={currency}
          setCurrency={setCurrency}
          currRate={currRate}
          effectivePublicKey={effectivePublicKey}
          effectiveConnected={effectiveConnected}
          effectiveSendTransaction={effectiveSendTransaction}
          isOpen={showSwapModal}
          onOpen={() => setShowSwapModal(true)}
          onClose={() => setShowSwapModal(false)}
        />
      </div>

      {/* Footer — Compliance */}
      <footer style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '12px',
        padding: '1.5rem 1rem 6.5rem',
        borderTop: '1px solid var(--border)',
      }}>
        {/* Compliance Row */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '11px', color: 'var(--text3)' }}>
          <span style={{ fontWeight: '500' }}>Compliance:</span>
          <a href="/terms-of-use" style={{ color: 'var(--text2)', textDecoration: 'none', transition: 'color 0.2s' }}
             onMouseEnter={e=>e.currentTarget.style.color='var(--text)'}
             onMouseLeave={e=>e.currentTarget.style.color='var(--text2)'}>
            Terms of Use
          </a>
          <span>•</span>
          <a href="/privacy-policy" style={{ color: 'var(--text2)', textDecoration: 'none', transition: 'color 0.2s' }}
             onMouseEnter={e=>e.currentTarget.style.color='var(--text)'}
             onMouseLeave={e=>e.currentTarget.style.color='var(--text2)'}>
            Privacy Policy
          </a>
        </div>
      </footer>

      {/* ── Fixed Bottom Navigation Bar (Home & Explorer) ── */}
      <div className="bottom-nav" role="navigation" aria-label="Bottom Navigation">
        {/* 1. Home Button — Always returns user to Home */}
        <button
          className={`bnav-item ${activeTab !== 'explorer' ? 'active' : ''}`}
          onClick={() => setActiveTab(isGuestMode ? 'p2p' : 'wallet')}
          aria-label="Home"
          title="Return to Home"
        >
          <svg className="bnav-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            <polyline points="9 22 9 12 15 12 15 22" />
          </svg>
          <span className="bnav-label">Home</span>
        </button>

        {/* 2. Explorer Button — Opens and stays on Explorer */}
        <button
          className={`bnav-item ${activeTab === 'explorer' ? 'active' : ''}`}
          onClick={() => setActiveTab('explorer')}
          aria-label="Explorer"
          title="dApp Explorer"
        >
          <svg className="bnav-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
          </svg>
          <span className="bnav-label">Explorer</span>
        </button>
      </div>


      {showModal && (
        <TokenModal
          filteredTokens={selectableTokens}
          connected={effectiveConnected}
          walletLoading={walletLoading}
          solBalance={solBalance}
          onSelect={sym => {
            if (tokenModalTarget === 'bulk') {
              setBulkToken(sym);
            } else {
              setToken(sym);
            }
            setShowModal(false);
          }}
          onClose={() => setShowModal(false)}
          onRefresh={fetchBalances}
        />
      )}
      {toast && (
        <Toast
          type={toast.type}
          title={toast.title}
          message={toast.message}
          link={toast.link}
          onClose={() => setToast(null)}
          duration={5000}
        />
      )}

      {/* ── Connect Wallet Options Modal ── */}
      {showConnectModal && (
        <div
          style={{
            position: 'fixed', inset: 0, zIndex: 1045,
            background: 'rgba(5, 11, 20, 0.78)', backdropFilter: 'blur(12px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px'
          }}
          onClick={() => setShowConnectModal(false)}
        >
          <div
            style={{
              position: 'relative',
              background: 'var(--card, #111e38)',
              border: '1px solid var(--border2, rgba(255,255,255,0.16))',
              borderRadius: '24px',
              padding: '32px 24px',
              maxWidth: '400px',
              width: '100%',
              boxShadow: '0 20px 50px rgba(0, 0, 0, 0.6), 0 0 30px rgba(34, 211, 238, 0.08)',
              fontFamily: 'var(--ff, sans-serif)',
              textAlign: 'center',
            }}
            onClick={e => e.stopPropagation()}
          >
            <button
              onClick={() => setShowConnectModal(false)}
              style={{
                position: 'absolute', top: '18px', right: '18px',
                background: 'rgba(255,255,255,0.06)', border: '1px solid var(--border)',
                borderRadius: '50%', width: '32px', height: '32px',
                color: 'var(--text2)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: '14px', lineHeight: 1
              }}
              title="Close"
            >
              ✕
            </button>

            <img src={logoImg} alt="Fiatwallet" style={{ width: '48px', height: '48px', objectFit: 'contain', marginBottom: '12px' }} />
            <h3 style={{ fontSize: '20px', fontWeight: '800', color: 'white', marginBottom: '6px' }}>
              Connect Wallet
            </h3>
            <p style={{ fontSize: '13px', color: 'var(--text2)', marginBottom: '22px', lineHeight: '1.4' }}>
              Select how you want to connect to Fiatwallet
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {/* Option 1: Browser / Mobile Wallet */}
              <button
                onClick={() => {
                  setShowConnectModal(false);
                  setVisible(true);
                }}
                style={{
                  width: '100%', padding: '14px 16px',
                  background: 'rgba(10, 22, 40, 0.7)',
                  border: '1px solid var(--border2)',
                  borderRadius: '14px',
                  color: 'var(--text)',
                  fontSize: '14px', fontWeight: '700',
                  cursor: 'pointer',
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  transition: 'all 0.2s',
                  fontFamily: 'var(--ff)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ fontSize: '18px', color: 'var(--cyan)' }}>•</span>
                  <div style={{ textAlign: 'left' }}>
                    <div>Solana Wallet</div>
                    <div style={{ fontSize: '11px', color: 'var(--text3)', fontWeight: '400' }}>Phantom, Solflare, Mobile</div>
                  </div>
                </div>
                <span style={{ color: 'var(--text3)' }}>→</span>
              </button>

              {/* Option 2: Create Self-Custodial Wallet */}
              <button
                onClick={() => {
                  setShowConnectModal(false);
                  setShowOnboardModal('create');
                }}
                style={{
                  width: '100%', padding: '14px 16px',
                  background: 'linear-gradient(135deg, rgba(163,230,53,0.15), rgba(163,230,53,0.05))',
                  border: '1px solid rgba(163,230,53,0.35)',
                  borderRadius: '14px',
                  color: 'var(--lime)',
                  fontSize: '14px', fontWeight: '700',
                  cursor: 'pointer',
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  transition: 'all 0.2s',
                  fontFamily: 'var(--ff)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ fontSize: '18px', color: 'var(--lime)', fontWeight: '900' }}>+</span>
                  <div style={{ textAlign: 'left' }}>
                    <div>Create Local Wallet</div>
                    <div style={{ fontSize: '11px', color: 'rgba(163,230,53,0.7)', fontWeight: '400' }}>12 words · PIN encrypted · Client-side</div>
                  </div>
                </div>
                <span style={{ color: 'var(--lime)' }}>→</span>
              </button>

              {/* Option 3: Import Local Wallet */}
              <button
                onClick={() => {
                  setShowConnectModal(false);
                  setShowOnboardModal('import');
                }}
                style={{
                  width: '100%', padding: '14px 16px',
                  background: 'rgba(10, 22, 40, 0.7)',
                  border: '1px solid var(--border)',
                  borderRadius: '14px',
                  color: 'var(--text)',
                  fontSize: '14px', fontWeight: '700',
                  cursor: 'pointer',
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  transition: 'all 0.2s',
                  fontFamily: 'var(--ff)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ fontSize: '18px', color: 'var(--text2)' }}>↓</span>
                  <div style={{ textAlign: 'left' }}>
                    <div>Import Local Wallet</div>
                    <div style={{ fontSize: '11px', color: 'var(--text3)', fontWeight: '400' }}>Seed phrase or private key</div>
                  </div>
                </div>
                <span style={{ color: 'var(--text3)' }}>→</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── APK Install Prompt Modal (Shown when FiatWallet selected on web without APK) ── */}
      {showApkInstallModal && (
        <div
          style={{
            position: 'fixed', inset: 0, zIndex: 1047,
            background: 'rgba(5, 11, 20, 0.85)', backdropFilter: 'blur(12px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px'
          }}
          onClick={() => setShowApkInstallModal(false)}
        >
          <div
            style={{
              position: 'relative',
              background: 'var(--card, #111e38)',
              border: '1px solid var(--border2, rgba(255,255,255,0.16))',
              borderRadius: '24px',
              padding: '32px 24px',
              maxWidth: '380px',
              width: '100%',
              boxShadow: '0 20px 50px rgba(0, 0, 0, 0.6), 0 0 30px rgba(163, 230, 53, 0.1)',
              fontFamily: 'var(--ff, sans-serif)',
              textAlign: 'center',
            }}
            onClick={e => e.stopPropagation()}
          >
            <button
              onClick={() => setShowApkInstallModal(false)}
              style={{
                position: 'absolute', top: '16px', right: '16px',
                background: 'rgba(255,255,255,0.06)', border: '1px solid var(--border)',
                borderRadius: '50%', width: '32px', height: '32px',
                color: 'var(--text2)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: '14px', lineHeight: 1
              }}
              title="Close"
            >
              ✕
            </button>

            <img src={logoImg} alt="FiatWallet" style={{ width: '56px', height: '56px', objectFit: 'contain', marginBottom: '14px' }} />
            <h3 style={{ fontSize: '20px', fontWeight: '800', color: 'white', marginBottom: '8px' }}>
              FiatWallet App
            </h3>
            <p style={{ fontSize: '13px', color: 'var(--text2)', marginBottom: '22px', lineHeight: '1.5' }}>
              FiatWallet native app was not detected on this device. Install the APK for self-custodial seed vault integration, or continue on web.
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <button
                onClick={() => {
                  setShowApkInstallModal(false);
                  handleDownloadApk();
                }}
                style={{
                  width: '100%', padding: '14px 16px',
                  background: 'linear-gradient(135deg, #a3e635, #84cc16)',
                  border: 'none', borderRadius: '14px',
                  color: '#0a1628', fontSize: '14px', fontWeight: '800',
                  cursor: 'pointer', fontFamily: 'var(--ff)',
                  boxShadow: '0 4px 14px rgba(163, 230, 53, 0.35)',
                }}
              >
                Download FiatWallet APK
              </button>

              <button
                onClick={() => {
                  setShowApkInstallModal(false);
                  setShowOnboardModal('create');
                }}
                style={{
                  width: '100%', padding: '12px 16px',
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid var(--border)', borderRadius: '14px',
                  color: 'var(--text)', fontSize: '13px', fontWeight: '600',
                  cursor: 'pointer', fontFamily: 'var(--ff)',
                }}
              >
                Continue on Web
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Onboard Modal Overlay ── */}
      {showOnboardModal && (
        <div
          style={{
            position: 'fixed', inset: 0, zIndex: 1046,
            background: 'rgba(5, 11, 20, 0.85)', backdropFilter: 'blur(12px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px',
            overflowY: 'auto'
          }}
          onClick={() => setShowOnboardModal(null)}
        >
          <div onClick={e => e.stopPropagation()} style={{ width: '100%', maxWidth: '420px', margin: 'auto' }}>
            <WalletOnboard
              initialScreen={showOnboardModal === 'import' ? 'import-choose' : (showOnboardModal === 'create' ? 'create-edu' : (showOnboardModal === 'guest' ? 'guest' : 'onboard'))}
              onClose={() => setShowOnboardModal(null)}
              onWalletReady={(walletData) => {
                internalWallet.activate(walletData);
                recordWalletRegistration(walletData?.publicKey, walletData?.source);
                setShowOnboardModal(null);
                setGuestBypass(false);
                setIsGuestMode(false);
                setActiveTab('wallet');
                // Also complete the adapter connection so wallet.connected is true for dApps
                if (wallet?.adapter?._completeConnect) {
                  wallet.adapter._completeConnect(walletData.publicKey);
                }
              }}
              onConnectExternal={() => {
                setShowOnboardModal(null);
                setVisible(true);
              }}
              onContinueGuest={(guestData) => {
                const guestWallet = guestData?.guestWallet || localStorage.getItem('paj_manual_wallet');
                const token = guestData?.token || localStorage.getItem('paj_manual_sessionToken');
                const expiry = localStorage.getItem('paj_manual_sessionExpiry');
                if (guestWallet && ((token && (!expiry || Date.now() < Number(expiry))) || guestData?.guestWallet)) {
                  setShowOnboardModal(null);
                  setIsGuestMode(true);
                  setGuestBypass(true);
                  setActiveTab('p2p');
                }
              }}
            />
          </div>
        </div>
      )}

      {/* ── Volume Leaderboard & Points Modal ── */}
      {showLeaderboardModal && (
        <LeaderboardModal
          isOpen={showLeaderboardModal}
          onClose={() => setShowLeaderboardModal(false)}
          walletAddress={effectivePublicKey ? effectivePublicKey.toBase58() : ((typeof localStorage !== 'undefined' ? localStorage.getItem('paj_manual_wallet') : '') || '')}
          onOpenReferralLeaderboard={() => {
            setShowLeaderboardModal(false);
            setShowReferralLeaderboardModal(true);
          }}
        />
      )}

      {/* ── Standalone Referral Leaderboard Modal ── */}
      {showReferralLeaderboardModal && (
        <ReferralLeaderboardModal
          isOpen={showReferralLeaderboardModal}
          onClose={() => setShowReferralLeaderboardModal(false)}
          walletAddress={effectivePublicKey ? effectivePublicKey.toBase58() : ((typeof localStorage !== 'undefined' ? localStorage.getItem('paj_manual_wallet') : '') || '')}
        />
      )}

      {/* ── Slide-Out Wallet Menu Drawer ── */}
      <WalletMenuDrawer
        isOpen={showMenuDrawer}
        onClose={() => setShowMenuDrawer(false)}
        walletAddress={effectivePublicKey ? effectivePublicKey.toBase58() : (localStorage.getItem('paj_manual_wallet') || '')}
        isInternal={internalWallet.isActive}
        onOpenHistory={() => setActiveTab('history')}
        onOpenLeaderboard={() => setShowLeaderboardModal(true)}
        onOpenReferralLeaderboard={() => setShowReferralLeaderboardModal(true)}
        onOpenBankDetails={() => setShowBankDetailsModal(true)}
        onOpenSecurity={() => setShowSecurityModal(true)}
        onOpenTerms={() => setShowTermsModal(true)}
        currency={currency}
        onChangeCurrency={setCurrency}
        onLock={handleDisconnect}
        onLogout={handlePromptLogout}
      />

      {/* ── Receive Assets QR Modal ── */}
      {showReceiveModal && effectivePublicKey && (
        <ReceiveModal
          address={effectivePublicKey.toBase58()}
          onClose={() => setShowReceiveModal(false)}
        />
      )}

      {/* ── Fiat Tag & Bank Details Modal ── */}
      {showBankDetailsModal && (
        <BankDetailsModal
          walletAddress={effectivePublicKey ? effectivePublicKey.toBase58() : (localStorage.getItem('paj_manual_wallet') || '')}
          isGuest={!effectivePublicKey}
          onClose={() => setShowBankDetailsModal(false)}
        />
      )}

      {/* ── Wallet Security & PIN Modal ── */}
      {showSecurityModal && (
        <SecurityModal
          walletAddress={effectivePublicKey?.toBase58()}
          isInternal={internalWallet.isActive}
          onClose={() => setShowSecurityModal(false)}
          onLock={handleDisconnect}
          onLogout={handlePromptLogout}
        />
      )}

      {/* ── Terms of Service & Privacy Policy Modal ── */}
      {showTermsModal && (
        <TermsPrivacyModal onClose={() => setShowTermsModal(false)} />
      )}

      {/* ── Logout & Reset Confirmation Modal with Seed Phrase Backup Warning ── */}
      <LogoutConfirmModal
        isOpen={showLogoutModal}
        onClose={() => setShowLogoutModal(false)}
        onConfirmLogout={() => {
          setShowLogoutModal(false);
          handleLogoutReset();
        }}
        onOpenBackup={() => {
          setShowLogoutModal(false);
          setShowSecurityModal(true);
        }}
      />

      {/* ── Native Self-Custodial Wallet Approval Modal (Imported Wallets) ── */}
      <NativeWalletApprovalModal
        isOpen={Boolean(walletApprovalRequest)}
        request={walletApprovalRequest}
        walletAddress={effectivePublicKey ? effectivePublicKey.toBase58() : ''}
        solBalance={solBalance}
        onApprove={() => {
          if (walletApprovalRequest?.resolve) {
            walletApprovalRequest.resolve(walletApprovalRequest.transaction);
          }
        }}
        onReject={() => {
          if (walletApprovalRequest?.reject) {
            walletApprovalRequest.reject(new Error('User rejected the transaction.'));
          }
        }}
      />

      {/* Floating Support Chat */}
      <SupportChat />

      {/* Injected Web3 dApp Approval Modal (Connect & Sign Requests) */}
      <DAppApprovalModal
        effectivePublicKey={effectivePublicKey}
        solBalance={solBalance}
        effectiveSignTransaction={effectiveSignTransaction}
        effectiveSendTransaction={effectiveSendTransaction}
        connection={connection}
      />
    </div>
  );
}
