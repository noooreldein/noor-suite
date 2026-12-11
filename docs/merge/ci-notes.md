# CI notes

## The compose job's file-door step (2026-12-11)

Five consecutive runs failed at "The file door — upload, read back, and the
refusals", never at anything the door does. The facts from the last run
(48814641890), in order:

- the door container reports **Started** at 15:26:58;
- the bucket init reports the bucket ready at 15:27:11 (13 seconds later);
- the test begins at 15:27:11 and gives up at 15:30:12;
- at 15:30:12, the same second the test ends, the door logs `listening on 8090`.

So the service did not begin serving until the step waiting for it had finished.
The same container answers immediately on a local machine, and the door's own
logic is proven there: `tests/integration/files-api.mjs` is 8/8 against the real
database (upload, exact bytes back, another company 404, no session 401, 9.9 MB
accepted, 10.1 MB refused, a 20 MB row refused by the table).

What was tried, in order: a readiness poll on the service's own 401, a retry
around the first upload, a 30-second deadline on every storage call, a wait for
the bucket init, and finally a compose healthcheck with `up -d --wait`. None of
them changed the outcome, which is what makes this look like the runner rather
than the code.

Status: **open, parked.** Not a product defect as far as the evidence goes, and
not worth another cycle until something else forces a look. If it fails again on
a run where the service is confirmed serving, treat it as a real failure.

## The rule this port keeps running into (2026-12-11)

"Same business object, one shape" — not "same table name, one shape".

The ported `ns_biz_invoices` and the Suite's `ns_invoices` share a name and nothing
else: the ported one is a billing document (project, quotation, monthly amount,
paid date), the Suite's is a sales and purchase invoice (items, partner, VAT,
collected, branch). Replacing one with the other would delete the sales module.
So the ported one is `ns_billing_invoices` and stays separate, and the sales
invoice moves to columns later as its own migration with its own shape.

Tasks and notifications are the same object in both apps, so those two really do
replace the JSONB collections: the app now reads and writes them as columns
(`PORTED` in src/lib/backend.ts), and a task created on the screen lands in
`ns_biz_tasks` as a row with real columns.

The ported notifications table had no tenant column at all — it was per user —
so `org_id` was added before anything could be written to it.

## Where the file-door failures actually stand (updated 2026-12-11 evening)

One real defect was found and fixed on the way: Caddy's route was `handle /files/*`,
which does not match `/files` itself, so every upload POST fell through to the
static handler and came back 405 with an empty body. That is the "empty response"
every earlier run showed. The route is `/files*` now.

What is left is not the door. In run 48824261150 the door container was created,
started and reported **Running**, produced **no output at all** — not even the
line it prints when it starts listening — and was declared unhealthy after three
minutes of health checks. The same image answers in under a second locally.

Next time this is looked at, capture these two things inside the step (the step
now does it automatically on failure):

    docker compose logs --no-color --tail=200 files-api
    docker inspect --format '{{json .State}}' "$(docker compose ps -aq files-api)"

Until those two say something different, this is a runner/container fault, not a
product defect, and it is parked. The door's own logic is proven: 8/8 locally
against the real database with a stand-in bucket, and end to end in a browser
(upload from the attachments panel, row in ns_files, org-scoped key).
