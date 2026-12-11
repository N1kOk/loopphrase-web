if ('serviceWorker' in navigator) {
  const registration = navigator.serviceWorker.register(new URL('shell-worker.js', document.baseURI))
    .then(() => navigator.serviceWorker.ready);
  // На первом открытии Flutter может загрузиться раньше, чем worker получит
  // управление. Сохраняем только ресурсы оболочки, которые уже использованы.
  const rememberShell = () => registration.then(({active}) => active?.postMessage({
    type: 'remember-shell',
    urls: performance.getEntriesByType('resource').map(entry => entry.name),
  })).catch(error => console.warn('Offline launch is unavailable', error));
  rememberShell();
  window.addEventListener('flutter-first-frame', rememberShell, {once: true});
}
