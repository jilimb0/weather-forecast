import { describe, expect, it } from 'vitest';
import {
  buildAlertWebhookPayload,
  compareCityAnomalies,
  evaluateAlertRules,
} from '../src/b2b-alerts.js';

describe('b2b-alerts', () => {
  it('ranks city anomalies by absolute delta and identifies hottest/coldest extremes', () => {
    const result = compareCityAnomalies([
      { city: 'Tbilisi', tempC: 24, baselineTempC: 18 },
      { city: 'Batumi', tempC: 15, baselineTempC: 16 },
      { city: 'Berlin', tempC: -4, baselineTempC: 4 },
    ]);

    expect(result.ranked.map((r) => r.city)).toEqual(['Berlin', 'Tbilisi', 'Batumi']);
    expect(result.hottestAnomaly?.city).toBe('Tbilisi');
    expect(result.hottestAnomaly?.deltaC).toBe(6);
    expect(result.coldestAnomaly?.city).toBe('Berlin');
    expect(result.coldestAnomaly?.deltaC).toBe(-8);
  });

  it('evaluates gt, lt, and abs_gt alert rules and builds webhook payload', () => {
    const snapshot = {
      city: 'Berlin',
      tempC: -4,
      baselineTempC: 4,
      windKph: 65,
      precipMm: 2,
    };

    const alerts = evaluateAlertRules(snapshot, [
      { id: 'r-temp', metric: 'tempDeltaC', operator: 'abs_gt', threshold: 5, severity: 'critical' },
      { id: 'r-wind', metric: 'windKph', operator: 'gt', threshold: 50, severity: 'warn' },
      { id: 'r-rain', metric: 'precipMm', operator: 'lt', threshold: 1, severity: 'info' },
    ]);

    expect(alerts).toHaveLength(2);
    expect(alerts.map((a) => a.ruleId)).toEqual(['r-temp', 'r-wind']);

    const payload = buildAlertWebhookPayload('Berlin', alerts, '2026-12-20T12:00:00.000Z');
    expect(payload).toEqual({
      schema: 'weather-forecast/b2b-alert@1',
      city: 'Berlin',
      generatedAt: '2026-12-20T12:00:00.000Z',
      highestSeverity: 'critical',
      alertCount: 2,
      alerts,
    });
  });

  it('returns empty results for empty snapshots or empty rules', () => {
    expect(compareCityAnomalies([])).toEqual({
      ranked: [],
      hottestAnomaly: null,
      coldestAnomaly: null,
    });
    expect(evaluateAlertRules({ city: 'X', tempC: 10, baselineTempC: 10 }, [])).toEqual([]);
  });
});
