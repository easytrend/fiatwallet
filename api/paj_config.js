/**
 * api/paj_config.js — Vercel Serverless Function
 *
 * Provides configured PajCash API credentials and Relayer public key to client applications
 * (including mobile APK) so users do not need individual email verification and the mobile
 * app can route onramp/offramp through the serverless relayer.
 */

import { Keypair } from '@solana/web3.js';
import crypto from 'crypto';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const ALPHABET_MAP = {};
for (let i = 0; i < ALPHABET.length; i++) {
  ALPHABET_MAP[ALPHABET.charAt(i)] = i;
}

function decodeBase58(string) {
  if (string.length === 0) return new Uint8Array(0);
  const bytes = [0];
  for (let i = 0; i < string.length; i++) {
    const c = string.charAt(i);
    if (!(c in ALPHABET_MAP)) throw new Error('Non-base58 character');
    let carry = ALPHABET_MAP[c];
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (let k = 0; string.charAt(k) === '1' && k < string.length - 1; k++) {
    bytes.push(0);
  }
  return new Uint8Array(bytes.reverse());
}

function loadKeypair(secretEnv) {
  if (!secretEnv) throw new Error('RELAYER_SECRET_KEY env var is empty');
  let clean = secretEnv.trim();
  if (clean.startsWith('"') && clean.endsWith('"')) clean = clean.slice(1, -1);
  if (clean.startsWith("'") && clean.endsWith("'")) clean = clean.slice(1, -1);

  if (clean.startsWith('[')) {
    try {
      const arr = JSON.parse(clean);
      return Keypair.fromSecretKey(new Uint8Array(arr));
    } catch (e) {
      throw new Error(`Invalid JSON array format in RELAYER_SECRET_KEY: ${e.message}`);
    }
  }

  try {
    const bytes = decodeBase58(clean);
    return Keypair.fromSecretKey(bytes);
  } catch (e) {
    throw new Error('RELAYER_SECRET_KEY is neither a valid JSON array nor a valid Base58 string');
  }
}

async function handleAirbills(req, res) {
  const secretKey = process.env.AIRBILLS_API_KEY;
  if (!secretKey) {
    return res.status(500).json({ status: '99', message: 'AIRBILLS_API_KEY is not configured on the server' });
  }
  const baseUrl = (process.env.AIRBILLS_BASE_URL || 'https://api.airbills.org/api/vendor/gateway').replace(/\/+$/, '');
  const { action, type, phone, meterNo, electId, productCode, payWith, data, id, signature, meta, userAddress, category, errorMessage } = req.body || {};
  const sbUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
  const sbKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  const logUtility = async (methodSb, pathSb, payload) => {
    if (!sbUrl || !sbKey) return;
    const send = (bodyObj) => fetch(`${sbUrl}/rest/v1/${pathSb}`, {
      method: methodSb,
      headers: {
        'Content-Type': 'application/json',
        apikey: sbKey,
        Authorization: `Bearer ${sbKey}`,
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(bodyObj),
    });
    try {
      const r = await send(payload);
      if (!r.ok && methodSb === 'PATCH' && ('receipt_data' in payload || 'error_message' in payload)) {
        const { receipt_data, error_message, ...basic } = payload;
        await send(basic);
      }
    } catch (_) {}
  };
  const headers = { 'Content-Type': 'application/json', secretkey: secretKey };
  try {
    let url = '';
    let method = 'GET';
    let body;
    switch (action) {
      case 'network-checker':
        if (!phone) return res.status(400).json({ status: '99', message: 'phone is required' });
        url = `${baseUrl}/network-checker?${new URLSearchParams({ phone })}`;
        break;
      case 'list':
        if (!['internet', 'bet', 'cable', 'elect', 'transport'].includes(type)) {
          return res.status(400).json({ status: '99', message: 'Invalid list type' });
        }
        url = `${baseUrl}/list/${type}`;
        break;
      case 'validate-elect':
        if (!meterNo || !electId) return res.status(400).json({ status: '99', message: 'meterNo and electId are required' });
        url = `${baseUrl}/validate/elect`;
        method = 'POST';
        body = JSON.stringify({ meterNo, electId });
        break;
      case 'transact':
        if (!productCode || !data) return res.status(400).json({ status: '99', message: 'productCode and data are required' });
        url = `${baseUrl}/transact`;
        method = 'POST';
        body = JSON.stringify({ productCode: String(productCode), payWith: payWith || 'default', data });
        break;
      case 'history': {
        if (!userAddress || !category) {
          return res.status(200).json({ status: '00', data: [] });
        }
        if (!sbUrl || !sbKey) {
          return res.status(200).json({ status: '00', data: [] });
        }
        const histRes = await fetch(
          `${sbUrl}/rest/v1/utility?user_address=eq.${encodeURIComponent(userAddress)}&category=eq.${encodeURIComponent(category)}&order=created_at.desc&limit=10`,
          { headers: { apikey: sbKey, Authorization: `Bearer ${sbKey}` } }
        );
        const rows = histRes.ok ? await histRes.json() : [];
        return res.status(200).json({ status: '00', data: Array.isArray(rows) ? rows : [] });
      }
      case 'mark-failed': {
        if (id) {
          await logUtility('PATCH', `utility?airbills_id=eq.${encodeURIComponent(String(id))}`, {
            signature: signature || null,
            status: 'failed',
            error_message: errorMessage || 'Transaction failed or cancelled',
            updated_at: new Date().toISOString(),
          });
        }
        return res.status(200).json({ status: '00', message: 'Marked failed' });
      }
      case 'process':
        if (!productCode || !id) return res.status(400).json({ status: '99', message: 'productCode and id are required' });
        url = `${baseUrl}/transact/process`;
        method = 'POST';
        body = JSON.stringify({ productCode: String(productCode), id });
        break;
      default:
        return res.status(400).json({ status: '99', message: 'Invalid action' });
    }
    const upstream = await fetch(url, { method, headers, body });
    const json = await upstream.json().catch(() => ({ status: '99', message: `Upstream returned ${upstream.status}` }));
    if (upstream.ok && json?.status === '00') {
      if (action === 'transact' && json.data?.id) {
        const cryptoAmt = Number(json.data.amountInToken || 0) || null;
        await logUtility('POST', 'utility', {
          airbills_id: String(json.data.id),
          user_address: data?.pubKey || '',
          product_code: String(productCode),
          category: meta?.category || String(productCode),
          provider: meta?.provider || null,
          recipient: meta?.recipient || data?.phoneNumber || data?.meterNo || data?.customerId || null,
          token_symbol: json.data.token || data?.token || 'USDC',
          crypto_amount: cryptoAmt,
          fiat_currency: 'NGN',
          fiat_amount: Number(data?.amount || 0),
          usd_value: cryptoAmt,
          status: 'pending',
        });
      } else if (action === 'process' && id) {
        await logUtility('PATCH', `utility?airbills_id=eq.${encodeURIComponent(String(id))}`, {
          signature: signature || null,
          status: 'completed',
          receipt_data: json.data || null,
          updated_at: new Date().toISOString(),
        });
      }
    } else if (action === 'process' && id) {
      await logUtility('PATCH', `utility?airbills_id=eq.${encodeURIComponent(String(id))}`, {
        signature: signature || null,
        status: 'failed',
        error_message: json?.message || `Upstream ${upstream.status}`,
        updated_at: new Date().toISOString(),
      });
    }
    return res.status(upstream.ok ? 200 : upstream.status).json(json);
  } catch (err) {
    return res.status(500).json({ status: '99', message: err.message || 'Airbills proxy error' });
  }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  if (req.method === 'POST' && req.body?.logP2P) {
    const sbUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
    const sbKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    const { orderId, payload } = req.body || {};
    if (!sbUrl || !sbKey || !orderId || !payload) return res.status(200).json({ ok: false });
    try {
      const check = await fetch(`${sbUrl}/rest/v1/p2p_transactions?order_id=eq.${encodeURIComponent(String(orderId))}&select=id`, {
        headers: { apikey: sbKey, Authorization: `Bearer ${sbKey}` },
      });
      const rows = check.ok ? await check.json() : [];
      const method = Array.isArray(rows) && rows.length > 0 ? 'PATCH' : 'POST';
      const url = method === 'PATCH'
        ? `${sbUrl}/rest/v1/p2p_transactions?order_id=eq.${encodeURIComponent(String(orderId))}`
        : `${sbUrl}/rest/v1/p2p_transactions`;
      await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          apikey: sbKey,
          Authorization: `Bearer ${sbKey}`,
          Prefer: 'return=minimal',
        },
        body: JSON.stringify(payload),
      });
      return res.status(200).json({ ok: true });
    } catch (_) {
      return res.status(200).json({ ok: false });
    }
  }
  if (req.method === 'POST' && (req.query?.partner_offramp === '1' || req.headers['x-api-key'])) {
    const apiKey = req.headers['x-api-key'];
    if (!apiKey) return res.status(401).json({ ok: false, message: 'Missing x-api-key header' });
    const sbUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
    const sbKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    if (!sbUrl || !sbKey) return res.status(500).json({ ok: false, message: 'Server not configured' });
    const sbHeaders = { 'Content-Type': 'application/json', apikey: sbKey, Authorization: `Bearer ${sbKey}` };
    try {
      const keyHash = crypto.createHash('sha256').update(String(apiKey)).digest('hex');
      const kRes = await fetch(`${sbUrl}/rest/v1/partner_api_keys?key_hash=eq.${keyHash}&is_active=eq.true&select=id,partner_id`, { headers: sbHeaders });
      const kRows = kRes.ok ? await kRes.json() : [];
      const keyRow = Array.isArray(kRows) ? kRows[0] : null;
      if (!keyRow) return res.status(401).json({ ok: false, message: 'Invalid or revoked API key' });

      const pRes = await fetch(`${sbUrl}/rest/v1/partners?id=eq.${keyRow.partner_id}&status=eq.active&select=id,name,fee_bps,webhook_url`, { headers: sbHeaders });
      const pRows = pRes.ok ? await pRes.json() : [];
      const partnerRow = Array.isArray(pRows) ? pRows[0] : null;
      if (!partnerRow) return res.status(403).json({ ok: false, message: 'Partner account inactive' });

      const { token = 'USDC', amount, bank_code, account_number, account_name, reference } = req.body || {};
      if (!amount || !bank_code || !account_number || !account_name) {
        return res.status(400).json({ ok: false, message: 'amount, bank_code, account_number, and account_name are required' });
      }

      const orderId = `fw_prt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const relayerPubKey = process.env.RELAYER_PUBLIC_KEY || 'D2CKUBrTWD11yspNzv596NUhGNq3eTMhHukmwo8JXiRV';

      await fetch(`${sbUrl}/rest/v1/partner_transactions`, {
        method: 'POST',
        headers: { ...sbHeaders, Prefer: 'return=minimal' },
        body: JSON.stringify({
          partner_id: partnerRow.id,
          order_id: orderId,
          reference: reference || null,
          token_symbol: String(token).toUpperCase(),
          crypto_amount: Number(amount),
          fiat_currency: 'NGN',
          bank_code: String(bank_code),
          account_number: String(account_number),
          account_name: String(account_name),
          deposit_address: relayerPubKey,
          status: 'pending',
        }),
      });

      fetch(`${sbUrl}/rest/v1/partner_api_keys?id=eq.${keyRow.id}`, {
        method: 'PATCH',
        headers: sbHeaders,
        body: JSON.stringify({ last_used_at: new Date().toISOString() }),
      }).catch(() => {});

      return res.status(200).json({
        ok: true,
        order_id: orderId,
        deposit_address: relayerPubKey,
        token: String(token).toUpperCase(),
        crypto_amount: Number(amount),
        status: 'pending',
        reference: reference || null,
      });
    } catch (err) {
      return res.status(500).json({ ok: false, message: err.message || 'Partner offramp error' });
    }
  }
  if (req.method === 'POST' && req.body?.partner) {
    const sbUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
    const sbKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    if (!sbUrl || !sbKey) return res.status(500).json({ ok: false, message: 'Supabase not configured' });
    const sbHeaders = { 'Content-Type': 'application/json', apikey: sbKey, Authorization: `Bearer ${sbKey}` };
    const { action, name, email, passwordHash, partnerId, label, keyPrefix, keyHash, keyId, webhookUrl, code } = req.body || {};
    const sendVerificationEmail = async (toEmail, projName, otpCode) => {
      const resendKey = process.env.RESEND_API_KEY;
      if (!resendKey) return;
      try {
        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${resendKey}` },
          body: JSON.stringify({
            from: 'FiatWallet Developers <noreply@fiatwallet.app>',
            to: [toEmail],
            subject: `Your FiatWallet Developer Verification Code: ${otpCode}`,
            html: `<div style="font-family:sans-serif;padding:20px;background:#050b14;color:#f0f6ff;border-radius:12px;"><h2 style="color:#a3e635;">FiatWallet Developers</h2><p>Hi <strong>${projName || 'Partner'}</strong>,</p><p>Your 6-digit verification code is:</p><div style="font-size:28px;font-weight:800;letter-spacing:6px;color:#a3e635;margin:16px 0;">${otpCode}</div><p style="font-size:12px;color:#94a3b8;">Enter this code in the Developer Dashboard to activate your account.</p></div>`,
          }),
        });
      } catch (_) {}
    };
    try {
      if (action === 'signup') {
        const otpCode = String(Math.floor(100000 + Math.random() * 900000));
        const cleanEmail = email.toLowerCase();
        const resUp = await fetch(`${sbUrl}/rest/v1/partners`, {
          method: 'POST',
          headers: { ...sbHeaders, Prefer: 'return=representation' },
          body: JSON.stringify({ name, email: cleanEmail, password_hash: passwordHash, status: 'active', email_verified: false, verification_code: otpCode }),
        });
        const rows = await resUp.json();
        if (resUp.status === 409 || rows?.code === '23505') {
          return res.status(409).json({ ok: false, message: 'An account with this email already exists. Please sign in.' });
        }
        if (resUp.ok) await sendVerificationEmail(cleanEmail, name, otpCode);
        return res.status(200).json({ ok: resUp.ok, partner: Array.isArray(rows) ? rows[0] : rows });
      }
      if (action === 'verify_email' && partnerId && code) {
        const r = await fetch(`${sbUrl}/rest/v1/partners?id=eq.${encodeURIComponent(partnerId)}&select=id,verification_code`, { headers: sbHeaders });
        const rows = await r.json();
        const p = Array.isArray(rows) ? rows[0] : null;
        if (!p || p.verification_code !== String(code).trim()) {
          return res.status(400).json({ ok: false, message: 'Invalid verification code.' });
        }
        await fetch(`${sbUrl}/rest/v1/partners?id=eq.${encodeURIComponent(partnerId)}`, {
          method: 'PATCH',
          headers: sbHeaders,
          body: JSON.stringify({ email_verified: true, verification_code: null }),
        });
        return res.status(200).json({ ok: true });
      }
      if (action === 'resend_code' && partnerId) {
        const otpCode = String(Math.floor(100000 + Math.random() * 900000));
        await fetch(`${sbUrl}/rest/v1/partners?id=eq.${encodeURIComponent(partnerId)}`, {
          method: 'PATCH',
          headers: sbHeaders,
          body: JSON.stringify({ verification_code: otpCode }),
        });
        await sendVerificationEmail(email, name, otpCode);
        return res.status(200).json({ ok: true });
      }
      if (action === 'signin') {
        const r = await fetch(`${sbUrl}/rest/v1/partners?email=eq.${encodeURIComponent(email.toLowerCase())}&select=id,name,email,password_hash,webhook_url,status,email_verified`, { headers: sbHeaders });
        const rows = await r.json();
        const p = Array.isArray(rows) ? rows[0] : null;
        if (!p || p.password_hash !== passwordHash) return res.status(401).json({ ok: false, message: 'Invalid email or password' });
        return res.status(200).json({ ok: true, partner: { id: p.id, name: p.name, email: p.email, webhook_url: p.webhook_url, email_verified: Boolean(p.email_verified) } });
      }
      if (action === 'dashboard' && partnerId) {
        const [kRes, txRes] = await Promise.all([
          fetch(`${sbUrl}/rest/v1/partner_api_keys?partner_id=eq.${encodeURIComponent(partnerId)}&order=created_at.desc&select=id,label,key_prefix,is_active,created_at`, { headers: sbHeaders }),
          fetch(`${sbUrl}/rest/v1/partner_transactions?partner_id=eq.${encodeURIComponent(partnerId)}&order=created_at.desc&limit=50`, { headers: sbHeaders }),
        ]);
        const keys = kRes.ok ? await kRes.json() : [];
        const transactions = txRes.ok ? await txRes.json() : [];
        return res.status(200).json({ ok: true, keys, transactions });
      }
      if (action === 'create_key' && partnerId) {
        const kRes = await fetch(`${sbUrl}/rest/v1/partner_api_keys`, {
          method: 'POST',
          headers: { ...sbHeaders, Prefer: 'return=representation' },
          body: JSON.stringify({ partner_id: partnerId, label: label || 'Offramp Key', key_prefix: keyPrefix, key_hash: keyHash, is_active: true }),
        });
        const rows = await kRes.json();
        return res.status(200).json({ ok: kRes.ok, key: Array.isArray(rows) ? rows[0] : rows });
      }
      if (action === 'revoke_key' && keyId) {
        await fetch(`${sbUrl}/rest/v1/partner_api_keys?id=eq.${encodeURIComponent(keyId)}`, {
          method: 'PATCH',
          headers: sbHeaders,
          body: JSON.stringify({ is_active: false }),
        });
        return res.status(200).json({ ok: true });
      }
      if (action === 'update_webhook' && partnerId) {
        await fetch(`${sbUrl}/rest/v1/partners?id=eq.${encodeURIComponent(partnerId)}`, {
          method: 'PATCH',
          headers: sbHeaders,
          body: JSON.stringify({ webhook_url: webhookUrl || null }),
        });
        return res.status(200).json({ ok: true });
      }
      return res.status(400).json({ ok: false, message: 'Invalid partner action' });
    } catch (e) {
      return res.status(500).json({ ok: false, message: e.message || 'Partner error' });
    }
  }
  if (req.method === 'POST' && req.body?.airbills) {
    return handleAirbills(req, res);
  }
  if (false) {
    return res.status(200).end();
  }

  const apiKey = process.env.VITE_PAJCASH_API_KEY || process.env.PAJCASH_API_KEY || '';
  const env = process.env.VITE_PAJCASH_ENV || process.env.PAJCASH_ENV || 'production';

  let relayerPublicKey = process.env.VITE_RELAYER_PUBLIC_KEY || '';
  if (!relayerPublicKey && process.env.RELAYER_SECRET_KEY) {
    try {
      const kp = loadKeypair(process.env.RELAYER_SECRET_KEY);
      relayerPublicKey = kp.publicKey.toBase58();
    } catch (e) {
      console.warn('Could not derive relayer public key:', e.message);
    }
  }

  const useOnrampRelayer = process.env.VITE_ONRAMP_USE_RELAYER === 'false'
    ? false
    : Boolean(relayerPublicKey);

  function extractHeliusKey() {
    if (process.env.HELIUS_API_KEY && process.env.HELIUS_API_KEY.trim()) {
      return process.env.HELIUS_API_KEY.trim();
    }
    const urls = [
      process.env.HELIUS_RPC_URL,
      process.env.VITE_RPC_URL,
      process.env.RPC_URL,
    ];
    for (const url of urls) {
      if (!url || typeof url !== 'string') continue;
      try {
        const parsed = new URL(url.trim());
        const key = parsed.searchParams.get('api-key') || parsed.searchParams.get('apiKey');
        if (key) return key.trim();
      } catch {}
      const match = url.match(/[?&]api-?key=([a-zA-Z0-9-]+)/i);
      if (match && match[1]) return match[1].trim();
    }
    return null;
  }

  function resolveConfigRpcUrl() {
    if (process.env.HELIUS_RPC_URL && process.env.HELIUS_RPC_URL.trim()) {
      return process.env.HELIUS_RPC_URL.trim();
    }
    const heliusKey = extractHeliusKey();
    if (heliusKey) {
      return `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(heliusKey)}`;
    }
    if (process.env.VITE_RPC_URL && process.env.VITE_RPC_URL.trim() && !process.env.VITE_RPC_URL.includes('publicnode.com')) {
      return process.env.VITE_RPC_URL.trim();
    }
    if (process.env.RPC_URL && process.env.RPC_URL.trim() && !process.env.RPC_URL.includes('publicnode.com')) {
      return process.env.RPC_URL.trim();
    }
    return 'https://fiatwallet.app/api/rpc';
  }

  const rpcUrl = resolveConfigRpcUrl();
  const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
  const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '';

  return res.status(200).json({
    apiKey,
    env,
    rpcUrl,
    relayerPublicKey,
    useOnrampRelayer,
    supabaseUrl,
    supabaseAnonKey,
    nearIntentsApiKey: process.env.NEAR_INTENTS_API_KEY || process.env.VITE_NEAR_INTENTS_API_KEY || '',
    bridgeRefundBtc: process.env.BRIDGE_REFUND_BTC_ADDRESS || process.env.VITE_BRIDGE_REFUND_BTC_ADDRESS || '',
    bridgeRefundEvm: process.env.BRIDGE_REFUND_EVM_ADDRESS || process.env.VITE_BRIDGE_REFUND_EVM_ADDRESS || '',
    bridgeRefundTron: process.env.BRIDGE_REFUND_TRON_ADDRESS || process.env.VITE_BRIDGE_REFUND_TRON_ADDRESS || '',
  });
}

