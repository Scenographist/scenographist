import { createHash } from 'node:crypto';
import { assertValidRecord } from './schemas.mjs';
import { measurement, parseCsv, receiptOutcome, SpatialReceiptError } from './spatial-receipts.mjs';

// Independent schedule contract. Do not import column names from the writer.
const columns = [
  ['Opening ID', 'id'], ['Opening', 'name'], ['Type', 'type'], ['Host wall ID', 'host-id'], ['Host wall', 'host-name'],
  ['Width (m)', 'width', 'm'], ['Height (m)', 'height', 'm'], ['Bottom (m)', 'bottom', 'm'], ['Head (m)', 'head', 'm'],
  ['Hinge', 'hinge'], ['Swing', 'swing'], ['X (m)', 'x', 'm'], ['Z (m)', 'z', 'm'], ['Yaw (deg)', 'yaw', 'deg'],
  ['Fit', 'fit'], ['Provenance', 'provenance'], ['Source', 'source'],
];
const count = (name, expected, actual) => measurement(name, 'count', 'count', expected, actual, 0);
const matchesHeader = (row) => row?.length === columns.length && columns.every(([title], index) => row[index] === title);
const numberCell = (cell) => /^-?\d+(?:\.\d{1,6})?$/.test(cell) && Number.isFinite(Number(cell)) ? Number(cell) : null;
const decode = new TextDecoder('utf-8', { fatal: true });

export function openingScheduleReceipt({
  fixtureBytes, expectedBytes, scheduleBytes, testedSha, measuredAt, repository = 'Scenographist/scenographist', run = null,
}) {
  const [expectedHeader, ...expectedRows] = parseCsv(decode.decode(expectedBytes));
  const expectedIds = new Set(expectedRows.map(([id]) => id));
  if (!matchesHeader(expectedHeader) || expectedRows.length < 1 || expectedRows.length > Math.floor((256 - 5) / (columns.length + 1))
      || expectedIds.size !== expectedRows.length
      || expectedRows.some((row) => row.length !== columns.length || !/^[a-z][a-z0-9-]{0,47}$/.test(row[0])))
    throw new SpatialReceiptError('MALFORMED_REPORT', 'authored opening schedule expectation');
  const fixture = JSON.parse(decode.decode(fixtureBytes));
  if (fixture?.schema !== 'scenographist.opening-boundary-fixture/v1' || !Number.isSafeInteger(fixture.revision)
      || !Array.isArray(fixture.openings) || fixture.openings.length !== expectedRows.length
      || fixture.openings.some((opening, index) => opening?.id !== expectedRows[index][0])
      || expectedRows.some((row) => row.at(-1) !== `live scene, revision ${fixture.revision}`))
    throw new SpatialReceiptError('MALFORMED_REPORT', 'authored fixture does not describe the expected rows');

  const [header, ...rows] = parseCsv(decode.decode(scheduleBytes));
  const actualById = new Map(rows.map((row) => [row[0], row]));
  const measurements = [
    count('schedule.headers', 1, Number(Boolean(matchesHeader(header)))),
    count('schedule.row-count', expectedRows.length, rows.length),
    count('schedule.unique-rows', rows.length, actualById.size),
    count('schedule.valid-row-widths', rows.length, rows.filter((row) => row.length === columns.length).length),
    count('schedule.rows-in-order', expectedRows.length, expectedRows.filter(([id], index) => rows[index]?.[0] === id).length),
  ];
  if (matchesHeader(header)) for (const expectedRow of expectedRows) {
    const id = expectedRow[0];
    const actualRow = actualById.get(id);
    measurements.push(count(`opening.${id}.present`, 1, Number(Boolean(actualRow))));
    for (const [index, [, key, unit]] of columns.entries()) {
      const name = `opening.${id}.${key}`;
      if (!unit) {
        measurements.push(count(name, 1, actualRow ? Number(actualRow[index] === expectedRow[index]) : null));
        continue;
      }
      const expected = numberCell(expectedRow[index]);
      if (expected === null) throw new SpatialReceiptError('MALFORMED_REPORT', 'authored opening dimension');
      measurements.push(measurement(name, unit === 'deg' ? 'angle' : 'length', unit, expected, numberCell(actualRow?.[index]), 0));
    }
  }
  measurements.sort((a, b) => (a.name < b.name ? -1 : 1));
  const inputs = [
    ['expected', 'opening-expected.csv', expectedBytes],
    ['fixture', 'opening-fixture.json', fixtureBytes],
    ['schedule', 'opening-schedule.csv', scheduleBytes],
  ].map(([role, path, bytes]) => ({ role, path, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }));
  return assertValidRecord('domain-receipt', {
    schema: 'sceno.intelligence.domain-receipt/v1', repository, testedSha, run, domain: 'spatial',
    check: 'spatial.opening-schedule', measuredAt, inputs,
    oracle: { name: 'authored-opening-schedule', version: '1.0.0', independent: true },
    receiver: null,
    environment: { kind: 'software', platform: null, backend: 'csv', driver: null },
    measurements, outcome: receiptOutcome(measurements),
  });
}
