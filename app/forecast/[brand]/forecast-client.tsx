'use client';
import { formatSafeDateTime } from '@/lib/format-date';

import { useState, useEffect, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Box, Title, Text, Paper, SimpleGrid, Group, TextInput, NumberInput, Loader, Button, Stack, SegmentedControl } from '@mantine/core';
import { StatusBadge, LabelTag, InlineAlert, MetricCard, MissingDataPrompt } from '@sovereignsquad/gds-core/client';
import { AdminSelect, AdminDataTable, AdminResourceEmptyState, AdminFormStatus } from '@sovereignsquad/gds-admin/client';
import { IconDownload } from '@tabler/icons-react';
import { CALIBRATABLE_STAGES } from '@/lib/win-rate-calibration';
import type { CurrencyCode } from '@/app/lib/brand';
import { PERIOD_TYPES, isValidPeriod } from '@/lib/quota';
import type { PeriodType } from '@/lib/quota';
import {
  INSPECTION_WINDOWS,
  BUCKET_LABELS,
  type InspectionWindowDays,
  type InspectionMovementBucket,
  type PipelineInspectionReport,
  type InspectionLeadRow,
} from '@/lib/pipeline-inspection';
import {
  FORECAST_CATEGORIES,
  FORECAST_CATEGORY_LABEL,
  type ForecastCategory,
  type CategoryBreakdownEntry,
  type CategoryDealSummary,
} from '@/lib/forecast-category';

type ConcentrationRisk = {
  topLeadId: string;
  topLeadName: string;
  topLeadValue: number;
  percentOfTotal: number;
  threshold: number;
  topN: number;
  atRisk: boolean;
};

type Coverage = {
  target: number;
  targetPeriod: 'monthly' | 'quarterly' | 'annual';
  targetCurrency: CurrencyCode;
  weightedPipeline: number;
  ratio: number;
  benchmark: 'below' | 'in_range' | 'above' | 'unset';
  currencyMismatch: boolean;
};

type Forecast = {
  pipeline?: Record<string, { leads: number; participants: number; rawRevenue: number; probability: number; weightedRevenue: number; probabilitySource?: 'static' | 'calibrated'; concentrationRisk?: ConcentrationRisk | null }>;
  totalWeightedRevenue?: number;
  concentrationRisk?: ConcentrationRisk | null;
  coverage?: Coverage | null;
  calibration?: { mode: 'static' | 'calibrated'; lastComputedAt: string | null } | null;
  byTier?: Record<string, { leads: number; participants: number; revenue: number }>;
  byModel?: Record<string, { leads: number; revenue: number }>;
  totals?: { revenue: number; participants: number };
  byCompany?: Array<{ company: string; leads: number; currency: string; upfrontEur: number; monthlyEur: number; annualFeeEur: number; revenueSharePercent: number; discountPercent: number; estimatedAnnualValueEur: number }>;
  totalEstimatedAnnualValueEur?: number;
  // Forecast categories (issue #204) — additive; totalWeightedRevenue above
  // (the existing stage-weighted total) is never replaced by this.
  categoryWeightedRevenue?: number;
  byCategory?: Record<ForecastCategory, CategoryBreakdownEntry>;
  categoryWeightsUsed?: Record<ForecastCategory, number>;
};

const FORECAST_CATEGORY_ORDER: ForecastCategory[] = ['pipeline', 'best_case', 'commit', 'closed', 'omitted'];

type StageStat = { sampleSize: number; wonCount: number; lostCount: number; rate: number; confidence: 'ok' | 'insufficient' };
type WinRatesResponse = { tenantId: string; brand: string; computedAt: string | null; windowDays: number | null; minSampleSize: number; stages: Record<string, StageStat> };
type CalibrationSettings = { mode: 'static' | 'calibrated'; minSampleSize: number; windowDays: number | null };
type CalibrationRow = { stage: string; staticRate: number; calibrated: StageStat; source: 'static' | 'calibrated' };

type TicketSizeCalibrationGroup = {
  tier: string;
  method: 'tier_band' | 'per_unit';
  sampleSize: number;
  meanAbsoluteError: number;
  medianAbsoluteError: number;
  meanPercentError: number;
  medianPercentError: number;
  confidence: 'ok' | 'insufficient';
};
type TicketSizeCalibrationResponse = {
  tenantId: string;
  brand: string;
  computedAt: string;
  minSampleSize: number;
  groups: TicketSizeCalibrationGroup[];
  wonWithoutEstimate: number;
  wonWithoutActual: number;
};

const DEFAULT_CALIBRATION_SETTINGS: CalibrationSettings = { mode: 'static', minSampleSize: 20, windowDays: null };

type QuotaAttainment = {
  userId: string;
  period: string;
  periodType: PeriodType;
  quotaAmount: number | null;
  currency: string | null;
  attained: number;
  leadCount: number;
  attainmentPercent: number | null;
};

