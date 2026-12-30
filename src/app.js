'use strict';

// No WebView Back / Refresh / Inspect menu anywhere in the app chrome (the canvas
// pane already suppressed it); text fields keep it for paste.
document.addEventListener('contextmenu', (e) => {
  const t = e.target;
  if (t instanceof Element && t.closest("input, textarea, [contenteditable=''], [contenteditable='true']")) return;
  e.preventDefault();
});

// WebView2 keeps its browser shortcuts in a release build, and a reload throws
// away every open image. Capture phase, so the text box cannot hide them.
document.addEventListener('keydown', (e) => {
  const key = e.key?.toLowerCase();
  if (['f3', 'f5', 'f7'].includes(key) || (e.ctrlKey && ['r', 'p', 'f', 'g', 's'].includes(key))) e.preventDefault();
}, true);

const UNDO_LIMIT = 50;
// Each step is a full-size picture (32 MB at 4K), so the count alone is no limit.
const UNDO_BYTES = 768 * 1024 * 1024; // across all tabs
const ERASE_RADIUS = { small: 7, medium: 15, large: 40 };
const HIGHLIGHT_ALPHA = 0.4;

// Browsers refuse to back a canvas past a fixed edge/area budget (16384px per
// side, 16384^2 total in Chromium/WebView2). Past it the 2D context silently
// paints nothing and toDataURL() returns the empty URL "data:," — which used to
// travel all the way to disk as a 0-byte .png reported as "Saved". Both the
// import and the export path have to know the budget rather than discover it.
const MAX_CANVAS_EDGE = 16384;
const MAX_CANVAS_AREA = 16384 * 16384;

// Largest multiplier that keeps w x h inside both budgets (1 when it fits).
function canvasFitFactor(w, h) {
  return Math.min(1, MAX_CANVAS_EDGE / w, MAX_CANVAS_EDGE / h, Math.sqrt(MAX_CANVAS_AREA / (w * h)));
}

function exceedsCanvasBudget(w, h) {
  return w > MAX_CANVAS_EDGE || h > MAX_CANVAS_EDGE || w * h > MAX_CANVAS_AREA;
}

const state = {
  versions: [],
  activeVersion: -1,
  focusedEditorIndex: 0,
  splitMode: false,
  tool: 'rect',
  color: '#ff9500',
  textSize: 24,
  saveFolder: null,
  // Relative-measurement layer. Ephemeral (never saved to a version or disk) and
  // global — the same guides render over every version and in both split panes,
  // so flipping versions gives a quick cross-version compare.
  // Coordinates are fractions (0..1) of the SCREENSHOT (image), so the layer is
  // anchored to the image content: guides follow the image's pan/zoom and stay
  // glued to the actual UI. They stay screen-axis-aligned though — the render
  // applies translate+scale but NOT the image's rotation.
  measure: {
    on: false,
    axis: 'h',                    // which axis new markers land on: 'h' width, 'v' height
    ref: { x: 0, y: 0, w: 1, h: 1 }, // reference region = "the view" that counts as 100% (image fractions)
    refSet: false,                // has the user positioned the reference? drives the default on activate
    hMarks: [],                   // vertical dividers, fraction 0..1 across ref width
    vMarks: [],                   // horizontal dividers, fraction 0..1 across ref height
  },
};

const tabBar = document.getElementById('tab-bar');
const btnNewTab = document.getElementById('btn-new-tab');
const btnClearWorkspace = document.getElementById('btn-clear-workspace');
const btnSettings = document.getElementById('btn-settings');
const settingsMenu = document.getElementById('settings-menu');
const settingSaveWindowShape = document.getElementById('setting-save-window-shape');
const settingSquareAppCorners = document.getElementById('setting-square-app-corners');
const canvasArea = document.getElementById('canvas-area');
const colorPickerInput = document.getElementById('color-picker-input');
const btnCustomColor = document.getElementById('btn-custom-color');
const folderDisplay = document.getElementById('folder-display');
const btnPickFolder = document.getElementById('btn-pick-folder');
const btnOpenFolder = document.getElementById('btn-open-folder');
const btnSave = document.getElementById('btn-save');
const btnSaveAs = document.getElementById('btn-save-as');
const btnCopyImage = document.getElementById('btn-copy-image');
const btnToggleSplit = document.getElementById('btn-toggle-split');
const scaleDropdown = document.getElementById('scale-dropdown');
const scaleTrigger = document.getElementById('scale-trigger');
const scaleTriggerLabel = document.getElementById('scale-trigger-label');
const scaleMenu = document.getElementById('scale-menu');
let copyScale = 1;
const textSizeSelect = document.getElementById('text-size-select');
const settingAutoSave = document.getElementById('setting-auto-save');
const strokeWidthSelect = document.getElementById('stroke-width-select');
const snapLinesInput = document.getElementById('snap-lines');
const toast = document.getElementById('toast');
const brightnessSlider = document.getElementById('brightness-slider');
const contrastSlider = document.getElementById('contrast-slider');
const brightnessValue = document.getElementById('brightness-value');
const contrastValue = document.getElementById('contrast-value');
const rotationDisplay = document.getElementById('rotation-display');
const btnRotateCW = document.getElementById('btn-rotate-cw');
const btnRotateCCW = document.getElementById('btn-rotate-ccw');
const btnResetRotation = document.getElementById('btn-reset-rotation');
const btnResetBrightness = document.getElementById('btn-reset-brightness');
const btnResetContrast = document.getElementById('btn-reset-contrast');
const btnMeasure = document.getElementById('btn-measure');
const measureControls = document.getElementById('measure-controls');
const measureAxisButtons = document.querySelectorAll('.measure-axis');
const btnMeasureBake = document.getElementById('btn-measure-bake');
const btnMeasureReset = document.getElementById('btn-measure-reset');
const btnMeasureScope = document.getElementById('btn-measure-scope');
const settingMeasureDefaultScreenshot = document.getElementById('setting-measure-default-screenshot');
const settingMeasureOpacity = document.getElementById('setting-measure-opacity');
const settingAutoCrop = document.getElementById('setting-auto-crop');
const btnAutoCrop = document.getElementById('btn-auto-crop');
const autoCropStateLabel = document.getElementById('auto-crop-state');
const autoCropNote = document.getElementById('auto-crop-note');

function getCtx(canvas) {
  return canvas.getContext('2d', { willReadFrequently: true });
}

function makeEditor(index, ids) {
  const editor = {
    index,
    pane: document.getElementById(ids.pane),
    emptyHint: document.getElementById(ids.emptyHint),
    canvasWrapper: document.getElementById(ids.canvasWrapper),
    baseCanvas: document.getElementById(ids.baseCanvas),
    canvas: document.getElementById(ids.canvas),
    cropOverlay: document.getElementById(ids.cropOverlay),
    textInputWrapper: document.getElementById(ids.textInputWrapper),
    textInput: document.getElementById(ids.textInput),
    textDragHandle: document.getElementById(ids.textDragHandle),
    measureLayer: document.getElementById(ids.measureLayer),
    pickMarker: document.getElementById(ids.pickMarker),
    versionIndex: -1,
    zoom: 1,
    panX: 0,
    panY: 0,
    isDrawing: false,
    startX: 0,
    startY: 0,
    snapshot: null,
    preActionSnapshot: null,
    cropFrame: { x: 0, y: 0, w: 0, h: 0 },
    cropDragging: null,
    isPanning: false,
    panStartX: 0,
    panStartY: 0,
    isRotating: false,
    viewAdjusted: false,
    rotateCenter: { x: 0, y: 0 },
    rotateStartAngle: 0,
    rotateStartMouseAngle: 0,
    textClickX: 0,
    textClickY: 0,
    textDragging: false,
    blankPress: null, // where a drag on the empty pane began
    pointer: null, // the mouse in the pane, while it is on the picture
  };
  // The Compare tool's two pixels, A and B.
  editor.compareMarkers = ['A', 'B'].map((letter) => {
    const marker = document.createElement('div');
    marker.className = 'pick-marker pixel';
    marker.dataset.letter = letter;
    marker.hidden = true;
    editor.canvasWrapper.append(marker);
    return marker;
  });
  // Around what was copied of the picture, and in words in the corner of the pane.
  editor.copiedMark = Object.assign(document.createElement('div'), { className: 'copied-mark', hidden: true });
  editor.canvasWrapper.append(editor.copiedMark);
  editor.pane.append(Object.assign(document.createElement('div'), { className: 'copied-label', textContent: '✓ In clipboard' }));
  editor.baseCtx = getCtx(editor.baseCanvas);
  editor.ctx = getCtx(editor.canvas);
  return editor;
}

const editors = [
  makeEditor(0, {
    pane: 'editor-left',
    emptyHint: 'empty-hint',
    canvasWrapper: 'canvas-wrapper',
    baseCanvas: 'base-canvas',
    canvas: 'canvas',
    cropOverlay: 'crop-overlay',
    textInputWrapper: 'text-input-wrapper',
    textInput: 'text-input',
    textDragHandle: 'text-drag-handle',
    measureLayer: 'measure-layer',
    pickMarker: 'pick-marker',
  }),
  makeEditor(1, {
    pane: 'editor-right',
    emptyHint: 'empty-hint-right',
    canvasWrapper: 'canvas-wrapper-right',
    baseCanvas: 'base-canvas-right',
    canvas: 'canvas-right',
    cropOverlay: 'crop-overlay-right',
    textInputWrapper: 'text-input-wrapper-right',
    textInput: 'text-input-right',
    textDragHandle: 'text-drag-handle-right',
    measureLayer: 'measure-layer-right',
    pickMarker: 'pick-marker-right',
  }),
];

let appSettings = defaultAppSettings();
let toastTimer;

function defaultAppSettings() {
  return { squareAppCorners: false, measureOpacity: 0.9, measureDefaultScreenshot: true, autoCropToZoom: true, strokeWidth: 6, snapLines: false, toolVariations: toolVariations.normalize(), autoSaveEnabled: true };
}

// Shape/pen line thickness, in image pixels. Only the dropdown's values are
// accepted, so a hand-edited or stale settings.json can't leave the select blank.
const STROKE_WIDTHS = [1, 2, 3, 4, 6, 8, 12];

function normalizeStrokeWidth(w) {
  const n = Number(w);
  return STROKE_WIDTHS.includes(n) ? n : 6;
}

function normalizeAppSettings(settings) {
  const s = settings || {};
  return {
    ...defaultAppSettings(),
    ...s,
    squareAppCorners: !!s.squareAppCorners,
    measureOpacity: Number.isFinite(s.measureOpacity) ? clamp(s.measureOpacity, 0.2, 1) : 0.9,
    // default true unless explicitly disabled
    measureDefaultScreenshot: s.measureDefaultScreenshot !== false,
    autoCropToZoom: s.autoCropToZoom !== false,
    strokeWidth: normalizeStrokeWidth(s.strokeWidth),
    snapLines: s.snapLines === true,
    toolVariations: toolVariations.normalize(s.toolVariations),
    autoSaveEnabled: s.autoSaveEnabled !== false,
  };
}

function applyAppSettingsInputs() {
  settingSquareAppCorners.checked = appSettings.squareAppCorners;
  settingAutoCrop.checked = appSettings.autoCropToZoom;
  settingAutoSave.checked = appSettings.autoSaveEnabled;
  updateAutoCropIndicator();
  strokeWidthSelect.value = String(appSettings.strokeWidth);
  snapLinesInput.checked = appSettings.snapLines;
  toolVariations.show();
  settingMeasureDefaultScreenshot.checked = appSettings.measureDefaultScreenshot;
  settingMeasureOpacity.value = Math.round(appSettings.measureOpacity * 100);
  const scopeShot = appSettings.measureDefaultScreenshot;
  btnMeasureScope.classList.toggle('active', scopeShot);
  btnMeasureScope.title = scopeShot
    ? 'Reference locked to screenshot dimensions — click to use full app area'
    : 'Reference locked to full app area — click to use screenshot dimensions';
}

async function loadAppSettings() {
  try {
    appSettings = normalizeAppSettings(await window.annotatorAPI.getSettings());
  } catch (error) {
    console.error('Failed to load app settings:', error);
    appSettings = defaultAppSettings();
  }
  applyAppSettingsInputs();
}

async function saveAppSettings() {
  try {
    await window.annotatorAPI.setSettings(appSettings);
  } catch (error) {
    console.error('Failed to save app settings:', error);
  }
  applyAppSettingsInputs();
}

function showToast(msg) {
  clearTimeout(toastTimer);
  toast.textContent = msg;
  toast.classList.add('show');
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2200);
}

function setSettingsMenuOpen(open) {
  settingsMenu.classList.toggle('open', open);
  settingsMenu.setAttribute('aria-hidden', open ? 'false' : 'true');
  btnSettings.classList.toggle('active', open);
}

btnSettings.addEventListener('click', (e) => {
  e.stopPropagation();
  setSettingsMenuOpen(!settingsMenu.classList.contains('open'));
});

settingsMenu.addEventListener('click', (e) => e.stopPropagation());
document.addEventListener('click', () => setSettingsMenuOpen(false));

// ── Custom title bar ──────────────────────────────────────────────────────────
// The window is undecorated, so the strip at the top of the page IS the frame:
// Tauri's drag-region script moves it and maximizes on double-click; this adds
// the three buttons, the maximize/restore glyph and the edge resize grips.

const titlebar = document.getElementById('titlebar');
const titlebarMaximize = document.getElementById('titlebar-maximize');

async function syncMaximizedState() {
  try {
    const maximized = !!(await window.annotatorAPI.isWindowMaximized());
    document.body.classList.toggle('window-maximized', maximized);
    titlebarMaximize.title = maximized ? 'Restore down' : 'Maximize';
    titlebarMaximize.setAttribute('aria-label', titlebarMaximize.title);
  } catch {}
}

document.getElementById('titlebar-minimize').addEventListener('click', () => {
  window.annotatorAPI.minimizeWindow();
});
titlebarMaximize.addEventListener('click', async () => {
  await window.annotatorAPI.toggleMaximizeWindow();
  syncMaximizedState();
});
document.getElementById('titlebar-close').addEventListener('click', () => {
  window.annotatorAPI.closeWindow();
});

// Every way to close comes through here: the button, Alt+F4, the taskbar. An error
// must not get out, or the window would stay open.
async function finishBeforeClosing() {
  try {
    saveVisibleEditorsToVersions();
    // Let the last write finish, but not forever: the folder may be unreachable.
    if (flushAutosave() || autosaveBusy) {
      await Promise.race([autosaveQueue, new Promise((resolve) => setTimeout(resolve, 3000))]);
    }
  } catch (error) {
    console.error('Failed to save before closing:', error);
  }
}
Promise.resolve(window.annotatorAPI.onCloseRequested(finishBeforeClosing)).catch((error) => {
  console.error('Failed to watch for the window closing:', error);
});

// A press on the strip goes to the OS as a window drag, so no click ever reaches
// document and open menus would stay open while the window moves under them.
titlebar.addEventListener('mousedown', () => {
  setSettingsMenuOpen(false);
  setScaleMenuOpen(false);
});

for (const grip of document.querySelectorAll('#resize-grips .resize-grip')) {
  grip.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    window.annotatorAPI.startResizeDragging(grip.dataset.resizeDir);
  });
}

// Aero Snap and the strip's own double-click maximize without the button, so
// the glyph follows the window rather than the click made here.
Promise.resolve(window.annotatorAPI.onWindowResized(syncMaximizedState)).catch(() => {});
syncMaximizedState();

window.addEventListener('blur', () => document.body.classList.add('window-inactive'));
window.addEventListener('focus', () => document.body.classList.remove('window-inactive'));

settingSaveWindowShape.addEventListener('click', async () => {
  try {
    await window.annotatorAPI.saveWindowShape();
    showToast('Window shape saved');
  } catch (error) {
    console.error('Failed to save window shape:', error);
    showToast('Failed to save window shape');
  }
});

settingSquareAppCorners.addEventListener('change', async () => {
  appSettings.squareAppCorners = settingSquareAppCorners.checked;
  await saveAppSettings();
  try {
    await window.annotatorAPI.setWindowSquareCorners(appSettings.squareAppCorners);
  } catch (error) {
    console.error('Failed to set square app corners:', error);
  }
});

async function setAutoCropToZoom(on) {
  appSettings.autoCropToZoom = !!on;
  updateAutoCropIndicator();
  await saveAppSettings();
}

settingAutoSave.addEventListener('change', () => {
  appSettings.autoSaveEnabled = settingAutoSave.checked;
  saveAppSettings();
});

settingAutoCrop.addEventListener('change', () => setAutoCropToZoom(settingAutoCrop.checked));
btnAutoCrop.addEventListener('click', () => setAutoCropToZoom(!appSettings.autoCropToZoom));

function activeEditor() {
  return editors[state.focusedEditorIndex];
}

function activeVersion() {
  const editor = activeEditor();
  return editor.versionIndex >= 0 ? state.versions[editor.versionIndex] : null;
}

function visibleEditors() {
  return editors.filter((editor) => !editor.pane.hidden);
}

