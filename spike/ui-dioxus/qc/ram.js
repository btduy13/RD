'use strict';
// Working set of a process and all its descendants (Win32_Process.WorkingSetSize), in MB.
const { execFileSync } = require('child_process');

function treeWorkingSet(rootPid) {
  const json = execFileSync('powershell', ['-NoProfile', '-Command',
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize | ConvertTo-Json -Compress'],
  { encoding: 'utf8', maxBuffer: 64 << 20 });
  const all = JSON.parse(json);
  const kids = new Map();
  for (const p of all) {
    if (!kids.has(p.ParentProcessId)) kids.set(p.ParentProcessId, []);
    kids.get(p.ParentProcessId).push(p);
  }
  const root = all.find(p => p.ProcessId === rootPid);
  if (!root) return null;
  const tree = [];
  // Skip the powershell this function starts (a child of Electron main when called from the JS scenario).
  const measuring = new Set(['powershell.exe', 'conhost.exe']);
  const walk = p => { tree.push(p); for (const c of kids.get(p.ProcessId) || []) if (c.ProcessId !== p.ProcessId && !measuring.has(c.Name)) walk(c); };
  walk(root);
  const byName = {};
  for (const p of tree) byName[p.Name] = +(((byName[p.Name] || 0) + p.WorkingSetSize / 1048576)).toFixed(1);
  return { totalMB: +(tree.reduce((s, p) => s + p.WorkingSetSize, 0) / 1048576).toFixed(1), processes: tree.length, byName };
}

module.exports = { treeWorkingSet };
