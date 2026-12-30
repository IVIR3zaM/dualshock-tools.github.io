// Refurbished by Maghoul — certification studio panel (fork extension).
//
// Active only when the tool is served by the local issuing studio
// (node tools/certify/cli.mjs in the PS5 repository) on localhost. Everywhere
// else this module does nothing, so the public tool behaves like upstream.
//
// All data is rendered with textContent / DOM nodes, never as HTML strings.
import { l } from '../translations.js';
import {
  deviceFromInfo, matchUnitBySerial, testsFromQuickTest, stickMetrics, buildDiagnostics, simulatedDiagnostics, TEST_IDS, MIN_COVERAGE, intakeFields,
} from './capture.js';

const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
if (LOCAL) window.DSTOOLS_DISABLE_ANALYTICS = true;

const TEST_NAMES = {
  usb: 'USB connector', buttons: 'Buttons and triggers', trackpad: 'Touchpad', imu: 'Motion sensors', adaptive: 'Adaptive triggers',
  haptic: 'Haptic feedback', lights: 'Lights', speaker: 'Speaker', headphone: 'Headphone jack', microphone: 'Microphone',
};
const MANUAL = [
  { id: 'bluetooth', name: 'Bluetooth pairing and wireless play', hint: 'Pair with a PS5 or PC and play for a few minutes without USB.' },
  { id: 'charging', name: 'Charges to full', hint: 'Light bar stops pulsing when charged; no heat at the battery.' },
  { id: 'gameplay', name: 'Gameplay check', hint: 'Low dead-zone aiming, no drift or snapback, triggers smooth.' },
  { id: 'housing', name: 'Housing, screws and cleaning', hint: 'Seams closed, all screws present, cleaned inside and out.' },
];
const SOURCE_LABELS = {
  hardware: 'Read from controller', 'hardware-operator': 'Hardware test · operator judged', operator: 'Bench check · manual',
  inventory: 'Workshop record', simulated: 'Simulated',
};
const RESULT_LABELS = { pass: 'Pass', fail: 'Fail', skipped: 'Skipped', not_run: 'Not run', not_tested: 'Not tested' };
const STEPS = ['Controller', 'Diagnose', 'Sticks', 'Bench checks', 'Review', 'Certificate'];

const state = {
  token: null, did: null, units: [], unitId: null, step: 0, detected: null,
  connection: null, tests: {}, sticks: null, measuring: false, simulated: null,
  manual: Object.fromEntries(MANUAL.map((m) => [m.id, 'not_tested'])),
  draft: null, editable: null, confirmed: false, result: null, busy: false, error: null,
  mode: 'certificate', intake: { unitId: null, read: {}, values: {}, note: '', saved: null },
  senders: null, sendersError: null, // seller details live in this page only
};
let root;
let meterTimer = null;

// ------------------------------------------------------------ DOM helpers
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const chip = (source) => h('span', { class: `rbm-chip rbm-src-${source}` }, SOURCE_LABELS[source] || source);
const result = (r) => h('span', { class: `rbm-result rbm-r-${r}` }, RESULT_LABELS[r] || r);
const button = (label, onclick, { primary = false, disabled = false, kind = '' } = {}) =>
  h('button', { type: 'button', class: `rbm-btn ${primary ? 'rbm-btn-primary' : ''} ${kind}`, onclick, disabled: disabled || state.busy }, label);
const monogram = () => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('rbm-mark');
  for (const [d, cls] of [['M4 25V7l12 13L28 7v18', 'rbm-mark-a'], ['M10 25v-5m12 5v-5', 'rbm-mark-b']]) {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', d);
    p.setAttribute('class', cls);
    svg.append(p);
  }
  return svg;
};

// ------------------------------------------------------------ API
async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-studio-token': state.token },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function run(task) {
  state.busy = true;
  state.error = null;
  render();
  try { await task(); } catch (error) { state.error = error.message; }
  state.busy = false;
  render();
}

// ------------------------------------------------------------ data
const unit = () => state.units.find((u) => u.unitId === state.unitId);
const toolVersion = () => document.querySelector('a[href*="/commits/main/"]')?.textContent.match(/\d+\.\d+/)?.[0] || 'unknown';

function diagnostics() {
  if (state.simulated) return state.simulated;
  if (!state.connection) return null;
  return buildDiagnostics({
    mode: 'hardware', toolVersion: `${toolVersion()}-refurbished`, capturedAt: new Date().toISOString(),
    device: state.connection.device, tests: state.tests, sticks: state.sticks,
  });
}

// Choose another unit while keeping what was captured from the connected
// controller: the readings belong to the hardware, not to the unit picked.
function selectUnit(unitId) {
  const keep = { tests: state.tests, sticks: state.sticks, simulated: state.simulated };
  state.unitId = unitId;
  resetSession();
  Object.assign(state, keep);
}

// Look up the connected controller's serial in the inventory. On the first
// step the matching unit is pre-selected; the operator confirms or corrects.
function detectUnit() {
  const serial = state.connection?.device?.serialNumber;
  if (!serial || !state.units.length) { state.detected = null; return; }
  const match = matchUnitBySerial(state.units, serial);
  const wasDetected = !!state.unitId && state.detected?.match?.unit.unitId === state.unitId;
  state.detected = { serial, match };
  if (state.step !== 0) return;
  if (match?.unit.eligible) {
    if (state.unitId !== match.unit.unitId) selectUnit(match.unit.unitId);
  } else if (wasDetected) {
    selectUnit(null); // the earlier pick came from another controller's serial
  }
}

