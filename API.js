const express = require('express');
const crypto = require('crypto');

const app = express();

const merchants = {
  M001: { id: 'M001', shop: 'Mama Neema Shop', balance: 0 },
  M002: { id: 'M002', shop: 'Kariakoo Electronics', balance: 0 }
};

const payments = Object.create(null);
const idempotencyStore = Object.create(null);

function generatePaymentId() {
  let id;
  do {
    id = 'pay_' + crypto.randomBytes(3).toString('hex').slice(0, 5);
  } while (payments[id]);
  return id;
}

// The provider signs the original bytes, including whitespace.
app.post('/callbacks/momo', express.raw({ type: () => true, inflate: false }), (req, res) => {
  const signature = req.get('X-PayLink-Signature') || '';
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const expected = crypto.createHmac('sha256', 'paylink_test_secret').update(raw).digest();
  if (!/^[0-9a-f]{64}$/i.test(signature) ||
      !crypto.timingSafeEqual(expected, Buffer.from(signature, 'hex'))) {
    return res.status(401).json({ error: 'Invalid or missing signature' });
  }

  let callback;
  try {
    callback = JSON.parse(raw.toString('utf8'));
  } catch {
    return res.status(400).json({ error: 'Invalid JSON' });
  }
  const { payment_id, status, provider_txn_id, amount } = callback ?? {};
  if (typeof payment_id !== 'string' || !payment_id.trim() ||
      !['SUCCESS', 'FAILED'].includes(status) || !Number.isFinite(amount) ||
      typeof provider_txn_id !== 'string' || !provider_txn_id.trim()) {
    return res.status(400).json({ error: 'Invalid callback fields' });
  }

  const payment = payments[payment_id];
  if (!payment) return res.status(404).json({ error: 'Payment not found' });

  // Flagged payments stay on hold for review.
  if (payment.status === 'pending') {
    payment.provider_txn_id = provider_txn_id;
    if (amount !== payment.amount) {
      payment.status = 'flagged';
    } else if (status === 'FAILED') {
      payment.status = 'failed';
    } else {
      payment.status = 'success';
      merchants[payment.merchant_id].balance += payment.amount - payment.fee;
    }
  }
  return res.json({ payment_id, status: payment.status });
});

function publicPayment({ id, merchant_id, amount, phone, fee, status }) {
  return { id, merchant_id, amount, phone, fee, status };
}

app.get('/payments/:id', (req, res) => {
  const payment = payments[req.params.id];
  if (!payment) return res.status(404).json({ error: 'Payment not found' });
  return res.json(publicPayment(payment));
});

app.get('/merchants/:id/balance', (req, res) => {
  const id = req.params.id;
  if (!Object.hasOwn(merchants, id)) {
    return res.status(404).json({ error: 'Merchant not found' });
  }
  return res.json({ merchant_id: id, balance: merchants[id].balance });
});

app.post('/payments', express.json(), (req, res) => {
  const idempotencyKey = req.header('Idempotency-Key');
  if (!idempotencyKey || idempotencyKey.trim() === '') {
    return res.status(400).json({ error: 'Idempotency-Key header is required' });
  }

  const { merchant_id, amount, phone } = req.body ?? {};

  if (typeof merchant_id !== 'string' || !merchant_id.trim()) {
    return res.status(400).json({ error: 'merchant_id is required' });
  }
  if (!Object.hasOwn(merchants, merchant_id)) {
    return res.status(404).json({ error: 'Merchant not found' });
  }

  if (
    typeof amount !== 'number' ||
    !Number.isInteger(amount) ||
    amount < 1000 ||
    amount > 5000000
  ) {
    return res.status(400).json({
      error: 'amount must be from 1000 to 5000000'
    });
  }

  const phoneRegex = /^255[67]\d{8}$/;
  if (typeof phone !== 'string' || !phoneRegex.test(phone)) {
    return res.status(400).json({
      error: 'phone must be 255 followed by 9 digits starting with 6 or 7'
    });
  }

  const existing = idempotencyStore[idempotencyKey];
  if (existing) {
    if (existing.merchant_id !== merchant_id || existing.amount !== amount || existing.phone !== phone) {
      return res.status(409).json({ error: 'Idempotency-Key already used for a different payment' });
    }
    return res.status(201).json(publicPayment(existing));
  }

  const fee = Math.max(100, Math.floor(amount / 100));

  const payment = {
    id: generatePaymentId(),
    merchant_id,
    amount,
    phone,
    fee,
    status: 'pending'
  };

  payments[payment.id] = payment;
  idempotencyStore[idempotencyKey] = payment;

  return res.status(201).json(publicPayment(payment));
});

app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  if (err.status >= 400 && err.status < 500) return res.status(400).json({ error: 'Invalid request' });
  console.error(err);
  return res.status(500).json({ error: 'Internal server error' });
});

module.exports = app;
if (require.main === module) {
  const port = Number(process.env.PORT || 8000);
  app.listen(port, '127.0.0.1', () => {
    console.log(`PayLink API running on http://127.0.0.1:${port}`);
  });
}
