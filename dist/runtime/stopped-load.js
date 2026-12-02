export const STOPPED_LOAD_HELPERS = String.raw`  function watchStoppedLoad(enabled, isVisible, onStoppedVisible) {
    var domContentLoaded = false;
    var stopped = false;
    var leaving = false;

    function onDomContentLoaded() {
      domContentLoaded = true;
    }

    function onReadyStateChange() {
      if (!domContentLoaded && !leaving && String(doc.readyState) === 'complete') {
        stopped = true;
      }
    }

    function onVisibility() {
      if (stopped && !leaving && isVisible()) {
        onStoppedVisible();
      }
    }

    function onLeave() {
      leaving = true;
    }

    function onPageShow(event) {
      if (event && event.persisted) {
        leaving = false;
        onVisibility();
      }
    }

    try {
      doc.addEventListener('DOMContentLoaded', onDomContentLoaded);
      if (enabled) {
        doc.addEventListener('readystatechange', onReadyStateChange);
        doc.addEventListener('visibilitychange', onVisibility);
        win.addEventListener('beforeunload', onLeave);
        win.addEventListener('pagehide', onLeave);
        win.addEventListener('pageshow', onPageShow);
      }
    } catch (e) {}

    return {
      domContentLoaded: function () {
        return domContentLoaded;
      },
      unwatch: function () {
        try {
          doc.removeEventListener('readystatechange', onReadyStateChange);
          doc.removeEventListener('visibilitychange', onVisibility);
          win.removeEventListener('beforeunload', onLeave);
          win.removeEventListener('pagehide', onLeave);
          win.removeEventListener('pageshow', onPageShow);
        } catch (e) {}
      }
    };
  }
`;