function detectionBanner() {
  const det = state.detected;
  if (!det) return null;
  const m = det.match;
  if (!m) {
    return h('div', { class: 'rbm-banner rbm-banner-warn', role: 'status' },
      'Connected controller ', h('span', { class: 'rbm-mono' }, det.serial), ' is not in the inventory (or matches more than one unit). Choose the unit below.');
  }
  if (!m.unit.eligible) {
    return h('div', { class: 'rbm-banner rbm-banner-warn', role: 'status' },
      `Connected controller matches ${m.unit.unitId}, which is marked ${m.unit.status} and cannot be certified. Choose another unit below if this is wrong.`);
  }
  const how = m.by === 'electronic' ? 'its mainboard serial' : 'the back-label serial (no mainboard serial recorded yet)';
  const selected = state.unitId === m.unit.unitId;
  return h('div', { class: 'rbm-banner', role: 'status' },
    h('p', {}, `Detected ${m.unit.unitId} from ${how}: `, h('span', { class: 'rbm-mono' }, det.serial), '.',
      selected ? ' It is pre-selected. Continue, or pick another unit below to correct it.' : ` You picked ${state.unitId}; pick ${m.unit.unitId} below to use the detected unit.`),
    selected ? h('div', { class: 'rbm-actions' }, button(`Continue with ${m.unit.unitId}`, () => { state.step = 1; render(); }, { primary: true })) : null);
}

function resetSession() {
  Object.assign(state, {
    tests: {}, sticks: null, simulated: null, draft: null, editable: null, confirmed: false, result: null, error: null,
    manual: Object.fromEntries(MANUAL.map((m) => [m.id, 'not_tested'])),
  });
}

// ------------------------------------------------------------ steps
function stepController() {
  const rows = state.units.map((u) => h('button', {
    type: 'button', class: `rbm-unit ${u.unitId === state.unitId ? 'is-selected' : ''}`, disabled: !u.eligible,
    onclick: () => { selectUnit(u.unitId); state.step = 1; render(); },
  },
  h('span', { class: 'rbm-unit-id' }, u.unitId, state.detected?.match?.unit.unitId === u.unitId ? ' · detected' : ''),
  h('span', { class: 'rbm-unit-meta' }, [u.colour || 'Colour unknown', u.boardRevision].filter(Boolean).join(' · ')),
  h('span', { class: 'rbm-mono rbm-unit-serial' }, u.electronicSerial || 'serial not recorded'),
  h('span', { class: 'rbm-unit-status' }, u.eligible ? u.status : `${u.status} — not eligible`),
  u.lastCertificate ? h('span', { class: 'rbm-unit-cert' }, `Last: ${u.lastCertificate}`) : null));
  return [
    h('p', { class: 'rbm-lead' }, 'Connect the controller to find it in the workshop inventory by its serial, or choose it below. Its record supplies the refurbishment details; the tool supplies the test results.'),
    state.connection?.live ? null : h('div', { class: 'rbm-actions' }, button(state.connection ? 'Reconnect controller' : 'Connect controller', () => window.connect?.(), { primary: !state.unitId })),
    detectionBanner(),
    h('div', { class: 'rbm-units' }, rows.length ? rows : h('p', { class: 'rbm-muted' }, 'No units found in inventory/units.csv.')),
  ];
}

function identityTable() {
  const d = diagnostics()?.device || {};
  const u = unit();
  const src = state.simulated ? 'simulated' : 'hardware';
  const serialOk = !u.electronicSerial || (d.serialNumber || '').toUpperCase() === u.electronicSerial.toUpperCase();
  const rows = [
    ['Serial number', d.serialNumber, src],
    ['Board model', d.boardModel, src],
    ['Colour', d.color, src],
    ['Firmware', [d.firmwareVersion, d.firmwareBuild].filter(Boolean).join(' · '), src],
    ['Battery barcode', d.batteryBarcode, src],
    ['Authenticity', d.deviceType === 'clone' ? 'Clone detected' : d.deviceType ? 'Genuine (tool check)' : '', src],
  ];
  return h('div', {},
    h('dl', { class: 'rbm-facts' }, rows.map(([k, v, s]) => [h('dt', {}, k), h('dd', {}, h('span', { class: 'rbm-mono' }, v || '—'), v ? chip(s) : null)])),
    d.serialNumber ? h('p', { class: `rbm-note ${serialOk ? 'is-ok' : 'is-bad'}` },
      serialOk ? (u.electronicSerial ? `Serial matches the inventory record for ${u.unitId}.` : `Inventory has no serial for ${u.unitId}; this one will be recorded on the certificate.`)
        : `Serial does not match ${u.unitId} (${u.electronicSerial}). Connect the right controller.`) : null,
    !serialOk && !state.simulated && state.detected?.match?.unit.eligible && state.detected.match.unit.unitId !== u.unitId
      ? h('div', { class: 'rbm-actions' }, button(`Switch to ${state.detected.match.unit.unitId} (matches this serial)`, () => { selectUnit(state.detected.match.unit.unitId); render(); }))
      : null);
}

function testsGrid(tests = diagnostics()?.tests || {}) {
  return h('div', { class: 'rbm-tests' }, TEST_IDS.map((id) => h('div', { class: 'rbm-test' },
    h('span', {}, TEST_NAMES[id]), result(tests[id] || 'not_run'))));
}

