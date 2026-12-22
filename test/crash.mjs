// Crash-safety tests of the event log (dist/log/event-log.service.js).
//   node test/crash.mjs            run all scenarios
// The child mode (`node test/crash.mjs --child <dir>`) appends batches until it is killed.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { EventLogService } = require('../dist/log/event-log.service.js');
const { Logger } = require('@nestjs/common');
Logger.overrideLogger(false);

const self = fileURLToPath(import.meta.url);
const open = (dir) => {
  const log = new EventLogService({ dataDir: dir });
  log.init();
  return log;
};
let batchNo = 0;
/** Each event carries its batch id and size, so a reader can tell whether a batch is complete. */
const batchOf = (n, size = 0) => {
  const b = `${process.pid}-${batchNo++}`;
  return Array.from({ length: n }, (_, i) => ({ event_type: 'registration_recorded', wrp_id: `DP:XX-${i}`, test_batch: b, test_batch_size: n, pad: 'x'.repeat(size) }));
};

if (process.argv[2] === '--child') {
  // Batches of 1..8 events of ~20 KB each, so that a kill often lands inside a write.
  const log = open(process.argv[3]);
  for (let i = 0; ; i++) log.append(batchOf(1 + (i % 8), 20_000));
}

let passed = 0;
let failed = 0;
function check(name, ok, info = '') {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`);
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'api4rpri-crash-'));
const files = (dir) => ({ log: path.join(dir, 'events.jsonl'), commit: path.join(dir, 'events.commit.json') });

/** Sequence numbers without gaps, and every batch in the log complete. */
function batchesComplete(log) {
  const events = log.upTo(log.head);
  const counts = new Map();
  for (const e of events) counts.set(e.test_batch, (counts.get(e.test_batch) ?? 0) + 1);
  return events.every((e, i) => Number(e.sequence_number) === i + 1 && counts.get(e.test_batch) === e.test_batch_size);
}

// 1. A partly written batch (bytes after the committed length) is discarded.
{
  const dir = tmp();
  const f = files(dir);
  let log = open(dir);
  log.append(batchOf(3));
  const committed = fs.statSync(f.log).size;
  fs.appendFileSync(f.log, '{"event_id":"half-a-line'); // torn write of the next batch
  log = open(dir);
  check('torn tail after a committed batch is discarded', log.head === 3 && fs.statSync(f.log).size === committed);
  log.append(batchOf(2));
  log = open(dir);
  check('appending after recovery continues the sequence', log.head === 5 && log.bySequence(5).sequence_number === '5');
}

// 2. Complete lines written but not committed (crash between write and commit) are discarded.
{
  const dir = tmp();
  const f = files(dir);
  let log = open(dir);
  log.append(batchOf(2));
  const committed = fs.statSync(f.log).size;
  const ghost = { ...log.bySequence(2), event_id: 'ghost', sequence_number: '3' };
  fs.appendFileSync(f.log, JSON.stringify(ghost) + '\n');
  log = open(dir);
  check('complete but uncommitted lines are discarded', log.head === 2 && !log.byEventId('ghost') && fs.statSync(f.log).size === committed);
}

// 3. A log from before commit files existed: complete lines are kept, a cut-off last line is dropped.
{
  const dir = tmp();
  const f = files(dir);
  let log = open(dir);
  log.append(batchOf(4));
  fs.rmSync(f.commit);
  fs.appendFileSync(f.log, '{"event_id":"cut');
  log = open(dir);
  check('legacy log without commit file: cut-off line dropped, events kept', log.head === 4 && fs.existsSync(f.commit));
}

// 4. Committed data missing (file shorter than the commit) stops the start instead of serving a shortened log.
{
  const dir = tmp();
  const f = files(dir);
  const log = open(dir);
  log.append(batchOf(3));
  fs.truncateSync(f.log, fs.statSync(f.log).size - 10);
  let threw = false;
  try {
    open(dir);
  } catch (e) {
    threw = /corrupt/.test(e.message);
  }
  check('missing committed bytes are reported as corruption', threw);
}

// 5. Leftovers of a failed append in the same process are overwritten by the next append.
{
  const dir = tmp();
  const f = files(dir);
  let log = open(dir);
  log.append(batchOf(1));
  fs.appendFileSync(f.log, 'garbage-from-a-failed-write');
  log.append(batchOf(2));
  log = open(dir);
  check('next append overwrites leftovers of a failed one', log.head === 3 && batchesComplete(log));
}

// 6. Real kills: a child appends batches and is killed with SIGKILL at random moments.
{
  const dir = tmp();
  const rounds = 25;
  let ok = true;
  let last = 0;
  let grew = 0;
  for (let r = 0; r < rounds; r++) {
    const child = spawn(process.execPath, [self, '--child', dir], { stdio: 'ignore' });
    await new Promise((res) => setTimeout(res, 150 + Math.random() * 250));
    child.kill('SIGKILL');
    await new Promise((res) => child.on('exit', res));
    let log;
    try {
      log = open(dir);
    } catch (e) {
      ok = false;
      console.log(`  round ${r}: start failed: ${e.message}`);
      break;
    }
    if (log.head < last || !batchesComplete(log)) {
      ok = false;
      console.log(`  round ${r}: head ${log.head}, batches complete: ${batchesComplete(log)}`);
      break;
    }
    if (log.head > last) grew++;
    last = log.head;
  }
  check(`SIGKILL during appends, ${rounds} rounds: log always starts, only whole batches, never shrinks`, ok, `${last} events, grew in ${grew} rounds`);
}

console.log(`${passed}/${passed + failed} crash checks passed`);
process.exit(failed ? 1 : 0);
