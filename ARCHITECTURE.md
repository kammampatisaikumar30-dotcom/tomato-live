# Architecture

```mermaid
flowchart LR
  C[Customer] --> API[Fastify]
  R[Restaurant] --> API
  D[Rider] --> API
  P[Mock payment provider] --> API
  API --> DB[(PostgreSQL)]
  API --> Q[BullMQ in Redis]
  Q --> W[Dispatch worker]
  W --> DB
  W --> G[Redis GEO and seen]
  API --> G
  API --> Pub[Redis Pub/Sub]
  Pub --> SSE[Tracking gateway]
  SSE --> C
  API -->|Generic intent only| L[Groq]
```

## Data and correctness

- actors holds role, salted password hash or evaluation identity, static coordinates and capacity. JWT subject identifies the actor. Handlers separately check ownership.
- orders references customer, restaurant and nullable rider. The customer/key unique constraint arbitrates concurrent retries. A SHA-256 digest of validated JSON detects conflicting payloads. The losing transaction reads the winning order. Status updates check expected state and append order_events in the same transaction.
- payment_events uses the provider event ID as the primary key. The scoped JSON parser authenticates the original bytes before parsing. A five-minute window limits stale requests. The event insert and paid flag commit atomically. A repeated event returns duplicate=true. There is no real charge or refund.
- offers references order and rider. Partial unique indexes limit each order to one pending and one accepted offer. Rider load counts PENDING plus assigned READY and PICKED_UP orders. Terminal orders consume no capacity.

## Dispatch races and recovery

READY commits before enqueue. The HTTP handler only submits work. Workers lock the order first, recheck eligibility, then use nearby online candidates in distance order. Previously attempted riders sort behind fresh candidates. If every candidate has been tried, the oldest attempt wins. A preliminary capacity filter avoids locking full riders. A worker locks one rider row with SELECT FOR UPDATE and recounts load in a new READ COMMITTED statement. A concurrent reservation for another order has to wait. A stale candidate causes a retry. New offers expire 30 seconds from the database clock.

Acceptance locks the same order and updates only an unexpired PENDING row. PostgreSQL clock_timestamp accounts for time spent waiting. An expired accept returns 409 OFFER_EXPIRED even if the delayed job has not fired. A repeat by the successful rider reads the existing order. Assignment requires a null rider and READY status. Commit converts the reserved slot to active atomically. Cancellation locks the order, clears assignment and closes offers. Delivery releases load by leaving active states.

BullMQ retries with exponential backoff. A five-second recovery scan expires stale offers and requeues unassigned READY orders without pending offers. This closes the commit/enqueue gap and recovers exhausted retries or a lost Redis queue. A sleeping Render instance pauses timers. Recovery resumes when it wakes. The scan should be paginated or replaced with an outbox for large backlogs.

## Location and tracking

100 riders pinging every five seconds produce about 20 updates per second. GEOADD and ZADD run in one Redis transaction with PUBLISH. The database receives no ping writes. GEOSEARCH uses a configurable 5 km default radius. ZMSCORE filters silence at 60 seconds. A Lua sweep every ten seconds atomically removes up to 500 stale riders from both indexes. Redis loss requires new pings.

One subscriber per process routes events to order and rider listeners. Each connection verifies customer ownership, receives a snapshot, gets heartbeats every 15 seconds and cleans up on close. Status notifications reload the order. Pings use cached route information. Pub/Sub is best effort. Reconnect for a fresh snapshot after a missed message. ETA uses remaining time in a 15-minute prep window, pickup and delivery haversine distances, a 1.3 road multiplier and 24 km/h. Without a current position it uses the restaurant as the origin. It does not model traffic or waiting for a rider.

## Support and limitations

get_order, get_order_timeline and get_rider_location execute locally. Groq receives one of two generic prompts and tool schemas. It cannot choose order IDs or introduce free-form status claims. The server renders facts and uses a deterministic fallback on provider errors. Outstanding unpaid orders classify as PAYMENT_PENDING. Paid preparation beyond 15 minutes is PREP_DELAY. READY without assignment is NO_RIDER. Assigned READY beyond ten minutes or PICKED_UP beyond 30 minutes since update is RIDER_DELAY. Others are NOT_LATE.

The single deployment minimizes infrastructure cost but shares resources between requests and jobs. The assessment workload is a burst test, not proof of sustained 50,000 orders per day. The mock signing key and public evaluation identities are unsuitable for real payments or real customer data. Disable hooks, rotate secrets and replace mock price inputs before production.
