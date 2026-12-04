'use strict';
// A2 check on either shell: deleting a voucher and pressing Cancel keeps it, pressing OK removes it, in memory and in
// the database the shell reads back. Also times writeStateDelta end to end (IPC included) with every product upserted
// unchanged, which writes nothing new.
module.exports = async (qc) => qc.js(`(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 15000) => { const t = performance.now(); while (performance.now() - t < ms) { if (await fn()) return true; await sleep(50); } return false; };
  const modalOpen = () => document.getElementById('modal-custom-confirm')?.classList.contains('is-active');
  const inDb = async (id) => (await window.electronAPI.readStateFile()).data.vouchers.some(v => v.id === id);
  const health = await window.electronAPI.getDatabaseHealth();
  const locked = state.lockedThrough || '';
  const pick = state.vouchers.filter(v => v.type === 'sales' && v.date > locked).sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
  if (!pick) throw new Error('no deletable sales voucher after ' + locked);
  const id = pick.id;

  let pending = deleteVoucher(id);
  const askedCancel = await until(modalOpen, 5000);
  document.getElementById('custom-confirm-btn-cancel').click();
  await pending;
  const afterCancel = { inState: state.vouchers.some(v => v.id === id), inDb: await inDb(id) };

  pending = deleteVoucher(id);
  const askedOk = await until(modalOpen, 5000);
  document.getElementById('custom-confirm-btn-ok').click();
  await pending;
  const goneFromDb = await until(async () => !(await inDb(id)));
  const afterOk = { inState: state.vouchers.some(v => v.id === id), inDb: !goneFromDb };

  const delta = { products: { upsert: state.products } };
  const times = [];
  for (let i = 0; i < 10; i++) {
    const t = performance.now();
    const r = await window.electronAPI.writeStateDelta(delta);
    times.push(+(performance.now() - t).toFixed(1));
    if (!r || !r.ok) throw new Error('writeStateDelta failed ' + JSON.stringify(r));
  }
  times.sort((a, b) => a - b);
  const pass = askedCancel && afterCancel.inState && afterCancel.inDb && askedOk && !afterOk.inState && !afterOk.inDb;
  return { pass, health: { ok: health.ok, schemaVersion: health.schemaVersion }, voucher: id, askedCancel, afterCancel, askedOk, afterOk,
    allProductsDeltaMedianMs: times[Math.floor(times.length / 2)], products: state.products.length };
})()`);
