// Fork extension tests: node --test test/refurbished/
import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceFromInfo, matchUnitBySerial, testsFromQuickTest, stickMetrics, simulatedDiagnostics, buildDiagnostics, intakeFields } from '../../js/refurbished/capture.js';

const INFO = [
  { key: 'Serial Number', value: 'G1050058310417587' },
  { key: 'MCU Unique ID', value: '0123456789' },
  { key: 'Battery Barcode', value: '200406AAWW017' },
  { key: 'Color', value: 'White' },
  { key: 'Board Model', value: 'BDM-010' },
  { key: 'FW Build Date', value: 'Jun 26 2023 14:39:27' },
  { key: 'FW Version', value: '0x0110002a' },
  { key: 'Device Type', value: 'original' },
  { key: 'Bluetooth Address', value: 'aa:bb:cc:dd:ee:ff' },
];

test('maps the tool info items to a device record and drops private identifiers', () => {
  const device = deviceFromInfo(INFO, { deviceName: 'DualSense', serialNumber: 'G1050058310417587' });
  assert.deepEqual(device, {
    modelName: 'DualSense', serialNumber: 'G1050058310417587', boardModel: 'BDM-010', color: 'White',
    firmwareBuild: 'Jun 26 2023 14:39:27', firmwareVersion: '0x0110002a', batteryBarcode: '200406AAWW017', deviceType: 'original',
  });
  assert.equal(deviceFromInfo([{ key: 'Device Type', value: 'clone' }]).deviceType, 'clone');
  assert.ok(!JSON.stringify(device).includes('aa:bb'));
});

test('uses translated labels when the tool runs in another language', () => {
  const de = { 'Serial Number': 'Seriennummer', original: 'Original' };
  const label = (s) => de[s] || s;
  const device = deviceFromInfo([{ key: 'Seriennummer', value: 'X1' }, { key: 'Device Type', value: 'Original' }], {}, label);
  assert.equal(device.serialNumber, 'X1');
  assert.equal(device.deviceType, 'original');
});

test('maps quick test state to results, skipped and unsupported tests', () => {
  const tests = testsFromQuickTest({
    results: { usb: true, buttons: false, trackpad: null, headphone: null, microphone: true },
    skipped: ['headphone'], active: ['usb', 'buttons', 'trackpad', 'microphone'],
  });
  assert.deepEqual(tests, { usb: 'pass', buttons: 'fail', trackpad: 'not_run', headphone: 'skipped', microphone: 'pass' });
});

test('computes circularity, centre offset and coverage from the tool data', () => {
  const full = new Array(48).fill(1.03);
  const partial = new Array(48).fill(0).map((_, i) => (i < 20 ? 1 : 0));
  const m = stickMetrics({ sticks: { left: { x: 0.01, y: 0 }, right: { x: 0.03, y: -0.04 } }, circularity: { left: full, right: partial } });
  assert.equal(Math.round(m.left.circularityPct * 100) / 100, 3);
  assert.equal(m.left.coverage, 1);
  assert.equal(m.right.centerOffsetPct, 5);
  assert.ok(m.right.coverage < 0.5);
  assert.equal(m.ready, false);
});

test('builds a hardware diagnostics payload and a clearly simulated one', () => {
  const d = buildDiagnostics({
    mode: 'hardware', toolVersion: '2.35', capturedAt: '2026-11-28T09:00:00.000Z',
    device: { serialNumber: 'X' }, tests: { usb: 'pass' },
    sticks: { left: { circularityPct: 3, centerOffsetPct: 1, coverage: 1 }, right: { circularityPct: 2, centerOffsetPct: 1, coverage: 1 } },
  });
  assert.deepEqual(d.sticks.left, { circularityPct: 3, centerOffsetPct: 1 });
  assert.equal(d.tool.name, 'DualShock Tools (Refurbished by Maghoul fork)');
  const sim = simulatedDiagnostics({ unitId: 'DS-9001', electronicSerial: 'G1234567890123456', colour: 'White', boardRevision: 'BDM-030' }, new Date('2026-11-28T09:00:00Z'));
  assert.equal(sim.mode, 'simulated');
  assert.equal(sim.device.serialNumber, 'G1234567890123456');
  assert.equal(Object.keys(sim.tests).length, 10);
});

test('matches the connected controller to an inventory unit by serial', () => {
  const units = [
    { unitId: 'DS-0001', electronicSerial: 'F33500T6K14628754', housingSerial: '' },
    { unitId: 'DS-0005', electronicSerial: 'F44500EL718677091', housingSerial: 'F44500EL718677091' },
    { unitId: 'DS-0007', electronicSerial: '', housingSerial: 'G1080058327993752' },
    { unitId: 'DS-0009', electronicSerial: 'G0000000000000009', housingSerial: 'F33500T6K14628754' },
  ];
  assert.deepEqual(matchUnitBySerial(units, ' f44500el718677091 '), { unit: units[1], by: 'electronic' });
  // Housing label is a fallback only for units without a recorded mainboard serial.
  assert.deepEqual(matchUnitBySerial(units, 'G1080058327993752'), { unit: units[2], by: 'housing' });
  // A donor label on another unit never beats the mainboard record.
  assert.equal(matchUnitBySerial(units, 'F33500T6K14628754').unit.unitId, 'DS-0001');
  assert.equal(matchUnitBySerial(units, 'X0000000000000000'), null);
  assert.equal(matchUnitBySerial(units, ''), null);
  assert.equal(matchUnitBySerial(null, 'F44500EL718677091'), null);
  // Ambiguous records: let the operator choose.
  assert.equal(matchUnitBySerial([...units, { unitId: 'DS-0010', electronicSerial: 'F44500EL718677091' }], 'F44500EL718677091'), null);
});

test('intakeFields offers readings but keeps what is already recorded', () => {
  const device = { serialNumber: 'f54701k0h11732082', boardModel: 'BDM-050', color: 'Midnight Black', batteryBarcode: 'ASNYHR3703240728422CBD0' };
  assert.deepEqual(intakeFields(device).values, { electronic_serial: 'F54701K0H11732082', shell_serial: '', board_rev: 'BDM-050', colour: 'Black', battery_code: 'ASNYHR3703240728422CBD0' });
  const f = intakeFields(device, { batteryCode: '200716AAWW108', colour: '', housingSerial: 'X' });
  assert.equal(f.values.battery_code, '200716AAWW108');
  assert.equal(f.read.battery_code, 'ASNYHR3703240728422CBD0');
  assert.equal(f.values.colour, 'Black');
  assert.equal(intakeFields({ color: 'Unknown', batteryBarcode: 'error' }).values.battery_code, '');
});
