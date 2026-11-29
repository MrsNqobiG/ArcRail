# Webhooks

ArcRail posts a signed JSON event to your server when something happens to your invoices, payment links, payments, payouts or refunds. **Testnet only.** Needs the platform database (`DATABASE_URL`, see `DATABASE.md`).

## Set up

```bash
curl -X POST $HOST/api/v1/webhook_endpoints \
  -H "Authorization: Bearer $ARC_KEY" -H "Content-Type: application/json" \
  -d '{"url":"https://example.com/arcrail","events":["payment.matched","payout.settled"]}'
```

The reply holds the endpoint's signing secret (`whsec_...`). **It is shown once**, so store it. Leave `events` out to receive everything. URLs must be public `https://` addresses (for local testing set `ARC_WEBHOOK_ALLOW_LOCAL=1` and use `http://localhost:...`). `POST /webhook_endpoints/{id}/disable` stops an endpoint.

## Events

| Type | When |
| --- | --- |
| `invoice.created` / `invoice.paid` / `invoice.voided` | An invoice is created, fully paid, or voided |
| `payment_link.created` / `payment_link.paid` / `payment_link.expired` | A payment link is created, paid, or closed |
| `payment.received` | A payment arrives on chain for you |
| `payment.matched` | That payment was matched to a payment link or invoice |
| `payout.queued` / `payout.sent` / `payout.settled` | A payout is queued, handed to the engine, and confirmed on chain |
| `refund.created` / `refund.sent` / `refund.settled` | A duplicate payout is marked for refund, the refund is sent, and confirmed |

The body:

```json
{ "id": "evt_9c1f...", "object": "event", "type": "payment.matched",
  "created": "2030-01-01T10:00:00.000Z",
  "data": { "object": { "id": "0xabc...", "object": "payment", "amount_usdc": "25.000000", "...": "..." } } }
```

`data.object` has the same shape as the API resource of that name. **The event `id` is stable:** it is a hash of your merchant, the event type and the object, so the same fact always has the same id and is only ever raised once. Use it to de-duplicate (delivery is at least once; a retry or a resend carries the same id and body).

## Verify the signature

Each request has `ArcRail-Signature: t=<unix seconds>,v1=<hex>`, where `v1` is the HMAC-SHA256 of `"<t>.<raw body>"` with your signing secret. Verify against the **raw** body (before any JSON parsing), compare in constant time, and reject timestamps more than 5 minutes old (replay protection). Several `v1` values may appear while a secret is rotated; accept if any matches.

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verify(secret, header, rawBody, toleranceSec = 300) {
  const parts = Object.fromEntries((header ?? "").split(",").map((p) => p.trim().split("=")));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false; // replay
  const want = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  return (header ?? "").split(",").map((p) => p.trim()).filter((p) => p.startsWith("v1="))
    .some((p) => { const got = Buffer.from(p.slice(3), "hex"); return got.length === want.length && timingSafeEqual(got, want); });
}

// Express: app.post("/arcrail", express.raw({ type: "application/json" }), (req, res) => {
//   if (!verify(process.env.ARC_WHSEC, req.get("ArcRail-Signature"), req.body.toString())) return res.sendStatus(400);
//   const event = JSON.parse(req.body); /* handle once per event.id */ res.sendStatus(200); });
```

The same function is in this repo as `verifySignature` in `src/lib/poc/webhooks.ts`.

## Delivery, retries and resend

- Answer with any `2xx` within 10 seconds. Anything else (a non-2xx, a timeout, no connection) is retried; redirects are not followed.
- Retries back off exponentially: 30 s, 1 min, 2 min, 4 min ... capped at 6 hours between tries, up to 10 attempts. After that the delivery is `failed` and stays so until you resend it.
- Events are written to a durable outbox in the same step that records them, so a restart loses nothing; the worker delivers from the outbox every few seconds.
- **Delivery log:** `GET /webhook_deliveries` (filter `?status=failed`) and `GET /webhook_deliveries/{id}` (every attempt with status code, error and time).
- **Resend:** `POST /webhook_deliveries/{id}/resend` queues it again now, with the same event id and body.
- `GET /events` and `GET /events/{id}` list what was raised, whether or not an endpoint received it (poll these if you ever miss one).

## Limits to know

- Delivery is at least once and not strictly ordered. Handle duplicates by `event.id`, and fetch the resource if order matters.
- Endpoint addresses are checked when set. At each send the hostname is resolved once, every address is checked (IPv4, IPv6, mapped, link-local, CGNAT), and the socket connects only to that vetted address while the request keeps its own Host and TLS name, so DNS rebinding cannot swap it. Redirects are not followed; delivery errors are logged as generic reasons only.
