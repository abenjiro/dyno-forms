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
  transformBatchPayload,
  SubmissionTransformContext,
} from '@/runtime/templateEngine';
import {
  BatchReportOption,
  generateBatchReportAttachments,
  normalizeReportFormat,
} from '@/lib/reportGenerator';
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
  recordCount?: number;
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
  batchSubmissionIds?: string[];
  payload: any;
  triggerType: string;
  existingLogId?: string;
  attemptNumber?: number;
}): Promise<DispatchOutcome> {
  const {
    target,
    formId,
    submissionId,
    batchSubmissionIds,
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
        batchSubmissionIds: batchSubmissionIds && batchSubmissionIds.length > 0 ? batchSubmissionIds : undefined,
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

  // Strip internal configuration keys from outbound HTTP headers
  let outboundHeaders: Record<string, string> | null = null;
  if (target.customHeaders && typeof target.customHeaders === 'object') {
    outboundHeaders = Object.fromEntries(
      Object.entries(target.customHeaders as Record<string, string>).filter(
        ([k]) => k.toLowerCase() !== 'x-dyno-report-format'
      )
    );
  }

  // Execute SSRF-guarded HTTP request
  const httpResult = await sendIntegrationHttpRequest({
    targetUrl: target.targetUrl,
    httpMethod: target.httpMethod,
    authType: target.authType,
    authSecret: secret,
    authHeaderKey: target.authHeaderKey,
    customHeaders: outboundHeaders,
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
 * Builds SubmissionTransformContext from a submission and its parent form (+ group/org).
 */
export function buildContextForSubmission(submission: any, form: any): SubmissionTransformContext {
  return {
    values: (submission.data as Record<string, any>) || {},
    submission: {
      id: submission.id,
      formId: submission.formId,
      formVersion: submission.formVersion,
      submittedAt:
        submission.submittedAt instanceof Date
          ? submission.submittedAt.toISOString()
          : submission.submittedAt,
      paymentStatus: submission.paymentStatus,
      voucherCode: submission.voucherCode,
      ipHash: submission.ipHash,
      userAgent: submission.userAgent,
    },
    form: {
      id: form.id,
      title: form.title,
      slug: form.slug,
    },
    group: form.group
      ? {
          id: form.group.id,
          name: form.group.name,
          slug: form.group.slug,
        }
      : undefined,
    org: form.org
      ? {
          id: form.org.id,
          name: form.org.name,
          slug: form.org.slug,
        }
      : undefined,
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

  return {
    submission,
    form: submission.form,
    context: buildContextForSubmission(submission, submission.form),
  };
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

/**
 * Returns all submissions for a form that have NOT yet been successfully delivered
 * (either individually or as part of a batch) to the specified IntegrationTarget.
 */
export async function getUnsyncedSubmissionsForTarget(formId: string, targetId: string) {
  const successfulLogs = await prisma.integrationDeliveryLog.findMany({
    where: {
      formId,
      targetId,
      status: 'success',
    },
    select: {
      submissionId: true,
      batchSubmissionIds: true,
    },
  });

  const syncedIds = new Set<string>();
  for (const log of successfulLogs) {
    if (log.submissionId) {
      syncedIds.add(log.submissionId);
    }
    if (Array.isArray(log.batchSubmissionIds)) {
      for (const sid of log.batchSubmissionIds) {
        if (typeof sid === 'string') {
          syncedIds.add(sid);
        }
      }
    }
  }

  return prisma.submission.findMany({
    where: {
      formId,
      ...(syncedIds.size > 0 ? { id: { notIn: Array.from(syncedIds) } } : {}),
    },
    include: {
      submitter: {
        select: { email: true, fullName: true },
      },
    },
    orderBy: { submittedAt: 'asc' },
  });
}

/**
 * Dispatches a batch of submissions to a single target using its payloadTemplate & batchTemplate.
 */
export async function dispatchBatchToTarget(params: {
  target: IntegrationTarget;
  form: any;
  submissions: any[];
  triggerType: string;
  reportFormat?: BatchReportOption;
}): Promise<DispatchOutcome> {
  const { target, form, submissions, triggerType, reportFormat } = params;

  const records = submissions.map((sub) => {
    const ctx = buildContextForSubmission(sub, form);
    return {
      submissionId: sub.id,
      submittedAt:
        sub.submittedAt instanceof Date
          ? sub.submittedAt.toISOString()
          : String(sub.submittedAt),
      payload: transformPayload(target.payloadTemplate, ctx),
      values: (sub.data as Record<string, any>) || {},
    };
  });

  const batchId = `batch_${crypto.randomUUID().slice(0, 8)}`;
  const targetHeaderFormat =
    target.customHeaders && typeof target.customHeaders === 'object'
      ? (target.customHeaders as Record<string, string>)['X-Dyno-Report-Format'] ||
        (target.customHeaders as Record<string, string>)['x-dyno-report-format']
      : undefined;

  const resolvedReportFormat = normalizeReportFormat(reportFormat || targetHeaderFormat);
  const reportAttachments =
    resolvedReportFormat !== 'none'
      ? generateBatchReportAttachments({
          form: {
            id: form.id,
            title: form.title,
            slug: form.slug,
            status: form.status,
            currentVersion: form.currentVersion,
            schema: form.schema,
          },
          submissions,
          reportFormat: resolvedReportFormat,
          batchId,
        })
      : [];

  let batchPayload = transformBatchPayload(target.batchTemplate, {
    batchId,
    exportedAt: new Date().toISOString(),
    recordCount: records.length,
    form: { id: form.id, title: form.title, slug: form.slug },
    group: form.group
      ? { id: form.group.id, name: form.group.name, slug: form.group.slug }
      : undefined,
    org: form.org
      ? { id: form.org.id, name: form.org.name, slug: form.org.slug }
      : undefined,
    records,
    reportAttachments,
  });

  // If a custom batchTemplate was used without explicit {{report...}} tokens,
  // attach structured report artifacts onto the payload object when reportFormat is enabled.
  if (
    target.batchTemplate &&
    reportAttachments.length > 0 &&
    !target.batchTemplate.includes('{{report') &&
    typeof batchPayload === 'object' &&
    batchPayload !== null &&
    !Array.isArray(batchPayload) &&
    batchPayload.attachments === undefined
  ) {
    batchPayload = {
      ...batchPayload,
      attachments: reportAttachments.map((att) => ({
        format: att.format,
        filename: att.filename,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        encoding: 'base64',
        contentBase64: att.base64,
        ...(att.format === 'json' && att.digest ? { digest: att.digest } : {}),
      })),
    };
  }

  const outcome = await dispatchPayloadToTarget({
    target,
    formId: form.id,
    submissionId: null,
    batchSubmissionIds: submissions.map((s) => s.id),
    payload: batchPayload,
    triggerType,
  });

  return {
    ...outcome,
    recordCount: submissions.length,
  };
}

/**
 * Resolves a set of targets for a form, filtered optionally by explicit targetId or triggerModes.
 */
async function resolveTargetsOrSpecific(
  form: { id: string; orgId: string; groupId: string | null },
  targetId?: string,
  triggerModes?: IntegrationTriggerMode[]
): Promise<IntegrationTarget[]> {
  if (targetId) {
    const specific = await prisma.integrationTarget.findUnique({ where: { id: targetId } });
    if (!specific) {
      throw new Error(`Integration target ${targetId} not found`);
    }
    return [specific];
  }
  return resolveEffectiveTargetsForForm(form, triggerModes);
}

/**
 * Manually dispatches a selected batch of submissions for a form.
 */
export async function dispatchManualBatch(params: {
  formId: string;
  submissionIds: string[];
  targetId?: string;
  triggerType?: string;
  reportFormat?: BatchReportOption;
}): Promise<DispatchOutcome[]> {
  const { formId, submissionIds, targetId, triggerType = 'manual_batch', reportFormat } = params;

  if (!submissionIds || submissionIds.length === 0) {
    return [];
  }

  const form = await prisma.form.findUnique({
    where: { id: formId },
    include: { group: true, org: true },
  });
  if (!form) {
    throw new Error(`Form ${formId} not found`);
  }

  const submissions = await prisma.submission.findMany({
    where: {
      formId: form.id,
      id: { in: submissionIds },
    },
    include: {
      submitter: {
        select: { email: true, fullName: true },
      },
    },
    orderBy: { submittedAt: 'asc' },
  });

  if (submissions.length === 0) {
    throw new Error('No matching submissions found for batch dispatch');
  }

  const targets = await resolveTargetsOrSpecific(form, targetId);
  if (targets.length === 0) {
    return [];
  }

  const results = await Promise.allSettled(
    targets.map((target) =>
      dispatchBatchToTarget({
        target,
        form,
        submissions,
        triggerType,
        reportFormat,
      })
    )
  );

  return results
    .filter((r): r is PromiseFulfilledResult<DispatchOutcome> => r.status === 'fulfilled')
    .map((r) => r.value);
}

/**
 * Flushes all un-synced submissions to active `batch_on_close` targets for a form
 * (triggered when a form is closed or reaches its submission quota cap).
 */
export async function dispatchFormClosureIntegrations(
  formId: string
): Promise<DispatchOutcome[]> {
  const form = await prisma.form.findUnique({
    where: { id: formId },
    include: { group: true, org: true },
  });
  if (!form) return [];

  const targets = await resolveEffectiveTargetsForForm(form, ['batch_on_close']);
  if (targets.length === 0) return [];

  const outcomes: DispatchOutcome[] = [];

  for (const target of targets) {
    const unsynced = await getUnsyncedSubmissionsForTarget(form.id, target.id);
    if (unsynced.length === 0) continue;

    const outcome = await dispatchBatchToTarget({
      target,
      form,
      submissions: unsynced,
      triggerType: 'on_close',
    });
    outcomes.push(outcome);
  }

  return outcomes;
}

/**
 * Scheduled Daily Cron Worker:
 * 1. Collects all active `batch_daily` targets (optionally matching UTC hour)
 *    and dispatches un-synced submissions per form across Global, Group, and Form scopes.
 * 2. Processes any `retrying` delivery logs whose `nextRetryAt` has elapsed.
 */
export async function runDailyBatchAndRetries(options?: {
  hourUtc?: number;
  ignoreHourFilter?: boolean;
}): Promise<{
  dailyBatches: DispatchOutcome[];
  retries: DispatchOutcome[];
}> {
  const currentHour =
    options?.hourUtc !== undefined ? options.hourUtc : new Date().getUTCHours();
  const ignoreHourFilter = Boolean(options?.ignoreHourFilter);

  // 1. Daily Batch Processing
  const dailyTargets = await prisma.integrationTarget.findMany({
    where: {
      isActive: true,
      triggerMode: 'batch_daily',
      ...(ignoreHourFilter ? {} : { batchScheduleHour: currentHour }),
    },
  });

  const dailyBatches: DispatchOutcome[] = [];

  for (const target of dailyTargets) {
    const formWhere: any = {
      status: { not: 'soft_deleted' },
    };

    if (target.scope === 'form' && target.formId) {
      formWhere.id = target.formId;
    } else if (target.scope === 'group' && target.groupId) {
      formWhere.groupId = target.groupId;
    } else {
      formWhere.orgId = target.orgId;
    }

    const forms = await prisma.form.findMany({
      where: formWhere,
      include: { group: true, org: true },
    });

    for (const form of forms) {
      const unsynced = await getUnsyncedSubmissionsForTarget(form.id, target.id);
      if (unsynced.length === 0) continue;

      const outcome = await dispatchBatchToTarget({
        target,
        form,
        submissions: unsynced,
        triggerType: 'batch_daily',
      });
      dailyBatches.push(outcome);
    }
  }

  // 2. Exponential Backoff Retry Queue
  const dueRetries = await prisma.integrationDeliveryLog.findMany({
    where: {
      status: 'retrying',
      nextRetryAt: { lte: new Date() },
    },
    take: 50,
    orderBy: { nextRetryAt: 'asc' },
  });

  const retries: DispatchOutcome[] = [];
  for (const log of dueRetries) {
    try {
      const outcome = await retryDeliveryLog(log.id);
      retries.push(outcome);
    } catch (err) {
      console.error(`[CronWorker] Retry failed for log ${log.id}:`, err);
    }
  }

  return { dailyBatches, retries };
}