function stepDiagnose() {
  const connected = !!state.connection;
  const live = !!state.connection?.live;
  const out = [h('p', { class: 'rbm-lead' }, 'Connect the controller with a USB-C data cable, then run the quick test sequence. Every result below comes straight from the tool.')];
  if (state.simulated) {
    out.push(h('div', { class: 'rbm-banner rbm-banner-sim' }, 'Simulation mode — no controller is connected. Results are invented for demonstration and the certificate will be marked SIMULATED.'));
  }
  out.push(h('div', { class: 'rbm-actions' },
    live || state.simulated ? null : button(connected ? 'Reconnect controller' : 'Connect controller', () => window.connect?.(), { primary: true }),
    live ? button('Run quick tests', () => window.show_quick_test_modal?.(), { primary: true }) : null,
    connected || state.simulated ? null : button('Simulate a controller (demo)', () => {
      state.simulated = simulatedDiagnostics(unit());
      render();
    }, { kind: 'rbm-btn-ghost' }),
    state.simulated ? button('Leave simulation', () => { state.simulated = null; render(); }, { kind: 'rbm-btn-ghost' }) : null));
  if (connected || state.simulated) out.push(h('div', { class: 'rbm-split' }, h('section', {}, h('h4', {}, 'Hardware identity'), identityTable()), h('section', {}, h('h4', {}, 'Quick test results'), testsGrid())));
  out.push(h('div', { class: 'rbm-actions rbm-actions-end' }, button('Continue to sticks', () => { state.step = 2; render(); }, { primary: true, disabled: !(connected || state.simulated) })));
  return out;
}

function meter(id, label) {
  return h('div', { class: 'rbm-meter' },
    h('div', { class: 'rbm-meter-head' }, h('span', {}, label), h('span', { class: 'rbm-mono', id: `${id}-value` }, '—')),
    h('div', { class: 'rbm-meter-track' }, h('div', { class: 'rbm-meter-fill', id: `${id}-fill` })));
}

function updateMeters() {
  const snap = window.dstoolsSnapshot?.();
  if (!snap || !root) return;
  const m = stickMetrics(snap);
  for (const side of ['left', 'right']) {
    const fill = root.querySelector(`#rbm-${side}-fill`);
    const value = root.querySelector(`#rbm-${side}-value`);
    if (!fill || !value) continue;
    fill.style.width = `${Math.round(m[side].coverage * 100)}%`;
    fill.classList.toggle('is-ready', m[side].coverage >= MIN_COVERAGE);
    value.textContent = `${Math.round(m[side].coverage * 100)}% swept · ${m[side].circularityPct.toFixed(1)}% error · centre ${m[side].centerOffsetPct.toFixed(1)}%`;
  }
  const capture = root.querySelector('#rbm-capture');
  if (capture) capture.disabled = !m.ready;
}

function stepSticks() {
  if (state.simulated) {
    return [h('div', { class: 'rbm-banner rbm-banner-sim' }, 'Simulated stick measurements are used in simulation mode.'),
      stickSummary(state.simulated.sticks, 'simulated'),
      h('div', { class: 'rbm-actions rbm-actions-end' }, button('Continue to bench checks', () => { state.step = 3; render(); }, { primary: true }))];
  }
  const out = [h('p', { class: 'rbm-lead' }, 'Keep the Controller tab below open. Press Start, rotate each stick slowly around its full edge three times, then let both sticks rest and press Capture. The tool measures circularity and the resting centre.')];
  out.push(h('div', { class: 'rbm-actions' },
    button(state.measuring ? 'Restart measurement' : 'Start measurement', () => {
      window.dstoolsClearCircularity?.();
      state.measuring = true;
      render();
    }, { primary: !state.measuring }),
    state.measuring ? h('button', {
      type: 'button', id: 'rbm-capture', class: 'rbm-btn rbm-btn-primary', disabled: true,
      onclick: () => {
        const m = stickMetrics(window.dstoolsSnapshot?.());
        state.sticks = { left: m.left, right: m.right };
        state.measuring = false;
        render();
      },
    }, 'Capture') : null));
  if (state.measuring) out.push(h('div', { class: 'rbm-meters' }, meter('rbm-left', 'Left stick'), meter('rbm-right', 'Right stick')));
  if (state.sticks) out.push(stickSummary(state.sticks, 'hardware'));
  out.push(h('div', { class: 'rbm-actions rbm-actions-end' },
    button('Continue to bench checks', () => { state.step = 3; render(); }, { primary: true, disabled: !state.sticks })));
  return out;
}

function stickSummary(sticks, src) {
  return h('dl', { class: 'rbm-facts' }, ['left', 'right'].map((side) => [
    h('dt', {}, `${side === 'left' ? 'Left' : 'Right'} stick`),
    h('dd', {}, h('span', { class: 'rbm-mono' }, `${sticks[side].circularityPct.toFixed(1)}% circularity error · ${sticks[side].centerOffsetPct.toFixed(1)}% centre offset`), chip(src)),
  ]));
}

function stepBench() {
  return [
    h('p', { class: 'rbm-lead' }, 'These checks need your eyes and hands; the USB tool cannot measure them. They are recorded as manual bench checks.'),
    h('div', { class: 'rbm-bench' }, MANUAL.map((m) => h('div', { class: 'rbm-bench-row' },
      h('div', {}, h('strong', {}, m.name), h('p', { class: 'rbm-muted' }, m.hint)),
      h('div', { class: 'rbm-seg', role: 'radiogroup', 'aria-label': m.name }, ['pass', 'fail', 'not_tested'].map((r) => h('button', {
        type: 'button', role: 'radio', 'aria-checked': String(state.manual[m.id] === r), class: state.manual[m.id] === r ? 'is-on' : '',
        onclick: () => { state.manual[m.id] = r; render(); },
      }, RESULT_LABELS[r])))))),
    h('div', { class: 'rbm-actions rbm-actions-end' }, button('Prepare certificate', () => run(async () => {
      const { draft } = await api('/api/draft', { unitId: state.unitId, diagnostics: diagnostics(), manualChecks: state.manual });
      state.draft = draft;
      state.editable = structuredClone(draft.editable);
      state.confirmed = false;
      state.step = 4;
    }), { primary: true })),
  ];
}