function otherVisibleEditor(editor) {
  return visibleEditors().find((candidate) => candidate !== editor) || null;
}

function isVersionOpenInOtherEditor(editor, versionIndex) {
  const other = otherVisibleEditor(editor);
  return !!other && other.versionIndex === versionIndex;
}

function firstAvailableVersionIndex(editor, preferredIndex = -1) {
  if (preferredIndex >= 0 && preferredIndex < state.versions.length && !isVersionOpenInOtherEditor(editor, preferredIndex)) {
    return preferredIndex;
  }
  for (let i = 0; i < state.versions.length; i++) {
    if (!isVersionOpenInOtherEditor(editor, i)) return i;
  }
  return -1;
}

function ensureUniqueVisibleEditors() {
  const [left, right] = editors;
  if (!state.splitMode || right.pane.hidden) return;
  if (left.versionIndex < 0 || right.versionIndex < 0) return;
  if (left.versionIndex !== right.versionIndex) return;

  const replacement = firstAvailableVersionIndex(right, right.versionIndex);
  if (replacement >= 0 && replacement !== left.versionIndex) {
    right.versionIndex = replacement;
    loadVersionToEditor(right, state.versions[replacement], { fit: true });
  } else {
    clearEditor(right);
  }
}

const isTyping = (editor) => editor.textInputWrapper.style.display === 'block';

function hasActiveTextInput() {
  return editors.some((editor) => document.activeElement === editor.textInput);
}

function focusEditor(editor, { updateControls = true } = {}) {
  if (editor.pane.hidden) return;
  state.focusedEditorIndex = editor.index;
  state.activeVersion = editor.versionIndex;
  editors.forEach((candidate) => {
    candidate.pane.classList.toggle('focused', candidate === editor);
  });
  if (updateControls) updateActiveControls();
  renderTabs();
}

function clearEditor(editor) {
  marks.clear();
  editor.versionIndex = -1;
  editor.zoom = 1;
  editor.panX = 0;
  editor.panY = 0;
  editor.viewAdjusted = false;
  setDrawing(editor, false);
  editor.snapshot = null;
  editor.preActionSnapshot = null;
  editor.cropDragging = null;
  editor.isPanning = false;
  editor.isRotating = false;
  editor.textDragging = false;
  editor.blankPress = null;
  editor.pointer = null;
  syncRing(editor);
  editor.baseCanvas.width = 0;
  editor.baseCanvas.height = 0;
  editor.canvas.width = 0;
  editor.canvas.height = 0;
  editor.baseCanvas.style.filter = '';
  editor.canvasWrapper.style.transform = '';
  editor.cropOverlay.classList.remove('active');
  editor.textInputWrapper.style.display = 'none';
  editor.emptyHint.style.display = '';
  editor.pane.classList.add('empty');
  schedulePickRefresh();
}

function imageDataToCanvas(imageData) {
  const tmp = document.createElement('canvas');
  tmp.width = imageData.width;
  tmp.height = imageData.height;
  tmp.getContext('2d').putImageData(imageData, 0, 0);
  return tmp;
}

function getCanvasPos(editor, e) {
  const v = editor.versionIndex >= 0 ? state.versions[editor.versionIndex] : null;
  const rotation = v ? v.rotation : 0;

  if (rotation === 0) {
    const rect = editor.canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) / editor.zoom,
      y: (e.clientY - rect.top) / editor.zoom,
    };
  }

  const areaRect = editor.pane.getBoundingClientRect();
  const screenCX = areaRect.left + editor.panX + editor.canvas.width * editor.zoom / 2;
  const screenCY = areaRect.top + editor.panY + editor.canvas.height * editor.zoom / 2;
  const dx = e.clientX - screenCX;
  const dy = e.clientY - screenCY;
  const rad = -rotation * Math.PI / 180;
  const udx = dx * Math.cos(rad) - dy * Math.sin(rad);
  const udy = dx * Math.sin(rad) + dy * Math.cos(rad);

  return {
    x: udx / editor.zoom + editor.canvas.width / 2,
    y: udy / editor.zoom + editor.canvas.height / 2,
  };
}

// A mouse movement on screen, as a movement across the (maybe rotated) image.
function imageDelta(editor, dx, dy) {
  const rad = -(state.versions[editor.versionIndex]?.rotation || 0) * Math.PI / 180;
  return {
    dx: (dx * Math.cos(rad) - dy * Math.sin(rad)) / editor.zoom,
    dy: (dx * Math.sin(rad) + dy * Math.cos(rad)) / editor.zoom,
  };
}

function setupCtx(editor) {
  editor.ctx.strokeStyle = state.color;
  editor.ctx.fillStyle = state.color;
  editor.ctx.lineWidth = appSettings.strokeWidth;
  editor.ctx.lineJoin = 'round';
  editor.ctx.lineCap = 'round';
  editor.ctx.globalCompositeOperation = 'source-over';
}

// Turn a dragged line into a horizontal or vertical one, whichever is closer.
// "Horizontal" means as seen on screen, so a rotated image is snapped in its
// rotated view. The line starts where the press was and ends level with the cursor.
function snapLine(editor, x1, y1, x2, y2) {
  const rotation = state.versions[editor.versionIndex]?.rotation || 0;
  const rad = rotation * Math.PI / 180;
  const [cos, sin] = [Math.cos(rad), Math.sin(rad)];
  let dx = (x2 - x1) * cos - (y2 - y1) * sin;
  let dy = (x2 - x1) * sin + (y2 - y1) * cos;
  if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0;
  x2 = x1 + dx * cos + dy * sin;
  y2 = y1 - dx * sin + dy * cos;
  if (rotation % 90 === 0) {
    // Center it on whole pixels, or a thin line smears across two rows.
    const offset = (editor.ctx.lineWidth % 2) / 2;
    const align = (n) => Math.round(n - offset) + offset;
    if (Math.abs(y2 - y1) < 1e-6) y1 = y2 = align(y1);
    if (Math.abs(x2 - x1) < 1e-6) x1 = x2 = align(x1);
  }
  return [x1, y1, x2, y2];
}

const isFilledVariation = () => ['filled', 'highlight'].includes(toolVariations.of(state.tool));

// The dragged box of a rectangle or circle. A filled rectangle has no line to soften
// its edge, so it goes on whole pixels: half a pixel would leave a faint rim.
function shapeBox(x1, y1, x2, y2) {
  if (state.tool === 'rect' && isFilledVariation()) [x1, y1, x2, y2] = [x1, y1, x2, y2].map(Math.round);
  const [w, h] = [Math.abs(x2 - x1), Math.abs(y2 - y1)];
  const radius = toolVariations.of(state.tool) === 'rounded' ? Math.min(w / 2, h / 2, Math.max(8, appSettings.strokeWidth * 2.5)) : 0;
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w, h, radius };
}

// A line as its shaft and the triangles at its ends. The shaft stops inside a head,
// so that its round end cannot show past the point.
function lineParts(x1, y1, x2, y2) {
  const variation = toolVariations.of('line');
  const length = Math.hypot(x2 - x1, y2 - y1);
  const heads = [];
  if (!length || !['arrow', 'double'].includes(variation)) return { shaft: [x1, y1, x2, y2], heads, length };
  const [ux, uy] = [(x2 - x1) / length, (y2 - y1) / length];
  const size = Math.min(Math.max(10, appSettings.strokeWidth * 4), length * (variation === 'double' ? 0.45 : 0.8));
  const head = (x, y, dir) => { // dir: 1 = points along the line
    const [bx, by] = [x - ux * size * dir, y - uy * size * dir];
    const half = size * 0.48;
    heads.push([x, y, bx - uy * half, by + ux * half, bx + uy * half, by - ux * half]);
    return [x - ux * size * 0.7 * dir, y - uy * size * 0.7 * dir];
  };
  const end = head(x2, y2, 1);
  const start = variation === 'double' ? head(x1, y1, -1) : [x1, y1];
  return { shaft: [...start, ...end], heads, length };
}

const dashes = () => {
  const unit = Math.max(2, appSettings.strokeWidth);
  return [unit * 2, unit * 2.6]; // the round ends take one unit off each gap
};

// Returns false when there was nothing to draw: a click that fills no area.
function drawShapePreview(editor, x1, y1, x2, y2) {
  const { ctx } = editor;
  ctx.save();
  ctx.beginPath();
  let drawn = true;
  if (state.tool === 'line') {
    if (appSettings.snapLines) [x1, y1, x2, y2] = snapLine(editor, x1, y1, x2, y2);
    const { shaft, heads, length } = lineParts(x1, y1, x2, y2);
    if (toolVariations.of('line') === 'dashed') ctx.setLineDash(dashes());
    drawn = length > 0 || toolVariations.of('line') === 'plain';
    if (drawn) {
      ctx.moveTo(shaft[0], shaft[1]);
      ctx.lineTo(shaft[2], shaft[3]);
      ctx.stroke();
    }
    for (const [ax, ay, bx, by, cx, cy] of heads) {
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.lineTo(cx, cy);
      ctx.fill();
    }
  } else {
    const { x, y, w, h, radius } = shapeBox(x1, y1, x2, y2);
    if (state.tool === 'circle') ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    else if (radius) ctx.roundRect(x, y, w, h, radius);
    else ctx.rect(x, y, w, h);
    if (isFilledVariation()) {
      if (toolVariations.of(state.tool) === 'highlight') ctx.globalAlpha = HIGHLIGHT_ALPHA;
      ctx.fill();
      drawn = w > 0 && h > 0;
    } else ctx.stroke();
  }
  ctx.restore();
  return drawn;
}

// The same shape as an SVG element, for marks.settle. Null for a mere click.
function shapeElement(editor, x1, y1, x2, y2) {
  if (Math.hypot(x2 - x1, y2 - y1) * editor.zoom < 3) return null;
  if (state.tool === 'line') {
    if (appSettings.snapLines) [x1, y1, x2, y2] = snapLine(editor, x1, y1, x2, y2);
    const { shaft } = lineParts(x1, y1, x2, y2);
    const attrs = { x1: shaft[0], y1: shaft[1], x2: shaft[2], y2: shaft[3] };
    if (toolVariations.of('line') === 'dashed') attrs['stroke-dasharray'] = dashes().join(' ');
    return { tag: 'line', attrs };
  }
  const { x, y, w, h, radius } = shapeBox(x1, y1, x2, y2);
  if (state.tool === 'rect') return { tag: 'rect', attrs: { x, y, width: w, height: h, rx: radius } };
  if (state.tool === 'circle') return { tag: 'ellipse', attrs: { cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2 } };
  return null;
}

const highlighterWidth = () => Math.max(12, appSettings.strokeWidth * 3);

// Show how much the eraser or highlighter covers, around the pointer.
function syncRing(editor) {
  let size = 0; // in image pixels
  if (state.tool === 'erase') size = ERASE_RADIUS[toolVariations.of('erase')] * 2;
  else if (state.tool === 'draw' && toolVariations.of('draw') === 'highlighter') size = highlighterWidth();
  marks.ring(editor.pane, editor.versionIndex >= 0 ? editor.pointer : null, size * editor.zoom);
}

// See-through ink would darken wherever two pieces of one stroke overlap, so the
// whole stroke is drawn again as one line each time it grows.
function drawHighlighterStroke(editor) {
  const { ctx } = editor;
  ctx.putImageData(editor.snapshot, 0, 0);
  setupCtx(editor);
  ctx.save();
  ctx.globalAlpha = HIGHLIGHT_ALPHA;
  ctx.lineWidth = highlighterWidth();
  ctx.beginPath();
  ctx.moveTo(...editor.strokePoints[0]);
  for (const point of editor.strokePoints) ctx.lineTo(...point);
  ctx.stroke();
  ctx.restore();
}

// An undo entry is the whole editable state of a version, not just its pixels.
// Rotation, brightness and contrast used to sit outside the history, so Ctrl+Z
// after a rotate skipped past it and silently threw away the previous drawing.
function versionSnapshot(editor, v) {
  if (!v || !editor.canvas.width || !editor.canvas.height) return null;
  return {
    image: editor.ctx.getImageData(0, 0, editor.canvas.width, editor.canvas.height),
    rotation: v.rotation,
    brightness: v.brightness,
    contrast: v.contrast,
    edit: v.edit,
  };
}

function restoreVersionSnapshot(editor, v, snap) {
  editor.ctx.putImageData(snap.image, 0, 0);
  v.annotationData = snap.image;
  v.brightness = snap.brightness;
  v.contrast = snap.contrast;
  applyBC(editor);
  if (v.rotation !== snap.rotation) turnVersion(editor.versionIndex, snap.rotation);
}

