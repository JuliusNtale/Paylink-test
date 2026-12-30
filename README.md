# PayLink API

PayLink is a local Node.js and Express API for simulating mobile money payments in Tanzanian shillings (TZS). Create a payment, send a signed provider callback, then check the payment status and the shop's balance.

No real money moves. Each server process keeps its own payments, balances and idempotency keys in memory. Restarting it clears that data.

## Run locally

Use Node.js with npm. The project was tested with Node.js 24. In PowerShell, open the project directory and run the following commands to match the included Postman collection.

```powershell
npm ci
$env:PORT = "8000"
npm start
```

The API listens at `http://127.0.0.1:8000`. Keep the terminal open and press **Ctrl+C** to stop it. If `PORT` is unset, the server defaults to **8000**. Set Postman's `baseUrl` to the address printed at startup.

If you see `EADDRINUSE`, check the existing server with `GET http://127.0.0.1:8000/merchants/M001/balance` before starting another copy. Use the same port for all four requests.

## Try a payment in Postman

Open **Local View → Collections → PayLink** in the linked workspace. You can also import [PayLink.postman_collection.json](./PayLink.postman_collection.json) into Postman.

**Run all four requests** by selecting **Items → Collections → PayLink → Run → Functional → Local**. Alternatively, open **Tools → Runner** in the footer and drag PayLink into the runner. Keep the default order and use one iteration.

The collection starts with `merchantId` set to `M001` and `amount` set to `10000`. Select each request in order and click **Send**.

| Step | Request | Expected result |
| --- | --- | --- |
| 1 | Create payment | `201` · Postman saves the pending payment's ID as `paymentId`. |
| 2 | Send MoMo callback | `200` · Postman signs the body automatically. The payment becomes `success`. |
| 3 | Get payment | `200` · The saved ID returns the payment with a TZS 100 fee. |
| 4 | Get shop balance | `200` · The balance increases by TZS 9,900. |

Repeat steps 2 and 4 to verify that a duplicate callback leaves the balance unchanged. Each click on **Create payment** generates a fresh idempotency key and replaces the saved payment ID.

## API reference

Send POST bodies as JSON with `Content-Type: application/json`. GET requests require no body or signature. Both shops start with a zero balance.

| Merchant ID | Shop |
| --- | --- |
| `M001` | Mama Neema Shop |
| `M002` | Kariakoo Electronics |

### POST /payments

Provide a non-empty `Idempotency-Key` header, for example `order-001`. Use a new key for each new payment.

```json
{
  "merchant_id": "M001",
  "amount": 10000,
  "phone": "255700000000"
}
```

- `merchant_id` must identify an existing shop.
- `amount` must be a whole number from 1,000 to 5,000,000 TZS, inclusive.
- `phone` must be a string of 12 digits beginning with `2556` or `2557`.

**201 Created** returns a generated ID. Replace `pay_585c0` in the following examples with the ID you receive.

```json
{
  "id": "pay_585c0",
  "merchant_id": "M001",
  "amount": 10000,
  "phone": "255700000000",
  "fee": 100,
  "status": "pending"
}
```

Retrying with the same key, merchant, amount and phone returns the existing payment and its current status with `201`. Changing any of those payment details to another valid value under the same key returns `409`. To try this in Postman, replace `{{$guid}}` with a fixed header value before the first send.

### POST /callbacks/momo

Send the payment ID, provider transaction ID, numeric amount and uppercase status (`SUCCESS` or `FAILED`).

```json
{"payment_id":"pay_585c0","status":"SUCCESS","provider_txn_id":"MP0001","amount":10000}
```

Set `X-PayLink-Signature` to the hex-encoded HMAC-SHA256 of the exact request body using the local test secret `paylink_test_secret`. Spaces, line breaks and key order affect the signature. The [Postman callback script](./postman/collections/PayLink/Send%20MoMo%20callback.request.yaml) calculates it before sending.

**200 OK** returns the stored outcome.

```json
{"payment_id":"pay_585c0","status":"success"}
```

| Callback for a pending payment | Stored status | Change to shop balance |
| --- | --- | --- |
| Matching amount, `SUCCESS` | `success` | Amount minus fee |
| Matching amount, `FAILED` | `failed` | None |
| Different amount, either status | `flagged` | None |

Only pending payments can change. Later valid callbacks return the stored status without crediting the shop again. Flagged payments remain on hold. To try a different outcome, create a fresh payment and edit the callback body before sending it.

#### Check the signature

The following single line has no trailing newline.

```json
{"payment_id": "pay_123", "status": "SUCCESS", "provider_txn_id": "MP0001", "amount": 10000}
```

```http
X-PayLink-Signature: 036f013c9d4c1a78cfc2c4c07c60251eb6999624e5ed15a08621740eb0aab8b7
```

Use a separate request without the automatic signing script for this check. The signature passes, then the API returns `404` because the sample ID is absent. Adding a space while keeping the same signature returns `401`.

### GET /payments/{id}

`GET /payments/pay_585c0` returns **200 OK** with the same fields as the creation response and the current status.

```json
{"id":"pay_585c0","merchant_id":"M001","amount":10000,"phone":"255700000000","fee":100,"status":"success"}
```

### GET /merchants/{id}/balance

`GET /merchants/M001/balance` returns **200 OK**. After one successful TZS 10,000 payment from a zero opening balance, the response is

```json
{"merchant_id":"M001","balance":9900}
```

## Fees

PayLink quotes the fee when a payment is created and deducts it only on success. The fee is 1% rounded down to a whole shilling, with a minimum of TZS 100.

| Payment (TZS) | Fee (TZS) | Shop credit (TZS) |
| ---: | ---: | ---: |
| 1,000 | 100 | 900 |
| 10,000 | 100 | 9,900 |
| 10,199 | 101 | 10,098 |

## Errors

Errors use a JSON object with an `error` string. For example, an amount below TZS 1,000 returns **400 Bad Request**.

```json
{"error":"amount must be from 1000 to 5000000"}
```

| HTTP status | Cause |
| --- | --- |
| 400 Bad Request | Invalid JSON, missing idempotency key or invalid request fields |
| 401 Unauthorized | Missing or incorrect callback signature |
| 404 Not Found | Unknown merchant, payment or route |
| 409 Conflict | Idempotency key reused with different valid payment details |
| 500 Internal Server Error | Unexpected server error |
