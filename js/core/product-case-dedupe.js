/* ==========================================================================
   PRODUCT CASE DEDUPE — Gộp mã hàng trùng (khác hoa/thường), dùng chung Node + Browser
   ========================================================================== */

(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.ProductCaseDedupe = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function normalizeProductId(id) {
    return String(id || "").trim().toUpperCase();
  }

  function productIdKey(id) {
    return String(id || "").trim().toLowerCase();
  }

  function findProductIndexById(id, products) {
    const key = productIdKey(id);
    if (!key) return -1;
    return (products || []).findIndex((p) => productIdKey(p.id) === key);
  }

  function findProductById(id, products) {
    const idx = findProductIndexById(id, products);
    return idx >= 0 ? products[idx] : null;
  }

  function countVoucherRefsForProductId(productId, vouchers) {
    const key = productIdKey(productId);
    if (!key) return 0;
    let count = 0;
    (vouchers || []).forEach((v) => {
      (v.items || []).forEach((item) => {
        if (productIdKey(item.productId) === key) count++;
      });
    });
    return count;
  }

  function pickCanonicalProduct(group, vouchers) {
    return group.slice().sort((a, b) => {
      const refDiff = countVoucherRefsForProductId(b.id, vouchers) - countVoucherRefsForProductId(a.id, vouchers);
      if (refDiff !== 0) return refDiff;

      const stockDiff = (Number(b.stock) || 0) - (Number(a.stock) || 0);
      if (stockDiff !== 0) return stockDiff;

      const aNorm = normalizeProductId(a.id);
      const bNorm = normalizeProductId(b.id);
      if (aNorm === String(a.id) && bNorm !== String(b.id)) return -1;
      if (bNorm === String(b.id) && aNorm !== String(a.id)) return 1;

      return String(a.id).length - String(b.id).length;
    })[0];
  }

  function mergeProductRecordFields(canonical, others, touchUpdatedAt) {
    let totalStock = Number(canonical.stock) || 0;
    let totalValue = Number(canonical.totalValue);
    if (!Number.isFinite(totalValue)) {
      totalValue = totalStock * (Number(canonical.avgCost) || 0);
    }

    others.forEach((other) => {
      const oStock = Number(other.stock) || 0;
      let oValue = Number(other.totalValue);
      if (!Number.isFinite(oValue)) oValue = oStock * (Number(other.avgCost) || 0);
      totalStock += oStock;
      totalValue += oValue;

      if (!canonical.name && other.name) canonical.name = other.name;
      else if (other.name && String(other.name).length > String(canonical.name || "").length) {
        canonical.name = other.name;
      }
      if (!canonical.unit && other.unit) canonical.unit = other.unit;
      if (!canonical.group && other.group) canonical.group = other.group;
      if (canonical.minStock == null && other.minStock != null) canonical.minStock = other.minStock;
      if (!canonical.salePrice1 && other.salePrice1) canonical.salePrice1 = other.salePrice1;
    });

    canonical.stock = totalStock;
    if (canonical.actualStock == null || others.length > 0) {
      canonical.actualStock = totalStock;
    }
    canonical.avgCost = totalStock > 0 ? Math.round(totalValue / totalStock) : (Number(canonical.avgCost) || 0);
    canonical.totalValue = totalStock * canonical.avgCost;
    canonical.id = normalizeProductId(canonical.id);
    if (typeof touchUpdatedAt === "function") touchUpdatedAt(canonical);
    else canonical._updatedAt = Date.now();
  }

  // Dòng hàng ghi mã không có trong danh mục nhưng chỉ khác hoa/thường với một mã trong danh mục được sửa về đúng mã đó
  // (mã vừa gộp/đổi tên, hoặc dòng từ máy khác còn ghi mã cũ). Dòng có mã đúng từng ký tự giữ nguyên. Trả về số dòng đã sửa.
  // onlyKeys (Set mã productIdKey, tùy chọn): chỉ sửa dòng của các mã này.
  function relinkVoucherProductIds(stateObj, touchUpdatedAt, onlyKeys) {
    const exact = new Set();
    const idByKey = new Map();
    (stateObj.products || []).forEach((p) => {
      if (!p) return;
      exact.add(String(p.id));
      const key = productIdKey(p.id);
      if (key && !idByKey.has(key)) idByKey.set(key, String(p.id));
    });

    let changed = 0;
    (stateObj.vouchers || []).forEach((v) => {
      if (!v || !Array.isArray(v.items)) return;
      let voucherTouched = false;
      v.items.forEach((item) => {
        if (!item || item.productId === undefined || item.productId === null || exact.has(String(item.productId))) return;
        if (onlyKeys && !onlyKeys.has(productIdKey(item.productId))) return;
        const id = idByKey.get(productIdKey(item.productId));
        if (!id) return;
        item.productId = id;
        changed++;
        voucherTouched = true;
      });
      if (voucherTouched) {
        if (typeof touchUpdatedAt === "function") touchUpdatedAt(v);
        else v._updatedAt = Date.now();
      }
    });
    return changed;
  }

  function trackRemovedProductIds(stateObj, removedIds) {
    if (!Array.isArray(removedIds) || removedIds.length === 0) return;
    // Product deletions MUST be typed ("p_<id>") in deletedCloudKeys. Untyped
    // entries in deletedIds are treated as VOUCHER tombstones by the sync engine,
    // so a removed product whose ID matches a voucher number would delete that
    // voucher on every machine.
    if (!Array.isArray(stateObj.deletedCloudKeys)) stateObj.deletedCloudKeys = [];
    const existing = new Set(stateObj.deletedCloudKeys.map((key) => String(key)));
    // Dấu xóa cho một mã còn trong danh mục làm đồng bộ xóa luôn sản phẩm đó.
    const live = new Set((stateObj.products || []).map((p) => p && String(p.id)));
    removedIds.forEach((id) => {
      const s = String(id);
      if (!s || live.has(s)) return;
      const typedKey = "p_" + s;
      if (!existing.has(typedKey)) {
        stateObj.deletedCloudKeys.push(typedKey);
        existing.add(typedKey);
      }
    });
  }

  function dedupeProductCatalogOnState(stateObj, options) {
    const opts = options || {};
    if (!stateObj || !Array.isArray(stateObj.products)) {
      return { ok: false, error: "invalid state" };
    }

    const touchUpdatedAt = opts.touchUpdatedAt || null;
    const products = stateObj.products;
    const beforeCount = products.length;
    const groups = {};

    products.forEach((p) => {
      const key = productIdKey(p.id);
      if (!key) return;
      if (!groups[key]) groups[key] = [];
      groups[key].push(p);
    });

    const objectsToRemove = new Set();
    // Mã cũ không còn trong danh mục (mã bị gộp và mã cũ của mã được đổi tên): dòng cloud của chúng cần dấu xóa,
    // không thì lần kéo sau đưa chúng trở lại.
    const removedIds = [];
    let mergedGroupCount = 0;
    let idNormalizeCount = 0;
    const mergedSamples = [];

    Object.entries(groups).forEach(([key, group]) => {
      if (group.length <= 1) {
        const only = group[0];
        const norm = normalizeProductId(only.id);
        if (String(only.id) !== norm) {
          removedIds.push(String(only.id));
          only.id = norm;
          if (typeof touchUpdatedAt === "function") touchUpdatedAt(only);
          else only._updatedAt = Date.now();
          idNormalizeCount++;
        }
        return;
      }

      mergedGroupCount++;
      const canonical = pickCanonicalProduct(group, stateObj.vouchers);
      const others = group.filter((p) => p !== canonical);
      removedIds.push(String(canonical.id));
      mergeProductRecordFields(canonical, others, touchUpdatedAt);
      others.forEach((p) => {
        objectsToRemove.add(p);
        removedIds.push(String(p.id));
      });
      if (mergedSamples.length < 8) {
        mergedSamples.push({
          key,
          kept: canonical.id,
          removed: others.map((p) => p.id)
        });
      }
    });

    if (objectsToRemove.size > 0) {
      stateObj.products = products.filter((p) => !objectsToRemove.has(p));
    }
    trackRemovedProductIds(stateObj, removedIds);
    const voucherItemUpdates = relinkVoucherProductIds(stateObj, touchUpdatedAt);

    const afterCount = stateObj.products.length;
    const removedCount = beforeCount - afterCount;
    const changed = removedCount > 0 || voucherItemUpdates > 0 || idNormalizeCount > 0;

    if (changed) {
      stateObj._lastModified = Date.now();
    }

    return {
      ok: true,
      changed,
      beforeCount,
      afterCount,
      mergedGroupCount,
      removedCount,
      voucherItemUpdates,
      idNormalizeCount,
      mergedSamples
    };
  }

  function isGarbageProductId(id) {
    const s = String(id || "").trim();
    if (!s) return true;
    if (s.length <= 1) return true;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return true;
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) return true;
    if (/^\d+$/.test(s) && s.length <= 4) return true;
    if (/^(BTL|BHTL|MHTL|PTL|TRH|NK|PX)\d{3,}$/i.test(s)) return true;
    if (/^(PT|PC)\d{3,}$/i.test(s) && s.length > 4) return true;
    return false;
  }

  function cleanGarbageProducts(stateObj, options) {
    const opts = options || {};
    if (!stateObj || !Array.isArray(stateObj.products)) {
      return { ok: false, removed: 0 };
    }

    const referencedIds = new Set();
    (stateObj.vouchers || []).forEach((v) => {
      (v.items || []).forEach((item) => {
        if (item && item.productId) referencedIds.add(productIdKey(item.productId));
      });
    });

    const beforeCount = stateObj.products.length;
    const removedIds = [];

    stateObj.products = stateObj.products.filter((p) => {
      const id = String(p.id || "").trim();
      if (!isGarbageProductId(id)) return true;
      if (referencedIds.has(productIdKey(id))) return true;
      const hasStock = (Number(p.stock) || 0) !== 0;
      const hasValue = (Number(p.totalValue) || 0) !== 0;
      if (hasStock || hasValue) return true;
      removedIds.push(id);
      return false;
    });

    if (removedIds.length > 0) {
      trackRemovedProductIds(stateObj, removedIds);
      stateObj._lastModified = Date.now();
    }

    return {
      ok: true,
      removed: removedIds.length,
      beforeCount,
      afterCount: stateObj.products.length,
      samples: removedIds.slice(0, 20)
    };
  }

  // Mã trên dòng hàng không có trong danh mục (đúng từng ký tự). Mỗi mã một MissingProductRef
  // { id, refs: số dòng, source, candidate }, nhiều dòng trước:
  //   "case"       danh mục có mã chỉ khác hoa/thường; candidate = sản phẩm đó (sửa dòng về mã này).
  //   "tombstoned" mã đã xóa (có dấu xóa p_<mã>); candidate = bản cũ đầu tiên tìm thấy trong sources, hoặc null.
  //   "never"      chưa từng có trong danh mục (vd SP_GENERIC: dòng ghi tay không chọn mã); candidate = null.
  // sources: các danh sách sản phẩm cũ (file sao lưu…), ưu tiên theo thứ tự. Chỉ đọc.
  function findMissingProductRefs(stateObj, sources) {
    const products = (stateObj && stateObj.products) || [];
    const indexOf = (list) => {
      const byId = new Map();
      const byKey = new Map();
      list.forEach((p) => {
        if (!p || p.id === undefined || p.id === null) return;
        if (!byId.has(String(p.id))) byId.set(String(p.id), p);
        if (!byKey.has(productIdKey(p.id))) byKey.set(productIdKey(p.id), p);
      });
      return (id) => byId.get(String(id)) || byKey.get(productIdKey(id)) || null;
    };
    const catalogOf = indexOf(products);
    const sourceOf = indexOf([].concat(...(sources || []).filter(Array.isArray)));
    const exact = new Set(products.map((p) => p && String(p.id)));
    const tombstoned = new Set(((stateObj && stateObj.deletedCloudKeys) || [])
      .map(String).filter((k) => k.startsWith("p_")).map((k) => productIdKey(k.slice(2))));

    const refs = new Map();
    ((stateObj && stateObj.vouchers) || []).forEach((v) => {
      (v && Array.isArray(v.items) ? v.items : []).forEach((item) => {
        if (!item || item.productId === undefined || item.productId === null || item.productId === "") return;
        const id = String(item.productId);
        if (!exact.has(id)) refs.set(id, (refs.get(id) || 0) + 1);
      });
    });

    return Array.from(refs, ([id, count]) => {
      const inCatalog = catalogOf(id);
      if (inCatalog) return { id, refs: count, source: "case", candidate: inCatalog };
      if (tombstoned.has(productIdKey(id))) return { id, refs: count, source: "tombstoned", candidate: sourceOf(id) };
      return { id, refs: count, source: "never", candidate: null };
    }).sort((a, b) => b.refs - a.refs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  return {
    normalizeProductId,
    productIdKey,
    findProductIndexById,
    findProductById,
    dedupeProductCatalogOnState,
    cleanGarbageProducts,
    relinkVoucherProductIds,
    findMissingProductRefs
  };
});
