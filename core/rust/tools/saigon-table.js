"use strict";
// The SAIGON table copied from tax-reports-core-rs, checked against this machine's node.
const SAIGON = [
  [-Infinity, 25590000], [-1851577590000, 25200000], [-852105600000, 28800000],
  [-782643600000, 32400000], [-767869200000, 25200000], [-718095600000, 28800000],
  [-457772400000, 25200000], [-315648000000, 28800000], [171820800000, 25200000],
];
const offsetAt = (ms) => { let o = SAIGON[0][1]; for (let i = 1; i < SAIGON.length; i++) { if (ms >= SAIGON[i][0]) o = SAIGON[i][1]; else break; } return o; };
// getTimezoneOffset() is whole minutes, so it hides the LMT seconds. Read the local fields back.
const nodeOffset = (ms) => {
  const d = new Date(ms);
  const u = new Date(0);
  u.setUTCFullYear(d.getFullYear(), d.getMonth(), d.getDate());
  u.setUTCHours(d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
  const off = +u - ms;
  // Local fields past +275760-09-13 cannot be rebuilt as a UTC time value (it would exceed 8.64e15),
  // so fall back to getTimezoneOffset, which is exact there: the offset is a whole +7:00.
  return Number.isNaN(off) ? -d.getTimezoneOffset() * 60000 : off;
};
let checked = 0, bad = [];
const note = (ms) => { checked++; if (offsetAt(ms) !== nodeOffset(ms)) bad.push([ms, offsetAt(ms), nodeOffset(ms)]); };
// every boundary to the millisecond
for (const [start] of SAIGON.slice(1)) for (let d = -2; d <= 2; d++) note(start + d);
// dense sweep 1890..2120 at 6-hour steps
for (let t = Date.UTC(1890, 0, 1); t <= Date.UTC(2120, 0, 1); t += 6 * 3600000) note(t);
// extremes and expanded years
for (const t of [-8.64e15, 8.64e15, -8.64e15 + 1, 8.64e15 - 1, 0, -1]) note(t);
for (let y = -300000; y <= 275000; y += 9973) { const d = new Date(Date.UTC(2000, 5, 1)); d.setUTCFullYear(y); if (Math.abs(+d) <= 8.64e15) note(+d); }
console.log("instants checked", checked, "mismatches", bad.length);
for (const b of bad.slice(0, 10)) console.log("  ", new Date(b[0]).toISOString(), "table", b[1], "node", b[2]);
