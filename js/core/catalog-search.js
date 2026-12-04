// Tìm vật tư / đối tác theo cách nhân viên gõ: không dấu, có hoặc không khoảng trắng,
// "4.2" hay "4,2", "dn 25" hay "DN25", kèm cả chuỗi "tên (mã)" đã chọn trước đó.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CatalogSearch = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const MIN_TOKEN_SHARE = 0.75;

  function fold(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[đĐ]/g, "d")
      .toLowerCase();
  }

  function squeeze(folded) {
    return folded.replace(/[^a-z0-9]/g, "");
  }

  function parseQuery(query) {
    const words = fold(query)
      .split(/\s+/)
      .map((w) => w.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ""))
      .filter(Boolean);
    return { words, keys: words.map(squeeze).filter(Boolean) };
  }

  function searchCatalog(items, query, toText, limit = 250) {
    const { words, keys } = parseQuery(query);
    if (keys.length === 0 || !Array.isArray(items)) return [];
    const needed = Math.ceil(keys.length * MIN_TOKEN_SHARE);

    const hits = [];
    items.forEach((item, index) => {
      if (!item) return;
      const folded = fold(toText(item));
      const squeezed = squeeze(folded);
      const matched = keys.filter((k) => squeezed.includes(k)).length;
      if (matched < needed) return;
      const verbatim = words.filter((w) => folded.includes(w)).length;
      hits.push({ item, matched, verbatim, index });
    });

    hits.sort((a, b) => b.matched - a.matched || b.verbatim - a.verbatim || a.index - b.index);
    return hits.slice(0, limit).map((h) => h.item);
  }

  return { searchCatalog };
});