// lang 'de' edits the German wording (state.editable.de); every English line on the
// certificate needs its German counterpart, which the server enforces at issue.
function field(label, key, { multiline = false, rows = 3, type = 'text', hint = null, lang = null } = {}) {
  const target = lang === 'de' ? state.editable.de : state.editable;
  const value = key === 'workItems' ? target.workItems.join('\n') : target[key];
  const oninput = (e) => {
    target[key] = key === 'workItems' ? e.target.value.split('\n') : e.target.value;
  };
  const input = multiline
    ? h('textarea', { class: 'rbm-input', rows, oninput, maxlength: key === 'publicNotes' ? 600 : 2000 }, value)
    : h('input', { class: 'rbm-input', type, value, oninput, maxlength: 400 });
  return h('label', { class: 'rbm-field' }, h('span', { class: 'rbm-label' }, label), input, hint ? h('span', { class: 'rbm-hint' }, hint) : null);
}

// Condition (cosmetic grade): required, from the fixed list the server sends; it is
// printed in English and German, so there is nothing to type.
function conditionField(grades) {
  const chosen = state.editable.grade;
  return h('label', { class: 'rbm-field' },
    h('span', { class: 'rbm-label' }, 'Condition (cosmetic grade) · required'),
    h('select', {
      class: 'rbm-input', required: true, 'aria-invalid': String(!chosen),
      onchange: (e) => { state.editable.grade = e.target.value; render(); },
    },
    h('option', { value: '', disabled: true, selected: !chosen }, 'Choose the condition…'),
    grades.map((g) => h('option', { value: g.code, selected: chosen === g.code }, `${g.en} · ${g.de}`))),
    h('span', { class: 'rbm-hint' }, chosen ? 'Printed on the certificate in English and German.' : 'Choose before issuing. Criteria: docs/GRADING_AND_PRICING.md.'));
}

// Standard work: tick what was done; each item is pre-written in English and German.
function standardWork(catalog) {
  const selected = state.editable.standardWork;
  const find = (id) => selected.find((s) => s.id === id);
  return h('div', { class: 'rbm-std' }, catalog.map((item) => {
    const entry = find(item.id);
    const toggle = (e) => {
      if (e.target.checked) selected.push({ id: item.id, params: Object.fromEntries(item.params.map((p) => [p.key, p.default || ''])) });
      else selected.splice(selected.indexOf(entry), 1);
      render();
    };
    const params = entry ? item.params.map((p) => h('label', { class: 'rbm-std-param' }, h('span', { class: 'rbm-hint' }, p.label),
      p.options
        ? h('select', { class: 'rbm-input', onchange: (e) => { entry.params[p.key] = e.target.value; } },
          p.options.map(([value, text]) => h('option', { value, selected: (entry.params[p.key] || p.default) === value }, text)))
        : h('input', { class: 'rbm-input', value: entry.params[p.key] || '', placeholder: p.placeholder || '', maxlength: 80, oninput: (e) => { entry.params[p.key] = e.target.value; } }))) : [];
    return h('div', { class: `rbm-std-item${entry ? ' is-on' : ''}` },
      h('label', { class: 'rbm-std-head' }, h('input', { type: 'checkbox', checked: !!entry, onchange: toggle }), h('strong', {}, item.label)),
      h('p', { class: 'rbm-muted rbm-std-preview' }, `${item.preview.en} · `, h('span', { lang: 'de' }, item.preview.de)),
      ...params);
  }));
}

