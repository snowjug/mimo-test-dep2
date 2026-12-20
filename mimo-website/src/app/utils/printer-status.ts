/** One record per physical printer, so a fault in one printer never hides a working one. */
export type PrinterKey = "mimo1" | "mimo2_bw" | "mimo2_color" | "mimo3_bw" | "mimo3_color";
export type PrintMode = "bw" | "color";

export interface PrinterStatus {
  key: PrinterKey;
  kioskId: string;
  machine: string;
  type: PrintMode;
  down: boolean;
  /** Shown to customers when the printer is down. */
  reason: string;
}

/** What GET /api/kiosk-outages returns. `printers` is missing on the older backend. */
export interface OutageResponse {
  mimo1Down?: boolean;
  mimo2BwDown?: boolean;
  mimo2ColorDown?: boolean;
  customNotice?: string;
  printers?: { key: string; down: boolean; reason?: string | null }[];
}

const PRINTERS: Omit<PrinterStatus, "down" | "reason">[] = [
  { key: "mimo1", kioskId: "CV-001", machine: "MIMO 1.0", type: "bw" },
  { key: "mimo2_bw", kioskId: "SV-002", machine: "MIMO 2.0", type: "bw" },
  { key: "mimo2_color", kioskId: "SV-002", machine: "MIMO 2.0", type: "color" },
  { key: "mimo3_bw", kioskId: "SV-003", machine: "MIMO 3.0", type: "bw" },
  { key: "mimo3_color", kioskId: "SV-003", machine: "MIMO 3.0", type: "color" },
];

/** Used when the admin has not typed a reason for that printer. */
const DEFAULT_REASON: Record<PrinterKey, string> = {
  mimo1: "MIMO 1.0 is under maintenance.",
  mimo2_bw: "The black & white printer of MIMO 2.0 has been sent to the company for service.",
  mimo2_color: "The colour printer of MIMO 2.0 is under maintenance.",
  mimo3_bw: "The black & white printer of MIMO 3.0 is under maintenance.",
  mimo3_color: "The colour printer of MIMO 3.0 is under maintenance.",
};

const LEGACY_FLAG: Partial<Record<PrinterKey, "mimo1Down" | "mimo2BwDown" | "mimo2ColorDown">> = {
  mimo1: "mimo1Down",
  mimo2_bw: "mimo2BwDown",
  mimo2_color: "mimo2ColorDown",
};

export const MODE_LABEL: Record<PrintMode, string> = { bw: "Black & white", color: "Colour" };

export function toPrinterStatuses(data: OutageResponse = {}): PrinterStatus[] {
  return PRINTERS.map((p) => {
    const live = data.printers?.find((x) => x.key === p.key);
    const flag = LEGACY_FLAG[p.key];
    return {
      ...p,
      down: live ? Boolean(live.down) : Boolean(flag && data[flag]),
      reason: live?.reason?.trim() || DEFAULT_REASON[p.key],
    };
  });
}

export const isPrinterDown = (list: PrinterStatus[], kioskId: string | null, type: PrintMode) =>
  Boolean(list.find((p) => p.kioskId === kioskId && p.type === type)?.down);

/** True when the machine is known and none of its printers work. */
export const isMachineDown = (list: PrinterStatus[], kioskId: string | null) => {
  const own = list.filter((p) => p.kioskId === kioskId);
  return own.length > 0 && own.every((p) => p.down);
};

/** Machines that can print this mode right now, e.g. ["MIMO 2.0", "MIMO 3.0"]. */
export const workingMachines = (list: PrinterStatus[], type: PrintMode) =>
  list.filter((p) => p.type === type && !p.down).map((p) => p.machine);

export const joinNames = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;

/** "For black & white, please use MIMO 3.0." or that no machine can do it right now. */
export function whereToPrint(list: PrinterStatus[], type: PrintMode) {
  const names = workingMachines(list, type);
  const mode = MODE_LABEL[type].toLowerCase();
  return names.length ? `For ${mode}, please use ${joinNames(names)}.` : `No machine can print in ${mode} right now.`;
}
