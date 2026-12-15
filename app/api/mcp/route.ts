import { NextResponse, type NextRequest } from 'next/server';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { getAllBrandConfigs, resolveBrand } from '@/app/lib/brand';
import { requireApiKey } from '@/lib/api-auth';
import { requireBrandAccessApi } from '@/lib/require-brand-access-api';
import { resolveSessionFromIdToken } from '@/lib/session';
import { getTenantId } from '@/lib/tenant';
import { MCP_TOOLS, executeMcpTool } from '@/lib/mcp/server';

export const dynamic = 'force-dynamic';

async function requireAnyMcpAuth(request: NextRequest): Promise<NextResponse | null> {
  const apiKeyErr = requireApiKey(request);
  if (!apiKeyErr) return null;
  const scopedHeader = request.headers.get('x-api-key')?.trim();
  if (scopedHeader && scopedHeader.startsWith('slg_')) {
    // Allow any valid brand-scoped key on tools/list discovery (issue 373)
    const allBrands = Object.keys(await getAllBrandConfigs());
    for (const candidateBrand of allBrands.length > 0 ? allBrands : ['sport-listing']) {
      const brandErr = await requireBrandAccessApi(request, candidateBrand);
      if (!brandErr) return null;
    }
  }
  const idToken = request.cookies.get('sso_id_token')?.value;
  const claims = await resolveSessionFromIdToken(idToken);
  if (claims) return null;
  return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
}

export async function POST(request: NextRequest) {
  try {
    const rawBody = await request.json().catch(() => null);

    if (!rawBody || typeof rawBody !== 'object') {
      return NextResponse.json(
        { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null },
        { status: 400 }
      );
    }

    const { jsonrpc, id, method, params } = rawBody;

    if (jsonrpc !== '2.0') {
      return NextResponse.json(
        { jsonrpc: '2.0', error: { code: -32600, message: 'Invalid Request: jsonrpc must be "2.0"' }, id: id ?? null },
        { status: 400 }
      );
    }

    // 1. Tool listing — gated behind API key or authenticated session (#364)
    if (method === 'tools/list') {
      const discoveryAuthErr = await requireAnyMcpAuth(request);
      if (discoveryAuthErr) return discoveryAuthErr;

      return NextResponse.json({
        jsonrpc: '2.0',
        result: {
          tools: MCP_TOOLS,
        },
        id,
      });
    }

    // 2. Tool execution — requires authentication & valid brand
    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArguments = params?.arguments || {};

      if (!toolName || typeof toolName !== 'string') {
        return NextResponse.json(
          { jsonrpc: '2.0', error: { code: -32602, message: 'Invalid params: name is required' }, id },
          { status: 400 }
        );
      }

      const brandParam = toolArguments.brand || 'sport-listing';
      const brand = await resolveBrand(brandParam);
      if (!brand) {
        return NextResponse.json(
          {
            jsonrpc: '2.0',
            result: {
              content: [{ type: 'text', text: `Invalid or unknown brand: ${brandParam}` }],
              isError: true,
            },
            id,
          }
        );
      }

      const authError = await requireBrandAccessApi(request, brand);
      if (authError) return authError;

      if (!isMongoConfigured()) {
        return NextResponse.json(
          {
            jsonrpc: '2.0',
            result: {
              content: [{ type: 'text', text: 'Database connection not configured' }],
              isError: true,
            },
            id,
          }
        );
      }

      const tenantId = getTenantId(request);
      const client = await clientPromise;
      const db = client.db();

      const execResult = await executeMcpTool(db, toolName, toolArguments, {
        tenantId,
        actorId: 'mcp-autonomous-agent',
        actorEmail: 'agent@slg.local',
      });

      return NextResponse.json({
        jsonrpc: '2.0',
        result: execResult,
        id,
      });
    }

    return NextResponse.json(
      { jsonrpc: '2.0', error: { code: -32601, message: `Method not found: ${method}` }, id },
      { status: 404 }
    );
  } catch (error: any) {
    console.error('[API:mcp] JSON-RPC error:', error);
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal error', data: error?.message || String(error) },
        id: null,
      },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  const authErr = await requireAnyMcpAuth(request);
  if (authErr) return authErr;

  return NextResponse.json({
    protocol: 'Model Context Protocol (MCP)',
    transport: 'HTTP JSON-RPC 2.0',
    toolsCount: MCP_TOOLS.length,
    tools: MCP_TOOLS,
  });
}
