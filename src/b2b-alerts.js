export function compareCityAnomalies(snapshots) {
  if (!Array.isArray(snapshots) || snapshots.length === 0) {
    return {
      ranked: [],
      hottestAnomaly: null,
      coldestAnomaly: null,
    };
  }

  const enriched = snapshots.map((item) => {
    const deltaC = Number((item.tempC - item.baselineTempC).toFixed(2));
    return {
      city: item.city,
      tempC: item.tempC,
      baselineTempC: item.baselineTempC,
      deltaC,
      absDeltaC: Math.abs(deltaC),
      windKph: item.windKph ?? 0,
      precipMm: item.precipMm ?? 0,
    };
  });

  const ranked = [...enriched].sort((a, b) => b.absDeltaC - a.absDeltaC);
  const hottestAnomaly = [...enriched].sort((a, b) => b.deltaC - a.deltaC)[0] ?? null;
  const coldestAnomaly = [...enriched].sort((a, b) => a.deltaC - b.deltaC)[0] ?? null;

  return {
    ranked,
    hottestAnomaly,
    coldestAnomaly,
  };
}

function getMetricValue(snapshot, metric) {
  if (metric === "tempDeltaC") {
    return Number((snapshot.tempC - snapshot.baselineTempC).toFixed(2));
  }
  if (metric === "windKph") {
    return snapshot.windKph ?? 0;
  }
  if (metric === "precipMm") {
    return snapshot.precipMm ?? 0;
  }
  return null;
}

export function evaluateAlertRules(snapshot, rules) {
  if (!Array.isArray(rules) || rules.length === 0) {
    return [];
  }

  const triggered = [];
  for (const rule of rules) {
    const value = getMetricValue(snapshot, rule.metric);
    if (value === null) continue;

    let matched = false;
    if (rule.operator === "gt") matched = value > rule.threshold;
    else if (rule.operator === "lt") matched = value < rule.threshold;
    else if (rule.operator === "abs_gt") matched = Math.abs(value) > rule.threshold;

    if (matched) {
      triggered.push({
        ruleId: rule.id,
        metric: rule.metric,
        operator: rule.operator,
        threshold: rule.threshold,
        actualValue: value,
        severity: rule.severity ?? "warn",
      });
    }
  }

  return triggered;
}

export function buildAlertWebhookPayload(city, alerts, generatedAt = new Date().toISOString()) {
  const highestSeverity = alerts.some((a) => a.severity === "critical")
    ? "critical"
    : alerts.some((a) => a.severity === "warn")
      ? "warn"
      : "info";

  return {
    schema: "weather-forecast/b2b-alert@1",
    city,
    generatedAt,
    highestSeverity,
    alertCount: alerts.length,
    alerts,
  };
}
