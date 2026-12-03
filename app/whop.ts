import { env } from 'cloudflare:workers';

const WHOP_API_VERSION_DATE = '2026-11-04-1';

export type WhopPayment = {
  id: string;
  status: string;
  account_id?: string | null;
  checkout_configuration_id?: string | null;
  payment_method_type?: string | null;
  metadata?: Record<string, string> | null;
};

export function getWhopConfig() {
  const e = env as Record<string, any>;
  const mode = String(e?.WHOP_ENVIRONMENT || process.env.WHOP_ENVIRONMENT || 'production').trim().toLowerCase();
  const apiBase = mode === 'sandbox' ? 'https://sandbox-api.whop.com/api/v1' : 'https://api.whop.com/api/v1';
  return {
    mode: mode === 'sandbox' ? 'sandbox' : 'production',
    apiBase,
    apiKey: String(e?.WHOP_API_KEY || process.env.WHOP_API_KEY || '').trim(),
    webhookSecret: String(e?.WHOP_WEBHOOK_SECRET || process.env.WHOP_WEBHOOK_SECRET || '').trim(),
    companyId: String(e?.WHOP_COMPANY_ID || process.env.WHOP_COMPANY_ID || 'biz_rNmgc6LpKa6k9W').trim(),
    productId: String(e?.WHOP_PRODUCT_ID || process.env.WHOP_PRODUCT_ID || 'prod_2nJ0VlHPrrv6y').trim(),
  };
}

export async function createWhopCheckout(opts: {
  orderId: string;
  orderRef: string;
  total: number;
  redirectUrl: string;
  customerEmail?: string;
}) {
  const { apiBase, apiKey, companyId, productId } = getWhopConfig();
  if (!apiKey) {
    throw new Error('Whop API key is not configured.');
  }

  const exactTotal = Number(opts.total.toFixed(2));
  const res = await fetch(`${apiBase}/checkout_configurations`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Api-Version-Date': WHOP_API_VERSION_DATE,
      'Content-Type': 'application/json',
      'Idempotency-Key': `${opts.orderRef}-${Math.round(exactTotal * 100)}`,
    },
    body: JSON.stringify({
      account_id: companyId,
      redirect_url: opts.redirectUrl,
      metadata: {
        orderId: opts.orderId,
        orderRef: opts.orderRef,
        ...(opts.customerEmail ? { customerEmail: opts.customerEmail } : {}),
      },
      variant: {
        product_id: productId,
        title: `BeagleHood Order #${opts.orderRef}`,
        billing_type: 'one_time',
        initial_price: exactTotal,
        currency: 'usd',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    let msg = 'Could not start Whop checkout.';
    try {
      const parsed = JSON.parse(errText);
      const apiMsg = parsed?.error?.message || '';
      if (res.status === 403 || /authorized|scope/i.test(apiMsg)) {
        msg = 'Whop API key needs "plan:create" and "checkout_configuration:create" permissions enabled in Whop Developer settings.';
      } else if (apiMsg) {
        msg = `Whop checkout error: ${apiMsg}`;
      }
    } catch {}
    throw new Error(msg);
  }

  return (await res.json()) as {
    id: string;
    purchase_url: string;
  };
}

export async function retrieveWhopPayment(paymentId: string): Promise<WhopPayment | null> {
  const { apiBase, apiKey } = getWhopConfig();
  if (!apiKey) {
    throw new Error('Whop API key is not configured.');
  }

  const res = await fetch(`${apiBase}/payments/${encodeURIComponent(paymentId)}`, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Api-Version-Date': WHOP_API_VERSION_DATE,
    },
  });

  if (!res.ok) {
    return null;
  }

  return (await res.json()) as WhopPayment;
}

export async function findPaidPaymentForOrder(
  orderId: string,
  whopCheckoutId?: string
): Promise<WhopPayment | null> {
  const { apiBase, apiKey, companyId } = getWhopConfig();
  if (!apiKey || !companyId) return null;

  const res = await fetch(
    `${apiBase}/payments?account_id=${encodeURIComponent(companyId)}&status=paid&first=20`,
    {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Api-Version-Date': WHOP_API_VERSION_DATE,
      },
    }
  );

  if (!res.ok) return null;
  const json = (await res.json()) as { data?: WhopPayment[] };
  const list = Array.isArray(json.data) ? json.data : [];
  return (
    list.find(
      (p) =>
        p.status === 'paid' &&
        (p.metadata?.orderId === orderId ||
          (whopCheckoutId && p.checkout_configuration_id === whopCheckoutId))
    ) || null
  );
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function verifyWhopWebhook(
  rawBody: string,
  headers: Headers,
  secret: string
): Promise<{ valid: boolean; event?: Record<string, any>; webhookId?: string }> {
  const webhookId = headers.get('webhook-id') || '';
  const webhookTimestamp = headers.get('webhook-timestamp') || '';
  const webhookSignature = headers.get('webhook-signature') || '';

  if (!webhookId || !webhookTimestamp || !webhookSignature || !secret) {
    return { valid: false };
  }

  const ts = Number(webhookTimestamp);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > 300) {
    return { valid: false };
  }

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signedContent = `${webhookId}.${webhookTimestamp}.${rawBody}`;
  const sigBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(signedContent));
  const expectedBytes = new Uint8Array(sigBuffer);

  const signatures = webhookSignature.split(/\s+/);
  let matched = false;
  for (const part of signatures) {
    const [version, b64] = part.split(',');
    if (version !== 'v1' || !b64) continue;
    try {
      const actualBytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      if (timingSafeEqual(actualBytes, expectedBytes)) {
        matched = true;
        break;
      }
    } catch {}
  }

  if (!matched) {
    return { valid: false };
  }

  try {
    const event = JSON.parse(rawBody);
    return { valid: true, event, webhookId };
  } catch {
    return { valid: false };
  }
}
