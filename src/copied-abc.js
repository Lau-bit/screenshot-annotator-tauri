// The ABC test of how an image shows that it is in the clipboard. Temporary: when a letter has
// won, its rules under "Already copied" in style.css stay without their [data-copied-look], and
// this file, the other looks, their elements and abc-test.js go. The letters are in the ABC menu
// (app-styles/README.md, "ABC tests"). What is true is worked out in app.js, showCopied.
'use strict';

if (window.__TAURI__?.event) {
  let staged = null; // the image shown as copied while a letter is pointed at, and what it had

  abcTest({
    id: 'annotator-copied',
    title: 'Annotator: already copied',
    atStart: false,
    options: [
      { id: 'button', name: 'Button', show: 'button', what: 'The Copy button turns into "✓ In clipboard"; "Copy again" once something else took its place.' },
      { id: 'tab', name: 'Tab sign', show: 'tab', what: 'A small clipboard on the tab, also on tabs that are not in front; grey once something else took its place.' },
      { id: 'corners', name: 'Corners stay', show: 'corners', what: 'Four brackets stay on the picture, round the part that was copied.' },
      { id: 'label', name: 'Label', show: 'label', what: 'A small dark plate in the corner of the picture area says "✓ In clipboard".' },
      { id: 'button-corners', name: 'Button + corners', show: 'button corners', what: 'A and C together.' },
      { id: 'button-tab', name: 'Button + tab sign', show: 'button tab', what: 'A and B together.' },
      { id: 'before', name: 'Only the border', show: '', what: 'The orange border round the picture and nothing else. The border is there with every letter.', now: true },
    ],
    use(option) { document.documentElement.dataset.copiedLook = option.show; },
    // Pointing at a letter shows it at once, also when nothing has been copied yet.
    stage(on) {
      if (staged) staged.v.copied = staged.copied;
      staged = null;
      const editor = activeEditor();
      const v = activeVersion();
      if (on && v && copiedState(v) !== 'now') {
        staged = { v, copied: v.copied };
        v.copied = { edit: v.edit, frame: frameOf(v), rect: outputRect(editor, v, autoCropActive(editor)), number: clipboardNumber };
      }
      showCopied();
    },
  });
}
