// Fork extension tests: node --test test/refurbished/
import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceFromInfo, testsFromQuickTest, stickMetrics, simulatedDiagnostics, buildDiagnostics } from '../../js/refurbished/capture.js';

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
