"use strict";

// Turns a handful of ensemble values into a smooth probability distribution, using
// kernel density estimation: each member becomes a small bell curve, and the
// distribution is the average of them all. Every value has a weight, which says how much
// it counts in that average.

const sum = (values) => values.reduce((total, v) => total + v, 0);

/** Weighted average of the values, or of some function of them. */
function mean(values, weights, of = (v) => v) {
  let total = 0;
  let weight = 0;
  for (let i = 0; i < values.length; i++) {
    total += weights[i] * of(values[i]);
    weight += weights[i];
  }
  return total / weight;
}

const normalDensity = (z) => Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI);

/** Chance that a standard normal value is above z (Abramowitz & Stegun 26.2.17). */
function normalAbove(z) {
  if (z < 0) return 1 - normalAbove(-z);
  if (z > 7) return 0;
  const t = 1 / (1 + 0.2316419 * z);
  const series =
    t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return normalDensity(z) * series;
}

/**
 * Weighted share of the members' bell curves that is above x. It is the same as using `mean`,
 * but the browser runs a plain loop several times faster, and this takes most of the page's time.
 */
function shareAbove(values, weights, width, x) {
  let total = 0;
  let weight = 0;
  for (let i = 0; i < values.length; i++) {
    total += weights[i] * normalAbove((x - values[i]) / width);
    weight += weights[i];
  }
  return total / weight;
}

/** The value a share q of the way through the weights, from the smallest value to the largest. */
function quantile(values, weights, q) {
  if (values.length === 1) return values[0];
  const order = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
  let passed = 0;
  const middles = order.map((i) => (passed += weights[i]) - weights[i] / 2);
  const target = middles[0] + q * (middles.at(-1) - middles[0]);
  const above = Math.max(1, middles.findIndex((middle) => middle >= target));
  const part = (target - middles[above - 1]) / (middles[above] - middles[above - 1]);
  return values[order[above - 1]] + part * (values[order[above]] - values[order[above - 1]]);
}

/** Width of each member's bell curve (Silverman's rule of thumb). */
function bandwidth(values, weights, smallest) {
  const average = mean(values, weights);
  const deviation = Math.sqrt(mean(values, weights, (v) => (v - average) ** 2));
  const middleHalf = (quantile(values, weights, 0.75) - quantile(values, weights, 0.25)) / 1.34;
  const spread = Math.min(deviation, middleHalf || deviation);
  // How many equally weighted members would say as much. With equal weights, all of them.
  const count = sum(weights) ** 2 / sum(weights.map((w) => w ** 2));
  return Math.max(smallest, 0.9 * spread * count ** -0.2);
}

const SMALLEST_WIDTH = 0.3; // °F

/** Distribution of a temperature in °F. */
function fitTemperature({ values, weights }) {
  const width = bandwidth(values, weights, SMALLEST_WIDTH);
  return {
    mean: mean(values, weights), // the smoothing is even on both sides, so it doesn't move the mean
    density: (x) => mean(values, weights, (v) => normalDensity((x - v) / width)) / width,
    above: (x) => shareAbove(values, weights, width, x),
  };
}

/**
 * Distribution of a rain or snow amount in inches.
 *
 * Members below `measurable` count as no precipitation, so the curve starts at the
 * share of members that have any. The rest are smoothed on a cube-root scale, which
 * suits amounts because small ones are common and large ones are rare.
 */
function fitAmount({ values, weights }, measurable) {
  const isWet = (_, i) => values[i] >= measurable;
  const wet = values.filter(isWet).map(Math.cbrt);
  const wetWeights = weights.filter(isWet);
  const chance = sum(wetWeights) / sum(weights);
  if (!wet.length) return { chance, above: () => 0 };

  const width = bandwidth(wet, wetWeights, 0.05);
  const smoothed = (x) => shareAbove(wet, wetWeights, width, Math.cbrt(x));
  const start = smoothed(measurable);
  return {
    chance,
    above: (x) => (x <= measurable ? chance : (chance * smoothed(x)) / start),
  };
}

/** Mean of a distribution lying between low and high. */
function meanOf(distribution, low, high) {
  const steps = 1000;
  const size = (high - low) / steps;
  let average = low;
  for (let i = 0; i < steps; i++) average += distribution.above(low + (i + 0.5) * size) * size;
  return average;
}

/** The value between low and high where a density curve is highest. */
function peakOf(distribution, low, high) {
  let peak = low;
  let highestDensity = 0;
  const search = (from, to, steps) => {
    for (let i = 0; i <= steps; i++) {
      const x = from + ((to - from) * i) / steps;
      const density = distribution.density(x);
      if (density > highestDensity) {
        highestDensity = density;
        peak = x;
      }
    }
  };
  // First in steps too small to skip over any peak, and then closely around the highest one.
  const steps = Math.ceil((high - low) / (SMALLEST_WIDTH / 2));
  search(low, high, steps);
  search(Math.max(low, peak - SMALLEST_WIDTH / 2), Math.min(high, peak + SMALLEST_WIDTH / 2), 20);
  return peak;
}

/** The value that has the given chance of being exceeded. */
function valueAtChance(distribution, chance, low, high) {
  for (let i = 0; i < 50 && high - low > 1e-6; i++) {
    const middle = (low + high) / 2;
    if (distribution.above(middle) > chance) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}
