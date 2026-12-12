# Product gaps found during the merge

Things that work but no customer can see, or that the merged app never finished.
Each one is a product decision, not a port task.

## The activity log is written and never shown
`ns_aud_activity` has rows and every screen that writes an audit entry still
writes one (a cancelled payroll run, for example). No screen in the app renders
the log: not settings, not the dashboard, not accounting. So the app records what
happened and nobody can read it.

The question it raises: should there be an activity screen at all, or do those
entries belong inside each record's own history (this invoice's changes, this
employee's changes)? A company-wide log answers "who touched this", but it also
hands every manager a feed of everything everyone did, which is a different
promise than a history tab on a record. Decide before building either one.
