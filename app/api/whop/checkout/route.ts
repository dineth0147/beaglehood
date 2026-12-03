import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '@/app/chatgpt-auth';
import { readCatalog } from '@/app/catalog';
import { limitWrites, readInput } from '@/app/api/store/limits';
import { createWhopCheckout } from '@/app/whop';

export const dynamic = 'force-dynamic';

const PROMO_CODES = ['BEAGLE', 'BEAGLEHOOD', 'DOG'];
const response = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function POST(req: Request) {
  const url = new URL(req.url);
  const reqOrigin = req.headers.get('origin');
  const fetchSite = req.headers.get('sec-fetch-site');
  if (reqOrigin !== url.origin || (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')) {
    return response({ error: 'Invalid origin.' }, 403);
  }

  const b = await readInput(req);
  if (b instanceof Response) return b;

  const u = await getChatGPTUser();
  if (!u) return response({ error: 'Please sign in to continue.' }, 401);

  const owner = u.userId;
  const limited = await limitWrites(req, owner, 'order');
  if (limited) return limited;

  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 60) {
    return response({ error: 'Your bag is empty or too large.' }, 400);
  }

  if (!/^[a-z0-9-]{36}$/.test(String(b.key || ''))) {
    return response({ error: 'Reload checkout and try again.' }, 400);
  }

  if (!b.shipping || typeof b.shipping !== 'object') {
    return response({ error: 'Please provide shipping details.' }, 400);
  }

  const s = b.shipping as Record<string, unknown>;
  const fullName = String(s.fullName || '').trim().slice(0, 100);
  const phone = String(s.phone || '').trim().slice(0, 30);
  const country = String(s.country || '').trim().slice(0, 80);
  const county = String(s.county || '').trim().slice(0, 80);
  const city = String(s.city || '').trim().slice(0, 80);
  const address = String(s.address || '').trim().slice(0, 200);
  const zip = String(s.zip || '').trim().slice(0, 30);
  const note = String(s.note || '').trim().slice(0, 300);
  if (!fullName || !phone || !address || !city || !country || !zip) {
    return response({ error: 'Complete all required shipping fields.' }, 400);
  }

  const { products } = await readCatalog();
  const items: Array<{ name: string; variant: string; qty: number; price: number; photo: string }> = [];
  for (const row of b.items) {
    const p = products.find((x) => x.id === row.id);
    if (!p || !p.variant.includes(row.variant) || !Number.isInteger(row.qty) || row.qty < 1 || row.qty > 20) {
      return response({ error: 'Check the items in your bag.' }, 400);
    }
    items.push({ name: p.name, variant: row.variant, qty: row.qty, price: p.price, photo: p.photo });
  }

  const subtotal = Number(items.reduce((n, i) => n + i.qty * i.price, 0).toFixed(2));
  const coupon = String(b.coupon || '').trim().toUpperCase();
  const discount = PROMO_CODES.includes(coupon) ? Math.min(5, subtotal) : 0;
  const total = Math.max(1, Number((subtotal - discount).toFixed(2)));

  const orderId = `order:${owner}:${b.key}`;
  const existing = await env.DB!.prepare("SELECT body FROM entries WHERE id=? AND kind='order'")
    .bind(orderId)
    .first<{ body: string }>();

  let existingBody: Record<string, any> | null = null;
  if (existing) {
    try {
      existingBody = JSON.parse(existing.body);
    } catch {}
    if (existingBody?.paymentStatus === 'paid') {
      return response({ ok: true, alreadyPaid: true, purchaseUrl: `${url.origin}/account` });
    }
  }

  const rand = crypto.getRandomValues(new Uint32Array(1))[0];
  const orderRef = existingBody?.orderRef || `BH-${String(100000 + (rand % 900000))}`;
  const now = Date.now();
  const shipping = {
    fullName,
    phone,
    country,
    county,
    city,
    address,
    zip,
    paymentMethod: 'Whop Checkout (Pending)',
    note,
  };

  try {
    const redirectUrl = `${url.origin}/checkout/return?order_key=${encodeURIComponent(String(b.key))}`;
    const checkout = await createWhopCheckout({
      orderId,
      orderRef,
      total,
      redirectUrl,
      customerEmail: u.email,
    });

    const orderData = {
      orderRef,
      customerEmail: u.email || '',
      items,
      subtotal,
      discount,
      total,
      coupon: discount > 0 ? coupon : '',
      status: 'Awaiting Payment',
      paymentStatus: 'pending',
      stage: 0,
      trackingNumber: '',
      carrier: 'BeagleHood Standard Delivery',
      whopCheckoutId: checkout.id,
      whopPurchaseUrl: checkout.purchase_url,
      shipping,
      created: existingBody?.created || now,
    };

    await env.DB!.prepare(
      "INSERT INTO entries(id,kind,owner,subject,body,created) VALUES (?,'order',?,'',?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body WHERE json_extract(entries.body,'$.paymentStatus') <> 'paid'"
    )
      .bind(orderId, owner, JSON.stringify(orderData), now)
      .run();

    return response({ ok: true, purchaseUrl: checkout.purchase_url, orderRef });
  } catch (err: any) {
    return response({ error: err?.message || 'Could not initialize Whop checkout.' }, 502);
  }
}
