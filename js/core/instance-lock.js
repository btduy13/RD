'use strict';

// One running app per data folder, whichever shell it is. Tauri (src-tauri/src/instance_lock.rs) takes LockFileEx on
// the same file. Here the file opens with no sharing, so any other open of it fails until this process closes it or
// dies; the OS drops it on a crash, so no lock is ever left behind.

const fs = require('fs');
const path = require('path');

const LOCK_FILE = 'rd-instance.lock';
const HELD_MESSAGE = 'Phần mềm đang mở ở cửa sổ khác (bản cũ hoặc bản mới). Hãy dùng cửa sổ đó, hoặc đóng nó rồi mở lại.';
const TITLE = 'Kế toán Rạng Đông';
// libuv's UV_FS_O_EXLOCK (uv/win.h): open with share mode 0. Node does not export the constant. Windows only, the one
// platform the app ships on; elsewhere the folder is not locked.
const UV_FS_O_EXLOCK = process.platform === 'win32' ? 0x10000000 : 0;

function acquire(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const fd = fs.openSync(path.join(dir, LOCK_FILE), fs.constants.O_RDWR | fs.constants.O_CREAT | UV_FS_O_EXLOCK);
    return { kind: 'Acquired', release: () => fs.closeSync(fd) };
  } catch (error) {
    if (error.code === 'EBUSY') return { kind: 'HeldByOther' };
    return { kind: 'Error', error };
  }
}

// Locks `dir` for the life of the process, or tells the user why not and exits before the store is opened.
function holdOrExit(dir, dialog, exit = process.exit) {
  const lock = acquire(dir);
  switch (lock.kind) {
    case 'Acquired':
      return;
    case 'HeldByOther':
      dialog.showErrorBox(TITLE, HELD_MESSAGE);
      return exit(0);
    case 'Error':
      dialog.showErrorBox(TITLE, `Không khoá được thư mục dữ liệu (${lock.error.message}). Đóng các cửa sổ phần mềm khác rồi mở lại.`);
      return exit(1);
  }
}

module.exports = { LOCK_FILE, HELD_MESSAGE, acquire, holdOrExit };
