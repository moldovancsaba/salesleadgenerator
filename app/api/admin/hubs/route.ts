import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdminSession } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { getAllBrandConfigs } from '@/app/lib/brand';
import { HUB_PAUSES, hubExclusionError, loadHubs, normalizeHub, saveHub } from '@/lib/hubs';

// Industry hubs (issue #408): super admin reads and edits hub membership,
// member switches and shared industry words. Same gate as /admin/clients.

export async function GET(request: NextRequest) {
  const claimsOrResponse = await requireSuperAdminSession(request);
  if (claimsOrResponse instanceof NextResponse) return claimsOrResponse;
  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }
  const client = await clientPromise;
  const { hubs, persisted } = await loadHubs(client.db());
  const all = await getAllBrandConfigs();
  const clients = Object.entries(all)
    .map(([slug, config]) => ({ slug, label: config.label, ...(config.hubExcluded ? { hubExcluded: true } : {}) }))
    .sort((a, b) => a.slug.localeCompare(b.slug));
  return NextResponse.json({ hubs, persisted, clients, pauses: HUB_PAUSES });
}

export async function PUT(request: NextRequest) {
  const claimsOrResponse = await requireSuperAdminSession(request);
  if (claimsOrResponse instanceof NextResponse) return claimsOrResponse;
  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }
  const body = await request.json().catch(() => ({}));
  const res = normalizeHub(body);
  if ('error' in res) return NextResponse.json({ error: res.error }, { status: 400 });

  const all = await getAllBrandConfigs();
  const unknown = [res.hub.homeBrand, ...res.hub.members.map((m) => m.brand)].filter((b) => !all[b]);
  if (unknown.length > 0) {
    return NextResponse.json({ error: `Unknown client(s): ${unknown.join(', ')}` }, { status: 400 });
  }

  // Issue #432 — a brand whose config excludes it from hubs can be neither
  // a hub's home nor a member; its data never mixes with another client's.
  const excluded = new Set(Object.entries(all).filter(([, config]) => config.hubExcluded).map(([slug]) => slug));
  const exclusionError = hubExclusionError(res.hub, excluded);
  if (exclusionError) {
    return NextResponse.json({ error: exclusionError }, { status: 400 });
  }

  const client = await clientPromise;
  await saveHub(client.db(), res.hub, claimsOrResponse.email || 'unknown');
  const { hubs, persisted } = await loadHubs(client.db());
  return NextResponse.json({ hubs, persisted, pauses: HUB_PAUSES });
}
