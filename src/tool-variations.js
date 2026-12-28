// The variations of the tools: a right-click on a tool lists them, and the tool's
// button shows the one in use. What each one draws is in app.js, which asks
// toolVariations.of(tool). The choice is kept in the app settings.
'use strict';

const toolVariations = (() => {
  // The first of each is the default, unless `initial` names another. `icon` is a symbol in index.html.
  const ALL = {
    rect: { name: 'Rectangle', list: [
      { id: 'outline', label: 'Outline', icon: 'tool-rect' },
      { id: 'filled', label: 'Filled', icon: 'tool-rect-filled' },
      { id: 'highlight', label: 'Highlight', icon: 'tool-rect-highlight' },
      { id: 'rounded', label: 'Rounded', icon: 'tool-rect-rounded' },
    ] },
    line: { name: 'Line', list: [
      { id: 'plain', label: 'Line', icon: 'tool-line' },
      { id: 'arrow', label: 'Arrow', icon: 'tool-line-arrow' },
      { id: 'double', label: 'Two-way arrow', icon: 'tool-line-double' },
      { id: 'dashed', label: 'Dashed', icon: 'tool-line-dashed' },
    ] },
    draw: { name: 'Draw', list: [
      { id: 'pen', label: 'Pen', icon: 'tool-draw' },
      { id: 'highlighter', label: 'Highlighter', icon: 'tool-draw-highlighter' },
    ] },
    circle: { name: 'Circle', list: [
      { id: 'outline', label: 'Outline', icon: 'tool-circle' },
      { id: 'filled', label: 'Filled', icon: 'tool-circle-filled' },
      { id: 'highlight', label: 'Highlight', icon: 'tool-circle-highlight' },
    ] },
    text: { name: 'Text', list: [
      { id: 'outlined', label: 'Black edge', icon: 'tool-text' },
      { id: 'plain', label: 'Plain', icon: 'tool-text-plain' },
      { id: 'box', label: 'On a color box', icon: 'tool-text-box' },
    ] },
    erase: { name: 'Erase', initial: 'medium', list: [
      { id: 'small', label: 'Small', icon: 'tool-erase-small' },
      { id: 'medium', label: 'Medium', icon: 'tool-erase' },
      { id: 'large', label: 'Large', icon: 'tool-erase-large' },
    ] },
  };
  const buttonOf = (tool) => document.querySelector(`#toolbar [data-tool="${tool}"]`);

  const menu = document.createElement('div');
  menu.id = 'tool-menu';
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  document.body.append(menu);
  let openFor = null;

  // Only what this file knows survives: settings.json may be old or hand-edited.
  function normalize(kept) {
    return Object.fromEntries(Object.entries(ALL).map(([tool, { list, initial }]) =>
      [tool, list.find(({ id }) => id === kept?.[tool])?.id ?? initial ?? list[0].id]));
  }

  const of = (tool) => appSettings.toolVariations[tool];

  // Put the variations in use on the buttons.
  function show() {
    for (const [tool, { name, list }] of Object.entries(ALL)) {
      const { label, icon } = list.find(({ id }) => id === of(tool));
      const button = buttonOf(tool);
      button.querySelector('use').setAttribute('href', `#${icon}`);
      const full = label === name ? name : `${name}: ${label.toLowerCase()}`;
      button.setAttribute('aria-label', full);
      button.title = `${full} (right-click for variations)`;
    }
  }

  function close({ refocus = false } = {}) {
    if (!openFor) return;
    const button = buttonOf(openFor);
    openFor = null;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (refocus) button.focus();
  }

  function open(tool) {
    close();
    setSettingsMenuOpen(false);
    setScaleMenuOpen(false);
    openFor = tool;
    const button = buttonOf(tool);
    const { name, list } = ALL[tool];
    menu.setAttribute('aria-label', `${name} variations`);
    menu.style.setProperty('--kind', getComputedStyle(button).getPropertyValue('--kind'));
    menu.innerHTML = list.map(({ id, label, icon }) => `
      <button type="button" role="menuitemradio" tabindex="-1" data-variation="${id}" aria-checked="${id === of(tool)}">
        <svg class="tool-icon" aria-hidden="true"><use href="#${icon}" /></svg><span>${label}</span>
      </button>`).join('');
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const box = button.getBoundingClientRect();
    menu.style.top = `${box.bottom + 5}px`;
    menu.style.left = `${Math.max(4, Math.min(box.left, window.innerWidth - menu.offsetWidth - 4))}px`;
    menu.querySelector('[aria-checked="true"]').focus();
  }

  for (const tool of Object.keys(ALL)) {
    const button = buttonOf(tool);
    button.classList.add('has-variations');
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('contextmenu', () => open(tool)); // also Shift+F10
  }

  menu.addEventListener('click', (e) => {
    const item = e.target.closest('[data-variation]');
    if (!item) return;
    const tool = openFor;
    close();
    appSettings.toolVariations[tool] = item.dataset.variation;
    show();
    selectTool(tool);
    saveAppSettings();
  });
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.children];
    const at = items.indexOf(document.activeElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      items.at(to % items.length).focus();
    } else if (e.key === 'Tab') close();
  });
  document.addEventListener('pointerdown', (e) => { if (!menu.contains(e.target)) close(); }, true);
  window.addEventListener('blur', () => close());
  window.addEventListener('resize', () => close());

  return { ALL, normalize, of, show, open, close, isOpen: () => !!openFor };
})();