// The part of the picture two snapshots differ in, in image pixels. Turning it or
// changing its brightness or contrast is a change to all of it. Null when nothing differs.
function changedRect(a, b) {
  const { width, height } = b.image;
  const whole = { x: 0, y: 0, w: width, h: height };
  if (a.rotation !== b.rotation || a.brightness !== b.brightness || a.contrast !== b.contrast) return whole;
  if (a.image.width !== width || a.image.height !== height) return whole;
  const p = new Uint32Array(a.image.data.buffer);
  const q = new Uint32Array(b.image.data.buffer);
  let first = 0;
  while (first < p.length && p[first] === q[first]) first++;
  if (first === p.length) return null;
  let last = p.length - 1;
  while (p[last] === q[last]) last--;
  const top = Math.floor(first / width);
  const bottom = Math.floor(last / width);
  let left = width;
  let right = -1;
  for (let y = top; y <= bottom; y++) {
    const row = y * width;
    for (let x = 0; x < left; x++) if (p[row + x] !== q[row + x]) left = x;
    for (let x = width - 1; x > right; x--) if (p[row + x] !== q[row + x]) right = x;
  }
  return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

// Undo and redo light up what they changed; words only when that cannot be seen.
function showStep(editor, before, after, words) {
  const rect = motion.isOn('undo') && changedRect(before, after);
  const visible = rect && visibleImageRect(editor);
  const seen = visible && intersectRect(rect, visible);
  if (!seen || !marks.flash(editor.canvasWrapper, rect, editor.zoom)) showToast(words);
  else toast.classList.remove('show'); // an older message is no longer about this
}

function pushUndo(editor, snapshot) {
  const v = editor.versionIndex >= 0 ? state.versions[editor.versionIndex] : null;
  if (!v || !snapshot) return;
  v.undoStack.push(snapshot);
  if (v.undoStack.length > UNDO_LIMIT) v.undoStack.shift();
  v.redoStack = [];
  trimUndoMemory();
}

// Drop the oldest step of whichever tab holds the most history until all of it
// fits, always leaving each tab at least its latest step.
function trimUndoMemory() {
  const bytes = (stack) => stack.reduce((sum, snap) => sum + snap.image.data.length, 0);
  let total = state.versions.reduce((sum, v) => sum + bytes(v.undoStack) + bytes(v.redoStack), 0);
  while (total > UNDO_BYTES) {
    const trimmable = state.versions.filter((v) => v.undoStack.length > 1);
    if (!trimmable.length) return;
    const largest = trimmable.reduce((a, b) => (bytes(b.undoStack) > bytes(a.undoStack) ? b : a));
    total -= largest.undoStack.shift().image.data.length;
  }
}

// Record the pre-change state for an edit that isn't a canvas stroke
// (rotate buttons, ctrl+drag rotate, the brightness/contrast sliders).
function pushVersionUndo(editor = activeEditor()) {
  const v = editor.versionIndex >= 0 ? state.versions[editor.versionIndex] : null;
  pushUndo(editor, versionSnapshot(editor, v));
}

function saveEditorCanvasToVersion(editor) {
  if (editor.versionIndex < 0 || editor.canvas.width === 0) return;
  state.versions[editor.versionIndex].annotationData =
    editor.ctx.getImageData(0, 0, editor.canvas.width, editor.canvas.height);
}

function saveVisibleEditorsToVersions() {
  // Whatever comes next may put another image in the pane, so a stroke still
  // being drawn, or text still being typed, ends here, on the image it belongs to.
  editors.forEach((editor) => {
    finishDrawing(editor);
    commitText(editor);
  });
  visibleEditors().forEach(saveEditorCanvasToVersion);
}

const rotationText = (degrees) => ((Math.round(degrees) % 360) + 360) % 360 + '°';

function applyTransform(editor) {
  const v = editor.versionIndex >= 0 ? state.versions[editor.versionIndex] : null;
  const rotation = v ? v.rotation : 0;
  const cx = editor.canvas.width / 2;
  const cy = editor.canvas.height / 2;
  editor.canvasWrapper.style.transform =
    `translate(${editor.panX}px,${editor.panY}px) scale(${editor.zoom}) ` +
    `translate(${cx}px,${cy}px) rotate(${rotation}deg) translate(${-cx}px,${-cy}px)`;
  // Lets overlays inside the scaled wrapper keep a constant on-screen line width.
  editor.canvasWrapper.style.setProperty('--inv-zoom', 1 / editor.zoom);

  if (editor === activeEditor()) {
    rotationDisplay.textContent = rotationText(rotation);
    updateAutoCropIndicator();
  }
  showCopied();

  // Keep the image-anchored measure overlay glued to the image as it pans/zooms.
  // (renderMeasureEditor is a function declaration, hoisted, so this is safe here.)
  if (state.measure.on) renderMeasureEditor(editor);
  syncRing(editor);
}

// How much room the image takes at zoom 1, turned as it is.
function turnedSize(editor) {
  const { width, height } = editor.canvas;
  const rad = (state.versions[editor.versionIndex]?.rotation || 0) * Math.PI / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  return { w: width * cos + height * sin, h: width * sin + height * cos };
}

// The zoom at which the image is fully shown along its tighter axis — exactly
// what a paste lands on. Zooming out past it only shrinks an already-complete
// picture into the middle of the pane, so it is the floor. Capped at 1 so an
// image smaller than the pane (whose fit blows it up) can still be brought back
// to native 1:1; both ends of that cap are a "100%" view, of the pane or of the
// pixels, and neither hides part of the image.
function fitZoomFor(editor) {
  const availW = editor.pane.clientWidth;
  const availH = editor.pane.clientHeight;
  if (!availW || !availH || !editor.canvas.width || !editor.canvas.height) return null;
  const { w, h } = turnedSize(editor);
  return Math.min(availW / w, availH / h);
}

function minZoomFor(editor) {
  const fit = fitZoomFor(editor);
  return fit === null ? 0.05 : Math.min(fit, 1);
}

// True when the view sits on that floor — the state in which the whole image is
// on show and auto-crop deliberately stands down, however the image is panned.
function atMinZoom(editor) {
  if (editor.versionIndex < 0) return true;
  return editor.zoom <= minZoomFor(editor) * 1.001;
}

function fitToArea(editor) {
  const fit = fitZoomFor(editor);
  if (fit === null) return;
  editor.zoom = fit;
  editor.panX = (editor.pane.clientWidth - editor.canvas.width * editor.zoom) / 2;
  editor.panY = (editor.pane.clientHeight - editor.canvas.height * editor.zoom) / 2;
  editor.viewAdjusted = false;
  applyTransform(editor);
}

// Keep the image from being panned out of reach. Either way round it must keep
// `over` pixels inside the pane so it can never be lost off-screen — but that is
// the ONLY constraint: at minimum zoom the image may still be pushed past the
// pane edges, so an edge can be worked on without it sitting under a toolbar.
function clampPan(editor) {
  if (!editor.canvas.width || !editor.canvas.height) return;
  const { w, h } = turnedSize(editor);
  const clampAxis = (pan, size, turned, pane) => {
    const img = turned * editor.zoom;
    // It turns about its middle, so a turned image does not begin where its pan is.
    const inset = (size - turned) * editor.zoom / 2;
    const over = Math.min(60, img);
    const start = pan + inset;
    return (img >= pane
      ? clamp(start, pane - over - img, over)    // large: cover the pane, ±over margin
      : clamp(start, over - img, pane - over))   // small: free to leave, `over` stays
      - inset;
  };
  editor.panX = clampAxis(editor.panX, editor.canvas.width, w, editor.pane.clientWidth);
  editor.panY = clampAxis(editor.panY, editor.canvas.height, h, editor.pane.clientHeight);
}

// A pane that grew (a resize, a DPI change, leaving split view) raises the floor
// under a view the user set by hand. Pull the zoom back up around the pane centre
// rather than leaving it below the minimum it is now supposed to obey.
function clampView(editor) {
  const min = minZoomFor(editor);
  if (editor.zoom < min) {
    const paneW = editor.pane.clientWidth;
    const paneH = editor.pane.clientHeight;
    const canvasX = (paneW / 2 - editor.panX) / editor.zoom;
    const canvasY = (paneH / 2 - editor.panY) / editor.zoom;
    editor.zoom = min;
    editor.panX = paneW / 2 - canvasX * min;
    editor.panY = paneH / 2 - canvasY * min;
  }
  clampPan(editor);
}

// After a turn the image needs another zoom to be seen whole. One that was shown whole
// (`whole`: it was at minimum zoom) stays so; a closer view stays as close.
function refitTurned(editor, whole) {
  if (!editor.viewAdjusted) {
    fitToArea(editor);
    return;
  }
  const min = minZoomFor(editor);
  if (whole || editor.zoom < min) {
    editor.panX += editor.canvas.width * (editor.zoom - min) / 2; // its middle stays put
    editor.panY += editor.canvas.height * (editor.zoom - min) / 2;
    editor.zoom = min;
  }
  clampPan(editor);
  applyTransform(editor);
}

function turnVersion(versionIndex, degrees) {
  const shown = visibleEditors().filter((editor) => editor.versionIndex === versionIndex);
  const whole = shown.map(atMinZoom);
  state.versions[versionIndex].rotation = degrees;
  shown.forEach((editor, i) => refitTurned(editor, whole[i]));
}

// The slice of the image, in image pixels, that the pane is showing right now —
// the inverse of applyTransform's CSS (pan, then zoom, then rotate about the
// canvas centre). Under rotation the visible region is a rotated rectangle, and
// this returns its axis-aligned bounding box, which is what a crop can express.
function visibleImageRect(editor) {
  const paneW = editor.pane.clientWidth;
  const paneH = editor.pane.clientHeight;
  const z = editor.zoom;
  if (!paneW || !paneH || !z || !editor.canvas.width || !editor.canvas.height) return null;

  const v = editor.versionIndex >= 0 ? state.versions[editor.versionIndex] : null;
  const rad = -(v ? v.rotation : 0) * Math.PI / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = editor.canvas.width / 2;
  const cy = editor.canvas.height / 2;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [sx, sy] of [[0, 0], [paneW, 0], [0, paneH], [paneW, paneH]]) {
    const ux = (sx - editor.panX) / z - cx;
    const uy = (sy - editor.panY) / z - cy;
    const x = ux * cos - uy * sin + cx;
    const y = ux * sin + uy * cos + cy;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const x = Math.floor(minX);
  const y = Math.floor(minY);
  return { x, y, w: Math.ceil(maxX) - x, h: Math.ceil(maxY) - y };
}

function intersectRect(a, b) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x;
  const h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

function currentCropRect(editor) {
  return editor.cropFrame.w > 0 && editor.cropFrame.h > 0
    ? editor.cropFrame
    : { x: 0, y: 0, w: editor.canvas.width, h: editor.canvas.height };
}

// Will the NEXT copy be cropped to the visible area? Off when the setting is
// off, when there is no image, and — the point of the minimum-zoom floor — when
// the whole image is already on show, whatever the pan. Also off when a zoom
// above the floor still leaves nothing hidden (a picture smaller than the pane),
// so the lamp only claims a difference that the clipboard will actually show.
function autoCropActive(editor) {
  if (!appSettings.autoCropToZoom || editor.versionIndex < 0) return false;
  if (atMinZoom(editor)) return false;
  const visible = visibleImageRect(editor);
  if (!visible) return false;
  const crop = currentCropRect(editor);
  const inter = intersectRect(crop, visible);
  return !!inter && (inter.w < crop.w || inter.h < crop.h);
}

function updateAutoCropIndicator() {
  if (!btnAutoCrop) return;
  const editor = activeEditor();
  const on = !!appSettings.autoCropToZoom;
  const active = on && autoCropActive(editor);
  btnAutoCrop.classList.toggle('state-active', active);
  btnAutoCrop.classList.toggle('state-armed', on && !active);
  btnAutoCrop.classList.toggle('state-off', !on);
  btnAutoCrop.setAttribute('aria-pressed', on ? 'true' : 'false');
  // Armed-but-idle carries no word: the lamp alone says it.
  if (autoCropStateLabel) autoCropStateLabel.textContent = !on ? 'OFF' : active ? 'Cropping' : '';
  if (autoCropNote) autoCropNote.hidden = !active;
  // Frame the pane whose copy will be cropped, so the state is visible where
  // the eye already is — not only in the bottom-bar corner.
  editors.forEach((ed) => ed.pane.classList.toggle('autocrop-live', active && ed === editor));
  btnAutoCrop.title = !on
    ? 'Auto-crop off — Copy takes the whole image (click to turn on)'
    : active
      ? 'Auto-crop on — Copy takes only the visible area (click to turn off)'
      : 'Auto-crop on but idle — at minimum zoom the whole image is copied (click to turn off)';
}

// The frame the image was last given, or all of it.
function initCropFrame(editor) {
  editor.cropFrame = { ...(state.versions[editor.versionIndex]?.cropFrame
    || { x: 0, y: 0, w: editor.canvas.width, h: editor.canvas.height }) };
  updateCropOverlayDOM(editor);
  editor.cropOverlay.classList.toggle('active', editor.canvas.width > 0);
}

function updateCropOverlayDOM(editor) {
  const { x, y, w, h } = editor.cropFrame;
  editor.cropOverlay.style.left = x + 'px';
  editor.cropOverlay.style.top = y + 'px';
  editor.cropOverlay.style.setProperty('--w', w + 'px');
  editor.cropOverlay.style.setProperty('--h', h + 'px');
}

function applyBC(editor) {
  schedulePickRefresh();
  const v = editor.versionIndex >= 0 ? state.versions[editor.versionIndex] : null;
  if (!v) {
    editor.baseCanvas.style.filter = '';
    return;
  }
  editor.baseCanvas.style.filter = `brightness(${v.brightness / 100}) contrast(${v.contrast / 100})`;
}

function updateActiveControls() {
  updateAutoCropIndicator();
  const v = activeVersion();
  if (!v) {
    brightnessSlider.value = 100;
    contrastSlider.value = 100;
    brightnessValue.textContent = '100';
    contrastValue.textContent = '100';
    rotationDisplay.textContent = '0°';
    return;
  }
  brightnessSlider.value = v.brightness;
  contrastSlider.value = v.contrast;
  brightnessValue.textContent = v.brightness;
  contrastValue.textContent = v.contrast;
  rotationDisplay.textContent = rotationText(v.rotation);
}

function loadVersionToEditor(editor, v, { preserveView = false, fit = false } = {}) {
  marks.clear();
  const sameSize = editor.canvas.width === v.annotationData.width && editor.canvas.height === v.annotationData.height;
  editor.baseCanvas.width = v.baseImageData.width;
  editor.baseCanvas.height = v.baseImageData.height;
  editor.baseCtx.putImageData(v.baseImageData, 0, 0);
  editor.canvas.width = v.annotationData.width;
  editor.canvas.height = v.annotationData.height;
  editor.ctx.putImageData(v.annotationData, 0, 0);
  editor.emptyHint.style.display = 'none';
  editor.pane.classList.remove('empty');
  if (!preserveView) {
    editor.isRotating = false;
    editor.cropDragging = null;
  }
  applyBC(editor);
  applyTransform(editor);
  if (!preserveView || !sameSize) initCropFrame(editor);
  else updateCropOverlayDOM(editor);
  if (fit) fitToArea(editor);
}

function refreshEditorsForVersion(versionIndex, exceptEditor = null) {
  visibleEditors().forEach((editor) => {
    if (editor !== exceptEditor && editor.versionIndex === versionIndex) {
      loadVersionToEditor(editor, state.versions[versionIndex], { preserveView: true });
    }
  });
  updateActiveControls();
}

// Every state of a picture has a number of its own, and undo goes back to the old one.
// They count on from the clock, so that tabs carried over a restart keep theirs apart.
let lastEdit = Date.now();

function markModified(v, edit = ++lastEdit) {
  v.modified = true;
  v.edit = edit;
  scheduleAutosave(v);
  showCopied();
}

function markVersionChanged(editor) {
  const v = editor.versionIndex >= 0 ? state.versions[editor.versionIndex] : null;
  if (!v) return;
  markModified(v);
  saveEditorCanvasToVersion(editor);
  refreshEditorsForVersion(editor.versionIndex, editor);
  schedulePickRefresh();
}

// Erases from the previous point to this one: a fast swipe reports few points.
function eraseAtPoint(editor, x, y, fromX = x, fromY = y) {
  const radius = ERASE_RADIUS[toolVariations.of('erase')];
  editor.ctx.save();
  editor.ctx.globalCompositeOperation = 'destination-out';
  editor.ctx.fillStyle = 'rgba(255,255,255,1)';
  editor.ctx.beginPath();
  editor.ctx.arc(x, y, radius, 0, Math.PI * 2);
  editor.ctx.fill();
  editor.ctx.lineWidth = radius * 2;
  editor.ctx.beginPath();
  editor.ctx.moveTo(fromX, fromY);
  editor.ctx.lineTo(x, y);
  editor.ctx.stroke();
  editor.ctx.restore();
}

/* ── Drawing on an empty pane ───────────────────────────────────────────── */

const BLANK_DRAG_THRESHOLD = 4; // screen px

// Give an empty pane a canvas of its own size and color, one image pixel per
// screen pixel, so a stroke lands where the cursor is and nothing jumps.
function startBlankCanvas(editor) {
  const w = Math.round(editor.pane.clientWidth * devicePixelRatio);
  const h = Math.round(editor.pane.clientHeight * devicePixelRatio);
  if (!w || !h || exceedsCanvasBudget(w, h)) return false;
  saveVisibleEditorsToVersions();
  const base = document.createElement('canvas');
  base.width = w;
  base.height = h;
  const ctx = getCtx(base);
  ctx.fillStyle = getComputedStyle(editor.pane).backgroundColor;
  ctx.fillRect(0, 0, w, h);
  const v = makeVersion(ctx.getImageData(0, 0, w, h), new ImageData(w, h));
  state.versions.push(v);
  editor.versionIndex = state.versions.length - 1;
  state.activeVersion = editor.versionIndex;
  loadVersionToEditor(editor, v, { fit: true });
  renderTabs();
  updateActiveControls();
  return true;
}

function onEmptyPaneMouseDown(editor, e) {
  if (state.tool === 'text') {
    if (!startBlankCanvas(editor)) return;
    e.preventDefault(); // the press would take the focus back from the text box
    openTextInput(editor, e);
  } else if (state.tool !== 'erase' && !isPickTool()) {
    // Wait for a drag: a click may only be meant to bring the window forward.
    editor.blankPress = { clientX: e.clientX, clientY: e.clientY, button: 0 };
  }
}

function onPaneMouseMove(editor, e) {
  const press = editor.blankPress;
  if (!press) return;
  if (!(e.buttons & 1) || editor.versionIndex >= 0) {
    editor.blankPress = null;
    return;
  }
  if (Math.hypot(e.clientX - press.clientX, e.clientY - press.clientY) < BLANK_DRAG_THRESHOLD) return;
  editor.blankPress = null;
  if (!startBlankCanvas(editor)) return;
  onCanvasMouseDown(editor, press);
  onCanvasMouseMove(editor, e);
}

function setDrawing(editor, on) {
  editor.isDrawing = on;
  editor.pane.classList.toggle('drawing', on); // see style.css
}

function onCanvasMouseDown(editor, e) {
  editor.textPress = false;
  focusEditor(editor);
  if (editor.versionIndex < 0) return;
  if (e.button !== 0) return;
  if (e.ctrlKey) return;
  if (state.tool === 'text') {
    editor.textPress = true;
    return;
  }
  if (state.tool === 'pick') {
    beginPick(editor, e);
    return;
  }
  if (state.tool === 'compare') {
    beginComparePick(editor, e);
    return;
  }

  const { x, y } = getCanvasPos(editor, e);
  setDrawing(editor, true);
  editor.startX = x;
  editor.startY = y;
  editor.preActionSnapshot = versionSnapshot(editor, state.versions[editor.versionIndex]);

  if (state.tool === 'erase') {
    eraseAtPoint(editor, x, y);
    return;
  }

  setupCtx(editor);
  editor.strokePoints = null;

  if (state.tool === 'draw' && toolVariations.of('draw') === 'highlighter') {
    editor.snapshot = editor.ctx.getImageData(0, 0, editor.canvas.width, editor.canvas.height);
    editor.strokePoints = [[x, y]];
    drawHighlighterStroke(editor);
  } else if (state.tool === 'draw') {
    editor.ctx.beginPath();
    editor.ctx.moveTo(x, y);
    editor.ctx.lineTo(x + 0.1, y);
    editor.ctx.stroke();
    editor.ctx.beginPath();
    editor.ctx.moveTo(x, y);
  } else {
    editor.snapshot = editor.ctx.getImageData(0, 0, editor.canvas.width, editor.canvas.height);
  }
}

function onCanvasMouseMove(editor, e) {
  if (!editor.isDrawing) return;
  const { x, y } = getCanvasPos(editor, e);

  if (state.tool === 'erase') {
    eraseAtPoint(editor, x, y, editor.startX, editor.startY);
    editor.startX = x;
    editor.startY = y;
  } else if (state.tool === 'draw' && editor.strokePoints) {
    editor.strokePoints.push([x, y]);
    drawHighlighterStroke(editor);
  } else if (state.tool === 'draw') {
    editor.ctx.lineTo(x, y);
    editor.ctx.stroke();
    editor.ctx.beginPath();
    editor.ctx.moveTo(x, y);
  } else {
    editor.ctx.putImageData(editor.snapshot, 0, 0);
    setupCtx(editor);
    drawShapePreview(editor, editor.startX, editor.startY, x, y);
  }
}

function finishDrawing(editor, e = null) {
  if (!editor.isDrawing) return;
  setDrawing(editor, false);

  if (state.tool === 'erase') {
    const before = editor.preActionSnapshot;
    editor.preActionSnapshot = null;
    // Where nothing was drawn there was nothing to erase, undo or save.
    if (!changedRect(before, versionSnapshot(editor, state.versions[editor.versionIndex]))) return;
    pushUndo(editor, before);
    markVersionChanged(editor);
    return;
  }

  if (state.tool !== 'draw') {
    if (e) {
      const { x, y } = getCanvasPos(editor, e);
      editor.ctx.putImageData(editor.snapshot, 0, 0);
      setupCtx(editor);
      if (!drawShapePreview(editor, editor.startX, editor.startY, x, y)) {
        editor.snapshot = editor.preActionSnapshot = null; // nothing to undo or save
        return;
      }
      const shape = shapeElement(editor, editor.startX, editor.startY, x, y);
      const width = isFilledVariation() ? 0 : appSettings.strokeWidth; // a fill has no line
      if (shape) marks.settle(editor.canvasWrapper, editor.canvas, shape, { colour: state.color, width, zoom: editor.zoom });
    }
  } else {
    editor.ctx.closePath();
  }
  editor.snapshot = editor.strokePoints = null;

  pushUndo(editor, editor.preActionSnapshot);
  editor.preActionSnapshot = null;
  markVersionChanged(editor);
}

function onCanvasMouseLeave(editor) {
  if (state.tool === 'draw' || state.tool === 'erase') finishDrawing(editor);
}

function commitText(editor) {
  if (!isTyping(editor)) return;
  const val = editor.textInput.value.trim();
  editor.textInputWrapper.style.display = 'none';
  if (!val || editor.versionIndex < 0) return;
  pushVersionUndo(editor);
  setupCtx(editor);
  editor.ctx.font = textFont();
  const variation = toolVariations.of('text');
  if (variation === 'outlined') {
    editor.ctx.strokeStyle = '#000';
    editor.ctx.lineWidth = 1.5;
    editor.ctx.lineJoin = 'miter';
    editor.ctx.strokeText(val, editor.textClickX, editor.textClickY);
  } else if (variation === 'box') {
    const { width, fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = editor.ctx.measureText(val);
    const pad = state.textSize * 0.3;
    editor.ctx.beginPath();
    editor.ctx.roundRect(editor.textClickX - pad, editor.textClickY - up, width + pad * 2, up + down, state.textSize * 0.2);
    editor.ctx.fill();
  }
  editor.ctx.fillStyle = variation === 'box' ? inkOn(state.color) : state.color;
  editor.ctx.fillText(val, editor.textClickX, editor.textClickY);
  markVersionChanged(editor);
}

const textFont = () => `${state.textSize}px "Segoe UI", system-ui, sans-serif`;

// Black or white, whichever reads better on this color.
function inkOn(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.2);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? '#000000' : '#ffffff';
}

// What is typed looks like what will be drawn.
function colorTextInput(editor) {
  const box = toolVariations.of('text') === 'box';
  editor.textInput.style.color = box ? inkOn(state.color) : state.color;
  editor.textInput.style.background = box ? state.color : '';
}

// Put the box where its text sits exactly where commitText will draw it.
function placeTextInput(editor) {
  const { textInput: input, textInputWrapper: wrapper } = editor;
  input.style.fontSize = state.textSize + 'px';
  editor.ctx.save();
  editor.ctx.font = textFont();
  const ascent = editor.ctx.measureText('').fontBoundingBoxAscent;
  editor.ctx.restore();
  const style = getComputedStyle(input);
  // Not clientLeft: for a text input it already counts the padding.
  const inset = (side) => parseFloat(style[`border${side}Width`]) + parseFloat(style[`padding${side}`]);
  wrapper.style.left = editor.textClickX - inset('Left') + 'px';
  wrapper.style.top = editor.textClickY - input.offsetTop - inset('Top') - ascent + 'px';
}

function openTextInput(editor, e) {
  commitText(editor); // the last one may still be open, with the focus in the size list
  const { x, y } = getCanvasPos(editor, e);
  editor.textClickX = x;
  editor.textClickY = y;
  colorTextInput(editor);
  editor.textInputWrapper.style.display = 'block';
  placeTextInput(editor);
  editor.textInput.value = '';
  editor.textInput.focus();
}

function attachEditorEvents(editor) {
  editor.pane.addEventListener('mousemove', (e) => onPaneMouseMove(editor, e));
  editor.pane.addEventListener('mousedown', (e) => {
    focusEditor(editor);
    if (e.target === editor.textInput) return; // its own clicks and menu, no pan or turn
    if (e.button === 0 && !e.ctrlKey && editor.versionIndex < 0) {
      onEmptyPaneMouseDown(editor, e);
      return;
    }
    if (e.button === 1) {
      e.preventDefault();
      return;
    }
    if (e.button === 2) {
      e.preventDefault();
      editor.isPanning = true;
      editor.panStartX = e.clientX - editor.panX;
      editor.panStartY = e.clientY - editor.panY;
      document.body.style.cursor = 'grabbing';
      return;
    }
    if (e.button === 0 && e.ctrlKey && editor.versionIndex >= 0) {
      e.preventDefault();
      editor.isRotating = true;
      editor.rotateMoved = false;
      const v = state.versions[editor.versionIndex];
      editor.rotateStartAngle = v.rotation;
      const areaRect = editor.pane.getBoundingClientRect();
      const centerX = editor.panX + editor.canvas.width * editor.zoom / 2;
      const centerY = editor.panY + editor.canvas.height * editor.zoom / 2;
      editor.rotateCenter = { x: areaRect.left + centerX, y: areaRect.top + centerY };
      editor.rotateStartMouseAngle = Math.atan2(
        e.clientY - editor.rotateCenter.y,
        e.clientX - editor.rotateCenter.x
      ) * 180 / Math.PI;
      document.body.style.cursor = 'grab';
    }
  });

  editor.pane.addEventListener('wheel', (e) => {
    if (editor.versionIndex < 0) return;
    e.preventDefault();
    if (!e.deltaY) return; // a sideways wheel is no zoom
    const factor = e.deltaY > 0 ? 0.9 : 1.1;
    const newZoom = clamp(editor.zoom * factor, minZoomFor(editor), 20);
    // A wheel that hits the floor changes nothing, so it must not count as the
    // user "adjusting the view" — that flag is what stops a later resize refitting.
    if (newZoom === editor.zoom) return;
    const rect = editor.pane.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;
    const canvasX = (mouseX - editor.panX) / editor.zoom;
    const canvasY = (mouseY - editor.panY) / editor.zoom;
    editor.zoom = newZoom;
    editor.panX = mouseX - canvasX * newZoom;
    editor.panY = mouseY - canvasY * newZoom;
    editor.viewAdjusted = true;
    clampPan(editor);
    // A pan that is under way goes on from here, not from where it was before the zoom.
    editor.panStartX = e.clientX - editor.panX;
    editor.panStartY = e.clientY - editor.panY;
    applyTransform(editor);
  }, { passive: false });

  editor.canvas.addEventListener('mousedown', (e) => onCanvasMouseDown(editor, e));
  editor.canvas.addEventListener('mousemove', (e) => onCanvasMouseMove(editor, e));
  editor.canvas.addEventListener('mouseup', (e) => { if (e.button === 0) finishDrawing(editor, e); });
  editor.canvas.addEventListener('mouseleave', () => onCanvasMouseLeave(editor));
  editor.canvas.addEventListener('mousemove', (e) => {
    const box = editor.pane.getBoundingClientRect();
    editor.pointer = { x: e.clientX - box.left - editor.pane.clientLeft, y: e.clientY - box.top - editor.pane.clientTop };
    syncRing(editor);
  });
  editor.canvas.addEventListener('mouseleave', () => {
    editor.pointer = null;
    syncRing(editor);
  });
  editor.canvas.addEventListener('click', (e) => {
    focusEditor(editor);
    if (state.tool !== 'text' || editor.versionIndex < 0) return;
    if (!editor.textPress) return; // the click that ends a Ctrl+drag
    openTextInput(editor, e);
  });

  editor.textInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitText(editor);
    }
    if (e.key === 'Escape') {
      editor.textInputWrapper.style.display = 'none';
    }
    if (e.ctrlKey && e.key.toLowerCase() === 's') return; // Save takes the text along
    e.stopPropagation();
  });

  editor.textInput.addEventListener('blur', (e) => {
    // Still the active element: another window came in front, and the typing goes on after.
    if (document.activeElement === editor.textInput) return;
    if (e.relatedTarget === textSizeSelect || e.relatedTarget === colorPickerInput) return;
    commitText(editor);
  });

  editor.textDragHandle.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    focusEditor(editor);
    e.preventDefault();
    e.stopPropagation();
    editor.textDragging = true;
    editor.textDragX = e.clientX;
    editor.textDragY = e.clientY;
    document.body.style.cursor = 'move';
  });

  editor.cropOverlay.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    focusEditor(editor);
    editor.cropDragging = {
      dir: e.target.dataset.dir, // only the handles take the mouse
      startMouseX: e.clientX,
      startMouseY: e.clientY,
      startFrame: { ...editor.cropFrame },
    };
    document.body.style.cursor = getComputedStyle(e.target).cursor;
    e.stopPropagation();
    e.preventDefault();
  });
}

