# Twenty-minute code walkthrough

Spend three minutes on app.ts, auth and the schema, four on order and payment transactions, six on dispatch races, four on Redis and SSE, and three on support and test evidence.

## Modules

- server.ts starts Fastify, the worker, the Redis subscriber and the offline timer. app.ts registers Swagger, validation, errors and routes.
- shared validates configuration and owns reusable Prisma and Redis connections.
- auth/routes.ts signs and verifies JWTs, handles scrypt passwords and gates evaluation actors.
- orders/routes.ts calculates totals, handles retries and applies role and state checks.
- payments/routes.ts verifies bytes and atomically records provider events.
- riders/routes.ts stores positions, checks freshness and removes silent riders.
- dispatch/queue.ts schedules and recovers jobs. service.ts enforces reservations and assignment. routes.ts handles rider polling and acceptance.
- tracking/routes.ts maps Redis notifications to authenticated streams and computes ETA.
- support/routes.ts selects local tools, classifies delays and renders answers.
- scripts drives HTTP scenarios. tests covers rules and real races. Prisma migrations contain the partial indexes.

## Ten questions

1. **Can two workers offer the same order?** Both must lock the order and recheck pending offers. A partial unique index rejects a second pending row.
2. **Can two orders claim the last slot?** Both workers lock the same rider. The second recounts active orders and reservations after the first commits.
3. **What if acceptance is late?** The SQL predicate checks database wall time even if the timer is delayed. Late calls get 409 and the worker tries another rider.
4. **What if the same accept request is retried?** A previously accepted offer returns its existing order. The rider assignment cannot be overwritten.
5. **Why keep pings out of PostgreSQL?** Current position is replaceable. Redis updates two indexes and publishes a message in one transaction. At 100 riders that is about 20 pings per second.
6. **What happens if the queue loses a job?** The recovery scan rediscovers unassigned READY rows every five seconds and requeues them.
7. **Why hash the order body?** The unique key detects retries. The hash separates equivalent validated requests from a conflicting reuse of the key.
8. **Why verify the raw webhook?** JSON whitespace changes the signed bytes. Verify before parsing, enforce freshness and store the event ID in the payment transaction.
9. **What if SSE disconnects?** The server removes listeners and the timer. The next connection gets a snapshot. Missed intermediate events are not replayed.
10. **How do you prevent invented statuses?** Tool selection is limited to approved names. Ownership is checked in SQL and the response uses stored fields. The fallback uses the same fields.

## Three-line submission draft

Tomato Live dispatches food orders to nearby riders and streams delivery progress with ETA.<br>
Fastify, PostgreSQL, Redis and BullMQ handle payments, capacity reservations, tracking and grounded support.<br>
Next I would add an outbox for high-volume recovery and traffic-aware route estimates.
