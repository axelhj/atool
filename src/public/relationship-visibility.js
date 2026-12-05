const checkbox = document.getElementById('hide-relationships');
const storageKey = 'atool.hideRelationships';

function restoreVisibility() {
  try {
    checkbox.checked = localStorage.getItem(storageKey) === 'true';
  } catch {
    // The checkbox still works when storage is unavailable.
  }
}

restoreVisibility();
checkbox.addEventListener('change', () => {
  try {
    localStorage.setItem(storageKey, String(checkbox.checked));
  } catch {
    // Keep the current setting for this page.
  }
});
window.addEventListener('pageshow', restoreVisibility);
window.addEventListener('storage', event => {
  if (event.key === storageKey || event.key === null) restoreVisibility();
});
