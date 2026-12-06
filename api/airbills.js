export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ status: '99', message: 'Method not allowed' });
  }

  const secretKey = process.env.AIRBILLS_API_KEY;
  if (!secretKey) {
    return res.status(500).json({ status: '99', message: 'AIRBILLS_API_KEY is not configured on the server' });
  }

  const baseUrl = (process.env.AIRBILLS_BASE_URL || 'https://api.airbills.org/api/vendor/gateway').replace(/\/+$/, '');
  const { action, type, phone, meterNo, electId, productCode, payWith, data, id } = req.body || {};

  const headers = {
    'Content-Type': 'application/json',
    secretkey: secretKey,
  };

  try {
    let url = '';
    let method = 'GET';
    let body;

    switch (action) {
      case 'network-checker': {
        if (!phone) return res.status(400).json({ status: '99', message: 'phone is required' });
        url = `${baseUrl}/network-checker?${new URLSearchParams({ phone })}`;
        break;
      }
      case 'list': {
        const allowed = ['internet', 'bet', 'cable', 'elect', 'transport'];
        if (!allowed.includes(type)) {
          return res.status(400).json({ status: '99', message: 'Invalid list type' });
        }
        url = `${baseUrl}/list/${type}`;
        break;
      }
      case 'validate-elect': {
        if (!meterNo || !electId) {
          return res.status(400).json({ status: '99', message: 'meterNo and electId are required' });
        }
        url = `${baseUrl}/validate/elect`;
        method = 'POST';
        body = JSON.stringify({ meterNo, electId });
        break;
      }
      case 'transact': {
        if (!productCode || !data) {
          return res.status(400).json({ status: '99', message: 'productCode and data are required' });
        }
        url = `${baseUrl}/transact`;
        method = 'POST';
        body = JSON.stringify({
          productCode: String(productCode),
          payWith: payWith || 'default',
          data,
        });
        break;
      }
      case 'process': {
        if (!productCode || !id) {
          return res.status(400).json({ status: '99', message: 'productCode and id are required' });
        }
        url = `${baseUrl}/transact/process`;
        method = 'POST';
        body = JSON.stringify({
          productCode: String(productCode),
          id,
        });
        break;
      }
      default:
        return res.status(400).json({ status: '99', message: 'Invalid action' });
    }

    const upstream = await fetch(url, { method, headers, body });
    const json = await upstream.json().catch(() => ({
      status: '99',
      message: `Upstream returned ${upstream.status}`,
    }));
    return res.status(upstream.ok ? 200 : upstream.status).json(json);
  } catch (err) {
    return res.status(500).json({ status: '99', message: err.message || 'Airbills proxy error' });
  }
}
