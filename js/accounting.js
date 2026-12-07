
function recalculateAccounting(shouldSave = true) {
  recalculateAccountingState(state);

  // Cập nhật lại cache sản phẩm & đối tác
  if (typeof cacheProductOptions === "function") {
    cacheProductOptions();
  }
  if (typeof updateExcelHubUI === "function") {
    updateExcelHubUI();
  }

  // Lưu lại và vẽ giao diện
  if (shouldSave) {
    saveState();
  }
  refreshUI();
}

// Call only after an explicit edit/import of partner opening balances.
function syncPartnerOpeningAccounts() {
  applyPartnerOpeningTotals(state);
}

// Chặn ghi chứng từ xuất làm tồn kho âm (B2); trả về true nếu đã chặn.
function blockNegativeStockIssue(voucher) {
  const ids = findNegativeStockProducts(state, voucher);
  if (!ids.length) return false;
  const names = ids.map(id => (state.products.find(p => String(p.id) === id) || {}).name || id).join(", ");
  showToast(`Không đủ tồn kho tại ngày ${voucher.date}: ${names}. Bổ sung phiếu nhập trước hoặc giảm số lượng xuất (Cài đặt cho phép tắt kiểm tra này).`, "danger");
  return true;
}

// Chặn thao tác chạm kỳ đã khóa sổ (next: bản mới khi thêm/sửa; prev: bản cũ hoặc mảng chứng từ khi sửa/xóa).
// Trả về true nếu đã chặn.
function blockLockedPeriodEdit(next, prev) {
  const hit = [next].concat(prev).find(v => isVoucherInLockedPeriod(state, v));
  if (!hit) return false;
  showToast(`Sổ kế toán đã khóa đến ngày ${formatDateDisplay(state.lockedThrough)}: không được thêm, sửa hoặc xóa chứng từ ngày ${formatDateDisplay(hit.date)} (Luật Kế toán Điều 26). Quản trị viên mở khóa trong Thiết lập.`, "danger");
  return true;
}

// Số dư đầu kỳ đứng trước mọi kỳ: khi đã khóa sổ, sửa nó làm đổi số liệu kỳ đã khóa.
// Không phải quản trị viên thì chặn; quản trị viên phải xác nhận. Trả về true nếu được sửa.
async function confirmOpeningBalanceEdit() {
  if (!state.lockedThrough) return true;
  if (!window.currentUser || window.currentUser.role !== "admin") {
    showToast(`Sổ kế toán đã khóa đến ngày ${formatDateDisplay(state.lockedThrough)}: chỉ quản trị viên được sửa số dư đầu kỳ.`, "danger");
    return false;
  }
  return !!(await showConfirmModal({
    title: "Sửa số dư đầu kỳ khi đã khóa sổ",
    message: `Sổ đã khóa đến ngày ${formatDateDisplay(state.lockedThrough)}. Sửa số dư đầu kỳ sẽ làm thay đổi số liệu các kỳ đã khóa. Vẫn sửa?`,
    confirmText: "Vẫn sửa", cancelText: "Hủy bỏ", type: "warning"
  }));
}

// Xóa chứng từ khỏi sổ cái
async function deleteVoucher(id) {
  if (window.assertCanWriteRole?.() === false) return;
  if (blockLockedPeriodEdit(null, state.vouchers.find(v => v.id === id))) return;
  const ok = await showConfirmModal({
    title: "Xác nhận xóa chứng từ",
    message: `Bạn có chắc chắn muốn xóa và hủy ghi sổ chứng từ "${id}"? Việc này sẽ tính toán lại toàn bộ giá trị tồn kho và công nợ.`,
    confirmText: "Xóa chứng từ",
    cancelText: "Hủy bỏ",
    type: "danger"
  });
  if (!ok) return;

  const removed = state.vouchers.filter(v => v.id === id);
  const unlinked = [];
  let deletionToken;
  let localSaved = false;
    try {
      deletionToken = trackDeletedIds([id], 'voucher');
      state.vouchers = state.vouchers.filter(v => v.id !== id);

      // Nếu có các khoản tất toán gắn liền với nó, xóa liên kết hoặc cảnh báo
      // Để an toàn, xóa các khoản tham chiếu
      state.vouchers.forEach(v => {
        if (v.escrowRefId === id) {
          unlinked.push(v);
          v.escrowRefId = null;
        }
      });

      // Reset any active editing voucher IDs if they match the deleted voucher
      if (typeof window.resetEditingSalesId === "function") {
        try {
          window.resetEditingSalesId();
        } catch (e) {
          console.error("Lỗi resetEditingSalesId khi xóa:", e);
        }
      }
      if (typeof window.resetEditingPurchaseIds === "function") {
        try {
          window.resetEditingPurchaseIds();
        } catch (e) {
          console.error("Lỗi resetEditingPurchaseIds khi xóa:", e);
        }
      }
      if (typeof window.resetEditingQuotationId === "function") {
        try {
          window.resetEditingQuotationId();
        } catch (e) {
          console.error("Lỗi resetEditingQuotationId khi xóa:", e);
        }
      }

      recalculateAccounting(false);
      const cloudCommitted = await saveStateAndSyncVoucher();
      localSaved = true;
      showToast(
        cloudCommitted ? `Đã xóa và đồng bộ chứng từ ${id} sang các máy trạm!` : `Đã xóa chứng từ ${id} trên máy này và đang chờ đồng bộ.`,
        cloudCommitted ? "success" : "warning"
      );
      refreshUI();
    } catch (err) {
      if (!localSaved) {
        const active = new Set(state.vouchers.map(v => v.id));
        state.vouchers.push(...removed.filter(v => !active.has(v.id)));
        unlinked.forEach(v => { if (state.vouchers.includes(v) && v.escrowRefId === null) v.escrowRefId = id; });
        if (typeof rollbackTrackedDeletedIds === "function") rollbackTrackedDeletedIds(deletionToken);
        recalculateAccounting(false);
      }
      console.error("Lỗi nghiêm trọng trong quá trình xóa chứng từ:", err);
      showToast(`Không thể hoàn tất thao tác xóa: ${err.message}`, "danger");
    }
}

// 13. CÁC HÀM TIỆN ÍCH DỮ LIỆU & QUỸ (UTILITIES)

function getAccountBalance(acctCode, toDate = "") {
  return computeAccountBalance(state, acctCode, toDate);
}
window.deleteVoucher = deleteVoucher;
