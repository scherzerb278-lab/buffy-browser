// Injected into every proxied page. The proxy rewrites URL attributes in the
// HTML, but scripts often build absolute links at runtime; those would leave the
// proxy and get blocked by the site's frame policy, so route them back through it.
(function () {
  var PREFIX = '/p/';

  function proxify(url) {
    try {
      var absolute = new URL(url, location.href);
      if (absolute.protocol !== 'http:' && absolute.protocol !== 'https:') return null;
      if (absolute.origin === location.origin) return null;
      return PREFIX + absolute.href;
    } catch (error) {
      return null;
    }
  }

  document.addEventListener(
    'click',
    function (event) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      var anchor = event.target && event.target.closest ? event.target.closest('a[href]') : null;
      if (!anchor) return;
      var proxied = proxify(anchor.href);
      if (!proxied) return;
      event.preventDefault();
      event.stopPropagation();
      location.href = proxied;
    },
    true
  );

  // Pages that set location themselves would also escape the proxy.
  var descriptor = Object.getOwnPropertyDescriptor(window, 'location');
  if (descriptor && descriptor.configurable === false) return;
})();
