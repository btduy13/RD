'use strict';
// A1 cross-check, Electron side: reads the state the Rust store wrote, writes a delta of its own,
// times writeStateDelta with RD_XCHECK_BENCH, and saves its final read for comparison with the Rust read.
const fs = require('fs');
const path = require('path');

module.exports = async (qc) => {
  const electronDelta = JSON.parse(fs.readFileSync(process.env.RD_XCHECK_ELECTRON_DELTA, 'utf8'));
  const benches = Object.fromEntries(Object.entries(JSON.parse(process.env.RD_XCHECK_BENCH))
    .map(([name, file]) => [name, fs.readFileSync(file, 'utf8')]));
  const out = await qc.js(`(async () => {
    const first = await window.electronAPI.readStateFile();
    const wrote = await window.electronAPI.writeStateDelta(${JSON.stringify(electronDelta)});
    const times = {};
    for (const [name, text] of Object.entries(${JSON.stringify(benches)})) {
      const delta = JSON.parse(text);
      times[name] = [];
      for (let i = 0; i < 20; i++) {
        const t = performance.now();
        const r = await window.electronAPI.writeStateDelta(delta);
        times[name].push(+(performance.now() - t).toFixed(3));
        if (!r || !r.ok) throw new Error('bench write failed ' + JSON.stringify(r));
      }
    }
    const last = await window.electronAPI.readStateFile();
    return { first: JSON.stringify(first), wrote, times, last: JSON.stringify(last) };
  })()`);
  fs.writeFileSync(path.join(qc.outDir, 'electron-first.json'), out.first);
  fs.writeFileSync(path.join(qc.outDir, 'electron-last.json'), out.last);
  return { wrote: out.wrote, times: out.times };
};