editors.forEach(attachEditorEvents);

// A release can go to another window, one that came in front during the drag. The first
// move with nothing held then ends it, or the drag would go on without a button.
document.addEventListener('mousemove', (e) => {
  if (e.buttons) return;
  const held = measureDrag || pickDrag || compareDrag || editors.some((editor) =>
    editor.isDrawing || editor.isPanning || editor.isRotating || editor.textDragging || editor.cropDragging);
  if (!held) return;
  editors.forEach((editor) => {
    finishDrawing(editor);
    editor.isPanning = editor.isRotating = editor.textDragging = false;
    editor.cropDragging = null;
  });
  if (measureDrag) endMeasureDrag();
  pickDrag = compareDrag = null;
  renderPickMarkers();
  document.body.style.cursor = '';
}, true);

document.addEventListener('mousemove', (e) => {
  const rotating = editors.find((editor) => editor.isRotating);
  if (rotating) {
    if (rotating.versionIndex < 0) return;
    if (!rotating.rotateMoved) pushVersionUndo(rotating); // a click alone is not an edit
    rotating.rotateMoved = true;
    const v = state.versions[rotating.versionIndex];
    const mouseAngle = Math.atan2(
      e.clientY - rotating.rotateCenter.y,
      e.clientX - rotating.rotateCenter.x
    ) * 180 / Math.PI;
    turnVersion(rotating.versionIndex, rotating.rotateStartAngle + (mouseAngle - rotating.rotateStartMouseAngle));
    markModified(v);
    updateActiveControls();
    return;
  }

  const panning = editors.find((editor) => editor.isPanning);
  if (panning) {
    panning.panX = e.clientX - panning.panStartX;
    panning.panY = e.clientY - panning.panStartY;
    panning.viewAdjusted = true;
    clampPan(panning);
    applyTransform(panning);
    return;
  }

  const textEditor = editors.find((editor) => editor.textDragging);
  if (textEditor) {
    const { dx, dy } = imageDelta(textEditor, e.clientX - textEditor.textDragX, e.clientY - textEditor.textDragY);
    textEditor.textDragX = e.clientX;
    textEditor.textDragY = e.clientY;
    textEditor.textClickX += dx;
    textEditor.textClickY += dy;
    placeTextInput(textEditor);
    return;
  }

  const cropEditor = editors.find((editor) => editor.cropDragging);
  if (!cropEditor) return;

  const { dx, dy } = imageDelta(cropEditor,
    e.clientX - cropEditor.cropDragging.startMouseX, e.clientY - cropEditor.cropDragging.startMouseY);
  const sf = cropEditor.cropDragging.startFrame;
  const imgW = cropEditor.canvas.width;
  const imgH = cropEditor.canvas.height;
  const min = 10;
  const { dir } = cropEditor.cropDragging;
  let [left, top, right, bottom] = [sf.x, sf.y, sf.x + sf.w, sf.y + sf.h];

  // Whole pixels: a frame between two of them would blur everything that is cropped.
  if (dir.includes('n')) top = clamp(Math.round(top + dy), 0, bottom - min);
  if (dir.includes('s')) bottom = clamp(Math.round(bottom + dy), Math.min(top + min, imgH), imgH);
  if (dir.includes('w')) left = clamp(Math.round(left + dx), 0, right - min);
  if (dir.includes('e')) right = clamp(Math.round(right + dx), Math.min(left + min, imgW), imgW);

  cropEditor.cropFrame = { x: left, y: top, w: right - left, h: bottom - top };
  state.versions[cropEditor.versionIndex].cropFrame = { ...cropEditor.cropFrame };
  showCopied();
  updateCropOverlayDOM(cropEditor);
});

// A blank canvas fills its pane, so a drag easily ends outside it. Finish the
// stroke there too, or it would keep following the cursor after the release.
document.addEventListener('mouseup', (e) => {
  if (e.button === 0) editors.forEach((editor) => finishDrawing(editor, e));
});

document.addEventListener('mouseup', (e) => {
  const rotating = editors.find((editor) => editor.isRotating);
  if (rotating && e.button === 0) {
    rotating.isRotating = false;
    document.body.style.cursor = '';
    return;
  }
  const panning = editors.find((editor) => editor.isPanning);
  if (panning && e.button === 2) {
    panning.isPanning = false;
    document.body.style.cursor = '';
    return;
  }
  const textEditor = editors.find((editor) => editor.textDragging);
  if (textEditor && e.button === 0) {
    textEditor.textDragging = false;
    document.body.style.cursor = '';
    textEditor.textInput.focus();
    return;
  }
  const cropEditor = editors.find((editor) => editor.cropDragging);
  if (!cropEditor) return;
  cropEditor.cropDragging = null;
  document.body.style.cursor = '';
});

function undo() {
  marks.stop();
  const editor = activeEditor();
  finishDrawing(editor);
  if (editor.versionIndex < 0) return;
  const v = state.versions[editor.versionIndex];
  if (!v.undoStack.length) return;
  const current = versionSnapshot(editor, v);
  if (!current) return;
  v.redoStack.push(current);
  const step = v.undoStack.pop();
  restoreVersionSnapshot(editor, v, step);
  markModified(v, step.edit);
  refreshEditorsForVersion(editor.versionIndex, editor);
  showStep(editor, current, step, 'Undo');
}

function redo() {
  const editor = activeEditor();
  finishDrawing(editor);
  if (editor.versionIndex < 0) return;
  const v = state.versions[editor.versionIndex];
  if (!v.redoStack.length) return;
  const current = versionSnapshot(editor, v);
  if (!current) return;
  v.undoStack.push(current);
  const step = v.redoStack.pop();
  restoreVersionSnapshot(editor, v, step);
  markModified(v, step.edit);
  refreshEditorsForVersion(editor.versionIndex, editor);
  showStep(editor, current, step, 'Redo');
}

// The mark of the tab in front slides over from the one before (animations.js). The tabs
// are made anew at every change, also when only a name or a save mark is new: then the same
// tab stays in front and nothing moves. The picture does not slide, so that two versions of
// it can be compared by switching between them.
let tabInFront = null;
function renderTabs() {
  const front = state.versions[activeEditor().versionIndex]?.id ?? 'blank';
  if (front === tabInFront) return buildTabs();
  tabInFront = front;
  motion.segments([btnNewTab], buildTabs, '.tab.active');
}

function buildTabs() {
  // Full rebuild collapses scrollWidth to 0 mid-way, which resets scrollLeft;
  // save and restore it so wheel-scrolled tab position survives a re-render.
  const savedScroll = tabBar.scrollLeft;
  tabBar.querySelectorAll('.tab').forEach((tab) => tab.remove());
  const focused = activeEditor();

  state.versions.forEach((v, i) => {
    const tab = document.createElement('div');
    const unavailable = isVersionOpenInOtherEditor(focused, i);
    tab.className =
      'tab' +
      (i === focused.versionIndex ? ' active' : '') +
      (unavailable ? ' unavailable' : '');
    if (unavailable) tab.title = 'Already open in the other editor';
    else if (v.filePath) tab.title = v.filePath.replaceAll('/', '\\');
    const nameSpan = document.createElement('span');
    nameSpan.className = 'tab-name';
    nameSpan.textContent = String(i + 1);
    if (v.saveMark) nameSpan.append(v.saveMark);
    tab.appendChild(nameSpan);
    tab.insertAdjacentHTML('beforeend', '<span class="tab-copied"><svg aria-hidden="true"><use href="#icon-copied" /></svg></span>');

    if (i > 0) {
      const closeBtn = document.createElement('span');
      closeBtn.className = 'tab-close';
      closeBtn.textContent = '×';
      closeBtn.title = 'Close';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeVersion(i);
      });
      tab.appendChild(closeBtn);
    }

    tab.addEventListener('click', () => switchFocusedEditorToVersion(i));
    tabBar.insertBefore(tab, btnNewTab);
  });

  // An empty pane beside open images is a tab too, for as long as it is in front.
  if (focused.versionIndex < 0 && state.versions.length) {
    const tab = document.createElement('div');
    tab.className = 'tab tab-blank active';
    tab.append(Object.assign(document.createElement('span'), { textContent: 'New' }));
    if (tabToReturnTo(focused) >= 0) {
      const closeBtn = Object.assign(document.createElement('span'), { className: 'tab-close', textContent: '×', title: 'Back to the previous tab' });
      closeBtn.addEventListener('click', () => switchFocusedEditorToVersion(tabToReturnTo(activeEditor())));
      tab.append(closeBtn);
    }
    tabBar.insertBefore(tab, btnNewTab);
  }

  showCopied();
  tabBar.scrollLeft = savedScroll;
}

