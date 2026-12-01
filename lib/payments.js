// Razorpay online payments. Enabled when RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are set.
const crypto = require('crypto');

const enabled = () => !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);

async function createOrder({ amountRupees, receipt, notes }) {
  const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const res = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { Authorization: 'Basic ' + auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: Math.round(amountRupees * 100), currency: 'INR', receipt, notes }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.description || 'Could not start payment');
  return data; // { id: 'order_...', amount, currency, ... }
}

const hmac = (secret, payload) => crypto.createHmac('sha256', secret).update(payload).digest('hex');
const safeEq = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Checkout callback: signature = HMAC_SHA256(order_id + "|" + payment_id, key_secret)
const verifyCheckout = (orderId, paymentId, signature) => safeEq(hmac(process.env.RAZORPAY_KEY_SECRET, `${orderId}|${paymentId}`), signature);
// Webhook: signature = HMAC_SHA256(raw body, webhook_secret)
const verifyWebhook = (rawBody, signature) => !!process.env.RAZORPAY_WEBHOOK_SECRET && safeEq(hmac(process.env.RAZORPAY_WEBHOOK_SECRET, rawBody), signature);

module.exports = { enabled, createOrder, verifyCheckout, verifyWebhook };