function stepReview() {
  const d = state.draft;
  const f = d.facts;
  const notices = [
    ...d.blocking.map((t) => h('div', { class: 'rbm-banner rbm-banner-bad' }, t)),
    ...d.warnings.map((t) => h('div', { class: `rbm-banner ${/SIMULATED/.test(t) ? 'rbm-banner-sim' : 'rbm-banner-warn'}` }, t)),
  ];
  const facts = h('section', { class: 'rbm-card' },
    h('h4', {}, 'Recorded facts · read only'),
    h('dl', { class: 'rbm-facts' },
      h('dt', {}, 'Product'), h('dd', {}, `${f.product.name} ${f.product.modelNumber}`),
      h('dt', {}, 'Colour'), h('dd', {}, f.product.colour || '—', chip(f.provenance.colour)),
      h('dt', {}, 'Board'), h('dd', {}, h('span', { class: 'rbm-mono' }, f.product.boardRevision || '—'), chip(f.provenance.boardRevision)),
      h('dt', {}, 'Electronic serial'), h('dd', {}, h('span', { class: 'rbm-mono' }, f.identifiers.electronicSerial || '—'), chip(f.provenance.electronicSerial)),
      h('dt', {}, 'Firmware'), h('dd', {}, h('span', { class: 'rbm-mono' }, f.product.firmware || '—'), chip(f.provenance.firmware))),
    h('h5', {}, `Diagnostics · ${f.diagnostics.summary.passed} passed · ${f.diagnostics.summary.failed} failed · ${f.diagnostics.summary.notTested} not tested`),
    h('div', { class: 'rbm-tests' }, f.diagnostics.results.map((r) => h('div', { class: 'rbm-test' }, h('span', {}, r.name), result(r.result)))),
    h('div', { class: 'rbm-legend' }, chip(f.diagnostics.results[0]?.source || 'hardware-operator')),
    h('h5', {}, 'Measurements'),
    h('dl', { class: 'rbm-facts' }, f.diagnostics.measurements.map((m) => [h('dt', {}, m.name), h('dd', {}, h('span', { class: 'rbm-mono' }, `${m.value}${m.unit}`), chip(m.source))])),
    h('h5', {}, 'Bench checks'),
    h('div', { class: 'rbm-tests' }, f.manualChecks.map((m) => h('div', { class: 'rbm-test' }, h('span', {}, m.name), result(m.result)))),
    h('div', { class: 'rbm-legend' }, chip('operator')));
  const editor = h('section', { class: 'rbm-card' },
    h('h4', {}, 'Certificate wording · editable'),
    h('h5', {}, 'Work carried out · tick what you did (printed in English and German)'),
    standardWork(d.catalog || []),
    conditionField(d.grades || []),
    h('div', { class: 'rbm-langpair' },
      h('div', {}, h('h5', {}, 'English'),
        field('Summary for the buyer', 'summary', { multiline: true, rows: 4 }),
        field('Other work — one item per line', 'workItems', { multiline: true, rows: 3, hint: 'Only for work not in the list above.' }),
        field('Battery statement', 'batteryStatement', { multiline: true, rows: 2 }),
        field('Notes for the buyer', 'publicNotes', { multiline: true, rows: 2 })),
      h('div', { lang: 'de' }, h('h5', {}, 'Deutsch'),
        field('Zusammenfassung', 'summary', { multiline: true, rows: 4, lang: 'de' }),
        field('Weitere Arbeiten — eine Zeile pro englischer Zeile', 'workItems', { multiline: true, rows: 3, lang: 'de', hint: 'Same order as the English lines. Saved wording is filled in automatically.' }),
        field('Akku', 'batteryStatement', { multiline: true, rows: 2, lang: 'de' }),
        field('Hinweise', 'publicNotes', { multiline: true, rows: 2, lang: 'de' }))),
    field('Housing serial (back label, under the QR code)', 'housingSerial', { hint: 'Manual entry from the label; it is compared with the electronic serial.' }),
    field('Refurbishment completed', 'completedDate', { type: 'date' }),
    h('h4', {}, 'Repair history entry · private'),
    field('Added to inventory/history.csv', 'history', { multiline: true, rows: 4, hint: '{certificate} becomes the certificate number. This entry is never published.' }));
  const confirm = h('label', { class: 'rbm-confirm' },
    h('input', { type: 'checkbox', checked: state.confirmed, onchange: (e) => { state.confirmed = e.target.checked; render(); } }),
    h('span', {}, 'I have reviewed this content. Issuing signs it with the Refurbished by Maghoul key, records it in the inventory and publishes it at refurbished.maghoul.com.'));
  return [
    ...notices,
    editor,
    facts,
    confirm,
    h('div', { class: 'rbm-actions rbm-actions-end' },
      button('Back', () => { state.step = 3; render(); }, { kind: 'rbm-btn-ghost' }),
      button('Issue certificate', () => run(async () => {
        state.result = await api('/api/issue', { unitId: state.unitId, diagnostics: diagnostics(), manualChecks: state.manual, editable: state.editable });
        state.step = 5;
        state.units = (await api('/api/units')).units;
      }), { primary: true, disabled: !state.confirmed || !state.editable.grade || d.blocking.length > 0 })),
  ];
}

function stepCertificate() {
  const r = state.result;
  const p = r.publish || {};
  const pdf = r.pdf || {};
  return [
    h('div', { class: 'rbm-issued' },
      h('span', { class: 'rbm-eyebrow' }, 'Certificate issued'),
      h('span', { class: 'rbm-cert-no' }, r.certificateId),
      h('span', { class: 'rbm-muted' }, `Signed by ${state.did}`)),
    h('dl', { class: 'rbm-facts' },
      h('dt', {}, 'Verification URL'), h('dd', {}, h('span', { class: 'rbm-mono' }, r.publicUrl)),
      h('dt', {}, 'Publishing'), h('dd', {}, h('span', { class: `rbm-result rbm-r-${p.status === 'failed' ? 'fail' : 'pass'}` }, p.status || 'unknown'), ' ', p.detail || ''),
      h('dt', {}, 'Repair history'), h('dd', {}, `${r.historyEntry.event_id} added to inventory/history.csv`),
      h('dt', {}, 'PDF copies'), h('dd', {}, h('span', { class: `rbm-result rbm-r-${pdf.status === 'ok' ? 'pass' : 'fail'}` }, pdf.status || 'unknown'), ' ', pdf.detail || ''),
      h('dt', {}, 'Ledger (PS5)'), h('dd', {}, h('span', { class: `rbm-result rbm-r-${(r.records || {}).status === 'failed' ? 'fail' : 'pass'}` }, (r.records || {}).status || 'unknown'), ' ', (r.records || {}).detail || '')),
    h('div', { class: 'rbm-actions' },
      h('a', { class: 'rbm-btn rbm-btn-primary', href: dashUrl(state.unitId, 'check') }, 'Finish in the dashboard'),
      h('a', { class: 'rbm-btn', href: `${r.localUrl}?lang=de&print=1`, target: '_blank', rel: 'noopener' }, 'Print (Deutsch)'),
      h('a', { class: 'rbm-btn', href: `${r.localUrl}?lang=en&print=1`, target: '_blank', rel: 'noopener' }, 'Print (English)'),
      pdf.status === 'ok' ? h('a', { class: 'rbm-btn', href: `/r/c/${r.certificateId}.de.pdf`, target: '_blank', rel: 'noopener' }, 'PDF (DE)') : null,
      pdf.status === 'ok' ? h('a', { class: 'rbm-btn', href: `/r/c/${r.certificateId}.en.pdf`, target: '_blank', rel: 'noopener' }, 'PDF (EN)') : null,
      h('a', { class: 'rbm-btn', href: r.localUrl, target: '_blank', rel: 'noopener' }, 'Preview verification page'),
      pdf.status !== 'ok' ? button('Retry PDFs', () => run(async () => { const again = await api(`/api/pdf/${r.certificateId}`, {}); state.result.pdf = again.pdf; state.result.publish = again.publish; state.result.records = again.records; })) : null,
      p.status === 'failed' ? button('Retry publishing', () => run(async () => { state.result.publish = await api(`/api/publish/${r.certificateId}`, {}); })) : null,
      button('Certify another controller', () => { state.unitId = null; state.detected = null; resetSession(); state.step = 0; render(); }, { kind: 'rbm-btn-ghost' })),
    h('p', { class: 'rbm-muted' }, 'The QR code points to the public URL, which works once the Maghoul.Com deployment has finished (usually a few minutes after publishing).'),
  ];
}

