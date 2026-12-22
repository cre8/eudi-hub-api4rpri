// Tests of the verification helper (tools/api4rpri-verify.mjs) against the
// Merkle tree of the service (dist/log/merkle.js), without a network.
//   node test/verify.mjs
import { createRequire } from 'node:module';
import { consistent, leafHash, merkleRoot, rootFromInclusion } from '../tools/api4rpri-verify.mjs';

const require = createRequire(import.meta.url);
const { MerkleTree } = require('../dist/log/merkle.js');

let passed = 0;
let failed = 0;
function check(name, ok, info = '') {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`);
}

const N = 70;
const events = Array.from({ length: N }, (_, i) => ({ sequence_number: String(i + 1), event_type: 'registration_recorded', wrp_id: `DP:XX-${i}`, nested: { b: [1, 'ä', null], a: true } }));
const leaves = events.map(leafHash);
const tree = new MerkleTree([...leaves]);

let rootsOk = true;
let inclusionOk = true;
let consistencyOk = true;
let tamperCaught = true;
for (let n = 1; n <= N; n++) {
  const root = tree.root(n);
  if (!merkleRoot(leaves.slice(0, n)).equals(root)) rootsOk = false;
  for (let m = 0; m < n; m++) {
    const path = tree.auditPath(m, n);
    const r = rootFromInclusion(m, n, leaves[m], path);
    if (!r || !r.equals(root)) inclusionOk = false;
    // Another leaf with the same proof must not give the root.
    const other = rootFromInclusion(m, n, leaves[(m + 1) % N], path);
    if (n > 1 && other && other.equals(root)) tamperCaught = false;
  }
  for (let m = 1; m <= n; m++) {
    const proof = tree.consistency(m, n);
    if (!consistent(m, n, tree.root(m), root, proof)) consistencyOk = false;
    // A first tree with another last event is not a prefix.
    if (m < n) {
      const forged = merkleRoot([...leaves.slice(0, m - 1), leafHash({ ...events[m - 1], wrp_id: 'DP:XX-forged' })]);
      if (consistent(m, n, forged, root, proof)) tamperCaught = false;
    }
  }
}
check(`roots of trees of 1..${N} events match the service`, rootsOk);
check('every inclusion proof leads to the root', inclusionOk);
check('every consistency proof is accepted', consistencyOk);
check('a changed event or a wrong leaf is not accepted', tamperCaught);
check('a tree cannot shrink', !consistent(5, 4, tree.root(5), tree.root(4), []));
check('an empty proof between different sizes is refused', !consistent(3, 7, tree.root(3), tree.root(7), []));

console.log(`${passed}/${passed + failed} verification checks passed`);
process.exit(failed ? 1 : 0);
