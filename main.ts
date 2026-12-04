import * as fs from "node:fs";
import * as path from "node:path";

type Game = {
  id: string;
  visits: number;
  daily_visits: number[];
};

// Growth-factor knots (trend -> factor), fitted to practice data.
// Interpolated in log-space between knots, clamped to the end values outside.
const KNOTS: Array<[number, number]> = [
  [0.3, 0.3],
  [0.7, 0.37],
  [0.9, 0.6],
  [1.1, 0.94],
  [1.3, 1.36],
  [1.6, 2.22],
  [2.0, 5.88],
  [3.0, 8.0],
];

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length;
  if (m === 0) return 0;
  if (m % 2 === 1) return s[(m - 1) / 2];
  return (s[m / 2 - 1] + s[m / 2]) / 2;
}

function mean(xs: number[]): number {
  if (xs.length === 0) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function growthFactor(trend: number): number {
  if (trend <= KNOTS[0][0]) return KNOTS[0][1];
  const last = KNOTS[KNOTS.length - 1];
  if (trend >= last[0]) return last[1];
  for (let i = 0; i < KNOTS.length - 1; i++) {
    const [t0, f0] = KNOTS[i];
    const [t1, f1] = KNOTS[i + 1];
    if (trend >= t0 && trend <= t1) {
      const w = (trend - t0) / (t1 - t0);
      return Math.exp(Math.log(f0) + w * (Math.log(f1) - Math.log(f0)));
    }
  }
  return last[1];
}

// ratio = predicted future daily mean / needed daily mean,
// needed = (100000 - visits) / 30. Higher ratio = likelier breakout.
function ratioOf(g: Game): number {
  const d = g.daily_visits;
  const L = d.length;
  const nz = d.filter((v) => v > 0);
  const n = nz.length;
  if (n === 0) return 0;
  const needed = (100000 - g.visits) / 30;
  if (needed <= 0) return 0;

  // Spike detection: max consecutive-day jump, both days nonzero.
  let jm = 0;
  let si = -1;
  for (let i = 1; i < L; i++) {
    if (d[i - 1] > 0 && d[i] > 0) {
      const r = d[i] / d[i - 1];
      if (r > jm) {
        jm = r;
        si = i;
      }
    }
  }

  let level = 0;
  let trend = 1;
  let young = false;

  if (jm > 3 && si >= 0) {
    // One-day spike: level/trend come from pre-spike days d[0..si-1] only;
    // the spike day and its decaying tail are ignored.
    const pre = d.slice(0, si);
    const preNz = pre.filter((v) => v > 0);
    if (preNz.length >= 6) {
      level = median(pre.slice(pre.length - 3));
      const den = mean(pre.slice(pre.length - 6, pre.length - 3));
      trend = den > 0 ? mean(pre.slice(pre.length - 3)) / den : 1;
    } else if (preNz.length >= 3) {
      level = median(preNz.slice(preNz.length - 3));
      trend = 1;
    } else if (preNz.length >= 1) {
      level = median(preNz);
      trend = 1;
    } else {
      level = 0;
      trend = 1;
    }
  } else if (n >= 5) {
    // Mature game: spike-robust level, recent trend.
    level = median(d.slice(L - 5));
    if (L >= 6) {
      const den = mean(d.slice(L - 6, L - 3));
      trend = den > 0 ? mean(d.slice(L - 3)) / den : 1;
    } else if (L > 3) {
      // Short snapshot: compare the last 3 days against whatever came before.
      const den = mean(d.slice(0, L - 3));
      trend = den > 0 ? mean(d.slice(L - 3)) / den : 1;
    } else {
      trend = 1;
    }
  } else {
    // Young launch: few days of history. Cap the level (a very high launch
    // level is a launch spike that fades), fixed growth, downweighted ratio.
    young = true;
    level = Math.min(mean(nz), 1500);
    trend = n === 1 ? 1 : nz[nz.length - 1] / nz[0];
  }

  const growth = young ? 1.0 : growthFactor(trend);
  let ratio = (level * growth) / needed;
  if (young) ratio *= 0.7;
  return ratio;
}

function main(): void {
  const inDir = process.env.MAKEFUN_INPUT_DIR || "/input";
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  const files = fs.readdirSync(inDir).filter((f) => f.endsWith(".in")).sort();
  if (files.length === 0) return;
  const inFile = files[0];
  const snap = JSON.parse(fs.readFileSync(path.join(inDir, inFile), "utf8"));
  const games: Game[] = snap.games || [];

  // Platform drift R over ALL games: last-3-days total / first-3-days total.
  let first3 = 0;
  let last3 = 0;
  for (const g of games) {
    const d = g.daily_visits || [];
    first3 += d.slice(0, 3).reduce((a, b) => a + b, 0);
    last3 += d.slice(d.length - 3).reduce((a, b) => a + b, 0);
  }
  const R = first3 > 0 ? last3 / first3 : 1;

  const scored = games
    .filter((g) => g.visits < 25000)
    .map((g) => ({ id: g.id, ratio: ratioOf(g) }))
    .sort((a, b) => b.ratio - a.ratio || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  let ranked: string[] = [];
  if (R < 1.09) {
    // Looks like a no-breakout week: empty, unless a game is very strong.
    ranked = scored
      .filter((s) => s.ratio >= 1.2)
      .map((s) => s.id)
      .slice(0, 10);
  } else {
    // Breakout week: threshold 0.45 on viral weeks, else 0.55.
    const thr = R >= 1.4 ? 0.45 : 0.55;
    ranked = scored
      .filter((s) => s.ratio >= thr)
      .map((s) => s.id)
      .slice(0, 10);
    if (ranked.length === 0 && scored.length > 0 && scored[0].ratio >= 0.35) {
      ranked = [scored[0].id];
    }
  }

  fs.mkdirSync(outDir, { recursive: true });
  const base = inFile.replace(/\.in$/, "");
  fs.writeFileSync(path.join(outDir, base + ".out"), JSON.stringify({ ranked }));
}

main();
