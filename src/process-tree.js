import { spawn } from 'node:child_process';

export function terminateProcessTree(child, signal) {
  if (process.platform === 'win32') {
    return new Promise(resolve => {
      const fallback = () => { try { child.kill(signal); } catch {} };
      if (!child.pid) { fallback(); resolve(); return; }
      let settled = false;
      const finish = code => {
        if (settled) return;
        settled = true;
        if (code !== 0) fallback();
        resolve();
      };
      try {
        const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
        killer.once('error', () => finish(null));
        killer.once('close', finish);
      } catch {
        finish(null);
      }
    });
  }

  try {
    if (child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {}
  return undefined;
}
