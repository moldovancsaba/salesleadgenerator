import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';
import { buildApiRequest } from './helpers/api-request';
import { computePipelineInspection, type InspectionLeadInput, type InspectionOutcomeLog } from '../../lib/pipeline-inspection';

// Issue #427: the Forecast page asked for `tenantId=<brand>`, a label no lead has, and showed 0 for every client.

let mongod: MongoMemoryServer;
let db: Db;
const NOW = new Date('2026-12-30T12:00:00.000Z');
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const STAGES = ['DISCOVERED', 'QUALIFIED', 'ENGAGED', 'PROPOSAL', 'WON', 'LOST', 'BACKLOG', undefined, 'OTHER'];

// A fixed spread of every shape the collection holds: dates as dates and as text, values from each source.
function leadAt(i: number): Record<string, unknown> {
  const created = ago((i * 7) % 60);
  const updated = ago((i * 5) % 40);
  return {
    _id: new ObjectId(),
    entity_name: i % 17 === 0 ? '' : `Lead ${i}`,
    ...(i % 10 === 0 ? {} : { tenantId: 'default' }),
    ...(STAGES[i % 9] ? { kanbanColumn: STAGES[i % 9] } : {}),
    createdAt: i % 11 === 0 ? 'not a date' : i % 3 === 0 ? created.toISOString() : created,
    ...(i % 13 === 0 ? {} : { updatedAt: i % 4 === 0 ? updated.toISOString() : updated }),
    ...(i % 6 === 0 ? { deals: [{ value: i }, { value: 'x' }, { value: 5, currency: 'USD' }] } : i % 6 === 1 ? { deals: [] } : {}),
    ...(i % 7 === 0 ? { actualDealValueUsd: i * 3 } : {}),
    ...(i % 2 === 0 ? { ticketSizeEstimate: { expected: i * 2 + 0.5, ...(i % 4 === 0 ? { currency: 'GBP' } : {}), rationale: 'long text' } } : {}),
    ...(i % 5 === 0 ? { estimatedTicketSize: i, assignedToEmail: 'seller@example.com' } : {}),
  };
}

