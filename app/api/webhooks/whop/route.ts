import { env } from 'cloudflare:workers';
import { getWhopConfig, verifyWhopWebhook } from '@/app/whop';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const { webhookSecret, companyId } = getWhopConfig();
  if (!webhookSecret) {
    return Response.json({ error: 'Webhook secret not configured.' }, { status: 500 });
  }

  const rawBody = await req.text();
  const verified = await verifyWhopWebhook(rawBody, req.headers, webhookSecret);
  if (!verified.valid || !verified.event) {
    return Response.json({ error: 'Invalid webhook signature.' }, { status: 401 });
  }

  const event = verified.event;
  const eventAccountId = event.account_id || event.company_id;
  if (eventAccountId && companyId && eventAccountId !== companyId) {
    return Response.json({ ok: true, ignored: true });
  }

  const db = env.DB!;
  const dedupKey = `webhook:whop:${verified.webhookId}`;
  const alreadyProcessed = await db
    .prepare("SELECT 1 FROM entries WHERE id=? AND kind='webhook-event'")
    .bind(dedupKey)
    .first();
  if (alreadyProcessed) {
    return Response.json({ ok: true, duplicate: true });
  }

  const type = String(event.type || '');
  const data = (event.data || {}) as Record<string, any>;

  const findOrderRow = async () => {
    const metaOrderId = typeof data.metadata?.orderId === 'string' ? data.metadata.orderId : '';
    if (metaOrderId.startsWith('order:')) {
      const direct = await db
        .prepare("SELECT id, body FROM entries WHERE id=? AND kind='order'")
        .bind(metaOrderId)
        .first<{ id: string; body: string }>();
      if (direct) return direct;
    }
    const checkoutId = typeof data.checkout_configuration_id === 'string' ? data.checkout_configuration_id : '';
    if (checkoutId) {
      return db
        .prepare("SELECT id, body FROM entries WHERE kind='order' AND json_extract(body,'$.whopCheckoutId')=? LIMIT 1")
        .bind(checkoutId)
        .first<{ id: string; body: string }>();
    }
    const payId = typeof data.id === 'string' ? data.id : '';
    if (payId) {
      return db
        .prepare("SELECT id, body FROM entries WHERE kind='order' AND json_extract(body,'$.whopPaymentId')=? LIMIT 1")
        .bind(payId)
        .first<{ id: string; body: string }>();
    }
    return null;
  };

  const statements: D1PreparedStatement[] = [
    db
      .prepare("INSERT OR IGNORE INTO entries(id,kind,owner,subject,body,created) VALUES (?,'webhook-event','whop',?,?,?)")
      .bind(dedupKey, type, JSON.stringify({ paymentId: data.id || null }), Date.now()),
  ];

  if (type === 'payment.succeeded') {
    const row = await findOrderRow();
    if (row) {
      try {
        const order = JSON.parse(row.body);
        const methodLabel = data.payment_method_type
          ? `Whop (${String(data.payment_method_type).replace(/_/g, ' ')})`
          : 'Whop Checkout';
        const updated = {
          ...order,
          paymentStatus: 'paid',
          status: order.stage && order.stage > 1 ? order.status : 'Order Placed',
          stage: order.stage && order.stage > 1 ? order.stage : 1,
          whopPaymentId: data.id || order.whopPaymentId,
          paidAt: order.paidAt || Date.now(),
          shipping: order.shipping ? { ...order.shipping, paymentMethod: methodLabel } : order.shipping,
        };
        statements.push(
          db.prepare("UPDATE entries SET body=? WHERE id=? AND kind='order'").bind(JSON.stringify(updated), row.id)
        );
      } catch {}
    }
  } else if (type === 'payment.failed' || type === 'payment.canceled') {
    const row = await findOrderRow();
    if (row) {
      try {
        const order = JSON.parse(row.body);
        if (order.paymentStatus !== 'paid') {
          const updated = {
            ...order,
            paymentStatus: 'failed',
            status: 'Payment Failed',
            whopPaymentId: data.id || order.whopPaymentId,
          };
          statements.push(
            db.prepare("UPDATE entries SET body=? WHERE id=? AND kind='order'").bind(JSON.stringify(updated), row.id)
          );
        }
      } catch {}
    }
  } else if (type === 'refund.created' || type === 'dispute.created') {
    const row = await findOrderRow();
    if (row) {
      try {
        const order = JSON.parse(row.body);
        const updated = {
          ...order,
          paymentStatus: type === 'refund.created' ? 'refunded' : 'disputed',
          status: type === 'refund.created' ? 'Refunded' : 'Disputed',
        };
        statements.push(
          db.prepare("UPDATE entries SET body=? WHERE id=? AND kind='order'").bind(JSON.stringify(updated), row.id)
        );
      } catch {}
    }
  }

  await db.batch(statements);
  return Response.json({ ok: true });
}
