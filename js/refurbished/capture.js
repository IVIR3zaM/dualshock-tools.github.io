// Refurbished by Maghoul fork extension — pure capture helpers (no DOM).
// Converts what the upstream tool already reads from the controller into the
// diagnostics payload sent to the local certificate studio.
import { calculateCircularityError } from '../stick-renderer.js';

export const TOOL_NAME = 'DualShock Tools (Refurbished by Maghoul fork)';
export const TEST_IDS = ['usb', 'buttons', 'trackpad', 'imu', 'adaptive', 'haptic', 'lights', 'speaker', 'headphone', 'microphone'];
export const MIN_COVERAGE = 0.9; // share of the 48 angular bins a stick must have swept

// Only identity, firmware and authenticity fields. MCU ID, PCBA ID and the
// Bluetooth address stay out: they are not needed to identify the controller.
const INFO_FIELDS = {
  'Serial Number': 'serialNumber',
  'Board Model': 'boardModel',
  'Color': 'color',
  'FW Build Date': 'firmwareBuild',
  'FW Version': 'firmwareVersion',
  'Battery Barcode': 'batteryBarcode',
  'Device Type': 'deviceType',
};

const clean = (v) => String(v ?? '').replace(/<[^>]*>/g, '').trim().slice(0, 64);

export function deviceFromInfo(infoItems, { deviceName, serialNumber } = {}, label = (s) => s) {
  const device = {};
  if (deviceName) device.modelName = clean(deviceName);
  if (serialNumber) device.serialNumber = clean(serialNumber);
  const byLabel = new Map(Object.entries(INFO_FIELDS).map(([english, field]) => [label(english), field]));
  for (const item of Array.isArray(infoItems) ? infoItems : []) {
    const field = byLabel.get(item?.key) || INFO_FIELDS[item?.key];
    if (!field || item.value === undefined || item.value === null) continue;
    device[field] = clean(item.value);
  }
  if (device.deviceType !== undefined) {
    device.deviceType = [label('clone'), 'clone'].includes(device.deviceType) ? 'clone' : 'original';
  }
  const order = ['modelName', 'serialNumber', 'boardModel', 'color', 'firmwareBuild', 'firmwareVersion', 'batteryBarcode', 'deviceType'];
  return Object.fromEntries(order.filter((k) => device[k]).map((k) => [k, device[k]]));
}

const normalizeSerial = (s) => String(s ?? '').replace(/\s+/g, '').toUpperCase();

// Finds the inventory unit for a serial read from the controller. The
// electronic serial (mainboard) wins; the back-label serial is only a fallback
// for units whose mainboard serial is not recorded yet, because a swapped
// housing carries another controller's label. Returns null when nothing (or
// more than one unit) matches, so the operator always chooses in doubt.
export function matchUnitBySerial(units, serial) {
  const s = normalizeSerial(serial);
  if (!s || !Array.isArray(units)) return null;
  const one = (list) => (list.length === 1 ? list[0] : null);
  const electronic = units.filter((u) => normalizeSerial(u?.electronicSerial) === s);
  if (electronic.length) return one(electronic) && { unit: electronic[0], by: 'electronic' };
  const housing = units.filter((u) => !u?.electronicSerial && normalizeSerial(u?.housingSerial) === s);
  return one(housing) && { unit: housing[0], by: 'housing' };
}

// Values to offer for the inventory at intake. What is already recorded wins,
// so a code read off the battery itself is not replaced by the controller's copy.
// `read` is what the controller reports; unusable answers are left out.
const INVENTORY_COLOURS = { 'Midnight Black': 'Black' }; // name used in units.csv
export function intakeFields(device = {}, unit = null) {
  const usable = (v) => {
    const text = String(v ?? '').replace(/[^\x20-\x7e\u00a0-\uffff]/g, '').trim();
    return /^(error|unknown)$/i.test(text) ? '' : text;
  };
  const colour = usable(device.color);
  const read = {
    electronic_serial: normalizeSerial(usable(device.serialNumber)), shell_serial: '', board_rev: usable(device.boardModel),
    colour: INVENTORY_COLOURS[colour] || colour, battery_code: usable(device.batteryBarcode),
  };
  const recorded = unit ? {
    shell_serial: unit.housingSerial, board_rev: unit.boardRevision, colour: unit.colour, battery_code: unit.batteryCode,
  } : {};
  return { read, values: Object.fromEntries(Object.keys(read).map((k) => [k, recorded[k] || read[k]])) };
}

export function testsFromQuickTest({ results = {}, skipped = [], active = [] } = {}) {
  const out = {};
  for (const id of TEST_IDS) {
    if (skipped.includes(id)) out[id] = 'skipped';
    else if (results[id] === true) out[id] = 'pass';
    else if (results[id] === false) out[id] = 'fail';
    else if (active.includes(id) || id in results) out[id] = 'not_run';
  }
  return out;
}

export function stickMetrics(snapshot) {
  const side = (name) => {
    const data = snapshot?.circularity?.[name] || [];
    const pos = snapshot?.sticks?.[name] || { x: 0, y: 0 };
    const swept = data.filter((v) => v > 0.2).length;
    return {
      circularityPct: calculateCircularityError(data),
      centerOffsetPct: Math.round(Math.hypot(pos.x, pos.y) * 1000) / 10,
      coverage: data.length ? swept / data.length : 0,
    };
  };
  const left = side('left');
  const right = side('right');
  return { left, right, ready: left.coverage >= MIN_COVERAGE && right.coverage >= MIN_COVERAGE };
}

export function buildDiagnostics({ mode, toolVersion, capturedAt, device, tests, sticks }) {
  const out = { mode, tool: { name: TOOL_NAME, version: toolVersion }, capturedAt, device, tests };
  if (sticks) {
    out.sticks = {
      left: { circularityPct: sticks.left.circularityPct, centerOffsetPct: sticks.left.centerOffsetPct },
      right: { circularityPct: sticks.right.circularityPct, centerOffsetPct: sticks.right.centerOffsetPct },
    };
  }
  return out;
}

// Demonstration data only. Marked "simulated" end to end: the studio, the
// certificate and the public verification page all say so.
export function simulatedDiagnostics(unit, now = new Date()) {
  return buildDiagnostics({
    mode: 'simulated',
    toolVersion: 'simulator',
    capturedAt: now.toISOString(),
    device: {
      modelName: 'DualSense (simulated)',
      serialNumber: unit.electronicSerial || 'SIMULATED00000000',
      boardModel: unit.boardRevision || 'BDM-030',
      color: unit.colour || 'White',
      firmwareVersion: 'simulated',
      deviceType: 'original',
    },
    tests: Object.fromEntries(TEST_IDS.map((id) => [id, id === 'headphone' ? 'skipped' : 'pass'])),
    sticks: { left: { circularityPct: 2.9, centerOffsetPct: 0.4 }, right: { circularityPct: 3.4, centerOffsetPct: 0.8 } },
  });
}
