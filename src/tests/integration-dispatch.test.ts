/**
 * Phase 3 Milestone 3: Secure Dispatch Worker, Vaulted Credentials & Real-Time Push Tests
 * Run with: npx tsx src/tests/integration-dispatch.test.ts
 */

import assert from 'node:assert';
import crypto from 'node:crypto';
import http from 'node:http';
import prisma from '../lib/db';
import { POST as createIntegrationHandler } from '../app/api/integrations/route';
import { POST as submitFormHandler } from '../app/api/forms/submit/route';
import { POST as dispatchHandler } from '../app/api/integrations/dispatch/route';
import { GET as listLogsHandler } from '../app/api/integrations/logs/route';
import { NextRequest } from 'next/server';

console.log('--- RUNNING DYNO FORMS DISPATCH WORKER & REAL-TIME PUSH TESTS ---');

async function runDispatchWorkerTests() {
  let mockServer: http.Server | null = null;
  const mockPort = 9889;
  const receivedRequests: Array<{ path: string; headers: Record<string, any>; body: any }> = [];
  let flakyShouldFail = true;

  let testOrg: any = null;
  let testGroup: any = null;
  let testForm: any = null;

  try {
    process.env.ALLOW_DEV_SSRF = 'true';

    // 1. Start Mock Receiving Systems Server
    console.log('1. Starting Mock Receiving Systems Server...');
    mockServer = http.createServer((req, res) => {
      let bodyData = '';
      req.on('data', (chunk) => {
        bodyData += chunk;
      });
      req.on('end', () => {
        let parsedBody: any = bodyData;
        try {
          parsedBody = JSON.parse(bodyData);
        } catch {
          // keep raw
        }

        const urlPath = req.url || '/';
        receivedRequests.push({
          path: urlPath,
          headers: req.headers,
          body: parsedBody,
        });

        if (urlPath === '/flaky-crm' && flakyShouldFail) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Upstream CRM temporarily unavailable' }));
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, path: urlPath }));
      });
    });

    await new Promise<void>((resolve) => {
      mockServer!.listen(mockPort, () => {
        console.log(`  ✓ Mock receiving server listening on port ${mockPort}`);
        resolve();
      });
    });

    // 2. Setup Org -> Group -> Form Hierarchy
    console.log('2. Setting up Organization -> Group -> Form Hierarchy...');
    testOrg = await prisma.organization.create({
      data: {
        name: 'Dispatch Worker Test Org',
        slug: `dispatch-org-${Date.now()}`,
        owner: {
          create: {
            email: `dispatch-owner-${Date.now()}@dynoforms.test`,
            passwordHash: 'dummyhash',
            fullName: 'Dispatch Admin',
          },
        },
      },
      include: { owner: true },
    });

    testGroup = await prisma.formGroup.create({
      data: {
        orgId: testOrg.id,
        name: '2026 Engineering Intake',
        slug: `eng-intake-${Date.now()}`,
      },
    });

    testForm = await prisma.form.create({
      data: {
        orgId: testOrg.id,
        groupId: testGroup.id,
        createdById: testOrg.owner.id,
        title: 'Graduate Engineering Application',
        slug: `grad-eng-${Date.now()}`,
        status: 'published',
        schema: {},
        settings: {},
      },
    });
    console.log(`  ✓ Hierarchy created: Form ${testForm.id}`);

    // 3. Create Scoped Integration Targets
    console.log('3. Creating Global, Group, Form, Flaky, and Batch Targets...');
    const createTarget = async (payload: Record<string, any>) => {
      const req = new NextRequest('http://localhost:3050/api/integrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const res = await createIntegrationHandler(req);
      assert.strictEqual(res.status, 201, `Failed creating target ${payload.name}`);
      return (await res.json()).target;
    };

    const globalTarget = await createTarget({
      name: 'Global Audit Warehouse',
      targetUrl: `http://localhost:${mockPort}/global-audit`,
      scope: 'global',
      orgId: testOrg.id,
      authType: 'api_key',
      authHeaderKey: 'X-Global-Key',
      authSecret: 'global-secret-abc-123',
      triggerMode: 'realtime',
      payloadTemplate: JSON.stringify({
        event: 'audit_record',
        org: '{{orgName}}',
        applicant_email: '{{email | lowercase}}',
        submission_id: '{{submissionId}}',
      }),
    });

    const groupTarget = await createTarget({
      name: 'Admissions Group Webhook',
      targetUrl: `http://localhost:${mockPort}/group-admissions`,
      scope: 'group',
      orgId: testOrg.id,
      groupId: testGroup.id,
      authType: 'bearer',
      authSecret: 'group-bearer-xyz-789',
      triggerMode: 'realtime',
      payloadTemplate: JSON.stringify({
        cohort: '{{groupName}}',
        candidate: '{{fullName}}',
        dept: '{{department}}',
      }),
    });

    const flakyTarget = await createTarget({
      name: 'Flaky Downstream CRM',
      targetUrl: `http://localhost:${mockPort}/flaky-crm`,
      scope: 'form',
      orgId: testOrg.id,
      formId: testForm.id,
      authType: 'none',
      triggerMode: 'realtime',
      maxRetries: 3,
    });

    const manualFormTarget = await createTarget({
      name: 'Manual Signed Ledger',
      targetUrl: `http://localhost:${mockPort}/manual-ledger`,
      scope: 'form',
      orgId: testOrg.id,
      formId: testForm.id,
      authType: 'hmac_sha256',
      authSecret: 'hmac-shared-secret-key',
      triggerMode: 'manual_only',
      payloadTemplate: JSON.stringify({
        ledger_ref: '{{submissionId}}',
        form: '{{formTitle}}',
        applicant: '{{fullName | uppercase}}',
      }),
    });

    // Daily batch target should NOT fire in realtime
    await createTarget({
      name: 'Nightly ERP Batch',
      targetUrl: `http://localhost:${mockPort}/nightly-erp`,
      scope: 'form',
      orgId: testOrg.id,
      formId: testForm.id,
      triggerMode: 'batch_daily',
    });

    console.log('  ✓ 5 targets created across Global, Group, and Form scopes');

    // 4. Submit Form -> Triggers Real-Time Fan-Out
    console.log('4. Submitting form via /api/forms/submit and verifying real-time fan-out...');
    const submitReq = new NextRequest('http://localhost:3050/api/forms/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        formId: testForm.id,
        data: {
          fullName: 'Ada Lovelace',
          email: 'ADA.LOVELACE@OX.AC.UK',
          department: 'Computing Science',
        },
      }),
    });

    const submitRes = await submitFormHandler(submitReq);
    assert.strictEqual(submitRes.status, 200);
    const submitData = await submitRes.json();
    assert.strictEqual(submitData.success, true);
    assert(submitData.submissionId, 'Submission ID must be returned');
    assert.strictEqual(submitData.integrations.dispatched, 3, 'Exactly 3 realtime targets must dispatch');
    assert.strictEqual(submitData.integrations.succeeded, 2, '2 healthy targets must succeed');
    assert.strictEqual(submitData.integrations.failed, 1, '1 flaky 503 target must fail/retry');

    // Verify Global request payload & decrypted api_key
    const globalReqReceived = receivedRequests.find((r) => r.path === '/global-audit');
    assert(globalReqReceived, 'Global audit endpoint must receive request');
    assert.strictEqual(globalReqReceived!.headers['x-global-key'], 'global-secret-abc-123');
    assert.strictEqual(globalReqReceived!.body.org, 'Dispatch Worker Test Org');
    assert.strictEqual(globalReqReceived!.body.applicant_email, 'ada.lovelace@ox.ac.uk');
    assert.strictEqual(globalReqReceived!.body.submission_id, submitData.submissionId);

    // Verify Group request payload & decrypted bearer token
    const groupReqReceived = receivedRequests.find((r) => r.path === '/group-admissions');
    assert(groupReqReceived, 'Group admissions endpoint must receive request');
    assert.strictEqual(groupReqReceived!.headers['authorization'], 'Bearer group-bearer-xyz-789');
    assert.strictEqual(groupReqReceived!.body.cohort, '2026 Engineering Intake');
    assert.strictEqual(groupReqReceived!.body.candidate, 'Ada Lovelace');

    // Verify manual_only and batch_daily were NOT invoked during submit
    assert.strictEqual(
      receivedRequests.some((r) => r.path === '/manual-ledger' || r.path === '/nightly-erp'),
      false,
      'Non-realtime targets must not fire automatically on submit'
    );
    console.log('  ✓ Global & Group real-time fan-out verified with decrypted credentials & templates');

    // 5. Verify Delivery Logs & Retrying State via GET /api/integrations/logs
    console.log('5. Verifying IntegrationDeliveryLog records & retry scheduling...');
    const logsReq = new NextRequest(
      `http://localhost:3050/api/integrations/logs?formId=${testForm.id}`
    );
    const logsRes = await listLogsHandler(logsReq);
    assert.strictEqual(logsRes.status, 200);
    const logsData = await logsRes.json();
    assert.strictEqual(logsData.logs.length, 3);

    const flakyLog = logsData.logs.find((l: any) => l.targetId === flakyTarget.id);
    assert(flakyLog, 'Flaky target delivery log must exist');
    assert.strictEqual(flakyLog.status, 'retrying', '503 error within maxRetries must enter retrying state');
    assert.strictEqual(flakyLog.responseStatus, 503);
    assert(flakyLog.nextRetryAt, 'nextRetryAt must be scheduled for exponential backoff');
    console.log('  ✓ Delivery logs persisted with success and retrying audit states');

    // 6. Test Manual Single Dispatch with HMAC-SHA256 Verification
    console.log('6. Testing Manual Single Dispatch to HMAC-signed Ledger...');
    const manualDispatchReq = new NextRequest('http://localhost:3050/api/integrations/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        submissionId: submitData.submissionId,
        targetId: manualFormTarget.id,
      }),
    });
    const manualDispatchRes = await dispatchHandler(manualDispatchReq);
    assert.strictEqual(manualDispatchRes.status, 200);
    const manualDispatchData = await manualDispatchRes.json();
    assert.strictEqual(manualDispatchData.success, true);
    assert.strictEqual(manualDispatchData.succeededCount, 1);

    const ledgerReqReceived = receivedRequests.find((r) => r.path === '/manual-ledger');
    assert(ledgerReqReceived, 'Manual ledger must receive payload');
    assert.strictEqual(ledgerReqReceived!.body.applicant, 'ADA LOVELACE');

    // Verify exact HMAC-SHA256 signature
    const expectedSig = crypto
      .createHmac('sha256', 'hmac-shared-secret-key')
      .update(JSON.stringify(ledgerReqReceived!.body))
      .digest('hex');
    assert.strictEqual(
      ledgerReqReceived!.headers['x-dyno-signature'],
      `sha256=${expectedSig}`,
      'HMAC-SHA256 signature must match payload'
    );
    console.log('  ✓ Manual single dispatch and HMAC-SHA256 signature verified');

    // 7. Test Retry Recovery Once Upstream Recovers
    console.log('7. Testing Delivery Log Retry Recovery after Upstream Recovers...');
    flakyShouldFail = false; // Upstream CRM recovers to HTTP 200

    const retryReq = new NextRequest('http://localhost:3050/api/integrations/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ logId: flakyLog.id }),
    });
    const retryRes = await dispatchHandler(retryReq);
    assert.strictEqual(retryRes.status, 200);
    const retryData = await retryRes.json();
    assert.strictEqual(retryData.success, true);
    assert.strictEqual(retryData.outcome.status, 'success');
    assert.strictEqual(retryData.outcome.responseStatus, 200);

    const updatedFlakyLog = await prisma.integrationDeliveryLog.findUnique({
      where: { id: flakyLog.id },
    });
    assert.strictEqual(updatedFlakyLog?.status, 'success');
    assert.strictEqual(updatedFlakyLog?.attempts, 2);
    assert.strictEqual(updatedFlakyLog?.nextRetryAt, null);
    assert(updatedFlakyLog?.deliveredAt, 'deliveredAt timestamp must be set upon retry success');
    console.log('  ✓ Failed delivery recovered cleanly on retry (attempts: 2 -> success)');

  } finally {
    // 8. Cleanup
    console.log('8. Cleaning up test artifacts and shutting down mock server...');
    if (mockServer) {
      mockServer.close();
    }
    if (testForm) {
      await prisma.integrationDeliveryLog.deleteMany({ where: { formId: testForm.id } });
      await prisma.integrationTarget.deleteMany({ where: { formId: testForm.id } });
      await prisma.submission.deleteMany({ where: { formId: testForm.id } });
      await prisma.form.deleteMany({ where: { id: testForm.id } });
    }
    if (testGroup) {
      await prisma.integrationTarget.deleteMany({ where: { groupId: testGroup.id } });
      await prisma.formGroup.deleteMany({ where: { id: testGroup.id } });
    }
    if (testOrg) {
      await prisma.integrationTarget.deleteMany({ where: { orgId: testOrg.id } });
      await prisma.organization.deleteMany({ where: { id: testOrg.id } });
      await prisma.user.deleteMany({ where: { id: testOrg.owner.id } });
    }
    console.log('  ✓ Test resources cleaned up');
  }

  console.log('--- ALL DISPATCH WORKER & REAL-TIME PUSH TESTS PASSED SUCCESSFULLY! ---');
}

runDispatchWorkerTests().catch((err) => {
  console.error('Dispatch worker test failed:', err);
  process.exit(1);
});
