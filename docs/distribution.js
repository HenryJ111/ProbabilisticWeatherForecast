"use strict";

// Turns a handful of ensemble values into a smooth probability distribution, using
// kernel density estimation: each member becomes a small bell curve, and the
// distribution is the average of them all.

const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;

const normalDensity = (z) => Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI);

/** Chance that a standard normal value is above z (Abramowitz & Stegun 26.2.17). */
function normalAbove(z) {
  if (z < 0) return 1 - normalAbove(-z);
  const t = 1 / (1 + 0.2316419 * z);
  const series =
    t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return normalDensity(z) * series;
}

function quantile(values, q) {
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * q;
  const below = Math.floor(position);
  const above = Math.ceil(position);
  return sorted[below] + (sorted[above] - sorted[below]) * (position - below);
}

/** Width of each member's bell curve (Silverman's rule of thumb). */
function bandwidth(values, smallest) {
  const average = mean(values);
  const deviation = Math.sqrt(mean(values.map((v) => (v - average) ** 2)));
  const middleHalf = (quantile(values, 0.75) - quantile(values, 0.25)) / 1.34;
  const spread = Math.min(deviation, middleHalf || deviation);
  return Math.max(smallest, 0.9 * spread * values.length ** -0.2);
}

/** Distribution of a temperature in °F. */
function fitTemperature(values) {
  const width = bandwidth(values, 0.3);
  return {
    density: (x) => mean(values.map((v) => normalDensity((x - v) / width))) / width,
    above: (x) => mean(values.map((v) => normalAbove((x - v) / width))),
  };
}

/**
 * Distribution of a rain or snow amount in inches.
 *
 * Members below `measurable` count as no precipitation, so the curve starts at the
 * share of members that have any. The rest are smoothed on a cube-root scale, which
 * suits amounts because small ones are common and large ones are rare.
 */
function fitAmount(values, measurable) {
  const wet = values.filter((v) => v >= measurable).map(Math.cbrt);
  const chance = wet.length / values.length;
  if (!wet.length) return { chance, above: () => 0 };

  const width = bandwidth(wet, 0.05);
  const smoothed = (x) => mean(wet.map((v) => normalAbove((Math.cbrt(x) - v) / width)));
  const start = smoothed(measurable);
  return {
    chance,
    above: (x) => (x <= measurable ? chance : (chance * smoothed(x)) / start),
  };
}

/** Mean of a distribution lying between low and high. */
function meanOf(distribution, low, high) {
  const steps = 2000;
  const size = (high - low) / steps;
  let average = low;
  for (let i = 0; i < steps; i++) average += distribution.above(low + (i + 0.5) * size) * size;
  return average;
}

/** The value between low and high where a density curve is highest. */
function peakOf(distribution, low, high) {
  const steps = 2000;
  let peak = low;
  let highestDensity = 0;
  for (let i = 0; i <= steps; i++) {
    const x = low + ((high - low) * i) / steps;
    const density = distribution.density(x);
    if (density > highestDensity) {
      highestDensity = density;
      peak = x;
    }
  }
  return peak;
}

/** The value that has the given chance of being exceeded. */
function valueAtChance(distribution, chance, low, high) {
  for (let i = 0; i < 50; i++) {
    const middle = (low + high) / 2;
    if (distribution.above(middle) > chance) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}
