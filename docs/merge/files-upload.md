# Files: the upload path (design before code)

Storage exists and is proven: a private S3-compatible bucket, backed up with the
database, restored byte for byte in CI. Nothing in the app writes to it yet, and
the bucket has no per-company boundary. This is the plan for both.

## What must be true when this is done

1. A company can attach a file to a record and see it again after a reload.
2. A file bigger than 10 MB is refused by the server, not by the browser.
3. A file uploaded by company A cannot be reached from company B's session, or
   from no session at all, even with the exact key.
4. A backup and restore still brings the file back (the existing CI proof covers
   the bucket; it must keep passing).

## Shape

- **Key scheme**: `org/<org_id>/<file_id>/<safe-filename>`. The org id comes from
  the caller's membership, never from the request body.
- **Row**: `ns_files(id, org_id, user_id, key, filename, mime, size, created_at,
  data jsonb)`. RLS: select/insert/delete only for members of `org_id`. No anon
  policy at all.
- **One door**: a small `files-api` service in the same compose file (no new host
  port; Caddy routes `/files/*` to it). It verifies the Supabase JWT with
  `JWT_SECRET`, resolves the caller's org, and then:
  - `POST /files` streams the body to the bucket, aborting past 10 MB (413 with
    the limit in the message), then writes the `ns_files` row.
  - `GET /files/<id>` checks the row's org against the caller's org, then streams
    the object back. A wrong org is a 404, not a 403: the caller learns nothing
    about whether the key exists.
- **Why not presigned URLs**: signing needs the bucket credentials in a service
  anyway. Proxying keeps the credentials in one place and makes the size cap and
  the org check a single code path that can be tested with curl.

## Tests to write with it

- 9.9 MB accepted, 10.1 MB refused with 413 (curl, not the UI).
- Same key requested by company B's token: 404. Requested with no token: 401.
- A guessed key (`org/<A>/<made-up-id>/x.pdf`): 404 for B, 200 only for A.
- The existing dump -> wipe -> restore job still passes with a real attachment
  uploaded through the API rather than by the aws client.
