import { NextResponse } from 'next/server'
import clientPromise from '../../../../lib/mongodb'
import { requireCronOrApiKey, requireApiKey } from '../../../../lib/api-auth'
import { processWebhookDeliveries } from '../../../lib/webhook-store'
import { runWithCronHeartbeat } from '../../../../lib/cron-heartbeats'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(request: Request) {
  const authError = requireCronOrApiKey(request)
  if (authError) return authError

  if (!process.env.MONGODB_URI) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 })
  }

  try {
    const client = await clientPromise
    const db = client.db()
    const summary = await runWithCronHeartbeat(db, 'webhook-delivery-tick', () => processWebhookDeliveries(db))
    return NextResponse.json({ ranAt: new Date().toISOString(), ...summary })
  } catch (error: any) {
    console.error('[API:admin/webhook-delivery-tick] GET error:', error)
    return NextResponse.json({ error: 'Failed to run webhook delivery tick' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  const authError = requireApiKey(request)
  if (authError) return authError

  if (!process.env.MONGODB_URI) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 })
  }

  try {
    const client = await clientPromise
    const summary = await processWebhookDeliveries(client.db())
    return NextResponse.json({ ranAt: new Date().toISOString(), ...summary })
  } catch (error: any) {
    console.error('[API:admin/webhook-delivery-tick] POST error:', error)
    return NextResponse.json({ error: 'Failed to run webhook delivery tick' }, { status: 500 })
  }
}
