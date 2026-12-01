/**
 * Phase 3 Milestone 4: Multi-Submission Batching, Form Closure & Daily Cron Worker Tests
 * Run with: npx tsx src/tests/integration-batch.test.ts
 */

import assert from 'node:assert';
import http from 'node:http';
import prisma from '../lib/db';
import { POST as createIntegrationHandler } from '../app/api/integrations/route';
import { POST as submitFormHandler } from '../app/api/forms/submit/route';
import { PATCH as patchFormHandler } from '../app/api/forms/[id]/route';
import { POST as dispatchHandler } from '../app/api/integrations/dispatch/route';
import { POST as cronDailyHandler } from '../app/api/integrations/cron/daily/route';
import { NextRequest } from 'next/server';

console.log('--- RUNNING DYNO FORMS BATCH, FORM CLOSURE & CRON TESTS ---');

async function runBatchIntegrationTests() {
  let mockServer: http.Server | null = null;
  const mockPort = 9890;
  const receivedRequests: Array<{ path: string; body: any }> = [];

  let testOrg: any = null;
  let testGroup: any = null;
  let quotaForm: any = null;
  let closeForm: any = null;

  try {
    process.env.ALLOW_DEV_SSRF = 'true';

    // 1. Start Mock Receiving Endpoint
    console.log('1. Starting Mock Receiving Batch Endpoint...');
    mockServer = http.createServer((req, res) => {
      let bodyData = '';
      req.on('data', (chunk) => {
        bodyData += chunk;
      });
      req.on('end', () => {
        let parsed: any = bodyData;
        try {
          parsed = JSON.parse(bodyData);
        } catch {
          // raw
        }
        receivedRequests.push({ path: req.url || '/', body: parsed });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ accepted: true, path: req.url }));
      });
    });

    await new Promise<void>((resolve) => {
      mockServer!.listen(mockPort, () => {
        console.log(`  ✓ Mock batch receiver listening on port ${mockPort}`);
        resolve();
      });
    });

    // 2. Setup Org -> Group -> 2 Forms
    console.log('2. Setting up Organization, Group, and Test Forms...');
    testOrg = await prisma.organization.create({
      data: {
        name: 'Batch Pipeline Org',
        slug: `batch-org-${Date.now()}`,
        owner: {
          create: {
            email: `batch-owner-${Date.now()}@dynoforms.test`,
            passwordHash: 'dummyhash',
            fullName: 'Batch Admin',
          },
        },
      },
      include: { owner: true },
    });

    testGroup = await prisma.formGroup.create({
      data: {
        orgId: testOrg.id,
        name: 'Fall 2026 Grants',
        slug: `fall-grants-${Date.now()}`,
      },
    });

    quotaForm = await prisma.form.create({
      data: {
        orgId: testOrg.id,
        groupId: testGroup.id,
        createdById: testOrg.owner.id,
        title: 'Grant Quota Form',
        slug: `grant-quota-${Date.now()}`,
        status: 'published',
        submissionLimit: 2,
        schema: {},
        settings: {},
      },
    });

    closeForm = await prisma.form.create({
      data: {
        orgId: testOrg.id,
        groupId: testGroup.id,
        createdById: testOrg.owner.id,
        title: 'Grant Manual Close Form',
        slug: `grant-close-${Date.now()}`,
        status: 'published',
        schema: {},
        settings: {},
      },
    });

    // 3. Create Batch Integration Targets (Global Daily + Group On-Close + Form Manual)
    console.log('3. Creating Global Daily, Group On-Close, and Form Manual Targets...');
    const createTarget = async (payload: Record<string, any>) => {
      const req = new NextRequest('http://localhost:3050/api/integrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const res = await createIntegrationHandler(req);
      assert.strictEqual(res.status, 201);
      return (await res.json()).target;
    };

    const payloadTemplate = JSON.stringify({
      id: '{{submissionId}}',
      applicant: '{{fullName}}',
      email: '{{email | lowercase}}',
    });

    const batchTemplate = `{
      "batch_id": "{{batchId}}",
      "form_name": "{{formTitle}}",
      "total": {{recordCount}},
      "entries": [
        {{#each records}}
        {
          "row": {{@index}},
          "payload": {{this.payload}}
        }
        {{/each}}
      ]
    }`;

    const dailyGlobalTarget = await createTarget({
      name: 'Global Nightly Data Lake',
      targetUrl: `http://localhost:${mockPort}/daily-lake`,
      scope: 'global',
      orgId: testOrg.id,
      triggerMode: 'batch_daily',
      batchScheduleHour: 23,
      payloadTemplate,
      batchTemplate,
    });

    const closureGroupTarget = await createTarget({
      name: 'Cohort Closure SIS Queue',
      targetUrl: `http://localhost:${mockPort}/closure-sis`,
      scope: 'group',
      orgId: testOrg.id,
      groupId: testGroup.id,
      triggerMode: 'batch_on_close',
      payloadTemplate,
      batchTemplate,
    });

    const manualFormTarget = await createTarget({
      name: 'Manual Bulk Exporter',
      targetUrl: `http://localhost:${mockPort}/manual-bulk`,
      scope: 'form',
      orgId: testOrg.id,
      formId: closeForm.id,
      triggerMode: 'manual_only',
      payloadTemplate,
      batchTemplate,
    });

    console.log('  ✓ Targets created for daily, on_close, and manual_batch triggers');

    // 4. Test Quota Cap Form Closure Trigger
    console.log('4. Testing Form-Closure Batch Trigger when Quota Cap is reached...');
    const submitToForm = async (formId: string, fullName: string, email: string) => {
      const req = new NextRequest('http://localhost:3050/api/forms/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          formId,
          data: { fullName, email },
        }),
      });
      return submitFormHandler(req);
    };

    const qSub1Res = await submitToForm(quotaForm.id, 'Applicant One', 'ONE@TEST.EDU');
    assert.strictEqual(qSub1Res.status, 200);
    const qSub1 = await qSub1Res.json();
    assert.strictEqual(qSub1.closureIntegrations, undefined, 'Closure batch must not fire before cap');

    // 2nd submission hits submissionLimit: 2
    const qSub2Res = await submitToForm(quotaForm.id, 'Applicant Two', 'TWO@TEST.EDU');
    assert.strictEqual(qSub2Res.status, 200);
    const qSub2 = await qSub2Res.json();
    assert(qSub2.closureIntegrations, 'Closure batch summary must be returned upon reaching cap');
    assert.strictEqual(qSub2.closureIntegrations.dispatched, 1);
    assert.strictEqual(qSub2.closureIntegrations.succeeded, 1);

    const quotaClosureReq = receivedRequests.find(
      (r) => r.path === '/closure-sis' && r.body.form_name === 'Grant Quota Form'
    );
    assert(quotaClosureReq, 'Closure SIS queue must receive batch on quota cap');
    assert.strictEqual(quotaClosureReq!.body.total, 2);
    assert.strictEqual(quotaClosureReq!.body.entries.length, 2);
    assert.strictEqual(quotaClosureReq!.body.entries[0].payload.email, 'one@test.edu');
    assert.strictEqual(quotaClosureReq!.body.entries[1].payload.email, 'two@test.edu');

    // Confirm 3rd submission is still rejected with quota error
    const qSub3Res = await submitToForm(quotaForm.id, 'Applicant Three', 'THREE@TEST.EDU');
    assert.strictEqual(qSub3Res.status, 403);
    console.log('  ✓ Quota cap automatically triggered batch_on_close with 2 records');

    // 5. Test Manual Multi-Submission Batch Dispatch
    console.log('5. Testing Manual Multi-Submission Batch Dispatch...');
    const cSub1 = await (await submitToForm(closeForm.id, 'Charlie', 'charlie@test.edu')).json();
    const cSub2 = await (await submitToForm(closeForm.id, 'Dana', 'dana@test.edu')).json();
    const cSub3 = await (await submitToForm(closeForm.id, 'Evan', 'evan@test.edu')).json();

    const manualBatchReq = new NextRequest('http://localhost:3050/api/integrations/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        formId: closeForm.id,
        submissionIds: [cSub1.submissionId, cSub2.submissionId],
        targetId: manualFormTarget.id,
      }),
    });
    const manualBatchRes = await dispatchHandler(manualBatchReq);
    assert.strictEqual(manualBatchRes.status, 200);
    const manualBatchData = await manualBatchRes.json();
    assert.strictEqual(manualBatchData.success, true);
    assert.strictEqual(manualBatchData.outcomes[0].recordCount, 2);

    const manualReqReceived = receivedRequests.find((r) => r.path === '/manual-bulk');
    assert(manualReqReceived, 'Manual bulk endpoint must receive batch');
    assert.strictEqual(manualReqReceived!.body.total, 2);
    console.log('  ✓ Manual multi-submission batch dispatched 2 selected records');

    // 6. Test Manual Form Closure via PATCH /api/forms/[id]
    console.log('6. Testing Form Closure Trigger on PATCH /api/forms/[id] (status: closed)...');
    const closePatchReq = new NextRequest(`http://localhost:3050/api/forms/${closeForm.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'closed' }),
    });
    const closePatchRes = await patchFormHandler(closePatchReq, {
      params: Promise.resolve({ id: closeForm.id }),
    });
    assert.strictEqual(closePatchRes.status, 200);
    const closePatchData = await closePatchRes.json();
    assert.strictEqual(closePatchData.form.status, 'closed');
    assert.strictEqual(closePatchData.closureIntegrations.length, 1);
    assert.strictEqual(closePatchData.closureIntegrations[0].recordCount, 3);

    const closeFormReq = receivedRequests.find(
      (r) => r.path === '/closure-sis' && r.body.form_name === 'Grant Manual Close Form'
    );
    assert(closeFormReq, 'Closure target must receive batch on manual form closure');
    assert.strictEqual(closeFormReq!.body.total, 3);
    console.log('  ✓ Manual form closure automatically flushed 3 submissions to group closure target');

    // 7. Test Scheduled End-of-Day Cron & Idempotency + Retry Queue
    console.log('7. Testing End-of-Day Daily Cron, Idempotency & Retry Queue...');
    // First test mismatched hour: should NOT trigger hour 23 target
    const mismatchCronReq = new NextRequest('http://localhost:3050/api/integrations/cron/daily', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hourUtc: 12 }),
    });
    const mismatchCronData = await (await cronDailyHandler(mismatchCronReq)).json();
    const ourMismatchBatches = mismatchCronData.dailyBatches.filter(
      (b: any) => b.targetId === dailyGlobalTarget.id
    );
    assert.strictEqual(ourMismatchBatches.length, 0, 'Mismatched hour must skip scheduled target');

    // Create a due retry log to verify cron retry processing
    const dueRetryLog = await prisma.integrationDeliveryLog.create({
      data: {
        targetId: manualFormTarget.id,
        formId: closeForm.id,
        submissionId: cSub3.submissionId,
        triggerType: 'manual_single',
        status: 'retrying',
        requestPayload: { id: cSub3.submissionId, applicant: 'Evan' },
        attempts: 1,
        nextRetryAt: new Date(Date.now() - 60 * 1000), // 1 min ago
      },
    });

    // Run cron matching hourUtc: 23
    const runCronReq = new NextRequest('http://localhost:3050/api/integrations/cron/daily', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hourUtc: 23 }),
    });
    const runCronRes = await cronDailyHandler(runCronReq);
    assert.strictEqual(runCronRes.status, 200);
    const runCronData = await runCronRes.json();

    const ourDailyBatches = runCronData.dailyBatches.filter(
      (b: any) => b.targetId === dailyGlobalTarget.id
    );
    assert.strictEqual(ourDailyBatches.length, 2, 'Global daily target must batch both org forms');
    const totalDailyRecords = ourDailyBatches.reduce((sum: number, b: any) => sum + (b.recordCount || 0), 0);
    assert.strictEqual(totalDailyRecords, 5, 'Global daily target must collect all 5 submissions across both forms');

    // Verify due retry log was processed and succeeded
    const retriedOutcome = runCronData.retries.find((r: any) => r.logId === dueRetryLog.id);
    assert(retriedOutcome, 'Due retry log must be processed by daily cron');
    assert.strictEqual(retriedOutcome.status, 'success');

    // Re-run cron to verify zero duplicate batches are sent (idempotency via batchSubmissionIds)
    const repeatCronReq = new NextRequest('http://localhost:3050/api/integrations/cron/daily', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hourUtc: 23 }),
    });
    const repeatCronData = await (await cronDailyHandler(repeatCronReq)).json();
    const repeatBatches = repeatCronData.dailyBatches.filter(
      (b: any) => b.targetId === dailyGlobalTarget.id
    );
    assert.strictEqual(repeatBatches.length, 0, 'Already-synced submissions must NOT be re-dispatched');
    console.log('  ✓ Daily cron batched 5 records, processed due retry, and enforced idempotency');

  } finally {
    // 8. Cleanup
    console.log('8. Cleaning up batch test resources...');
    if (mockServer) {
      mockServer.close();
    }
    if (quotaForm) {
      await prisma.integrationDeliveryLog.deleteMany({ where: { formId: quotaForm.id } });
      await prisma.integrationTarget.deleteMany({ where: { formId: quotaForm.id } });
      await prisma.submission.deleteMany({ where: { formId: quotaForm.id } });
      await prisma.form.deleteMany({ where: { id: quotaForm.id } });
    }
    if (closeForm) {
      await prisma.integrationDeliveryLog.deleteMany({ where: { formId: closeForm.id } });
      await prisma.integrationTarget.deleteMany({ where: { formId: closeForm.id } });
      await prisma.submission.deleteMany({ where: { formId: closeForm.id } });
      await prisma.form.deleteMany({ where: { id: closeForm.id } });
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

  console.log('--- ALL BATCH, FORM CLOSURE & CRON TESTS PASSED SUCCESSFULLY! ---');
}

runBatchIntegrationTests().catch((err) => {
  console.error('Batch integration test failed:', err);
  process.exit(1);
});
