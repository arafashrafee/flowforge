# Webhook and schedule triggers

A workflow starts at exactly one trigger node. Three trigger types exist:

| Trigger | Starts a run when | Execution `triggerSource` |
|---|---|---|
| Manual Trigger | an ADMIN runs the active version from the app | `MANUAL` |
| Webhook Trigger | an authenticated `POST` reaches the workflow's webhook URL | `WEBHOOK` |
| Schedule Trigger | a fixed interval (1 minute to 30 days) elapses | `SCHEDULE` |

Only the active published version decides how a workflow starts. Editing the
draft changes nothing until it is published or activated. ADMINs can still run
any active version manually, for example to test a scheduled workflow.

Automated runs use the same eligible node set as manual runs and the same
workspace limit of 10 active (queued, running or delayed) executions. They have
no acting user: `triggeredById` is null, and `triggerKey` records the schedule
slot or webhook delivery key. A database CHECK enforces that split.

## Webhooks

1. Add a Webhook Trigger, save, and publish.
2. In the trigger's panel, an ADMIN selects **Create token**. The token is shown
   once. Only its SHA-256 digest and last four characters are stored.
3. Send deliveries:

```bash
curl -X POST "https://app.example.com/api/hooks/workflows/<workflowId>" \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-1234" \
  -d '{"orderId": "1234", "total": 42, "priority": true}'
```

The body is optional. When present, it must be a flat JSON object of at most 50
string, number, boolean or null fields, up to 64 KiB. The fields become
execution input for Condition nodes.

| Status | Meaning |
|---|---|
| 202 | Run queued. Body: `executionId`, `status`, `version`, `replayed: false`. |
| 200 | Same `Idempotency-Key` and payload seen before; original run returned with `replayed: true`. |
| 400 | Malformed JSON, payload shape or `Idempotency-Key` (`[A-Za-z0-9._:-]{1,128}`). |
| 401 | Missing or wrong token, no token configured, or unknown workflow. These are indistinguishable. |
| 409 `WEBHOOK_NOT_ACTIVE` | The active version does not start with a Webhook Trigger. |
| 409 `WEBHOOK_KEY_CONFLICT` | `Idempotency-Key` reused with a different payload. |
| 413 / 415 | Payload over 64 KiB / content type other than JSON. |
| 422 | The active version contains steps that cannot run yet. |
| 429 | Over 60 deliveries per minute for the workflow, 10 active runs in the workspace, or 300 requests per minute from one client IP. Honour `Retry-After`. |
| 503 | Admission unavailable or `WEBHOOK_TRIGGERS_DISABLED=true`. Retry with the same key. |

Idempotency keys do not expire. Without a key, every accepted delivery queues a
new run. **Rotate token** replaces the token at once; **Revoke token** rejects
all later deliveries. Token management requires the `workflow:publish`
permission (ADMIN). Members can read status, never token material.

## Schedules

Publishing or activating a version that starts with a Schedule Trigger writes a
`WorkflowSchedule` row in the same transaction. The first run is one interval
after activation. Activating a version with another trigger deletes the row.

The worker checks for due schedules every 15 seconds. It claims one row at a
time with `FOR UPDATE SKIP LOCKED`, so several workers never fire the same slot,
and the `(workflowId, triggerSource, triggerKey)` unique index backs this up.
After an outage, missed slots are skipped: the next run is the first aligned
slot after the current time. If the workspace already has 10 active runs, the
slot is recorded as `SKIPPED_ACTIVE_LIMIT` and not queued. A schedule row whose
version is no longer active is deleted instead of fired.

## Rollout

1. Apply migration `20261208000100_workflow_webhook_schedule_triggers` as the
   owner. It makes `WorkflowExecution.triggeredById` nullable, adds
   `triggerSource` and `triggerKey`, and creates `WorkflowWebhook` and
   `WorkflowSchedule`.
2. Grant the web and worker runtime role `SELECT, INSERT, UPDATE, DELETE` on the
   two new tables (see `ops/rehearsal/grants.sql`).
3. Deploy the worker before or together with the web app. Published schedules
   do not run until a worker with the schedule dispatcher is up.
4. Code that reads `triggeredBy` must handle null for automated runs.

Rollback: set `WEBHOOK_TRIGGERS_DISABLED=true` to stop webhook admission. To
pause schedules, stop the dispatcher or delete `WorkflowSchedule` rows; they are
recreated on the next publish or activation. Keep the schema and executions.
