// Content, links, first screenshot and the default example work without JavaScript.
document.querySelectorAll('.screen-tabs').forEach((list) => {
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  list.hidden = false;
  const horizontalLayout = window.matchMedia('(min-width: 721px) and (max-width: 950px)');
  const setOrientation = () => list.setAttribute('aria-orientation', horizontalLayout.matches ? 'horizontal' : 'vertical');
  setOrientation();
  horizontalLayout.addEventListener('change', setOrientation);
  function select(tab, focus = false) {
    tabs.forEach((item) => {
      const active = item === tab;
      item.setAttribute('aria-selected', String(active));
      item.tabIndex = active ? 0 : -1;
      document.getElementById(item.getAttribute('aria-controls')).hidden = !active;
    });
    if (focus) tab.focus();
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', (event) => {
      let next;
      if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % tabs.length;
      if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = tabs.length - 1;
      if (next !== undefined) { event.preventDefault(); select(tabs[next], true); }
    });
  });
});
document.querySelectorAll('.evidence-card').forEach((card) => {
  const events = [...card.querySelectorAll('.evidence-event')];
  events.forEach((button) => button.addEventListener('click', () => {
    events.forEach((item) => {
      const active = button === item;
      item.setAttribute('aria-pressed', String(active));
      document.getElementById(item.getAttribute('aria-controls')).hidden = !active;
    });
  }));
});
document.querySelectorAll('.mobile-nav').forEach((menu) => {
  menu.querySelectorAll('nav a').forEach((link) => {
    link.addEventListener('click', () => { menu.open = false; });
  });
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      menu.open = false;
      menu.querySelector('summary').focus();
    }
  });
  document.addEventListener('click', (event) => {
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  });
});
