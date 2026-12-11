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
