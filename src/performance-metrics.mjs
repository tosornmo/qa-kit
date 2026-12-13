export const networkProfiles = {
  baseline: { label: "Baseline", latencyMs: 0, downloadMbps: null, uploadMbps: null },
  constrained: { label: "Constrained", latencyMs: 100, downloadMbps: 5, uploadMbps: 1 },
  slow: { label: "Slow", latencyMs: 200, downloadMbps: 2, uploadMbps: 0.5 },
};

export function performanceOptions(profile = "all", repeats = "5") {
  if (profile !== "all" && !Object.hasOwn(networkProfiles, profile)) throw new Error("Unknown performance profile.");
  if (!/^\d+$/.test(String(repeats)) || Number(repeats) < 3 || Number(repeats) > 20) {
    throw new Error("Performance repeats must be an integer from 3 to 20.");
  }
  return { profiles: profile === "all" ? Object.keys(networkProfiles) : [...new Set(["baseline", profile])], repeats: Number(repeats) };
}

export function networkConditions(profile) {
  return {
    offline: false, latency: profile.latencyMs,
    downloadThroughput: profile.downloadMbps === null ? -1 : profile.downloadMbps * 1_000_000 / 8,
    uploadThroughput: profile.uploadMbps === null ? -1 : profile.uploadMbps * 1_000_000 / 8,
  };
}

export function distribution(values) {
  if (!values.length || values.some((value) => typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
    throw new Error("Performance samples must contain finite, non-negative numbers.");
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return {
    samples: sorted.length,
    medianMs: sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
    minMs: sorted[0], maxMs: sorted.at(-1),
  };
}

export function summarizePerformance(samples) {
  const baseline = samples.filter((sample) => sample.profile === "baseline" && sample.state === "passed");
  const metrics = [...new Set(samples.flatMap((sample) => Object.keys(sample.metrics)))];
  return [...new Set(samples.map((sample) => sample.profile))].flatMap((profile) => metrics.flatMap((metric) => {
    const values = samples.filter((sample) => sample.profile === profile && sample.state === "passed")
      .map((sample) => sample.metrics[metric]).filter((value) => value !== undefined);
    if (!values.length) return [];
    const reference = baseline.map((sample) => sample.metrics[metric]).filter((value) => value !== undefined);
    const summary = distribution(values);
    const baselineMedianMs = reference.length ? distribution(reference).medianMs : null;
    return [{ profile, metric, ...summary, baselineMedianMs,
      deltaMs: baselineMedianMs === null ? null : summary.medianMs - baselineMedianMs }];
  }));
}
