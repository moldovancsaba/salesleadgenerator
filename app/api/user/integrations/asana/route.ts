import { NextRequest, NextResponse } from 'next/server';
import { resolveSessionFromIdToken } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { isIntegrationEncryptionConfigured } from '@/lib/integration-crypto';
import {
  disconnectUserAsana,
  fetchUserAssignedAsanaTasks,
  getSafeUserAsanaConnection,
  isAsanaOAuthConfigured,
  verifyAndSaveAsanaPat,
} from '@/lib/asana-tasks';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest): Promise<NextResponse> {
  const claims = await resolveSessionFromIdToken(request.cookies.get('sso_id_token')?.value);
  if (!claims?.sub) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const client = await clientPromise;
  const db = client.db();
  const includeTasks = new URL(request.url).searchParams.get('includeTasks') === '1';

  const connection = await getSafeUserAsanaConnection(db, claims.sub);
  const summary = includeTasks
    ? await fetchUserAssignedAsanaTasks(db, claims.sub)
    : undefined;

  return NextResponse.json({
    connection,
    oauthConfigured: isAsanaOAuthConfigured(),
    encryptionConfigured: isIntegrationEncryptionConfigured(),
    ...(summary ? { summary } : {}),
  });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const claims = await resolveSessionFromIdToken(request.cookies.get('sso_id_token')?.value);
  if (!claims?.sub) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const body = await request.json().catch(() => ({}));
  const client = await clientPromise;
  const db = client.db();

  if (body.action === 'disconnect') {
    await disconnectUserAsana(db, claims.sub);
    return NextResponse.json({ ok: true, disconnected: true });
  }

  if (!isIntegrationEncryptionConfigured()) {
    return NextResponse.json(
      { error: 'Credential encryption is not configured on the server' },
      { status: 503 }
    );
  }

  const token = typeof body.token === 'string' ? body.token.trim() : '';
  const result = await verifyAndSaveAsanaPat(db, {
    ssoUserId: claims.sub,
    token,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json({
    ok: true,
    connection: result.connection,
  });
}
