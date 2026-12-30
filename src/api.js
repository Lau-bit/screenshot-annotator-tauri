const tauri = window.__TAURI__;
const invoke = tauri?.core?.invoke;
const dialog = tauri?.dialog;

if (!invoke || !dialog) {
  console.error('Tauri API is not available.');
}

const currentWindow = () => tauri?.window?.getCurrentWindow?.();

window.annotatorAPI = {
  // The window is undecorated, so the in-page title bar drives these. Moving and
  // double-click-to-maximize are Tauri's own drag-region script, not these.
  minimizeWindow: () => currentWindow()?.minimize(),
  toggleMaximizeWindow: () => currentWindow()?.toggleMaximize(),
  closeWindow: () => currentWindow()?.close(),
  // Runs before the window closes, however it was asked to; Tauri closes it after.
  onCloseRequested: (callback) => currentWindow()?.onCloseRequested(callback),
  isWindowMaximized: () => currentWindow()?.isMaximized() ?? Promise.resolve(false),
  onWindowResized: (callback) => currentWindow()?.onResized(() => callback()),
  // Hands the press to the OS, which runs its own resize loop (snapping and the
  // minimum size keep working). Direction is a tao ResizeDirection name.
  startResizeDragging: (direction) => currentWindow()?.startResizeDragging(direction),
  readClipboardImage: () => invoke('read_clipboard_image'),
  readImageFile: (filePath) => invoke('read_image_file', { filePath }),
  // The clipboard's number right after it, or null when it failed; see clipboard_number.
  writeClipboardImage: (dataURL) => invoke('write_clipboard_image', { dataUrl: dataURL }),
  clipboardNumber: () => invoke('clipboard_number'),
  saveFile: (opts) => invoke('save_file', { filePath: opts.path, dataUrl: opts.dataURL }),
  saveFileAs: async ({ dataURL, defaultName }) => {
    const filePath = await dialog.save({
      title: 'Save Screenshot As',
      defaultPath: defaultName || 'screenshot.png',
      filters: [{ name: 'PNG Image', extensions: ['png'] }],
    });
    if (!filePath) return null;
    const ok = await invoke('save_file', { filePath, dataUrl: dataURL });
    return ok ? filePath : null;
  },
  pickFolder: () => dialog.open({
    title: 'Select Save Folder',
    directory: true,
    multiple: false,
  }),
  pickImages: (folderPath) => dialog.open({
    title: 'Open Images',
    defaultPath: folderPath || undefined,
    multiple: true,
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'tif', 'tiff'] }],
  }),
  ensureFolder: (folderPath) => invoke('ensure_folder', { folderPath }),
  getDefaultSaveFolder: () => invoke('get_default_save_folder'),
  getSettings: () => invoke('get_settings'),
  setSettings: (data) => invoke('set_settings', { data }),
  saveWindowShape: () => invoke('save_window_shape'),
  setWindowSquareCorners: (square) => invoke('set_window_square_corners', { square }),
};
