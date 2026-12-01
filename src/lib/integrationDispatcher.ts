/**
 * Integration Dispatch Worker
 * Resolves hierarchical targets (global, group, form), decrypts vaulted secrets,
 * transforms payloads via templateEngine, dispatches over SSRF-guarded HTTP,
 * and records audit logs with exponential backoff retry state.
 */

import crypto from 'node:crypto';
import prisma from '@/lib/db';
import { decryptPackedSecret } from '@/lib/secrets-vault';
import { sendIntegrationHttpRequest } from '@/lib/integrationHttp';
import {
  transformPayload,
  SubmissionTransformContext,
} from '@/runtime/templateEngine';
import {
  DeliveryStatus,
  IntegrationScope,
  IntegrationTarget,
  IntegrationTriggerMode,
} from '@prisma/client';

export interface DispatchOutcome {
  targetId: string;
  targetName: string;
  scope: IntegrationScope;
  logId: string;
  status: DeliveryStatus;
  responseStatus: number | null;
  latencyMs: number | null;
  errorMessage: string | null;
}

/**
 * Computes next retry delay with exponential backoff: 1m, 5m, 15m, ...
 */
function computeNextRetryAt(attempts: number): Date {
  const backoffMinutes = Math.pow(3, Math.max(0, attempts - 1));
  return new Date(Date.now() + backoffMinutes * 60 * 1000);
}

/**
 * Determines whether a failure is transient and eligible for retry.
 * 5xx responses, 429 rate limits, and network/timeout errors (status 0) are retryable;
 * 4xx client errors (except 429) and SSRF blocks are terminal failures.
 */
function isTransientFailure(status: number | null, ssrfBlocked?: boolean): boolean {
  if (ssrfBlocked) return false;
  if (status === null || status === 0) return true;
  if (status === 429 || status >= 500) return true;
  return false;
}

/**
 * Decrypts a target's packed AES-256-GCM auth secret if present.
 */
function decryptTargetSecret(target: IntegrationTarget): { secret: string | null; error?: string } {
  if (!target.authSecret) {
    return { secret: null };
  }
  try {
    return { secret: decryptPackedSecret(target.authSecret) };
  } catch (err: any) {
    return { secret: null, error: `Failed to decrypt target credentials: ${err.message}` };
  }
}

/**
 * Resolves all active integration targets applicable to a form across Global, Group, and Form scopes.
 */
export async function resolveEffectiveTargetsForForm(
  form: { id: string; orgId: string; groupId: string | null },
  triggerModes?: IntegrationTriggerMode[]
): Promise<IntegrationTarget[]> {
  const orConditions: any[] = [
    { orgId: form.orgId, scope: 'global' as IntegrationScope },
    { formId: form.id, scope: 'form' as IntegrationScope },
  ];

  if (form.groupId) {
    orConditions.push({
      groupId: form.groupId,
      scope: 'group' as IntegrationScope,
    });
  }

  return prisma.integrationTarget.findMany({
    where: {
      isActive: true,
      OR: orConditions,
      ...(triggerModes && triggerModes.length > 0
        ? { triggerMode: { in: triggerModes } }
        : {}),
    },
    orderBy: [{ scope: 'asc' }, { createdAt: 'asc' }],
  });
}

/**
 * Dispatches a transformed payload to a single IntegrationTarget and persists an IntegrationDeliveryLog.
 */
export async function dispatchPayloadToTarget(params: {
  target: IntegrationTarget;
  formId: string;
  submissionId: string | null;
  payload: any;
  triggerType: string;
  existingLogId?: string;
  attemptNumber?: number;
}): Promise<DispatchOutcome> {
  const {
    target,
    formId,
    submissionId,
    payload,
    triggerType,
    existingLogId,
    attemptNumber = 1,
  } = params;

  const logId = existingLogId || crypto.randomUUID();

  // Create initial pending log row if this is a fresh dispatch
  if (!existingLogId) {
    await prisma.integrationDeliveryLog.create({
      data: {
        id: logId,
        targetId: target.id,
        formId,
        submissionId,
        triggerType,
        status: 'pending',
        requestPayload: typeof payload === 'object' && payload !== null ? payload : { raw: payload },
        attempts: attemptNumber,
      },
    });
  }

  // Decrypt vaulted credentials
  const { secret, error: decryptError } = decryptTargetSecret(target);
  if (decryptError) {
    await prisma.integrationDeliveryLog.update({
      where: { id: logId },
      data: {
        status: 'failed',
        errorMessage: decryptError,
        attempts: attemptNumber,
        nextRetryAt: null,
      },
    });
    return {
      targetId: target.id,
      targetName: target.name,
      scope: target.scope,
      logId,
      status: 'failed',
      responseStatus: null,
      latencyMs: null,
      errorMessage: decryptError,
    };
  }

  // Execute SSRF-guarded HTTP request
  const httpResult = await sendIntegrationHttpRequest({
    targetUrl: target.targetUrl,
    httpMethod: target.httpMethod,
    authType: target.authType,
    authSecret: secret,
    authHeaderKey: target.authHeaderKey,
    customHeaders: target.customHeaders as Record<string, string> | null,
    payload,
  });

  const responseStatus = httpResult.response?.status ?? null;
  const latencyMs = httpResult.response?.latencyMs ?? null;
  const responseBody = httpResult.response?.bodySnippet || null;

  if (httpResult.success) {
    await prisma.integrationDeliveryLog.update({
      where: { id: logId },
      data: {
        status: 'success',
        responseStatus,
        responseBody,
        latencyMs,
        errorMessage: null,
        attempts: attemptNumber,
        nextRetryAt: null,
        deliveredAt: new Date(),
      },
    });

    return {
      targetId: target.id,
      targetName: target.name,
      scope: target.scope,
      logId,
      status: 'success',
      responseStatus,
      latencyMs,
      errorMessage: null,
    };
  }

  // Handle failure & retry eligibility
  const canRetry =
    attemptNumber < (target.maxRetries || 3) &&
    isTransientFailure(responseStatus, httpResult.ssrfBlocked);

  const finalStatus: DeliveryStatus = canRetry ? 'retrying' : 'failed';
  const nextRetryAt = canRetry ? computeNextRetryAt(attemptNumber) : null;
  const errorMessage = httpResult.error || `HTTP ${responseStatus || 'Error'}`;

  await prisma.integrationDeliveryLog.update({
    where: { id: logId },
    data: {
      status: finalStatus,
      responseStatus,
      responseBody,
      latencyMs,
      errorMessage,
      attempts: attemptNumber,
      nextRetryAt,
    },
  });

  return {
    targetId: target.id,
    targetName: target.name,
    scope: target.scope,
    logId,
    status: finalStatus,
    responseStatus,
    latencyMs,
    errorMessage,
  };
}

