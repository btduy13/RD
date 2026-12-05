// Tính toán kho (thẻ kho, giá trị tồn đầu kỳ, điều chỉnh tồn) trên đối tượng trạng thái truyền vào:
// không đọc biến toàn cục `state`, không chạm DOM.
// Nạp trước: utils-core.js (naturalCompare) và accounting-engine.js (createProductResolver), tra lúc gọi buildStockLedger.
// Tồn kho / giá vốn bình quân / định giá tại ngày nằm ở accounting-engine.js và accounting-recalc.js.
// productOf (createProductResolver): the line belongs to the product it resolves to, as in recalculateAccounting.
function getInventoryVoucherProductMovement(voucher, productId, productOf) {
  if (!voucher || !Array.isArray(voucher.items)) return null;

  const matchingItems = voucher.items.filter(item =>
    item && String(productOf ? (productOf(item.productId) || {}).id : item.productId) === String(productId)
  );
  if (matchingItems.length === 0) return null;

  let inQty = 0;
  let outQty = 0;
  let weightedCost = 0;
  let weightedQty = 0;

  matchingItems.forEach(item => {
    const qty = Number(item.qty) || 0;
    if (qty <= 0) return;

    let direction = "";
    if (voucher.type === "purchase" || voucher.type === "sales_return") direction = "in";
    else if (voucher.type === "sales" || voucher.type === "purchase_return") direction = "out";
    else if (voucher.type === "inventory_adjust") direction = item.adjustDir === "in" ? "in" : "out";

    if (direction === "in") inQty += qty;
    if (direction === "out") outQty += qty;

    const unitCost = Number(
      (direction === "out" ? item.cogsUnit : item.price) ?? item.price ?? item.cogsUnit ?? 0
    ) || 0;
    weightedCost += unitCost * qty;
    weightedQty += qty;
  });

  if (inQty === 0 && outQty === 0) return null;
  return {
    inQty,
    outQty,
    netQty: inQty - outQty,
    unitCost: weightedQty > 0 ? weightedCost / weightedQty : 0,
    items: matchingItems
  };
}

function generateUniqueInventoryVoucherIdIn(st, prefix, timestamp = Date.now()) {
  const baseId = `${prefix}${timestamp}`;
  const existingIds = new Set((st.vouchers || []).map(v => String(v && v.id || "").toLowerCase()));
  let candidate = baseId;
  let suffix = 1;
  while (existingIds.has(candidate.toLowerCase())) {
    candidate = `${baseId}-${suffix}`;
    suffix++;
  }
  return candidate;
}

function getInventoryOpeningDateLabel() {
  // Opening balances in the current schema are explicitly anchored at 01/01/2026.
  return "01/01/2026";
}

// Thẻ kho của một sản phẩm: tồn đầu kỳ, các chứng từ phát sinh theo ngày (đã lọc từ/đến ngày)
// và tồn lũy kế sau từng chứng từ. Dùng chung cho màn hình thẻ kho và xuất Excel.
function buildStockLedger(st, prodId, fromDate, toDate) {
  const prod = st.products.find(p => String(p.id) === String(prodId));
  if (!prod) return null;

  const initStock = prod.initialStock || 0;
  const initCost = prod.initialCost || 0;
  const productOf = createProductResolver(st.products);

  // Lọc chứng từ phát sinh chứa sản phẩm này
  let filteredVouchers = st.vouchers.filter(v => {
    if (v.type !== "purchase" && v.type !== "sales" && v.type !== "purchase_return" && v.type !== "sales_return" && v.type !== "inventory_adjust") return false;
    if (!getInventoryVoucherProductMovement(v, prodId, productOf)) return false;
    if (fromDate && v.date < fromDate) return false;
    if (toDate && v.date > toDate) return false;
    return true;
  });

  // Sắp xếp chứng từ tăng dần theo ngày
  filteredVouchers.sort((a, b) => a.date.localeCompare(b.date) || naturalCompare(a.id, b.id));

  let runningStock = initStock;
  let totalImport = 0, totalExport = 0;
  const rows = [];

  filteredVouchers.forEach(v => {
    const movement = getInventoryVoucherProductMovement(v, prodId, productOf);
    if (!movement) return;
    const item = {
      qty: movement.inQty > 0 ? movement.inQty : movement.outQty,
      price: movement.unitCost,
      cogsUnit: movement.unitCost,
      adjustDir: movement.inQty > 0 ? "in" : "out"
    };

    let direction = "out";
    if (v.type === "purchase" || v.type === "sales_return") direction = "in";
    else if (v.type === "inventory_adjust") direction = movement.inQty > 0 ? "in" : "out";

    if (direction === "in") {
      runningStock += movement.inQty;
      totalImport += item.qty;
    } else {
      runningStock -= movement.outQty;
      totalExport += item.qty;
    }
    rows.push({ voucher: v, movement, item, direction, runningStock });
  });

  return { product: prod, initStock, initCost, rows, totalImport, totalExport, closingStock: runningStock };
}

// Tổng giá trị tồn đầu kỳ của mọi sản phẩm (số dư đầu kỳ TK 156).
function sumProductOpeningValue(st) {
  let newInvOpBal = 0;
  st.products.forEach(p => {
    newInvOpBal += (p.initialStock || 0) * (p.initialCost || 0);
  });
  return newInvOpBal;
}

// Kiểm kê: chênh lệch giữa tồn hiện tại và tồn thực tế nhập vào, kèm giá trị theo giá vốn bình quân.
function computeStockAdjustment(p, newQty) {
  const currentStock = Number((p.stock || 0).toFixed(3));
  const targetQty = Number(newQty.toFixed(3));
  const delta = Number((targetQty - currentStock).toFixed(3));

  const avgCost = p.avgCost || p.initialCost || 0;
  const absQty = Math.abs(delta);
  const amount = Math.round(absQty * avgCost);
  const adjustDir = delta > 0 ? "in" : "out";
  return { currentStock, targetQty, delta, avgCost, absQty, amount, adjustDir };
}

const INVENTORY_CORE_API = {
  getInventoryVoucherProductMovement, generateUniqueInventoryVoucherIdIn, getInventoryOpeningDateLabel,
  buildStockLedger, sumProductOpeningValue, computeStockAdjustment
};
if (typeof window !== "undefined") {
  window.getInventoryVoucherProductMovement = getInventoryVoucherProductMovement;
}
if (typeof module !== "undefined" && module.exports) module.exports = INVENTORY_CORE_API;
