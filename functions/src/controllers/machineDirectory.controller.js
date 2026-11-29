// "My Machines" (admin dashboard): the name and location of every machine, editable by an admin.
//
// Writes go into the same Firestore registry every other page already reads (machineRegistry.service.js):
//   machines/{kioskId}      { name, locationId, updatedAt, updatedBy }
//   locations/{locationId}  { name, details, latitude, longitude, campusId }
// so a change shows up on the customer website (machine choice, find-a-machine map, QR page) and in the admin
// pages with no deploy. A location shared by several machines is never edited in place, so editing one
// machine's place can never move another machine.
const { db } = require("../config/firebase");
const R = require("../services/machineRegistry.service");

const ONLINE_WINDOW_MS = 5 * 60 * 1000; // same window publicMachines / adminInsights use

const cleanText = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

function parseCoord(v, min, max) {
  if (v === null || v === undefined || v === "") return { ok: true, value: null };
  const n = typeof v === "number" ? v : Number(String(v).trim());
  if (!Number.isFinite(n) || n < min || n > max) return { ok: false };
  return { ok: true, value: Math.round(n * 1e7) / 1e7 };
}

const toMillis = (t) => (t && typeof t.toMillis === "function" ? t.toMillis() : t ? new Date(t).getTime() : NaN);

async function buildList() {
  const [machines, locations, statusSnap] = await Promise.all([
    R.loadMachinesMap(db),
    R.loadLocationsMap(db),
    db.collection("system_status").get().catch(() => ({ docs: [] })),
  ]);
  const status = new Map(statusSnap.docs.map((d) => [d.id, d.data()]));
  const now = Date.now();
  return [...machines.entries()]
    .filter(([, m]) => m.status !== "DECOMMISSIONED")
    .map(([kioskId, m]) => {
      const loc = m.locationId ? locations.get(m.locationId) : null;
      const lastSeen = toMillis(status.get(kioskId)?.lastSeen);
      return {
        kioskId,
        name: m.name || kioskId,
        status: m.status || "ACTIVE",
        locationId: m.locationId || null,
        locationName: loc?.name || "",
        details: loc?.details || "",
        latitude: loc?.latitude ?? null,
        longitude: loc?.longitude ?? null,
        online: Number.isFinite(lastSeen) && now - lastSeen <= ONLINE_WINDOW_MS,
        lastSeen: Number.isFinite(lastSeen) ? new Date(lastSeen).toISOString() : null,
        printerStatus: status.get(kioskId)?.printerStatus || null,
        wifiQualityPct: status.get(kioskId)?.wifiQualityPct ?? null,
        wifiSignalDbm: status.get(kioskId)?.wifiSignalDbm ?? null,
        updatedAt: m.updatedAt || null,
      };
    })
    .sort((a, b) => a.kioskId.localeCompare(b.kioskId));
}

// GET /admin/machines (admin)
const getAdminMachines = async (req, res) => {
  try {
    res.json({ machines: await buildList() });
  } catch (err) {
    console.error("[MY-MACHINES] list failed:", err.message);
    res.status(500).json({ error: "Could not load machines." });
  }
};

// PUT /admin/machines/:kioskId { name, locationName, details, latitude, longitude } (admin)
const putAdminMachine = async (req, res) => {
  try {
    const kioskId = String(req.params.kioskId || "").trim().toUpperCase();
    if (!R.KIOSK_ID_PATTERN.test(kioskId)) return res.status(400).json({ error: "Invalid machine id." });

    const machines = await R.loadMachinesMap(db);
    const machine = machines.get(kioskId);
    if (!machine) return res.status(404).json({ error: `Unknown machine ${kioskId}.` });

    const body = req.body || {};
    const name = cleanText(body.name, 40);
    const locationName = cleanText(body.locationName, 80);
    const details = cleanText(body.details, 120);
    if (!name) return res.status(400).json({ error: "Machine name is required." });
    const lat = parseCoord(body.latitude, -90, 90);
    const lng = parseCoord(body.longitude, -180, 180);
    if (!lat.ok) return res.status(400).json({ error: "Latitude must be a number between -90 and 90." });
    if (!lng.ok) return res.status(400).json({ error: "Longitude must be a number between -180 and 180." });
    if ((lat.value === null) !== (lng.value === null)) {
      return res.status(400).json({ error: "Give both latitude and longitude, or leave both empty." });
    }

    // Reuse the machine's own location doc; a machine without one (e.g. a new machine) gets loc-<id>.
    const sharedBy = [...machines.values()].filter((m) => m.locationId && m.locationId === machine.locationId).length;
    const locationId = machine.locationId && sharedBy <= 1 ? machine.locationId : `loc-${kioskId.toLowerCase()}`;

    const updatedAt = new Date().toISOString();
    const updatedBy = (req.user && (req.user.email || req.user.username || req.user.uid)) || "admin";
    const batch = db.batch();
    batch.set(db.collection("machines").doc(kioskId), { name, locationId, updatedAt, updatedBy }, { merge: true });
    batch.set(
      db.collection("locations").doc(locationId),
      { name: locationName, details, latitude: lat.value, longitude: lng.value, campusId: "reva", updatedAt, updatedBy },
      { merge: true },
    );
    await batch.commit();

    const list = await buildList();
    res.json({ success: true, machine: list.find((m) => m.kioskId === kioskId) || null });
  } catch (err) {
    console.error("[MY-MACHINES] save failed:", err.message);
    res.status(500).json({ error: "Could not save the machine." });
  }
};

// POST /admin/machines/:kioskId/power { on: true | false } (admin)
// Off = MAINTENANCE: the machine disappears from the website's machine list and the backend refuses new orders
// and print codes for it (print.controller / kiosk.routes only accept ACTIVE machines). On = ACTIVE again.
const postAdminMachinePower = async (req, res) => {
  try {
    const kioskId = String(req.params.kioskId || "").trim().toUpperCase();
    if (!R.KIOSK_ID_PATTERN.test(kioskId)) return res.status(400).json({ error: "Invalid machine id." });
    const on = req.body && req.body.on;
    if (typeof on !== "boolean") return res.status(400).json({ error: "on must be true or false." });
    const machines = await R.loadMachinesMap(db);
    const machine = machines.get(kioskId);
    if (!machine || machine.status === "DECOMMISSIONED") return res.status(404).json({ error: `Unknown machine ${kioskId}.` });

    const status = on ? "ACTIVE" : "MAINTENANCE";
    const statusChangedAt = new Date().toISOString();
    const statusChangedBy = (req.user && (req.user.email || req.user.username || req.user.uid)) || "admin";
    await db.collection("machines").doc(kioskId).set({ status, statusChangedAt, statusChangedBy }, { merge: true });
    const list = await buildList();
    res.json({ success: true, machine: list.find((m) => m.kioskId === kioskId) || null });
  } catch (err) {
    console.error("[MY-MACHINES] power change failed:", err.message);
    res.status(500).json({ error: "Could not change the machine." });
  }
};

module.exports = { getAdminMachines, putAdminMachine, postAdminMachinePower };
