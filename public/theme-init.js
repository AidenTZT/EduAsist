(function () {
  try {
    var savedTheme =
      localStorage.getItem('eduasist_theme') || localStorage.getItem('educontrol_theme');
    var prefersDark =
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var isDark = savedTheme === 'dark' || (!savedTheme && prefersDark);
    var themeMeta = document.querySelector('meta[name="theme-color"]');
    var iosStatusMeta = document.querySelector(
      'meta[name="apple-mobile-web-app-status-bar-style"]'
    );
    if (isDark) {
      document.documentElement.classList.add('dark');
      document.documentElement.setAttribute('data-theme', 'dark');
      if (themeMeta) themeMeta.setAttribute('content', '#000000');
      if (iosStatusMeta) iosStatusMeta.setAttribute('content', 'black-translucent');
    } else {
      document.documentElement.classList.remove('dark');
      document.documentElement.setAttribute('data-theme', 'light');
      if (themeMeta) themeMeta.setAttribute('content', '#ffffff');
      if (iosStatusMeta) iosStatusMeta.setAttribute('content', 'default');
    }
  } catch (e) {}
})();
