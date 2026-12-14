import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdminSession } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { getAllBrandConfigs } from '@/app/lib/brand';
import { deleteUserAndCleanupReferences } from '@/lib/user-deletion';

export const dynamic = 'force-dynamic';

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  const claimsOrResponse = await requireSuperAdminSession(request);
  if (claimsOrResponse instanceof NextResponse) return claimsOrResponse;

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const { userId: rawUserId } = await params;
  const targetUserId = decodeURIComponent(rawUserId || '').trim();

  const client = await clientPromise;
  const db = client.db();
  const brandConfigs = await getAllBrandConfigs();

  const result = await deleteUserAndCleanupReferences(db, {
    targetUserId,
    callerSub: claimsOrResponse.sub,
    callerEmail: claimsOrResponse.email,
    brandConfigs,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json(result);
}
