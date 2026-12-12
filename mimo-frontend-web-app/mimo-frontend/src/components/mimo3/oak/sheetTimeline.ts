/**
 * When each physical sheet leaves the MIMO 3.0 slit, in ms after the printer accepted the job (`sentToPrinterAt`).
 *
 * The printers report their page counter only when the whole job is done, so sheets are paced from timings
 * measured on the real machines (listener logs, 2026-12-12):
 *   - Brother HL-L2440DW (B&W, right side): 1 sheet single-sided out 14.7 s after acceptance on SV-003; the same
 *     model on SV-002 adds ~1-2 s per extra sheet. Double-sided: 1 sheet 22.4 s on SV-003, ~4 s per extra sheet
 *     on SV-002 (5 sheets 37.5 s, 11 sheets 61.5 s).
 *   - Epson L3350 (colour, left side): 1 sheet 14.5-14.7 s on SV-003; the Pi itself allows 14 s per colour sheet.
 * When the printer confirms the job, any sheet not yet shown comes out quickly so the count always ends exact.
 * If the printer is slower than the model, the last sheet waits half-out at the slit until it confirms.
 */
export interface LaneTiming {
  /** First sheet fully out, ms after the printer accepted the job. */
  first: number;
  /** Gap between sheets. */
  every: number;
  /** How long a sheet takes to come out of the slit (laser: quick; inkjet: slow, it advances as it prints). */
  emerge: number;
}

export const TIMING: Record<'bw' | 'bwDuplex' | 'colour' | 'demo', LaneTiming> = {
  bw: { first: 15000, every: 2000, emerge: 1200 },
  bwDuplex: { first: 22000, every: 4000, emerge: 1600 },
  colour: { first: 14000, every: 14000, emerge: 9000 },
  demo: { first: 1600, every: 1500, emerge: 1000 },
};

/** A sheet that is fully out drops onto the stack below over this long. */
export const DROP_MS = 700;

/** Exit time of every sheet. `confirmedAt` (ms after the anchor) is when the printer reported the job finished. */
export function exitTimes(count: number, timing: LaneTiming, confirmedAt: number | null): number[] {
  const planned = Array.from({ length: Math.max(0, count) }, (_, i) => timing.first + i * timing.every);
  if (confirmedAt === null) return planned;
  const late = planned.filter((t) => t > confirmedAt).length;
  const gap = late ? Math.min(350, Math.max(120, 4000 / late)) : 0;
  let k = 0;
  return planned.map((t) => (t > confirmedAt ? confirmedAt + 250 + gap * k++ : t));
}

export interface LaneState {
  /** Sheets already on the stack. */
  landed: number;
  /** Sheet coming out of the slit now: frac 0 = hidden, 1 = fully out. */
  emerging: { index: number; frac: number } | null;
  /** Sheet falling onto the stack now: frac 0 = just left, 1 = landed. */
  dropping: { index: number; frac: number } | null;
}

/**
 * Where every sheet is at time `t`. Without the printer's confirmation (`confirmed` false) the last sheet stops
 * half-out instead of landing, so the screen never shows the job finished before the printer says so.
 */
export function laneState(t: number, exits: number[], timing: LaneTiming, confirmed: boolean): LaneState {
  let landed = 0;
  let emerging: LaneState['emerging'] = null;
  let dropping: LaneState['dropping'] = null;
  const last = exits.length - 1;
  for (let i = 0; i < exits.length; i++) {
    const exit = exits[i];
    const gap = i === 0 ? timing.first : exit - exits[i - 1];
    const emergeFor = Math.max(150, Math.min(timing.emerge, gap * 0.9));
    if (i === last && !confirmed) {
      if (t > exit - emergeFor) emerging = { index: i, frac: Math.min(0.55, (t - (exit - emergeFor)) / emergeFor) };
      continue;
    }
    if (t >= exit + DROP_MS) landed++;
    else if (t >= exit) dropping = { index: i, frac: (t - exit) / DROP_MS };
    else if (t > exit - emergeFor && !emerging) emerging = { index: i, frac: (t - (exit - emergeFor)) / emergeFor };
  }
  return { landed, emerging, dropping };
}

/** Sheets fully out of the printer at time `t` (for the "N of M" counter). */
export function sheetsOut(t: number, exits: number[], confirmed: boolean): number {
  const n = exits.filter((e) => t >= e).length;
  return confirmed ? n : Math.min(n, Math.max(0, exits.length - 1));
}
