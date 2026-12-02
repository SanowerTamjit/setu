// Runs in <head> before the page paints so a saved light/dark choice does not flash.
(function () {
  try {
    var saved = localStorage.getItem("setu-theme");
    if (saved === "light" || saved === "dark") {
      document.documentElement.setAttribute("data-theme", saved);
    }
  } catch (e) {
    /* storage blocked: follow the system setting */
  }
})();
