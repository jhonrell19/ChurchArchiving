# Smart Parish — reversible clearing of existing request lists (assessment first)

**Status: Prepared for code review only. Do not merge, deploy, set Render variables, or update Supabase until the operator checks real data and approves the cutoff.**

## Goal and boundaries

Hide **all certificate requests already in Supabase at the agreed snapshot** from the *active* Church Staff and Parishioner certificate-request lists, including counts, search, status filters and pagination. Preserve every request row, historical PayMongo transaction and active checkout session, cash receipt, generated PDF, identity and claim link, audit log, archived parish document and staff review history.

This is a **view-level archive cutoff, not a deletion or payment correction**. Existing request IDs are stable, and newly submitted requests get higher database IDs. No SQL migration or data mutation is necessary.

The existing role-scoped Flask GET /api/requests handler optionally adds a server-side query predicate: certificate_request.id greater than PARISH_REQUEST_ARCHIVE_THROUGH_ID. That filter is applied BEFORE search, counts, pagination and rendering. An authorized single-request GET and PayMongo webhook/reconciliation still operate on the historical records. Official reports and accounting are unchanged.

**Why not reuse history_hidden?** That existing flag is Parishioner-only and is valid only for terminal Cancelled/Rejected/Released requests; reusing it would conflate user preference with administrative archiving.

**Why not delete rows?** certificate_identity, certificate_status_history, claim links and the append-only cash receipt ledger reference certificate requests. Deleting old requests could break financial and historical evidence. Changing payment/status fields would also be incorrect.

## Preflight (read-only Supabase SQL; no personal names)

On the Supabase project actually used by smart-parish-api, run these SELECTs:

~~~sql
SELECT count(*) AS total_requests,
       coalesce(max(id), 0) AS archive_through_id
FROM parish_private.certificate_request;

SELECT id, status, payment_status,
       coalesce(payment_method, '') AS payment_method,
       (payment_reference IS NOT NULL) AS has_checkout_reference,
       created_at
FROM parish_private.certificate_request
ORDER BY id;

SELECT status, payment_status, coalesce(payment_method, '') AS payment_method,
       count(*) AS request_count
FROM parish_private.certificate_request
GROUP BY status, payment_status, coalesce(payment_method, '')
ORDER BY status, payment_status, payment_method;
~~~

**Stop if any request represents an unresolved real collection, pending transfer, refund, chargeback, actual customer obligation or unpaid release commitment.** Verify with authorized parish staff how those obligations will be handled BEFORE hiding the requests from the Staff queue. Do not wipe or alter financial history to make the testing list look empty.

Take a verified Supabase backup/export and note the current backend/frontend commit. Keep read-only results privately. Capture the highest existing request ID at the exact deliberate cutoff point. Do **not** use the request count or any PayMongo checkout ID as the cutoff.

## Activation — only after checks and operator authorization

1. Review the tested PR. After approval, merge and deploy the same commit to both Render services. No behavior changes without the additional Flask setting.
2. Verify the backend health and successful deployments.
3. In Render **smart-parish-api → Environment**, set PARISH_REQUEST_ARCHIVE_THROUGH_ID to the **exact highest existing certificate_request.id** returned by the read-only query. Do not put the placeholder string in Render.
4. Save and let Flask restart. Do not set this variable in the Next.js service; this is server-side and affects both roles.
5. Sign in independently as Staff and Parishioner. Check old request lists and counts/search/pagination: old cards disappear. Check church archives, audit records and historic PayMongo records are unchanged.
6. With an approved disposable fictional test account, submit ONE NEW request after activating the cutoff. Verify the newly assigned request ID exceeds the cutoff and appears in both Parishioner and Staff active lists. Do not send actual money for this test.
7. If anything goes wrong, remove the environment variable or set it to 0 and restart Flask. All old requests immediately return to the original lists, unchanged.

## Safeguards and limitations

- Unset or 0: existing behavior (no archiving).
- Invalid, negative or >32-bit ID: log the configuration error and do not filter.
- Role checks and owner scoping stay unchanged. The operation only changes the list endpoint, not the request create/edit, payment, status, PDF, report or identity routes.
- Authorized direct GET /api/requests/<id> still retrieves old records, subject to the existing owner/Staff security checks. There is no public archive-browser UI.
- Existing pending checkout sessions may still resolve through webhooks after their request becomes hidden. Reconcile and monitor such obligations BEFORE activation.
- Historical reports and exports still include the old requests because the user asked to keep official history.
- Never reset the certificate request ID sequence.
- This feature does not make a test payment real or enable certificate release.

## Verification

- Python isolated regression: tests/test_active_request_history_cutoff.py.
- CI: existing Next.js/TypeScript build, Python tests, proxy role checks, payment webhook and logout regressions.
- Controlled acceptance: all prior IDs are absent from Staff and Parishioner active list views; the next greater ID is visible; request status and payment records remain intact.
- Rollback: remove PARISH_REQUEST_ARCHIVE_THROUGH_ID or set 0 in the smart-parish-api Render environment.

**Do not activate merely because GitHub CI is green.** Review the real Supabase preflight results, outstanding obligations and available backup first.