// Where closing the empty tab leads: the tab it was opened from, or else the last
// one that is free. -1 when the other pane has the only one.
function tabToReturnTo(editor) {
  const free = (i) => i >= 0 && !isVersionOpenInOtherEditor(editor, i);
  const from = state.versions.findIndex((v) => v.id === editor.blankFromId);
  return free(from) ? from : state.versions.findLastIndex((_, i) => free(i));
}

// An empty pane to start afresh in. Nothing is closed: the images stay in their
// tabs, and what is pasted or drawn here becomes the next one. The empty tab itself
// holds nothing, so it is gone once another tab is chosen.
function openBlankTab() {
  const editor = activeEditor();
  if (editor.versionIndex < 0) return;
  finishDrawing(editor);
  saveVisibleEditorsToVersions();
  editor.blankFromId = state.versions[editor.versionIndex].id;
  clearEditor(editor);
  state.activeVersion = -1;
  document.body.style.cursor = ''; // a pan or turn that was under way
  if (isPickTool()) selectTool(toolBeforePick); // its panel is about the picture
  renderTabs();
  updateActiveControls();
  renderMeasure();
  tabBar.querySelector('.tab-blank').scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

btnNewTab.addEventListener('click', () => {
  openBlankTab();
  btnNewTab.blur(); // or a later Space would press it again
});

function switchFocusedEditorToVersion(idx) {
  const editor = activeEditor();
  if (idx < 0 || idx >= state.versions.length) return;
  if (isVersionOpenInOtherEditor(editor, idx)) {
    showToast('That tab is already open in the other editor');
    return;
  }
  const prevW = editor.canvas.width;
  const prevH = editor.canvas.height;
  const whole = atMinZoom(editor);
  saveVisibleEditorsToVersions();
  editor.versionIndex = idx;
  state.activeVersion = idx;
  const v = state.versions[idx];
  // Compare the incoming version's size to the current canvas (loadVersionToEditor
  // is about to overwrite canvas.width, so this must be read from v, not the canvas).
  // Fit on a size change; otherwise preserve the current zoom/pan.
  const sizeChanged = v.annotationData.width !== prevW || v.annotationData.height !== prevH;
  loadVersionToEditor(editor, v, { fit: sizeChanged });
  if (!sizeChanged) refitTurned(editor, whole); // it may be turned another way
  renderTabs();
  updateActiveControls();
}

let lastVersionId = 0;

function makeVersion(baseImageData, annotationData, filePath = null) {
  return {
    id: ++lastVersionId, // the name is a position and changes when a tab closes
    name: String(state.versions.length + 1),
    baseImageData,
    annotationData,
    brightness: 100,
    contrast: 100,
    rotation: 0,
    filePath,
    manualFileName: false,
    modified: false,
    undoStack: [],
    redoStack: [],
    comparePair: null, // the last Compare pair with a color from this image
    edit: ++lastEdit,
    copied: null, // what of it was last copied, see copiedState
  };
}

function closeVersion(idx) {
  if (idx === 0 || idx >= state.versions.length) return;
  saveVisibleEditorsToVersions();
  flushAutosave();
  state.versions.splice(idx, 1);
  state.versions.forEach((v, i) => { v.name = String(i + 1); });

  const emptied = editors.filter((editor) => editor.versionIndex === idx);
  emptied.forEach((editor) => { editor.versionIndex = -1; });
  editors.forEach((editor) => { if (editor.versionIndex > idx) editor.versionIndex -= 1; });
  // Its pane gets a neighbour that is not in the other pane, which keeps what it shows.
  emptied.filter((editor) => !editor.pane.hidden).forEach((editor) => {
    editor.versionIndex = firstAvailableVersionIndex(editor, Math.min(idx, state.versions.length - 1));
    if (editor.versionIndex < 0) clearEditor(editor);
    else loadVersionToEditor(editor, state.versions[editor.versionIndex], { fit: true });
  });

  state.activeVersion = activeEditor().versionIndex;
  renderTabs();
  updateActiveControls();
}

function clearWorkspace(showMessage = true) {
  saveVisibleEditorsToVersions();
  flushAutosave();
  state.versions = [];
  state.activeVersion = -1;
  editors.forEach(clearEditor);
  // Drop measurement guides so they don't re-anchor onto a future, unrelated image.
  state.measure.refSet = false;
  state.measure.ref = { x: 0, y: 0, w: 1, h: 1 };
  state.measure.hMarks = [];
  state.measure.vMarks = [];
  focusEditor(editors[0]);
  renderTabs();
  updateActiveControls();
  renderMeasure();
  if (showMessage) showToast('Workspace cleared');
}

btnClearWorkspace.addEventListener('click', () => clearWorkspace());

// Vertical wheel over the tab-bar scrolls it horizontally, so tabs stay
// reachable as they accumulate past the visible width.
tabBar.addEventListener('wheel', (e) => {
  if (e.deltaY === 0) return;
  if (tabBar.scrollWidth <= tabBar.clientWidth) return;
  tabBar.scrollLeft += e.deltaY;
  e.preventDefault();
}, { passive: false });

function setSplitMode(on) {
  saveVisibleEditorsToVersions();
  state.splitMode = on;
  btnToggleSplit.classList.toggle('active', on);
  btnToggleSplit.textContent = on ? 'Single' : 'Split';

  const left = editors[0];
  const right = editors[1];
  right.pane.hidden = !on;

  if (on) {
    if (right.versionIndex < 0 && state.versions.length) {
      right.versionIndex = firstAvailableVersionIndex(right, state.versions.length > 1 && left.versionIndex === 0 ? 1 : 0);
    }
    if (right.versionIndex >= 0) {
      loadVersionToEditor(right, state.versions[right.versionIndex], { fit: true });
    } else {
      clearEditor(right);
    }
    // Leaving split with the RIGHT pane focused copies its version into the left
    // pane while the right pane keeps its own — so re-entering split would bind
    // BOTH panes to one version, which makes that tab render as active *and*
    // "already open in the other editor", unselectable in either pane.
    ensureUniqueVisibleEditors();
    fitToArea(left);
    focusEditor(activeEditor().pane.hidden ? left : activeEditor());
  } else {
    if (state.focusedEditorIndex === 1 && right.versionIndex >= 0) {
      left.versionIndex = right.versionIndex;
      loadVersionToEditor(left, state.versions[left.versionIndex], { fit: true });
    }
    focusEditor(left);
    fitToArea(left);
  }

  renderTabs();
  renderMeasure();
}

btnToggleSplit.addEventListener('click', () => setSplitMode(!state.splitMode));

function addImageFromDataURL(dataURL, { filePath = null, saveCurrent = true, toastMessage = null } = {}) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      // Everything below can throw on a big picture — an over-budget canvas
      // reads back as blank, and the ImageData allocation is refused outright.
      // An escaping throw here never settles the promise, so callers that await
      // it (Open Images loops over every file) hang with no error and no toast.
      try {
        if (exceedsCanvasBudget(img.width, img.height)) {
          showToast(`Image too large to open (${img.width}x${img.height})`);
          resolve(false);
          return;
        }
        if (saveCurrent) saveVisibleEditorsToVersions();
        const baseTmp = document.createElement('canvas');
        baseTmp.width = img.width;
        baseTmp.height = img.height;
        const baseTmpCtx = baseTmp.getContext('2d');
        baseTmpCtx.drawImage(img, 0, 0);
        const baseImageData = baseTmpCtx.getImageData(0, 0, img.width, img.height);
        const annotationData = new ImageData(img.width, img.height);
        const newIdx = state.versions.length;
        state.versions.push(makeVersion(baseImageData, annotationData, filePath));
        const editor = activeEditor();
        editor.versionIndex = newIdx;
        state.activeVersion = newIdx;
        loadVersionToEditor(editor, state.versions[newIdx], { fit: true });
        renderTabs();
        updateActiveControls();
        if (toastMessage) showToast(toastMessage(newIdx));
        resolve(true);
      } catch (error) {
        console.error('Failed to import image:', error);
        showToast('Could not open that image — out of memory');
        resolve(false);
      }
    };
    img.onerror = () => resolve(false);
    img.src = dataURL;
  });
}

async function pasteFromClipboard() {
  const dataURL = await window.annotatorAPI.readClipboardImage();
  if (!dataURL) {
    showToast('No image in clipboard');
    return;
  }
  await addImageFromDataURL(dataURL, {
    toastMessage: (idx) => `Pasted as ${idx + 1}`,
  });
}

document.addEventListener('keydown', (e) => {
  // e.key is 'Z' (uppercase) while Shift is held, so both cases are matched
  // explicitly; Ctrl+Shift+Z is the usual redo alias alongside Ctrl+Y.
  const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
  if (e.ctrlKey && key === 'z' && !e.shiftKey && !hasActiveTextInput()) {
    e.preventDefault();
    undo();
  }
  if (e.ctrlKey && (key === 'y' || (key === 'z' && e.shiftKey)) && !hasActiveTextInput()) {
    e.preventDefault();
    redo();
  }
  if (e.ctrlKey && key === 't' && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    if (!e.repeat) openBlankTab();
  }
  if (key === 'escape') {
    const menuOpen = settingsMenu.classList.contains('open') || scaleDropdown.classList.contains('open') || toolVariations.isOpen();
    toolVariations.close({ refocus: true });
    setSettingsMenuOpen(false);
    setScaleMenuOpen(false);
    if (!menuOpen && state.tool === 'compare') selectTool(toolBeforePick);
  }
  // Every Ctrl+V is taken here, repeats and Shift included: one left to the
  // browser arrives as a `paste` event below and pastes after all.
  if (e.ctrlKey && key === 'v') {
    e.preventDefault();
    if (!e.shiftKey && !e.repeat) pasteFromClipboard();
  }
  if (e.ctrlKey && key === 'c' && !hasActiveTextInput()) {
    e.preventDefault();
    if (!e.repeat) copyImage();
  }
  if (e.ctrlKey && key === 's') {
    e.preventDefault();
    if (!e.repeat) save();
  }
});

document.addEventListener('paste', (e) => {
  // Let a focused text-annotation input receive the native text paste instead of
  // hijacking it into an image paste.
  if (hasActiveTextInput()) return;
  e.preventDefault();
  pasteFromClipboard();
});

let toolBeforePick = state.tool;

// Color and Compare read pixels and share the side panel; neither draws.
function isPickTool(tool = state.tool) {
  return tool === 'pick' || tool === 'compare';
}

function selectTool(tool) {
  if (isPickTool(tool) && !isPickTool()) toolBeforePick = state.tool;
  state.tool = tool;
  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === tool);
  });
  editors.forEach((editor) => {
    editor.canvas.style.cursor = tool === 'text' ? 'text' : 'crosshair';
    if (tool !== 'text') commitText(editor);
    syncRing(editor);
  });
  syncPickPanel();
}

document.querySelectorAll('.tool-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const { tool } = btn.dataset;
    // Color and Compare open a panel, so their buttons are toggles: a second click
    // closes it and hands back the tool that was in use before.
    selectTool(isPickTool(tool) && state.tool === tool ? toolBeforePick : tool);
  });
});

function setColor(hex) {
  state.color = hex;
  colorPickerInput.value = hex;
  editors.filter(isTyping).forEach(colorTextInput);
}

function markColorActive(activeEl) {
  document.querySelectorAll('.color-swatch').forEach((swatch) => swatch.classList.remove('active'));
  btnCustomColor.classList.remove('active');
  if (activeEl) activeEl.classList.add('active');
}

document.querySelectorAll('.color-swatch').forEach((swatch) => {
  swatch.addEventListener('mousedown', (e) => { if (editors.some(isTyping)) e.preventDefault(); });
  swatch.addEventListener('click', () => {
    setColor(swatch.dataset.color);
    markColorActive(swatch);
    btnCustomColor.style.color = swatch.dataset.color;
  });
});

// The browser closes the open colour popup on press, then the click that follows
// opens it again. Note at press time that it was open and drop that click, so a
// second click on the square closes the popup.
let colorPopupWasOpen = false;
colorPickerInput.addEventListener('pointerdown', () => {
  colorPopupWasOpen = colorPickerInput.matches(':open');
});
colorPickerInput.addEventListener('click', (e) => {
  // detail is 0 for a keyboard or scripted click, which has no press of its own.
  if (colorPopupWasOpen && e.detail > 0) e.preventDefault();
  colorPopupWasOpen = false;
});

colorPickerInput.addEventListener('input', () => {
  setColor(colorPickerInput.value);
  btnCustomColor.style.color = colorPickerInput.value;
  markColorActive(null);
  btnCustomColor.classList.add('active');
});
// The popup has closed: back to the text that was being typed.
colorPickerInput.addEventListener('change', () => editors.find(isTyping)?.textInput.focus());

btnCustomColor.style.color = state.color;

snapLinesInput.addEventListener('change', () => {
  appSettings.snapLines = snapLinesInput.checked;
  saveAppSettings();
  snapLinesInput.blur(); // or a later Space would toggle it
});

strokeWidthSelect.addEventListener('change', async () => {
  appSettings.strokeWidth = normalizeStrokeWidth(strokeWidthSelect.value);
  // Hand focus back so tool hotkeys keep working right after a pick.
  strokeWidthSelect.blur();
  await saveAppSettings();
});

textSizeSelect.addEventListener('change', () => {
  state.textSize = parseInt(textSizeSelect.value, 10);
  editors.filter(isTyping).forEach((editor) => {
    placeTextInput(editor);
    editor.textInput.focus();
  });
});

// A slider drag fires `input` continuously; record the pre-drag state once at
// the start of the gesture and commit that single entry on `change` (release),
// so one drag is one undo step rather than a hundred.
const sliderGestureSnapshots = new Map();

function beginSliderUndo(slider) {
  if (sliderGestureSnapshots.has(slider)) return;
  const editor = activeEditor();
  const snap = versionSnapshot(editor, activeVersion());
  if (snap) sliderGestureSnapshots.set(slider, snap);
}

function endSliderUndo(slider) {
  const snap = sliderGestureSnapshots.get(slider);
  sliderGestureSnapshots.delete(slider);
  if (snap) pushUndo(activeEditor(), snap);
}

// A drag that ends where it began fires no `change`. Drop what it recorded, or
// the next gesture would commit that old picture as its own undo step.
[brightnessSlider, contrastSlider].forEach((slider) => ['pointerdown', 'keydown'].forEach((type) =>
  slider.addEventListener(type, () => sliderGestureSnapshots.delete(slider))));

brightnessSlider.addEventListener('change', () => endSliderUndo(brightnessSlider));
contrastSlider.addEventListener('change', () => endSliderUndo(contrastSlider));

brightnessSlider.addEventListener('input', () => {
  const v = activeVersion();
  if (!v) return;
  beginSliderUndo(brightnessSlider);
  v.brightness = parseInt(brightnessSlider.value, 10);
  markModified(v);
  brightnessValue.textContent = v.brightness;
  visibleEditors()
    .filter((editor) => editor.versionIndex === activeEditor().versionIndex)
    .forEach(applyBC);
});

contrastSlider.addEventListener('input', () => {
  const v = activeVersion();
  if (!v) return;
  beginSliderUndo(contrastSlider);
  v.contrast = parseInt(contrastSlider.value, 10);
  markModified(v);
  contrastValue.textContent = v.contrast;
  visibleEditors()
    .filter((editor) => editor.versionIndex === activeEditor().versionIndex)
    .forEach(applyBC);
});

btnResetBrightness.addEventListener('click', () => {
  const v = activeVersion();
  if (!v) return;
  pushVersionUndo();
  v.brightness = 100;
  markModified(v);
  visibleEditors()
    .filter((editor) => editor.versionIndex === activeEditor().versionIndex)
    .forEach(applyBC);
  updateActiveControls();
});

btnResetContrast.addEventListener('click', () => {
  const v = activeVersion();
  if (!v) return;
  pushVersionUndo();
  v.contrast = 100;
  markModified(v);
  visibleEditors()
    .filter((editor) => editor.versionIndex === activeEditor().versionIndex)
    .forEach(applyBC);
  updateActiveControls();
});

btnRotateCW.addEventListener('click', () => {
  const v = activeVersion();
  if (!v) return;
  pushVersionUndo();
  turnVersion(activeEditor().versionIndex, ((v.rotation + 90) % 360 + 360) % 360);
  markModified(v);
  updateActiveControls();
});

