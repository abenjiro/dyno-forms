import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/db';
import { getCurrentUser } from '@/lib/auth';
import { encryptPackedSecret, maskSecret } from '@/lib/secrets-vault';
import { validateUrlForSsrf } from '@/lib/ssrf';
import {
  IntegrationScope,
  IntegrationTriggerMode,
  IntegrationAuthType,
} from '@prisma/client';

const isUuid = (val: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);

function sanitizeTarget(target: any) {
  const { authSecret, ...safe } = target;
  return {
    ...safe,
    hasSecret: Boolean(authSecret),
    maskedSecret: authSecret ? '••••••••••••' : null,
  };
}

/**
 * GET /api/integrations
 * Supports hierarchical filtering and effective resolution for forms.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await getCurrentUser();
    const { searchParams } = new URL(request.url);

    const orgIdParam = searchParams.get('orgId') || user?.activeOrg?.id;
    const groupIdParam = searchParams.get('groupId');
    const formIdParam = searchParams.get('formId');
    const scopeParam = searchParams.get('scope') as IntegrationScope | null;
    const effective = searchParams.get('effective') === 'true';
    const includeInactive = searchParams.get('includeInactive') === 'true';

    // 1. Effective resolution mode for a specific form
    if (effective && formIdParam) {
      const form = isUuid(formIdParam)
        ? await prisma.form.findUnique({
            where: { id: formIdParam },
            select: { id: true, orgId: true, groupId: true },
          })
        : await prisma.form.findFirst({
            where: { slug: formIdParam },
            select: { id: true, orgId: true, groupId: true },
          });

      if (!form) {
        return NextResponse.json({ error: 'Form not found' }, { status: 404 });
      }

      // Query Global + Group + Form-specific integrations
      const activeFilter = includeInactive ? {} : { isActive: true };
      const orConditions: any[] = [
        { orgId: form.orgId, scope: 'global' as IntegrationScope, ...activeFilter },
        { formId: form.id, scope: 'form' as IntegrationScope, ...activeFilter },
      ];

      if (form.groupId) {
        orConditions.push({
          groupId: form.groupId,
          scope: 'group' as IntegrationScope,
          ...activeFilter,
        });
      }

      const targets = await prisma.integrationTarget.findMany({
        where: { OR: orConditions },
        orderBy: [{ scope: 'asc' }, { createdAt: 'asc' }],
      });

      return NextResponse.json({
        success: true,
        effective: true,
        formId: form.id,
        targets: targets.map((t) => ({
          ...sanitizeTarget(t),
          inheritedFrom: t.scope,
        })),
      });
    }

    // 2. Standard filtered query
    const where: any = {};

    if (orgIdParam && isUuid(orgIdParam)) {
      where.orgId = orgIdParam;
    }

    if (scopeParam) {
      where.scope = scopeParam;
    }

    if (groupIdParam) {
      where.groupId = groupIdParam === 'null' ? null : groupIdParam;
    }

    if (formIdParam) {
      where.formId = formIdParam === 'null' ? null : formIdParam;
    }

    const targets = await prisma.integrationTarget.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    return NextResponse.json({
      success: true,
      targets: targets.map(sanitizeTarget),
    });
  } catch (err: any) {
    console.error('[IntegrationsAPI] GET failed:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to fetch integration targets' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/integrations
 * Creates a new Integration Target scoped globally, to a group, or to a form.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await getCurrentUser();
    const body = await request.json();

    const {
      name,
      targetUrl,
      scope = 'form',
      orgId = user?.activeOrg?.id,
      groupId,
      formId,
      httpMethod = 'POST',
      authType = 'none',
      authSecret,
      authHeaderKey,
      customHeaders,
      payloadTemplate,
      batchTemplate,
      triggerMode = 'realtime',
      batchScheduleHour = 0,
      maxRetries = 3,
      isActive = true,
    } = body;

    // Validation
    if (!name || typeof name !== 'string' || !name.trim()) {
      return NextResponse.json(
        { error: 'Integration name is required' },
        { status: 400 }
      );
    }

    if (!targetUrl || typeof targetUrl !== 'string' || !targetUrl.trim()) {
      return NextResponse.json(
        { error: 'Target URL is required' },
        { status: 400 }
      );
    }

    // SSRF Validation
    const ssrfCheck = validateUrlForSsrf(targetUrl.trim());
    if (!ssrfCheck.allowed) {
      return NextResponse.json(
        { error: `Invalid or unsafe target URL: ${ssrfCheck.reason}` },
        { status: 400 }
      );
    }

    if (!orgId || !isUuid(orgId)) {
      return NextResponse.json(
        { error: 'A valid organization ID (orgId) is required' },
        { status: 400 }
      );
    }

    // Scope verification
    let resolvedScope: IntegrationScope = 'form';
    if (scope === 'global' || scope === 'group' || scope === 'form') {
      resolvedScope = scope;
    }

    if (resolvedScope === 'group' && (!groupId || !isUuid(groupId))) {
      return NextResponse.json(
        { error: 'groupId is required when scope is "group"' },
        { status: 400 }
      );
    }

    if (resolvedScope === 'form' && (!formId || !isUuid(formId))) {
      return NextResponse.json(
        { error: 'formId is required when scope is "form"' },
        { status: 400 }
      );
    }

    // Encrypt authSecret if supplied
    let encryptedAuthSecret: string | null = null;
    if (authSecret && typeof authSecret === 'string' && authSecret.trim()) {
      encryptedAuthSecret = encryptPackedSecret(authSecret.trim());
    }

    const created = await prisma.integrationTarget.create({
      data: {
        name: name.trim(),
        targetUrl: targetUrl.trim(),
        scope: resolvedScope,
        orgId,
        groupId: resolvedScope === 'group' ? groupId : null,
        formId: resolvedScope === 'form' ? formId : null,
        httpMethod: ['POST', 'PUT', 'PATCH'].includes(httpMethod?.toUpperCase())
          ? httpMethod.toUpperCase()
          : 'POST',
        authType: (authType as IntegrationAuthType) || 'none',
        authSecret: encryptedAuthSecret,
        authHeaderKey: authHeaderKey ? authHeaderKey.trim() : null,
        customHeaders: customHeaders || null,
        payloadTemplate: payloadTemplate || null,
        batchTemplate: batchTemplate || null,
        triggerMode: (triggerMode as IntegrationTriggerMode) || 'realtime',
        batchScheduleHour: Number(batchScheduleHour) || 0,
        maxRetries: Number(maxRetries) || 3,
        isActive: Boolean(isActive),
      },
    });

    return NextResponse.json(
      {
        success: true,
        target: sanitizeTarget(created),
        message: `Integration target "${created.name}" created successfully.`,
      },
      { status: 201 }
    );
  } catch (err: any) {
    console.error('[IntegrationsAPI] POST failed:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to create integration target' },
      { status: 500 }
    );
  }
}