// ------------------------------------------------------------ intake pretest
// One page: pick the unit, read the controller, run the quick tests, add a note,
// save to inventory/units.csv and history.csv. Never issues or publishes anything.
const INTAKE_FIELDS = [
  ['electronic_serial', 'Electronic serial (mainboard)', 'Read from the controller.'],
  ['shell_serial', 'Back label', null],
  ['board_rev', 'Board', null],
  ['colour', 'Colour', 'Decoded from the serial. Correct it if the housing is another colour.'],
  ['battery_code', 'Battery code', 'Barcode stored in the controller, not read from the pack. Replace it with the printed code if you open the controller or the battery was swapped.'],
];

function intakeSelect(unitId) {
  const u = state.units.find((x) => x.unitId === unitId && x.intakeEligible) || null;
  Object.assign(state.intake, { unitId: u?.unitId || null, saved: null }, intakeFields(state.connection?.device, u));
  // Typing is only needed when the label is different (swapped housing).
  state.intake.box = (u?.accessories || '').split('|').some((a) => a.trim() === 'box');
  state.intake.labelDiffers = !!state.intake.values.shell_serial && !labelMatches();
}

function labelMatches() {
  const { electronic_serial: board, shell_serial: label } = state.intake.values;
  return !!board && (label || '').replace(/\s+/g, '').toUpperCase() === board;
}

// The serial is already read from the board: look at the back and tick.
function labelField() {
  const it = state.intake;
  const board = it.values.electronic_serial;
  const set = (value, differs) => { it.values.shell_serial = value; it.labelDiffers = differs; render(); };
  return h('div', { class: 'rbm-field' },
    h('span', { class: 'rbm-label' }, 'Back label (under the QR code)'),
    h('label', { class: 'rbm-label-check' },
      h('input', { type: 'checkbox', checked: !it.labelDiffers && labelMatches(), disabled: !board, onchange: (e) => set(e.target.checked ? board : '', false) }),
      h('span', {}, 'The label shows the same serial: ', h('strong', { class: 'rbm-mono' }, board || 'not read'))),
    it.labelDiffers
      ? h('input', { class: 'rbm-input rbm-mono', 'aria-label': 'Serial on the back label', placeholder: 'Type the serial on the label', value: it.values.shell_serial || '', maxlength: 40, oninput: (e) => { it.values.shell_serial = e.target.value; } })
      : h('button', { type: 'button', class: 'rbm-link', onclick: () => set('', true) }, 'It is different or the housing was swapped'),
    h('span', { class: 'rbm-hint' }, 'Not ticked = not checked; nothing is saved for the label.'));
}

function intakeConnected() {
  state.intake.note = '';
  intakeSelect(state.detected?.match?.unit.unitId || fromDashboard.unit);
  // "Which controller is this?" from the dashboard: open its page as soon as the serial is known.
  if (fromDashboard.detect && state.connection?.live && state.detected?.match) location.assign(dashUrl(state.detected.match.unit.unitId));
}

// Opened from the dashboard: /?unit=DS-0011&mode=intake|recheck|certificate or /?detect=1
const query = new URLSearchParams(LOCAL ? location.search : '');
const fromDashboard = {
  unit: /^DS-\d{4}$/.test(query.get('unit') || '') ? query.get('unit') : null,
  recheck: query.get('mode') === 'recheck', detect: query.get('detect') === '1',
  intake: query.get('detect') === '1' || ['intake', 'recheck'].includes(query.get('mode')),
};
const dashUrl = (unitId, step = '') => `/dash/#/${unitId ? `unit/${unitId}${step ? `/${step}` : ''}` : ''}`;

async function loadSenders() {
  try { state.senders = (await api('/api/senders')).senders; } catch (error) { state.sendersError = error.message; }
  if (state.mode === 'intake') render();
}

const shortDate = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

// What is on the parcel first: sender name (else town and username) and arrival day.
function unitLabel(u) {
  const s = state.senders?.[u.unitId];
  const who = s && (s.name || [s.location, s.seller].filter(Boolean).join(', '));
  const when = s && (s.delivered ? `arrived ${shortDate(s.delivered)}` : 'not delivered yet');
  return [u.unitId, who, when, u.colour || 'colour unknown', u.electronicSerial || 'no serial yet'].filter(Boolean).join(' · ');
}

