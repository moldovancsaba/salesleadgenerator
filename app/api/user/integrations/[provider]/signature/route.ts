import { NextRequest, NextResponse } from 'next/server';
import { resolveSessionFromIdToken } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { updateUserConnectionSignature } from '@/app/lib/integration-store';
import { isKnownProvider, isMailboxProvider, type IntegrationProvider } from '@/lib/integration-connections';

// Issue 388: Self-service endpoint for a logged-in rep to save or clear a custom
// plain-text email signature on a connected personal mailbox (e.g. Microsoft Outlook).
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ provider: string }> }
) {
  const { provider: providerParam } = await params;
  if (!isKnownProvider(providerParam) || !isMailboxProvider(providerParam)) {
    return NextResponse.json({ error: 'Signature storage is only supported for personal mailbox providers' }, { status: 400 });
  }

  const claims = await resolveSessionFromIdToken(request.cookies.get('sso_id_token')?.value);
  if (!claims) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const body = await request.json().catch(() => ({}));
  const connectionId = typeof body.id === 'string' ? body.id.trim() : '';
  const signatureText = typeof body.signatureText === 'string' ? body.signatureText.slice(0, 4000) : '';

  if (!connectionId) {
    return NextResponse.json({ error: 'Connection id is required' }, { status: 400 });
  }

  const client = await clientPromise;
  const updated = await updateUserConnectionSignature(
    client.db(),
    claims.sub,
    providerParam as IntegrationProvider,
    connectionId,
    signatureText
  );

  if (!updated) {
    return NextResponse.json({ error: 'Connection not found' }, { status: 404 });
  }

  return NextResponse.json({
    ok: true,
    id: connectionId,
    signatureText: signatureText.trim(),
    signatureSyncedAt: new Date().toISOString(),
  });
}

export const dynamic = 'force-dynamic';