beforeAll(async () => {
  mongod = await startTestMongo();
  db = (await (await import('../../lib/mongodb')).default).db();
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

describe('Forecast page data', () => {
  it('the page never names a tenant of its own', () => {
    const page = readFileSync('app/forecast/[brand]/forecast-client.tsx', 'utf8');
    expect(page).not.toMatch(/tenantId=\$\{/);
    expect(page).not.toMatch(/tenantId = brand/);
  });

  it('counts deal movement in the database exactly as the full read does', async () => {
    const leads = Array.from({ length: 400 }, (_, i) => leadAt(i));
    await db.collection('seyu_leads').insertMany([...leads, { ...leadAt(2), _id: new ObjectId(), tenantId: 'someone-else' }]);
    const logs = leads.filter((_, i) => i % 8 === 0).flatMap((lead, i) => [
      { leadId: String(lead._id), tenantId: 'default', createdAt: ago(20), beforeState: { kanbanColumn: STAGES[i % 4] }, afterState: { kanbanColumn: lead.kanbanColumn ?? 'QUALIFIED', big: 'x'.repeat(500) } },
      { leadId: String(lead._id), tenantId: 'default', createdAt: ago(3), beforeState: { kanbanColumn: 'ENGAGED' }, afterState: { kanbanColumn: 'ENGAGED' } },
    ]);
    logs.push({ leadId: 'not-an-id', tenantId: 'default', createdAt: ago(2), beforeState: { kanbanColumn: 'ENGAGED' }, afterState: { kanbanColumn: 'WON', big: '' } });
    await db.collection('outcomelogs').insertMany(logs);

    const { readPipelineInspection } = await import('../../app/lib/pipeline-inspection-store');
    for (const days of [7, 30, 90] as const) {
      const full = computePipelineInspection(
        leads.map((lead) => ({ ...lead, _id: String(lead._id) })) as unknown as InspectionLeadInput[],
        logs as InspectionOutcomeLog[], days, NOW, 'EUR'
      );
      const light = await readPipelineInspection(db, 'seyu_leads', 'default', days, NOW, 'EUR');
      expect(light.buckets).toEqual(full.buckets);
      expect(light.netPipelineDeltaCount).toBe(full.netPipelineDeltaCount);
      expect(light.netPipelineDeltaValue).toBe(full.netPipelineDeltaValue);
      expect(light.movements).toHaveLength(full.movements.length);
      const plain = (rows: typeof full.movements) => JSON.parse(JSON.stringify(rows)).sort((a: { leadId: string }, b: { leadId: string }) => a.leadId.localeCompare(b.leadId));
      // Rows of equal value and time may be cut differently at the 100th place.
      const last = full.movements[full.movements.length - 1];
      const above = (rows: typeof full.movements) => rows.filter((row) => row.value > last.value);
      expect(plain(above(light.movements))).toEqual(plain(above(full.movements)));
    }
  });

  it('reads the whole forecast in one query whose answer does not grow with the leads', async () => {
    const { computeForecast } = await import('../../app/lib/forecast');
    const leads = Array.from({ length: 200 }, (_, i) => ({
      entity_name: `Deal ${i}`, tenantId: 'default', kanbanColumn: i % 2 === 0 ? 'ENGAGED' : i % 5 === 0 ? 'BACKLOG' : 'QUALIFIED',
      region: 'EU', revenue_model: 'annual', estimated_participants: 1, ticketSizeEstimate: { expected: i },
      ...(i === 100 ? { forecastCategory: 'omitted', forecastCategoryOverriddenBy: 'rep@example.com' } : {}),
    }));
    await db.collection('dvsc_leads').insertMany(leads);
    const answers: unknown[] = [];
    const counted = new Proxy(db, { get: (target, name) => name !== 'collection' ? Reflect.get(target, name) : (collection: string) => {
      const real = target.collection(collection);
      if (collection !== 'dvsc_leads') return real;
      return { aggregate: (stages: object[]) => ({ toArray: async () => { const rows = await real.aggregate(stages).toArray(); answers.push(rows); return rows; } }) };
    } }) as Db;
    const result = await computeForecast(counted, 'dvsc', 'default');

    const worked = leads.filter((lead) => lead.kanbanColumn !== 'BACKLOG');
    const sum = (rows: typeof leads) => rows.reduce((total, lead) => total + lead.ticketSizeEstimate.expected, 0);
    expect(result.totalLeads).toBe(200);
    expect(result.columnCounts).toEqual({ ENGAGED: 100, QUALIFIED: 80, BACKLOG: 20 });
    expect(result.regionCounts).toEqual({ EU: 200 });
    expect(result.forecast!.totals).toEqual({ revenue: sum(worked), participants: worked.length });
    expect(result.forecast!.byModel).toEqual({ annual: { leads: 180, revenue: sum(worked) } });
    expect(result.forecast!.pipeline.ENGAGED).toMatchObject({ leads: 100, rawRevenue: sum(worked.filter((lead) => lead.kanbanColumn === 'ENGAGED')) });
    expect(result.forecast!.pipeline.ENGAGED.concentrationRisk).toMatchObject({ topLeadName: 'Deal 198', topLeadValue: 198 });
    expect(result.forecast!.byCategory.omitted).toMatchObject({ leads: 1, rawRevenue: 100, deals: [{ name: 'Deal 100', overridden: true }] });
    expect(result.forecast!.byCategory.best_case).toMatchObject({ leads: 99 });
    expect(result.forecast!.byCategory.best_case.deals).toHaveLength(25);
    expect(answers).toHaveLength(1);
    expect(JSON.stringify(answers).length).toBeLessThan(10_000);
    await db.collection('dvsc_leads').deleteMany({});
  });

  it('answers with the client leads when no tenant is named', async () => {
    const { GET } = await import('../../app/api/forecast/inspection/route');
    await db.collection('seyu_leads').insertOne({ entity_name: 'New one', tenantId: 'default', kanbanColumn: 'QUALIFIED', createdAt: new Date() });
    const res = await GET(buildApiRequest('/api/forecast/inspection?brand=seyu&days=7'));
    expect(res.status).toBe(200);
    expect((await res.json()).inspection.buckets.new.count).toBeGreaterThan(0);
  });

  it('gives a client the win rates of its own leads only', async () => {
    const mine = new ObjectId();
    const other = new ObjectId();
    await db.collection('outcomelogs').deleteMany({});
    await db.collection('seyu_leads').insertOne({ _id: mine, entity_name: 'Mine', tenantId: 'default', kanbanColumn: 'WON' });
    await db.collection('dvsc_leads').insertOne({ _id: other, entity_name: 'Other', tenantId: 'default', kanbanColumn: 'LOST' });
    await db.collection('outcomelogs').insertMany([
      { leadId: String(mine), tenantId: 'default', createdAt: ago(9), beforeState: {}, afterState: { kanbanColumn: 'PROPOSAL' } },
      { leadId: String(mine), tenantId: 'default', createdAt: ago(5), beforeState: { kanbanColumn: 'PROPOSAL' }, afterState: { kanbanColumn: 'WON' } },
      { leadId: String(other), tenantId: 'default', createdAt: ago(5), beforeState: { kanbanColumn: 'PROPOSAL' }, afterState: { kanbanColumn: 'LOST' } },
    ]);
    // Rates stored before the change hold every client's deals, so they are not reused.
    await db.collection('winrate_calibration').insertOne({ tenantId: 'default', brand: 'seyu', stages: {}, computedAt: new Date(), windowDays: null, minSampleSize: 20 });
    const { getOrRecomputeWinRates } = await import('../../app/lib/win-rate-store');
    const seyu = await getOrRecomputeWinRates(db, 'seyu', 'default', 20, null, new Date());
    const dvsc = await getOrRecomputeWinRates(db, 'dvsc', 'default', 20, null, new Date());
    expect(seyu.stages.PROPOSAL).toMatchObject({ sampleSize: 1, wonCount: 1, lostCount: 0 });
    expect(dvsc.stages.PROPOSAL).toMatchObject({ sampleSize: 1, wonCount: 0, lostCount: 1 });
  });
});