btnRotateCCW.addEventListener('click', () => {
  const v = activeVersion();
  if (!v) return;
  pushVersionUndo();
  turnVersion(activeEditor().versionIndex, ((v.rotation - 90) % 360 + 360) % 360);
  markModified(v);
  updateActiveControls();
});

btnResetRotation.addEventListener('click', () => {
  const v = activeVersion();
  if (!v) return;
  pushVersionUndo();
  turnVersion(activeEditor().versionIndex, 0);
  markModified(v);
  updateActiveControls();
});

// The part of the image that leaves the app, in image pixels.
function outputRect(editor, v, autoCrop) {
  const fullW = v.baseImageData.width;
  const fullH = v.baseImageData.height;
  let crop = currentCropRect(editor);
  if (!(crop.w > 0 && crop.h > 0)) crop = { x: 0, y: 0, w: fullW, h: fullH };
  let cropped = false;
  if (autoCrop) {
    // Narrow the crop to what the pane is showing at this instant. Intersected,
    // never substituted: a manual crop frame still bounds the result, and the
    // empty pane around a panned-away image never reaches the output.
    const visible = visibleImageRect(editor);
    const inter = visible && intersectRect(crop, visible);
    if (inter) {
      cropped = inter.w < crop.w || inter.h < crop.h;
      crop = inter;
    }
  }
  const x = Math.max(0, Math.min(crop.x, fullW - 1));
  const y = Math.max(0, Math.min(crop.y, fullH - 1));
  const w = Math.max(1, Math.min(crop.w, fullW - x));
  const h = Math.max(1, Math.min(crop.h, fullH - y));
  return { x, y, w, h, cropped };
}

// Draws the image as it leaves the app: crop, rotation, brightness, annotations.
function renderOutput(editor, scale = 1, { autoCrop = false } = {}) {
  const v = editor.versionIndex >= 0 ? state.versions[editor.versionIndex] : null;
  if (!v) return null;

  const baseTmp = imageDataToCanvas(v.baseImageData);
  const annTmp = imageDataToCanvas(v.annotationData);
  const { x, y, w, h, cropped } = outputRect(editor, v, autoCrop);
  const rad = v.rotation * Math.PI / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));

  // Rotation inflates the output (a 45deg turn of a square needs ~2x the area),
  // so a picture that imported fine can still overflow the canvas budget here.
  // Shrink to fit rather than emit an empty image, and say so.
  let s = scale;
  let note = null;
  const wantW = Math.max(1, Math.round((w * cos + h * sin) * s));
  const wantH = Math.max(1, Math.round((w * sin + h * cos) * s));
  const fit = canvasFitFactor(wantW, wantH);
  if (fit < 1) s = scale * fit;

  const outW = Math.max(1, Math.round((w * cos + h * sin) * s));
  const outH = Math.max(1, Math.round((w * sin + h * cos) * s));
  if (fit < 1) note = `downscaled to ${outW}x${outH} (canvas limit)`;

  const tmp = document.createElement('canvas');
  tmp.width = outW;
  tmp.height = outH;
  const tCtx = tmp.getContext('2d');

  tCtx.translate(outW / 2, outH / 2);
  tCtx.rotate(rad);
  tCtx.translate(-(w * s) / 2, -(h * s) / 2);
  tCtx.filter = `brightness(${v.brightness / 100}) contrast(${v.contrast / 100})`;
  tCtx.drawImage(baseTmp, x, y, w, h, 0, 0, w * s, h * s);
  tCtx.filter = 'none';
  tCtx.drawImage(annTmp, x, y, w, h, 0, 0, w * s, h * s);

  const rect = { x, y, w, h };
  if (cropped) note = note ? `visible area, ${note}` : 'visible area';
  return { canvas: tmp, note, rect };
}

function getOutputDataURL(editor, scale, options) {
  const out = renderOutput(editor, scale, options);
  if (!out) return null;
  const dataURL = out.canvas.toDataURL('image/png');
  // Last line of defence: never hand a caller something that isn't a PNG. An
  // over-budget canvas yields the 6-character "data:," and every downstream
  // consumer (disk, clipboard) would accept it silently.
  if (!dataURL.startsWith('data:image/png') || dataURL.length < 64) return null;
  return { dataURL, note: out.note, rect: out.rect };
}

// The same PNG, encoded off the main thread so drawing never waits for it.
function encodeInBackground(canvas) {
  return new Promise((resolve) => canvas.toBlob((blob) => {
    if (!blob) { resolve(null); return; }
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  }, 'image/png'));
}

