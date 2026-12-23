# Tomato Live

[Live API health](https://tomato-live-fdc8.onrender.com/health) ? [Interactive API](https://tomato-live-fdc8.onrender.com/docs) ? [OpenAPI JSON](https://tomato-live-fdc8.onrender.com/docs/json) ? [Architecture](ARCHITECTURE.md) ? [Walkthrough](WALKTHROUGH.md)

A single Fastify process serves the HTTP API and SSE streams and runs a BullMQ worker. PostgreSQL owns orders and capacity reservations. Redis stores live positions and distributes notifications. Render's free service can take time to wake up. Open health first.

## Local setup

Use Node.js 22.12+ and Docker Compose. Copy .env.example to .env. Set POSTGRES_PASSWORD to a random hex string and DATABASE_URL to postgresql://postgres:YOUR_PASSWORD@localhost:5432/tomato, replacing YOUR_PASSWORD. Set JWT_SECRET and PAYMENT_WEBHOOK_SECRET to separate random values. Run the following twice to generate them.

    node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"

Leave GROQ_API_KEY empty for deterministic fallback or supply your Groq key. Never commit local environment files.

    docker compose up -d
    npm ci
    npm run build
    npm run db:migrate
    npm start

The default base URL is http://localhost:3000. Use npm run dev for watch mode. Compose starts the databases only. Use an empty database for the first migration.

## Test logins

For disposable customer, rider and restaurant sessions with 24-hour JWTs, run this in PowerShell. Keep the response private.

    $base = 'https://tomato-live-fdc8.onrender.com'
    $a = Invoke-RestMethod "$base/api/eval/actors" -Method Post -ContentType application/json -Body '{"riders":1,"restaurants":1,"customers":1,"near":{"lat":17.385,"lng":78.4867},"rider_capacity":2}'
    $headers = @{ Authorization = "Bearer $($a.customers[0].token)" }

Use the corresponding token in Swagger Authorize. Actors start at the requested point. A rider becomes available on the first location ping. Only ENABLE_EVAL_HOOKS=true registers this endpoint. Keep it enabled for grading only.

For password logins, POST /api/auth/register with an email you control, a 10-128 character password, role (customer, restaurant or rider) and location {lat,lng}. POST /api/auth/login with the same email and password. Both return id and token. No shared passwords are committed. Admin privileges must be provisioned directly by a trusted operator in PostgreSQL. Obtain a new login after role changes.

## Order lifecycle

Send Authorization Bearer tokens and application/json. Amounts and prices use integer minor units. The assessment has no menu catalog. The server totals the mock line prices provided by the customer. A real checkout would resolve prices from a trusted menu.

1. Customer sends POST /api/orders with Idempotency-Key and this body, substituting the restaurant UUID.

       {"restaurant_id":"REPLACE_WITH_UUID","items":[{"name":"Rice","price":150,"quantity":2}],"delivery_location":{"lat":17.39,"lng":78.49}}

2. POST /api/payments/webhook with {"id":"unique-event-id","type":"payment.succeeded","data":{"order_id":"REPLACE_WITH_UUID","amount":300}}. Send X-Signature as t=UNIX_SECONDS,v1=HEX_DIGEST. Compute HMAC-SHA256 over the timestamp, a dot and the exact request bytes. See scripts/api.ts. Only the assessment deployment should use the official mock secret from screenshot 4.
3. Restaurant sends POST /api/orders/:id/status with {"status":"ACCEPTED"} after payment, then READY. Illegal transitions return 409. Customers can cancel PLACED or ACCEPTED. Restaurants and admins may also cancel READY. Use CANCELLED as the target.
4. Rider sends POST /api/riders/:id/location with {"lat":17.385,"lng":78.4867} every five seconds. GET /api/riders/:id/offers returns offers containing offer_id and order_id. POST /api/riders/:id/offers/:offerId/accept with {} within 30 seconds. The assigned rider moves the order to PICKED_UP then DELIVERED.
5. GET /api/orders/:id returns the current order. The customer can stream GET /api/orders/:id/track with an Authorization header using fetch or curl -N. Events snapshot, status and location include eta_seconds and rider_location. Terminal states close the stream.
6. Customer sends POST /api/support/ask with {"order_id":"REPLACE_WITH_UUID","question":"Why is it late?"}. The response includes answer, status, delay_reason, eta_seconds, source and executed tools. The model selects tools from generic questions. Only server-side data is used for status and location.

## Verification

    npm run typecheck
    npm test
    node --import tsx scripts/check-orders.ts
    node --import tsx scripts/check-geo.ts

Run database checks only against disposable local services. Stop the app before worker tests. In PowerShell set $env:RUN_RACES='1' and run npm test to exercise real PostgreSQL and Redis, including a 30-second timeout. Unset RUN_RACES afterwards.

For standalone simulation or full verification, set BASE_URL and PAYMENT_WEBHOOK_SECRET in your private environment to match the target. Only run against a test deployment you control. The scripts create persistent test records.

    node --import tsx scripts/simulate.ts
    node --import tsx scripts/verify-live.ts

The simulator defaults to 200 orders and 100 riders. ORDERS=300 selects the stress case. The HTTPS verifier checks the contract, parallel retries, forged and replayed payments, timeout, silence, SSE, support and 300 orders. It exits nonzero on failure. The two-minute measurement ends when all orders are READY. Final delivery and auditing may take longer.

## Deployment and feature status

Render Blueprint uses main, Docker, Singapore, free Key Value with noeviction and a generated JWT secret. Supply the raw Neon PostgreSQL URL, PAYMENT_WEBHOOK_SECRET and GROQ_API_KEY in Render. The Docker entrypoint applies migrations before starting. The root redirects to /docs/. Keep the service and database available through 31 January 2027. Free hosting does not guarantee continuous uptime.

Verified on Render on 23 December 2026: M1-M7, signed payments, customer isolation, nearest offer and timeout, silent rider exclusion, SSE delivery and Groq tool selection. First stress run reached 300 READY in 93.116 seconds with 100 riders. All 300 delivered, zero observed duplicate assignments or capacity violations. Local checks also covered 200 orders and dispatch races. No frontend, batching or surge pricing. See ARCHITECTURE.md for limitations.

## AI usage log

- 22 Dec 2026. OpenAI Codex assisted with interpreting the supplied screenshots, setup, schema, authentication, validation, tests and deployment debugging. The developer configured GitHub, Neon and Render.
- 23 Dec 2026. Codex assisted with implementation, tests, simulation, live checks, documentation and interview preparation. Groq is the runtime tool selector, with local fallback. Review the source and rehearse the walkthrough before submission.

The full live verifier on v1.1.0 repeated the burst with 300 READY in 100.122 seconds. All 300 delivered and verified with zero observed violations. Both rate-limit checks passed. These are measured runs, not uptime or future latency guarantees.

## Rate limits

Redis counts requests in 60-second windows. Login allows ten per normalized email. Support allows twenty per customer, including requests for inaccessible orders. The next request returns 429 RATE_LIMITED. Order, rider and simulation endpoints have no such limit. An account-level limit alone cannot stop distributed attempts across many accounts.
