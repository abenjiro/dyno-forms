import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/db';
import { getCurrentUser } from '@/lib/auth';
import { encryptPackedSecret } from '@/lib/secrets-vault';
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
 * GET /api/integrations/[id]
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: 'Invalid integration target ID' }, { status: 400 });
    }

    const target = await prisma.integrationTarget.findUnique({
      where: { id },
      include: {
        organization: { select: { id: true, name: true, slug: true } },
        group: { select: { id: true, name: true, slug: true } },
        form: { select: { id: true, title: true, slug: true } },
        _count: { select: { deliveryLogs: true } },
      },
    });

    if (!target) {
      return NextResponse.json({ error: 'Integration target not found' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      target: {
        ...sanitizeTarget(target),
        deliveryLogsCount: target._count.deliveryLogs,
      },
    });
  } catch (err: any) {
    console.error('[IntegrationsAPI] GET [id] failed:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to fetch integration target' },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/integrations/[id]
 * Updates an existing Integration Target.
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: 'Invalid integration target ID' }, { status: 400 });
    }

    const existing = await prisma.integrationTarget.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: 'Integration target not found' }, { status: 404 });
    }

    const body = await request.json();
    const updateData: any = {};

    if (body.name !== undefined) {
      if (!body.name || typeof body.name !== 'string' || !body.name.trim()) {
        return NextResponse.json({ error: 'Name cannot be empty' }, { status: 400 });
      }
      updateData.name = body.name.trim();
    }

    if (body.targetUrl !== undefined) {
      if (!body.targetUrl || typeof body.targetUrl !== 'string' || !body.targetUrl.trim()) {
        return NextResponse.json({ error: 'Target URL cannot be empty' }, { status: 400 });
      }
      const ssrfCheck = validateUrlForSsrf(body.targetUrl.trim());
      if (!ssrfCheck.allowed) {
        return NextResponse.json(
          { error: `Invalid or unsafe target URL: ${ssrfCheck.reason}` },
          { status: 400 }
        );
      }
      updateData.targetUrl = body.targetUrl.trim();
    }

    if (body.httpMethod !== undefined) {
      updateData.httpMethod = ['POST', 'PUT', 'PATCH'].includes(body.httpMethod?.toUpperCase())
        ? body.httpMethod.toUpperCase()
        : 'POST';
    }

    if (body.authType !== undefined) {
      updateData.authType = body.authType as IntegrationAuthType;
    }

    if (body.authHeaderKey !== undefined) {
      updateData.authHeaderKey = body.authHeaderKey ? body.authHeaderKey.trim() : null;
    }

    if (body.authSecret !== undefined) {
      if (body.authSecret === null || body.authSecret === '') {
        updateData.authSecret = null;
      } else if (
        typeof body.authSecret === 'string' &&
        body.authSecret.trim() &&
        !body.authSecret.includes('••••')
      ) {
        updateData.authSecret = encryptPackedSecret(body.authSecret.trim());
      }
    }

    if (body.customHeaders !== undefined) {
      updateData.customHeaders = body.customHeaders;
    }

    if (body.payloadTemplate !== undefined) {
      updateData.payloadTemplate = body.payloadTemplate;
    }

    if (body.batchTemplate !== undefined) {
      updateData.batchTemplate = body.batchTemplate;
    }

    if (body.triggerMode !== undefined) {
      updateData.triggerMode = body.triggerMode as IntegrationTriggerMode;
    }

    if (body.batchScheduleHour !== undefined) {
      updateData.batchScheduleHour = Number(body.batchScheduleHour) || 0;
    }

    if (body.maxRetries !== undefined) {
      updateData.maxRetries = Number(body.maxRetries) || 3;
    }

    if (body.isActive !== undefined) {
      updateData.isActive = Boolean(body.isActive);
    }

    if (body.scope !== undefined) {
      updateData.scope = body.scope as IntegrationScope;
      if (body.scope === 'global') {
        updateData.groupId = null;
        updateData.formId = null;
      } else if (body.scope === 'group' && body.groupId) {
        updateData.groupId = body.groupId;
        updateData.formId = null;
      } else if (body.scope === 'form' && body.formId) {
        updateData.formId = body.formId;
      }
    }

    const updated = await prisma.integrationTarget.update({
      where: { id },
      data: updateData,
    });

    return NextResponse.json({
      success: true,
      target: sanitizeTarget(updated),
      message: 'Integration target updated successfully.',
    });
  } catch (err: any) {
    console.error('[IntegrationsAPI] PUT [id] failed:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to update integration target' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/integrations/[id]
 */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: 'Invalid integration target ID' }, { status: 400 });
    }

    const target = await prisma.integrationTarget.findUnique({ where: { id } });
    if (!target) {
      return NextResponse.json({ error: 'Integration target not found' }, { status: 404 });
    }

    await prisma.integrationTarget.delete({ where: { id } });

    return NextResponse.json({
      success: true,
      message: `Integration target "${target.name}" deleted successfully.`,
    });
  } catch (err: any) {
    console.error('[IntegrationsAPI] DELETE [id] failed:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to delete integration target' },
      { status: 500 }
    );
  }
}
