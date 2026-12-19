(function () {
  "use strict";

  window.renderNoteMath = function (element) {
    if (typeof window.renderMathInElement !== "function") return;
    window.renderMathInElement(element, {
      delimiters: [
        { left: "$$", right: "$$", display: true },
        { left: "\\[", right: "\\]", display: true },
        { left: "\\(", right: "\\)", display: false },
        { left: "$", right: "$", display: false }
      ],
      trust: false,
      throwOnError: false,
      maxExpand: 1000,
      maxSize: 20,
      errorColor: "#b04a3a"
    });
  };
})();
