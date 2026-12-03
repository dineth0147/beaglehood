import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '@/app/chatgpt-auth';
import { readInput } from '@/app/api/store/limits';
import { findPaidPaymentForOrder, getWhopConfig, retrieveWhopPayment, type WhopPayment } from '@/app/whop';

export const dynamic = 'force-dynamic';

const response = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function POST(req: Request) {
  const url = new URL(req.url);
  const reqOrigin = req.headers.get('origin');
  const fetchSite = req.headers.get('sec-fetch-site');
  if (reqOrigin !== url.origin || (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')) {
    return response({ error: 'Invalid origin.' }, 403);
  }

  const u = await getChatGPTUser();
  if (!u) return response({ error: 'Please sign in.' }, 401);

  const b = await readInput(req);
  if (b instanceof Response) return b;

  const orderKey = String(b.orderKey || '');
  const paymentId = String(b.paymentId || '');
  if (!/^[a-z0-9-]{36}$/.test(orderKey)) {
    return response({ error: 'Invalid order reference.' }, 400);
  }

  const orderId = `order:${u.userId}:${orderKey}`;
  const row = await env.DB!.prepare("SELECT body FROM entries WHERE id=? AND owner=? AND kind='order'")
    .bind(orderId, u.userId)
    .first<{ body: string }>();
  if (!row) return response({ error: 'Order not found.' }, 404);

  let order: Record<string, any>;
  try {
    order = JSON.parse(row.body);
  } catch {
    return response({ error: 'Order data invalid.' }, 500);
  }

  if (order.paymentStatus === 'paid') {
    return response({ ok: true, paid: true, orderRef: order.orderRef });
  }

  let payment: WhopPayment | null = null;
  if (paymentId && /^pay_[a-zA-Z0-9]+$/.test(paymentId)) {
    payment = await retrieveWhopPayment(paymentId);
  } else {
    payment = await findPaidPaymentForOrder(orderId, order.whopCheckoutId);
  }
  if (!payment) {
    return response({ ok: true, paid: false, status: 'pending', orderRef: order.orderRef });
  }

  const { companyId } = getWhopConfig();
  const matchesAccount = !payment.account_id || payment.account_id === companyId;
  const matchesOrder =
    payment.metadata?.orderId === orderId ||
    (order.whopCheckoutId && payment.checkout_configuration_id === order.whopCheckoutId);

  if (!matchesAccount || !matchesOrder) {
    return response({ error: 'Payment does not match this order.' }, 403);
  }

  if (payment.status === 'paid') {
    const methodLabel = payment.payment_method_type
      ? `Whop (${payment.payment_method_type.replace(/_/g, ' ')})`
      : 'Whop Checkout';

    const updated = {
      ...order,
      paymentStatus: 'paid',
      status: order.stage && order.stage > 1 ? order.status : 'Order Placed',
      stage: order.stage && order.stage > 1 ? order.stage : 1,
      whopPaymentId: payment.id,
      paidAt: Date.now(),
      shipping: order.shipping ? { ...order.shipping, paymentMethod: methodLabel } : order.shipping,
    };

    await env.DB!.prepare("UPDATE entries SET body=? WHERE id=? AND kind='order'")
      .bind(JSON.stringify(updated), orderId)
      .run();

    return response({ ok: true, paid: true, orderRef: order.orderRef });
  }

  return response({ ok: true, paid: false, status: payment.status, orderRef: order.orderRef });
}
