/* ==========================================================================
   PRODUCT IDENTITY — Chuẩn hóa mã hàng (browser wrappers)
   ========================================================================== */
// Không đọc biến toàn cục `state`, không chạm DOM. dedupeProductCatalogCase (gộp mã trên `state` rồi lưu) nằm ở js/utils.js.

const _pcd = typeof ProductCaseDedupe !== "undefined" ? ProductCaseDedupe
  : (typeof require === "function" ? require("./product-case-dedupe.js") : null);

function normalizeProductId(id) {
  return _pcd ? _pcd.normalizeProductId(id) : String(id || "").trim().toUpperCase();
}

function productIdKey(id) {
  return _pcd ? _pcd.productIdKey(id) : String(id || "").trim().toLowerCase();
}

function findProductIndexById(id, products) {
  return _pcd
    ? _pcd.findProductIndexById(id, products)
    : (products || []).findIndex((p) => productIdKey(p.id) === productIdKey(id));
}

function findProductById(id, products) {
  const list = products || [];
  const idx = findProductIndexById(id, list);
  return idx >= 0 ? list[idx] : null;
}

if (typeof window !== "undefined") {
  window.normalizeProductId = normalizeProductId;
  window.productIdKey = productIdKey;
  window.findProductIndexById = findProductIndexById;
  window.findProductById = findProductById;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { normalizeProductId, productIdKey, findProductIndexById, findProductById };
}