/**
 * Builds the SubmissionTransformContext for a database submission with form/group/org metadata.
 */
export async function loadSubmissionContext(submissionId: string): Promise<{
  submission: any;
  form: any;
  context: SubmissionTransformContext;
} | null> {
  const submission = await prisma.submission.findUnique({
    where: { id: submissionId },
    include: {
      form: {
        include: {
          group: true,
          org: true,
        },
      },
    },
  });

  if (!submission || !submission.form) {
    return null;
  }

  const context: SubmissionTransformContext = {
    values: (submission.data as Record<string, any>) || {},
    submission: {
      id: submission.id,
      formId: submission.formId,
      formVersion: submission.formVersion,
      submittedAt: submission.submittedAt.toISOString(),
      paymentStatus: submission.paymentStatus,
      voucherCode: submission.voucherCode,
      ipHash: submission.ipHash,
      userAgent: submission.userAgent,
    },
    form: {
      id: submission.form.id,
      title: submission.form.title,
      slug: submission.form.slug,
    },
    group: submission.form.group
      ? {
          id: submission.form.group.id,
          name: submission.form.group.name,
          slug: submission.form.group.slug,
        }
      : undefined,
    org: submission.form.org
      ? {
          id: submission.form.org.id,
          name: submission.form.org.name,
          slug: submission.form.org.slug,
        }
      : undefined,
  };

  return { submission, form: submission.form, context };
}

/**
 * Dispatches all active `realtime` integrations across Global, Group, and Form scopes
 * for a newly created submission.
 */
export async function dispatchRealtimeIntegrationsForSubmission(
  submissionId: string
): Promise<DispatchOutcome[]> {
  const loaded = await loadSubmissionContext(submissionId);
  if (!loaded) return [];

  const { submission, form, context } = loaded;
  const targets = await resolveEffectiveTargetsForForm(form, ['realtime']);

  if (targets.length === 0) {
    return [];
  }

  const results = await Promise.allSettled(
    targets.map((target) => {
      const transformed = transformPayload(target.payloadTemplate, context);
      return dispatchPayloadToTarget({
        target,
        formId: form.id,
        submissionId: submission.id,
        payload: transformed,
        triggerType: 'realtime',
      });
    })
  );

  return results
    .filter((r): r is PromiseFulfilledResult<DispatchOutcome> => r.status === 'fulfilled')
    .map((r) => r.value);
}

/**
 * Manually dispatches a single submission to either a specific targetId
 * or all active targets resolved for that form.
 */
export async function dispatchSingleSubmissionManual(params: {
  submissionId: string;
  targetId?: string;
  triggerType?: string;
}): Promise<DispatchOutcome[]> {
  const { submissionId, targetId, triggerType = 'manual_single' } = params;
  const loaded = await loadSubmissionContext(submissionId);
  if (!loaded) {
    throw new Error(`Submission ${submissionId} not found`);
  }

  const { submission, form, context } = loaded;

  let targets: IntegrationTarget[];
  if (targetId) {
    const specific = await prisma.integrationTarget.findUnique({ where: { id: targetId } });
    if (!specific) {
      throw new Error(`Integration target ${targetId} not found`);
    }
    targets = [specific];
  } else {
    targets = await resolveEffectiveTargetsForForm(form);
  }

  if (targets.length === 0) {
    return [];
  }

  const results = await Promise.allSettled(
    targets.map((target) => {
      const transformed = transformPayload(target.payloadTemplate, context);
      return dispatchPayloadToTarget({
        target,
        formId: form.id,
        submissionId: submission.id,
        payload: transformed,
        triggerType,
      });
    })
  );

  return results
    .filter((r): r is PromiseFulfilledResult<DispatchOutcome> => r.status === 'fulfilled')
    .map((r) => r.value);
}

/**
 * Retries a previously failed or retrying delivery log entry.
 */
export async function retryDeliveryLog(logId: string): Promise<DispatchOutcome> {
  const log = await prisma.integrationDeliveryLog.findUnique({
    where: { id: logId },
    include: { target: true },
  });

  if (!log) {
    throw new Error(`Delivery log ${logId} not found`);
  }

  return dispatchPayloadToTarget({
    target: log.target,
    formId: log.formId,
    submissionId: log.submissionId,
    payload: log.requestPayload,
    triggerType: log.triggerType,
    existingLogId: log.id,
    attemptNumber: log.attempts + 1,
  });
}