function autoTimestamp() {
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}_${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

// Never the same name twice: two images can be saved within one second, and the
// second would take the place of the first.
const givenNames = new Set();
function newFileName(kind, number) {
  const stem = `${kind}_${autoTimestamp()}_${number}`;
  let name = `${stem}.png`;
  for (let n = 2; givenNames.has(name); n++) name = `${stem}-${n}.png`;
  givenNames.add(name);
  return name;
}

function joinPath(folder, name) {
  return folder.replace(/[\\/]+$/, '') + '/' + name;
}

async function ensureSaveFolder() {
  if (!state.saveFolder) {
    const folder = await window.annotatorAPI.getDefaultSaveFolder();
    if (!folder) {
      showToast('No save folder available');
      return null;
    }
    state.saveFolder = folder;
    localStorage.setItem('saveFolder', folder);
    updateFolderDisplay();
  }
  const ok = await window.annotatorAPI.ensureFolder(state.saveFolder);
  if (!ok) {
    showToast('Save folder unavailable');
    return null;
  }
  return state.saveFolder;
}

// A check on the image's own tab says it was saved; the tab's tooltip says where.
// Words for what a check cannot show, and when that tab is not in sight.
function showSaved(v, words, note) {
  v.saveMark?.remove();
  v.saveMark = null;
  renderTabs(); // the tooltip
  const name = tabBar.querySelectorAll('.tab-name')[state.versions.indexOf(v)];
  const box = name?.getBoundingClientRect();
  const inSight = box && name.parentElement.contains(
    document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  if (inSight) v.saveMark = marks.check(name, (mark) => { if (v.saveMark === mark) v.saveMark = null; });
  if (note || !v.saveMark) showToast(note ? `${words} — ${note}` : words);
  else toast.classList.remove('show');
}

async function save() {
  const editor = activeEditor();
  if (editor.versionIndex < 0) {
    showToast('No image loaded');
    return;
  }
  saveVisibleEditorsToVersions();
  // Everything about the image is read before the first await: another tab may
  // be in front by the time that returns.
  const v = state.versions[editor.versionIndex];
  const number = editor.versionIndex + 1;
  const out = getOutputDataURL(editor, 1);
  if (!out) {
    showToast('Export failed — image too large to render');
    return;
  }
  let filePath = v.filePath;
  let savedName = null;

  if (!filePath) {
    const folder = await ensureSaveFolder();
    if (!folder) return;
    // Kept on the image, so that a second Ctrl+S during the first writes the same file.
    v.newFileName ??= newFileName('screenshot', number);
    savedName = v.newFileName;
    filePath = joinPath(folder, savedName);
  }

  const ok = await window.annotatorAPI.saveFile({ path: filePath, dataURL: out.dataURL });
  if (ok) {
    v.filePath = filePath;
    v.modified = false;
    showSaved(v, savedName ? `Saved: ${savedName}` : 'Saved', out.note);
  } else {
    showToast('Save failed');
  }
}

/* ── Autosave ───────────────────────────────────────────────────────────── */
// Every image, from its first edit on: an untouched one is still wherever it came
// from, and the app opens the clipboard's picture on each start. Each image keeps
// its own autosave_*.png, apart from the file it was opened from or saved to.

const AUTOSAVE_DELAY = 250; // ms after the last change
let autosaveTimer = 0;
let autosaveQueue = Promise.resolve(); // one write at a time, in order
let autosaveBusy = 0; // writes not finished yet

function scheduleAutosave(v) {
  if (!appSettings.autoSaveEnabled) return;
  v.autosaveDue = true;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(flushAutosave, AUTOSAVE_DELAY);
}

// Renders before returning, so the caller may drop the versions right after.
// Returns whether anything was due.
function flushAutosave() {
  clearTimeout(autosaveTimer);
  const due = state.versions.filter((v) => v.autosaveDue);
  for (const v of due) {
    v.autosaveDue = false;
    const index = state.versions.indexOf(v);
    // The whole image, whatever crop frame it has.
    const out = renderOutput({ versionIndex: index, cropFrame: { w: 0, h: 0 }, canvas: v.baseImageData }).canvas;
    v.autosaveName ??= newFileName('autosave', index + 1);
    autosaveBusy++;
    autosaveQueue = autosaveQueue.then(() => writeAutosave(v, out)).catch((error) => {
      console.error('Autosave failed:', error);
      showToast('Autosave failed');
    }).finally(() => { autosaveBusy--; });
  }
  return due.length > 0;
}

async function writeAutosave(v, canvas) {
  if (!v.autosavePath) {
    const own = appSettings.autoSaveFolder;
    const folder = own && await window.annotatorAPI.ensureFolder(own) ? own : await ensureSaveFolder();
    if (!folder) return; // ensureSaveFolder has said why
    v.autosavePath = joinPath(folder, v.autosaveName);
  }
  const dataURL = await encodeInBackground(canvas);
  const ok = dataURL && await window.annotatorAPI.saveFile({ path: v.autosavePath, dataURL });
  if (!ok) {
    showToast('Autosave failed');
  } else if (!v.autosaved) {
    v.autosaved = true;
    showToast(`Autosaving as ${v.autosaveName}`);
  }
}

async function saveAs() {
  const editor = activeEditor();
  if (editor.versionIndex < 0) return;
  saveVisibleEditorsToVersions();
  const v = state.versions[editor.versionIndex]; // not whatever is in front when the dialog closes
  const out = getOutputDataURL(editor, 1);
  if (!out) {
    showToast('Export failed — image too large to render');
    return;
  }
  const filePath = await window.annotatorAPI.saveFileAs({
    dataURL: out.dataURL,
    defaultName: `screenshot_${autoTimestamp()}_${editor.versionIndex + 1}.png`,
  });
  if (filePath) {
    v.filePath = filePath;
    v.manualFileName = true;
    v.modified = false;
    showSaved(v, 'Saved', out.note);
  }
}

async function copyImage() {
  const editor = activeEditor();
  if (editor.versionIndex < 0) {
    showToast('No image loaded');
    return;
  }
  saveVisibleEditorsToVersions();
  const out = getOutputDataURL(editor, copyScale, { autoCrop: autoCropActive(editor) });
  if (!out) {
    showToast('Copy failed — image too large to render');
    return;
  }
  const { versionIndex } = editor;
  const v = state.versions[versionIndex];
  const copied = { edit: v.edit, frame: frameOf(v), rect: out.rect };
  const number = await window.annotatorAPI.writeClipboardImage(out.dataURL);
  if (!number) {
    showToast('Copy failed');
    return;
  }
  v.copied = { ...copied, number };
  heardClipboard(number);
  // The shutter says it was copied; words only for what it cannot show.
  const shown = editor.versionIndex === versionIndex && marks.shutter(editor.canvasWrapper, out.rect, editor.zoom);
  if (out.note || !shown) showToast(out.note ? `Copied — ${out.note}` : 'Copied to clipboard');
}

/* ── Already copied ─────────────────────────────────────────────────────── */
// Shown for as long as it is true: until the picture is changed, or anything else is
// copied in any program. Windows counts every change of the clipboard, so the number
// from right after a copy tells whether that copy is still in there.

const CLIPBOARD_CHECK = 1000; // ms, and only while an image of this app is in there
let clipboardNumber = 0; // the latest heard of
let clipboardTimer = 0;

function heardClipboard(number) {
  clipboardNumber = Math.max(clipboardNumber, number); // an answer can arrive late
  showCopied();
  clearTimeout(clipboardTimer);
  if (state.versions.some((v) => v.copied?.number === clipboardNumber)) {
    clipboardTimer = setTimeout(checkClipboard, CLIPBOARD_CHECK);
  }
}

async function checkClipboard() {
  clearTimeout(clipboardTimer);
  heardClipboard(await window.annotatorAPI.clipboardNumber());
}
window.addEventListener('focus', checkClipboard);

const frameOf = (v) => (v.cropFrame?.w > 0 && v.cropFrame.h > 0 ? { ...v.cropFrame }
  : { x: 0, y: 0, w: v.baseImageData.width, h: v.baseImageData.height });

// 'now': the clipboard holds the image as it is. 'before': it was copied as it is, but
// something else has been copied since. '': never copied, or changed after it.
function copiedState(v) {
  if (!v?.copied || v.copied.edit !== v.edit) return '';
  const [was, is] = [v.copied.frame, frameOf(v)];
  if (['x', 'y', 'w', 'h'].some((side) => was[side] !== is[side])) return '';
  return v.copied.number === clipboardNumber ? 'now' : 'before';
}

// The same for what Copy would take in this pane. A zoomed-in copy took only what was in
// view: once another part is in view, that is not copied yet. Hardly moved is not moved.
function copiedInView(editor) {
  const v = state.versions[editor.versionIndex];
  const copied = copiedState(v);
  if (!copied) return '';
  const [was, next] = [v.copied.rect, outputRect(editor, v, autoCropActive(editor))];
  const slack = Math.max(next.w, next.h) * 0.02;
  const inside = next.x >= was.x - slack && next.y >= was.y - slack
    && next.x + next.w <= was.x + was.w + slack && next.y + next.h <= was.y + was.h + slack;
  return inside ? copied : '';
}

const COPIED_WORDS = { now: 'In the clipboard', before: 'Copied before; the clipboard holds something else now', '': '' };

function showCopied() {
  const tabs = tabBar.querySelectorAll('.tab:not(.tab-blank)');
  state.versions.forEach((v, i) => {
    if (!tabs[i]) return;
    tabs[i].dataset.copied = copiedState(v);
    tabs[i].querySelector('.tab-copied').title = COPIED_WORDS[tabs[i].dataset.copied];
  });
  for (const editor of editors) {
    const v = state.versions[editor.versionIndex];
    editor.pane.dataset.copied = copiedInView(editor);
    editor.copiedMark.hidden = copiedState(v) !== 'now';
    if (editor.copiedMark.hidden) continue;
    const { x, y, w, h } = v.copied.rect;
    Object.assign(editor.copiedMark.style, { left: `${x}px`, top: `${y}px` });
    editor.copiedMark.style.setProperty('--w', `${w}px`);
    editor.copiedMark.style.setProperty('--h', `${h}px`);
  }
  btnCopyImage.dataset.copied = activeEditor().pane.dataset.copied;
  btnCopyImage.title = COPIED_WORDS[btnCopyImage.dataset.copied];
}

btnSave.addEventListener('click', save);
btnSaveAs.addEventListener('click', saveAs);
btnCopyImage.addEventListener('click', copyImage);

function setScaleMenuOpen(open) {
  scaleDropdown.classList.toggle('open', open);
  scaleTrigger.setAttribute('aria-expanded', open ? 'true' : 'false');
}

scaleTrigger.addEventListener('click', (e) => {
  e.stopPropagation();
  setScaleMenuOpen(!scaleDropdown.classList.contains('open'));
});

scaleMenu.addEventListener('click', (e) => {
  const option = e.target.closest('.scale-option');
  if (!option) return;
  copyScale = parseFloat(option.dataset.value);
  scaleTriggerLabel.textContent = option.textContent;
  scaleMenu.querySelectorAll('.scale-option').forEach((el) =>
    el.classList.toggle('selected', el === option));
  setScaleMenuOpen(false);
});

document.addEventListener('click', () => setScaleMenuOpen(false));

function updateFolderDisplay() {
  folderDisplay.textContent = state.saveFolder || 'No folder selected';
}

btnOpenFolder.addEventListener('click', async () => {
  const picked = await window.annotatorAPI.pickImages(state.saveFolder);
  if (!picked) return;
  const filePaths = Array.isArray(picked) ? picked : [picked];
  let opened = 0;
  for (const filePath of filePaths) {
    const dataURL = await window.annotatorAPI.readImageFile(filePath);
    if (dataURL && await addImageFromDataURL(dataURL)) opened++;
  }
  if (opened === 0) {
    showToast('No supported images opened');
  } else {
    showToast(opened === 1 ? 'Opened 1 image' : `Opened ${opened} images`);
  }
});

btnPickFolder.addEventListener('click', async () => {
  const folder = await window.annotatorAPI.pickFolder();
  if (!folder) return;
  state.saveFolder = folder;
  localStorage.setItem('saveFolder', folder);
  updateFolderDisplay();
  showToast('Folder set');
});

/* ── Relative measurement layer ─────────────────────────────────────────── */

let measureDrag = null;

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

// Pointer position as a fraction (0..1) of the SCREENSHOT, via the editor's
// pan/zoom (rotation ignored so guides stay screen-axis-aligned).
function imgFracFromEvent(editor, e) {
  const r = editor.pane.getBoundingClientRect();
  const W = editor.canvas.width;
  const H = editor.canvas.height;
  const z = editor.zoom || 1;
  return {
    fx: W ? ((e.clientX - r.left) - editor.panX) / (W * z) : 0,
    fy: H ? ((e.clientY - r.top) - editor.panY) / (H * z) : 0,
  };
}

function sortedBoundaries(marks) {
  return [0, ...[...marks].sort((a, b) => a - b), 1];
}

function buildMeasureHTML(m, editor) {
  const ref = m.ref;
  const W = editor.canvas.width;
  const H = editor.canvas.height;
  const z = editor.zoom || 1;
  // Reference rect in pane (screen) pixels, anchored to the image content.
  const sx = editor.panX + ref.x * W * z;
  const sy = editor.panY + ref.y * H * z;
  const sw = ref.w * W * z;
  const sh = ref.h * H * z;
  const pct = (n) => (n * 100) + '%';

  let marks = '';
  m.hMarks.forEach((f, i) => {
    marks += `<div class="m-mark m-mark-h" data-axis="h" data-i="${i}" style="left:${pct(f)}"></div>`;
  });
  m.vMarks.forEach((f, i) => {
    marks += `<div class="m-mark m-mark-v" data-axis="v" data-i="${i}" style="top:${pct(f)}"></div>`;
  });

  let labels = '';
  const hb = sortedBoundaries(m.hMarks);
  for (let i = 0; i < hb.length - 1; i++) {
    const mid = (hb[i] + hb[i + 1]) / 2;
    labels += `<div class="m-label m-label-h" style="left:${pct(mid)}">${Math.round((hb[i + 1] - hb[i]) * 100)}%</div>`;
  }
  const vb = sortedBoundaries(m.vMarks);
  for (let i = 0; i < vb.length - 1; i++) {
    const mid = (vb[i] + vb[i + 1]) / 2;
    labels += `<div class="m-label m-label-v" style="top:${pct(mid)}">${Math.round((vb[i + 1] - vb[i]) * 100)}%</div>`;
  }

  let handles = '';
  ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].forEach((dir) => {
    handles += `<div class="m-handle" data-dir="${dir}"></div>`;
  });

  return `<div class="m-ref axis-${m.axis}" style="left:${sx}px;top:${sy}px;width:${sw}px;height:${sh}px">` +
    `<div class="m-badge">ref 100%</div>${marks}${labels}${handles}</div>`;
}

function renderMeasureEditor(editor) {
  const m = state.measure;
  const layer = editor.measureLayer;
  if (!layer) return;
  // Needs an image to anchor to; hide when off / hidden / empty.
  if (!m.on || editor.pane.hidden || editor.versionIndex < 0 || !editor.canvas.width) {
    layer.classList.remove('on');
    layer.innerHTML = '';
    layer.style.opacity = '';
    return;
  }
  layer.classList.add('on');
  layer.style.opacity = String(appSettings.measureOpacity);
  layer.innerHTML = buildMeasureHTML(m, editor);
}

function renderMeasure() {
  editors.forEach(renderMeasureEditor);
}

// The reference the layer starts with when activated and the user hasn't set one.
function defaultReferenceRect(editor) {
  if (appSettings.measureDefaultScreenshot || !editor || editor.versionIndex < 0 || !editor.canvas.width) {
    return { x: 0, y: 0, w: 1, h: 1 }; // full screenshot
  }
  // "App width": the pane's visible extent expressed in image fractions.
  const W = editor.canvas.width;
  const H = editor.canvas.height;
  const z = editor.zoom || 1;
  const paneW = editor.pane.clientWidth;
  const paneH = editor.pane.clientHeight;
  const x = (0 - editor.panX) / (W * z);
  const y = (0 - editor.panY) / (H * z);
  return { x, y, w: paneW / (W * z), h: paneH / (H * z) };
}

function setMeasureOn(on) {
  state.measure.on = on;
  btnMeasure.classList.toggle('active', on);
  measureControls.hidden = !on;
  if (on && !state.measure.refSet) {
    state.measure.ref = defaultReferenceRect(activeEditor());
  }
  renderMeasure();
}

function setMeasureAxis(axis) {
  state.measure.axis = axis;
  measureAxisButtons.forEach((btn) => btn.classList.toggle('active', btn.dataset.axis === axis));
  renderMeasure();
}

function addMeasureMarker(fx, fy) {
  const m = state.measure;
  // Skip near-duplicates so a double-click on the reference doesn't stack two
  // overlapping markers at (almost) the same spot.
  const notNear = (arr, f) => !arr.some((g) => Math.abs(g - f) < 0.01);
  if (m.axis === 'h') {
    const f = (fx - m.ref.x) / m.ref.w;
    if (f > 0.01 && f < 0.99 && notNear(m.hMarks, f)) { m.hMarks.push(f); m.hMarks.sort((a, b) => a - b); }
  } else {
    const f = (fy - m.ref.y) / m.ref.h;
    if (f > 0.01 && f < 0.99 && notNear(m.vMarks, f)) { m.vMarks.push(f); m.vMarks.sort((a, b) => a - b); }
  }
  renderMeasure();
}

function attachMeasureEvents(editor) {
  const layer = editor.measureLayer;

  layer.addEventListener('mousedown', (e) => {
    if (!state.measure.on || e.button !== 0) return;
    focusEditor(editor);
    const m = state.measure;
    const target = e.target;

    if (target.classList.contains('m-handle')) {
      measureDrag = { type: 'resize', dir: target.dataset.dir, editor, start: imgFracFromEvent(editor, e), ref0: { ...m.ref } };
    } else if (target.classList.contains('m-mark')) {
      measureDrag = { type: 'mark', axis: target.dataset.axis, i: +target.dataset.i, editor, start: imgFracFromEvent(editor, e), moved: false };
    } else if (target.classList.contains('m-ref') || target.classList.contains('m-label') || target.classList.contains('m-badge')) {
      measureDrag = { type: 'refmove', editor, start: imgFracFromEvent(editor, e), ref0: { ...m.ref }, moved: false };
    } else {
      return; // clicks on the transparent layer fall through to the canvas
    }
    e.stopPropagation();
    e.preventDefault();
  });

  layer.addEventListener('dblclick', (e) => {
    if (!e.target.classList.contains('m-mark')) return;
    const m = state.measure;
    const arr = e.target.dataset.axis === 'h' ? m.hMarks : m.vMarks;
    arr.splice(+e.target.dataset.i, 1);
    renderMeasure();
    e.stopPropagation();
  });
}

document.addEventListener('mousemove', (e) => {
  if (!measureDrag) return;
  const m = state.measure;
  const cur = imgFracFromEvent(measureDrag.editor, e);

  if (measureDrag.type === 'resize') {
    const dx = cur.fx - measureDrag.start.fx;
    const dy = cur.fy - measureDrag.start.fy;
    const r0 = measureDrag.ref0;
    const min = 0.02;
    let { x, y, w, h } = r0;
    const dir = measureDrag.dir;
    // No 0..1 clamp: the reference may sit anywhere over (or beyond) the image.
    if (dir.includes('w')) { x = Math.min(r0.x + dx, r0.x + r0.w - min); w = r0.x + r0.w - x; }
    if (dir.includes('e')) { w = Math.max(min, r0.w + dx); }
    if (dir.includes('n')) { y = Math.min(r0.y + dy, r0.y + r0.h - min); h = r0.y + r0.h - y; }
    if (dir.includes('s')) { h = Math.max(min, r0.h + dy); }
    m.ref = { x, y, w, h };
    m.refSet = true;
    renderMeasure();
  } else if (measureDrag.type === 'refmove') {
    const dx = cur.fx - measureDrag.start.fx;
    const dy = cur.fy - measureDrag.start.fy;
    if (Math.abs(dx) > 0.004 || Math.abs(dy) > 0.004) measureDrag.moved = true;
    if (measureDrag.moved) {
      m.ref.x = measureDrag.ref0.x + dx;
      m.ref.y = measureDrag.ref0.y + dy;
      m.refSet = true;
      renderMeasure();
    }
  } else if (measureDrag.type === 'mark') {
    // Ignore sub-threshold movement so a plain click never rebuilds the DOM —
    // rebuilding would detach the marker mid double-click and kill click-to-delete.
    if (!measureDrag.moved &&
        Math.abs(cur.fx - measureDrag.start.fx) < 0.004 &&
        Math.abs(cur.fy - measureDrag.start.fy) < 0.004) return;
    measureDrag.moved = true;
    // Don't re-sort mid-drag: it would shuffle indices under the pointer.
    if (measureDrag.axis === 'h') {
      m.hMarks[measureDrag.i] = clamp((cur.fx - m.ref.x) / m.ref.w, 0.001, 0.999);
    } else {
      m.vMarks[measureDrag.i] = clamp((cur.fy - m.ref.y) / m.ref.h, 0.001, 0.999);
    }
    renderMeasure();
  }
});

document.addEventListener('mouseup', () => {
  if (!measureDrag) return;
  if (measureDrag.type === 'refmove' && !measureDrag.moved) {
    addMeasureMarker(measureDrag.start.fx, measureDrag.start.fy);
  }
  endMeasureDrag();
});

function endMeasureDrag() {
  if (measureDrag.type === 'mark' && measureDrag.moved) {
    // Only reorder + re-render if the marker was actually dragged; a plain click
    // must leave the DOM intact so a following dblclick can delete it.
    state.measure.hMarks.sort((a, b) => a - b);
    state.measure.vMarks.sort((a, b) => a - b);
    renderMeasure();
  }
  measureDrag = null;
}

function drawMeasureLabel(ctx, text, x, y) {
  ctx.save(); // the guides drawn after it are not black
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 3;
  ctx.lineJoin = 'round';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = state.color;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function bakeMeasure() {
  const editor = activeEditor();
  if (editor.versionIndex < 0) {
    showToast('No image to bake into');
    return;
  }
  const m = state.measure;
  const W = editor.canvas.width;
  const H = editor.canvas.height;
  // Reference rect in image pixels — coords are already image fractions.
  const rx = m.ref.x * W;
  const ry = m.ref.y * H;
  const rw = m.ref.w * W;
  const rh = m.ref.h * H;

  pushVersionUndo(editor);

  const ctx = editor.ctx;
  ctx.save();
  // The guides are level on screen, also over a turned image: turn them back in it.
  ctx.translate(W / 2, H / 2);
  ctx.rotate(-state.versions[editor.versionIndex].rotation * Math.PI / 180);
  ctx.translate(-W / 2, -H / 2);
  ctx.strokeStyle = state.color;
  ctx.lineWidth = 2;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.font = '600 15px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const vline = (x) => { ctx.beginPath(); ctx.moveTo(x, ry); ctx.lineTo(x, ry + rh); ctx.stroke(); };
  const hline = (y) => { ctx.beginPath(); ctx.moveTo(rx, y); ctx.lineTo(rx + rw, y); ctx.stroke(); };

  // Reference outline (dashed)
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(rx, ry, rw, rh);
  ctx.setLineDash([]);

  // Width dividers + segment labels along the top edge
  m.hMarks.forEach((f) => vline(rx + f * rw));
  const hb = sortedBoundaries(m.hMarks);
  for (let i = 0; i < hb.length - 1; i++) {
    drawMeasureLabel(ctx, Math.round((hb[i + 1] - hb[i]) * 100) + '%', rx + ((hb[i] + hb[i + 1]) / 2) * rw, ry + 14);
  }

  // Height dividers + segment labels along the left edge
  m.vMarks.forEach((f) => hline(ry + f * rh));
  const vb = sortedBoundaries(m.vMarks);
  for (let i = 0; i < vb.length - 1; i++) {
    drawMeasureLabel(ctx, Math.round((vb[i + 1] - vb[i]) * 100) + '%', rx + 24, ry + ((vb[i] + vb[i + 1]) / 2) * rh);
  }

  ctx.restore();
  markVersionChanged(editor);
  showToast('Measurements baked');
}

editors.forEach(attachMeasureEvents);
btnMeasure.addEventListener('click', () => setMeasureOn(!state.measure.on));
measureAxisButtons.forEach((btn) => btn.addEventListener('click', () => setMeasureAxis(btn.dataset.axis)));
btnMeasureBake.addEventListener('click', bakeMeasure);
btnMeasureReset.addEventListener('click', () => {
  state.measure.refSet = false;
  state.measure.ref = defaultReferenceRect(activeEditor());
  state.measure.hMarks = [];
  state.measure.vMarks = [];
  renderMeasure();
});

// Lock the 100% reference to the screenshot's dimensions (true) or the full app
// area (false). Persists, keeps the toolbar toggle + settings checkbox in sync,
// and live-snaps the reference to the chosen extent.
function setMeasureScope(screenshot) {
  appSettings.measureDefaultScreenshot = screenshot;
  applyAppSettingsInputs();
  saveAppSettings();
  state.measure.refSet = false;
  state.measure.ref = defaultReferenceRect(activeEditor());
  renderMeasure();
}

btnMeasureScope.addEventListener('click', () => setMeasureScope(!appSettings.measureDefaultScreenshot));
settingMeasureDefaultScreenshot.addEventListener('change', () => setMeasureScope(settingMeasureDefaultScreenshot.checked));

settingMeasureOpacity.addEventListener('input', () => {
  appSettings.measureOpacity = clamp(parseInt(settingMeasureOpacity.value, 10) / 100, 0.2, 1);
  renderMeasure();
});
settingMeasureOpacity.addEventListener('change', () => { saveAppSettings(); });

/* ── Color tool ─────────────────────────────────────────────────────────── */
// Click reads one pixel, drag reads an area. Colours are read as shown (image
// with its brightness/contrast, annotations on top), i.e. what an export holds.

// Above this many pixels an area is sampled on an even grid instead of in full.
const PICK_MAX_PIXELS = 2_000_000;
const PICK_DRAG_THRESHOLD = 4; // screen px; less than this is a click
const LOUPE_CELLS = 11;

const pickPanel = document.getElementById('pick-panel');
const pickLoupe = document.getElementById('pick-loupe');
const pickLiveSwatch = document.getElementById('pick-live-swatch');
const pickLiveHex = document.getElementById('pick-live-hex');
const pickLiveRgb = document.getElementById('pick-live-rgb');
const pickLivePos = document.getElementById('pick-live-pos');
const pickResult = document.getElementById('pick-result');

let pickDrag = null;      // { editor, version, startX, startY, from, rect }
let pickSelection = null; // { editor, version, rect }
let pickRefreshTimer = 0;
let pickReport = null;    // { info, palette }: the texts behind the two Copy buttons

// Composite an image-pixel rect at 1/step size. With smoothing off every output
// pixel is a real source pixel, never a blend of neighbours.
function readShownPixels(editor, { x, y, w, h }, step = 1) {
  const v = state.versions[editor.versionIndex];
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.floor(w / step));
  c.height = Math.max(1, Math.floor(h / step));
  const ctx = getCtx(c);
  ctx.imageSmoothingEnabled = false;
  const src = [x, y, c.width * step, c.height * step, 0, 0, c.width, c.height];
  if (v.brightness !== 100 || v.contrast !== 100) {
    ctx.filter = `brightness(${v.brightness / 100}) contrast(${v.contrast / 100})`;
  }
  ctx.drawImage(editor.baseCanvas, ...src);
  ctx.filter = 'none';
  ctx.drawImage(editor.canvas, ...src);
  return { canvas: c, data: ctx.getImageData(0, 0, c.width, c.height).data };
}

function pixelFromEvent(editor, e) {
  const { x, y } = getCanvasPos(editor, e);
  return {
    x: clamp(Math.floor(x), 0, editor.canvas.width - 1),
    y: clamp(Math.floor(y), 0, editor.canvas.height - 1),
  };
}

function rectFromPixels(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1 };
}

