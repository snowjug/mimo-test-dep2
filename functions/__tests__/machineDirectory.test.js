const test = require("node:test");
const assert = require("node:assert");
const { seed, response } = require("./helpers/orderHarness");
const machineDirectory = require("../src/controllers/machineDirectory.controller");
const R = require("../src/services/machineRegistry.service");
const { db } = require("../src/config/firebase");

test.describe("My Machines (admin): name and location per machine", () => {
  test("lists every machine with its default name and location", async () => {
    seed({});
    const res = response();
    await machineDirectory.getAdminMachines({}, res);
    assert.strictEqual(res.code, 200);
    const byId = Object.fromEntries(res.body.machines.map((m) => [m.kioskId, m]));
    assert.deepStrictEqual(Object.keys(byId).sort(), ["CV-001", "SV-002", "SV-003"]);
    assert.strictEqual(byId["SV-002"].locationName, "Central Library");
    assert.strictEqual(byId["SV-003"].name, "MIMO 3.0");
    // MIMO 3.0 stands beside MIMO 2.0 at the Central Library.
    assert.strictEqual(byId["SV-003"].locationName, "Central Library");
  });

  test("setting 3.0's name and place is what the registry (website) then reads, other machines untouched", async () => {
    seed({});
    const res = response();
    await machineDirectory.putAdminMachine({
      params: { kioskId: "sv-003" },
      body: { name: "MIMO 3.0", locationName: "Admin Block", details: "Ground floor", latitude: "13.1155", longitude: 77.6361 },
      user: { email: "admin@example.com" },
    }, res);
    assert.strictEqual(res.code, 200);
    assert.strictEqual(res.body.machine.locationName, "Admin Block");
    assert.strictEqual(res.body.machine.latitude, 13.1155);

    const machines = await R.loadMachinesMap(db);
    const locations = await R.loadLocationsMap(db);
    const m3 = machines.get("SV-003");
    assert.strictEqual(m3.status, "ACTIVE"); // default lifecycle kept
    assert.strictEqual(locations.get(m3.locationId).name, "Admin Block");
    assert.strictEqual(locations.get(machines.get("SV-002").locationId).name, "Central Library");
  });

  test("renaming 2.0 and moving it edits its own location only", async () => {
    seed({});
    const res = response();
    await machineDirectory.putAdminMachine({ params: { kioskId: "SV-002" }, body: { name: "MIMO 2.0 Library", locationName: "Library Annex", details: "", latitude: "", longitude: "" } }, res);
    assert.strictEqual(res.code, 200);
    const machines = await R.loadMachinesMap(db);
    const locations = await R.loadLocationsMap(db);
    assert.strictEqual(machines.get("SV-002").name, "MIMO 2.0 Library");
    assert.strictEqual(locations.get(machines.get("SV-002").locationId).name, "Library Annex");
    assert.strictEqual(locations.get(machines.get("CV-001").locationId).name, "CV Raman Block");
  });

  test("bad input is rejected and nothing is saved", async () => {
    seed({});
    const cases = [
      [{ kioskId: "SV-003" }, { name: "  ", locationName: "X" }],
      [{ kioskId: "SV-003" }, { name: "M3", latitude: "abc", longitude: "77" }],
      [{ kioskId: "SV-003" }, { name: "M3", latitude: "13.1", longitude: "" }],
      [{ kioskId: "SV-003" }, { name: "M3", latitude: "95", longitude: "77" }],
      [{ kioskId: "bad id!" }, { name: "M3" }],
    ];
    for (const [params, body] of cases) {
      const res = response();
      await machineDirectory.putAdminMachine({ params, body }, res);
      assert.strictEqual(res.code, 400, JSON.stringify(body));
    }
    const unknown = response();
    await machineDirectory.putAdminMachine({ params: { kioskId: "ZZ-999" }, body: { name: "X" } }, unknown);
    assert.strictEqual(unknown.code, 404);
    const machines = await R.loadMachinesMap(db);
    assert.strictEqual(machines.get("SV-003").name, "MIMO 3.0");
  });
});

test.describe("My Machines (admin): turn a machine on and off", () => {
  test("off hides the machine from the website list and makes it inactive; on brings it back", async () => {
    seed({});
    const publicMachines = require("../src/controllers/publicMachines.controller");
    const off = response();
    await machineDirectory.postAdminMachinePower({ params: { kioskId: "SV-003" }, body: { on: false } }, off);
    assert.strictEqual(off.code, 200);
    assert.strictEqual(off.body.machine.status, "MAINTENANCE");
    const [machines, templates] = await Promise.all([R.loadMachinesMap(db), R.loadMachineTemplatesMap(db)]);
    assert.strictEqual(R.describeDestination(machines, templates, "SV-003").active, false);
    assert.strictEqual(R.describeDestination(machines, templates, "SV-002").active, true);
    const list = response();
    await publicMachines.getPublicMachines({}, list);
    assert.strictEqual(list.body.machines.find((m) => m.machineId === "SV-003").available, false);

    const on = response();
    await machineDirectory.postAdminMachinePower({ params: { kioskId: "SV-003" }, body: { on: true } }, on);
    assert.strictEqual(on.body.machine.status, "ACTIVE");
    const list2 = response();
    await publicMachines.getPublicMachines({}, list2);
    assert.strictEqual(list2.body.machines.find((m) => m.machineId === "SV-003").available, true);
  });

  test("power needs a real true/false and a known machine", async () => {
    seed({});
    const bad = response();
    await machineDirectory.postAdminMachinePower({ params: { kioskId: "SV-003" }, body: { on: "yes" } }, bad);
    assert.strictEqual(bad.code, 400);
    const unknown = response();
    await machineDirectory.postAdminMachinePower({ params: { kioskId: "ZZ-999" }, body: { on: true } }, unknown);
    assert.strictEqual(unknown.code, 404);
  });
});