function currentMonthPeriod(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

const COVERAGE_BENCHMARK_LABEL: Record<Coverage['benchmark'], string> = {
  below: 'Below healthy range',
  in_range: 'Healthy coverage',
  above: 'Above healthy range',
  unset: 'Currency mismatch',
};

const COVERAGE_BENCHMARK_TREND: Record<Coverage['benchmark'], 'positive' | 'negative' | 'neutral'> = {
  below: 'negative',
  in_range: 'positive',
  above: 'neutral',
  unset: 'neutral',
};

type Props = {
  brand: string;
  label: string;
};

export function ForecastClient({ brand, label }: Props) {
  const [data, setData] = useState<Forecast | null>(null);
  const [loading, setLoading] = useState(true);
  const [weights, setWeights] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [calibrationSettings, setCalibrationSettings] = useState<CalibrationSettings>(DEFAULT_CALIBRATION_SETTINGS);
  const [winRates, setWinRates] = useState<WinRatesResponse | null>(null);
  const [winRatesLoading, setWinRatesLoading] = useState(true);
  const [winRatesError, setWinRatesError] = useState<string | null>(null);
  const [savingCalibrationMode, setSavingCalibrationMode] = useState(false);
  const [ticketSizeCalibration, setTicketSizeCalibration] = useState<TicketSizeCalibrationResponse | null>(null);
  const [ticketSizeCalibrationLoading, setTicketSizeCalibrationLoading] = useState(true);
  const [ticketSizeCalibrationError, setTicketSizeCalibrationError] = useState<string | null>(null);

  // Quota attainment (issue #204) — callerRole/callerSsoUserId reused from
  // the same brand-scoped /api/leads/assignable-users endpoint
  // app/detail.tsx's Assignment picker already relies on, rather than a new
  // round-trip. The admin-only "Set quota" form is only ever RENDERED (not
  // merely disabled) when callerRole === 'admin' — CLAUDE.md Rule 7: a
  // control a non-admin could see but that would always 403 on click is a
  // live-looking-but-non-functional control, not just an unauthorized one.
  const [assignableUsers, setAssignableUsers] = useState<Array<{ ssoUserId: string; email: string; name?: string }>>([]);
  const [callerRole, setCallerRole] = useState<'admin' | 'user' | null>(null);
  const [callerSsoUserId, setCallerSsoUserId] = useState<string | null>(null);
  const [quotaPeriodType, setQuotaPeriodType] = useState<PeriodType>('monthly');
  const [quotaPeriod, setQuotaPeriod] = useState<string>(currentMonthPeriod());
  const [quotaUserId, setQuotaUserId] = useState<string>('');
  const [attainment, setAttainment] = useState<QuotaAttainment | null>(null);
  const [attainmentLoading, setAttainmentLoading] = useState(false);
  const [attainmentError, setAttainmentError] = useState<string | null>(null);
  const [quotaAmountInput, setQuotaAmountInput] = useState<number | ''>('');
  const [savingQuota, setSavingQuota] = useState(false);
  const [quotaSaveError, setQuotaSaveError] = useState<string | null>(null);

  const router = useRouter();
  const searchParams = useSearchParams();
  const initialTab = searchParams.get("tab") || "overview";
  const [activeTab, setActiveTab] = useState<"overview" | "waterfall" | "categories" | "winrates">(
    ["overview", "waterfall", "categories", "winrates"].includes(initialTab)
      ? (initialTab as "overview" | "waterfall" | "categories" | "winrates")
      : "overview"
  );

  const handleTabChange = useCallback((newTab: string) => {
    setActiveTab(newTab as any);
    const params = new URLSearchParams(window.location.search);
    params.set("tab", newTab);
    router.replace("?" + params.toString(), { scroll: false });
  }, [router]);

  // Pipeline Inspection & Deal Movement Waterfall (issue #277)
  const [inspectionDays, setInspectionDays] = useState<InspectionWindowDays>(30);
  const [inspection, setInspection] = useState<PipelineInspectionReport | null>(null);
  const [inspectionLoading, setInspectionLoading] = useState(true);
  const [inspectionError, setInspectionError] = useState<string | null>(null);
  const [selectedBucket, setSelectedBucket] = useState<InspectionMovementBucket | 'all'>('all');

  // Forecast Category Drill-Down (issue #285)
  const [selectedForecastCategory, setSelectedForecastCategory] = useState<ForecastCategory | null>(null);

  const loadForecast = useCallback(async (brandKey: string) => {
    setLoading(true);
    setError(null);
    try {
      // Issue #147 — this page's own tenantId has always equalled brandKey
      // itself (not lib/tenant.ts's generic 'default'); previously written
      // as `brandKey === 'cogmap' ? 'cogmap' : 'seyu'`, which silently
      // mapped any brand other than 'cogmap' to 'seyu' — wrong for a third
      // brand. Equivalent for both existing brands, correct for any brand.
      const tenantId = brandKey;
      const [boardRes, settingsRes] = await Promise.all([
        fetch(`/api/boards/${encodeURIComponent(brandKey)}?tenantId=${encodeURIComponent(tenantId)}`),
        fetch('/api/settings'),
      ]);

      if (!boardRes.ok) throw new Error(`Board API: ${boardRes.status}`);
      if (!settingsRes.ok) throw new Error(`Settings API: ${settingsRes.status}`);

      const boardJson = await boardRes.json();
      const settingsJson = await settingsRes.json();

      if (boardJson.error) throw new Error(boardJson.error);

      setData(boardJson.forecast || null);
      setWeights(settingsJson.weights || {});
      setCalibrationSettings(settingsJson.calibration || DEFAULT_CALIBRATION_SETTINGS);
    } catch (err: any) {
      setError(err?.message || 'Load failed');
    } finally {
      setLoading(false);
    }
  }, []);

  // Computed client-side from already-fetched data isn't possible here — win
  // rates require their own aggregation over outcomelogs — but this never
  // blocks the rest of the page: a failed/slow win-rates fetch surfaces its
  // own AdminFormStatus in the calibration panel while every other panel on
  // this page renders normally from loadForecast's own data.
  const loadWinRates = useCallback(async (brandKey: string) => {
    setWinRatesLoading(true);
    setWinRatesError(null);
    try {
      // Issue #147 — this page's own tenantId has always equalled brandKey
      // itself (not lib/tenant.ts's generic 'default'); previously written
      // as `brandKey === 'cogmap' ? 'cogmap' : 'seyu'`, which silently
      // mapped any brand other than 'cogmap' to 'seyu' — wrong for a third
      // brand. Equivalent for both existing brands, correct for any brand.
      const tenantId = brandKey;
      const res = await fetch(`/api/win-rates?brand=${encodeURIComponent(brandKey)}&tenantId=${encodeURIComponent(tenantId)}`);
      if (!res.ok) throw new Error(`Win-rates API: ${res.status}`);
      const json = await res.json();
      if (json.error) throw new Error(json.error);
      setWinRates(json);
    } catch (err: any) {
      setWinRatesError(err?.message || 'Load failed');
    } finally {
      setWinRatesLoading(false);
    }
  }, []);

  // Same independent-panel contract as loadWinRates above (issue #56): a
  // failed/slow fetch here surfaces its own AdminFormStatus in this one
  // panel, never blocking the rest of the page.
  const loadTicketSizeCalibration = useCallback(async (brandKey: string) => {
    setTicketSizeCalibrationLoading(true);
    setTicketSizeCalibrationError(null);
    try {
      // Issue #147 — this page's own tenantId has always equalled brandKey
      // itself (not lib/tenant.ts's generic 'default'); previously written
      // as `brandKey === 'cogmap' ? 'cogmap' : 'seyu'`, which silently
      // mapped any brand other than 'cogmap' to 'seyu' — wrong for a third
      // brand. Equivalent for both existing brands, correct for any brand.
      const tenantId = brandKey;
      const res = await fetch(`/api/ticket-size-calibration?brand=${encodeURIComponent(brandKey)}&tenantId=${encodeURIComponent(tenantId)}`);
      if (!res.ok) throw new Error(`Ticket-size calibration API: ${res.status}`);
      const json = await res.json();
      if (json.error) throw new Error(json.error);
      setTicketSizeCalibration(json);
    } catch (err: any) {
      setTicketSizeCalibrationError(err?.message || 'Load failed');
    } finally {
      setTicketSizeCalibrationLoading(false);
    }
  }, []);

  const loadInspection = useCallback(async (brandKey: string, days: InspectionWindowDays) => {
    setInspectionLoading(true);
    setInspectionError(null);
    try {
      const tenantId = brandKey;
      const res = await fetch(
        `/api/forecast/inspection?brand=${encodeURIComponent(brandKey)}&tenantId=${encodeURIComponent(tenantId)}&days=${days}`
      );
      if (!res.ok) throw new Error(`Pipeline inspection API: ${res.status}`);
      const json = await res.json();
      if (json.error) throw new Error(json.error);
      setInspection(json.inspection || null);
    } catch (err: any) {
      setInspectionError(err?.message || 'Load failed');
    } finally {
      setInspectionLoading(false);
    }
  }, []);

  useEffect(() => {
    loadForecast(brand);
    loadWinRates(brand);
    loadTicketSizeCalibration(brand);
  }, [brand, loadForecast, loadWinRates, loadTicketSizeCalibration]);

  useEffect(() => {
    loadInspection(brand, inspectionDays);
  }, [brand, inspectionDays, loadInspection]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/leads/assignable-users?brand=${encodeURIComponent(brand)}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`Failed to load users (${res.status})`))))
      .then((json) => {
        if (cancelled) return;
        setAssignableUsers(Array.isArray(json.users) ? json.users : []);
        setCallerRole(json.callerRole ?? null);
        setCallerSsoUserId(json.callerSsoUserId ?? null);
        setQuotaUserId((prev) => prev || json.callerSsoUserId || '');
      })
      .catch(() => {
        if (!cancelled) { setAssignableUsers([]); setCallerRole(null); setCallerSsoUserId(null); }
      });
    return () => { cancelled = true; };
  }, [brand]);

  const loadAttainment = useCallback(async (brandKey: string, userId: string, period: string, periodType: PeriodType) => {
    if (!userId || !isValidPeriod(period, periodType)) { setAttainment(null); return; }
    setAttainmentLoading(true);
    setAttainmentError(null);
    try {
      const res = await fetch(`/api/quota/${encodeURIComponent(brandKey)}/attainment?userId=${encodeURIComponent(userId)}&period=${encodeURIComponent(period)}&periodType=${periodType}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `Attainment API: ${res.status}`);
      setAttainment(json.attainment);
      setQuotaAmountInput(typeof json.attainment?.quotaAmount === 'number' ? json.attainment.quotaAmount : '');
    } catch (err: any) {
      setAttainmentError(err?.message || 'Load failed');
      setAttainment(null);
    } finally {
      setAttainmentLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAttainment(brand, quotaUserId, quotaPeriod, quotaPeriodType);
  }, [brand, quotaUserId, quotaPeriod, quotaPeriodType, loadAttainment]);

  const saveQuotaTarget = async () => {
    if (quotaAmountInput === '' || !quotaUserId) return;
    setSavingQuota(true);
    setQuotaSaveError(null);
    try {
      const res = await fetch(`/api/quota/${encodeURIComponent(brand)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: quotaUserId,
          period: quotaPeriod,
          periodType: quotaPeriodType,
          amount: quotaAmountInput,
          currency: attainment?.currency || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `Save failed: ${res.status}`);
      await loadAttainment(brand, quotaUserId, quotaPeriod, quotaPeriodType);
    } catch (err: any) {
      setQuotaSaveError(err?.message || 'Save failed');
    } finally {
      setSavingQuota(false);
    }
  };

  const handleCalibrationModeChange = async (value: string | null) => {
    if (value !== 'static' && value !== 'calibrated') return;
    const next: CalibrationSettings = { ...calibrationSettings, mode: value };
    setCalibrationSettings(next);
    setSavingCalibrationMode(true);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ calibration: next }),
      });
      if (!res.ok) throw new Error(`Save failed: ${res.status}`);
      await res.json().catch(() => ({}));
      // The board's pipeline probabilities depend on calibration.mode — reload
      // so probability/probabilitySource reflect the new mode immediately.
      await loadForecast(brand);
    } catch (err: any) {
      console.error('Calibration mode save failed:', err);
    } finally {
      setSavingCalibrationMode(false);
    }
  };

  const saveWeights = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ weights }),
      });
      if (!res.ok) throw new Error(`Save failed: ${res.status}`);
      await res.json().catch(() => ({}));
    } catch (err: any) {
      console.error('Weights save failed:', err);
    } finally {
      setSaving(false);
    }
  };

  const downloadCsv = () => {
    // Issue #111: brand was never actually sent, so the server (which
    // hardcoded 'cogmap' regardless) always exported CogMap's data
    // regardless of which brand's page this button was clicked from.
    // tenantId has always literally equalled brand itself (same as this
    // file's other fetches above) -- previously a 2-brand ternary that
    // silently sent 'seyu' for DVSC (found in a 2026-08-02 doc audit,
    // missed by the #147 DVSC-onboarding sweep that fixed the other three).
    const tenantId = brand;
    const url = `/api/forecast/export?format=csv&brand=${encodeURIComponent(brand)}&tenantId=${encodeURIComponent(tenantId)}`;
    window.open(url, '_blank');
  };

  if (loading) {
    return (
      <Box px={{ base: 'sm', sm: 'md', md: 'lg' }} py="md" w="100%">
        <Group justify="center"><Loader /></Group>
      </Box>
    );
  }

  if (error || !data) {
    return (
      <Box px={{ base: 'sm', sm: 'md', md: 'lg' }} py="md" w="100%">
        <Title order={3}>Forecast unavailable</Title>
        {error ? <Text c="red">Last error: {error}</Text> : <Text c="dimmed">No forecast data available.</Text>}
      </Box>
    );
  }

  const isSeyu = brand === 'seyu';
  const pipelineColumns = Object.keys(data.pipeline || {});

  return (
    <Box px={{ base: 'sm', sm: 'md', md: 'lg' }} py="md" w="100%" style={{ flex: 1, minWidth: 0 }}>
      {/* Compact Application Header matching Contacts reference */}
      <Group justify="space-between" align="center" wrap="wrap" gap="sm" mb="md">
        <div>
          <Group gap="xs" align="center">
            <Title order={2} style={{ fontSize: '1.5rem', fontWeight: 700, margin: 0 }}>{label + ' Forecast'}</Title>
            {data.totalWeightedRevenue !== undefined && (
              <LabelTag
                tone="info"
                size="md"
                label={`${Math.round(data.totalWeightedRevenue).toLocaleString()} weighted pipeline`}
              />
            )}
          </Group>
          <Text size="xs" c="dimmed" mt={2}>
            Weighted pipeline, coverage ratio, quota attainment, and stage calibration.
          </Text>
        </div>
        <Button
          size="xs"
          variant="default"
          leftSection={<IconDownload size={14} />}
          onClick={downloadCsv}
        >
          Export CSV
        </Button>
      </Group>

      {data.concentrationRisk?.atRisk && (
        <div style={{ marginBottom: 16 }}>
          <InlineAlert
            title="Concentration risk"
            message={`${Math.round(data.concentrationRisk.percentOfTotal * 100)}% of weighted pipeline value is in ${data.concentrationRisk.topN === 1 ? 'one deal' : `the top ${data.concentrationRisk.topN} deals`} — "${data.concentrationRisk.topLeadName}" alone is $${Math.round(data.concentrationRisk.topLeadValue).toLocaleString()}. Threshold: ${Math.round(data.concentrationRisk.threshold * 100)}%.`}
            severity="warning"
          />
        </div>
      )}

            {/* Segmented Tab Navigation Bar */}
      <SegmentedControl
        value={activeTab}
        onChange={handleTabChange}
        data={[
          { label: "Overview & Quota", value: "overview" },
          { label: `Deal Movement Waterfall (${inspectionDays}d)`, value: "waterfall" },
          { label: "Forecast Categories", value: "categories" },
          { label: "Stage Win Rates & Calibration", value: "winrates" },
        ]}
        fullWidth
        mb="lg"
        size="sm"
        radius="md"
        color="blue"
      />
      {/* TAB 1: OVERVIEW & QUOTA */}
      {activeTab === "overview" && (
        <Stack gap="lg">
          <Paper withBorder p="md" radius="md" mb="lg">
        <Title order={4} mb="xs">Pipeline Coverage</Title>
        {!data.coverage ? (
          <MissingDataPrompt
            title="No revenue target set"
            description="Set a revenue target in Company Setup to see how the weighted pipeline forecast covers it."
          />
        ) : (
          <Stack gap="sm">
            <MetricCard
              label="Coverage ratio"
              value={`${data.coverage.ratio.toFixed(1)}x`}
              description={`${data.coverage.targetCurrency}${data.coverage.weightedPipeline.toLocaleString()} weighted pipeline vs. ${data.coverage.targetCurrency}${data.coverage.target.toLocaleString()} ${data.coverage.targetPeriod} target`}
              trend={{ label: COVERAGE_BENCHMARK_LABEL[data.coverage.benchmark], tone: COVERAGE_BENCHMARK_TREND[data.coverage.benchmark] }}
            />
            {data.coverage.currencyMismatch && (
              <Text size="xs" c="orange">
                Target is set in {data.coverage.targetCurrency} but this brand&apos;s pipeline is forecast in a different currency — no automatic conversion is applied. Update the target currency in Company Setup to compare accurately.
              </Text>
            )}
          </Stack>
        )}
      </Paper>
          {isSeyu ? (
        <Paper withBorder p="md" radius="md" mb="lg">
          <Title order={4}>Pricing by Company</Title>
          <Text size="xs" c="dimmed" mb="sm">Annualized value = max(annual fee, monthly × 12 + upfront).</Text>
          {!data.byCompany || data.byCompany.length === 0 ? (
            <Text c="dimmed">No company-specific pricing stored yet.</Text>
          ) : (
            <SimpleGrid cols={{ base: 1, md: 2, lg: 3 }} mt="sm">
              {(data.byCompany || []).map((row) => (
                <Paper key={row.company} withBorder p="sm" radius="sm">
                  <Group justify="space-between">
                    <Text fw={600}>{row.company}</Text>
                    <LabelTag tone="neutral" size="xs" label={row.currency} />
                  </Group>
                  <Text size="xs" c="dimmed">{row.leads} leads</Text>
                  <SimpleGrid cols={{ base: 2 }} spacing="xs" mt="xs">
                    <Text size="xs">Upfront</Text>
                    <Text size="xs" fw={600}>{row.upfrontEur.toLocaleString()}</Text>
                    <Text size="xs">Monthly</Text>
                    <Text size="xs" fw={600}>{row.monthlyEur.toLocaleString()}</Text>
                    <Text size="xs">Annual fee</Text>
                    <Text size="xs" fw={600}>{row.annualFeeEur.toLocaleString()}</Text>
                    <Text size="xs">Revenue share</Text>
                    <Text size="xs" fw={600}>{row.revenueSharePercent}%</Text>
                    <Text size="xs">Discount</Text>
                    <Text size="xs" fw={600}>{row.discountPercent}%</Text>
                    <Text size="xs">Est. annual</Text>
                    <Text size="xs" fw={700}>{row.estimatedAnnualValueEur.toLocaleString()}</Text>
                  </SimpleGrid>
                </Paper>
              ))}
            </SimpleGrid>
          )}
          <Group justify="space-between" mt="md">
            <Text fw={700}>Total estimated annual value</Text>
            <Text fw={700}>{((data.totalEstimatedAnnualValueEur || 0) as number).toLocaleString()}</Text>
          </Group>
        </Paper>
      ) : (
        <SimpleGrid cols={{ base: 1, md: 2, lg: 3 }} mb="lg">
          <Paper withBorder p="md" radius="md">
            <Title order={4}>Pipeline</Title>
            {pipelineColumns.map((col) => {
              const raw = data.pipeline![col];
              if (!raw) return null;
              return (
                <Group key={col} justify="space-between" py={4} style={{ borderBottom: '1px solid var(--mantine-color-gray-3)' }}>
                  <div>
                    <Text fw={500}>{col}</Text>
                    <Text size="xs" c="dimmed">{raw.leads} leads · {raw.participants} participants</Text>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <Text fw={700}>${raw.weightedRevenue.toLocaleString()}</Text>
                    <Text size="xs" c="dimmed">{Math.round(raw.probability * 100)}% · raw ${raw.rawRevenue.toLocaleString()}</Text>
                    {raw.concentrationRisk?.atRisk && (
                      <StatusBadge
                        status="warning"
                        aria-label={`Concentration risk: ${Math.round(raw.concentrationRisk.percentOfTotal * 100)} percent of this column's raw value is in ${raw.concentrationRisk.topLeadName}`}
                      >
                        {Math.round(raw.concentrationRisk.percentOfTotal * 100)}% in {raw.concentrationRisk.topN === 1 ? '1 deal' : `${raw.concentrationRisk.topN} deals`}
                      </StatusBadge>
                    )}
                  </div>
                </Group>
              );
            })}
            <Group justify="space-between" mt="sm">
              <Text fw={700}>Total weighted</Text>
              <Text fw={700}>${(data.totalWeightedRevenue || 0).toLocaleString()}</Text>
            </Group>
          </Paper>

          <Paper withBorder p="md" radius="md">
            <Title order={4}>By Tier</Title>
            {Object.entries(data.byTier || {}).map(([tier, row]) => (
              <Group key={tier} justify="space-between" py={4} style={{ borderBottom: '1px solid var(--mantine-color-gray-3)' }}>
                <div>
                  <Text fw={500} tt="capitalize">{tier}</Text>
                  <Text size="xs" c="dimmed">{row.leads} leads · {row.participants} participants</Text>
                </div>
                <Text fw={700}>${row.revenue.toLocaleString()}</Text>
              </Group>
            ))}
          </Paper>

          <Paper withBorder p="md" radius="md">
            <Title order={4}>By Model</Title>
            {Object.entries(data.byModel || {}).map(([model, row]) => (
              <Group key={model} justify="space-between" py={4} style={{ borderBottom: '1px solid var(--mantine-color-gray-3)' }}>
                <div>
                  <Text fw={500} tt="capitalize">{model.replace('_', ' ')}</Text>
                  <Text size="xs" c="dimmed">{row.leads} leads</Text>
                </div>
                <Text fw={700}>${row.revenue.toLocaleString()}</Text>
              </Group>
            ))}
            <Group justify="space-between" mt="sm">
              <Text fw={700}>Total ARR</Text>
              <Text fw={700}>${(data.totals?.revenue || 0).toLocaleString()}</Text>
            </Group>
            <Group justify="space-between">
              <Text c="dimmed">Participants</Text>
              <Text c="dimmed">{(data.totals?.participants || 0).toLocaleString()}</Text>
            </Group>
          </Paper>
        </SimpleGrid>
      )}
          <Paper withBorder p="md" radius="md">
        <Title order={4} mb="xs">Pipeline Weights</Title>
        <Text size="xs" c="dimmed" mb="sm">Close probability per stage.</Text>
        <SimpleGrid cols={{ base: 2, md: 3, lg: 6 }}>
          {pipelineColumns.map((col) => (
            <TextInput
              key={col}
              label={col}
              value={String(Math.round((weights[col] ?? 0) * 100))}
              onChange={(e) => {
                const num = Number(e.target.value);
                if (!Number.isNaN(num)) {
                  setWeights((prev) => ({ ...prev, [col]: Math.max(0, Math.min(100, num)) / 100 }));
                }
              }}
              type="number"
              min={0}
              max={100}
            />
          ))}
        </SimpleGrid>
        <Button mt="sm" size="xs" onClick={saveWeights} loading={saving}>
          Save weights
        </Button>
      </Paper>
          <Paper withBorder p="md" radius="md" mt="lg">
        <Title order={4} mb="xs">Quota Attainment</Title>
        <Text size="xs" c="dimmed" mb="sm">
          Real closed-won revenue (assigned leads only) against a quota target for the selected period.
        </Text>
        <Group gap="xs" align="flex-end" mb="sm">
          <AdminSelect
            name="quotaPeriodType"
            label="Period type"
            data={PERIOD_TYPES.map((pt) => ({ value: pt, label: pt.charAt(0).toUpperCase() + pt.slice(1) }))}
            value={quotaPeriodType}
            onChange={(value: string | null) => {
              if (!value) return;
              const pt = value as PeriodType;
              setQuotaPeriodType(pt);
              setQuotaPeriod(pt === 'monthly' ? currentMonthPeriod() : pt === 'annual' ? String(new Date().getUTCFullYear()) : `${new Date().getUTCFullYear()}-Q${Math.floor(new Date().getUTCMonth() / 3) + 1}`);
            }}
          />
          <TextInput
            label="Period"
            description={quotaPeriodType === 'monthly' ? 'YYYY-MM' : quotaPeriodType === 'quarterly' ? 'YYYY-QN' : 'YYYY'}
            value={quotaPeriod}
            onChange={(e) => setQuotaPeriod(e?.target?.value ?? e?.currentTarget?.value ?? '')}
            error={!isValidPeriod(quotaPeriod, quotaPeriodType) ? 'Invalid period format' : undefined}
          />
          {callerRole === 'admin' && (
            <AdminSelect
              name="quotaUser"
              label="Rep"
              data={assignableUsers.map((u) => ({ value: u.ssoUserId, label: u.name ? `${u.name} (${u.email})` : u.email }))}
              value={quotaUserId}
              onChange={(value: string | null) => { if (value) setQuotaUserId(value); }}
            />
          )}
        </Group>

        {attainmentLoading && <Loader size="sm" />}
        {attainmentError && <AdminFormStatus state="error" title="Couldn't load quota attainment" description={attainmentError} />}
        {!attainmentLoading && !attainmentError && attainment && (
          <SimpleGrid cols={{ base: 2, md: 4 }} mb="sm">
            <div>
              <Text size="xs" c="dimmed">Attained</Text>
              <Text fw={700}>${attainment.attained.toLocaleString()}</Text>
            </div>
            <div>
              <Text size="xs" c="dimmed">Quota</Text>
              <Text fw={700}>{attainment.quotaAmount !== null ? `$${attainment.quotaAmount.toLocaleString()}` : 'Not set'}</Text>
            </div>
            <div>
              <Text size="xs" c="dimmed">% to quota</Text>
              <Text fw={700}>{attainment.attainmentPercent !== null ? `${attainment.attainmentPercent}%` : '—'}</Text>
            </div>
            <div>
              <Text size="xs" c="dimmed">Deals closed</Text>
              <Text fw={700}>{attainment.leadCount}</Text>
            </div>
          </SimpleGrid>
        )}

        {callerRole === 'admin' && (
          <Group gap="xs" align="flex-end" mt="sm">
            <NumberInput
              label="Set quota amount"
              value={quotaAmountInput}
              onChange={(value) => setQuotaAmountInput(typeof value === 'number' ? value : '')}
              min={0}
            />
            <Button size="xs" onClick={saveQuotaTarget} loading={savingQuota} disabled={quotaAmountInput === '' || !isValidPeriod(quotaPeriod, quotaPeriodType)}>
              Save quota
            </Button>
          </Group>
        )}
        {quotaSaveError && <AdminFormStatus state="error" title="Quota save failed" description={quotaSaveError} />}
      </Paper>
        </Stack>
      )}
      {/* TAB 2: DEAL MOVEMENT WATERFALL */}
      {activeTab === "waterfall" && (
        <Box>
          <Paper withBorder p="md" radius="md" mb="lg">
        <Group justify="space-between" align="flex-start" mb="sm" wrap="wrap">
          <div>
            <Title order={4}>Pipeline Inspection &amp; Deal Movement Waterfall</Title>
            <Text size="xs" c="dimmed">
              Track net pipeline flow over the selected period: New Pipeline, Stage Advanced, Stage Regressed, Closed Won, Closed Lost, and Slipped / Stale deals.
            </Text>
          </div>
          <Group gap={6}>
            {INSPECTION_WINDOWS.map((w) => (
              <Button
                key={w}
                size="compact-xs"
                variant={inspectionDays === w ? 'filled' : 'default'}
                onClick={() => setInspectionDays(w)}
              >
                Last {w}d
              </Button>
            ))}
          </Group>
        </Group>

        {inspectionError ? (
          <AdminFormStatus state="error" title="Couldn't load pipeline inspection" description={inspectionError} />
        ) : inspectionLoading ? (
          <AdminFormStatus state="loading" title="Loading pipeline movement waterfall" />
        ) : !inspection ? (
          <AdminResourceEmptyState
            title="No movement data"
            description="Pipeline movement metrics will appear once leads enter or transition across stages."
          />
        ) : (
          <Stack gap="md">
            <SimpleGrid cols={{ base: 2, sm: 3, md: 6 }} spacing="xs">
              {(['new', 'advanced', 'regressed', 'won', 'lost', 'slipped'] as InspectionMovementBucket[]).map((bKey) => {
                const summary = inspection.buckets[bKey];
                const isSelected = selectedBucket === bKey;
                const tone: 'positive' | 'negative' | 'neutral' =
                  bKey === 'new' || bKey === 'advanced' || bKey === 'won'
                    ? 'positive'
                    : bKey === 'regressed' || bKey === 'lost' || bKey === 'slipped'
                      ? 'negative'
                      : 'neutral';
                return (
                  <Paper
                    key={bKey}
                    withBorder
                    p="xs"
                    radius="sm"
                    style={{
                      cursor: 'pointer',
                      borderColor: isSelected ? 'var(--mantine-color-indigo-6)' : 'var(--gds-border-card)',
                      backgroundColor: 'var(--gds-bg-card)',
                    }}
                    onClick={() => setSelectedBucket((prev) => (prev === bKey ? 'all' : bKey))}
                  >
                    <Group justify="space-between" align="center" mb={4}>
                      <Text size="xs" fw={600} c="dimmed">
                        {summary.label}
                      </Text>
                      <StatusBadge
                        status={tone === 'positive' ? 'success' : tone === 'negative' ? 'warning' : 'neutral'}
                        size="xs"
                      >
                        {summary.count}
                      </StatusBadge>
                    </Group>
                    <Text fw={700} size="sm">
                      {Math.round(summary.totalValue).toLocaleString()}
                    </Text>
                  </Paper>
                );
              })}
            </SimpleGrid>

            <Group justify="space-between" align="center" wrap="wrap">
              <Group gap="xs">
                <LabelTag
                  tone={inspection.netPipelineDeltaValue >= 0 ? 'success' : 'warning'}
                  size="sm"
                  label={`Net Pipeline Delta: ${inspection.netPipelineDeltaValue >= 0 ? '+' : ''}${Math.round(inspection.netPipelineDeltaValue).toLocaleString()} (${inspection.netPipelineDeltaCount >= 0 ? '+' : ''}${inspection.netPipelineDeltaCount} deals)`}
                />
                {selectedBucket !== 'all' && (
                  <Button size="compact-xs" variant="subtle" onClick={() => setSelectedBucket('all')}>
                    Show all buckets ({inspection.movements.length})
                  </Button>
                )}
              </Group>
              <Text size="xs" c="dimmed">
                Click any bucket card above to filter the drill-down table.
              </Text>
            </Group>

            {(() => {
              const filteredRows =
                selectedBucket === 'all'
                  ? inspection.movements
                  : inspection.movements.filter((m) => m.bucket === selectedBucket);
              if (filteredRows.length === 0) {
                return (
                  <Text size="xs" c="dimmed">
                    No deals in this movement category over the last {inspection.windowDays} days.
                  </Text>
                );
              }
              return (
                <AdminDataTable<InspectionLeadRow>
                  rows={filteredRows.slice(0, 25)}
                  caption={`Deal movements over last ${inspection.windowDays} days`}
                  columns={[
                    { key: 'entityName', header: 'Deal / Organization', rowHeader: true, width: 220, accessor: (r) => r.entityName },
                    {
                      key: 'bucket',
                      header: 'Category',
                      width: 150,
                      accessor: (r) => (
                        <StatusBadge
                          status={
                            r.bucket === 'won' || r.bucket === 'new' || r.bucket === 'advanced'
                              ? 'success'
                              : r.bucket === 'slipped' || r.bucket === 'regressed'
                                ? 'warning'
                                : 'danger'
                          }
                          size="xs"
                        >
                          {BUCKET_LABELS[r.bucket]}
                        </StatusBadge>
                      ),
                    },
                    {
                      key: 'transition',
                      header: 'Stage Transition',
                      width: 180,
                      accessor: (r) =>
                        r.bucket === 'slipped'
                          ? `${r.toStage} (${r.staleDays ?? 0}d idle)`
                          : r.fromStage
                            ? `${r.fromStage} → ${r.toStage}`
                            : `Created in ${r.toStage}`,
                    },
                    {
                      key: 'value',
                      header: 'Value',
                      numeric: true,
                      width: 120,
                      accessor: (r) => (r.value > 0 ? `${r.currency} ${Math.round(r.value).toLocaleString()}` : '—'),
                    },
                    {
                      key: 'owner',
                      header: 'Owner',
                      width: 160,
                      accessor: (r) => r.assignedToEmail || 'Unassigned',
                    },
                  ]}
                  getRowKey={(r) => `${r.leadId}:${r.bucket}`}
                />
              );
            })()}
          </Stack>
        )}
      </Paper>
        </Box>
      )}
      {/* TAB 3: FORECAST CATEGORIES */}
      {activeTab === "categories" && (
        <Box>
          {data.byCategory && (
        <Paper withBorder p="md" radius="md" mb="lg">
          <Group justify="space-between" align="flex-start" mb="xs">
            <div>
              <Title order={4}>Forecast Category</Title>
              <Text size="xs" c="dimmed">
                Rep-editable Pipeline / Best Case / Commit / Closed / Omitted view, shown alongside the stage-weighted
                total above — an additive second lens on the same leads, not a replacement. Click a category to inspect its deals.
              </Text>
            </div>
            <div style={{ textAlign: 'right' }}>
              <Text size="xs" c="dimmed">Category-weighted total</Text>
              <Text fw={700} size="lg">${(data.categoryWeightedRevenue || 0).toLocaleString()}</Text>
            </div>
          </Group>
          <SimpleGrid cols={{ base: 2, sm: 3, md: 5 }}>
            {FORECAST_CATEGORY_ORDER.map((cat) => {
              const row = data.byCategory?.[cat];
              if (!row) return null;
              const isSelected = selectedForecastCategory === cat;
              return (
                <Paper
                  key={cat}
                  withBorder
                  p="xs"
                  radius="sm"
                  style={{
                    cursor: 'pointer',
                    borderColor: isSelected ? 'var(--mantine-color-indigo-6)' : undefined,
                    backgroundColor: isSelected ? 'var(--mantine-color-indigo-0)' : undefined,
                    transition: 'border-color 150ms ease, background-color 150ms ease',
                  }}
                  onClick={() => setSelectedForecastCategory(isSelected ? null : cat)}
                >
                  <Group justify="space-between" wrap="nowrap" mb={2}>
                    <Text size="xs" fw={isSelected ? 700 : 500} c={isSelected ? 'indigo' : 'dimmed'}>
                      {FORECAST_CATEGORY_LABEL[cat]}
                    </Text>
                    {cat === 'omitted' && (
                      <LabelTag size="xs" tone="neutral" label="Weight 0%" />
                    )}
                  </Group>
                  <Text fw={700} size="md">${row.weightedRevenue.toLocaleString()}</Text>
                  <Text size="xs" c="dimmed">
                    {row.leads} leads · raw ${row.rawRevenue.toLocaleString()}
                    {row.weight !== null ? ` · ${Math.round(row.weight * 100)}%` : ''}
                  </Text>
                  <Text size="xs" c={isSelected ? 'indigo' : 'dimmed'} mt={4}>
                    {isSelected ? 'Hide deals ▲' : 'View deals ▼'}
                  </Text>
                </Paper>
              );
            })}
          </SimpleGrid>

          {selectedForecastCategory && data.byCategory?.[selectedForecastCategory] && (
            <Box mt="md" pt="md" style={{ borderTop: '1px solid var(--mantine-color-gray-3)' }}>
              <Group justify="space-between" mb="xs">
                <div>
                  <Group gap="xs" align="center">
                    <Title order={5}>
                      {FORECAST_CATEGORY_LABEL[selectedForecastCategory]} Deals
                    </Title>
                    <LabelTag
                      size="xs"
                      tone="info"
                      label={`${data.byCategory[selectedForecastCategory].deals?.length || 0} top deals`}
                    />
                  </Group>
                  <Text size="xs" c="dimmed">
                    Top deals contributing to {FORECAST_CATEGORY_LABEL[selectedForecastCategory]}.
                    {selectedForecastCategory === 'omitted' && ' These deals are excluded from category-weighted revenue.'}
                  </Text>
                </div>
                <Button
                  size="xs"
                  variant="subtle"
                  color="gray"
                  onClick={() => setSelectedForecastCategory(null)}
                >
                  Close drill-down
                </Button>
              </Group>

              {(!data.byCategory[selectedForecastCategory].deals || data.byCategory[selectedForecastCategory].deals.length === 0) ? (
                <MissingDataPrompt
                  title={`No deals in ${FORECAST_CATEGORY_LABEL[selectedForecastCategory]}`}
                  description="No deals are currently assigned or mapped to this forecast category."
                />
              ) : (
                <AdminDataTable<CategoryDealSummary>
                  rows={data.byCategory[selectedForecastCategory].deals!}
                  caption={`${FORECAST_CATEGORY_LABEL[selectedForecastCategory]} deals`}
                  columns={[
                    {
                      key: 'name',
                      header: 'Deal Name',
                      rowHeader: true,
                      width: 240,
                      accessor: (r) => (
                        <Box>
                          <Text fw={600} size="sm">{r.name}</Text>
                          {r.overridden && (
                            <Text size="xs" c="indigo">Manual Category Override</Text>
                          )}
                        </Box>
                      ),
                    },
                    {
                      key: 'stage',
                      header: 'Stage',
                      width: 130,
                      accessor: (r) => (
                        <StatusBadge
                          size="xs"
                          status={r.stage === 'WON' ? 'success' : r.stage === 'LOST' ? 'danger' : 'neutral'}
                        >
                          {r.stage}
                        </StatusBadge>
                      ),
                    },
                    {
                      key: 'value',
                      header: 'Deal Value',
                      numeric: true,
                      width: 140,
                      accessor: (r) => `$${r.value.toLocaleString()}`,
                    },
                    {
                      key: 'weightedValue',
                      header: 'Weighted Value',
                      numeric: true,
                      width: 140,
                      accessor: (r) => `$${r.weightedValue.toLocaleString()}`,
                    },
                    {
                      key: 'overridden',
                      header: 'Assignment',
                      width: 130,
                      accessor: (r) => (
                        <LabelTag
                          size="xs"
                          tone={r.overridden ? 'info' : 'neutral'}
                          label={r.overridden ? 'Overridden' : 'Stage Default'}
                        />
                      ),
                    },
                  ]}
                  getRowKey={(r) => r.id || `${r.name}-${r.stage}-${r.value}`}
                />
              )}
            </Box>
          )}
        </Paper>
      )}
        </Box>
      )}
      {/* TAB 4: STAGE WIN RATES & CALIBRATION */}
      {activeTab === "winrates" && (
        <Stack gap="lg">
          <Paper withBorder p="md" radius="md" mb="lg">
        <Group justify="space-between" align="flex-start" mb="xs" wrap="wrap">
          <div>
            <Title order={4}>Forecast Calibration</Title>
            <Text size="xs" c="dimmed">
              Calibrated rates use each stage&apos;s actual WON/LOST history (min. {calibrationSettings.minSampleSize} closed deals) instead of the hand-picked defaults below. A stage without enough closed deals always keeps its static rate, even in calibrated mode.
            </Text>
          </div>
          <AdminSelect
            name="calibration-mode"
            label="Mode"
            value={calibrationSettings.mode}
            onChange={handleCalibrationModeChange}
            data={[
              { value: 'static', label: 'Static (hand-picked)' },
              { value: 'calibrated', label: 'Calibrated (from outcomes)' },
            ]}
            disabled={savingCalibrationMode}
            state={savingCalibrationMode ? 'loading' : 'idle'}
            style={{ minWidth: 240 }}
          />
        </Group>

        {winRatesError ? (
          <AdminFormStatus state="error" title="Couldn't load calibration data" description={winRatesError} />
        ) : winRatesLoading ? (
          <AdminFormStatus state="loading" title="Loading calibration data" />
        ) : !winRates || CALIBRATABLE_STAGES.every((stage) => (winRates.stages[stage]?.sampleSize ?? 0) === 0) ? (
          <AdminResourceEmptyState
            title="No closed deals yet"
            description="Calibration needs at least one WON or LOST outcome per stage. Once leads close, this table fills in automatically."
          />
        ) : (
          <>
            <AdminDataTable<CalibrationRow>
              rows={CALIBRATABLE_STAGES.filter((stage) => winRates.stages[stage]).map((stage) => ({
                stage,
                staticRate: weights[stage] ?? 0,
                calibrated: winRates.stages[stage],
                source: data.pipeline?.[stage]?.probabilitySource || 'static',
              }))}
              caption="Static vs. calibrated close probability per stage"
              columns={[
                { key: 'stage', header: 'Stage', rowHeader: true, width: 140 },
                { key: 'staticRate', header: 'Static', numeric: true, width: 100, accessor: (row) => `${Math.round(row.staticRate * 100)}%` },
                { key: 'calibratedRate', header: 'Calibrated', numeric: true, width: 120, accessor: (row) => `${Math.round(row.calibrated.rate * 100)}%` },
                { key: 'sample', header: 'Sample (won/total)', numeric: true, width: 160, accessor: (row) => `${row.calibrated.wonCount}/${row.calibrated.sampleSize}` },
                {
                  key: 'confidence',
                  header: 'Confidence',
                  width: 160,
                  accessor: (row) => (
                    <StatusBadge
                      status={row.calibrated.confidence === 'ok' ? 'success' : 'warning'}
                      aria-label={
                        row.calibrated.confidence === 'ok'
                          ? `Sufficient sample size: ${row.calibrated.sampleSize} closed deals`
                          : `Insufficient sample size: only ${row.calibrated.sampleSize} closed deals, needs ${calibrationSettings.minSampleSize}`
                      }
                    >
                      {row.calibrated.confidence === 'ok' ? 'Sufficient data' : 'Insufficient data'}
                    </StatusBadge>
                  ),
                },
                { key: 'source', header: 'Used in forecast', width: 160, accessor: (row) => (row.source === 'calibrated' ? 'Calibrated' : 'Static') },
              ]}
              getRowKey={(row) => row.stage}
            />
            {winRates.computedAt && (
              <Text size="xs" c="dimmed" mt="xs">Last computed {formatSafeDateTime(winRates.computedAt)}</Text>
            )}
          </>
        )}
      </Paper>

      <Paper withBorder p="md" radius="md" mb="lg">
        <Title order={4}>Ticket-Size Calibration</Title>
        <Text size="xs" c="dimmed" mb="xs">
          Compares each closed-won lead&apos;s real contract value (captured in the detail drawer once a lead is WON) against what the ticket-size estimate predicted at the time — issue #79&apos;s engine ships with fixed placeholder assumptions precisely because this data doesn&apos;t exist yet; this table is what eventually replaces them with real figures.
        </Text>

        {ticketSizeCalibrationError ? (
          <AdminFormStatus state="error" title="Couldn't load ticket-size calibration data" description={ticketSizeCalibrationError} />
        ) : ticketSizeCalibrationLoading ? (
          <AdminFormStatus state="loading" title="Loading ticket-size calibration data" />
        ) : !ticketSizeCalibration || ticketSizeCalibration.groups.length === 0 ? (
          <AdminResourceEmptyState
            title="No calibration data yet"
            description="Needs at least one WON lead with both a ticket-size estimate and a real captured deal value. Set the actual deal value in a WON lead's detail drawer to start building this up."
          />
        ) : (
          <>
            <AdminDataTable<TicketSizeCalibrationGroup>
              rows={ticketSizeCalibration.groups}
              caption="Estimate accuracy by size tier and method"
              columns={[
                { key: 'tier', header: 'Size Tier', rowHeader: true, width: 140 },
                { key: 'method', header: 'Method', width: 180, accessor: (row) => (row.method === 'tier_band' ? 'Company-size tier' : 'Per-participant') },
                { key: 'sample', header: 'Sample size', numeric: true, width: 120, accessor: (row) => row.sampleSize },
                { key: 'meanError', header: 'Mean bias', numeric: true, width: 120, accessor: (row) => `${row.meanPercentError > 0 ? '+' : ''}${row.meanPercentError}%` },
                { key: 'medianError', header: 'Median bias', numeric: true, width: 120, accessor: (row) => `${row.medianPercentError > 0 ? '+' : ''}${row.medianPercentError}%` },
                {
                  key: 'confidence',
                  header: 'Confidence',
                  width: 160,
                  accessor: (row) => (
                    <StatusBadge
                      status={row.confidence === 'ok' ? 'success' : 'warning'}
                      aria-label={
                        row.confidence === 'ok'
                          ? `Sufficient sample size: ${row.sampleSize} closed deals`
                          : `Insufficient sample size: only ${row.sampleSize} closed deals, needs ${ticketSizeCalibration.minSampleSize}`
                      }
                    >
                      {row.confidence === 'ok' ? 'Sufficient data' : 'Insufficient data'}
                    </StatusBadge>
                  ),
                },
              ]}
              getRowKey={(row) => `${row.tier}:${row.method}`}
            />
            <Text size="xs" c="dimmed" mt="xs">
              Positive bias = the model underestimates this group (real deals close bigger than predicted) — consider raising the corresponding Sales Settings deal-size band. Negative bias = the model overestimates.
            </Text>
            {(ticketSizeCalibration.wonWithoutEstimate > 0 || ticketSizeCalibration.wonWithoutActual > 0) && (
              <Text size="xs" c="dimmed" mt="xs">
                {ticketSizeCalibration.wonWithoutEstimate > 0 && `${ticketSizeCalibration.wonWithoutEstimate} WON lead(s) had no usable ticket-size estimate when closed. `}
                {ticketSizeCalibration.wonWithoutActual > 0 && `${ticketSizeCalibration.wonWithoutActual} WON lead(s) have an estimate but no actual deal value captured yet.`}
              </Text>
            )}
            <Text size="xs" c="dimmed" mt="xs">Last computed {formatSafeDateTime(ticketSizeCalibration.computedAt)}</Text>
          </>
        )}
      </Paper>
        </Stack>
      )}
</Box>
  );
}
