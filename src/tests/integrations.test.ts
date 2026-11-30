/**
 * Phase 3 Milestone 1: Hierarchical Integration Targets & Vaulted Secrets Test Suite
 * Run with: npx tsx src/tests/integrations.test.ts
 */

import assert from 'node:assert';
import prisma from '../lib/db';
import {
  encryptPackedSecret,
  decryptPackedSecret,
  maskSecret,
} from '../lib/secrets-vault';
import { GET as listIntegrationsHandler, POST as createIntegrationHandler } from '../app/api/integrations/route';
import {
  GET as getIntegrationHandler,
  PUT as updateIntegrationHandler,
  DELETE as deleteIntegrationHandler,
} from '../app/api/integrations/[id]/route';
import { NextRequest } from 'next/server';

console.log('--- RUNNING DYNO FORMS SCOPED INTEGRATIONS & VAULT TESTS ---');

async function runIntegrationsTests() {
  let testOrg: any = null;
  let testGroup: any = null;
  let testForm: any = null;
  let globalTargetId: string | null = null;
  let groupTargetId: string | null = null;
  let formTargetId: string | null = null;

  try {
    // 1. Unit Test Packed Secret Encryption & Decryption
    console.log('1. Testing Packed AES-256-GCM Secret Encryption & Decryption...');
    const originalSecret = 'super-secret-api-key-998877';
    const packed = encryptPackedSecret(originalSecret);
    assert(packed.includes(':'), 'Packed secret must contain colon delimiters');
    assert.strictEqual(packed.split(':').length, 3, 'Packed secret must have ciphertext, iv, and authTag');
    assert(!packed.includes(originalSecret), 'Packed ciphertext must never contain plaintext secret');

    const decrypted = decryptPackedSecret(packed);
    assert.strictEqual(decrypted, originalSecret, 'Decrypted secret must match original plaintext');

    const masked = maskSecret(originalSecret);
    assert.strictEqual(masked, 'supe••••8877');
    console.log('  ✓ Packed AES-256-GCM encryption, decryption, and masking verified');

    // 2. Setup Test Hierarchy in PostgreSQL
    console.log('2. Setting up Organization, Group, and Form hierarchy in PostgreSQL...');
    testOrg = await prisma.organization.create({
      data: {
        name: 'Enterprise Integrations Org',
        slug: `integration-org-${Date.now()}`,
        owner: {
          create: {
            email: `integration-admin-${Date.now()}@dynoforms.test`,
            passwordHash: 'dummyhash123',
            fullName: 'Integration Admin',
          },
        },
      },
      include: { owner: true },
    });

    testGroup = await prisma.formGroup.create({
      data: {
        orgId: testOrg.id,
        name: 'Admissions 2026 Cohort',
        slug: `admissions-cohort-${Date.now()}`,
      },
    });

    testForm = await prisma.form.create({
      data: {
        orgId: testOrg.id,
        groupId: testGroup.id,
        createdById: testOrg.owner.id,
        title: 'Master Admissions Application',
        slug: `admissions-app-${Date.now()}`,
        status: 'published',
        schema: {
          id: 'test-schema',
          title: 'Master Admissions Application',
          root: { id: 'root', type: 'canvas', name: 'canvas', isContainer: true, children: [] },
        },
        settings: {},
      },
    });
    console.log(`  ✓ Hierarchy created: Org (${testOrg.id}) -> Group (${testGroup.id}) -> Form (${testForm.id})`);

    // 3. Test SSRF Protection on Integration Target Creation
    console.log('3. Testing SSRF Protection on Target Creation...');
    const ssrfBadReq = new NextRequest('http://localhost:3050/api/integrations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Malicious Cloud Metadata Target',
        targetUrl: 'http://169.254.169.254/latest/meta-data',
        scope: 'global',
        orgId: testOrg.id,
      }),
    });
    const ssrfBadRes = await createIntegrationHandler(ssrfBadReq);
    assert.strictEqual(ssrfBadRes.status, 400, 'Cloud metadata IP must be blocked by SSRF guard');
    const ssrfBadData = await ssrfBadRes.json();
    assert(ssrfBadData.error.includes('SSRF') || ssrfBadData.error.includes('unsafe') || ssrfBadData.error.includes('local'));
    console.log('  ✓ SSRF validator successfully blocked private metadata URL');

    // 4. Create Global Target (Organization Scope)
    console.log('4. Creating Global Organization Target (Enterprise Data Lake)...');
    const globalReq = new NextRequest('http://localhost:3050/api/integrations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Enterprise Data Lake Sync',
        targetUrl: 'https://data-lake.enterprise.io/api/v1/ingest',
        scope: 'global',
        orgId: testOrg.id,
        authType: 'api_key',
        authHeaderKey: 'X-Enterprise-Token',
        authSecret: 'corp-secret-token-12345',
        triggerMode: 'batch_daily',
      }),
    });
    const globalRes = await createIntegrationHandler(globalReq);
    assert.strictEqual(globalRes.status, 201);
    const globalData = await globalRes.json();
    assert.strictEqual(globalData.success, true);
    assert.strictEqual(globalData.target.scope, 'global');
    assert.strictEqual(globalData.target.hasSecret, true);
    assert.strictEqual(globalData.target.maskedSecret, '••••••••••••');
    assert.strictEqual(globalData.target.authSecret, undefined, 'Plaintext secret must never be returned');
    globalTargetId = globalData.target.id;

    // Verify encrypted in database
    const dbGlobalTarget = await prisma.integrationTarget.findUnique({
      where: { id: globalTargetId! },
    });
    assert(dbGlobalTarget?.authSecret, 'Database must store encrypted authSecret');
    assert(!dbGlobalTarget?.authSecret?.includes('corp-secret-token-12345'), 'Database must NOT store secret in plaintext');
    assert.strictEqual(decryptPackedSecret(dbGlobalTarget!.authSecret!), 'corp-secret-token-12345');
    console.log('  ✓ Global integration target created and encrypted at rest in PostgreSQL');

    // 5. Create Group Target (FormGroup Scope)
    console.log('5. Creating Group Target (Admissions Cohort Webhook)...');
    const groupReq = new NextRequest('http://localhost:3050/api/integrations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Admissions SIS SQS Queue',
        targetUrl: 'https://sqs.us-east-1.amazonaws.com/123456789/admissions-queue',
        scope: 'group',
        orgId: testOrg.id,
        groupId: testGroup.id,
        authType: 'bearer',
        authSecret: 'aws-sqs-bearer-token-xyz',
        triggerMode: 'batch_on_close',
      }),
    });
    const groupRes = await createIntegrationHandler(groupReq);
    assert.strictEqual(groupRes.status, 201);
    const groupData = await groupRes.json();
    assert.strictEqual(groupData.target.scope, 'group');
    assert.strictEqual(groupData.target.groupId, testGroup.id);
    groupTargetId = groupData.target.id;
    console.log('  ✓ Group integration target created successfully');

    // 6. Create Form-Specific Target
    console.log('6. Creating Form-Specific Target (Salesforce Real-Time Lead)...');
    const formReq = new NextRequest('http://localhost:3050/api/integrations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Salesforce Graduate Lead Dispatch',
        targetUrl: 'https://salesforce.enterprise.io/services/apexrest/leads',
        scope: 'form',
        orgId: testOrg.id,
        formId: testForm.id,
        authType: 'basic',
        authSecret: 'salesforce_user:salesforce_password_123',
        triggerMode: 'realtime',
        payloadTemplate: '{"lead_name":"{{fullName}}","lead_email":"{{email}}"}',
      }),
    });
    const formRes = await createIntegrationHandler(formReq);
    assert.strictEqual(formRes.status, 201);
    const formData = await formRes.json();
    assert.strictEqual(formData.target.scope, 'form');
    assert.strictEqual(formData.target.formId, testForm.id);
    formTargetId = formData.target.id;
    console.log('  ✓ Form-specific integration target created successfully');

    // 7. Test Hierarchical Effective Resolution (Form Query)
    console.log('7. Testing Hierarchical Effective Resolution (?effective=true&formId=...)...');
    const effectiveReq = new NextRequest(
      `http://localhost:3050/api/integrations?formId=${testForm.id}&effective=true`
    );
    const effectiveRes = await listIntegrationsHandler(effectiveReq);
    assert.strictEqual(effectiveRes.status, 200);
    const effectiveData = await effectiveRes.json();

    assert.strictEqual(effectiveData.success, true);
    assert.strictEqual(effectiveData.effective, true);
    assert.strictEqual(effectiveData.targets.length, 3, 'Effective resolution must return Global + Group + Form targets');

    const scopes = effectiveData.targets.map((t: any) => t.inheritedFrom);
    assert(scopes.includes('global'), 'Must include global target');
    assert(scopes.includes('group'), 'Must include group target');
    assert(scopes.includes('form'), 'Must include form target');
    console.log('  ✓ Effective resolution returned all 3 inherited hierarchy levels correctly');

    // 8. Test Target Update (PUT)
    console.log('8. Testing Target Update via PUT /api/integrations/[id]...');
    const updateReq = new NextRequest(`http://localhost:3050/api/integrations/${formTargetId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Salesforce Graduate Lead Dispatch (v2)',
        maxRetries: 5,
        triggerMode: 'manual_only',
      }),
    });
    const updateRes = await updateIntegrationHandler(updateReq, {
      params: Promise.resolve({ id: formTargetId! }),
    });
    assert.strictEqual(updateRes.status, 200);
    const updateData = await updateRes.json();
    assert.strictEqual(updateData.target.name, 'Salesforce Graduate Lead Dispatch (v2)');
    assert.strictEqual(updateData.target.maxRetries, 5);
    assert.strictEqual(updateData.target.triggerMode, 'manual_only');
    console.log('  ✓ Target updated successfully with persistence');

    // 9. Test Target Deletion (DELETE)
    console.log('9. Testing Target Deletion via DELETE /api/integrations/[id]...');
    const deleteReq = new NextRequest(`http://localhost:3050/api/integrations/${formTargetId}`, {
      method: 'DELETE',
    });
    const deleteRes = await deleteIntegrationHandler(deleteReq, {
      params: Promise.resolve({ id: formTargetId! }),
    });
    assert.strictEqual(deleteRes.status, 200);

    const getAfterDelete = await getIntegrationHandler(deleteReq, {
      params: Promise.resolve({ id: formTargetId! }),
    });
    assert.strictEqual(getAfterDelete.status, 404, 'Deleted target must return 404');
    formTargetId = null;
    console.log('  ✓ Target deleted successfully');

  } finally {
    // 10. Cleanup
    console.log('10. Cleaning up test artifacts...');
    if (globalTargetId) {
      await prisma.integrationTarget.deleteMany({ where: { id: globalTargetId } });
    }
    if (groupTargetId) {
      await prisma.integrationTarget.deleteMany({ where: { id: groupTargetId } });
    }
    if (formTargetId) {
      await prisma.integrationTarget.deleteMany({ where: { id: formTargetId } });
    }
    if (testForm) {
      await prisma.integrationTarget.deleteMany({ where: { formId: testForm.id } });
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
    console.log('  ✓ Database test hierarchy cleaned up');
  }

  console.log('--- ALL SCOPED INTEGRATIONS & VAULT TESTS PASSED SUCCESSFULLY! ---');
}

runIntegrationsTests().catch((err) => {
  console.error('Integrations test execution failed:', err);
  process.exit(1);
});