function senderBox(unitId) {
  if (!unitId) return null;
  if (state.sendersError) return h('p', { class: 'rbm-hint' }, state.sendersError);
  if (!state.senders) return h('p', { class: 'rbm-hint' }, 'Looking up the seller on eBay…');
  const s = state.senders[unitId];
  if (!s) return h('p', { class: 'rbm-hint' }, 'No eBay purchase found for this unit.');
  const rows = [['Sender', s.name || 'not known yet'], ['Delivered', s.delivered ? shortDate(s.delivered) : 'not yet, per eBay'], ['Town', s.location], ['Tracking', s.tracking.join(', ')], ['Listing', s.title], ['eBay username', s.seller]];
  return h('div', { class: 'rbm-sender' },
    h('dl', { class: 'rbm-facts' }, rows.filter(([, v]) => v).map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    h('span', { class: 'rbm-hint' }, s.live ? 'The sender name comes from the DHL email and is deleted after the pretest. The rest is live from eBay and not saved.' : 'From your private order list; eBay gave no live details.'));
}

function intakePage() {
  const it = state.intake;
  const live = !!state.connection?.live;
  if (it.saved) {
    const s = it.saved;
    return [
      h('div', { class: 'rbm-banner', role: 'status' }, `Saved ${s.unitId}. Test results are in inventory/history.csv as ${s.historyEntry.event_id}.`),
      h('dl', { class: 'rbm-facts' }, Object.entries(s.updates).map(([k, v]) => [h('dt', {}, k), h('dd', {}, k === 'notes' ? 'Note added' : k === 'accessories' && !v ? 'Box removed' : h('span', { class: 'rbm-mono' }, v))])),
      h('p', { class: 'rbm-muted' }, s.historyEntry.summary),
      h('div', { class: 'rbm-actions rbm-actions-end' }, button('Back to the dashboard', () => location.assign(dashUrl(s.unitId, fromDashboard.recheck ? 'repair' : 'pretest')), { primary: true }), button('Next controller', () => {
        state.connection = null; state.detected = null; state.tests = {};
        intakeConnected();
        render();
        window.disconnect?.();
      })),
    ];
  }
  const match = state.detected?.match?.unit;
  const u = state.units.find((x) => x.unitId === it.unitId);
  const mismatch = u?.electronicSerial && it.read.electronic_serial && u.electronicSerial.toUpperCase() !== it.read.electronic_serial;
  const out = [
    h('p', { class: 'rbm-lead' }, fromDashboard.detect ? 'Connect any controller. Its page opens by itself when the serial is known.'
      : fromDashboard.recheck ? 'Connect the repaired board or controller, run the quick tests again and save.'
        : 'Connect the controller, say which unit it is, run the quick tests and save. Nothing is certified or published.'),
    h('div', { class: 'rbm-actions' },
      live ? null : button(state.connection ? 'Reconnect controller' : 'Connect controller', () => window.connect?.(), { primary: true }),
      live ? button('Run the 10 quick tests', () => window.show_quick_test_modal?.(), { primary: true }) : null),
    match && !match.intakeEligible ? h('div', { class: 'rbm-banner rbm-banner-warn', role: 'status' }, `This serial belongs to ${match.unitId}, which is marked ${match.status}.`) : null,
    state.connection?.device.deviceType === 'clone' ? h('div', { class: 'rbm-banner rbm-banner-bad', role: 'alert' }, 'The tool reports this controller as a clone.') : null,
    h('label', { class: 'rbm-field' }, h('span', { class: 'rbm-label' }, 'Which controller is connected?'),
      h('select', { class: 'rbm-input', onchange: (e) => { intakeSelect(e.target.value); render(); } },
        h('option', { value: '', disabled: true, selected: !it.unitId }, 'Choose the unit…'),
        state.units.filter((x) => x.intakeEligible).map((x) => h('option', { value: x.unitId, selected: x.unitId === it.unitId },
          unitLabel(x)))),
      match?.unitId === it.unitId && it.unitId ? h('span', { class: 'rbm-hint' }, 'Detected from its serial.') : null),
    senderBox(it.unitId),
    mismatch ? h('div', { class: 'rbm-banner rbm-banner-bad', role: 'alert' }, `${u.unitId} is recorded with serial ${u.electronicSerial}, but the controller reports ${it.read.electronic_serial}. Choose the right unit.`) : null,
  ];
  if (!state.connection) return out;
  const done = TEST_IDS.filter((id) => ['pass', 'fail', 'skipped'].includes(state.tests[id])).length;
  out.push(
    h('div', { class: 'rbm-split' },
      h('section', {}, h('h4', {}, 'Goes into the inventory'), INTAKE_FIELDS.map(([key, label, hint]) => key === 'shell_serial' ? labelField() : h('label', { class: 'rbm-field' },
        h('span', { class: 'rbm-label' }, label),
        h('input', { class: 'rbm-input rbm-mono', value: it.values[key] || '', maxlength: 40, readonly: key === 'electronic_serial', oninput: (e) => { it.values[key] = e.target.value; } }),
        it.read[key] && it.values[key] && it.read[key] !== it.values[key] ? h('span', { class: 'rbm-hint' }, `Already recorded; the controller reports ${it.read[key]}.`) : null,
        hint ? h('span', { class: 'rbm-hint' }, hint) : null)),
      h('label', { class: 'rbm-label-check' },
        h('input', { type: 'checkbox', checked: it.box, onchange: (e) => { it.box = e.target.checked; } }),
        h('span', {}, 'Came with the original box (OVP)'))),
      h('section', {}, h('h4', {}, `Quick test results · ${done} of ${TEST_IDS.length}`), testsGrid(state.tests))),
    h('label', { class: 'rbm-field' }, h('span', { class: 'rbm-label' }, 'Your note (optional)'),
      h('textarea', { class: 'rbm-input', rows: 3, maxlength: 1000, value: it.note, oninput: (e) => { it.note = e.target.value; } })),
    h('div', { class: 'rbm-actions rbm-actions-end' },
      done < TEST_IDS.length ? h('span', { class: 'rbm-hint' }, `${TEST_IDS.length - done} tests not run yet; they will be saved as not run.`) : null,
      button(it.unitId ? `Save to ${it.unitId}` : 'Choose the unit first', () => run(async () => {
        const saved = await api('/api/intake', {
          unitId: it.unitId, intake: { ...it.values, box: it.box, note: it.note, recheck: fromDashboard.recheck && it.unitId === fromDashboard.unit },
          diagnostics: buildDiagnostics({
            mode: 'hardware', toolVersion: `${toolVersion()}-refurbished`, capturedAt: new Date().toISOString(), device: state.connection.device, tests: state.tests,
          }),
        });
        it.saved = saved;
        state.units = (await api('/api/units')).units;
        loadSenders(); // also deletes the sender name once it is no longer needed
      }), { primary: true, disabled: !it.unitId || mismatch })));
  return out;
}

// ------------------------------------------------------------ shell
function render() {
  if (!root) return;
  clearInterval(meterTimer);
  const u = unit();
  const header = h('header', { class: 'rbm-head' },
    h('div', { class: 'rbm-brand' }, monogram(), h('div', {}, h('span', { class: 'rbm-brand-name' }, 'REFURBISHED BY MAGHOUL'), h('span', { class: 'rbm-brand-sub' }, 'Certification studio'))),
    h('div', { class: 'rbm-head-meta' },
      h('a', { class: 'rbm-pill', href: dashUrl(fromDashboard.unit) }, '← Dashboard'),
      u ? h('span', { class: 'rbm-pill' }, u.unitId) : null,
      state.simulated ? h('span', { class: 'rbm-pill rbm-pill-sim' }, 'SIMULATION') : state.connection?.live ? h('span', { class: 'rbm-pill rbm-pill-live' }, 'Controller connected') : state.connection ? h('span', { class: 'rbm-pill' }, 'Captured · disconnected') : null));
  const intake = state.mode === 'intake';
  const modes = h('div', { class: 'rbm-seg rbm-modes', role: 'radiogroup', 'aria-label': 'Studio mode' }, [['intake', fromDashboard.recheck ? 'Recheck' : 'Intake pretest'], ['certificate', 'Certificate']].map(([id, label]) => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String(state.mode === id), class: state.mode === id ? 'is-on' : '', disabled: state.busy,
    onclick: () => {
      state.mode = id;
      state.error = null;
      if (id === 'intake' && !state.intake.unitId) intakeSelect(state.detected?.match?.unit.unitId);
      render();
    },
  }, label)));
  const steps = h('ol', { class: 'rbm-steps' }, STEPS.map((name, i) => h('li', { class: i === state.step ? 'is-current' : i < state.step ? 'is-done' : '' },
    h('button', {
      type: 'button', disabled: !canVisit(i), onclick: () => { state.step = i; render(); },
    }, h('span', { class: 'rbm-step-no' }, String(i + 1).padStart(2, '0')), name))));
  let body;
  if (!state.token) {
    body = [h('p', { class: 'rbm-lead' }, 'Open the studio link printed in the terminal (it contains a one-time session key).')];
  } else if (!state.did) {
    body = [h('p', { class: 'rbm-lead' }, state.error ? '' : 'Connecting to the studio…')];
  } else {
    body = intake ? intakePage() : [stepController, stepDiagnose, stepSticks, stepBench, stepReview, stepCertificate][state.step]();
  }
  root.replaceChildren(header, state.token && state.did ? modes : '', state.token && state.did && !intake ? steps : '', state.error ? h('div', { class: 'rbm-banner rbm-banner-bad', role: 'alert' }, state.error) : '', h('div', { class: 'rbm-body', 'aria-busy': String(state.busy) }, body));
  if (!intake && state.step === 2 && state.measuring) meterTimer = setInterval(updateMeters, 200);
}

