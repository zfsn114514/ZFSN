// Applies a saved light/dark choice before first paint so the page never flashes the wrong theme.
// This copy is mounted inside ZFSN, whose pages are dark, so dark is the default until the visitor picks light.
try {
  var theme = localStorage.getItem('theme');
  document.documentElement.dataset.theme = theme === 'light' || theme === 'dark' ? theme : 'dark';
} catch (e) {}
