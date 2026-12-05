/* ==========================================================================
   PARTNER MERGE — Gộp hai mã đối tác trùng công ty về một mã chính
   ========================================================================== */
// Chỉ sửa đối tượng trạng thái truyền vào (st): không đọc biến toàn cục `state`, không chạm DOM. Ghi dấu xóa cloud,
// làm mới bộ đệm, đồng bộ 131/331 và tính lại sổ do lớp bọc mergePartnerRecords (js/modules/partner-audit.js) làm.

function mergePartnerOpeningBalance(st, sourceId, targetId) {
  if (!st.partnerOpeningBalances) st.partnerOpeningBalances = {};
  if (!st.partnerOpeningBalanceTs) st.partnerOpeningBalanceTs = {};

  const src = st.partnerOpeningBalances[sourceId] || { debit: 0, credit: 0 };
  const tgt = st.partnerOpeningBalances[targetId] || { debit: 0, credit: 0 };

  st.partnerOpeningBalances[targetId] = {
    debit: (Number(tgt.debit) || 0) + (Number(src.debit) || 0),
    credit: (Number(tgt.credit) || 0) + (Number(src.credit) || 0)
  };

  const srcTs = Number(st.partnerOpeningBalanceTs[sourceId]) || 0;
  const tgtTs = Number(st.partnerOpeningBalanceTs[targetId]) || 0;
  const mergedAt = Math.max(Date.now(), srcTs + 1, tgtTs + 1);
  st.partnerOpeningBalanceTs[targetId] = mergedAt;

  delete st.partnerOpeningBalances[sourceId];
  // Preserve a deletion version so an older cloud opening cannot reappear.
  st.partnerOpeningBalanceTs[sourceId] = mergedAt;
}

function mergePartnerRecordsInState(st, sourceId, targetId, options) {
  const opts = options || {};
  if (!sourceId || !targetId || String(sourceId) === String(targetId)) {
    return { ok: false, error: "Mã nguồn và mã đích phải khác nhau." };
  }

  const source = (st.partners || []).find((p) => String(p.id) === String(sourceId));
  const target = (st.partners || []).find((p) => String(p.id) === String(targetId));
  if (!source) return { ok: false, error: `Không tìm thấy đối tác nguồn: ${sourceId}` };
  if (!target) return { ok: false, error: `Không tìm thấy đối tác đích: ${targetId}` };

  // Công trình con chỉ được chuyển sang một doanh nghiệp khác (không lồng công trình, không treo vào khách lẻ).
  const hasChildren = (st.partners || []).some(p => String(p.parentId || "") === String(sourceId) && String(p.id) !== String(targetId));
  if (hasChildren && target.type !== "enterprise") {
    return { ok: false, error: `"${sourceId}" còn công trình con: chỉ gộp được vào một Doanh nghiệp.` };
  }
  // Số dư đầu kỳ của NCC nằm bên 331, của khách nằm bên 131: cộng thẳng sẽ sai tài khoản.
  const srcOpening = (st.partnerOpeningBalances || {})[sourceId] || {};
  const srcHasOpening = (Number(srcOpening.debit) || 0) !== 0 || (Number(srcOpening.credit) || 0) !== 0;
  if (srcHasOpening && (source.type === "supplier") !== (target.type === "supplier")) {
    return { ok: false, error: "Hai mã khác phía 131/331 (khách và NCC) và mã nguồn còn số dư đầu kỳ: hãy xử lý số dư trước khi gộp." };
  }

  let voucherCount = 0;
  (st.vouchers || []).forEach((v) => {
    if (!v) return;
    // Khớp cả mã có khoảng trắng thừa (nhập Excel) — giống bộ phân giải mã của sổ công nợ
    if (String(v.partnerId == null ? "" : v.partnerId).trim() === String(sourceId).trim()) {
      v.partnerId = targetId;
      if (!opts.keepPartnerNameOnVoucher) {
        v.partnerName = target.name;
      }
      if (typeof touchEntityUpdatedAt === "function") touchEntityUpdatedAt(v);
      else v._updatedAt = Date.now();
      voucherCount++;
    }
  });

  mergePartnerOpeningBalance(st, sourceId, targetId);

  st.partners = (st.partners || []).filter((p) => String(p.id) !== String(sourceId));
  st.partners.forEach(p => {
    if (String(p.parentId) !== String(sourceId)) return;
    p.parentId = String(p.id) === String(targetId)
      ? (String(source.parentId || '') === String(targetId) ? '' : (source.parentId || ''))
      : targetId;
    p._updatedAt = Date.now();
  });

  return {
    ok: true,
    sourceId,
    targetId,
    voucherCount,
    message: `Đã gộp ${sourceId} → ${targetId} (${voucherCount} chứng từ).`
  };
}

if (typeof module !== "undefined" && module.exports) module.exports = { mergePartnerOpeningBalance, mergePartnerRecordsInState };