function canVisit(i) {
  if (i === 0) return true;
  if (!state.unitId) return false;
  if (i <= 1) return true;
  const hasData = !!(state.simulated || state.connection);
  if (i === 2 || i === 3) return hasData;
  if (i === 4) return !!state.draft;
  return !!state.result;
}

function mount() {
  const anchor = document.getElementById('offlinebar');
  if (!anchor) return;
  root = h('section', { class: 'rbm', 'aria-label': 'Refurbished by Maghoul certification studio' });
  anchor.before(root);
  const match = /(?:^|&)token=([0-9a-f]{64})(?:&|$)/.exec(location.hash.slice(1));
  if (match) {
    sessionStorage.setItem('rbm-token', match[1]);
    history.replaceState(null, '', location.pathname + location.search);
  }
  state.token = sessionStorage.getItem('rbm-token');
  render();
  if (state.token) {
    run(async () => {
      const data = await api('/api/units');
      state.units = data.units;
      state.did = data.issuer.did;
      if (fromDashboard.intake) state.mode = 'intake';
      if (fromDashboard.unit && state.units.some((u) => u.unitId === fromDashboard.unit && u.eligible)) {
        selectUnit(fromDashboard.unit);
        if (!fromDashboard.intake) state.step = 1; // already chosen in the dashboard: straight to the tests
      }
      detectUnit();
      intakeConnected();
      loadSenders(); // not awaited: the page works without it
    });
  }
}

if (LOCAL) {
  window.addEventListener('dstools:connected', (e) => {
    const { deviceName, serialNumber, infoItems, model, isClone } = e.detail || {};
    const device = deviceFromInfo(infoItems, { deviceName, serialNumber }, l);
    // The USB wiggle test can drop the link: the same controller coming back
    // keeps its unsaved intake results, unit choice and note.
    const resumed = state.mode === 'intake' && !state.intake.saved && !!device.serialNumber && state.connection?.device.serialNumber === device.serialNumber;
    state.connection = { live: true, model, isClone, device };
    state.simulated = null;
    if (!resumed) state.tests = {};
    state.sticks = null;
    detectUnit();
    if (!resumed) intakeConnected();
    render();
  });
  // Keep what was captured; only the live link is gone.
  window.addEventListener('dstools:disconnected', () => { if (state.connection) state.connection.live = false; render(); });
  window.addEventListener('dstools:quicktest', (e) => {
    if (!state.connection?.live) return;
    state.tests = testsFromQuickTest(e.detail);
    render();
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
}