function renderPickMarkers() {
  const shown = state.tool === 'pick' ? (pickDrag || pickSelection) : null;
  editors.forEach((editor) => {
    const marker = editor.pickMarker;
    marker.hidden = !shown || shown.editor !== editor;
    if (marker.hidden) return;
    const { x, y, w, h } = shown.rect;
    marker.classList.toggle('pixel', w === 1 && h === 1);
    Object.assign(marker.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
  });
}

function renderPickLive(editor, e) {
  const ctx = pickLoupe.getContext('2d');
  ctx.clearRect(0, 0, pickLoupe.width, pickLoupe.height);
  if (!editor || editor.versionIndex < 0) {
    pickLiveSwatch.style.background = '';
    pickLiveHex.textContent = '–';
    pickLiveRgb.textContent = '';
    pickLivePos.textContent = '';
    return;
  }
  const { x, y } = pixelFromEvent(editor, e);
  const half = LOUPE_CELLS >> 1;
  const { canvas, data } = readShownPixels(editor, { x: x - half, y: y - half, w: LOUPE_CELLS, h: LOUPE_CELLS });
  const cell = pickLoupe.width / LOUPE_CELLS;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(canvas, 0, 0, pickLoupe.width, pickLoupe.height);
  ctx.strokeStyle = '#000';
  ctx.strokeRect(half * cell - 0.5, half * cell - 0.5, cell + 1, cell + 1);
  ctx.strokeStyle = '#fff';
  ctx.strokeRect(half * cell - 1.5, half * cell - 1.5, cell + 3, cell + 3);

  const [r, g, b] = data.subarray((half * LOUPE_CELLS + half) * 4);
  pickLiveSwatch.style.background = rgbToHex(r, g, b);
  pickLiveHex.textContent = rgbToHex(r, g, b);
  pickLiveRgb.textContent = `${r}, ${g}, ${b}`;
  pickLivePos.textContent = `x ${x}, y ${y}`;
}

function formatShare(share) {
  const p = share * 100;
  if (p > 0 && p < 0.1) return '<0.1%';
  return (p >= 99.95 ? '100' : p.toFixed(1)) + '%';
}

function formatColorValues(r, g, b) {
  const hsl = rgbToHsl(r, g, b);
  return { hex: rgbToHex(r, g, b), rgb: `rgb(${r}, ${g}, ${b})`, hsl: `hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)` };
}

// The panel as plain text, for pasting into a note, a ticket or a chat.
function buildPickReport(rect, step, a) {
  if (!a.avg) return null;
  const isPixel = rect.w === 1 && rect.h === 1;
  const { hex, rgb, hsl } = formatColorValues(...a.avg);
  const palette = a.colors.map((c) => {
    const v = formatColorValues(c.r, c.g, c.b);
    return `${v.hex}  ${v.rgb}  ${formatShare(c.share)}${c.exact ? '' : '  (average of similar shades)'}`;
  });
  const lines = [
    isPixel ? `Pixel at x ${rect.x}, y ${rect.y}` : `Area ${rect.w} × ${rect.h} px at x ${rect.x}, y ${rect.y}`,
    ...(isPixel ? [] : ['', 'Average color']),
    `HEX: ${hex}`, `RGB: ${rgb}`, `HSL: ${hsl}`, '',
    ...['Red', 'Green', 'Blue'].map((name, i) => `${name}: ${a.avg[i]} (${Math.round(a.avg[i] / 2.55)}%)` +
      (isPixel ? '' : `, range ${a.min[i]}–${a.max[i]}`)),
  ];
  if (!isPixel) {
    lines.push('', 'Main colors', ...palette);
    if (a.otherShare > 0) lines.push(`Other colors ${formatShare(a.otherShare)}`);
  }
  if (a.transparent > 0) lines.push(`Transparent ${formatShare(a.transparent)} (not counted)`);
  if (step > 1) lines.push(`Large area: 1 pixel in ${step * step} was read`);
  return { info: lines.join('\n'), palette: palette.join('\n') };
}

const PIPETTE_ICON = '<svg class="icon" aria-hidden="true"><use href="#icon-pipette" /></svg>';

// Every interpolated value below is a number or a string built from numbers.
function buildPickResultHTML(rect, step, a) {
  const isPixel = rect.w === 1 && rect.h === 1;
  const copyButton = (what, label, title) =>
    `<button type="button" class="pick-copy" data-copy-report="${what}" title="${title}">${PIPETTE_ICON}${label}</button>`;
  let html = `<div class="pick-head"><span class="pick-title">${isPixel ? 'Pixel' : 'Area'}</span>` +
    (a.avg ? copyButton('info', 'Copy all', 'Copy everything shown here as text') : '') + '</div>' +
    `<div class="pick-dim">${isPixel ? '' : `${rect.w} × ${rect.h} px at `}x ${rect.x}, y ${rect.y}</div>`;
  if (!a.avg) return html + '<div class="pick-hint">Fully transparent, no color here.</div>';

  const [r, g, b] = a.avg;
  const { hex, rgb, hsl } = formatColorValues(r, g, b);
  const row = (label, value) =>
    `<button type="button" class="pick-row" data-copy="${value}" title="Copy ${value}">` +
    `<span class="pick-dim">${label}</span><span class="pick-mono">${value}</span>${PIPETTE_ICON}</button>`;
  html += `<div class="pick-main"><span class="pick-swatch" style="background:${hex}"></span><div>` +
    (isPixel ? '' : '<div class="pick-dim pick-avg-label">Average color</div>') +
    row('HEX', hex) + row('RGB', rgb) + row('HSL', hsl) +
    '</div></div>';

  ['Red', 'Green', 'Blue'].forEach((name, i) => {
    const pct = (n) => (n / 255 * 100).toFixed(1) + '%';
    const range = isPixel ? '' :
      `<span class="pick-range" style="left:${pct(a.min[i])};width:${pct(a.max[i] - a.min[i])}"></span>`;
    html += `<div class="pick-channel ch-${name.toLowerCase()}">` +
      `<div class="pick-channel-head"><span>${name}</span>` +
      `<span class="pick-mono">${a.avg[i]} <span class="pick-dim">${Math.round(a.avg[i] / 2.55)}%</span></span></div>` +
      `<div class="pick-bar"><span class="pick-fill" style="width:${pct(a.avg[i])}"></span>${range}</div>` +
      (isPixel ? '' : `<div class="pick-dim">range ${a.min[i]}–${a.max[i]}</div>`) + '</div>';
  });

  if (!isPixel) {
    html += '<div class="pick-head pick-section"><span class="pick-title" title="Near shades are counted together. ≈ marks the average of a group of similar shades.">Main colors</span>' +
      copyButton('palette', 'Copy list', 'Copy the main colors with their shares') + '</div>';
    for (const c of a.colors) {
      const h = rgbToHex(c.r, c.g, c.b);
      html += `<button type="button" class="pick-color" data-copy="${h}" title="Copy ${h}">` +
        `<span class="pick-swatch" style="background:${h}"></span>` +
        `<span class="pick-mono">${c.exact ? '' : '≈'}${h}<br><span class="pick-dim">${c.r}, ${c.g}, ${c.b}</span></span>` +
        `<span class="pick-share">${formatShare(c.share)}</span>${PIPETTE_ICON}</button>`;
    }
    if (a.otherShare > 0) html += `<div class="pick-dim">Other colors ${formatShare(a.otherShare)}</div>`;
  }
  if (a.transparent > 0) html += `<div class="pick-dim">Transparent ${formatShare(a.transparent)} (not counted)</div>`;
  if (step > 1) html += `<div class="pick-dim">Large area: 1 pixel in ${step * step} was read</div>`;
  return html;
}

function renderPickResult() {
  const sel = pickSelection;
  pickReport = null;
  if (!sel) {
    pickResult.innerHTML = '<div class="pick-hint">Click a pixel or drag over an area to see its colors.</div>';
    return;
  }
  const step = Math.max(1, Math.ceil(Math.sqrt(sel.rect.w * sel.rect.h / PICK_MAX_PIXELS)));
  const { data } = readShownPixels(sel.editor, sel.rect, step);
  const analysis = analyzePixels(data);
  pickReport = buildPickReport(sel.rect, step, analysis);
  pickResult.innerHTML = buildPickResultHTML(sel.rect, step, analysis);
}

function syncPick() {
  // The selection belongs to one version in one pane; drop it when either goes.
  const holds = (p) => p && !p.editor.pane.hidden && state.versions[p.editor.versionIndex] === p.version;
  if (!holds(pickSelection)) pickSelection = null;
  if (!holds(pickDrag)) pickDrag = null;
  renderPickMarkers();
  if (state.tool === 'pick') renderPickResult();
  syncCompare();
}

// The pixels under a selection can change without a new pick (undo, brightness,
// bake, another tab). Debounced, because a slider drag fires continuously.
function schedulePickRefresh() {
  if (!isPickTool()) return;
  clearTimeout(pickRefreshTimer);
  pickRefreshTimer = setTimeout(syncPick, 80);
}

function syncPickPanel() {
  const show = isPickTool();
  pickResult.hidden = state.tool === 'compare';
  compareView.hidden = state.tool !== 'compare';
  if (pickPanel.hidden === show) {
    pickPanel.hidden = !show;
    document.body.classList.toggle('picking', show);
    refitVisibleEditors(); // the panel takes its width from the panes
    renderPickLive(null);
  }
  pickDrag = null;
  compareDrag = null;
  syncPick();
}

function beginPick(editor, e) {
  const from = pixelFromEvent(editor, e);
  pickDrag = {
    editor,
    version: state.versions[editor.versionIndex],
    startX: e.clientX,
    startY: e.clientY,
    from,
    rect: rectFromPixels(from, from),
  };
  renderPickMarkers();
}

function updatePickDrag(e) {
  const d = pickDrag;
  const moved = Math.hypot(e.clientX - d.startX, e.clientY - d.startY) >= PICK_DRAG_THRESHOLD;
  d.rect = rectFromPixels(d.from, moved ? pixelFromEvent(d.editor, e) : d.from);
}

document.addEventListener('mousemove', (e) => {
  if (!pickDrag) return;
  updatePickDrag(e);
  renderPickMarkers();
});

document.addEventListener('mouseup', (e) => {
  if (!pickDrag || e.button !== 0) return;
  updatePickDrag(e);
  const { editor, version, rect } = pickDrag;
  pickDrag = null;
  pickSelection = { editor, version, rect };
  syncPick();
});

editors.forEach((editor) => {
  editor.canvas.addEventListener('mousemove', (e) => {
    if (isPickTool()) renderPickLive(editor, e);
  });
  editor.canvas.addEventListener('mouseleave', () => {
    if (isPickTool()) renderPickLive(null);
  });
});

// Not navigator.clipboard: WebView2 answers that with a permission prompt.
function copyText(text) {
  const field = document.createElement('textarea');
  field.value = text;
  field.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  document.body.appendChild(field);
  field.select();
  const ok = document.execCommand('copy');
  field.remove();
  return ok;
}

pickPanel.addEventListener('click', (e) => {
  const target = e.target.closest('[data-copy], [data-copy-report]');
  if (!target) return;
  const { copy, copyReport } = target.dataset;
  const text = copy || pickReport[copyReport];
  const what = copy || (copyReport === 'info' ? 'color information' : 'main colors');
  showToast(copyText(text) ? `Copied ${what}` : 'Copy failed');
});

/* ── Compare colors ─────────────────────────────────────────────────────── */
// Two picked pixels, A and B, shown touching. A color stays as it was when picked,
// and each image remembers its pair, so closing the panel or changing tabs loses
// nothing. In split view A and B can come from different images.

const compareView = document.getElementById('compare-view');
const compareHint = document.getElementById('compare-hint');
const compareSwatches = [...document.querySelectorAll('.compare-swatch')];
const compareValues = [...document.querySelectorAll('.compare-values')];
const compareDiff = document.getElementById('compare-diff');
const btnCompareLayout = document.getElementById('btn-compare-layout');

// slots: { versionId, x, y, rgb } or null; active: the slot the next click sets
const newComparePair = () => ({ slots: [null, null], active: 0 });
let comparePair = newComparePair();
let compareDrag = null; // { editor, version, picked }

function syncCompare() {
  const shown = visibleEditors().map((editor) => state.versions[editor.versionIndex]?.id);
  const isShown = (pair) => pair.slots.some((slot) => slot && shown.includes(slot.versionId));
  if (!isShown(comparePair)) {
    const own = activeVersion()?.comparePair;
    if (own && isShown(own)) comparePair = own;
    else if (comparePair.slots.some(Boolean)) comparePair = newComparePair();
  }
  // A color goes away with its image.
  comparePair.slots = comparePair.slots.map((slot) =>
    (slot && state.versions.some((v) => v.id === slot.versionId) ? slot : null));
  renderCompare();
}

function renderCompare() {
  const { slots, active } = comparePair;
  const on = state.tool === 'compare';
  editors.forEach((editor) => editor.compareMarkers.forEach((marker, i) => {
    const slot = slots[i];
    marker.hidden = !on || !slot || state.versions[editor.versionIndex]?.id !== slot.versionId;
    if (marker.hidden) return;
    marker.classList.toggle('active', i === active);
    Object.assign(marker.style, { left: slot.x + 'px', top: slot.y + 'px', width: '1px', height: '1px' });
  }));
  if (!on) return;

  compareHint.textContent = `Click the image to set ${'AB'[active]}`;
  slots.forEach((slot, i) => {
    const letter = 'AB'[i];
    const swatch = compareSwatches[i];
    swatch.style.background = slot ? rgbToHex(...slot.rgb) : '';
    swatch.setAttribute('aria-pressed', String(i === active));
    swatch.setAttribute('aria-label', `Color ${letter}${slot ? ' ' + rgbToHex(...slot.rgb) : ', not set'}`);
    swatch.title = `Click to change ${letter}`;
    const texts = slot ? [rgbToHex(...slot.rgb), `rgb(${slot.rgb.join(', ')})`] : ['–', ''];
    compareValues[i].querySelectorAll('button').forEach((button, n) => {
      button.textContent = texts[n];
      button.disabled = !slot;
      button.title = slot ? `Copy ${texts[n]}` : '';
      if (slot) button.dataset.copy = texts[n];
      else delete button.dataset.copy;
    });
  });

  const [a, b] = slots;
  compareDiff.hidden = !a || !b;
  if (compareDiff.hidden) return;
  const diff = a.rgb.map((value, c) => b.rgb[c] - value);
  compareDiff.textContent = diff.some(Boolean)
    ? 'Difference: ' + diff.map((d, c) => `${'RGB'[c]} ${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d)}`).join(', ')
    : 'Same color';
}

function beginComparePick(editor, e) {
  syncCompare(); // the debounced refresh after a tab change may still be waiting
  compareDrag = { editor, version: state.versions[editor.versionIndex], picked: false };
  updateComparePick(e);
}

// The color follows the pointer until the button is released.
function updateComparePick(e) {
  const { editor, version } = compareDrag;
  if (state.versions[editor.versionIndex] !== version) {
    compareDrag = null;
    return;
  }
  const { x, y } = pixelFromEvent(editor, e);
  const [r, g, b, alpha] = readShownPixels(editor, { x, y, w: 1, h: 1 }).data;
  if (alpha === 0) return; // fully transparent: there is no color to take
  compareDrag.picked = true;
  comparePair.slots[comparePair.active] = { versionId: version.id, x, y, rgb: [r, g, b] };
  version.comparePair = comparePair;
  renderCompare();
}

document.addEventListener('mousemove', (e) => {
  if (compareDrag) updateComparePick(e);
});

document.addEventListener('mouseup', (e) => {
  if (!compareDrag || e.button !== 0) return;
  const { picked } = compareDrag;
  compareDrag = null;
  if (!picked) {
    showToast('That pixel is fully transparent, no color here');
    return;
  }
  // On to the other color while it is missing; after that, clicks keep changing this one.
  const other = 1 - comparePair.active;
  if (!comparePair.slots[other]) comparePair.active = other;
  renderCompare();
});

compareSwatches.forEach((swatch, i) => swatch.addEventListener('click', () => {
  comparePair.active = i;
  renderCompare();
}));

function setCompareStacked(stacked) {
  compareView.classList.toggle('stacked', stacked);
  btnCompareLayout.title = stacked ? 'Show side by side' : 'Show top and bottom';
  btnCompareLayout.setAttribute('aria-label', btnCompareLayout.title);
}

btnCompareLayout.addEventListener('click', () => {
  const stacked = !compareView.classList.contains('stacked');
  setCompareStacked(stacked);
  localStorage.setItem('compareStacked', stacked ? '1' : '');
});
setCompareStacked(!!localStorage.getItem('compareStacked'));

document.getElementById('btn-compare-close').addEventListener('click', () => selectTool(toolBeforePick));

// Refit only the panes still showing the automatic fit. Once the user has
// zoomed or panned deliberately, a resize (or a DPI change, which arrives as
// one) must keep their view instead of snapping back to fit and losing the
// detail they were looking at.
function refitVisibleEditors() {
  visibleEditors().forEach((editor) => {
    if (editor.viewAdjusted) {
      clampView(editor);
      applyTransform(editor);
    } else {
      fitToArea(editor);
    }
  });
}
window.addEventListener('resize', refitVisibleEditors);

motion.menu(document.getElementById('animation-menu'), [
  { id: 'shutter', label: 'Copy shutter', title: 'The edges of what was copied close in and open again, instead of a "Copied" message' },
  { id: 'settle', label: 'Settling shapes', title: 'A finished rectangle, circle or line settles to its thickness' },
  { id: 'ring', label: 'Size ring', title: 'A circle at the pointer shows how much the eraser or highlighter covers' },
  { id: 'undo', label: 'Undo flash', title: 'What undo or redo changed lights up for a moment, instead of an "Undo" message' },
  { id: 'saved', label: 'Save check', title: 'A check on the tab says the image was saved, instead of a "Saved" message' },
  { id: 'selectors', label: 'Sliding tabs', title: 'The mark of the tab in front slides over to the one you open' },
], 'settings-action');

async function init() {
  await loadAppSettings();
  await window.annotatorAPI.setWindowSquareCorners(appSettings.squareAppCorners).catch((error) => {
    console.error('Failed to apply square app corners:', error);
  });

  state.saveFolder = localStorage.getItem('saveFolder') || null;
  updateFolderDisplay();
  clearEditor(editors[1]);
  focusEditor(editors[0]);

  const dataURL = await window.annotatorAPI.readClipboardImage();
  if (dataURL) {
    await addImageFromDataURL(dataURL, { saveCurrent: false });
  }
}

init().finally(motion.start); // what startup puts in place stands still
