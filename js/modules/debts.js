let filteredDebtsList = [];
let currentDebtsViewTab = 'overview'; // 'overview' | 'project' (khách cá nhân) | 'company' | 'partner'
let filteredDebtsGroupedList = [];
let debtsGroupedPage = 1;
let activePartnerNameForGroupedLedger = "";
let filteredIndividualList = [];
let debtsIndividualPage = 1;
let filteredCompanyGroupedList = [];
let debtsCompanyPage = 1;
let _companyGroupCache = []; // Cache for company tab onclick handlers (index → {name, childIds})

const UNMATCHED_PARTNER_ID = "__UNMATCHED__";
let pinnedUnmatchedDebt = null;
let activeLedgerMatchingIds = new Set();
let activeLedgerExplicitGroupIds = null;

// Các đối tác của sổ chi tiết đang mở. Xuất Excel và thông báo nợ dùng đúng tập này,
// không tự dựng lại theo tên (dễ lệch với nhóm đang hiển thị).
function getActiveLedgerPartners() {
  const ids = activeLedgerMatchingIds instanceof Set ? activeLedgerMatchingIds : new Set();
  return (state.partners || []).filter(item => ids.has(item.id));
}

// Người nhận thông báo / tiêu đề file theo đúng sổ đang hiển thị: một mã → chính mã đó;
// nhiều mã → doanh nghiệp mẹ nếu có. Trước đây luôn là mã mở sổ ban đầu, nên sau khi
// chọn công trình khác trong sổ, thông báo gửi tên công trình cũ với số tiền mới.
function pickLedgerAddressee(matchingPartners, fallback) {
  if (!Array.isArray(matchingPartners) || matchingPartners.length === 0) return fallback;
  if (matchingPartners.length === 1) return matchingPartners[0];
  return matchingPartners.find(item => item.type === "enterprise") || fallback;
}

function isUnmatchedDebt(d) {
    return d && d.id === UNMATCHED_PARTNER_ID;
}

function unmatchedPartnerLabel(id) {
    return id || "(Thiếu mã đối tác)";
}

function isPartnerAuditVoucher(v) {
    return Boolean(v.partnerId) || ["sales", "purchase", "receipt", "payment", "sales_return", "purchase_return"].includes(v.type);
}

function createEmptyDebtCounters() {
    // paymentDebit331: phần Nợ 331 đến từ PHIẾU CHI (đã nằm trong debit331) — dùng để đọc
    // phiếu chi cho khách là Nợ 131 (xem computeDebtSides).
    return { debit131: 0, credit131: 0, debit331: 0, credit331: 0, paymentDebit331: 0 };
}

function getDebtOpeningBasis(partnerType, op) {
    op = op || { debit: 0, credit: 0 };
    if (partnerType === "supplier") {
        return { debit131: 0, credit131: 0, debit331: op.debit || 0, credit331: op.credit || 0 };
    }
    return { debit131: op.debit || 0, credit131: op.credit || 0, debit331: 0, credit331: 0 };
}

function accumulateDebtEntryLines(e, counters, voucherType) {
    const amount = Number(e.amount) || 0;
    if (e.debit && e.debit.startsWith("131")) counters.debit131 += amount;
    if (e.credit && e.credit.startsWith("131")) counters.credit131 += amount;
    if (e.credit && e.credit.startsWith("331")) counters.credit331 += amount;
    if (e.debit && e.debit.startsWith("331")) {
        counters.debit331 += amount;
        if (voucherType === "payment") counters.paymentDebit331 = (counters.paymentDebit331 || 0) + amount;
    }
}

// Đối tác có phát sinh 331 THẬT (không tính Nợ 331 của phiếu chi): Có 331 (mua hàng) hoặc
// Nợ 331 từ chứng từ khác phiếu chi, hoặc số dư đầu kỳ phía 331.
function hasGenuine331Activity(basis, priorCounters, periodCounters) {
    const nonPayment331Debit = c => (c.debit331 || 0) - (c.paymentDebit331 || 0);
    return basis.debit331 + basis.credit331 +
        priorCounters.credit331 + periodCounters.credit331 +
        nonPayment331Debit(priorCounters) + nonPayment331Debit(periodCounters) > 0;
}

// Quy tắc 131 + 331 — TÀI LIỆU THIẾT KẾ (Task 5, theo TT133/TT200):
// Chi tiền cho KHÁCH HÀNG (trả lại tiền thừa, hoàn tiền) là Nợ 131 / Có 111(112): làm số dư
// của khách dịch về phía Dư Nợ (hết trả thừa / tăng phải thu), KHÔNG "giảm phải thu".
//   • Phiếu chi cũ của app ghi Nợ 331 cả khi chi cho khách. Với đối tác vai trò KHÁCH
//     (không khai báo supplier/both và KHÔNG có phát sinh 331 thật — xem hasGenuine331Activity),
//     Nợ 331 của phiếu chi được ĐỌC là Nợ 131 (chỉ khi tính toán, không sửa dữ liệu lưu).
//     Các phiếu chi này không tự biến khách thành NCC hay đối tác hai chiều.
//   • Vai trò "supplier" (khai báo supplier, HOẶC chỉ có phát sinh 331 thật mà không có 131)
//     và đối tác hai chiều có 331 thật: Nợ 331 của phiếu chi giữ là 331 (trả NCC).
//   • Số dư dùng T-account hợp nhất cho mọi vai trò: phải thu ròng = net131 − net331
//     (net131 = Nợ − Có, net331 = Có − Nợ). NCC trả thừa ⇒ net331 âm ⇒ Dư Nợ = phải thu lại.
//   • Nếu CẢ net131 > 0 VÀ net331 > 0 (đối tác 2 vai thực sự): hiện cả hai bên,
//     KHÔNG cấn trừ chéo (đúng nguyên tắc không bù trừ 131/331).
// Cột "Phát sinh Nợ/Có" thô theo T-account: PS Nợ = Nợ131 + Nợ331, PS Có = Có131 + Có331,
// nên Đầu kỳ + Nợ − Có = Cuối kỳ (khi không tách hai bên).
function computeDebtSides(initialOpening, priorCountersRaw, periodCountersRaw, partnerType) {
    const basis = getDebtOpeningBasis(partnerType, initialOpening);

    // Phiếu chi Nợ 331 cho khách ⇒ đọc là Nợ 131 (bản sao, không sửa bộ đếm gốc)
    const readPayments331As131 = partnerType !== "supplier" && partnerType !== "both" &&
        !hasGenuine331Activity(basis, priorCountersRaw, periodCountersRaw);
    const asCustomerPayments = c => {
        const moved = readPayments331As131 ? (c.paymentDebit331 || 0) : 0;
        return { ...c, debit131: c.debit131 + moved, debit331: c.debit331 - moved, moved };
    };
    const priorCounters = asCustomerPayments(priorCountersRaw);
    const periodCounters = asCustomerPayments(periodCountersRaw);

    const open131Debit = basis.debit131 + priorCounters.debit131;
    const open131Credit = basis.credit131 + priorCounters.credit131;
    const open331Debit = basis.debit331 + priorCounters.debit331;
    const open331Credit = basis.credit331 + priorCounters.credit331;

    const netOpen131 = open131Debit - open131Credit;
    const net331Open = open331Credit - open331Debit;

    const activity131 = open131Debit + open131Credit + periodCounters.debit131 + periodCounters.credit131;
    const activity331 = open331Debit + open331Credit + periodCounters.debit331 + periodCounters.credit331;

    const roleSupplier = partnerType === "supplier" || (activity331 > 0 && activity131 === 0);

    const resolveSides = (net131, net331) => {
        if (net131 > 0 && net331 > 0) {
            return { debit: net131, credit: net331 };
        }
        const combined = net131 - net331;
        return combined >= 0 ? { debit: combined, credit: 0 } : { debit: 0, credit: -combined };
    };

    const openSides = resolveSides(netOpen131, net331Open);

    const netClose131 = netOpen131 + periodCounters.debit131 - periodCounters.credit131;
    const net331Close = net331Open + periodCounters.credit331 - periodCounters.debit331;
    const closeSides = resolveSides(netClose131, net331Close);

    const debitTrans = periodCounters.debit131 + periodCounters.debit331;
    const creditTrans = periodCounters.credit131 + periodCounters.credit331;

    // Đối chiếu Sổ cái TK 131: CHỈ dòng 131 thật (không gồm phiếu chi Nợ 331 đọc là 131)
    const net131Open = netOpen131 - priorCounters.moved;
    const net131Close = netClose131 - priorCounters.moved - periodCounters.moved;

    // Phân bổ số dư cuối kỳ cho các thẻ KPI theo VAI TRÒ thực tế, không theo loại khai báo:
    // phía 131 → Phải thu / Khách trả thừa; phía 331 → Phải trả NCC / NCC trả thừa.
    // Tổng các phần luôn bằng số dư của dòng: phần Nợ = closingDebit, phần Có = closingCredit.
    const kpi = { receivable: 0, overpaid: 0, payable: 0, supplierReceivable: 0 };
    if (netClose131 < 0 && net331Close < 0) {
        // Khách trả thừa và NCC trả thừa cùng lúc: dòng đã cấn trừ hai bên (resolveSides),
        // phần còn lại thuộc phía của vai trò chính.
        const combined = netClose131 - net331Close;
        if (combined >= 0) kpi[roleSupplier ? "supplierReceivable" : "receivable"] = combined;
        else kpi[roleSupplier ? "payable" : "overpaid"] = -combined;
    } else {
        kpi.receivable = Math.max(netClose131, 0);
        kpi.overpaid = Math.max(-netClose131, 0);
        kpi.payable = Math.max(net331Close, 0);
        kpi.supplierReceivable = Math.max(-net331Close, 0);
    }

    return {
        kpiReceivable: kpi.receivable,
        kpiOverpaid: kpi.overpaid,
        kpiPayable: kpi.payable,
        kpiSupplierReceivable: kpi.supplierReceivable,
        openingDebit: openSides.debit,
        openingCredit: openSides.credit,
        debitTrans,
        creditTrans,
        closingDebit: closeSides.debit,
        closingCredit: closeSides.credit,
        has131: activity131 > 0,
        has331: activity331 > 0,
        supplierReceivable: roleSupplier ? Math.max(-net331Close, 0) : 0,
        roleSupplier,
        // Chỉ phục vụ đối chiếu Sổ cái TK 131 (Task 4): số dư ròng CHỈ từ dòng 131 thật (Nợ − Có),
        // và tổng phiếu chi Nợ 331 cho khách đã đọc là Nợ 131 (cầu nối Sổ cái → KPI, Task 5).
        net131Open,
        net131Close,
        net331Close,
        customerPayment331As131: priorCounters.moved + periodCounters.moved
    };
}

function inferPartnerDebtRole(partnerType, has131, has331) {
    if (partnerType === "both" || (has131 && has331)) return "both";
    if (partnerType === "supplier" && !has131) return "supplier";
    if (has331 && !has131) return "supplier";
    return "customer";
}

/**
 * Bút toán 131/331 của chứng từ.
 * - Có entries (không rỗng): CHỈ trả các dòng chạm 131/331 thật (có thể rỗng) — giống Sổ cái,
 *   không bao giờ suy diễn thêm (vd. phiếu thu Có 341 vay, phiếu chi Nợ 334 lương không phải công nợ).
 * - Không có entries / entries rỗng (dữ liệu cũ, nhập Excel chưa recalc): suy từ loại chứng từ + paymentMethod.
 */
function getVoucherDebtEntries(v) {
    if (!v) return [];

    const raw = v.entries;
    if (Array.isArray(raw) && raw.length > 0) {
        return raw.filter(e => e &&
            ((e.debit && (e.debit.startsWith("131") || e.debit.startsWith("331"))) ||
            (e.credit && (e.credit.startsWith("131") || e.credit.startsWith("331"))))
        );
    }

    if (typeof ensureRemainingDebt === "function") ensureRemainingDebt(v);
    // Đây là bút toán gốc, không phải số dư còn lại sau FIFO/thu tiền. Dùng
    // remainingDebt trước totalAmount sẽ trừ tiền thu lần thứ hai.
    const amt = Number(v.totalAmount ?? v.amount ?? v.remainingDebt ?? 0);
    const pm = String(v.paymentMethod || "");

    switch (v.type) {
        case "sales":
            if (pm === "131" || pm.startsWith("131")) {
                return [{ debit: "131", credit: "511", amount: amt }];
            }
            break;
        case "purchase":
            if (pm === "331" || pm.startsWith("331")) {
                return [{ debit: "156", credit: "331", amount: amt }];
            }
            break;
        case "receipt":
            {
                const receiptAmt = Number(v.amount ?? amt);
                if (receiptAmt > 0) {
                    return [{ debit: pm || "111", credit: "131", amount: receiptAmt }];
                }
                break;
            }
        case "payment":
            {
                const paymentAmt = Number(v.amount ?? amt);
                if (paymentAmt > 0) {
                    return [{ debit: "331", credit: pm || "111", amount: paymentAmt }];
                }
                break;
            }
        case "sales_return":
            {
                if (amt > 0) {
                    const creditAcc = pm && pm !== "131" ? pm : "131";
                    return [{ debit: typeof salesReturnAccount === "function" ? salesReturnAccount(state.accountingStandard) : "511", credit: creditAcc, amount: amt }];
                }
                break;
            }
        case "purchase_return":
            {
                if (amt > 0) {
                    const debitAcc = pm && pm !== "331" ? pm : "331";
                    return [{ debit: debitAcc, credit: "156", amount: amt }];
                }
                break;
            }
        default:
            break;
    }
    return [];
}

function extractLedgerAmountsFromVoucher(v, debtRole) {
    let debitAmount = 0;
    let creditAmount = 0;
    const offsetAccountSet = new Set();

    getVoucherDebtEntries(v).forEach(e => {
        const touches131 = (e.debit && e.debit.startsWith("131")) || (e.credit && e.credit.startsWith("131"));
        const touches331 = (e.debit && e.debit.startsWith("331")) || (e.credit && e.credit.startsWith("331"));
        if (!touches131 && !touches331) return;

        const amount = Number(e.amount) || 0; // giống accumulateDebtEntryLines: không ra NaN
        // T-account hợp nhất cho mọi vai trò (debtRole chỉ còn quyết định chiều số dư ở người gọi):
        // Nợ 131/331 là phát sinh Nợ, Có 131/331 là phát sinh Có — giống computeDebtSides().
        // Phiếu chi Nợ 331 cho khách vì vậy làm TĂNG phải thu, như Nợ 131 (Task 5).
        if (e.debit && (e.debit.startsWith("131") || e.debit.startsWith("331"))) debitAmount += amount;
        if (e.credit && (e.credit.startsWith("131") || e.credit.startsWith("331"))) creditAmount += amount;
        if (e.debit && (e.credit || "").length > 0) offsetAccountSet.add(e.credit);
        if (e.credit && (e.debit || "").length > 0) offsetAccountSet.add(e.debit);
    });

    return { debitAmount, creditAmount, offsetAccount: Array.from(offsetAccountSet).join(", ") };
}

function computePriorDebtCountersForPartner(partnerId, partnerType, fromDate) {
    const prior = createEmptyDebtCounters();
    if (!fromDate) return prior;

    const resolvePid = createVoucherPartnerResolver(state.partners);
    state.vouchers.forEach(v => {
        if (resolvePid(v) !== partnerId) return;
        // Cùng điều kiện "trước kỳ" với calculatePartnerDebts: chứng từ thiếu ngày thuộc kỳ,
        // không bị tính cả vào đầu kỳ lẫn trong kỳ.
        if (!(v.date < fromDate)) return;
        getVoucherDebtEntries(v).forEach(e => accumulateDebtEntryLines(e, prior, v.type));
    });
    return prior;
}

/**
 * Nguồn dữ liệu duy nhất cho sổ chi tiết, thông báo công nợ và các file xuất.
 * Mọi nơi dùng cùng quy tắc 131/331 với calculatePartnerDebts().
 */
function calculatePartnerDebtLedger(matchingPartners, fromDate = "", toDate = "", debtRole = "customer") {
    const partners = Array.isArray(matchingPartners) ? matchingPartners.filter(Boolean) : [];
    const matchingIds = new Set(partners.map(item => item.id));
    let has131 = false;
    let has331 = false;
    let hasPayment331 = false;
    partners.forEach(item => {
        const op = state.partnerOpeningBalances[item.id] || { debit: 0, credit: 0 };
        if (Number(op.debit || 0) !== 0 || Number(op.credit || 0) !== 0) {
            if (item.type === "supplier") has331 = true;
            else has131 = true;
        }
    });
    const resolvePid = createVoucherPartnerResolver(state.partners);
    state.vouchers.forEach(v => {
        if (!matchingIds.has(resolvePid(v))) return;
        if (toDate && v.date > toDate) return;
        getVoucherDebtEntries(v).forEach(e => {
            if ((e.debit && e.debit.startsWith("131")) || (e.credit && e.credit.startsWith("131"))) has131 = true;
            if (e.credit && e.credit.startsWith("331")) has331 = true;
            // Nợ 331 của phiếu chi cho khách được đọc là Nợ 131 (Task 5) — không tự làm thành NCC
            if (e.debit && e.debit.startsWith("331")) {
                if (v.type === "payment") hasPayment331 = true;
                else has331 = true;
            }
        });
    });
    if (hasPayment331 && (has331 || partners.some(item => item.type === "supplier" || item.type === "both"))) has331 = true;
    const role = debtRole === "supplier" || (has331 && !has131) ? "supplier" : "customer";

    let totalOpeningDebit = 0;
    let totalOpeningCredit = 0;
    const priorByPartner = new Map();
    partners.forEach(item => {
        const op = state.partnerOpeningBalances[item.id] || { debit: 0, credit: 0 };
        const prior = computePriorDebtCountersForPartner(item.id, item.type, fromDate);
        priorByPartner.set(item.id, prior);
        const sides = computeDebtSides(op, prior, createEmptyDebtCounters(), item.type);
        totalOpeningDebit += sides.openingDebit;
        totalOpeningCredit += sides.openingCredit;
    });
    const periodByPartner = new Map(partners.map(item => [item.id, createEmptyDebtCounters()]));

    const openingVal = role === "supplier"
        ? totalOpeningCredit - totalOpeningDebit
        : totalOpeningDebit - totalOpeningCredit;
    let debitSum = 0;
    let creditSum = 0;
    const ledgerEntries = [];

    state.vouchers.forEach(v => {
        if (!matchingIds.has(resolvePid(v))) return;
        if (fromDate && v.date < fromDate) return;
        if (toDate && v.date > toDate) return;

        const periodCounters = periodByPartner.get(resolvePid(v));
        if (periodCounters) getVoucherDebtEntries(v).forEach(e => accumulateDebtEntryLines(e, periodCounters, v.type));
        const extracted = extractLedgerAmountsFromVoucher(v, role);
        if (extracted.debitAmount <= 0 && extracted.creditAmount <= 0) return;
        ledgerEntries.push({
            date: v.date,
            id: v.id,
            partnerId: resolvePid(v),
            desc: v.description,
            offsetAccount: extracted.offsetAccount,
            debit: extracted.debitAmount,
            credit: extracted.creditAmount
        });
        debitSum += extracted.debitAmount;
        creditSum += extracted.creditAmount;
    });

    ledgerEntries.sort((a, b) => (a.date || "").localeCompare(b.date || "") || (a.id || "").localeCompare(b.id || ""));
    const closingVal = role === "supplier"
        ? openingVal + creditSum - debitSum
        : openingVal + debitSum - creditSum;

    // Số dư cuối kỳ theo phía, cùng quy tắc với danh sách: các mã cấn trừ trong cùng 131 hoặc
    // cùng 331; nếu còn cả phải thu 131 lẫn phải trả 331 thì hiện cả hai bên, không bù trừ chéo.
    let net131 = 0;
    let net331 = 0;
    partners.forEach(item => {
        const op = state.partnerOpeningBalances[item.id] || { debit: 0, credit: 0 };
        const parts = computeDebtSides(op, priorByPartner.get(item.id), periodByPartner.get(item.id), item.type);
        net131 += parts.kpiReceivable - parts.kpiOverpaid;
        net331 += parts.kpiPayable - parts.kpiSupplierReceivable;
    });
    const closingBothSides = net131 > 1 && net331 > 1
        ? { debit: net131, credit: net331 }
        : null;

    return {
        role,
        closingBothSides,
        matchingIds,
        openingDebit: totalOpeningDebit,
        openingCredit: totalOpeningCredit,
        openingVal,
        debitSum,
        creditSum,
        closingVal,
        ledgerEntries
    };
}

// Chữ "Số dư cuối kỳ" của sổ chi tiết: hai bên khi đối tác vừa còn phải thu 131 vừa còn phải trả 331.
function formatLedgerClosingText(ledger) {
    if (ledger.closingBothSides) {
        return `${formatVND(ledger.closingBothSides.debit)} (Nợ 131) / ${formatVND(ledger.closingBothSides.credit)} (Có 331)`;
    }
    const v = ledger.closingVal;
    return ledger.role === "supplier"
        ? (v >= 0 ? `${formatVND(v)} (Có)` : `${formatVND(-v)} (Nợ)`)
        : (v >= 0 ? `${formatVND(v)} (Nợ)` : `${formatVND(-v)} (Có)`);
}

// Cột "Số dư" luỹ kế và dòng cộng phát sinh cho sổ chi tiết (mẫu S31/S13: đầu kỳ ± từng dòng).
// Hàng dữ liệu trong tbody theo đúng thứ tự entries; số dư theo chiều của vai trò sổ.
function appendLedgerBalanceColumn(tbody, entries, openingVal, role) {
    if (!tbody || !Array.isArray(entries)) return;
    const isSupplier = role === "supplier";
    const side = v => isSupplier ? (v >= 0 ? "Có" : "Nợ") : (v >= 0 ? "Nợ" : "Có");
    const fmt = v => `${formatVND(Math.abs(v)).replace("đ", "")} (${side(v)})`;
    const dataRows = Array.from(tbody.children || []).filter(tr => (tr.children ? tr.children.length : 0) >= 6);
    let running = Number(openingVal) || 0;
    let debitSum = 0, creditSum = 0;
    entries.forEach((le, i) => {
        const debit = Number(le.debit) || 0, credit = Number(le.credit) || 0;
        debitSum += debit; creditSum += credit;
        running += isSupplier ? credit - debit : debit - credit;
        const tr = dataRows[i];
        if (!tr || typeof document.createElement !== "function") return;
        const td = document.createElement("td");
        td.style.textAlign = "right";
        td.style.fontWeight = "600";
        td.style.whiteSpace = "nowrap";
        td.className = "font-numeric";
        td.textContent = fmt(running);
        tr.appendChild(td);
    });
    if (entries.length === 0 || typeof document.createElement !== "function") return;
    const total = document.createElement("tr");
    total.className = "ledger-total-row";
    total.innerHTML = `<td colspan="4" style="font-weight:700;">Cộng phát sinh trong kỳ</td>
        <td style="text-align:right; font-weight:700;" class="font-numeric">${formatVND(debitSum).replace("đ", "")}</td>
        <td style="text-align:right; font-weight:700;" class="font-numeric">${formatVND(creditSum).replace("đ", "")}</td>
        <td style="text-align:right; font-weight:700; white-space:nowrap;" class="font-numeric">${fmt(running)}</td>`;
    tbody.appendChild(total);
}

function refreshOpenPartnerLedgerModal() {
    const modal = document.getElementById("modal-view-partner-ledger");
    if (!modal) return;
    const display = modal.style.display;
    if (display === "none") return;
    if (typeof window.getComputedStyle === "function") {
        const st = window.getComputedStyle(modal);
        if (st.display === "none") return;
    }
    if (activeLedgerExplicitGroupIds && !activeLedgerCombined && typeof viewGroupedPartnerLedger === "function") {
        // Sổ mở từ tab "Theo Đối tác" (gộp theo tên): mở lại đúng nhóm mã đó
        viewGroupedPartnerLedger(activePartnerNameForGroupedLedger, activeLedgerExplicitGroupIds);
    } else if (activeLedgerExplicitGroupIds) {
        viewLedgerByIds(activeLedgerExplicitGroupIds, activePartnerNameForGroupedLedger);
    } else if (activePartnerIdForLedger === UNMATCHED_PARTNER_ID) {
        viewUnmatchedPartnerLedger();
    } else if (activeLedgerTargetId && typeof renderLedgerForTarget === "function") {
        renderLedgerForTarget(activeLedgerTargetId, activeLedgerCombined);
    } else if (activePartnerNameForGroupedLedger && typeof viewGroupedPartnerLedger === "function") {
        viewGroupedPartnerLedger(activePartnerNameForGroupedLedger);
    } else if (activePartnerIdForLedger === UNMATCHED_PARTNER_ID && typeof viewUnmatchedPartnerLedger === "function") {
        viewUnmatchedPartnerLedger();
    } else if (activePartnerIdForLedger && typeof viewPartnerLedger === "function") {
        viewPartnerLedger(activePartnerIdForLedger);
    }
}
window.refreshOpenPartnerLedgerModal = refreshOpenPartnerLedgerModal;

// --- Phân hệ Công nợ ---
function getDebtDateRange() {
    const period = document.getElementById("debt-period-filter") ? document.getElementById("debt-period-filter").value : "all";
    let fromDate = "";
    let toDate = "";

    if (period === "month") {
        const val = document.getElementById("debt-month-input") ? document.getElementById("debt-month-input").value : ""; // e.g. "2026-06"
        if (val) {
            const parts = val.split("-");
            const year = parseInt(parts[0], 10);
            const month = parseInt(parts[1], 10);

            const firstDay = new Date(year, month - 1, 1);
            const lastDay = new Date(year, month, 0);

            const pad = (n) => n.toString().padStart(2, '0');
            fromDate = `${firstDay.getFullYear()}-${pad(firstDay.getMonth() + 1)}-01`;
            toDate = `${lastDay.getFullYear()}-${pad(lastDay.getMonth() + 1)}-${pad(lastDay.getDate())}`;
        }
    } else if (period === "year") {
        const year = document.getElementById("debt-year-select") ? document.getElementById("debt-year-select").value : "";
        if (year) {
            fromDate = `${year}-01-01`;
            toDate = `${year}-12-31`;
        }
    } else if (period === "custom") {
        fromDate = document.getElementById("debt-start-date") ? document.getElementById("debt-start-date").value : "";
        toDate = document.getElementById("debt-end-date") ? document.getElementById("debt-end-date").value : "";
    }

    return { fromDate, toDate };
}

function changeDebtPeriodFilter() {
    const period = document.getElementById("debt-period-filter") ? document.getElementById("debt-period-filter").value : "all";

    const monthWrap = document.getElementById("debt-month-filter-wrap");
    const yearWrap = document.getElementById("debt-year-filter-wrap");
    const customWrap = document.getElementById("debt-custom-filter-wrap");

    if (monthWrap) monthWrap.style.display = (period === "month") ? "inline-flex" : "none";
    if (yearWrap) yearWrap.style.display = (period === "year") ? "inline-flex" : "none";
    if (customWrap) customWrap.style.display = (period === "custom") ? "inline-flex" : "none";

    if (typeof filterDebts === "function") {
        filterDebts();
    }
    if (typeof persistDebtsUIFromDOM === "function") {
        persistDebtsUIFromDOM();
    }
}

// --- Phân hệ Công nợ ---
function calculatePartnerDebts(fromDate = "", toDate = "") {
    const debts = {};
    const partnerIds = new Set();

    state.partners.forEach(p => {
        partnerIds.add(p.id);
        const opening = state.partnerOpeningBalances[p.id] || { debit: 0, credit: 0 };
        debts[p.id] = {
            id: p.id,
            name: p.name,
            type: p.type,
            // Loại KHAI BÁO gốc — dùng để phân tab (Khách/NCC/Công ty) ổn định,
            // vì `type` có thể bị đổi thành 'both' theo hoạt động thực tế (Bug A).
            declaredType: p.type,
            address: p.address || "",
            taxCode: p.taxCode || "",
            phone: p.phone || "",
            initialOpeningDebit: opening.debit || 0,
            initialOpeningCredit: opening.credit || 0,
            priorCounters: createEmptyDebtCounters(),
            periodCounters: createEmptyDebtCounters(),
            openingDebit: 0,
            openingCredit: 0,
            debitTrans: 0,
            creditTrans: 0,
            closingDebit: 0,
            closingCredit: 0
        };
    });

    const resolvePid = createVoucherPartnerResolver(state.partners);
    state.vouchers.forEach(v => {
        if (toDate && v.date > toDate) return;
        if (!v.partnerId) return;
        const pid = resolvePid(v);
        if (!partnerIds.has(pid)) return;

        const d = debts[pid];
        const isPrior = fromDate && v.date < fromDate;
        getVoucherDebtEntries(v).forEach(e => {
            accumulateDebtEntryLines(e, isPrior ? d.priorCounters : d.periodCounters, v.type);
        });
    });

    // Bug B: gom chứng từ mồ côi (partnerId không khớp danh mục) vào bucket cảnh báo
    const unmatchedPrior = createEmptyDebtCounters();
    const unmatchedPeriod = createEmptyDebtCounters();
    const orphanPartnerIds = new Set();
    const unmatchedByPartner = new Map();

    state.vouchers.forEach(v => {
        if (toDate && v.date > toDate) return;
        if (partnerIds.has(resolvePid(v))) return;
        if (!isPartnerAuditVoucher(v)) return;
        // Chỉ chứng từ thật sự có dòng 131/331 (hoặc dòng suy diễn của dữ liệu cũ) mới vào nhóm
        // chưa khớp; chứng từ không phải công nợ không tạo nhóm "Chưa khớp" rỗng 0/0.
        const debtEntries = getVoucherDebtEntries(v);
        if (debtEntries.length === 0) return;
        orphanPartnerIds.add(v.partnerId || "");
        const isPrior = fromDate && v.date < fromDate;
        const auditKey = v.partnerId || `missing:${v.id}`;
        if (!unmatchedByPartner.has(auditKey)) unmatchedByPartner.set(auditKey, { prior: createEmptyDebtCounters(), period: createEmptyDebtCounters() });
        const auditCounters = unmatchedByPartner.get(auditKey);
        debtEntries.forEach(e => {
            accumulateDebtEntryLines(e, isPrior ? unmatchedPrior : unmatchedPeriod);
            accumulateDebtEntryLines(e, isPrior ? auditCounters.prior : auditCounters.period);
        });
    });

    Object.keys(debts).forEach(id => {
        const d = debts[id];
        const opening = { debit: d.initialOpeningDebit, credit: d.initialOpeningCredit };
        const sides = computeDebtSides(opening, d.priorCounters, d.periodCounters, d.type);
        d.openingDebit = sides.openingDebit;
        d.openingCredit = sides.openingCredit;
        d.debitTrans = sides.debitTrans;
        d.creditTrans = sides.creditTrans;
        d.closingDebit = sides.closingDebit;
        d.closingCredit = sides.closingCredit;
        // Giữ lại dấu vết tài khoản thực tế để phân tab theo phát sinh, thay vì
        // chỉ dựa vào loại đối tác được khai báo trong danh mục.
        d.has131 = sides.has131;
        d.has331 = sides.has331;
        d.supplierReceivable = sides.supplierReceivable;
        d.net131Open = sides.net131Open;
        d.net131Close = sides.net131Close;
        d.customerPayment331As131 = sides.customerPayment331As131;
        d.kpiReceivable = sides.kpiReceivable;
        d.kpiOverpaid = sides.kpiOverpaid;
        d.kpiPayable = sides.kpiPayable;
        d.kpiSupplierReceivable = sides.kpiSupplierReceivable;
        d.debtRole = inferPartnerDebtRole(d.type, sides.has131, sides.has331);
        if (d.debtRole === "both") {
            d.type = "both";
        }
        delete d.priorCounters;
        delete d.periodCounters;
    });

    // Số dư đầu kỳ có thể còn sót lại sau khi danh mục đối tác bị xóa. Trước đây
    // các khoản này biến mất hoàn toàn vì không có chứng từ để tạo bucket cảnh báo.
    let orphanOpeningDebit = 0;
    let orphanOpeningCredit = 0;
    const orphanOpeningBalances = [];
    Object.entries(state.partnerOpeningBalances || {}).forEach(([partnerId, opening]) => {
        if (!partnerId || partnerIds.has(partnerId)) return;
        const debit = Number(opening && opening.debit || 0);
        const credit = Number(opening && opening.credit || 0);
        if (debit === 0 && credit === 0) return;
        orphanPartnerIds.add(partnerId);
        orphanOpeningDebit += debit;
        orphanOpeningCredit += credit;
        orphanOpeningBalances.push({ id: partnerId, debit, credit });
    });

    if (orphanPartnerIds.size > 0) {
        // Chưa biết vai trò mã mồ côi: giữ nguyên chiều Nợ/Có của bút toán.
        const debitTrans = unmatchedPeriod.debit131 + unmatchedPeriod.debit331;
        const creditTrans = unmatchedPeriod.credit131 + unmatchedPeriod.credit331;
        const unmatchedSides = {
            openingDebit: 0, openingCredit: 0,
            debitTrans, creditTrans,
            closingDebit: 0, closingCredit: 0
        };
        const unmatchedKpi = { receivable: 0, overpaid: 0, payable: 0, supplierReceivable: 0 };
        // Không bù trừ giữa hai đối tác hoặc giữa 131 và 331 khi chưa biết liên kết.
        unmatchedByPartner.forEach(({ prior, period }) => {
            ["131", "331"].forEach(account => {
                const openingNet = prior[`debit${account}`] - prior[`credit${account}`];
                const closingNet = openingNet + period[`debit${account}`] - period[`credit${account}`];
                unmatchedSides.openingDebit += Math.max(openingNet, 0);
                unmatchedSides.openingCredit += Math.max(-openingNet, 0);
                unmatchedSides.closingDebit += Math.max(closingNet, 0);
                unmatchedSides.closingCredit += Math.max(-closingNet, 0);
                if (account === "131") {
                    unmatchedKpi.receivable += Math.max(closingNet, 0);
                    unmatchedKpi.overpaid += Math.max(-closingNet, 0);
                } else {
                    unmatchedKpi.supplierReceivable += Math.max(closingNet, 0);
                    unmatchedKpi.payable += Math.max(-closingNet, 0);
                }
            });
        });
        debts[UNMATCHED_PARTNER_ID] = {
            id: UNMATCHED_PARTNER_ID,
            name: `⚠ Chưa khớp đối tác (${orphanPartnerIds.size} mã)`,
            type: "unmatched",
            address: Array.from(orphanPartnerIds).slice(0, 5).map(unmatchedPartnerLabel).join(", "),
            taxCode: "",
            phone: "",
            initialOpeningDebit: 0,
            initialOpeningCredit: 0,
            openingDebit: unmatchedSides.openingDebit,
            openingCredit: unmatchedSides.openingCredit,
            debitTrans: unmatchedSides.debitTrans,
            creditTrans: unmatchedSides.creditTrans,
            closingDebit: unmatchedSides.closingDebit,
            closingCredit: unmatchedSides.closingCredit,
            net131Open: unmatchedPrior.debit131 - unmatchedPrior.credit131,
            net131Close: unmatchedPrior.debit131 - unmatchedPrior.credit131 + unmatchedPeriod.debit131 - unmatchedPeriod.credit131,
            customerPayment331As131: 0,
            kpiReceivable: unmatchedKpi.receivable,
            kpiOverpaid: unmatchedKpi.overpaid,
            kpiPayable: unmatchedKpi.payable,
            kpiSupplierReceivable: unmatchedKpi.supplierReceivable,
            // Số dư của đối tác đã xóa là dữ liệu chưa xác minh: hiển thị để
            // đối chiếu, tuyệt đối không tự khôi phục vào số dư kế toán.
            orphanOpeningDebit,
            orphanOpeningCredit,
            orphanOpeningBalances,
            orphanPartnerIds: Array.from(orphanPartnerIds)
        };
    }

    return Object.values(debts);
}

function appendUnmatchedDebtRow(tbody, d) {
    const tr = document.createElement("tr");
    tr.className = "debt-row-unmatched";
    tr.setAttribute("data-type", "unmatched");
    tr.setAttribute("data-id", UNMATCHED_PARTNER_ID);
    const orphanIds = d.orphanPartnerIds || [];
    const orphanPreview = orphanIds.slice(0, 4).map(unmatchedPartnerLabel).join(", ") + (orphanIds.length > 4 ? "…" : "");
    tr.innerHTML = `
    <td style="text-align:center;"></td>
    <td style="font-weight:bold; color:var(--color-danger);">⚠</td>
    <td style="font-weight:700;">
      <a href="#" onclick="viewUnmatchedPartnerLedger(); return false;" class="debt-unmatched-link" title="Xem sổ chứng từ chưa khớp">${escapeDebtAuditText(d.name)}</a>
      <div class="debt-unmatched-codes">${orphanPreview}</div>
      ${d.orphanOpeningBalances && d.orphanOpeningBalances.length ? `<div class="debt-unmatched-codes">Số dư đầu kỳ chưa xác minh: Nợ ${formatVND(d.orphanOpeningDebit)} / Có ${formatVND(d.orphanOpeningCredit)} (chưa cộng vào tổng)</div>` : ""}
    </td>
    <td style="text-align:right;" class="font-numeric">${d.openingDebit > 0 ? formatVND(d.openingDebit).replace("đ", "") : "-"}</td>
    <td style="text-align:right;" class="font-numeric">${d.openingCredit > 0 ? formatVND(d.openingCredit).replace("đ", "") : "-"}</td>
    <td style="text-align:right; color:var(--color-primary);" class="font-numeric">${d.debitTrans > 0 ? formatVND(d.debitTrans).replace("đ", "") : "-"}</td>
    <td style="text-align:right; color:var(--color-warning);" class="font-numeric">${d.creditTrans > 0 ? formatVND(d.creditTrans).replace("đ", "") : "-"}</td>
    <td style="text-align:right; font-weight:700;" class="font-numeric ${d.closingDebit > 0 ? "text-success" : ""}">${d.closingDebit > 0 ? formatVND(d.closingDebit).replace("đ", "") : "-"}</td>
    <td style="text-align:right; font-weight:700;" class="font-numeric ${d.closingCredit > 0 ? "text-warning" : ""}">${d.closingCredit > 0 ? formatVND(d.closingCredit).replace("đ", "") : "-"}</td>
    <td style="text-align:center;">
      <div style="display:flex; gap:4px; justify-content:center; flex-wrap:wrap;">
        <button class="btn btn-danger btn-sm" onclick="viewUnmatchedPartnerLedger()" style="padding:2px 8px;">Xem Sổ</button>
        <button class="btn btn-secondary btn-sm" onclick="showUnmatchedPartnerIds()" style="padding:2px 8px;">${orphanIds.length} mã</button>
      </div>
    </td>`;
    tbody.appendChild(tr);
}

function showUnmatchedPartnerIds() {
    const bucket = pinnedUnmatchedDebt;
    if (!bucket || !bucket.orphanPartnerIds || bucket.orphanPartnerIds.length === 0) return;
    const ids = bucket.orphanPartnerIds.map(unmatchedPartnerLabel).join(", ");
    if (typeof showToast === "function") {
        showToast(`Mã chưa khớp danh mục (${bucket.orphanPartnerIds.length}): ${ids}`, "warning", 8000);
    } else {
        alert(`Chứng từ tham chiếu các mã không có trong danh mục đối tác:\n\n${ids}`);
    }
}

function viewUnmatchedPartnerLedger() {
    activeLedgerExplicitGroupIds = null;
    const { fromDate, toDate } = getDebtDateRange();
    const allDebts = calculatePartnerDebts(fromDate, toDate);
    const bucket = allDebts.find(d => isUnmatchedDebt(d));
    if (!bucket || !bucket.orphanPartnerIds || bucket.orphanPartnerIds.length === 0) {
        if (typeof showToast === "function") {
            showToast("Không có chứng từ chưa khớp đối tác trong kỳ đã chọn", "info");
        }
        return;
    }
    pinnedUnmatchedDebt = bucket;

    activePartnerIdForLedger = UNMATCHED_PARTNER_ID;
    activePartnerNameForGroupedLedger = "";
    activeLedgerCombined = false;
    activeLedgerTargetId = UNMATCHED_PARTNER_ID;

    const projTabsDiv = document.getElementById("partner-ledger-projects-tabs");
    if (projTabsDiv) projTabsDiv.style.display = "none";

    const orphanIds = new Set(bucket.orphanPartnerIds);
    activeLedgerMatchingIds = orphanIds;
    const openingText = bucket.openingDebit > 0 && bucket.openingCredit > 0 ?
        `${formatVND(bucket.openingDebit)} (Nợ) / ${formatVND(bucket.openingCredit)} (Có)` : bucket.openingDebit > 0 ?
        `${formatVND(bucket.openingDebit)} (Nợ)` :
        bucket.openingCredit > 0 ?
        `${formatVND(bucket.openingCredit)} (Có)` :
        formatVND(0);

    let subtitle = `Chưa khớp đối tác — ${orphanIds.size} mã không có trong danh mục`;
    if (fromDate || toDate) {
        const formatD = (dStr) => {
            if (!dStr) return "";
            const pt = dStr.split("-");
            return `${pt[2]}/${pt[1]}/${pt[0]}`;
        };
        subtitle += ` | Kỳ: ${fromDate ? "Từ " + formatD(fromDate) : ""} ${toDate ? "Đến " + formatD(toDate) : ""}`;
    }

    document.getElementById("partner-ledger-subtitle").innerText = subtitle;
    document.getElementById("partner-ledger-opening").innerText = openingText;

    const tbody = document.getElementById("partner-ledger-table-body");
    tbody.innerHTML = "";

    let debitSum = 0;
    let creditSum = 0;
    const ledgerEntries = [];

    state.vouchers.forEach(v => {
                if (!isPartnerAuditVoucher(v) || !orphanIds.has(v.partnerId || "")) return;
                if (fromDate && v.date < fromDate) return;
                if (toDate && v.date > toDate) return;

                const extracted = extractLedgerAmountsFromVoucher(v, "both");
                const hasDebtAmounts = extracted.debitAmount > 0 || extracted.creditAmount > 0;
                let desc = v.description || "";
                if (!hasDebtAmounts) {
                    const noteAmt = Number(v.totalAmount ?? v.amount ?? 0);
                    const pmLabel = v.paymentMethod ? ` · HTTT: ${v.paymentMethod}` : "";
                    desc = `${desc}${desc ? " — " : ""}(Chưa có bút toán 131/331${noteAmt > 0 ? ` · ${formatVND(noteAmt)}` : ""}${pmLabel})`.trim();
    }

    ledgerEntries.push({
      date: v.date,
      id: v.id,
      partnerId: v.partnerId || "",
      voucherType: v.type,
      desc,
      offsetAccount: extracted.offsetAccount,
      debit: extracted.debitAmount,
      credit: extracted.creditAmount
    });
    debitSum += extracted.debitAmount;
    creditSum += extracted.creditAmount;
  });

  ledgerEntries.sort((a, b) => (a.date || "").localeCompare(b.date || ""));

  if (ledgerEntries.length === 0) {
    renderEmptyState(tbody, 7, "Không có giao dịch phát sinh công nợ trong kỳ", "Chọn kỳ khác hoặc kiểm tra chứng từ phát sinh");
  } else {
    ledgerEntries.forEach(le => {
      const tr = document.createElement("tr");
      const escapedViewId = escapeHtmlAttr(le.id);
      tr.className = "clickable-row";
      tr.setAttribute("data-type", "voucher");
      tr.setAttribute("data-id", escapedViewId);
      tr.innerHTML = `
        <td>${formatDateDisplay(le.date)}</td>
        <td><a href="#" onclick="closeModal('modal-view-partner-ledger'); viewVoucher('${escapedViewId}'); return false;" style="font-weight:bold; color:var(--color-primary);">${escapeDebtAuditText(le.id)}</a> <span style="font-size:11px; color:var(--color-danger); font-weight:700;">[${escapeHtmlAttr(unmatchedPartnerLabel(le.partnerId))}]</span><button class="btn btn-secondary btn-sm" onclick="editOrderFromLedger('${escapedViewId}', '${escapeHtmlAttr(le.voucherType)}')" style="margin-left:6px;">Sửa liên kết</button></td>
        <td>${escapeDebtAuditText(le.desc || "")}</td>
        <td style="text-align:center; font-weight:700;">${le.offsetAccount || ""}</td>
        <td style="text-align:right; font-weight:500;">${le.debit > 0 ? formatVND(le.debit).replace("đ", "") : "-"}</td>
        <td style="text-align:right; font-weight:500;">${le.credit > 0 ? formatVND(le.credit).replace("đ", "") : "-"}</td>`;
      tbody.appendChild(tr);
    });
  }

  const openingVal = (bucket.openingDebit || 0) - (bucket.openingCredit || 0);
  const closingVal = openingVal + debitSum - creditSum;
  const closingText = closingVal >= 0
    ? `${formatVND(closingVal)} (Nợ)`
    : `${formatVND(-closingVal)} (Có)`;
  appendLedgerBalanceColumn(tbody, ledgerEntries, openingVal, "customer");
  document.getElementById("partner-ledger-closing").innerText = `${formatVND(bucket.closingDebit)} (Nợ) / ${formatVND(bucket.closingCredit)} (Có)`;

  renderLedgerOrdersForTarget(orphanIds);

  switchPartnerLedgerTab("entries");
  openModal("modal-view-partner-ledger");
}

function renderDebtsTable() {
  const tbody = document.getElementById("debts-table-body");
  if (!tbody) return;

  const headerId = document.getElementById("debts-table-header-id");
  if (headerId) {
    headerId.textContent = (currentDebtsViewTab === 'supplier') ? 'Mã Nhà cung cấp' : 'Mã đối tác / Công trình';
  }

  const debtsItemsPerPage = 30;
  const total = filteredDebtsList.length;
  const totalPages = Math.ceil(total / debtsItemsPerPage) || 1;

  if (debtsPage > totalPages) debtsPage = totalPages;
  if (debtsPage < 1) debtsPage = 1;

  const startIdx = (debtsPage - 1) * debtsItemsPerPage;
  const endIdx = startIdx + debtsItemsPerPage;
  const pageItems = filteredDebtsList.slice(startIdx, endIdx);

  tbody.innerHTML = "";
  const showPinnedUnmatched = currentDebtsViewTab === "project" && pinnedUnmatchedDebt;
  const rowsForTotals = showPinnedUnmatched
    ? [pinnedUnmatchedDebt, ...filteredDebtsList]
    : filteredDebtsList;

  if (pageItems.length === 0 && !showPinnedUnmatched) {
    renderEmptyState(tbody, 10, 'Không tìm thấy công nợ đối tác nào', 'Thử điều chỉnh bộ lọc hoặc khoảng thời gian');
  } else {
    if (showPinnedUnmatched) {
      appendUnmatchedDebtRow(tbody, pinnedUnmatchedDebt);
    }

    // Tính tổng cộng cho toàn bộ danh sách đã lọc (kể cả dòng cảnh báo chưa khớp)
    let totalOpeningDebit = 0;
    let totalOpeningCredit = 0;
    let totalDebitTrans = 0;
    let totalCreditTrans = 0;
    let totalClosingDebit = 0;
    let totalClosingCredit = 0;

    rowsForTotals.forEach(d => {
      totalOpeningDebit += d.openingDebit || 0;
      totalOpeningCredit += d.openingCredit || 0;
      totalDebitTrans += d.debitTrans || 0;
      totalCreditTrans += d.creditTrans || 0;
      totalClosingDebit += d.closingDebit || 0;
      totalClosingCredit += d.closingCredit || 0;
    });

    const trTotal = document.createElement("tr");
    trTotal.style.fontWeight = "bold";
    trTotal.style.backgroundColor = "var(--bg-tertiary)";
    trTotal.style.borderBottom = "2px solid var(--border-color)";
    trTotal.innerHTML = `
      <td></td>
      <td></td>
      <td style="font-weight:bold; color:var(--text-primary);">TỔNG CỘNG</td>
      <td style="text-align:right; font-weight:bold;" class="font-numeric">${totalOpeningDebit > 0 ? formatVND(totalOpeningDebit).replace("đ", "") : "-"}</td>
      <td style="text-align:right; font-weight:bold;" class="font-numeric">${totalOpeningCredit > 0 ? formatVND(totalOpeningCredit).replace("đ", "") : "-"}</td>
      <td style="text-align:right; color:var(--color-primary); font-weight:bold;" class="font-numeric">${totalDebitTrans > 0 ? formatVND(totalDebitTrans).replace("đ", "") : "-"}</td>
      <td style="text-align:right; color:var(--color-warning); font-weight:bold;" class="font-numeric">${totalCreditTrans > 0 ? formatVND(totalCreditTrans).replace("đ", "") : "-"}</td>
      <td style="text-align:right; font-weight:bold; color:var(--color-success);" class="font-numeric">${totalClosingDebit > 0 ? formatVND(totalClosingDebit).replace("đ", "") : "-"}</td>
      <td style="text-align:right; font-weight:bold; color:var(--color-warning);" class="font-numeric">${totalClosingCredit > 0 ? formatVND(totalClosingCredit).replace("đ", "") : "-"}</td>
      <td></td>
    `;
    tbody.appendChild(trTotal);

    pageItems.forEach(d => {
      const tr = document.createElement("tr");
      const escapedId = escapeHtmlAttr(d.id);
      tr.className = "clickable-row";
      tr.setAttribute("data-type", "partner");
      tr.setAttribute("data-id", d.id);
      tr.innerHTML = `
        <td style="text-align: center;">
          <input type="checkbox" class="debt-checkbox" value="${escapeDebtAuditText(d.id)}" onchange="updateBatchDebtsUI()">
        </td>
        <td style="font-weight:bold; color:var(--color-primary);">${escapeDebtAuditText(d.id)}</td>
        <td style="font-weight:600;"><a href="#" onclick="viewPartnerLedger('${escapedId}'); return false;" style="color:inherit; text-decoration:underline; cursor:pointer;">${escapeDebtAuditText(d.name)}</a></td>
        <td style="text-align:right; font-weight:500;" class="font-numeric">${d.openingDebit > 0 ? formatVND(d.openingDebit).replace("đ", "") : "-"}</td>
        <td style="text-align:right; font-weight:500;" class="font-numeric">${d.openingCredit > 0 ? formatVND(d.openingCredit).replace("đ", "") : "-"}</td>
        <td style="text-align:right; color:var(--color-primary); font-weight:500;" class="font-numeric">${d.debitTrans > 0 ? formatVND(d.debitTrans).replace("đ", "") : "-"}</td>
        <td style="text-align:right; color:var(--color-warning); font-weight:500;" class="font-numeric">${d.creditTrans > 0 ? formatVND(d.creditTrans).replace("đ", "") : "-"}</td>
        <td style="text-align:right; font-weight:700;" class="font-numeric ${d.closingDebit > 0 ? 'text-success' : ''}">${d.closingDebit > 0 ? formatVND(d.closingDebit).replace("đ", "") : "-"}</td>
        <td style="text-align:right; font-weight:700;" class="font-numeric ${d.closingCredit > 0 ? 'text-warning' : ''}">${d.closingCredit > 0 ? formatVND(d.closingCredit).replace("đ", "") : "-"}</td>
        <td style="text-align:center;">
          <div style="display: flex; gap: 4px; justify-content: center;">
            <button class="btn btn-secondary btn-sm" onclick="viewPartnerLedger('${escapedId}')" style="padding: 2px 8px;">Xem Sổ</button>
            <button class="btn btn-primary btn-sm" onclick="promptEditPartnerOpeningDebt('${escapedId}')" style="padding: 2px 8px; background-color: var(--color-primary); border-color: var(--color-primary);">Sửa</button>
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });
  }

  const paginationInfo = document.getElementById("debts-pagination-info");
  if (paginationInfo) {
    paginationInfo.innerText = total > 0
      ? `Hiển thị ${startIdx + 1} - ${Math.min(endIdx, total)} trong số ${total} đối tác (Trang ${debtsPage}/${totalPages})`
      : `Hiển thị 0 - 0 trong số 0 đối tác`;
  }

  // Reset check-all-debts checkbox
  const checkAll = document.getElementById("check-all-debts");
  if (checkAll) checkAll.checked = false;
  if (typeof updateBatchDebtsUI === "function") updateBatchDebtsUI();

  // Render pagination controls
  const paginationControls = document.getElementById("debts-pagination-controls");
  if (paginationControls) {
    if (totalPages <= 1) {
      paginationControls.style.display = "none";
    } else {
      paginationControls.style.display = "flex";

      let buttonsHTML = "";
      buttonsHTML += `
        <button class="btn btn-secondary btn-sm" onclick="changeDebtsPage(1)" ${debtsPage === 1 ? 'disabled' : ''} style="padding: 4px 10px; font-size: 12px; font-weight: 500;">« Đầu</button>
        <button class="btn btn-secondary btn-sm" onclick="changeDebtsPage(${debtsPage - 1})" ${debtsPage === 1 ? 'disabled' : ''} style="padding: 4px 10px; font-size: 12px; font-weight: 500;">‹ Trước</button>
      `;

      let startPage = Math.max(1, debtsPage - 2);
      let endPage = Math.min(totalPages, debtsPage + 2);

      if (startPage > 1) {
        buttonsHTML += `<span style="color: var(--text-secondary); padding: 0 4px; font-size: 12px;">...</span>`;
      }

      for (let p = startPage; p <= endPage; p++) {
        buttonsHTML += `
          <button class="btn ${p === debtsPage ? 'btn-success' : 'btn-secondary'} btn-sm" onclick="changeDebtsPage(${p})" style="padding: 4px 10px; font-size: 12px; font-weight: ${p === debtsPage ? '800' : 'normal'};">${p}</button>
        `;
      }

      if (endPage < totalPages) {
        buttonsHTML += `<span style="color: var(--text-secondary); padding: 0 4px; font-size: 12px;">...</span>`;
      }

      buttonsHTML += `
        <button class="btn btn-secondary btn-sm" onclick="changeDebtsPage(${debtsPage + 1})" ${debtsPage === totalPages ? 'disabled' : ''} style="padding: 4px 10px; font-size: 12px; font-weight: 500;">Sau ›</button>
        <button class="btn btn-secondary btn-sm" onclick="changeDebtsPage(${totalPages})" ${debtsPage === totalPages ? 'disabled' : ''} style="padding: 4px 10px; font-size: 12px; font-weight: 500;">Cuối »</button>
      `;

      paginationControls.innerHTML = `
        <span style="font-size: 12px; color: var(--text-secondary); font-weight: 500;">
          Hiển thị ${startIdx + 1} - ${Math.min(endIdx, total)} của ${total} đối tác
        </span>
        <div style="display: flex; gap: 4px; align-items: center;">
          ${buttonsHTML}
        </div>
      `;
    }
  }
}

function changeDebtsPage(p) {
  debtsPage = p;
  renderDebtsTable();
}


// Danh sách công nợ sắp theo độ lớn số dư (lớn nhất lên đầu), cùng số dư thì theo tên.
function debtBalanceSize(row) {
  return Math.max(Number(row && row.closingDebit) || 0, Number(row && row.closingCredit) || 0);
}
function sortDebtRowsByBalance(rows) {
  return rows.sort((a, b) => debtBalanceSize(b) - debtBalanceSize(a) ||
    String(a.name || a.displayName || "").localeCompare(String(b.name || b.displayName || ""), "vi"));
}

function filterDebts() {
  const query = document.getElementById("debt-search-input") ? document.getElementById("debt-search-input").value : "";
  const filterType = document.getElementById("debt-type-filter") ? document.getElementById("debt-type-filter").value : "all";
  const activeOnly = document.getElementById("debt-active-only-filter") ? document.getElementById("debt-active-only-filter").checked : false;

  const { fromDate, toDate } = getDebtDateRange();
  const allDebts = calculatePartnerDebts(fromDate, toDate);

  // Helper: standard filter predicate (query + type + active)
  const makeFilter = (d) => {
    const combined = `${d.id || ""}\t${d.name || ""}`;
    const debtVal = Math.max(d.closingDebit || 0, d.closingCredit || 0);
    const matchesQuery = matchAdvancedQuery(combined, query, debtVal);
    let matchesType = true;
    if (filterType === "131") matchesType = d.has131 || (d.declaredType || d.type) !== "supplier";
    else if (filterType === "331") matchesType = d.has331 || (d.declaredType || d.type) === "supplier";
    let matchesActive = true;
    if (activeOnly) matchesActive = (d.closingDebit > 0 || d.closingCredit > 0);
    return matchesQuery && matchesType && matchesActive;
  };

  if (currentDebtsViewTab === 'overview') {
    renderDebtOverview(allDebts, { fromDate, toDate });
    updateBatchDebtsUI();
    return;
  }

  if (currentDebtsViewTab === 'project') {
    // Tab "Khách Cá Nhân" = tất cả customer (gộp cả cá nhân và công trình).
    // Phân tab theo loại KHAI BÁO (declaredType) để đối tác 'both' không nhảy tab.
    pinnedUnmatchedDebt = allDebts.find(d => isUnmatchedDebt(d)) || null;
    filteredDebtsList = allDebts.filter(d => {
      if (isUnmatchedDebt(d)) return false;
      // Một đối tác khai báo là NCC vẫn phải xuất hiện ở phía khách hàng nếu
      // thực tế có đơn bán chịu (TK 131).
      if ((d.declaredType || d.type) === 'supplier' && !d.has131) return false;
      if (!makeFilter(d)) return false;
      return true;
    });
    sortDebtRowsByBalance(filteredDebtsList);
    debtsPage = 1;
    renderDebtsTable();
    return;
  }

  pinnedUnmatchedDebt = null;

  if (currentDebtsViewTab === 'supplier') {
    // Tab "Nhà Cung Cấp" = tất cả supplier (theo loại khai báo, kể cả khi role là 'both')
    filteredDebtsList = allDebts.filter(d => {
      if ((d.declaredType || d.type) !== 'supplier') return false;
      if (!makeFilter(d)) return false;
      return true;
    });
    sortDebtRowsByBalance(filteredDebtsList);
    debtsPage = 1;
    renderDebtsTable();
    return;
  }

  if (currentDebtsViewTab === 'company') {
    const companyDebts = allDebts.filter(d => {
      const dt = d.declaredType || d.type;
      return dt === 'project' || dt === 'enterprise';
    });
    // Gộp TRƯỚC rồi mới lọc theo nhóm: lọc từng công trình trước khi gộp làm dòng công ty,
    // sổ và file xuất thiếu các công trình không khớp từ khóa hoặc đang có số dư 0.
    filteredCompanyGroupedList = buildCompanyGroupedList(companyDebts).filter(g => {
      const groupRow = { id: g.key, name: g.displayName, closingDebit: g.closingDebit, closingCredit: g.closingCredit,
        has131: g.children.some(c => c.has131), has331: g.children.some(c => c.has331), declaredType: 'enterprise' };
      return makeFilter(groupRow) || g.children.some(c => makeFilter({ ...c, closingDebit: g.closingDebit, closingCredit: g.closingCredit }));
    });
    sortDebtRowsByBalance(filteredCompanyGroupedList);
    debtsCompanyPage = 1;
    renderDebtsCompanyGroupedTable();
    return;
  }

  // Fallback: legacy 'partner' tab
  filteredDebtsList = allDebts.filter(makeFilter);
  debtsPage = 1;
  if (currentDebtsViewTab === 'partner') {
    const allGrouped = calculatePartnerDebtsGrouped(fromDate, toDate);
    filteredDebtsGroupedList = allGrouped.filter(g => {
      const debtVal = Math.max(g.closingDebit || 0, g.closingCredit || 0);
      const matchesQuery = matchAdvancedQuery(g.name || '', query, debtVal);
      let matchesType = true;
      if (filterType === "131") matchesType = g.primaryType === "customer";
      else if (filterType === "331") matchesType = g.primaryType === "supplier";
      let matchesActive = true;
      if (activeOnly) matchesActive = (g.closingDebit > 0 || g.closingCredit > 0);
      return matchesQuery && matchesType && matchesActive;
    });
    sortDebtRowsByBalance(filteredDebtsGroupedList);
    debtsGroupedPage = 1;
    renderDebtsGroupedTable();
  } else {
    sortDebtRowsByBalance(filteredDebtsList);
    renderDebtsTable();
  }
}

// Tính công nợ gộp theo tên đối tác (case-insensitive)
function calculatePartnerDebtsGrouped(fromDate = "", toDate = "") {
  const allDebts = calculatePartnerDebts(fromDate, toDate);

  // Build map: normalizedName → group
  const groups = {};
  allDebts.forEach(d => {
    // Nhóm "Chưa khớp" không phải một đối tác: không gộp, không mở được sổ.
    if (isUnmatchedDebt(d)) return;
    const isSupplierRole = d.type === "supplier" || d.debtRole === "supplier";
    const key = typeof getPartnerGroupKey === "function"
      ? getPartnerGroupKey(d.name || "")
      : (d.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const legacyKey = key;
    let normalizedKey = legacyKey;
    if (typeof getPartnerGroupKey !== "function") {
      normalizedKey = legacyKey.replace(/^(công ty tnhh sx tm dv|công ty tnhh sx tm|công ty tnhh tm dv|công ty tnhh dv|công ty tnhh|công ty cổ phần|công ty cp|công ty|cty tnhh sx tm dv|cty tnhh sx tm|cty tnhh tm dv|cty tnhh dv|cty tnhh|cty cp|cty|doanh nghiệp|dn)\s+/i, '');
      normalizedKey = normalizedKey.replace(/\s*\([^)]*(?:kh|kht|ncc|dt|t\d|\d{2}\/\d{2}|\d{4})[^)]*\)$/i, '');
      normalizedKey = normalizedKey.trim();
    }
    // NCC và khách trùng tên là hai nhóm riêng: không cấn trừ 331 với 131.
    normalizedKey = `${isSupplierRole ? "S" : "C"}|${normalizedKey}`;

    if (!groups[normalizedKey]) {
      const displayName = typeof getPartnerGroupDisplayName === "function"
        ? getPartnerGroupDisplayName(d.name || "", d.name)
        : d.name.trim().replace(/\s*\([^)]*(?:kh|kht|ncc|dt|t\d|\d{2}\/\d{2}|\d{4})[^)]*\)$/i, '');
      groups[normalizedKey] = {
        name: displayName,
        primaryType: isSupplierRole ? "supplier" : "customer",
        openingDebit: 0,
        openingCredit: 0,
        debitTrans: 0,
        creditTrans: 0,
        closingDebit: 0,
        closingCredit: 0,
        childIds: [],       // danh sách mã thành phần
        childNames: [],     // danh sách tên gốc của từng mã
        // Số dư cuối kỳ chia theo phía (getDebtKpiParts) để chỉ cấn trừ trong cùng một tài khoản
        receivable: 0, overpaid: 0, payable: 0, supplierReceivable: 0
      };
    }
    const g = groups[normalizedKey];
    g.openingDebit += d.openingDebit || 0;
    g.openingCredit += d.openingCredit || 0;
    g.debitTrans += d.debitTrans || 0;
    g.creditTrans += d.creditTrans || 0;
    g.childIds.push(d.id);
    g.childNames.push(d.id); // dùng mã để hiển thị
    const parts = getDebtKpiParts(d);
    g.receivable += parts.receivable;
    g.overpaid += parts.overpaid;
    g.payable += parts.payable;
    g.supplierReceivable += parts.supplierReceivable;
  });

  // Tính lại số dư cuối kỳ dựa trên tổng gộp
  // Số dư cuối kỳ: các mã của cùng một khách được cấn trừ trên 131 (gộp mã tách),
  // của cùng một NCC trên 331; phía còn lại (đối tác hai chiều) giữ nguyên, không bù trừ chéo.
  return Object.values(groups).map(g => {
    const net131 = g.receivable - g.overpaid;
    const net331 = g.payable - g.supplierReceivable;
    if (g.primaryType === 'customer') {
      g.closingDebit = Math.max(net131, 0) + g.supplierReceivable;
      g.closingCredit = Math.max(-net131, 0) + g.payable;
    } else {
      g.closingCredit = Math.max(net331, 0) + g.overpaid;
      g.closingDebit = Math.max(-net331, 0) + g.receivable;
    }
    return g;
  }).sort((a, b) => a.name.localeCompare(b.name, 'vi'));
}

// Render bảng Tab 2: Theo Đối tác
function renderDebtsGroupedTable() {
  const tbody = document.getElementById('debts-by-partner-body');
  const infoEl = document.getElementById('debts-by-partner-info');
  const paginEl = document.getElementById('debts-by-partner-pagination');
  if (!tbody) return;

  const perPage = 30;
  const total = filteredDebtsGroupedList.length;
  const totalPages = Math.ceil(total / perPage) || 1;
  if (debtsGroupedPage > totalPages) debtsGroupedPage = totalPages;
  if (debtsGroupedPage < 1) debtsGroupedPage = 1;

  const startIdx = (debtsGroupedPage - 1) * perPage;
  const pageItems = filteredDebtsGroupedList.slice(startIdx, startIdx + perPage);

  if (infoEl) infoEl.innerText = `Hiển thị ${startIdx + 1}–${Math.min(startIdx + perPage, total)} trong số ${total} đối tác (gộp theo tên)`;

  tbody.innerHTML = '';
  debtsGroupedRowsForClick = [];
  if (pageItems.length === 0) {
    renderEmptyState(tbody, 9, 'Không tìm thấy đối tác nào', 'Thử tìm kiếm với từ khóa khác');
  } else {
    // Dòng TỔNG CỘNG
    let totOD = 0, totOC = 0, totDT = 0, totCT = 0, totCD = 0, totCC = 0;
    filteredDebtsGroupedList.forEach(g => {
      totOD += g.openingDebit || 0;
      totOC += g.openingCredit || 0;
      totDT += g.debitTrans || 0;
      totCT += g.creditTrans || 0;
      totCD += g.closingDebit || 0;
      totCC += g.closingCredit || 0;
    });
    const trTot = document.createElement('tr');
    trTot.style.fontWeight = 'bold';
    trTot.style.backgroundColor = 'var(--bg-tertiary)';
    trTot.style.borderBottom = '2px solid var(--border-color)';
    trTot.innerHTML = `
      <td style="font-weight:bold; color:var(--text-primary);">TỔNG CỘNG</td>
      <td></td>
      <td style="text-align:right; font-weight:bold;" class="font-numeric">${totOD > 0 ? formatVND(totOD).replace('đ', '') : '-'}</td>
      <td style="text-align:right; font-weight:bold;" class="font-numeric">${totOC > 0 ? formatVND(totOC).replace('đ', '') : '-'}</td>
      <td style="text-align:right; color:var(--color-primary); font-weight:bold;" class="font-numeric">${totDT > 0 ? formatVND(totDT).replace('đ', '') : '-'}</td>
      <td style="text-align:right; color:var(--color-warning); font-weight:bold;" class="font-numeric">${totCT > 0 ? formatVND(totCT).replace('đ', '') : '-'}</td>
      <td style="text-align:right; font-weight:bold; color:var(--color-success);" class="font-numeric">${totCD > 0 ? formatVND(totCD).replace('đ', '') : '-'}</td>
      <td style="text-align:right; font-weight:bold; color:var(--color-warning);" class="font-numeric">${totCC > 0 ? formatVND(totCC).replace('đ', '') : '-'}</td>
      <td></td>
    `;
    tbody.appendChild(trTot);

    pageItems.forEach(g => {
      const groupIndex = debtsGroupedRowsForClick.push(g) - 1;
      const countBadge = g.childIds.length > 1
        ? `<span style="display:inline-block; background:var(--color-primary); color:#fff; border-radius:9px; padding:1px 8px; font-size:11px; font-weight:700; margin-left:6px;">${g.childIds.length} mã</span>`
        : '';
      const tr = document.createElement('tr');
      tr.className = 'clickable-row';
      tr.innerHTML = `
        <td style="font-weight:600;">
          <a href="#" onclick="viewGroupedPartnerLedgerAt(${groupIndex}); return false;" style="color:inherit; text-decoration:underline; cursor:pointer;">${escapeDebtAuditText(g.name)}</a>
          ${countBadge}
        </td>
        <td style="text-align:center;">
          <button onclick="toggleGroupChildren(this)" style="font-size:11px; padding:2px 8px; border:1px solid var(--border-color); border-radius:4px; background:var(--bg-secondary); cursor:pointer; color:var(--text-secondary);">Xem mã</button>
          <div class="group-children" style="display:none; margin-top:6px; font-size:11px; color:var(--text-muted); line-height:1.7;">${g.childNames.map(id => `<span style='display:block;'>• ${escapeDebtAuditText(id)}</span>`).join('')}</div>
        </td>
        <td style="text-align:right; font-weight:500;" class="font-numeric">${g.openingDebit > 0 ? formatVND(g.openingDebit).replace('đ', '') : '-'}</td>
        <td style="text-align:right; font-weight:500;" class="font-numeric">${g.openingCredit > 0 ? formatVND(g.openingCredit).replace('đ', '') : '-'}</td>
        <td style="text-align:right; color:var(--color-primary); font-weight:500;" class="font-numeric">${g.debitTrans > 0 ? formatVND(g.debitTrans).replace('đ', '') : '-'}</td>
        <td style="text-align:right; color:var(--color-warning); font-weight:500;" class="font-numeric">${g.creditTrans > 0 ? formatVND(g.creditTrans).replace('đ', '') : '-'}</td>
        <td style="text-align:right; font-weight:700;" class="font-numeric ${g.closingDebit > 0 ? 'text-success' : ''}">${g.closingDebit > 0 ? formatVND(g.closingDebit).replace('đ', '') : '-'}</td>
        <td style="text-align:right; font-weight:700;" class="font-numeric ${g.closingCredit > 0 ? 'text-warning' : ''}">${g.closingCredit > 0 ? formatVND(g.closingCredit).replace('đ', '') : '-'}</td>
        <td style="text-align:center;">
          <button class="btn btn-secondary btn-sm" onclick="viewGroupedPartnerLedgerAt(${groupIndex})" style="padding:2px 8px;">Xem Sổ</button>
        </td>
      `;
      tbody.appendChild(tr);
    });
  }

  // Phân trang
  if (paginEl) {
    if (totalPages <= 1) {
      paginEl.style.display = 'none';
    } else {
      paginEl.style.display = 'flex';
      let html = `<span style="font-size:12px; color:var(--text-secondary); font-weight:500;">Hiển thị ${startIdx + 1}–${Math.min(startIdx + perPage, total)} của ${total}</span><div style="display:flex; gap:4px; align-items:center;">`;
      html += `<button class="btn btn-secondary btn-sm" onclick="changeDebtsGroupedPage(1)" ${debtsGroupedPage === 1 ? 'disabled' : ''} style="padding:4px 10px; font-size:12px;">« Đầu</button>`;
      html += `<button class="btn btn-secondary btn-sm" onclick="changeDebtsGroupedPage(${debtsGroupedPage - 1})" ${debtsGroupedPage === 1 ? 'disabled' : ''} style="padding:4px 10px; font-size:12px;">‹ Trước</button>`;
      const sp = Math.max(1, debtsGroupedPage - 2), ep = Math.min(totalPages, debtsGroupedPage + 2);
      for (let p = sp; p <= ep; p++) {
        html += `<button class="btn ${p === debtsGroupedPage ? 'btn-success' : 'btn-secondary'} btn-sm" onclick="changeDebtsGroupedPage(${p})" style="padding:4px 10px; font-size:12px; font-weight:${p === debtsGroupedPage ? '800' : 'normal'};">${p}</button>`;
      }
      html += `<button class="btn btn-secondary btn-sm" onclick="changeDebtsGroupedPage(${debtsGroupedPage + 1})" ${debtsGroupedPage === totalPages ? 'disabled' : ''} style="padding:4px 10px; font-size:12px;">Sau ›</button>`;
      html += `<button class="btn btn-secondary btn-sm" onclick="changeDebtsGroupedPage(${totalPages})" ${debtsGroupedPage === totalPages ? 'disabled' : ''} style="padding:4px 10px; font-size:12px;">Cuối »</button>`;
      html += `</div>`;
      paginEl.innerHTML = html;
    }
  }
}

function changeDebtsGroupedPage(p) {
  debtsGroupedPage = p;
  renderDebtsGroupedTable();
}

function toggleGroupChildren(btn) {
  const div = btn.nextElementSibling;
  if (!div) return;
  if (div.style.display === 'none') {
    div.style.display = 'block';
    btn.textContent = 'Ẩn mã';
  } else {
    div.style.display = 'none';
    btn.textContent = 'Xem mã';
  }
}

function debtsTabSupportsBatchDelete() {
  return currentDebtsViewTab === "project" || currentDebtsViewTab === "supplier";
}

function clearDebtCheckboxSelection() {
  document.querySelectorAll(".debt-checkbox").forEach((cb) => { cb.checked = false; });
  const master = document.getElementById("check-all-debts");
  if (master) master.checked = false;
}

// Chuyển giữa 4 tab trong màn hình Công nợ
function switchDebtsViewTab(tabName) {
  currentDebtsViewTab = tabName;
  clearDebtCheckboxSelection();

  // All tab containers and buttons
  const tabs = ['overview', 'project', 'company', 'partner', 'individual', 'supplier']; // keep individual for backward-compat hide
  tabs.forEach(t => {
    const container = document.getElementById(`debts-by-${t}-container`);
    const btn = document.getElementById(`debts-tab-btn-${t}`);
    if (container) container.style.display = 'none';
    if (btn) {
      btn.style.borderBottom = '3px solid transparent';
      btn.style.background = 'transparent';
      btn.style.color = 'var(--text-secondary)';
    }
  });

  const actualContainerId = (tabName === 'supplier') ? 'debts-by-project-container' : `debts-by-${tabName}-container`;
  const activeContainer = document.getElementById(actualContainerId);
  const activeBtn = document.getElementById(`debts-tab-btn-${tabName}`);
  if (activeContainer) activeContainer.style.display = '';
  if (activeBtn) {
    activeBtn.style.borderBottom = '3px solid var(--color-primary)';
    activeBtn.style.background = 'var(--bg-secondary)';
    activeBtn.style.color = 'var(--color-primary)';
  }

  filterDebts();
  updateBatchDebtsUI();
  if (typeof saveUserPrefs === "function") {
    saveUserPrefs({ debtsViewTab: tabName });
  }
}

// Xem sổ chi tiết gộp: lấy chứng từ từ tất cả các mã cùng tên đối tác
// Dòng của tab "Theo Đối tác" đang hiển thị; nút mở sổ dùng chỉ số thay vì nhúng tên vào onclick.
let debtsGroupedRowsForClick = [];

function viewGroupedPartnerLedgerAt(index) {
  const g = debtsGroupedRowsForClick[index];
  if (g) viewGroupedPartnerLedger(g.name, g.childIds);
}

function viewGroupedPartnerLedger(partnerName, childIds) {
  activeLedgerExplicitGroupIds = Array.isArray(childIds) ? childIds.slice() : null;
  const normalizedName = typeof getPartnerGroupKey === "function"
    ? getPartnerGroupKey(partnerName || "")
    : (partnerName || '').trim().toLowerCase().replace(/\s+/g, ' ');

  // Phải dùng cùng khóa chuẩn hóa với calculatePartnerDebtsGrouped(). Nếu dùng
  // so sánh tên tuyệt đối, các nhóm đã bỏ tiền tố/mã hậu tố sẽ mở ra sổ rỗng.
  const explicitIds = activeLedgerExplicitGroupIds ? new Set(activeLedgerExplicitGroupIds) : null;
  const matchingPartners = state.partners.filter(p => {
    if (explicitIds) return explicitIds.has(p.id);
    const key = typeof getPartnerGroupKey === "function"
      ? getPartnerGroupKey(p.name || "")
      : (p.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    return key === normalizedName;
  });
  if (matchingPartners.length === 0) return;
  activeLedgerMatchingIds = new Set(matchingPartners.map(p => p.id));

  const has131 = matchingPartners.some(p => p.type !== "supplier");
  const has331 = matchingPartners.some(p => p.type === "supplier");
  const primaryType = inferPartnerDebtRole(
    matchingPartners.find(p => p.type === "both") ? "both" : (matchingPartners.find(p => p.type !== "supplier") ? "customer" : "supplier"),
    has131,
    has331
  );

  const { fromDate, toDate } = getDebtDateRange();

  // Tính tổng số dư đầu kỳ gộp tại fromDate
  const ledger = calculatePartnerDebtLedger(matchingPartners, fromDate, toDate, primaryType);
  const { openingVal, debitSum, creditSum, ledgerEntries, closingVal } = ledger;
  const openingText = ledger.role === "supplier"
    ? (openingVal >= 0 ? `${formatVND(openingVal)} (Có)` : `${formatVND(-openingVal)} (Nợ)`)
    : (openingVal >= 0 ? `${formatVND(openingVal)} (Nợ)` : `${formatVND(-openingVal)} (Có)`);

  // Cập nhật tiêu đề modal
  const idList = matchingPartners.map(p => p.id).join(', ');
  let subtitle = `Đối tác: ${partnerName} | ${matchingPartners.length} mã: ${idList.length > 80 ? idList.slice(0, 80) + '...' : idList}`;
  if (fromDate || toDate) {
    const formatD = (dStr) => {
      if (!dStr) return "";
      const pt = dStr.split("-");
      return `${pt[2]}/${pt[1]}/${pt[0]}`;
    };
    subtitle += ` | Kỳ: ${fromDate ? 'Từ ' + formatD(fromDate) : ''} ${toDate ? 'Đến ' + formatD(toDate) : ''}`;
  }

  document.getElementById('partner-ledger-subtitle').innerText = subtitle;
  document.getElementById('partner-ledger-opening').innerText = openingText;

  const tbody = document.getElementById('partner-ledger-table-body');
  tbody.innerHTML = '';

  // Thu thập tất cả chứng từ từ các mã con
  if (ledgerEntries.length === 0) {
    renderEmptyState(tbody, 7, 'Không có giao dịch phát sinh công nợ trong kỳ', 'Chọn kỳ khác hoặc kiểm tra chứng từ phát sinh');
  } else {
    ledgerEntries.forEach(le => {
      const tr = document.createElement('tr');
      const escapedViewId = escapeHtmlAttr(le.id);
      const originalVoucher = state.vouchers.find(x => x.id === le.id);
      const vType = originalVoucher ? originalVoucher.type : '';
      tr.className = 'clickable-row';
      tr.setAttribute('data-type', 'voucher');
      tr.setAttribute('data-subtype', vType);
      tr.setAttribute('data-id', escapeHtmlAttr(le.id));
      // Hiển thị mã đối tác con nếu có nhiều mã
      const partnerIdNote = matchingPartners.length > 1
        ? ` <span style="font-size:11px; color:var(--text-muted); font-style:italic;">[${escapeDebtAuditText(le.partnerId)}]</span>`
        : '';
      tr.innerHTML = `
        <td>${formatDateDisplay(le.date)}</td>
        <td><a href="#" onclick="closeModal('modal-view-partner-ledger'); viewVoucher('${escapedViewId}'); return false;" style="font-weight:bold; color:var(--color-primary);">${escapeDebtAuditText(le.id)}</a>${partnerIdNote}</td>
        <td>${escapeDebtAuditText(le.desc)}</td>
        <td style="text-align:center; font-weight:700;">${le.offsetAccount}</td>
        <td style="text-align:right; font-weight:500;">${le.debit > 0 ? formatVND(le.debit).replace('đ', '') : '-'}</td>
        <td style="text-align:right; font-weight:500;">${le.credit > 0 ? formatVND(le.credit).replace('đ', '') : '-'}</td>
      `;
      tbody.appendChild(tr);
    });
  }

  // Tính số dư cuối kỳ gộp (role 'both' dùng công thức customer, khớp với openingVal ở trên)
  const closingText = formatLedgerClosingText(ledger);

  appendLedgerBalanceColumn(tbody, ledgerEntries, openingVal, ledger.role);
  document.getElementById('partner-ledger-closing').innerText = closingText;

  // Sử dụng lại môđan sẵn có
  activePartnerIdForLedger = matchingPartners[0].id;
  activePartnerNameForGroupedLedger = partnerName;
  activeLedgerCombined = false;
  activeLedgerTargetId = "";
  const projTabsDiv = document.getElementById('partner-ledger-projects-tabs');
  if (projTabsDiv) projTabsDiv.style.display = 'none';
  switchPartnerLedgerTab('entries');
  openModal('modal-view-partner-ledger');
}

/**
 * Xem sổ chi tiết gộp theo danh sách mã đối tác (không cần match tên).
 * Dùng cho tab Công Ty khi mỗi nhóm công ty có nhiều mã đối tác.
 */
function viewLedgerByIds(partnerIds, groupName) {
  const matchingIds = new Set(partnerIds);
  const matchingPartners = (state.partners || []).filter(p => matchingIds.has(p.id));
  if (matchingPartners.length === 0) {
    showToast('Không tìm thấy đối tác nào trong nhóm này.', 'warning');
    return;
  }
  activeLedgerMatchingIds = new Set(matchingPartners.map(p => p.id));
  activeLedgerExplicitGroupIds = Array.from(activeLedgerMatchingIds);

  const primaryType = matchingPartners.find(p => p.type !== 'supplier') ? 'customer' : 'supplier';
  const { fromDate, toDate } = getDebtDateRange();

  // Tính tổng số dư đầu kỳ
  const ledger = calculatePartnerDebtLedger(matchingPartners, fromDate, toDate, primaryType);
  const { openingVal, debitSum, creditSum, ledgerEntries, closingVal } = ledger;
  const openingText = ledger.role === 'customer'
    ? (openingVal >= 0 ? `${formatVND(openingVal)} (Nợ)` : `${formatVND(-openingVal)} (Có)`)
    : (openingVal >= 0 ? `${formatVND(openingVal)} (Có)` : `${formatVND(-openingVal)} (Nợ)`);

  const idList = matchingPartners.map(p => p.id).join(', ');
  let subtitle = `Công ty: ${groupName} | ${matchingPartners.length} mã: ${idList.length > 100 ? idList.slice(0, 100) + '...' : idList}`;
  if (fromDate || toDate) {
    const fmtD = s => { if (!s) return ''; const pt = s.split('-'); return `${pt[2]}/${pt[1]}/${pt[0]}`; };
    subtitle += ` | Kỳ: ${fromDate ? 'Từ ' + fmtD(fromDate) : ''} ${toDate ? 'Đến ' + fmtD(toDate) : ''}`;
  }

  document.getElementById('partner-ledger-subtitle').innerText = subtitle;
  document.getElementById('partner-ledger-opening').innerText = openingText;

  const tbody = document.getElementById('partner-ledger-table-body');
  tbody.innerHTML = '';

  if (ledgerEntries.length === 0) {
    renderEmptyState(tbody, 7, 'Không có giao dịch phát sinh công nợ trong kỳ', 'Chọn kỳ khác hoặc kiểm tra chứng từ phát sinh');
  } else {
    ledgerEntries.forEach(le => {
      const tr2 = document.createElement('tr');
      const escapedViewId = escapeHtmlAttr(le.id);
      const originalVoucher = state.vouchers.find(x => x.id === le.id);
      const vType = originalVoucher ? originalVoucher.type : '';
      tr2.className = 'clickable-row';
      tr2.setAttribute('data-type', 'voucher');
      tr2.setAttribute('data-subtype', vType);
      tr2.setAttribute('data-id', escapedViewId);
      const partnerNote = matchingPartners.length > 1
        ? ` <span style="font-size:11px; color:var(--text-muted); font-style:italic;">[${escapeDebtAuditText(le.partnerId)}]</span>` : '';
      tr2.innerHTML = `
        <td>${formatDateDisplay(le.date)}</td>
        <td><a href="#" onclick="closeModal('modal-view-partner-ledger'); viewVoucher('${escapedViewId}'); return false;" style="font-weight:bold; color:var(--color-primary);">${escapeDebtAuditText(le.id)}</a>${partnerNote}</td>
        <td>${escapeDebtAuditText(le.desc)}</td>
        <td style="text-align:center; font-weight:700;">${le.offsetAccount}</td>
        <td style="text-align:right; font-weight:500;">${le.debit > 0 ? formatVND(le.debit).replace('đ', '') : '-'}</td>
        <td style="text-align:right; font-weight:500;">${le.credit > 0 ? formatVND(le.credit).replace('đ', '') : '-'}</td>
      `;
      tbody.appendChild(tr2);
    });
  }

  const closingText = formatLedgerClosingText(ledger);
  appendLedgerBalanceColumn(tbody, ledgerEntries, openingVal, ledger.role);
  document.getElementById('partner-ledger-closing').innerText = closingText;

  const parent = matchingPartners.find(p => p.type === 'enterprise');
  activePartnerIdForLedger = parent ? parent.id : matchingPartners[0].id;
  activePartnerNameForGroupedLedger = groupName;
  activeLedgerCombined = true;
  activeLedgerTargetId = parent ? parent.id : matchingPartners[0].id;
  // Sổ công ty không dùng dropdown công trình: ẩn dropdown còn sót từ sổ đã mở trước đó
  const projTabsDiv = document.getElementById('partner-ledger-projects-tabs');
  if (projTabsDiv) projTabsDiv.style.display = 'none';
  switchPartnerLedgerTab('entries');
  openModal('modal-view-partner-ledger');
}


let currentPartnerLedgerTab = "entries";
let activePartnerIdForLedger = "";
let activeLedgerCombined = false;
let activeLedgerTargetId = "";

function viewPartnerLedger(partnerId) {
  activeLedgerExplicitGroupIds = null;
  let p = state.partners.find(item => item.id === partnerId);
  if (!p) {
    viewUnmatchedPartnerLedger();
    return;
  }

  activePartnerIdForLedger = partnerId;
  activePartnerNameForGroupedLedger = "";

  let parentEnterprise = null;
  let projects = [];

  if (p.type === 'enterprise') {
    parentEnterprise = p;
    projects = state.partners.filter(item => item.type === 'project' && item.parentId === p.id);
  } else if (p.type === 'project') {
    parentEnterprise = state.partners.find(item => item.id === p.parentId);
    if (parentEnterprise) {
      projects = state.partners.filter(item => item.type === 'project' && item.parentId === parentEnterprise.id);
    }
  }

  const projTabsDiv = document.getElementById('partner-ledger-projects-tabs');
  if (parentEnterprise && projects.length > 0) {
    if (projTabsDiv) {
      projTabsDiv.style.display = 'flex';
      projTabsDiv.style.alignItems = 'center';

      let optionsHTML = `
        <option value="combined:${parentEnterprise.id}">Tổng hợp (Tất cả công trình)</option>
        <option value="direct:${parentEnterprise.id}">Direct (DN mẹ)</option>
      `;

      projects.forEach(proj => {
        optionsHTML += `
          <option value="project:${escapeDebtAuditText(proj.id)}">${escapeDebtAuditText(proj.name)}</option>
        `;
      });

      projTabsDiv.innerHTML = `
        <label style="font-size:12px; font-weight:600; color:var(--text-secondary); margin-right:12px; margin-bottom:0;">Chọn công trình/báo cáo:</label>
        <select id="ledger-project-select" onchange="onLedgerProjectSelectChange(this.value)" style="flex:1; max-width:400px; padding:6px 12px; font-size:13px; border-radius:var(--radius-sm); border:1px solid var(--border-color); background:var(--bg-secondary); color:var(--text-primary); cursor:pointer; font-weight:600;">
          ${optionsHTML}
        </select>
      `;
    }

    const initialTargetId = p.id;
    const initialCombined = (p.type === 'enterprise');
    switchLedgerProjectTarget(initialTargetId, initialCombined);
  } else {
    if (projTabsDiv) projTabsDiv.style.display = 'none';
    activeLedgerCombined = false;
    activeLedgerTargetId = partnerId;
    renderLedgerForTarget(partnerId, false);
  }

  switchPartnerLedgerTab("entries");
  openModal("modal-view-partner-ledger");
}

window.onLedgerProjectSelectChange = function (value) {
  const parts = value.split(':');
  const type = parts[0];
  const id = parts[1];
  switchLedgerProjectTarget(id, type === 'combined');
};

window.switchLedgerProjectTarget = function (targetId, isCombined) {
  activeLedgerCombined = isCombined;
  activeLedgerTargetId = targetId;

  // Sync dropdown value if needed
  const selectEl = document.getElementById('ledger-project-select');
  if (selectEl) {
    const targetVal = isCombined ? `combined:${targetId}` : `project:${targetId}`;
    const directVal = `direct:${targetId}`;

    for (const opt of selectEl.options) {
      if (opt.value === targetVal || opt.value === directVal) {
        selectEl.value = opt.value;
        break;
      }
    }
  }

  renderLedgerForTarget(targetId, isCombined);
};

function renderLedgerForTarget(targetId, isCombined) {
  const p = state.partners.find(item => item.id === targetId);
  if (!p) return;

  const { fromDate, toDate } = getDebtDateRange();

  let matchingPartners = [];
  if (isCombined) {
    matchingPartners.push(p);
    const childProjects = state.partners.filter(item => item.type === 'project' && item.parentId === p.id);
    matchingPartners.push(...childProjects);
  } else {
    matchingPartners.push(p);
  }
  const matchingIds = new Set(matchingPartners.map(item => item.id));
  const primaryType = inferPartnerDebtRole(p.type, p.type !== "supplier", p.type === "supplier" || p.type === "both");
  activeLedgerMatchingIds = matchingIds;
  const ledger = calculatePartnerDebtLedger(matchingPartners, fromDate, toDate, primaryType);

  let openingVal = ledger.openingVal;
  let openingText = "";
  if (ledger.role === "supplier") {
    openingText = openingVal >= 0 ? `${formatVND(openingVal)} (Có)` : `${formatVND(-openingVal)} (Nợ)`;
  } else {
    openingText = openingVal >= 0 ? `${formatVND(openingVal)} (Nợ)` : `${formatVND(-openingVal)} (Có)`;
  }

  let subtitle = isCombined
    ? `Doanh nghiệp: ${p.name} [Tổng hợp ${matchingPartners.length} công trình]`
    : `Đối tác: ${p.id} - ${p.name} | Loại: ${p.type === 'project' ? 'Công trình' : (p.type === 'enterprise' ? 'Doanh nghiệp' : (p.type === 'supplier' ? 'Nhà cung cấp' : 'Khách lẻ'))}`;

  if (fromDate || toDate) {
    const formatD = (dStr) => {
      if (!dStr) return "";
      const pt = dStr.split("-");
      return `${pt[2]}/${pt[1]}/${pt[0]}`;
    };
    subtitle += ` | Kỳ: ${fromDate ? 'Từ ' + formatD(fromDate) : ''} ${toDate ? 'Đến ' + formatD(toDate) : ''}`;
  }

  document.getElementById("partner-ledger-subtitle").innerText = subtitle;
  document.getElementById("partner-ledger-opening").innerText = openingText;

  const tbody = document.getElementById("partner-ledger-table-body");
  tbody.innerHTML = "";

  const { ledgerEntries } = ledger;

  if (ledgerEntries.length === 0) {
    renderEmptyState(tbody, 7, 'Không có giao dịch phát sinh công nợ trong kỳ', 'Chọn kỳ khác hoặc kiểm tra chứng từ phát sinh');
  } else {
    ledgerEntries.forEach(le => {
      const tr = document.createElement("tr");

      let viewId = le.id;
      let displayId = le.id;

      if (le.id.startsWith("PT") || le.id.startsWith("PC") || le.credit > 0) {
        const relatedSales = findRelatedSalesVoucher(le.id, le.desc, le.partnerId, le.credit || le.debit);
        if (relatedSales) {
          viewId = relatedSales.id;
          displayId = `${le.id} (${relatedSales.id})`;
        }
      }

      const escapedViewId = escapeHtmlAttr(viewId);
      const originalVoucher = state.vouchers.find(x => x.id === le.id);
      const vType = originalVoucher ? originalVoucher.type : "";

      tr.className = "clickable-row";
      tr.setAttribute("data-type", "voucher");
      tr.setAttribute("data-subtype", vType);
      tr.setAttribute("data-id", escapeHtmlAttr(le.id));

      const partnerNote = isCombined ? ` <span style="font-size:11px; color:var(--text-muted); font-style:italic;">[${escapeDebtAuditText(le.partnerId)}]</span>` : '';

      tr.innerHTML = `
        <td>${formatDateDisplay(le.date)}</td>
        <td><a href="#" onclick="closeModal('modal-view-partner-ledger'); viewVoucher('${escapedViewId}'); return false;" style="font-weight:bold; color:var(--color-primary);">${escapeDebtAuditText(displayId)}</a>${partnerNote}</td>
        <td>${escapeDebtAuditText(le.desc)}</td>
        <td style="text-align:center; font-weight:700;">${le.offsetAccount}</td>
        <td style="text-align:right; font-weight:500;">${le.debit > 0 ? formatVND(le.debit).replace("đ", "") : "-"}</td>
        <td style="text-align:right; font-weight:500;">${le.credit > 0 ? formatVND(le.credit).replace("đ", "") : "-"}</td>
      `;
      tbody.appendChild(tr);
    });
  }

  let closingVal = ledger.closingVal;
  const closingText = formatLedgerClosingText(ledger);

  appendLedgerBalanceColumn(tbody, ledgerEntries, openingVal, ledger.role);
  document.getElementById("partner-ledger-closing").innerText = closingText;

  renderLedgerOrdersForTarget(matchingIds);
}

function renderLedgerOrdersForTarget(matchingIds) {
  const tbody = document.getElementById("partner-ledger-orders-body");
  if (!tbody) return;
  tbody.innerHTML = "";

  const { fromDate, toDate } = getDebtDateRange();
  let salesVouchers = state.vouchers.filter(v => v.type === "sales" && matchingIds.has(v.partnerId || ""));
  if (fromDate) salesVouchers = salesVouchers.filter(v => v.date >= fromDate);
  if (toDate) salesVouchers = salesVouchers.filter(v => v.date <= toDate);

  if (salesVouchers.length === 0) {
    renderEmptyState(tbody, 6, 'Không có đơn hàng nào trong kỳ', 'Không có đơn hàng công nợ trong khoảng thời gian đã chọn');
  } else {
    salesVouchers.forEach(v => {
      const tr = document.createElement("tr");
      const escapedId = escapeHtmlAttr(v.id);
      ensureRemainingDebt(v);

      tr.innerHTML = `
        <td style="font-weight:bold;"><a href="#" onclick="closeModal('modal-view-partner-ledger'); viewVoucher('${escapedId}'); return false;" style="color:var(--color-primary);">${v.id}</a></td>
        <td>${formatDateDisplay(v.date)}</td>
        <td>${escapeDebtAuditText(v.description || "")}</td>
        <td style="text-align:right;" class="font-numeric">${formatVND(v.totalAmount).replace("đ", "")}</td>
        <td style="text-align:right; font-weight:700; color:var(--color-warning);" class="font-numeric">${formatVND(v.remainingDebt).replace("đ", "")}</td>
        <td style="text-align:center;">
          <button class="btn btn-secondary btn-sm" onclick="promptEditOrderDebt('${escapedId}')" style="padding: 2px 6px; font-size:11px;">Sửa nợ</button>
          <button class="btn btn-secondary btn-sm" onclick="editOrderFromLedger('${escapedId}', 'sales')" style="padding: 2px 6px; font-size:11px;">Sửa đơn</button>
        </td>
      `;
      tbody.appendChild(tr);
    });
  }
}

async function exportPartnerDebtExcel(partnerId) {
  if (typeof XLSX === "undefined") {
    showToast("Thư viện SheetJS chưa được nạp!", "danger");
    return;
  }

  let p = state.partners.find(item => item.id === partnerId);
  if (!p) {
    showToast("Không tìm thấy đối tác này!", "danger");
    return;
  }

  try {
    // 1. Đúng tập mã của sổ đang mở (nhóm theo tên, công ty, công trình hoặc một mã)
    let matchingPartners = getActiveLedgerPartners();
    p = pickLedgerAddressee(matchingPartners, p);
    if (matchingPartners.length === 0) {
      matchingPartners = [p];
    }
    const primaryType = matchingPartners.find(item => item.type !== 'supplier') ? 'customer' : 'supplier';

    const { fromDate, toDate } = getDebtDateRange();

    const ledger = calculatePartnerDebtLedger(matchingPartners, fromDate, toDate, primaryType);
    const { openingVal, debitSum, creditSum, ledgerEntries, closingVal } = ledger;

    // Determine min/max dates
    const pad = (n) => n.toString().padStart(2, '0');
    const formatD = (dStr) => {
      if (!dStr) return "";
      const pt = dStr.split("-");
      return `${pt[2]}/${pt[1]}/${pt[0]}`;
    };

    let fromDateStr = fromDate ? formatD(fromDate) : "01/01/2026";
    let toDateStr = toDate ? formatD(toDate) : formatDateDisplay(new Date());

    if (!fromDate && ledgerEntries.length > 0) {
      const dates = ledgerEntries.map(e => new Date(e.date));
      const minDate = new Date(Math.min(...dates));
      fromDateStr = `${pad(minDate.getDate())}/${pad(minDate.getMonth() + 1)}/${minDate.getFullYear()}`;
    }
    if (!toDate && ledgerEntries.length > 0) {
      const dates = ledgerEntries.map(e => new Date(e.date));
      const maxDate = new Date(Math.max(...dates));
      toDateStr = `${pad(maxDate.getDate())}/${pad(maxDate.getMonth() + 1)}/${maxDate.getFullYear()}`;
    }

    // =========================================================
    // 2. BUILD WORKBOOK FROM SCRATCH (clean 5-column layout)
    // Columns: A=Ngày, B=Số CT, C=Diễn giải, D=Số tiền, E=Số dư
    // =========================================================
    const wb = XLSX.utils.book_new();
    const ws = {};
    const merges = [];

    // --- Style presets ---
    const fontTitle = { name: "Times New Roman", sz: 14, bold: true };
    const fontSubtitle = { name: "Times New Roman", sz: 11, italic: true };
    const fontCompany = { name: "Times New Roman", sz: 12, bold: true };
    const fontAddr = { name: "Times New Roman", sz: 10 };
    const fontNormal = { name: "Times New Roman", sz: 11 };
    const fontBold = { name: "Times New Roman", sz: 11, bold: true };
    const fontItalic = { name: "Times New Roman", sz: 11, italic: true };
    const fontHeader = { name: "Times New Roman", sz: 11, bold: true, color: { rgb: "FFFFFF" } };
    const alignCenter = { horizontal: "center", vertical: "center" };
    const alignLeft = { horizontal: "left", vertical: "center" };
    const alignRight = { horizontal: "right", vertical: "center" };
    const alignCenterWrap = { horizontal: "center", vertical: "center", wrapText: true };
    const thinBorder = { style: "thin", color: { rgb: "999999" } };
    const border4 = { top: thinBorder, bottom: thinBorder, left: thinBorder, right: thinBorder };
    const headerBg = { patternType: "solid", fgColor: { rgb: "2F5496" } };
    const headerBorder = {
      top: { style: "thin", color: { rgb: "1F3864" } },
      bottom: { style: "thin", color: { rgb: "1F3864" } },
      left: { style: "thin", color: { rgb: "1F3864" } },
      right: { style: "thin", color: { rgb: "1F3864" } }
    };
    const altRowBg = { patternType: "solid", fgColor: { rgb: "F2F7FB" } };

    // Helper to set cell
    const setCell = (ref, v, t, style, z) => {
      ws[ref] = { v, t, s: style };
      if (z) ws[ref].z = z;
    };

    let row = 0; // 0-indexed

    // --- ROW 0: Company Name ---
    setCell("A1", "CÔNG TY CỔ PHẦN SX VÀ ĐT PHÁT TRIỂN RẠNG ĐÔNG", "s",
      { font: fontCompany, alignment: alignCenter });
    merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: 4 } });

    // --- ROW 1: Sub Title / Trung tâm ---
    setCell("A2", "TRUNG TÂM PP BẢO HÀNH–MÁY NƯỚC NÓNG NLMT SOLARKYO", "s",
      { font: fontCompany, alignment: alignCenter });
    merges.push({ s: { r: 1, c: 0 }, e: { r: 1, c: 4 } });

    // --- ROW 2: Address ---
    setCell("A3", "Địa chỉ: 255 Trương Công Định, Phường Vũng Tàu, Thành Phố Hồ Chí Minh", "s",
      { font: fontAddr, alignment: alignCenter });
    merges.push({ s: { r: 2, c: 0 }, e: { r: 2, c: 4 } });

    // --- ROW 3: Tel/Hotline ---
    setCell("A4", "Tel: 0254.3543551 – Hotline: 0913 693 485 - 0913 128 074", "s",
      { font: fontAddr, alignment: alignCenter });
    merges.push({ s: { r: 3, c: 0 }, e: { r: 3, c: 4 } });

    // --- ROW 4: blank ---

    // --- ROW 5: Title ---
    setCell("A6", "THÔNG BÁO CÔNG NỢ", "s",
      { font: fontTitle, alignment: alignCenter });
    merges.push({ s: { r: 5, c: 0 }, e: { r: 5, c: 4 } });

    // --- ROW 6: Print date ---
    setCell("A7", `Ngày in: ${formatDateDisplay(new Date())}`, "s",
      { font: fontSubtitle, alignment: alignCenter });
    merges.push({ s: { r: 6, c: 0 }, e: { r: 6, c: 4 } });

    // --- ROW 7: blank ---

    // --- ROW 8: Kính gửi + Kỳ ---
    setCell("A9", "Kính gửi:", "s", { font: fontBold, alignment: alignLeft });
    setCell("D9", `Kỳ: Từ ngày ${fromDateStr} đến ngày ${toDateStr}`, "s",
      { font: fontNormal, alignment: alignRight });
    merges.push({ s: { r: 8, c: 3 }, e: { r: 8, c: 4 } });

    // --- ROW 9: Đơn vị ---
    const idList = matchingPartners.map(item => item.id).join(', ');
    const unitText = `${p.name} (${idList})`;
    const address = matchingPartners.map(item => item.address).filter(Boolean)[0] || p.address || "";

    setCell("A10", `Đơn vị: ${unitText}`, "s",
      { font: fontNormal, alignment: alignLeft });
    merges.push({ s: { r: 9, c: 0 }, e: { r: 9, c: 2 } });

    // --- ROW 10: Địa chỉ + Số dư cuối kỳ ---
    setCell("A11", `Địa chỉ: ${address}`, "s",
      { font: fontNormal, alignment: alignLeft });
    merges.push({ s: { r: 10, c: 0 }, e: { r: 10, c: 2 } });
    setCell("D11", "Số dư cuối kỳ:", "s",
      { font: fontBold, alignment: alignRight });
    setCell("E11", closingVal, "n",
      { font: { name: "Times New Roman", sz: 12, bold: true, color: { rgb: "C00000" } }, alignment: alignRight }, '#,##0');

    // --- ROW 11: MST + Số dư đầu kỳ ---
    setCell("A12", `Mã số thuế: ${p.taxCode || ""}`, "s",
      { font: fontNormal, alignment: alignLeft });
    merges.push({ s: { r: 11, c: 0 }, e: { r: 11, c: 2 } });
    setCell("D12", "Số dư đầu kỳ:", "s",
      { font: fontNormal, alignment: alignRight });
    setCell("E12", openingVal, "n",
      { font: fontBold, alignment: alignRight }, '#,##0');

    // --- ROW 12: blank ---

    // --- ROW 13: Table header (row index 13, Excel row 14) ---
    const hdrRow = 13;
    const hdrCols = [
      { col: "A", label: "Ngày", align: alignCenterWrap },
      { col: "B", label: "Số chứng từ", align: alignCenterWrap },
      { col: "C", label: "Diễn giải", align: alignCenterWrap },
      { col: "D", label: "Số tiền", align: alignCenterWrap },
      { col: "E", label: "Số dư", align: alignCenterWrap }
    ];
    hdrCols.forEach(h => {
      const ref = h.col + (hdrRow + 1);
      setCell(ref, h.label, "s", {
        font: fontHeader,
        alignment: h.align,
        fill: headerBg,
        border: headerBorder
      });
    });

    // --- DATA ROWS ---
    let currentBalance = openingVal;
    const dataStartRow = hdrRow + 1; // row index 12

    ledgerEntries.forEach((le, idx) => {
      const r = dataStartRow + idx;
      const excelRow = r + 1;

      let amount = 0;
      if (ledger.role === "customer") {
        amount = le.debit - le.credit;
      } else {
        amount = le.credit - le.debit;
      }
      currentBalance += amount;

      const dVal = new Date(le.date);
      const dateFormatted = `${pad(dVal.getDate())}/${pad(dVal.getMonth() + 1)}/${dVal.getFullYear()}`;

      const isAlt = idx % 2 === 1;
      const rowFill = isAlt ? altRowBg : undefined;

      const makeStyle = (align) => {
        const s = { font: fontNormal, alignment: align, border: border4 };
        if (rowFill) s.fill = rowFill;
        return s;
      };
      const makeStyleBold = (align) => {
        const s = { font: fontBold, alignment: align, border: border4 };
        if (rowFill) s.fill = rowFill;
        return s;
      };

      const subCodeStr = matchingPartners.length > 1 ? ` [${le.partnerId}]` : "";

      setCell("A" + excelRow, dateFormatted, "s", makeStyle(alignCenter));
      setCell("B" + excelRow, le.id + subCodeStr, "s", makeStyle(alignCenter));
      setCell("C" + excelRow, le.desc, "s", makeStyle(alignLeft));
      setCell("D" + excelRow, amount, "n", makeStyle(alignRight), '#,##0;(#,##0);"-"');
      setCell("E" + excelRow, currentBalance, "n", makeStyleBold(alignRight), '#,##0;(#,##0);"-"');
    });

    // --- TOTALS ROW ---
    const totalsRowIdx = dataStartRow + ledgerEntries.length;
    const totalsExcelRow = totalsRowIdx + 1;
    const totalBg = { patternType: "solid", fgColor: { rgb: "D6E4F0" } };
    const totalBorder = {
      top: { style: "medium", color: { rgb: "2F5496" } },
      bottom: { style: "medium", color: { rgb: "2F5496" } },
      left: thinBorder,
      right: thinBorder
    };

    setCell("A" + totalsExcelRow, "", "s", { font: fontBold, fill: totalBg, border: totalBorder });
    setCell("B" + totalsExcelRow, "", "s", { font: fontBold, fill: totalBg, border: totalBorder });
    setCell("C" + totalsExcelRow, "TỔNG CỘNG", "s",
      { font: fontBold, alignment: alignRight, fill: totalBg, border: totalBorder });

    const totalAmount = ledgerEntries.reduce((sum, le) => {
      if (ledger.role === "customer") return sum + le.debit - le.credit;
      return sum + le.credit - le.debit;
    }, 0);
    setCell("D" + totalsExcelRow, totalAmount, "n",
      { font: fontBold, alignment: alignRight, fill: totalBg, border: totalBorder }, '#,##0;(#,##0);"-"');
    setCell("E" + totalsExcelRow, closingVal, "n",
      { font: { name: "Times New Roman", sz: 11, bold: true, color: { rgb: "C00000" } }, alignment: alignRight, fill: totalBg, border: totalBorder }, '#,##0;(#,##0);"-"');

    // --- SIGNATURE SECTION ---
    const sigRow = totalsRowIdx + 3;
    const sigExcelRow = sigRow + 1;
    setCell("D" + sigExcelRow, "Người lập phiếu", "s",
      { font: fontBold, alignment: alignCenter });
    merges.push({ s: { r: sigRow, c: 3 }, e: { r: sigRow, c: 4 } });

    const sigSubRow = sigRow + 1;
    setCell("D" + (sigSubRow + 1), "(Ký, họ tên)", "s",
      { font: fontItalic, alignment: alignCenter });
    merges.push({ s: { r: sigSubRow, c: 3 }, e: { r: sigSubRow, c: 4 } });

    // --- COLUMN WIDTHS ---
    ws['!cols'] = [
      { wch: 14 },  // A: Ngày
      { wch: 16 },  // B: Số chứng từ
      { wch: 50 },  // C: Diễn giải
      { wch: 20 },  // D: Số tiền
      { wch: 22 }   // E: Số dư
    ];

    // --- ROW HEIGHTS ---
    ws['!rows'] = [];
    ws['!rows'][0] = { hpt: 20 }; // Company Name
    ws['!rows'][1] = { hpt: 18 }; // Subtitle / Trung tâm
    ws['!rows'][2] = { hpt: 16 }; // Address
    ws['!rows'][3] = { hpt: 16 }; // Tel/Hotline
    // Title row
    ws['!rows'][5] = { hpt: 26 };
    // Header row
    ws['!rows'][hdrRow] = { hpt: 22 };

    // --- MERGES ---
    ws['!merges'] = merges;

    // --- SHEET RANGE ---
    const lastRow = sigSubRow + 4;
    ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: lastRow, c: 4 } });

    XLSX.utils.book_append_sheet(wb, ws, "Thông báo công nợ");

    // --- SAVE ---
    XLSX.writeFile(wb, `Thong_bao_cong_no_${p.id}.xlsx`);
    showToast(`Đã xuất thông báo công nợ thành công cho đối tác ${p.name}!`, "success");
  } catch (err) {
    console.error(err);
    showToast(`Lỗi xuất thông báo công nợ: ${err.message}`, "danger");
  }
}

function exportCurrentPartnerDebtExcel() {
  if (!activePartnerIdForLedger) {
    showToast("Không tìm thấy đối tác hiện tại!", "danger");
    return;
  }
  exportPartnerDebtExcel(activePartnerIdForLedger);
}

function previewPartnerDebtNotice(partnerId) {
  let p = state.partners.find(item => item.id === partnerId);
  if (!p) {
    showToast("Không tìm thấy đối tác này!", "danger");
    return;
  }

  // Đúng tập mã của sổ đang mở — số tiền trên thông báo phải khớp sổ trên màn hình
  let matchingPartners = getActiveLedgerPartners();
  p = pickLedgerAddressee(matchingPartners, p);
  if (matchingPartners.length === 0) {
    matchingPartners = [p];
  }
  const primaryType = matchingPartners.find(item => item.type !== 'supplier') ? 'customer' : 'supplier';

  const { fromDate, toDate } = getDebtDateRange();

  const ledger = calculatePartnerDebtLedger(matchingPartners, fromDate, toDate, primaryType);
  const { openingVal, debitSum, creditSum, ledgerEntries, closingVal } = ledger;

  // Determine min/max dates
  const getShortDateStr = (dateVal) => {
    if (!dateVal) return "";
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return "";
    const pad = (n) => n.toString().padStart(2, '0');
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear().toString().slice(-2)}`;
  };

  const formatD = (dStr) => {
    if (!dStr) return "";
    const pt = dStr.split("-");
    const yr = pt[0].length === 4 ? pt[0].substring(2, 4) : pt[0];
    return `${pt[2]}/${pt[1]}/${yr}`;
  };

  let fromDateStr = fromDate ? formatD(fromDate) : "01/01/26";
  let toDateStr = toDate ? formatD(toDate) : getShortDateStr(new Date());

  if (!fromDate && ledgerEntries.length > 0) {
    const dates = ledgerEntries.map(e => new Date(e.date));
    const minDate = new Date(Math.min(...dates));
    fromDateStr = getShortDateStr(minDate);
  }
  if (!toDate && ledgerEntries.length > 0) {
    const dates = ledgerEntries.map(e => new Date(e.date));
    const maxDate = new Date(Math.max(...dates));
    toDateStr = getShortDateStr(maxDate);
  }

  const formatDebtAmount = (val) => {
    if (val === undefined || val === null || isNaN(val)) return "0";
    const formatted = new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" }).format(val);
    const clean = formatted.replace(/[₫đ\sVND]/g, '').trim();
    if (val < 0) {
      const absClean = clean.replace('-', '').replace('(', '').replace(')', '');
      return `-${absClean}`;
    }
    return clean;
  };

  const isGrouped = matchingPartners.length > 1 || activePartnerNameForGroupedLedger;
  const idList = matchingPartners.map(item => item.id).join(', ');

  let recipientName = p.name;
  let unitTextValue = `${p.name} (${idList})`;
  let addressText = matchingPartners.map(item => item.address).filter(Boolean)[0] || p.address || "";

  if (isGrouped) {
    recipientName = activePartnerNameForGroupedLedger || p.name;
    unitTextValue = activePartnerNameForGroupedLedger || p.name;
    addressText = ""; // Leave blank for company because there are multiple addresses
  }

  // Số dư in kèm Nợ/Có theo đúng quy tắc của sổ chi tiết (formatLedgerClosingText / appendLedgerBalanceColumn).
  const balanceSide = v => (ledger.role === "supplier" ? (v >= 0 ? "Có" : "Nợ") : (v >= 0 ? "Nợ" : "Có"));
  const formatDebtBalance = v => (Math.abs(Number(v) || 0) < 0.5 ? "0" : `${formatDebtAmount(Math.abs(v))} (${balanceSide(v)})`);
  const closingText = ledger.closingBothSides
    ? `${formatDebtAmount(ledger.closingBothSides.debit)} đ (Nợ 131) / ${formatDebtAmount(ledger.closingBothSides.credit)} đ (Có 331)`
    : `${formatDebtBalance(closingVal)} đ`;

  let tableRowsHtml = "";
  let currentBalance = openingVal;
  ledgerEntries.forEach((le) => {
    let amount = 0;
    if (ledger.role === "customer") {
      amount = le.debit - le.credit;
    } else {
      amount = le.credit - le.debit;
    }
    currentBalance += amount;

    const dateFormatted = getShortDateStr(le.date);

    const subCodeStr = matchingPartners.length > 1
      ? `<br><span style="font-size: 10.5px; color:#555; font-style:italic;">[${escapeDebtAuditText(le.partnerId)}]</span>`
      : "";

    tableRowsHtml += `
      <tr>
        <td style="text-align: center; border: 1px solid #000; padding: 6px;">${dateFormatted}</td>
        <td style="text-align: center; font-family: monospace; font-weight: 500; border: 1px solid #000; padding: 6px;">${escapeDebtAuditText(le.id)}${subCodeStr}</td>
        <td style="border: 1px solid #000; padding: 6px;">${escapeDebtAuditText(le.desc)}</td>
        <td style="text-align: right; font-family: 'Times New Roman', serif; border: 1px solid #000; padding: 6px;" class="font-numeric">${formatDebtAmount(amount)}</td>
        <td style="text-align: right; font-family: 'Times New Roman', serif; font-weight: bold; border: 1px solid #000; padding: 6px;" class="font-numeric">${formatDebtBalance(currentBalance)}</td>
      </tr>
    `;
  });

  if (ledgerEntries.length === 0) {
    tableRowsHtml = `
      <tr>
        <td colspan="5" style="text-align: center; padding: 20px; color: #666; font-style: italic; border: 1px solid #000;">
          Không có phát sinh nghiệp vụ công nợ trong kỳ.
        </td>
      </tr>
    `;
  }

  const printArea = document.getElementById("voucher-print-area");
  if (!printArea) return;

  const receivable = ledger.closingBothSides ? ledger.closingBothSides.debit
    : (ledger.role === "supplier" ? -closingVal : closingVal);
  const debtQrAmount = receivable > 0 ? Math.round(receivable) : 0;
  const debtQrPartnerRef = (isGrouped ? (idList || recipientName) : (p.id || recipientName || "")).toString().trim();
  const debtQrInfo = `TT cong no ${debtQrPartnerRef}`.replace(/\s+/g, " ").substring(0, 80);
  const debtHeaderHtml = typeof renderRdBrandedHeader === "function"
    ? renderRdBrandedHeader(debtQrAmount, true, debtQrInfo)
    : "";

  const content = `
    <div class="printable-voucher debt-notice-voucher" style="font-family: 'Times New Roman', Times, serif; font-size: 13px; color: #000; background-color: #fff; margin: 0 auto; box-sizing: border-box;">

      ${debtHeaderHtml}

      <!-- Title -->
      <div style="text-align: center; margin-bottom: 12px;">
        <div style="font-size: 20px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase;">THÔNG BÁO CÔNG NỢ</div>
        <div style="font-size: 11.5px; font-style: italic; margin-top: 2px;">Ngày in: ${getShortDateStr(new Date())}</div>
      </div>

      <!-- Info -->
      <div class="debt-notice-info-grid">
        <div><strong>Kính gửi:</strong> ${escapeDebtAuditText(recipientName)}</div>
        <div><strong>Kỳ:</strong> Từ ngày ${fromDateStr} đến ngày ${toDateStr}</div>
        
        <div><strong>Đơn vị:</strong> ${escapeDebtAuditText(unitTextValue)}</div>
        <div><strong>Số dư đầu kỳ:</strong> <span style="font-weight: bold;">${formatDebtBalance(openingVal)} đ</span></div>
        
        <div><strong>Địa chỉ:</strong> ${escapeDebtAuditText(addressText)}</div>
        <div><strong>Số dư cuối kỳ:</strong> <span style="font-weight: bold;">${closingText}</span></div>
        
        <div><strong>Mã số thuế:</strong> ${isGrouped ? "" : (p.taxCode || "")}</div>
        <div></div>
      </div>


      <!-- Table -->
      <table class="debt-notice-table" style="width: 100%; border-collapse: collapse; margin-bottom: 10px; font-size: 13px; table-layout: fixed !important;">
        <thead>
          <tr style="background-color: #f3f4f6;">
            <th style="width: 11%; text-align: center;">Ngày</th>
            <th style="width: 14%; text-align: center;">Số CT</th>
            <th style="width: 45%; text-align: left;">D.giải</th>
            <th style="width: 15%; text-align: right;">S.tiền</th>
            <th style="width: 15%; text-align: right;">S.dư</th>
          </tr>
        </thead>
        <tbody>
          ${tableRowsHtml}
        </tbody>
      </table>

      <!-- Footer -->
      <div style="display: flex; justify-content: flex-end; margin-top: 10px; page-break-inside: avoid; break-inside: avoid;">
        <div style="width: 200px; text-align: center; font-size: 13px; page-break-inside: avoid; break-inside: avoid;">
          <strong>Người lập phiếu</strong><br>
          <span style="font-style: italic; font-size: 11.5px; color: #555;">(Ký, họ tên)</span>
          <div style="height: 38px;"></div>
        </div>
      </div>
    </div>
  `;

  printArea.innerHTML = content;
  if (typeof syncVoucherPrintControls === "function") syncVoucherPrintControls();
  if (typeof applyPrintScaleToVoucherRoot === "function") {
    applyPrintScaleToVoucherRoot(printArea);
    requestAnimationFrame(() => {
      applyPrintScaleToVoucherRoot(printArea);
      if (typeof resetVoucherPreviewPage === "function") resetVoucherPreviewPage();
      if (typeof fitVoucherPreviewModal === "function") fitVoucherPreviewModal();
      if (typeof updateVoucherPreviewPagination === "function") updateVoucherPreviewPagination();
      if (typeof applyVoucherPreviewZoom === "function") applyVoucherPreviewZoom();
    });
  }
  const modalTitle = document.getElementById("voucher-preview-title");
  if (modalTitle) {
    modalTitle.innerText = "Xem trước Thông báo Công nợ";
  }
  openModal("modal-view-voucher");
}

function previewCurrentPartnerDebtNotice() {
  if (!activePartnerIdForLedger) {
    showToast("Không tìm thấy đối tác hiện tại!", "danger");
    return;
  }
  previewPartnerDebtNotice(activePartnerIdForLedger);
}

function switchPartnerLedgerTab(tabName) {
  currentPartnerLedgerTab = tabName;
  const btnEntries = document.getElementById("partner-ledger-tab-btn-entries");
  const btnOrders = document.getElementById("partner-ledger-tab-btn-orders");
  const conEntries = document.getElementById("partner-ledger-container-entries");
  const conOrders = document.getElementById("partner-ledger-container-orders");

  if (tabName === "entries") {
    if (btnEntries) {
      btnEntries.classList.add("active");
      btnEntries.style.color = "var(--color-primary)";
      btnEntries.style.fontWeight = "700";
    }
    if (btnOrders) {
      btnOrders.classList.remove("active");
      btnOrders.style.color = "var(--text-secondary)";
      btnOrders.style.fontWeight = "600";
    }
    if (conEntries) conEntries.style.display = "block";
    if (conOrders) conOrders.style.display = "none";
  } else {
    if (btnOrders) {
      btnOrders.classList.add("active");
      btnOrders.style.color = "var(--color-primary)";
      btnOrders.style.fontWeight = "700";
    }
    if (btnEntries) {
      btnEntries.classList.remove("active");
      btnEntries.style.color = "var(--text-secondary)";
      btnEntries.style.fontWeight = "600";
    }
    if (conEntries) conEntries.style.display = "none";
    if (conOrders) conOrders.style.display = "block";
    renderPartnerLedgerOrders();
  }
}

function renderPartnerLedgerOrders() {
  const tbody = document.getElementById("partner-ledger-orders-body");
  if (!tbody) return;
  tbody.innerHTML = "";

  const pId = activePartnerIdForLedger;
  if (pId === UNMATCHED_PARTNER_ID && pinnedUnmatchedDebt) {
    renderLedgerOrdersForTarget(new Set(pinnedUnmatchedDebt.orphanPartnerIds || []));
    return;
  }
  const matchingIds = activeLedgerMatchingIds.size ? activeLedgerMatchingIds : new Set([pId]);
  const { fromDate, toDate } = getDebtDateRange();
  const orders = state.vouchers.filter(v => matchingIds.has(v.partnerId)
    && (!fromDate || v.date >= fromDate) && (!toDate || v.date <= toDate)
    && (v.type === "sales" || v.type === "purchase" || v.type === "purchase_return" || v.type === "sales_return"));

  if (orders.length === 0) {
    renderEmptyState(tbody, 6, 'Không tìm thấy hóa đơn mua/bán nào của đối tác này', 'Đối tác chưa có phát sinh mua/bán trong kỳ');
    return;
  }

  orders.forEach(o => {
    const totalAmt = o.totalAmount || o.amount || 0;
    ensureRemainingDebt(o);

    const tr = document.createElement("tr");
    const escapedOrderId = escapeHtmlAttr(o.id);
    tr.className = "clickable-row";
    tr.setAttribute("data-type", "voucher");
    tr.setAttribute("data-subtype", o.type);
    tr.setAttribute("data-id", escapedOrderId);
    tr.innerHTML = `
      <td><a href="#" onclick="closeModal('modal-view-partner-ledger'); viewVoucher('${escapedOrderId}'); return false;" style="font-weight:bold; color:var(--color-primary);">${escapeDebtAuditText(o.id)}</a></td>
      <td>${formatDateDisplay(o.date)}</td>
      <td>${escapeDebtAuditText(o.description)}</td>
      <td style="text-align:right; font-weight:500;">${formatVND(totalAmt).replace("đ", "")}</td>
      <td style="text-align:right; font-weight:700; color:${o.remainingDebt > 0 ? 'var(--color-warning)' : 'var(--color-success)'};">${formatVND(o.remainingDebt).replace("đ", "")}</td>
      <td style="text-align:center; display:flex; justify-content:center; gap:4px;">
        <button class="btn btn-primary btn-sm" onclick="editOrderFromLedger('${escapedOrderId}', '${o.type}')" style="padding: 2px 8px; font-size: 11px;">Sửa đơn</button>
        <button class="btn btn-secondary btn-sm" onclick="promptEditOrderDebt('${escapedOrderId}')" style="padding: 2px 8px; font-size: 11px;">Sửa nợ</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

function promptEditOrderDebt(voucherId) {
  try {
    console.log("promptEditOrderDebt custom modal called with:", voucherId);
    if (voucherId && voucherId.startsWith("OP-")) {
      const partnerId = voucherId.substring(3);
      promptEditPartnerOpeningDebt(partnerId);
      return;
    }

    const v = state.vouchers.find(x => x.id === voucherId);
    if (!v) {
      console.error("Voucher not found in state.vouchers for ID:", voucherId);
      if (typeof addErrorLog === "function") {
        addErrorLog("promptEditOrderDebt", `Không tìm thấy chứng từ với ID: ${voucherId}`);
      }
      return;
    }

    const totalAmt = v.totalAmount || v.amount || 0;
    ensureRemainingDebt(v);

    // Mở modal sửa công nợ đơn hàng
    document.getElementById("modal-edit-debt-title").innerText = "Chỉnh sửa Công nợ Đơn hàng";
    document.getElementById("edit-debt-target-id").value = voucherId;
    document.getElementById("edit-debt-type").value = "voucher";

    const partnerName = getPartnerNameForVoucher(v);
    document.getElementById("edit-debt-info-text").innerHTML = `
      <strong>Mã hóa đơn:</strong> ${escapeDebtAuditText(v.id)}<br>
      <strong>Đối tác:</strong> ${partnerName}<br>
      <strong>Tổng tiền hóa đơn:</strong> ${formatVND(totalAmt)}
    `;

    document.getElementById("group-edit-debt-voucher").style.display = "block";
    document.getElementById("group-edit-debt-partner").style.display = "none";

    document.getElementById("edit-debt-voucher-value").value = Number(v.remainingDebt || 0).toLocaleString("vi-VN");

    openModal("modal-edit-debt");
  } catch (err) {
    if (typeof addErrorLog === "function") {
      addErrorLog("promptEditOrderDebt", err.message, err);
    }
  }
}

function promptEditPartnerOpeningDebt(partnerId) {
  try {
    console.log("promptEditPartnerOpeningDebt custom modal called with:", partnerId);
    const p = state.partners.find(x => String(x.id) === String(partnerId));
    if (!p) {
      console.error("Partner not found for ID:", partnerId);
      if (typeof addErrorLog === "function") {
        addErrorLog("promptEditPartnerOpeningDebt", `Không tìm thấy đối tác với mã: ${partnerId}`);
      }
      showToast(`Không tìm thấy đối tác với mã: ${partnerId}`, "danger");
      return;
    }

    const currentBal = state.partnerOpeningBalances[partnerId] || { debit: 0, credit: 0 };
    const currentDebit = currentBal.debit || 0;
    const currentCredit = currentBal.credit || 0;

    // Mở modal sửa công nợ đầu kỳ
    document.getElementById("modal-edit-debt-title").innerText = "Chỉnh sửa Số dư Công nợ đầu kỳ";
    document.getElementById("edit-debt-target-id").value = partnerId;
    document.getElementById("edit-debt-type").value = "partner";

    const typeLabel = p.type !== "supplier" ? "Khách hàng" : "Nhà cung cấp";
    document.getElementById("edit-debt-info-text").innerHTML = `
      <strong>Mã đối tác:</strong> ${escapeDebtAuditText(p.id)}<br>
      <strong>Tên đối tác:</strong> ${escapeDebtAuditText(p.name)}<br>
      <strong>Phân loại:</strong> ${typeLabel}
    `;

    document.getElementById("group-edit-debt-voucher").style.display = "none";
    document.getElementById("group-edit-debt-partner").style.display = "block";

    document.getElementById("edit-debt-partner-debit").value = Number(currentDebit).toLocaleString("vi-VN");
    document.getElementById("edit-debt-partner-credit").value = Number(currentCredit).toLocaleString("vi-VN");

    openModal("modal-edit-debt");
  } catch (err) {
    if (typeof addErrorLog === "function") {
      addErrorLog("promptEditPartnerOpeningDebt", err.message, err);
    }
  }
}

async function handleEditDebtSubmit(e) {
  try {
    e.preventDefault();

    const modal = document.getElementById("modal-edit-debt");
    if (modal && (modal.style.display === "none" || window.getComputedStyle(modal).display === "none")) {
      return;
    }

    const targetId = document.getElementById("edit-debt-target-id").value;
    const editType = document.getElementById("edit-debt-type").value;

    console.log("handleEditDebtSubmit targetId:", targetId, "type:", editType);

    if (editType === "voucher") {
      const v = state.vouchers.find(x => x.id === targetId);
      if (!v) {
        if (typeof addErrorLog === "function") {
          addErrorLog("handleEditDebtSubmit", `Không tìm thấy chứng từ với ID: ${targetId}`);
        }
        return;
      }
      const totalAmt = v.totalAmount || v.amount || 0;
      const newDebt = parseInt(document.getElementById("edit-debt-voucher-value").value.replace(/\D/g, "")) || 0;

      if (newDebt < 0 || newDebt > totalAmt) {
        showToast(`Số tiền nợ hợp lệ phải từ 0đ đến ${formatVND(totalAmt)}!`, "danger");
        return;
      }

      if (typeof recalculateAccounting === "function") recalculateAccounting(false);
      // remainingDebt sau recalc = FIFO thuần + debtAdjustment cũ, nên phải CỘNG DỒN
      // phần chênh lệch vào adjustment cũ (thay vì ghi đè) để lần recalc sau ra đúng newDebt.
      const currentDebt = Number(v.remainingDebt) || 0;
      v.debtAdjustment = (Number(v.debtAdjustment) || 0) + (newDebt - currentDebt);
      v.remainingDebt = newDebt;
      v._updatedAt = Date.now();
      saveState();
      showToast(`Cập nhật nợ đơn hàng ${v.id} thành ${formatVND(newDebt)} thành công!`, "success");
    }

    else if (editType === "partner") {
      const newDebit = parseInt(document.getElementById("edit-debt-partner-debit").value.replace(/\D/g, "")) || 0;
      const newCredit = parseInt(document.getElementById("edit-debt-partner-credit").value.replace(/\D/g, "")) || 0;

      if (newDebit < 0 || newCredit < 0) {
        showToast("Số dư đầu kỳ phải lớn hơn hoặc bằng 0đ!", "danger");
        return;
      }
      if (!(await confirmOpeningBalanceEdit())) return;

      state.partnerOpeningBalances = state.partnerOpeningBalances || {};
      state.partnerOpeningBalances[targetId] = { debit: newDebit, credit: newCredit };
      stampPartnerOpeningBalanceTs(targetId);
      if (typeof syncPartnerOpeningAccounts === "function") syncPartnerOpeningAccounts();

      saveState();
      recalculateAccounting();
      showToast(`Cập nhật số dư công nợ đầu kỳ đối tác ${targetId} thành công!`, "success");
    }

    closeModal("modal-edit-debt");

    // Vẽ lại toàn bộ giao diện liên quan
    renderDashboardDebts();
    filterDebts();
    if (activePartnerIdForLedger) {
      renderPartnerLedgerOrders();
    }
    // Số dư đầu/cuối kỳ trong sổ đang mở phải cập nhật ngay, không đợi mở lại
    refreshOpenPartnerLedgerModal();
  } catch (err) {
    if (typeof addErrorLog === "function") {
      addErrorLog("handleEditDebtSubmit", err.message, err);
    }
  }
}

function exportDebtsToExcel() {
  if (typeof XLSX === "undefined") {
    showToast("Thư viện SheetJS chưa được nạp!", "danger");
    return;
  }
  try {
    const wb = XLSX.utils.book_new();
    const ws = {};
    const merges = [];

    const thin = { style: "thin", color: { rgb: "AAAAAA" } };
    const border4 = { top: thin, bottom: thin, left: thin, right: thin };
    const hdrBg = { patternType: "solid", fgColor: { rgb: "1F497D" } };
    const altBg = { patternType: "solid", fgColor: { rgb: "F5F8FF" } };
    const totBg = { patternType: "solid", fgColor: { rgb: "D9E1F2" } };
    const khBg = { patternType: "solid", fgColor: { rgb: "EBF3FF" } };
    const nccBg = { patternType: "solid", fgColor: { rgb: "FFF3EB" } };
    const fntT = { name: "Times New Roman", sz: 13, bold: true };
    const fntH = { name: "Times New Roman", sz: 11, bold: true, color: { rgb: "FFFFFF" } };
    const fntB = { name: "Times New Roman", sz: 11, bold: true };
    const fntN = { name: "Times New Roman", sz: 11 };
    const cC = { horizontal: "center", vertical: "center" };
    const cL = { horizontal: "left", vertical: "center", wrapText: true };
    const cR = { horizontal: "right", vertical: "center" };
    const numFmt = "#,##0 ;[Red](#,##0)";

    const sc = (r, c, v, t, s, z) => {
      const key = XLSX.utils.encode_cell({ r, c });
      const cell = { v, t: t || (typeof v === 'number' ? 'n' : 's') };
      if (s) cell.s = s;
      if (z) cell.z = z;
      ws[key] = cell;
    };

    // Columns: Mã(0) Tên(1) Loại(2) Dư ĐK Nợ(3) Dư ĐK Có(4) PS Nợ(5) PS Có(6) Dư CK Nợ(7) Dư CK Có(8) Địa chỉ(9) MST(10) ĐT(11)
    const headers = ["Mã", "Tên khách hàng / NCC", "Loại", "Dư ĐK Nợ", "Dư ĐK Có", "PS Nợ trong kỳ", "PS Có trong kỳ", "Dư CK Nợ", "Dư CK Có", "Địa chỉ", "Mã số thuế", "Điện thoại"];
    const ncols = headers.length;

    const { fromDate, toDate } = getDebtDateRange();

    // ROW 0: Tiêu đề
    const formatD = (dStr) => {
      if (!dStr) return "";
      const pt = dStr.split("-");
      return `${pt[2]}/${pt[1]}/${pt[0]}`;
    };
    let titleStr = (state.companyName || "Công Ty Cổ Phần SX Và ĐT Phát Triển Rạng Đông") + " — SỔ DƯ CÔNG NỢ";
    if (fromDate || toDate) {
      titleStr += ` (Kỳ: ${fromDate ? 'Từ ' + formatD(fromDate) : ''} ${toDate ? 'Đến ' + formatD(toDate) : ''})`;
    }
    sc(0, 0, titleStr, 's', { font: fntT, alignment: cC });
    merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: ncols - 1 } });

    // ROW 1: Headers
    headers.forEach((h, c) => sc(1, c, h, 's', { font: fntH, fill: hdrBg, alignment: cC, border: border4 }));

    // DATA ROWS
    const calculatedDebts = calculatePartnerDebts(fromDate, toDate);
    let rowIdx = 2;
    let totalOpeningDebitKH = 0, totalOpeningCreditKH = 0, totalOpeningDebitNCC = 0, totalOpeningCreditNCC = 0;
    let totalDebitKH = 0, totalCreditKH = 0;
    let totalDebitNCC = 0, totalCreditNCC = 0;
    let totalClosingDebitKH = 0, totalClosingCreditKH = 0, totalClosingDebitNCC = 0, totalClosingCreditNCC = 0;

    calculatedDebts.forEach((d, idx) => {
      // Xếp theo vai trò thật (giống tab Theo Đối tác): đối tác chỉ có 331 nằm ở nhóm NCC dù khai báo là khách
      const isKH = !(d.type === "supplier" || d.debtRole === "supplier");

      const bg = idx % 2 === 0 ? (isKH ? null : { patternType: "solid", fgColor: { rgb: "FFFAF5" } }) : (isKH ? altBg : { patternType: "solid", fgColor: { rgb: "FFF0E0" } });
      const bs = (al) => ({ font: fntN, fill: bg, alignment: al, border: border4 });
      const ns = (al) => ({ font: fntN, fill: bg, alignment: al || cR, border: border4 });

      sc(rowIdx, 0, d.id || "", 's', bs(cC));
      sc(rowIdx, 1, d.name || "", 's', bs(cL));
      sc(rowIdx, 2, isKH ? "KH" : "NCC", 's', bs(cC));
      sc(rowIdx, 3, d.openingDebit || 0, 'n', ns(cR), numFmt);
      sc(rowIdx, 4, d.openingCredit || 0, 'n', ns(cR), numFmt);
      sc(rowIdx, 5, d.debitTrans || 0, 'n', ns(cR), numFmt);
      sc(rowIdx, 6, d.creditTrans || 0, 'n', ns(cR), numFmt);
      sc(rowIdx, 7, d.closingDebit || 0, 'n', ns(cR), numFmt);
      sc(rowIdx, 8, d.closingCredit || 0, 'n', ns(cR), numFmt);
      sc(rowIdx, 9, d.address || "", 's', bs(cL));
      sc(rowIdx, 10, d.taxCode || "", 's', bs(cC));
      sc(rowIdx, 11, d.phone || "", 's', bs(cC));

      if (isKH) {
        totalOpeningDebitKH += d.openingDebit || 0;
        totalOpeningCreditKH += d.openingCredit || 0;
        totalDebitKH += d.debitTrans || 0;
        totalCreditKH += d.creditTrans || 0;
        totalClosingDebitKH += d.closingDebit || 0;
        totalClosingCreditKH += d.closingCredit || 0;
      } else {
        totalOpeningDebitNCC += d.openingDebit || 0;
        totalOpeningCreditNCC += d.openingCredit || 0;
        totalDebitNCC += d.debitTrans || 0;
        totalCreditNCC += d.creditTrans || 0;
        totalClosingDebitNCC += d.closingDebit || 0;
        totalClosingCreditNCC += d.closingCredit || 0;
      }
      rowIdx++;
    });

    // DÒNG TỔNG KHÁCH HÀNG
    const ts = (al) => ({ font: fntB, fill: totBg, alignment: al, border: border4 });
    sc(rowIdx, 0, "TỔNG KHÁCH HÀNG", 's', ts(cL)); merges.push({ s: { r: rowIdx, c: 0 }, e: { r: rowIdx, c: 2 } });
    sc(rowIdx, 3, totalOpeningDebitKH, 'n', ts(cR), numFmt);
    sc(rowIdx, 4, totalOpeningCreditKH, 'n', ts(cR), numFmt);
    sc(rowIdx, 5, totalDebitKH, 'n', ts(cR), numFmt);
    sc(rowIdx, 6, totalCreditKH, 'n', ts(cR), numFmt);
    sc(rowIdx, 7, totalClosingDebitKH, 'n', ts(cR), numFmt);
    sc(rowIdx, 8, totalClosingCreditKH, 'n', ts(cR), numFmt);
    sc(rowIdx, 9, "", 's', ts(cL)); sc(rowIdx, 10, "", 's', ts(cC)); sc(rowIdx, 11, "", 's', ts(cC));
    rowIdx++;

    // DÒNG TỔNG NCC
    sc(rowIdx, 0, "TỔNG NHÀ CUNG CẤP", 's', ts(cL)); merges.push({ s: { r: rowIdx, c: 0 }, e: { r: rowIdx, c: 2 } });
    sc(rowIdx, 3, totalOpeningDebitNCC, 'n', ts(cR), numFmt);
    sc(rowIdx, 4, totalOpeningCreditNCC, 'n', ts(cR), numFmt);
    sc(rowIdx, 5, totalDebitNCC, 'n', ts(cR), numFmt);
    sc(rowIdx, 6, totalCreditNCC, 'n', ts(cR), numFmt);
    sc(rowIdx, 7, totalClosingDebitNCC, 'n', ts(cR), numFmt);
    sc(rowIdx, 8, totalClosingCreditNCC, 'n', ts(cR), numFmt);
    sc(rowIdx, 9, "", 's', ts(cL)); sc(rowIdx, 10, "", 's', ts(cC)); sc(rowIdx, 11, "", 's', ts(cC));

    ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rowIdx, c: ncols - 1 } });
    ws['!merges'] = merges;
    ws['!cols'] = [{ wch: 18 }, { wch: 32 }, { wch: 8 }, { wch: 14 }, { wch: 14 }, { wch: 16 }, { wch: 16 }, { wch: 14 }, { wch: 14 }, { wch: 38 }, { wch: 14 }, { wch: 14 }];
    ws['!rows'] = [{ hpt: 22 }, { hpt: 22 }];

    XLSX.utils.book_append_sheet(wb, ws, "Cong no");
    const outName = `Cong_no_${getLocalDateString()}.xlsx`;
    XLSX.writeFile(wb, outName);
    showToast(`Đã xuất Excel: ${outName}`, "success");
  } catch (err) {
    console.error(err);
    showToast(`Lỗi xuất Excel công nợ: ${err.message}`, "danger");
  }
}

function exportDebtsToExcelDetailed() {
  if (typeof XLSX === "undefined") {
    showToast("Thư viện SheetJS chưa được nạp!", "danger");
    return;
  }
  try {
    const wb = XLSX.utils.book_new();
    const ws = {};
    const merges = [];

    const thin = { style: "thin", color: { rgb: "AAAAAA" } };
    const border4 = { top: thin, bottom: thin, left: thin, right: thin };
    const hdrBg = { patternType: "solid", fgColor: { rgb: "1F497D" } };
    const altBg = { patternType: "solid", fgColor: { rgb: "F5F8FF" } };
    const totBg = { patternType: "solid", fgColor: { rgb: "D9E1F2" } };
    const secBg = { patternType: "solid", fgColor: { rgb: "EBF3FF" } };
    const fntT = { name: "Times New Roman", sz: 13, bold: true };
    const fntH = { name: "Times New Roman", sz: 11, bold: true, color: { rgb: "FFFFFF" } };
    const fntB = { name: "Times New Roman", sz: 11, bold: true };
    const fntN = { name: "Times New Roman", sz: 11 };
    const cC = { horizontal: "center", vertical: "center" };
    const cL = { horizontal: "left", vertical: "center", wrapText: true };
    const cR = { horizontal: "right", vertical: "center" };
    const numFmt = "#,##0 ;[Red](#,##0)";
    const dateFmt = "dd/mm/yyyy";

    const sc = (r, c, v, t, s, z) => {
      const key = XLSX.utils.encode_cell({ r, c });
      const cell = { v, t: t || (typeof v === 'number' ? 'n' : 's') };
      if (s) cell.s = s;
      if (z) cell.z = z;
      ws[key] = cell;
    };

    const headers = ["Ngày HT/CT", "Số chứng từ", "Diễn giải", "Tài khoản đối ứng", "Nợ phát sinh", "Có phát sinh", "Dư Nợ lũy kế", "Dư Có lũy kế"];
    const ncols = headers.length;

    const { fromDate, toDate } = getDebtDateRange();

    // ROW 0: Tiêu đề
    const formatD = (dStr) => {
      if (!dStr) return "";
      const pt = dStr.split("-");
      return `${pt[2]}/${pt[1]}/${pt[0]}`;
    };
    let titleStr = (state.companyName || "Công Ty Cổ Phần SX Và ĐT Phát Triển Rạng Đông") + " — CHI TIẾT SỔ CÔNG NỢ ĐỐI TÁC";
    if (fromDate || toDate) {
      titleStr += ` (Kỳ: ${fromDate ? 'Từ ' + formatD(fromDate) : ''} ${toDate ? 'Đến ' + formatD(toDate) : ''})`;
    }
    sc(0, 0, titleStr, 's', { font: fntT, alignment: cC });
    merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: ncols - 1 } });

    const calculatedDebts = calculatePartnerDebts(fromDate, toDate);
    let rowIdx = 2;
    // Gán chứng từ cho đối tác bằng cùng bộ phân giải mã với calculatePartnerDebts,
    // để chi tiết từng đối tác cộng đúng bằng dòng tổng hợp.
    const resolvePid = createVoucherPartnerResolver(state.partners);
    const knownPartnerIds = new Set(state.partners.map(item => item.id));

    calculatedDebts.forEach((d) => {
      const unmatched = isUnmatchedDebt(d);
      const p = state.partners.find(item => item.id === d.id) || (unmatched ? d : null);
      if (!p) return;
      const matchingIds = new Set(unmatched ? d.orphanPartnerIds : [p.id]);

      const primaryType = p.type === "supplier" ? "supplier" : "customer";
      let runningVal = 0;
      if (primaryType === "customer") {
        runningVal = d.openingDebit - d.openingCredit;
      } else {
        runningVal = d.openingCredit - d.openingDebit;
      }

      const ledgerEntries = [];
      let debitSum = 0;
      let creditSum = 0;

      state.vouchers.forEach(v => {
        if (unmatched) {
          if (knownPartnerIds.has(resolvePid(v)) || !matchingIds.has(v.partnerId || "")) return;
          if (!isPartnerAuditVoucher(v)) return;
        } else if (resolvePid(v) !== p.id) {
          return;
        }
        if (fromDate && v.date < fromDate) return;
        if (toDate && v.date > toDate) return;
        let debitAmount = 0;
        let creditAmount = 0;
        const extracted = extractLedgerAmountsFromVoucher(v, unmatched ? "both" : primaryType);
        debitAmount = extracted.debitAmount;
        creditAmount = extracted.creditAmount;

        if (debitAmount > 0 || creditAmount > 0 || unmatched) {
          ledgerEntries.push({
            date: v.date,
            id: v.id,
            desc: unmatched ? `[${unmatchedPartnerLabel(v.partnerId)}] ${v.description || ""}${debitAmount === 0 && creditAmount === 0 ? " — Chưa có bút toán công nợ, cần kiểm tra" : ""}` : v.description,
            offsetAccount: extracted.offsetAccount,
            debit: debitAmount,
            credit: creditAmount
          });
          debitSum += debitAmount;
          creditSum += creditAmount;
        }
      });

      ledgerEntries.sort((a, b) => new Date(a.date) - new Date(b.date));

      if (ledgerEntries.length === 0 && d.openingDebit === 0 && d.openingCredit === 0) {
        return;
      }

      sc(rowIdx, 0, `ĐỐI TÁC: [${p.id}] - ${p.name} (${primaryType === 'customer' ? 'Khách hàng' : primaryType === 'supplier' ? 'Nhà cung cấp' : 'Cả hai'})`, 's', { font: fntB, fill: secBg, alignment: cL });
      merges.push({ s: { r: rowIdx, c: 0 }, e: { r: rowIdx, c: ncols - 1 } });
      rowIdx++;

      headers.forEach((h, c) => sc(rowIdx, c, h, 's', { font: fntH, fill: hdrBg, alignment: cC, border: border4 }));
      rowIdx++;

      sc(rowIdx, 0, "", 's', { font: fntN, border: border4 });
      sc(rowIdx, 1, "", 's', { font: fntN, border: border4 });
      sc(rowIdx, 2, "Số dư đầu kỳ", 's', { font: fntB, alignment: cL, border: border4 });
      sc(rowIdx, 3, "", 's', { font: fntN, border: border4 });
      sc(rowIdx, 4, "", 's', { font: fntN, border: border4 });
      sc(rowIdx, 5, "", 's', { font: fntN, border: border4 });
      if (primaryType === "customer") {
        sc(rowIdx, 6, runningVal >= 0 ? runningVal : 0, 'n', { font: fntB, alignment: cR, border: border4 }, numFmt);
        sc(rowIdx, 7, runningVal < 0 ? -runningVal : 0, 'n', { font: fntB, alignment: cR, border: border4 }, numFmt);
      } else {
        sc(rowIdx, 6, runningVal < 0 ? -runningVal : 0, 'n', { font: fntB, alignment: cR, border: border4 }, numFmt);
        sc(rowIdx, 7, runningVal >= 0 ? runningVal : 0, 'n', { font: fntB, alignment: cR, border: border4 }, numFmt);
      }
      if (unmatched) {
        sc(rowIdx, 6, d.openingDebit, 'n', { font: fntB, alignment: cR, border: border4 }, numFmt);
        sc(rowIdx, 7, d.openingCredit, 'n', { font: fntB, alignment: cR, border: border4 }, numFmt);
      }
      rowIdx++;

      ledgerEntries.forEach((entry) => {
        sc(rowIdx, 0, dateStrToSerial(entry.date), 'n', { font: fntN, alignment: cC, border: border4 }, dateFmt);
        sc(rowIdx, 1, entry.id, 's', { font: fntN, alignment: cC, border: border4 });
        sc(rowIdx, 2, entry.desc, 's', { font: fntN, alignment: cL, border: border4 });
        sc(rowIdx, 3, entry.offsetAccount, 's', { font: fntN, alignment: cC, border: border4 });
        sc(rowIdx, 4, entry.debit, 'n', { font: fntN, alignment: cR, border: border4 }, numFmt);
        sc(rowIdx, 5, entry.credit, 'n', { font: fntN, alignment: cR, border: border4 }, numFmt);

        if (primaryType === "customer") {
          runningVal += entry.debit - entry.credit;
          sc(rowIdx, 6, runningVal >= 0 ? runningVal : 0, 'n', { font: fntN, alignment: cR, border: border4 }, numFmt);
          sc(rowIdx, 7, runningVal < 0 ? -runningVal : 0, 'n', { font: fntN, alignment: cR, border: border4 }, numFmt);
        } else {
          runningVal += entry.credit - entry.debit;
          sc(rowIdx, 6, runningVal < 0 ? -runningVal : 0, 'n', { font: fntN, alignment: cR, border: border4 }, numFmt);
          sc(rowIdx, 7, runningVal >= 0 ? runningVal : 0, 'n', { font: fntN, alignment: cR, border: border4 }, numFmt);
        }
        if (unmatched) {
          // Không trình bày số dư lũy kế bù trừ giữa những mã không liên quan.
          sc(rowIdx, 6, "", 's', { border: border4 });
          sc(rowIdx, 7, "", 's', { border: border4 });
        }
        rowIdx++;
      });

      sc(rowIdx, 0, "", 's', { font: fntB, fill: totBg, border: border4 });
      sc(rowIdx, 1, "", 's', { font: fntB, fill: totBg, border: border4 });
      sc(rowIdx, 2, "Cộng phát sinh", 's', { font: fntB, fill: totBg, alignment: cL, border: border4 });
      sc(rowIdx, 3, "", 's', { font: fntB, fill: totBg, border: border4 });
      sc(rowIdx, 4, debitSum, 'n', { font: fntB, fill: totBg, alignment: cR, border: border4 }, numFmt);
      sc(rowIdx, 5, creditSum, 'n', { font: fntB, fill: totBg, alignment: cR, border: border4 }, numFmt);
      if (primaryType === "customer") {
        sc(rowIdx, 6, runningVal >= 0 ? runningVal : 0, 'n', { font: fntB, fill: totBg, alignment: cR, border: border4 }, numFmt);
        sc(rowIdx, 7, runningVal < 0 ? -runningVal : 0, 'n', { font: fntB, fill: totBg, alignment: cR, border: border4 }, numFmt);
      } else {
        sc(rowIdx, 6, runningVal < 0 ? -runningVal : 0, 'n', { font: fntB, fill: totBg, alignment: cR, border: border4 }, numFmt);
        sc(rowIdx, 7, runningVal >= 0 ? runningVal : 0, 'n', { font: fntB, fill: totBg, alignment: cR, border: border4 }, numFmt);
      }
      if (unmatched) {
        sc(rowIdx, 2, "Cộng phát sinh / số dư từng mã (không bù trừ)", 's', { font: fntB, fill: totBg, alignment: cL, border: border4 });
        sc(rowIdx, 6, d.closingDebit, 'n', { font: fntB, fill: totBg, alignment: cR, border: border4 }, numFmt);
        sc(rowIdx, 7, d.closingCredit, 'n', { font: fntB, fill: totBg, alignment: cR, border: border4 }, numFmt);
      }
      rowIdx += 3;
    });

    ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rowIdx, c: ncols - 1 } });
    ws['!merges'] = merges;
    ws['!cols'] = [{ wch: 14 }, { wch: 14 }, { wch: 38 }, { wch: 18 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 16 }];

    XLSX.utils.book_append_sheet(wb, ws, "Chi tiet cong no");
    const unmatchedBucket = calculatedDebts.find(isUnmatchedDebt);
    if (unmatchedBucket && unmatchedBucket.orphanOpeningBalances.length) {
      const auditRows = [
        ["SỐ DƯ ĐẦU KỲ CHƯA XÁC MINH — CHƯA CỘNG VÀO TỔNG CÔNG NỢ"],
        ["Mã đối tác không còn tồn tại", "Dư Nợ còn lưu", "Dư Có còn lưu"],
        ...unmatchedBucket.orphanOpeningBalances.map(op => [op.id, op.debit, op.credit])
      ];
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(auditRows), "So du chua xac minh");
    }
    const outName = `Chi_tiet_cong_no_${getLocalDateString()}.xlsx`;
    XLSX.writeFile(wb, outName);
    showToast(`Đã xuất Excel: ${outName}`, "success");
  } catch (err) {
    console.error(err);
    showToast(`Lỗi xuất chi tiết công nợ: ${err.message}`, "danger");
  }
}

window.promptEditOrderDebt = promptEditOrderDebt;
window.promptEditPartnerOpeningDebt = promptEditPartnerOpeningDebt;
window.handleEditDebtSubmit = handleEditDebtSubmit;
window.viewPartnerLedger = viewPartnerLedger;

function toggleSelectAllDebts(masterCheckbox) {
  const checkboxes = document.querySelectorAll(".debt-checkbox");
  checkboxes.forEach(cb => cb.checked = masterCheckbox.checked);
  updateBatchDebtsUI();
}

function updateBatchDebtsUI() {
  const checkboxes = document.querySelectorAll(".debt-checkbox");
  const checked = Array.from(checkboxes).filter(cb => cb.checked);
  const btn = document.getElementById("btn-batch-delete-debts");
  const count = document.getElementById("selected-debts-count");

  if (!debtsTabSupportsBatchDelete()) {
    if (btn) btn.style.display = "none";
    if (count) count.innerText = "0";
    return;
  }

  if (btn && count) {
    if (checked.length > 0) {
      btn.style.display = "inline-flex";
      count.innerText = checked.length;
    } else {
      btn.style.display = "none";
      count.innerText = "0";
    }
  }

  const master = document.getElementById("check-all-debts");
  if (master) {
    master.checked = checked.length === checkboxes.length && checkboxes.length > 0;
  }
}

// Phiên bản số dư đầu kỳ chỉ tăng (giống recordPartnerOpeningDeletion trong partners.js):
// nếu mốc cũ đến từ máy có đồng hồ chạy nhanh, Date.now() thuần sẽ thua khi đồng bộ
// và bản cloud cũ ghi đè lại thay đổi vừa lưu.
function stampPartnerOpeningBalanceTs(id) {
  state.partnerOpeningBalanceTs = state.partnerOpeningBalanceTs || {};
  const oldTs = Number(state.partnerOpeningBalanceTs[id]) || 0;
  state.partnerOpeningBalanceTs[id] = Math.max(Date.now(), oldTs + 1);
}

async function batchDeleteDebts() {
  const checked = Array.from(document.querySelectorAll(".debt-checkbox")).filter(cb => cb.checked);
  if (checked.length === 0) return;
  if (!(await confirmOpeningBalanceEdit())) return;

  const ok = await showConfirmModal({
    title: "Xác nhận xóa số dư công nợ",
    message: `Bạn có chắc chắn muốn xóa (đặt số dư đầu kỳ về 0) cho ${checked.length} công nợ đã chọn?`,
    confirmText: "Xóa công nợ",
    cancelText: "Hủy bỏ",
    type: "danger"
  });
  if (!ok) return;

  const idsToReset = checked.map(cb => cb.value);
  idsToReset.forEach(id => {
    state.partnerOpeningBalances[id] = { debit: 0, credit: 0 };
    stampPartnerOpeningBalanceTs(id);
  });
  if (typeof syncPartnerOpeningAccounts === "function") syncPartnerOpeningAccounts();

  if (typeof resetBatchSelectionUI === "function") {
    resetBatchSelectionUI({
      checkboxSelector: ".debt-checkbox",
      masterId: "check-all-debts",
      buttonId: "btn-batch-delete-debts",
      countId: "selected-debts-count"
    });
  } else {
    const master = document.getElementById("check-all-debts");
    if (master) master.checked = false;
    updateBatchDebtsUI();
  }
  showToast(`Đã reset số dư đầu kỳ cho ${checked.length} đối tác!`, "success");

  // Trì hoãn công việc nặng sang frame tiếp theo để tránh brick UI
  setTimeout(() => {
    saveState();
    recalculateAccounting();
    if (typeof resetBatchSelectionUI === "function") {
      resetBatchSelectionUI({
        checkboxSelector: ".debt-checkbox",
        masterId: "check-all-debts",
        buttonId: "btn-batch-delete-debts",
        countId: "selected-debts-count"
      });
    }
  }, 0);
}
window.exportCurrentPartnerDebtExcel = exportCurrentPartnerDebtExcel;
window.previewCurrentPartnerDebtNotice = previewCurrentPartnerDebtNotice;

// =====================================================================
// PHÂN LOẠI ĐỐI TÁC (Heuristic by name)
// =====================================================================
/**
 * Classify a partner as 'individual', 'company', or 'project' by name heuristic.
 * Company keywords take priority. Then individual honorifics. Else 'project'.
 */
function classifyPartnerCategory(partner) {
  if (partner) {
    if (partner.type === 'enterprise' || partner.type === 'project' || partner.type === 'supplier') return 'company';
    if (partner.type === 'retail') return 'individual';
  }
  const name = (partner ? partner.name || '' : '').toLowerCase();
  const companyKw = [
    'công ty', 'cty ', 'cty.', 'cty,', 'cửa hàng', '(ch)', ' (ch',
    'xưởng', 'nhà máy', 'trường ', 'bệnh viện', 'khách sạn', 'ks ',
    'siêu thị', 'dntn', 'tập đoàn', 'ngân hàng', 'trung tâm',
    'cơ sở', 'nhà hàng', 'resort', 'hotel', 'văn phòng', 'nhà nghỉ',
    'showroom', 'shop ', ' shop'
  ];
  if (companyKw.some(kw => name.includes(kw))) return 'company';
  const individualKw = ['anh ', 'chị ', 'ông ', 'bà ', 'em ', 'cô ', 'chú ', 'dì ', 'thầy '];
  if (individualKw.some(kw => name.startsWith(kw))) return 'individual';
  return 'company'; // Default to company B2B
}

// =====================================================================
// ĐỐI CHIẾU SỔ CÁI TK 131 (Task 4)
// =====================================================================
function isDebtKpiReceivableRow(d) {
  return d.type !== 'supplier' || d.has131;
}

// Số dư cuối kỳ của một dòng chia theo vai trò (computeDebtSides): phía 131 vào Phải thu /
// Khách trả thừa, phía 331 vào Phải trả NCC / NCC trả thừa. Dòng thiếu các trường này
// (dữ liệu dựng tay) quay về cách phân loại cũ theo loại đối tác.
function getDebtKpiParts(d) {
  if (d && d.kpiReceivable !== undefined) {
    return {
      receivable: d.kpiReceivable || 0,
      overpaid: d.kpiOverpaid || 0,
      payable: d.kpiPayable || 0,
      supplierReceivable: d.kpiSupplierReceivable || 0
    };
  }
  const isCustomerRow = isDebtKpiReceivableRow(d);
  return {
    receivable: isCustomerRow ? (d.closingDebit || 0) : 0,
    overpaid: isCustomerRow ? (d.closingCredit || 0) : 0,
    payable: isCustomerRow ? 0 : (d.closingCredit || 0),
    supplierReceivable: isCustomerRow ? 0 : (d.supplierReceivable || 0)
  };
}

function getPreviousIsoDate(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate || ""));
  if (!m) return "";
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) - 1)).toISOString().slice(0, 10);
}

// Số dư Sổ cái theo chiều Nợ − Có, dùng ĐÚNG getAccountBalance (accounting.js) —
// cùng công thức với Sổ cái / Bảng cân đối phát sinh (đầu kỳ initialBalances + Nợ − Có).
function getLedgerNetDebitBalance(acctCode, toDate) {
  if (typeof getAccountBalance !== "function") return null;
  const ib = state.initialBalances && state.initialBalances[acctCode];
  const bal = Number(getAccountBalance(acctCode, toDate || "")) || 0;
  return ib && ib.type === "credit" ? -bal : bal;
}

// Phiếu thu/chi CÓ đối tác nhưng bút toán thật không chạm 131/331 (vd. thu khách hạch toán
// Có 341, chi Nợ 334/1388/211). Không làm thay đổi công nợ, nên cả Sổ cái lẫn chi tiết đều
// không thấy — liệt kê riêng để kế toán rà soát. Chỉ đọc, không sửa dữ liệu.
// Phân loại phiếu thu/chi có đối tác mà không qua 131/331:
// - "Bình thường": lương (334), BHXH/phải trả khác (338), thuế (333), chi phí (641/642), lãi vay (635),
//   tài sản cố định (211), phải thu khác (1388), và vay/trả vay (341) với NGÂN HÀNG.
// - "Cần xem": các trường hợp còn lại, có lý do (vd. thu tiền ghi thẳng Có 511, vay 341 với khách/NCC,
//   chi Nợ 156 không qua phiếu nhập kho).
const CASH_NO_DEBT_NORMAL_ACCOUNTS = ["334", "338", "333", "641", "642", "635", "211", "1388"];
function isBankPartner(partner, partnerId) {
  const text = `${partnerId || ""} ${partner && partner.name || ""}`;
  return /ng[âa]n h[àa]ng|bank/i.test(text);
}
function classifyCashWithoutDebt(type, accounts, partner, partnerId) {
  const reasons = [];
  accounts.forEach(acc => {
    if (CASH_NO_DEBT_NORMAL_ACCOUNTS.some(n => acc === n || acc.startsWith(n))) return;
    if (acc.startsWith("341")) {
      if (!isBankPartner(partner, partnerId)) {
        reasons.push(type === "receipt"
          ? "Ghi Có 341 (tiền vay) nhưng đối tác không phải ngân hàng — có thể là tiền khách trả nợ (Có 131)"
          : "Ghi Nợ 341 (trả vay) nhưng đối tác không phải ngân hàng — có thể là trả nợ NCC (Nợ 331)");
      }
      return;
    }
    if (acc.startsWith("511")) { reasons.push("Thu tiền ghi thẳng doanh thu (Có 511): không trừ kho, có thể trùng với hóa đơn bán chịu"); return; }
    if (acc.startsWith("156")) { reasons.push("Chi tiền ghi thẳng Nợ 156: có thể trùng với phiếu nhập kho đã ghi Có 331"); return; }
    reasons.push(`Tài khoản ${acc} ít gặp trên phiếu ${type === "receipt" ? "thu" : "chi"} có đối tác`);
  });
  return { review: reasons.length > 0, reason: reasons.join("; ") };
}

function computePartnerCashWithoutDebtLines(fromDate = "", toDate = "") {
  const result = {
    count: 0, total: 0,
    receipts: { count: 0, total: 0, accounts: {} },
    payments: { count: 0, total: 0, accounts: {} },
    review: { count: 0, total: 0 },
    normal: { count: 0, total: 0 },
    rows: []
  };
  const partnerNames = new Map();
  const partnersById = new Map();
  (state.partners || []).forEach(p => { if (p) { partnerNames.set(String(p.id), p.name || ""); partnersById.set(String(p.id), p); } });
  (state.vouchers || []).forEach(v => {
    if (!v || (v.type !== "receipt" && v.type !== "payment")) return;
    if (!v.partnerId) return;
    if (fromDate && v.date < fromDate) return;
    if (toDate && v.date > toDate) return;
    // Chỉ chứng từ có bút toán thật; chứng từ cũ không có entries vẫn suy ra 131/331.
    if (!Array.isArray(v.entries) || v.entries.length === 0) return;
    if (getVoucherDebtEntries(v).length > 0) return;
    const bucket = v.type === "receipt" ? result.receipts : result.payments;
    const accounts = new Set();
    let amount = 0;
    v.entries.forEach(e => {
      if (!e) return;
      const amt = Number(e.amount) || 0;
      const acc = String((v.type === "receipt" ? e.credit : e.debit) || "").trim() || "?";
      amount += amt;
      accounts.add(acc);
      bucket.accounts[acc] = (bucket.accounts[acc] || 0) + amt;
    });
    bucket.count++;
    bucket.total += amount;
    result.count++;
    result.total += amount;
    const pid = String(v.partnerId);
    const cls = classifyCashWithoutDebt(v.type, Array.from(accounts), partnersById.get(pid), pid);
    const group = cls.review ? result.review : result.normal;
    group.count++;
    group.total += amount;
    result.rows.push({
      id: v.id, date: v.date || "", type: v.type,
      partnerId: pid,
      partnerName: partnerNames.get(pid) || v.partnerName || "",
      amount,
      accounts: Array.from(accounts).join(", "),
      description: v.description || "",
      review: cls.review,
      reason: cls.reason
    });
  });
  result.rows.sort((a, b) => (a.date || "").localeCompare(b.date || "") || String(a.id || "").localeCompare(String(b.id || "")));
  return result;
}

// Phiếu chi cho KHÁCH có diễn giải "trả lại"/"hoàn" trong khi cùng khách đã có phiếu trả hàng
// hoàn tiền mặt/ngân hàng (Có 111/112, không có dòng 131) cùng số tiền trong ±7 ngày —
// có thể đã chi hoàn tiền 2 lần. Chỉ đọc, không sửa dữ liệu.
function getDebtAuditDayNumber(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate || ""));
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000 : null;
}

function computePossibleDoubleRefunds(allDebts, fromDate = "", toDate = "") {
  const result = { count: 0, total: 0, rows: [] };
  const customerIds = new Set();
  const partnerNames = new Map();
  (allDebts || []).forEach(d => {
    if (d && (d.debtRole === "customer" || d.debtRole === "both") && d.type !== "unmatched") {
      customerIds.add(d.id);
      partnerNames.set(d.id, d.name || "");
    }
  });
  if (customerIds.size === 0) return result;
  const resolvePid = createVoucherPartnerResolver(state.partners);
  const cashReturns = new Map();
  (state.vouchers || []).forEach(v => {
    if (!v || v.type !== "sales_return" || !Array.isArray(v.entries)) return;
    const pid = resolvePid(v);
    if (!customerIds.has(pid)) return;
    if (v.entries.some(e => e && ((e.debit && String(e.debit).startsWith("131")) || (e.credit && String(e.credit).startsWith("131"))))) return;
    const refunded = v.entries.reduce((sum, e) => sum +
      (e && e.credit && /^(111|112)/.test(String(e.credit)) ? (Number(e.amount) || 0) : 0), 0);
    if (refunded <= 0) return;
    if (!cashReturns.has(pid)) cashReturns.set(pid, []);
    cashReturns.get(pid).push({ v, amount: refunded, day: getDebtAuditDayNumber(v.date) });
  });
  if (cashReturns.size === 0) return result;
  (state.vouchers || []).forEach(v => {
    if (!v || v.type !== "payment") return;
    if (fromDate && v.date < fromDate) return;
    if (toDate && v.date > toDate) return;
    // "hoàn tiền / hoàn trả / hoàn lại" — không bắt "hoàn thành", "hoàn ứng"...
    if (!/trả lại|hoàn (?:tiền|trả|lại)/.test(String(v.description || "").normalize("NFC").toLowerCase())) return;
    const pid = resolvePid(v);
    const returns = cashReturns.get(pid);
    if (!returns) return;
    const amount = Number(v.amount) ||
      (Array.isArray(v.entries) ? v.entries.reduce((sum, e) => sum + (e ? Number(e.amount) || 0 : 0), 0) : 0);
    const day = getDebtAuditDayNumber(v.date);
    if (amount <= 0 || day === null) return;
    const match = returns.find(r => r.day !== null && Math.abs(r.day - day) <= 7 && Math.abs(r.amount - amount) <= 1);
    if (!match) return;
    result.count++;
    result.total += amount;
    result.rows.push({
      id: v.id, date: v.date || "", partnerId: pid,
      partnerName: partnerNames.get(pid) || v.partnerName || "",
      amount, description: v.description || "",
      returnId: match.v.id, returnDate: match.v.date || ""
    });
  });
  result.rows.sort((a, b) => (a.date || "").localeCompare(b.date || "") || String(a.id || "").localeCompare(String(b.id || "")));
  return result;
}

/**
 * Đối chiếu TK 131: Sổ cái thật ↔ Σ net131 của công nợ chi tiết ↔ KPI ròng.
 *   ledgerClose ± closeDiff = detailClose (Khớp khi |closeDiff| ≤ 1)
 *   detailClose + refund331Adj + other331Adj = kpiNet
 *   refund331Adj = Σ phiếu chi cho khách hạch toán Nợ 331, đọc là Nợ 131 theo chuẩn (Task 5)
 * Kỳ lọc giống calculatePartnerDebts: cuối kỳ tính đến toDate (rỗng = toàn bộ),
 * đầu kỳ (khi có fromDate) là số dư đến hết ngày trước fromDate.
 */
function computeDebt131Reconciliation(allDebts, fromDate = "", toDate = "") {
  const rows = allDebts || [];
  let detailOpen = 0, detailClose = 0, refund331Adj = 0, kpiNet = 0, partnerOpeningSum = 0;
  rows.forEach(d => {
    detailOpen += Number(d.net131Open) || 0;
    detailClose += Number(d.net131Close) || 0;
    const parts = getDebtKpiParts(d);
    kpiNet += parts.receivable - parts.overpaid;
    refund331Adj += Number(d.customerPayment331As131) || 0;
    if (d.type !== "unmatched" && (d.declaredType || d.type) !== "supplier") {
      partnerOpeningSum += (d.initialOpeningDebit || 0) - (d.initialOpeningCredit || 0);
    }
  });
  const other331Adj = kpiNet - detailClose - refund331Adj;

  const ib = state.initialBalances && state.initialBalances["131"];
  const initialLedgerOpening = ib ? (ib.type === "credit" ? -(Number(ib.balance) || 0) : (Number(ib.balance) || 0)) : 0;

  const ledgerClose = getLedgerNetDebitBalance("131", toDate);
  const available = ledgerClose !== null;
  const ledgerOpen = !available ? null :
    (fromDate ? getLedgerNetDebitBalance("131", getPreviousIsoDate(fromDate)) : initialLedgerOpening);

  const closeDiff = available ? ledgerClose - detailClose : null;
  const openDiff = available ? ledgerOpen - detailOpen : null;
  const initialOpeningDiff = initialLedgerOpening - partnerOpeningSum;
  return {
    available,
    fromDate, toDate,
    ledgerOpen, ledgerClose,
    detailOpen, detailClose,
    openDiff, closeDiff,
    openMatched: available && Math.abs(openDiff) <= 1,
    closeMatched: available && Math.abs(closeDiff) <= 1,
    refund331Adj, other331Adj, kpiNet,
    initialLedgerOpening, partnerOpeningSum, initialOpeningDiff,
    initialOpeningMatched: Math.abs(initialOpeningDiff) <= 1,
    partnerCashWithoutDebt: computePartnerCashWithoutDebtLines(fromDate, toDate),
    cashAccountFixes: computeCashAccountFixSuggestions(),
    bankChannelFixes: computeBankChannelFixes(),
    retailDoubleCash: scanRetailDoubleCash(),
    inventoryAdjustCauses: scanLegacyInventoryAdjusts(),
    orphanPartnerRelinks: computeOrphanPartnerRelinks(),
    cashSaleReceiptSplits: computeCashSaleReceiptSplits(),
    possibleDoubleRefunds: computePossibleDoubleRefunds(rows, fromDate, toDate)
  };
}

function escapeDebtAuditText(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

const PARTNER_CASH_NO_DEBT_LIST_LIMIT = 200;

// Dòng đề xuất sửa tài khoản trên phiếu thu/chi theo một bộ quy tắc của accounting-engine.js (suggest(v, partner, stats)).
function collectCashVoucherFixRows(suggest) {
  const stats = buildPartnerDebtVoucherStats(state.vouchers);
  const partnersById = new Map();
  (state.partners || []).forEach(p => { if (p) partnersById.set(String(p.id), p); });
  const rows = [];
  (state.vouchers || []).forEach(v => {
    if (!v || (v.type !== "receipt" && v.type !== "payment")) return;
    const pid = v.partnerId ? String(v.partnerId) : "";
    const partner = pid ? partnersById.get(pid) : null;
    const fixes = suggest(v, partner, pid ? stats.get(pid) : null);
    if (!fixes.length) return;
    rows.push({
      id: v.id, date: v.date || "", type: v.type,
      partnerId: pid, partnerName: (partner && partner.name) || v.partnerName || "",
      description: v.description || "",
      amount: fixes.reduce((sum, f) => sum + f.amount, 0),
      from: [...new Set(fixes.map(f => f.from))].join(", "),
      to: [...new Set(fixes.map(f => f.to))].join(", "),
      reason: [...new Set(fixes.map(f => f.reason))].join("; ")
    });
  });
  rows.sort((a, b) => (a.date || "").localeCompare(b.date || "") || String(a.id).localeCompare(String(b.id)));
  return rows;
}

// Đề xuất sửa TK đối ứng trên phiếu thu/chi (quy tắc trong accounting-engine.js: suggestCashAccountFix).
// Chỉ đọc; áp dụng qua applyCashAccountFixes() sau khi kế toán xác nhận.
function computeCashAccountFixSuggestions() {
  return typeof suggestCashVoucherAccountFixes === "function" ? collectCashVoucherFixRows(suggestCashVoucherAccountFixes) : [];
}

// Phiếu thu/chi ghi quỹ 111 nhưng diễn giải nêu rõ chuyển khoản/ngân hàng (suggestBankChannelFixes) → vế tiền 112.
// Tách riêng khỏi sửa TK đối ứng: áp dụng xong TK 112 chỉ đúng khi đã ghi đủ phiếu nộp tiền vào ngân hàng theo sổ phụ.
// Chỉ đọc; áp dụng qua applyBankChannelFixes() sau khi kế toán xác nhận.
function computeBankChannelFixes() {
  return typeof suggestBankChannelFixes === "function" ? collectCashVoucherFixRows(suggestBankChannelFixes) : [];
}

// Khóa sổ: thao tác hàng loạt bỏ qua chứng từ thuộc kỳ đã khóa thay vì hủy cả lô.
const isDebtVoucherLocked = v => typeof isVoucherInLockedPeriod === "function" && isVoucherInLockedPeriod(state, v);
const lockedSkipNote = n => (n ? ` Bỏ qua ${n} chứng từ thuộc kỳ đã khóa sổ.` : "");

// Áp dụng một bộ đề xuất sửa tài khoản phiếu thu/chi.
// opts: { suggest, cashLeg, emptyText, title, message(n), confirmText, logLabel, doneText(n) }.
async function applyCashVoucherFixes(opts) {
  const suggest = opts.suggest;
  if (window.currentUser && window.currentUser.role === "viewer") {
    showToast("Tài khoản chỉ xem không được sửa chứng từ.", "error");
    return;
  }
  const rows = collectCashVoucherFixRows(suggest);
  if (!rows.length) { showToast(opts.emptyText, "info"); return; }
  const ok = typeof showConfirmModal === "function" ? await showConfirmModal({
    title: opts.title,
    message: opts.message(rows.length),
    confirmText: opts.confirmText,
    cancelText: "Hủy bỏ",
    type: "warning"
  }) : true;
  if (!ok) return;

  const stats = buildPartnerDebtVoucherStats(state.vouchers);
  const partnersById = new Map();
  (state.partners || []).forEach(p => { if (p) partnersById.set(String(p.id), p); });
  const changed = [];
  let skipped = 0;
  (state.vouchers || []).forEach(v => {
    if (!v || (v.type !== "receipt" && v.type !== "payment")) return;
    const pid = v.partnerId ? String(v.partnerId) : "";
    const fixes = suggest(v, pid ? partnersById.get(pid) : null, pid ? stats.get(pid) : null);
    if (!fixes.length) return;
    if (isDebtVoucherLocked(v)) { skipped++; return; }
    const entries = v.entries.map(e => ({ ...e }));
    fixes.forEach(f => {
      entries[f.index][f.side] = f.to;
      // Sổ quỹ lọc/hiện theo paymentMethod: đổi vế tiền thì đổi theo.
      if (opts.cashLeg && String(v.paymentMethod ?? "").trim() === f.from) v.paymentMethod = f.to;
    });
    v.entries = entries;
    v.needsReview = false;
    v._updatedAt = Math.max(Date.now(), (Number(v._updatedAt) || 0) + 1);
    changed.push(`${v.id}: ${fixes.map(f => `${f.from}→${f.to}`).join(", ")}`);
  });
  if (!changed.length) { if (skipped) showToast(lockedSkipNote(skipped).trim(), "warning"); return; }
  if (typeof recalculateAccounting === "function") recalculateAccounting(false);
  try {
    if (typeof saveStateAndSyncVoucher === "function") await saveStateAndSyncVoucher();
    else saveState();
  } catch (err) {
    console.error("[Debts] Lưu sửa tài khoản thất bại:", err);
    showToast("Không lưu được thay đổi: " + err.message, "error");
    return;
  }
  if (typeof logUserAction === "function") {
    logUserAction("Sửa tài khoản", `${opts.logLabel} ${changed.length} phiếu: ${changed.slice(0, 30).join("; ")}${changed.length > 30 ? "…" : ""}`);
  }
  showToast(`${opts.doneText(changed.length)}${lockedSkipNote(skipped)}`, "success");
  if (typeof filterDebts === "function") filterDebts();
}

function applyCashAccountFixes() {
  if (typeof suggestCashVoucherAccountFixes !== "function") return Promise.resolve();
  return applyCashVoucherFixes({
    suggest: suggestCashVoucherAccountFixes,
    emptyText: "Không còn phiếu nào cần sửa tài khoản.",
    title: "Sửa tài khoản đối ứng",
    message: n => `Sửa tài khoản cho ${n} phiếu thu/chi theo đề xuất? Số tiền không đổi, chỉ đổi TK đối ứng; Sổ cái, công nợ và báo cáo được tính lại.`,
    confirmText: "Sửa tài khoản",
    logLabel: "Sửa TK đối ứng",
    doneText: n => `Đã sửa tài khoản cho ${n} phiếu thu/chi.`
  });
}

function applyBankChannelFixes() {
  if (typeof suggestBankChannelFixes !== "function") return Promise.resolve();
  return applyCashVoucherFixes({
    suggest: suggestBankChannelFixes,
    cashLeg: true,
    emptyText: "Không còn phiếu nào cần chuyển từ quỹ 111 sang ngân hàng 112.",
    title: "Chuyển quỹ 111 sang ngân hàng 112",
    message: n => `Chuyển vế tiền của ${n} phiếu thu/chi từ quỹ 111 sang ngân hàng 112? Số tiền và TK đối ứng không đổi. Số dư TK 112 chỉ đúng sau khi ghi đủ các phiếu nộp tiền mặt vào ngân hàng (Nợ 112/Có 111) theo sổ phụ — nếu chưa ghi, TK 112 sẽ âm thêm.`,
    confirmText: "Chuyển sang 112",
    logLabel: "Chuyển quỹ 111 → ngân hàng 112",
    doneText: n => `Đã chuyển ${n} phiếu thu/chi sang TK 112. Cần ghi phiếu nộp tiền vào ngân hàng theo sổ phụ.`
  });
}

// Phiếu kiểm kê cũ chưa ghi nguyên nhân (quy tắc trong accounting-engine.js: classifyLegacyInventoryAdjusts).
// Chỉ đọc; áp dụng qua applyInventoryAdjustCauseFixes() sau khi kế toán xác nhận.
function scanLegacyInventoryAdjusts() {
  return typeof classifyLegacyInventoryAdjusts === "function" ? classifyLegacyInventoryAdjusts(state) : { fixes: [], excluded: [] };
}
function computeInventoryAdjustCauseFixes() {
  return scanLegacyInventoryAdjusts().fixes;
}

async function applyInventoryAdjustCauseFixes() {
  if (window.currentUser && window.currentUser.role === "viewer") {
    showToast("Tài khoản chỉ xem không được sửa chứng từ.", "error");
    return;
  }
  if (typeof recalculateAccounting !== "function") return; // bút toán 1381/3381 do recalculateAccounting sinh lại
  const rows = computeInventoryAdjustCauseFixes();
  if (!rows.length) { showToast("Không còn phiếu kiểm kê nào cần ghi nguyên nhân.", "info"); return; }
  const ok = typeof showConfirmModal === "function" ? await showConfirmModal({
    title: "Ghi nguyên nhân kiểm kê",
    message: `Ghi "chưa rõ nguyên nhân" cho ${rows.length} phiếu kiểm kê? Số lượng và giá trị không đổi; hàng thiếu chuyển từ giá vốn 632 sang TK 1381, hàng thừa từ thu nhập khác 711 sang TK 3381, chờ biên bản xử lý. Sổ cái và báo cáo được tính lại.`,
    confirmText: "Ghi nguyên nhân",
    cancelText: "Hủy bỏ",
    type: "warning"
  }) : true;
  if (!ok) return;

  const ids = new Set(rows.map(r => String(r.id)));
  const changed = [];
  let skipped = 0;
  (state.vouchers || []).forEach(v => {
    if (!v || v.type !== "inventory_adjust" || v.adjustCause || !ids.has(String(v.id))) return;
    if (isDebtVoucherLocked(v)) { skipped++; return; }
    v.adjustCause = "unknown";
    v.entries = []; // recalculateAccounting sinh lại bút toán 1381/3381 từ adjustCause
    v._updatedAt = Math.max(Date.now(), (Number(v._updatedAt) || 0) + 1);
    changed.push(v.id);
  });
  if (!changed.length) { if (skipped) showToast(lockedSkipNote(skipped).trim(), "warning"); return; }
  if (typeof recalculateAccounting === "function") recalculateAccounting(false);
  try {
    if (typeof saveStateAndSyncVoucher === "function") await saveStateAndSyncVoucher();
    else saveState();
  } catch (err) {
    console.error("[Debts] Lưu nguyên nhân kiểm kê thất bại:", err);
    showToast("Không lưu được thay đổi: " + err.message, "error");
    return;
  }
  if (typeof logUserAction === "function") {
    logUserAction("Sửa tài khoản", `Ghi nguyên nhân kiểm kê "chưa rõ" (1381/3381) cho ${changed.length} phiếu: ${changed.slice(0, 30).join("; ")}${changed.length > 30 ? "…" : ""}`);
  }
  showToast(`Đã ghi nguyên nhân cho ${changed.length} phiếu kiểm kê.${lockedSkipNote(skipped)}`, "success");
  if (typeof filterDebts === "function") filterDebts();
}

// Chứng từ trỏ tới mã đối tác không còn trong danh mục (vd. mã DT_ ngẫu nhiên do bản nhập Excel cũ
// tự sinh, sau đó đã bị xóa) → gợi ý gán lại theo TÊN trên chứng từ bằng đúng bộ khớp tên của luồng
// nhập Excel (createImportPartnerResolver: mã, cùng thương hiệu, tên chính xác duy nhất, tiền tố dài nhất).
// Tên không khớp/khớp nhiều đối tác: tạo lại MỘT đối tác mới cho mỗi mã mất (mã mới, không dùng lại mã đã xóa
// vì cloud còn dấu xóa), không gán sang người trùng tên — công nợ giữ nguyên chủ, kế toán gộp sau nếu cần.
const PARTNER_RELINK_TYPES = new Set(["sales", "sales_return", "purchase", "purchase_return", "receipt", "payment"]);
function computeOrphanPartnerRelinks() {
  if (typeof createImportPartnerResolver !== "function") return [];
  const partners = state.partners || [];
  const resolveExisting = createVoucherPartnerResolver(partners);
  const idSet = new Set(partners.map(p => String(p.id)));
  const resolveByName = createImportPartnerResolver(partners);
  const pendingCashFixes = new Set(computeCashAccountFixSuggestions().map(r => String(r.id)));
  const rows = [];
  const lost = new Map(); // mã mất (hoặc tên khi thiếu mã) → chứng từ chưa gán được
  (state.vouchers || []).forEach(v => {
    if (!v || !PARTNER_RELINK_TYPES.has(v.type)) return;
    const current = v.partnerId ? resolveExisting(v) : "";
    if (current && idSet.has(String(current))) return;
    const name = String(v.partnerName || "").trim();
    if (!name) return;
    const target = resolveByName(name);
    const isSupplier = target && target.type === "supplier";
    const wrongSide = target && (((v.type === "sales" || v.type === "sales_return") && isSupplier) ||
      ((v.type === "purchase" || v.type === "purchase_return") && !isSupplier));
    if (!target || wrongSide) {
      // Phiếu sắp được sửa TK (vd. chi trích thầu ghi nhầm 331) không phải lý do để tạo đối tác.
      if (!wrongSide && !pendingCashFixes.has(String(v.id))) {
        const key = v.partnerId ? `id:${v.partnerId}` : `name:${name.toLowerCase()}`;
        if (!lost.has(key)) lost.set(key, []);
        lost.get(key).push(v);
      }
      return;
    }
    rows.push({
      id: v.id, date: v.date || "", type: v.type,
      from: v.partnerId ? String(v.partnerId) : "",
      to: String(target.id), toName: target.name || "",
      partnerName: name,
      amount: Number(v.totalAmount ?? v.amount) || 0
    });
  });
  const taken = new Set([...partners.map(p => String(p.id).trim().toUpperCase()),
    ...(state.deletedIds || []).map(id => String(id).trim().toUpperCase())]);
  lost.forEach(vouchers => {
    // Chỉ tạo khi mã thật sự có công nợ 131/331 — đúng nhóm "Chứng từ chưa khớp đối tác".
    if (!vouchers.some(v => getVoucherDebtEntries(v).length > 0)) return;
    const counts = new Map();
    vouchers.forEach(v => { const n = String(v.partnerName).trim(); counts.set(n, (counts.get(n) || 0) + 1); });
    const name = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const type = vouchers.every(v => v.type === "purchase" || v.type === "purchase_return" || v.type === "payment") ? "supplier" : "retail";
    const base = (type === "supplier" ? "NCC_" : "KL_") + removeAccents(name).toUpperCase().replace(/[^A-Z0-9/]/g, "");
    let id = base, n = 1;
    while (taken.has(id)) id = `${base}_${n++}`;
    taken.add(id);
    vouchers.forEach(v => rows.push({
      id: v.id, date: v.date || "", type: v.type,
      from: v.partnerId ? String(v.partnerId) : "",
      to: id, toName: name, create: { id, name, type },
      partnerName: String(v.partnerName).trim(),
      amount: Number(v.totalAmount ?? v.amount) || 0
    }));
  });
  rows.sort((a, b) => (a.date || "").localeCompare(b.date || "") || String(a.id).localeCompare(String(b.id)));
  return rows;
}

async function applyOrphanPartnerRelinks() {
  if (window.currentUser && window.currentUser.role === "viewer") {
    showToast("Tài khoản chỉ xem không được sửa chứng từ.", "error");
    return;
  }
  const rows = computeOrphanPartnerRelinks();
  if (!rows.length) { showToast("Không còn chứng từ nào gán lại được theo tên.", "info"); return; }
  const targets = new Set(rows.map(r => r.to));
  const creates = new Map(rows.filter(r => r.create).map(r => [r.create.id, r.create]));
  const ok = typeof showConfirmModal === "function" ? await showConfirmModal({
    title: "Gán lại đối tác theo tên",
    message: `Gán ${rows.length} chứng từ chưa khớp đối tác vào ${targets.size} đối tác (khớp theo tên trên chứng từ${creates.size ? `; tạo mới ${creates.size} đối tác không có trong danh mục` : ""})? Công nợ từng đối tác sẽ được tính lại.`,
    confirmText: "Gán lại",
    cancelText: "Hủy bỏ",
    type: "warning"
  }) : true;
  if (!ok) return;
  const now = Date.now();
  creates.forEach(c => state.partners.push({ id: c.id, name: c.name, type: c.type, phone: "", email: "", address: "", taxCode: "", inactive: false, _updatedAt: now }));
  const byVoucher = new Map(rows.map(r => [String(r.id), r]));
  const changed = [];
  let skipped = 0;
  (state.vouchers || []).forEach(v => {
    const r = v && byVoucher.get(String(v.id));
    if (!r || String(v.partnerId || "") !== r.from) return;
    if (isDebtVoucherLocked(v)) { skipped++; return; }
    v.partnerId = r.to;
    delete v.needsReview;
    v._updatedAt = Math.max(Date.now(), (Number(v._updatedAt) || 0) + 1);
    changed.push(`${v.id}: ${r.from || "(trống)"}→${r.to}`);
  });
  if (!changed.length) { if (skipped) showToast(lockedSkipNote(skipped).trim(), "warning"); return; }
  if (typeof recalculateAccounting === "function") recalculateAccounting(false);
  try {
    if (typeof saveStateAndSyncVoucher === "function") await saveStateAndSyncVoucher();
    else saveState();
  } catch (err) {
    console.error("[Debts] Lưu gán lại đối tác thất bại:", err);
    showToast("Không lưu được thay đổi: " + err.message, "error");
    return;
  }
  if (typeof logUserAction === "function") {
    logUserAction("Gán lại đối tác", `${creates.size ? `Tạo đối tác ${[...creates.keys()].join(", ")}. ` : ""}Gán lại ${changed.length} chứng từ: ${changed.slice(0, 30).join("; ")}${changed.length > 30 ? "…" : ""}`);
  }
  showToast(`Đã gán lại đối tác cho ${changed.length} chứng từ.${lockedSkipNote(skipped)}`, "success");
  if (typeof filterDebts === "function") filterDebts();
}

function renderOrphanPartnerRelinkBlock(rows, showDate) {
  if (!rows || !rows.length) return "";
  const esc = escapeDebtAuditText;
  const shown = rows.slice(0, PARTNER_CASH_NO_DEBT_LIST_LIMIT);
  const total = rows.reduce((sum, r) => sum + r.amount, 0);
  const body = shown.map(r => `<tr>
              <td>${esc(r.id)}</td>
              <td>${showDate(r.date)}</td>
              <td>${esc(r.partnerName)}</td>
              <td>${esc(r.from || "-")}</td>
              <td><strong>${esc(r.to)}</strong> — ${esc(r.toName)}${r.create ? ' <span class="badge badge-warning">tạo mới</span>' : ""}</td>
              <td class="text-right font-numeric">${formatVND(r.amount)}</td>
            </tr>`).join("");
  const more = rows.length > shown.length ? `<p class="debt-alert-warning-note">Hiển thị ${shown.length}/${rows.length} chứng từ đầu tiên.</p>` : "";
  return `
      <div class="debt-alert-warning" id="orphan-partner-relink-block">
        <div class="debt-alert-warning-header">
          <span>Chứng từ chưa khớp đối tác gán lại được theo tên</span>
          <span class="badge badge-danger">${rows.length.toLocaleString('vi-VN')} chứng từ</span>
        </div>
        <div class="debt-alert-warning-body">
          <div class="debt-audit-line"><span class="debt-audit-line-label">Tổng giá trị</span><span class="debt-audit-line-value font-numeric text-danger">${formatVND(total)}</span></div>
          <p class="debt-alert-warning-note">Mã đối tác trên các chứng từ này không còn trong danh mục (thường là mã DT_ do bản nhập Excel cũ tự sinh). Tên trên chứng từ khớp duy nhất một đối tác hiện có theo cùng quy tắc của luồng nhập Excel thì gán vào đối tác đó. Tên không khớp hoặc khớp nhiều đối tác: tạo lại một đối tác mới (đánh dấu "tạo mới") cho mỗi mã, không gán sang người trùng tên; có thể gộp sau ở danh mục đối tác.</p>
          <details>
            <summary>Xem ${rows.length} chứng từ</summary>
            <div class="table-responsive" style="max-height: 300px; overflow-y: auto;">
              <table class="data-table" style="font-size: 12px; width: 100%;">
                <thead><tr><th>Số chứng từ</th><th>Ngày</th><th>Tên trên chứng từ</th><th>Mã cũ</th><th>Gán vào</th><th class="text-right">Giá trị</th></tr></thead>
                <tbody>${body}</tbody>
              </table>
            </div>${more}
          </details>
          <button type="button" class="btn btn-primary btn-sm" data-role-required="write" onclick="applyOrphanPartnerRelinks()" style="margin-top: 8px;">Gán lại đối tác theo tên (${rows.length})</button>
        </div>
      </div>`;
}

// Đặt lại số dư đầu kỳ TK 131/331 = tổng số dư đầu kỳ chi tiết đối tác (syncPartnerOpeningAccounts),
// sau khi kế toán xác nhận. Không đổi số dư từng đối tác.
async function resyncPartnerOpeningTotals() {
  if (window.currentUser && window.currentUser.role === "viewer") {
    showToast("Tài khoản chỉ xem không được sửa số dư.", "error");
    return;
  }
  if (typeof syncPartnerOpeningAccounts !== "function" || !state.initialBalances) return;
  const signed = code => {
    const ib = state.initialBalances[code];
    if (!ib) return 0;
    const bal = Number(ib.balance) || 0;
    return code === "131" ? (ib.type === "credit" ? -bal : bal) : (ib.type === "debit" ? -bal : bal);
  };
  const before = { "131": signed("131"), "331": signed("331") };
  const ok = typeof showConfirmModal === "function" ? await showConfirmModal({
    title: "Cộng lại số dư đầu kỳ 131/331",
    message: "Đặt số dư đầu kỳ TK 131 và 331 bằng tổng số dư đầu kỳ của từng đối tác? Số dư từng đối tác giữ nguyên.",
    confirmText: "Cộng lại",
    cancelText: "Hủy bỏ",
    type: "warning"
  }) : true;
  if (!ok) return;
  syncPartnerOpeningAccounts();
  const after = { "131": signed("131"), "331": signed("331") };
  if (typeof recalculateAccounting === "function") recalculateAccounting(false);
  try {
    if (typeof saveStateAndSyncVoucher === "function") await saveStateAndSyncVoucher();
    else saveState();
  } catch (err) {
    console.error("[Debts] Lưu số dư đầu kỳ thất bại:", err);
    showToast("Không lưu được thay đổi: " + err.message, "error");
    return;
  }
  if (typeof logUserAction === "function") {
    logUserAction("Sửa số dư đầu kỳ", `Cộng lại đầu kỳ theo chi tiết đối tác: 131 ${Math.round(before["131"])} → ${Math.round(after["131"])}; 331 ${Math.round(before["331"])} → ${Math.round(after["331"])}`);
  }
  showToast("Đã cộng lại số dư đầu kỳ 131/331 theo chi tiết đối tác.", "success");
  if (typeof filterDebts === "function") filterDebts();
}

// Bảng "Xem n phiếu đề xuất" dùng chung cho các khối sửa tài khoản phiếu thu/chi.
function renderCashFixTable(rows, showDate) {
  const esc = escapeDebtAuditText;
  const shown = rows.slice(0, PARTNER_CASH_NO_DEBT_LIST_LIMIT);
  const body = shown.map(r => `<tr>
              <td>${esc(r.id)}</td>
              <td>${showDate(r.date)}</td>
              <td>${r.type === "receipt" ? "Thu" : "Chi"}</td>
              <td>${esc(r.partnerName ? `${r.partnerName} (${r.partnerId})` : r.partnerId || "-")}</td>
              <td class="text-right font-numeric">${formatVND(r.amount)}</td>
              <td class="font-numeric">${esc(r.from)} → <strong>${esc(r.to)}</strong></td>
              <td class="cell-clip" title="${esc(r.description)}">${esc(r.description)}</td>
              <td>${esc(r.reason)}</td>
            </tr>`).join("");
  const more = rows.length > shown.length ? `<p class="debt-alert-warning-note">Hiển thị ${shown.length}/${rows.length} phiếu đầu tiên.</p>` : "";
  return `<details>
            <summary>Xem ${rows.length} phiếu đề xuất</summary>
            <div class="table-responsive" style="max-height: 300px; overflow-y: auto;">
              <table class="data-table" style="font-size: 12px; width: 100%;">
                <thead><tr><th>Số chứng từ</th><th>Ngày</th><th>Loại</th><th>Đối tác</th><th class="text-right">Số tiền</th><th>Tài khoản</th><th>Diễn giải</th><th>Lý do</th></tr></thead>
                <tbody>${body}</tbody>
              </table>
            </div>${more}
          </details>`;
}

function renderCashAccountFixBlock(rows, showDate) {
  if (!rows || !rows.length) return "";
  const total = rows.reduce((sum, r) => sum + r.amount, 0);
  return `
      <div class="debt-alert-warning" id="cash-account-fix-block">
        <div class="debt-alert-warning-header">
          <span>Phiếu thu/chi ghi sai tài khoản đối ứng</span>
          <span class="badge badge-danger">${rows.length.toLocaleString('vi-VN')} phiếu</span>
        </div>
        <div class="debt-alert-warning-body">
          <div class="debt-audit-line"><span class="debt-audit-line-label">Tổng số tiền đề xuất sửa</span><span class="debt-audit-line-value font-numeric text-danger">${formatVND(total)}</span></div>
          <p class="debt-alert-warning-note">Chỉ đề xuất khi có bằng chứng rõ (đối tác đã có hóa đơn/phiếu nhập ghi công nợ, diễn giải nêu rõ thuế GTGT, lãi vay, hoa hồng…). Phiếu mơ hồ vẫn nằm ở nhóm "Cần xem" để sửa tay.</p>
          ${renderCashFixTable(rows, showDate)}
          <button type="button" class="btn btn-primary btn-sm" data-role-required="write" onclick="applyCashAccountFixes()" style="margin-top: 8px;">Sửa tài khoản theo đề xuất (${rows.length})</button>
        </div>
      </div>`;
}

function renderBankChannelFixBlock(rows, showDate) {
  if (!rows || !rows.length) return "";
  const total = rows.reduce((sum, r) => sum + r.amount, 0);
  return `
      <div class="debt-alert-warning" id="bank-channel-fix-block">
        <div class="debt-alert-warning-header">
          <span>Phiếu chuyển khoản đang ghi quỹ tiền mặt 111</span>
          <span class="badge badge-danger">${rows.length.toLocaleString('vi-VN')} phiếu</span>
        </div>
        <div class="debt-alert-warning-body">
          <div class="debt-audit-line"><span class="debt-audit-line-label">Tổng số tiền chuyển từ quỹ 111 sang ngân hàng 112</span><span class="debt-audit-line-value font-numeric text-danger">${formatVND(total)}</span></div>
          <p class="debt-alert-warning-note">Diễn giải nêu rõ chuyển khoản/ngân hàng (ck, chuyển khoản, BIDV, SCB, UNC…) nhưng vế tiền ghi TK 111. Chỉ đổi vế tiền sang TK 112; số tiền và TK đối ứng giữ nguyên.</p>
          <p class="debt-alert-warning-note"><strong>Lưu ý:</strong> sau khi chuyển phải ghi các phiếu nộp tiền mặt vào ngân hàng (Nợ 112/Có 111) theo sổ phụ ngân hàng. Chưa ghi thì số dư TK 112 âm thêm bằng phần chi chuyển khoản lớn hơn thu chuyển khoản.</p>
          ${renderCashFixTable(rows, showDate)}
          <button type="button" class="btn btn-primary btn-sm" data-role-required="write" onclick="applyBankChannelFixes()" style="margin-top: 8px;">Chuyển sang TK 112 (${rows.length})</button>
        </div>
      </div>`;
}

function renderInventoryAdjustCauseBlock(scan, showDate) {
  const fixes = (scan && scan.fixes) || [], excluded = (scan && scan.excluded) || [];
  if (!fixes.length && !excluded.length) return "";
  const esc = escapeDebtAuditText;
  const sum = (rows, dir) => rows.reduce((total, r) => total + (r.direction === dir ? r.amount : 0), 0);
  const table = rows => `<div class="table-responsive" style="max-height: 300px; overflow-y: auto;">
              <table class="data-table" style="font-size: 12px; width: 100%;">
                <thead><tr><th>Số chứng từ</th><th>Ngày</th><th>Loại</th><th class="text-right">Giá trị</th><th>Diễn giải</th></tr></thead>
                <tbody>${rows.slice(0, PARTNER_CASH_NO_DEBT_LIST_LIMIT).map(r => `<tr>
              <td>${esc(r.id)}</td>
              <td>${showDate(r.date)}</td>
              <td>${r.direction === "in" ? "Thừa" : "Thiếu"}</td>
              <td class="text-right font-numeric">${formatVND(r.amount)}</td>
              <td class="cell-clip" title="${esc(r.description)}">${esc(r.description)}</td>
            </tr>`).join("")}</tbody>
              </table>
            </div>${rows.length > PARTNER_CASH_NO_DEBT_LIST_LIMIT ? `<p class="debt-alert-warning-note">Hiển thị ${PARTNER_CASH_NO_DEBT_LIST_LIMIT}/${rows.length} phiếu đầu tiên.</p>` : ""}`;
  return `
      <div class="debt-alert-warning" id="inventory-adjust-cause-block">
        <div class="debt-alert-warning-header">
          <span>Phiếu kiểm kê chưa ghi nguyên nhân</span>
          <span class="badge badge-danger">${(fixes.length + excluded.length).toLocaleString('vi-VN')} phiếu</span>
        </div>
        <div class="debt-alert-warning-body">
          <div class="debt-audit-line"><span class="debt-audit-line-label">Thiếu đang ghi giá vốn 632 → 1381 (${fixes.filter(r => r.direction !== "in").length} phiếu)</span><span class="debt-audit-line-value font-numeric text-danger">${formatVND(sum(fixes, "out"))}</span></div>
          <div class="debt-audit-line"><span class="debt-audit-line-label">Thừa đang ghi thu nhập 711 → 3381 (${fixes.filter(r => r.direction === "in").length} phiếu)</span><span class="debt-audit-line-value font-numeric text-danger">${formatVND(sum(fixes, "in"))}</span></div>
          <p class="debt-alert-warning-note">Chênh lệch kiểm kê chưa rõ nguyên nhân phải treo TK 1381 (thiếu) / 3381 (thừa) đến khi có biên bản xử lý, không ghi thẳng giá vốn hay thu nhập khác. Số lượng và giá trị không đổi.</p>
          ${fixes.length ? `<details>
            <summary>Xem ${fixes.length} phiếu đề xuất</summary>
            ${table(fixes)}
          </details>` : ""}
          ${excluded.length ? `<details>
            <summary>${excluded.length} phiếu cần sửa số lượng — không đổi tài khoản (thiếu ${formatVND(sum(excluded, "out"))}, thừa ${formatVND(sum(excluded, "in"))})</summary>
            <p class="debt-alert-warning-note">Các phiếu này điều chỉnh khi tồn kho đang âm hoặc làm tồn kho âm: đó là sai số lượng (nhập/xuất thiếu chứng từ, gõ nhầm), không phải thừa/thiếu kiểm kê. Cần sửa số lượng hoặc bổ sung phiếu nhập; đổi tài khoản sẽ để lại bút toán đảo giá vốn 632 treo.</p>
            ${table(excluded)}
          </details>` : ""}
          ${fixes.length ? `<button type="button" class="btn btn-primary btn-sm" data-role-required="write" onclick="applyInventoryAdjustCauseFixes()" style="margin-top: 8px;">Ghi nguyên nhân "chưa rõ" (${fixes.length})</button>` : ""}
        </div>
      </div>`;
}

// Bán lẻ ghi tiền hai lần (quy tắc và phép khớp trong accounting-engine.js: classifyRetailDoubleCash).
// Chỉ đọc; áp dụng qua applyRetailDoubleCashFixes() sau khi kế toán xác nhận.
function scanRetailDoubleCash() {
  return typeof classifyRetailDoubleCash === "function" ? classifyRetailDoubleCash(state) : { fixes: [], openings: [], review: [] };
}
function computeRetailDoubleCashFixes() {
  return scanRetailDoubleCash().fixes;
}

async function applyRetailDoubleCashFixes() {
  if (window.currentUser && window.currentUser.role === "viewer") {
    showToast("Tài khoản chỉ xem không được sửa chứng từ.", "error");
    return;
  }
  if (typeof recalculateAccounting !== "function") return; // bút toán Nợ 131 do recalculateAccounting sinh lại từ paymentMethod
  const scan = scanRetailDoubleCash();
  if (!scan.fixes.length) { showToast("Không còn hóa đơn bán lẻ nào ghi tiền hai lần.", "info"); return; }
  const net = scan.fixes.reduce((sum, r) => sum + r.amount, 0);
  const openingTotal = scan.openings.reduce((sum, o) => sum + o.debit, 0);
  const ok = typeof showConfirmModal === "function" ? await showConfirmModal({
    title: "Sửa bán lẻ ghi tiền hai lần",
    message: `Chuyển ${scan.fixes.length} hóa đơn/phiếu trả lại bán lẻ từ tiền mặt 111 sang công nợ 131 (giữ nguyên phiếu thu cuối tháng)${scan.openings.length ? ` và xóa dư Nợ đầu kỳ ảo của ${scan.openings.length} đối tác (${formatVND(openingTotal)})` : ""}? Quỹ 111 giảm ${formatVND(net)}; doanh thu không đổi. Sổ cái, công nợ và báo cáo được tính lại.`,
    confirmText: "Sửa bán lẻ",
    cancelText: "Hủy bỏ",
    type: "warning"
  }) : true;
  if (!ok) return;
  // Xóa đầu kỳ làm đổi số liệu các kỳ đã khóa: cần quyền như sửa số dư đầu kỳ bằng tay.
  if (scan.openings.length && typeof confirmOpeningBalanceEdit === "function" && !(await confirmOpeningBalanceEdit())) return;

  // Sửa theo cả đối tác: chuyển hóa đơn sang 131 mà không xóa đầu kỳ (hoặc ngược lại) sẽ ghi Nợ 131 hai lần,
  // nên đối tác có chứng từ thuộc kỳ đã khóa được bỏ qua toàn bộ.
  const ids = new Set(scan.fixes.map(r => String(r.id)));
  const targets = (state.vouchers || []).filter(v => v && (v.type === "sales" || v.type === "sales_return")
    && String(v.paymentMethod ?? "").trim() === "111" && ids.has(String(v.id)));
  const lockedPartners = new Set(targets.filter(isDebtVoucherLocked).map(v => String(v.partnerId)));
  const changed = [], clearedOpenings = [];
  let skipped = 0;
  targets.forEach(v => {
    if (lockedPartners.has(String(v.partnerId))) { skipped++; return; }
    v.paymentMethod = "131";
    v._updatedAt = Math.max(Date.now(), (Number(v._updatedAt) || 0) + 1);
    changed.push(v.id);
  });
  scan.openings.forEach(o => {
    const op = state.partnerOpeningBalances && state.partnerOpeningBalances[o.partnerId];
    if (!op || lockedPartners.has(o.partnerId) || Math.abs((Number(op.debit) || 0) - o.debit) > 0.005) return;
    state.partnerOpeningBalances[o.partnerId] = { ...op, debit: 0 };
    stampPartnerOpeningBalanceTs(o.partnerId);
    clearedOpenings.push(`${o.partnerId} ${Math.round(o.debit)}`);
  });
  if (!changed.length && !clearedOpenings.length) { if (skipped) showToast(lockedSkipNote(skipped).trim(), "warning"); return; }
  if (clearedOpenings.length) {
    if (typeof syncPartnerOpeningAccounts === "function") syncPartnerOpeningAccounts();
    else if (typeof applyPartnerOpeningTotals === "function") applyPartnerOpeningTotals(state);
  }
  recalculateAccounting(false);
  try {
    if (typeof saveStateAndSyncVoucher === "function") await saveStateAndSyncVoucher();
    else saveState();
  } catch (err) {
    console.error("[Debts] Lưu sửa bán lẻ thất bại:", err);
    showToast("Không lưu được thay đổi: " + err.message, "error");
    return;
  }
  if (typeof logUserAction === "function") {
    logUserAction("Sửa tài khoản", `Bán lẻ ghi tiền hai lần: ${changed.length} chứng từ 111 → 131 (${changed.slice(0, 30).join("; ")}${changed.length > 30 ? "…" : ""}); xóa dư Nợ đầu kỳ: ${clearedOpenings.join("; ") || "không"}`);
  }
  showToast(`Đã chuyển ${changed.length} chứng từ bán lẻ sang 131${clearedOpenings.length ? `, xóa đầu kỳ ảo của ${clearedOpenings.length} đối tác` : ""}.${lockedSkipNote(skipped)}`, "success");
  if (typeof filterDebts === "function") filterDebts();
}

function renderRetailDoubleCashBlock(scan, showDate) {
  const fixes = (scan && scan.fixes) || [], openings = (scan && scan.openings) || [], review = (scan && scan.review) || [];
  if (!fixes.length && !review.length) return "";
  const esc = escapeDebtAuditText;
  const net = fixes.reduce((sum, r) => sum + r.amount, 0);
  const openingTotal = openings.reduce((sum, o) => sum + o.debit, 0);
  const shown = fixes.slice(0, PARTNER_CASH_NO_DEBT_LIST_LIMIT);
  const partnerCell = r => esc(r.partnerName ? `${r.partnerName} (${r.partnerId})` : r.partnerId);
  return `
      <div class="debt-alert-warning" id="retail-double-cash-block">
        <div class="debt-alert-warning-header">
          <span>Bán lẻ ghi tiền mặt hai lần (hóa đơn Nợ 111 và phiếu thu Có 131)</span>
          <span class="badge badge-danger">${fixes.length.toLocaleString('vi-VN')} chứng từ</span>
        </div>
        <div class="debt-alert-warning-body">
          <div class="debt-audit-line"><span class="debt-audit-line-label">Quỹ 111 ghi trùng (hóa đơn − trả lại)</span><span class="debt-audit-line-value font-numeric text-danger">${formatVND(net)}</span></div>
          ${openings.length ? `<div class="debt-audit-line"><span class="debt-audit-line-label">Dư Nợ đầu kỳ ảo cần xóa (${openings.length} đối tác)</span><span class="debt-audit-line-value font-numeric text-danger">${formatVND(openingTotal)}</span></div>` : ""}
          <p class="debt-alert-warning-note">Hóa đơn bán lẻ ghi thẳng tiền mặt (Nợ 111/Có 511), rồi phiếu thu cuối tháng lại ghi Nợ 111/Có 131 cho cùng số tiền. Sửa: chuyển hóa đơn và phiếu trả lại sang công nợ 131, giữ phiếu thu (mang số chứng từ gốc). Chỉ đề xuất khi tổng theo đối tác khớp trong 2%: phiếu thu Có 131 (trừ bán chịu) ≈ bán ghi 111 khi không có đầu kỳ, hoặc dư Nợ đầu kỳ ≈ bán ghi 111 — khi đó "đầu kỳ" chính là doanh số các hóa đơn lập sau ngày mở sổ và được xóa để 131 không ghi Nợ hai lần. Doanh thu không đổi.</p>
          ${fixes.length ? `<details>
            <summary>Xem ${fixes.length} chứng từ đề xuất</summary>
            <div class="table-responsive" style="max-height: 300px; overflow-y: auto;">
              <table class="data-table" style="font-size: 12px; width: 100%;">
                <thead><tr><th>Số chứng từ</th><th>Ngày</th><th>Loại</th><th>Đối tác</th><th class="text-right">Số tiền</th></tr></thead>
                <tbody>${shown.map(r => `<tr>
              <td>${esc(r.id)}</td>
              <td>${showDate(r.date)}</td>
              <td>${r.type === "sales_return" ? "Trả lại" : "Hóa đơn"}</td>
              <td>${partnerCell(r)}</td>
              <td class="text-right font-numeric">${formatVND(r.amount)}</td>
            </tr>`).join("")}</tbody>
              </table>
            </div>${fixes.length > shown.length ? `<p class="debt-alert-warning-note">Hiển thị ${shown.length}/${fixes.length} chứng từ đầu tiên.</p>` : ""}
          </details>` : ""}
          ${openings.length ? `<details>
            <summary>${openings.length} số dư đầu kỳ sẽ xóa</summary>
            <table class="data-table" style="font-size: 12px; width: 100%;">
              <thead><tr><th>Đối tác</th><th class="text-right">Dư Nợ đầu kỳ</th><th class="text-right">Bán ghi 111 (thuần)</th><th class="text-right">Phiếu thu Có 131</th></tr></thead>
              <tbody>${openings.map(o => `<tr><td>${partnerCell(o)}</td><td class="text-right font-numeric">${formatVND(o.debit)}</td><td class="text-right font-numeric">${formatVND(o.cashSales)}</td><td class="text-right font-numeric">${formatVND(o.receipts131)}</td></tr>`).join("")}</tbody>
            </table>
          </details>` : ""}
          ${review.length ? `<details>
            <summary>${review.length} đối tác cần xem — số liệu không khớp, không tự sửa</summary>
            <p class="debt-alert-warning-note">Có phiếu thu Có 131 nhưng tổng không khớp hóa đơn ghi 111 (hoặc đầu kỳ). Cần đối chiếu chứng từ gốc rồi sửa tay.</p>
            <table class="data-table" style="font-size: 12px; width: 100%;">
              <thead><tr><th>Đối tác</th><th class="text-right">Bán ghi 111 (thuần)</th><th class="text-right">Phiếu thu Có 131</th><th class="text-right">Bán chịu 131</th><th class="text-right">Dư Nợ đầu kỳ</th><th class="text-right">Chênh lệch</th></tr></thead>
              <tbody>${review.map(r => `<tr><td>${partnerCell(r)}</td><td class="text-right font-numeric">${formatVND(r.cashSales)}</td><td class="text-right font-numeric">${formatVND(r.receipts131)}</td><td class="text-right font-numeric">${formatVND(r.creditSales)}</td><td class="text-right font-numeric">${formatVND(r.openingDebit)}</td><td class="text-right font-numeric">${formatVND(r.gap)}</td></tr>`).join("")}</tbody>
            </table>
          </details>` : ""}
          ${fixes.length ? `<button type="button" class="btn btn-primary btn-sm" data-role-required="write" onclick="applyRetailDoubleCashFixes()" style="margin-top: 8px;">Chuyển sang 131${openings.length ? " và xóa đầu kỳ ảo" : ""} (${fixes.length})</button>` : ""}
        </div>
      </div>`;
}

// Phiếu thu có danh sách hàng nhưng ghi thẳng Nợ 111/Có 511 (bán hàng nhập từ sổ quỹ): có doanh thu
// nhưng không có hóa đơn bán, không xuất kho, không ghi giá vốn. Tách thành hóa đơn bán hàng ghi nợ
// (recalc sinh Nợ 131/Có 511 và Nợ 632/Có 156 từ mặt hàng) + phiếu thu Có 131 — doanh thu và tiền không đổi.
function isCashSaleReceipt(v) {
  if (!v || v.type !== "receipt" || !v.partnerId || !Array.isArray(v.items) || !v.items.length) return false;
  if (!Array.isArray(v.entries) || !v.entries.length || !v.entries.every(e => e && String(e.credit || "").startsWith("511"))) return false;
  const itemsTotal = v.items.reduce((sum, it) => sum + (Number(it && it.amount) || 0), 0) + (Number(v.taxAmount) || 0);
  return Math.abs(itemsTotal - (Number(v.amount) || 0)) <= 1;
}

function computeCashSaleReceiptSplits() {
  return (state.vouchers || []).filter(isCashSaleReceipt)
    .map(v => ({ id: v.id, date: v.date || "", partnerId: String(v.partnerId), partnerName: v.partnerName || "", description: v.description || "", amount: Number(v.amount) || 0, itemCount: v.items.length }))
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
}

async function applyCashSaleReceiptSplits() {
  if (window.currentUser && window.currentUser.role === "viewer") {
    showToast("Tài khoản chỉ xem không được sửa chứng từ.", "error");
    return;
  }
  const candidates = (state.vouchers || []).filter(isCashSaleReceipt);
  // Hóa đơn mới cùng ngày phiếu thu nên chỉ cần xét kỳ khóa của phiếu thu.
  const receipts = candidates.filter(v => !isDebtVoucherLocked(v));
  const skipped = candidates.length - receipts.length;
  if (!receipts.length) { showToast(skipped ? lockedSkipNote(skipped).trim() : "Không còn phiếu thu bán hàng nào cần tách.", skipped ? "warning" : "info"); return; }
  const ok = typeof showConfirmModal === "function" ? await showConfirmModal({
    title: "Lập hóa đơn bán hàng cho phiếu thu",
    message: `Lập ${receipts.length} hóa đơn bán hàng (ghi nợ 131, xuất kho, ghi giá vốn) từ mặt hàng trên phiếu thu, và đổi phiếu thu sang Có 131? Doanh thu và tiền mặt không đổi; giá vốn và tồn kho được tính lại.`,
    confirmText: "Lập hóa đơn",
    cancelText: "Hủy bỏ",
    type: "warning"
  }) : true;
  if (!ok) return;
  const created = [];
  try {
    for (const v of receipts) {
      // Đẩy từng hóa đơn vào state ngay để số kế tiếp (tính theo state) không trùng khi offline.
      const saleId = typeof getCloudSafeVoucherId === "function"
        ? await getCloudSafeVoucherId({ prefix: "BH", fallbackBase: 44340 })
        : generateNextSalesVoucherId();
      const sale = {
        id: saleId, type: "sales", date: v.date,
        partnerId: v.partnerId, partnerName: v.partnerName || "",
        paymentMethod: "131",
        description: `Bán hàng ${v.partnerName || v.partnerId} (thu tiền ${v.id})`,
        items: v.items.map(({ cogsUnit, cogsAmount, ...item }) => ({ ...item })),
        taxRate: Number(v.taxRate) || 0,
        _updatedAt: Date.now()
      };
      if (typeof clientSessionId !== "undefined") sale._sessionId = clientSessionId;
      state.vouchers.push(sale);
      created.push([v, sale]);
    }
  } catch (err) {
    const ids = new Set(created.map(([, sale]) => sale.id));
    state.vouchers = state.vouchers.filter(x => !ids.has(x.id));
    console.error("[Debts] Không cấp được số hóa đơn:", err);
    showToast("Không cấp được số hóa đơn bán hàng: " + err.message, "error");
    return;
  }
  created.forEach(([v]) => {
    v.entries = v.entries.map(e => ({ ...e, credit: "131" }));
    delete v.items; delete v.taxRate; delete v.taxAmount; delete v.totalAmount;
    v._updatedAt = Math.max(Date.now(), (Number(v._updatedAt) || 0) + 1);
    if (typeof clientSessionId !== "undefined") v._sessionId = clientSessionId;
  });
  if (typeof recalculateAccounting === "function") recalculateAccounting(false);
  try {
    if (typeof saveStateAndSyncVoucher === "function") await saveStateAndSyncVoucher();
    else saveState();
  } catch (err) {
    console.error("[Debts] Lưu hóa đơn tách từ phiếu thu thất bại:", err);
    showToast("Không lưu được thay đổi: " + err.message, "error");
    return;
  }
  const log = created.map(([v, sale]) => `${v.id}→${sale.id}`);
  if (typeof logUserAction === "function") {
    logUserAction("Lập hóa đơn từ phiếu thu", `Tách ${log.length} phiếu thu Có 511: ${log.slice(0, 30).join("; ")}${log.length > 30 ? "…" : ""}`);
  }
  showToast(`Đã lập ${log.length} hóa đơn bán hàng từ phiếu thu.${lockedSkipNote(skipped)}`, "success");
  if (typeof filterDebts === "function") filterDebts();
}

function renderCashSaleReceiptSplitBlock(rows, showDate) {
  if (!rows || !rows.length) return "";
  const esc = escapeDebtAuditText;
  const shown = rows.slice(0, PARTNER_CASH_NO_DEBT_LIST_LIMIT);
  const total = rows.reduce((sum, r) => sum + r.amount, 0);
  const body = shown.map(r => `<tr>
              <td>${esc(r.id)}</td>
              <td>${showDate(r.date)}</td>
              <td>${esc(r.partnerName ? `${r.partnerName} (${r.partnerId})` : r.partnerId)}</td>
              <td class="text-right font-numeric">${formatVND(r.amount)}</td>
              <td class="text-right">${r.itemCount}</td>
              <td class="cell-clip" title="${esc(r.description)}">${esc(r.description)}</td>
            </tr>`).join("");
  const more = rows.length > shown.length ? `<p class="debt-alert-warning-note">Hiển thị ${shown.length}/${rows.length} phiếu đầu tiên.</p>` : "";
  return `
      <div class="debt-alert-warning" id="cash-sale-receipt-split-block">
        <div class="debt-alert-warning-header">
          <span>Phiếu thu bán hàng chưa có hóa đơn, chưa xuất kho</span>
          <span class="badge badge-danger">${rows.length.toLocaleString('vi-VN')} phiếu</span>
        </div>
        <div class="debt-alert-warning-body">
          <div class="debt-audit-line"><span class="debt-audit-line-label">Tổng doanh thu đã ghi Có 511 trên phiếu thu</span><span class="debt-audit-line-value font-numeric text-danger">${formatVND(total)}</span></div>
          <p class="debt-alert-warning-note">Phiếu thu có mặt hàng nhưng ghi thẳng Nợ 111/Có 511: hàng chưa xuất kho, chưa ghi giá vốn 632. Sửa: lập hóa đơn bán hàng ghi nợ 131 từ đúng mặt hàng trên phiếu (Nợ 131/Có 511, Nợ 632/Có 156), phiếu thu đổi sang Nợ 111/Có 131. Doanh thu và tiền không đổi.</p>
          <details>
            <summary>Xem ${rows.length} phiếu</summary>
            <div class="table-responsive" style="max-height: 300px; overflow-y: auto;">
              <table class="data-table" style="font-size: 12px; width: 100%;">
                <thead><tr><th>Số chứng từ</th><th>Ngày</th><th>Đối tác</th><th class="text-right">Số tiền</th><th class="text-right">Số mặt hàng</th><th>Diễn giải</th></tr></thead>
                <tbody>${body}</tbody>
              </table>
            </div>${more}
          </details>
          <button type="button" class="btn btn-primary btn-sm" data-role-required="write" onclick="applyCashSaleReceiptSplits()" style="margin-top: 8px;">Lập hóa đơn bán hàng (${rows.length})</button>
        </div>
      </div>`;
}

function renderPartnerCashWithoutDebtBlock(diag, showDate) {
  if (!diag) return "";
  const esc = escapeDebtAuditText;
  const label = 'Phiếu thu/chi có đối tác nhưng không hạch toán 131/331';
  const line = (text, value, cls = '') => `<div class="debt-audit-line"><span class="debt-audit-line-label">${text}</span><span class="debt-audit-line-value font-numeric ${cls}">${value}</span></div>`;
  if (!diag.count) {
    return `
      <div class="debt-audit-lines">${line(label, '0 phiếu', 'text-success')}</div>`;
  }
  const accountList = accounts => Object.entries(accounts)
    .sort((a, b) => b[1] - a[1])
    .map(([acc, amt]) => `TK ${esc(acc)}: ${formatVND(amt)}`)
    .join("; ") || "-";
  const review = diag.rows.filter(r => r.review);
  const normal = diag.rows.filter(r => !r.review);
  const table = (rows, withReason) => {
    const shown = rows.slice(0, PARTNER_CASH_NO_DEBT_LIST_LIMIT);
    const body = shown.map(r => `<tr>
              <td>${esc(r.id)}</td>
              <td>${showDate(r.date)}</td>
              <td>${esc(r.partnerName ? `${r.partnerName} (${r.partnerId})` : r.partnerId)}</td>
              <td class="text-right font-numeric">${formatVND(r.amount)}</td>
              <td>${esc(r.accounts)}</td>
              <td class="cell-clip" title="${esc(r.description || "")}">${esc(r.description || "")}</td>
              ${withReason ? `<td>${esc(r.reason || "")}</td>` : ""}
            </tr>`).join("");
    const more = rows.length > shown.length ? `<p class="debt-alert-warning-note">Hiển thị ${shown.length}/${rows.length} phiếu đầu tiên.</p>` : "";
    return `<div class="table-responsive" style="max-height: 300px; overflow-y: auto;">
              <table class="data-table" style="font-size: 12px; width: 100%;">
                <thead><tr><th>Số chứng từ</th><th>Ngày</th><th>Đối tác</th><th class="text-right">Số tiền</th><th>TK đối ứng</th><th>Diễn giải</th>${withReason ? "<th>Cần xem vì</th>" : ""}</tr></thead>
                <tbody>${body}</tbody>
              </table>
            </div>${more}`;
  };
  const reviewTotal = review.reduce((s, r) => s + r.amount, 0);
  const normalTotal = normal.reduce((s, r) => s + r.amount, 0);
  return `
      <div class="debt-alert-warning">
        <div class="debt-alert-warning-header">
          <span>${label}</span>
          <span class="badge ${review.length ? 'badge-danger' : 'badge-success'}">${review.length.toLocaleString('vi-VN')} cần xem</span>
          <span class="badge badge-secondary">${diag.count.toLocaleString('vi-VN')} phiếu</span>
        </div>
        <div class="debt-alert-warning-body">
          ${line(`Cần xem (${review.length})`, formatVND(reviewTotal), review.length ? 'text-danger' : 'text-success')}
          ${line(`Bình thường (${normal.length}) — lương, BHXH, thuế, chi phí, tài sản, vay và lãi ngân hàng`, formatVND(normalTotal))}
          ${line(`Phiếu thu (${diag.receipts.count}) — TK ghi Có: ${accountList(diag.receipts.accounts)}`, formatVND(diag.receipts.total), 'text-warning')}
          ${line(`Phiếu chi (${diag.payments.count}) — TK ghi Nợ: ${accountList(diag.payments.accounts)}`, formatVND(diag.payments.total), 'text-warning')}
          <p class="debt-alert-warning-note">Các phiếu này không làm thay đổi công nợ nên Sổ cái 131 và công nợ chi tiết vẫn khớp. Nhóm "Cần xem" có thể hạch toán sai tài khoản; nhóm "Bình thường" đúng bản chất, chỉ gắn đối tác cho tiện tra cứu.</p>
          ${review.length ? `<details open>
            <summary>Xem ${review.length} phiếu cần xem</summary>
            ${table(review, true)}
          </details>` : ""}
          ${normal.length ? `<details>
            <summary>Xem ${normal.length} phiếu bình thường</summary>
            ${table(normal, false)}
          </details>` : ""}
        </div>
      </div>`;
}

function renderPossibleDoubleRefundBlock(diag, showDate) {
  if (!diag || !diag.count) return "";
  const esc = escapeDebtAuditText;
  const label = 'Có thể chi hoàn tiền 2 lần';
  const line = (text, value, cls = '') => `<div class="debt-audit-line"><span class="debt-audit-line-label">${text}</span><span class="debt-audit-line-value font-numeric ${cls}">${value}</span></div>`;
  const shown = diag.rows.slice(0, PARTNER_CASH_NO_DEBT_LIST_LIMIT);
  const rowsHtml = shown.map(r => `<tr>
              <td>${esc(r.id)}</td>
              <td>${showDate(r.date)}</td>
              <td>${esc(r.partnerName ? `${r.partnerName} (${r.partnerId})` : r.partnerId)}</td>
              <td class="text-right font-numeric">${formatVND(r.amount)}</td>
              <td>${esc(r.description)}</td>
              <td>${esc(r.returnId)} (${showDate(r.returnDate)})</td>
            </tr>`).join("");
  const moreNote = diag.rows.length > shown.length
    ? `<p class="debt-alert-warning-note">Hiển thị ${shown.length}/${diag.rows.length} phiếu đầu tiên.</p>` : "";
  return `
      <div class="debt-alert-warning">
        <div class="debt-alert-warning-header">
          <span>${label}</span>
          <span class="badge badge-danger">${diag.count.toLocaleString('vi-VN')} phiếu</span>
        </div>
        <div class="debt-alert-warning-body">
          ${line('Tổng số tiền', formatVND(diag.total), 'text-danger')}
          <p class="debt-alert-warning-note">Phiếu chi cho khách ghi "trả lại"/"hoàn" trong khi cùng khách đã có phiếu trả hàng hoàn tiền (Có 111/112) cùng số tiền trong vòng ±7 ngày. Cần kiểm tra lại để tránh hoàn tiền trùng.</p>
          <details>
            <summary>Xem danh sách phiếu</summary>
            <div class="table-responsive" style="max-height: 300px; overflow-y: auto;">
              <table class="data-table" style="font-size: 12px; width: 100%;">
                <thead><tr><th>Số chứng từ</th><th>Ngày</th><th>Đối tác</th><th class="text-right">Số tiền</th><th>Diễn giải</th><th>Phiếu trả hàng</th></tr></thead>
                <tbody>${rowsHtml}</tbody>
              </table>
            </div>
            ${moreNote}
          </details>
        </div>
      </div>`;
}

// =====================================================================
// TAB: TỔNG QUAN — render KPI cards + breakdown table + audit
// =====================================================================
function renderDebtOverview(allDebts, dateRange) {
  const kpiEl = document.getElementById('debt-overview-kpis');
  const breakdownEl = document.getElementById('debt-overview-breakdown-body');
  const auditEl = document.getElementById('debt-audit-content');

  // Build category stats
  const cats = { individual: { rec: 0, overpaid: 0, count: 0 }, project: { rec: 0, overpaid: 0, count: 0 }, company: { rec: 0, overpaid: 0, count: 0 }, unmatched: { rec: 0, overpaid: 0, count: 0 } };
  let totalRec = 0, totalPay = 0, totalNetRec = 0, partnersWithDebt = 0, partnersOverpaid = 0;
  let totalSupplierReceivable = 0;

  const partnerMap = {};
  (state.partners || []).forEach(p => partnerMap[p.id] = p);

  let unmatchedBucket = null;

  allDebts.forEach(d => {
    if (d.type === "unmatched") unmatchedBucket = d;
    // Mỗi đồng chỉ vào đúng một thẻ: phía 131 → phải thu/trả thừa, phía 331 → phải trả/NCC trả thừa.
    const parts = getDebtKpiParts(d);
    if (parts.receivable > 0 || parts.overpaid > 0) {
      if (parts.receivable > 0) { totalRec += parts.receivable; partnersWithDebt++; }
      if (parts.overpaid > 0) { partnersOverpaid++; }
      totalNetRec += parts.receivable - parts.overpaid;
      const cat = d.type === "unmatched" ? "unmatched" : classifyPartnerCategory(partnerMap[d.id] || { name: d.name });
      const cs = cats[cat] || cats.project;
      cs.rec += parts.receivable;
      cs.overpaid += parts.overpaid;
      cs.count++;
    }
    totalPay += parts.payable;
    totalSupplierReceivable += parts.supplierReceivable;
  });

  const totalRowOvp = cats.individual.overpaid + cats.project.overpaid + cats.company.overpaid + cats.unmatched.overpaid;

  // KPI cards
  if (kpiEl) {
    const kpiData = [
      { label: 'Tổng Phải Thu', value: totalRec, hint: 'TK 131 — Dư Nợ', icon: 'M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z', accent: 'var(--color-success)' },
      { label: 'Tổng Phải Trả NCC', value: totalPay, hint: 'TK 331 — Dư Có', icon: 'M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z', accent: 'var(--color-warning)' },
      { label: 'Đối tác có công nợ', value: partnersWithDebt, hint: 'Đối tác Dư Nợ', icon: 'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z', accent: 'var(--color-primary)', isCount: true },
      { label: 'Đối tác trả thừa', value: partnersOverpaid, hint: 'Đối tác Dư Có', icon: 'M9 14l6-6m-5.5.5h.01m4.99 5h.01M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16l3.5-2 3.5 2 3.5-2 3.5 2zM10 8.5a.5.5 0 11-1 0 .5.5 0 011 0zm5 5a.5.5 0 11-1 0 .5.5 0 011 0z', accent: 'var(--color-danger)', isCount: true }
    ];
    // NCC trả thừa (dư Nợ 331) = khoản phải thu lại từ NCC — hiển thị để không "biến mất"
    // Chú thích ngắn bằng lời thường; giải thích kỹ thuật nằm trong tooltip của thẻ
    kpiData[0].hint = 'Khách còn nợ công ty (TK 131)';
    kpiData[0].tip = 'Tổng Dư Nợ TK 131 của khách hàng, kể cả đối tác vừa mua vừa bán và nhóm chứng từ chưa khớp đối tác.';
    kpiData[1].hint = 'Công ty còn nợ nhà cung cấp (TK 331)';
    kpiData[1].tip = 'Tổng Dư Có TK 331. Khoản phải trả của đối tác hai chiều cũng nằm ở đây, không trừ vào phải thu.';
    kpiData[2].hint = 'Số khách còn nợ';
    kpiData[3].hint = 'Số khách đã trả dư tiền';
    if (totalSupplierReceivable > 0) {
      kpiData.push({ label: 'NCC Trả Thừa (Phải Thu Lại)', value: totalSupplierReceivable, hint: 'Dư Nợ TK 331', icon: 'M16 15v-1a4 4 0 00-4-4H8m0 0l3 3m-3-3l3-3m9 14V5a2 2 0 00-2-2H6a2 2 0 00-2 2v16l4-2 4 2 4-2 4 2z', accent: 'var(--color-info)' });
    }
    if (kpiData.length > 4) {
      kpiData[4].hint = 'Nhà cung cấp đang giữ tiền của công ty';
      kpiData[4].tip = 'Dư Nợ TK 331 (đã trả trước / trả dư cho NCC). Không cộng trùng vào tổng phải thu khách.';
    }
    kpiEl.innerHTML = kpiData.map(k => `
      <div class="kpi-card" style="--card-accent: ${k.accent}"${k.tip ? ` title="${k.tip}"` : ''}>
        <div class="kpi-info">
          <span class="kpi-label">${k.label}</span>
          <span class="kpi-value font-numeric">${k.isCount ? k.value.toLocaleString('vi-VN') : formatVND(k.value)}</span>
          <span class="kpi-trend">${k.hint}</span>
        </div>
        <div class="kpi-icon-wrapper">
          <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="${k.icon}"></path></svg>
        </div>
      </div>
    `).join('');
  }

  // Breakdown table — 2 rows: Khách Cá Nhân (gộp toàn bộ cá nhân + công trình) + Trong đó: Công nợ theo Công ty
  if (breakdownEl) {
    const nonCompanyRec = cats.individual.rec + cats.project.rec + cats.company.rec;
    const nonCompanyOvp = cats.individual.overpaid + cats.project.overpaid + cats.company.overpaid;
    const nonCompanyNet = nonCompanyRec - nonCompanyOvp;
    const nonCompanyCount = cats.individual.count + cats.project.count + cats.company.count;
    const compRec = cats.company.rec + cats.project.rec;
    const compOvp = cats.company.overpaid + cats.project.overpaid;
    const compNet = compRec - compOvp;
    const compCount = cats.company.count + cats.project.count;
    const totalRowRec = nonCompanyRec + cats.unmatched.rec;
    const totalRowNet = nonCompanyNet + cats.unmatched.rec - cats.unmatched.overpaid;
    const totalRowCount = nonCompanyCount + cats.unmatched.count;
    const catRows = [
      { label: 'Khách Cá Nhân / Công trình (Tổng)', icon: '👤', rec: nonCompanyRec, ovp: nonCompanyOvp, net: nonCompanyNet, count: nonCompanyCount, rowClass: 'debt-breakdown-main-row' },
      { label: 'Trong đó: Công nợ theo Công ty', icon: '🏢', rec: compRec, ovp: compOvp, net: compNet, count: compCount, rowClass: 'debt-breakdown-sub-row' }
    ];
    if (unmatchedBucket) catRows.push({ label: 'Chưa khớp đối tác — cần đối chiếu', icon: '⚠', rec: cats.unmatched.rec, ovp: cats.unmatched.overpaid, net: cats.unmatched.rec - cats.unmatched.overpaid, count: cats.unmatched.count, rowClass: 'debt-breakdown-main-row' });
    const rows = catRows.map(cr => `<tr class="${cr.rowClass}">
      <td><span class="debt-breakdown-label">${cr.icon} ${cr.label}</span></td>
      <td class="text-right font-numeric">${cr.count.toLocaleString('vi-VN')}</td>
      <td class="text-right font-numeric text-success">${cr.rec > 0 ? formatVND(cr.rec).replace('đ', '') : '-'}</td>
      <td class="text-right font-numeric text-warning">${cr.ovp > 0 ? formatVND(cr.ovp).replace('đ', '') : '-'}</td>
      <td class="text-right font-numeric debt-breakdown-net ${cr.net >= 0 ? 'text-success' : 'text-danger'}">${formatVND(cr.net).replace('đ', '')}</td>
    </tr>`);
    rows.push(`<tr class="debt-breakdown-total-row">
      <td><span class="debt-breakdown-total-label">TỔNG CỘNG</span></td>
      <td class="text-right font-numeric">${totalRowCount.toLocaleString('vi-VN')}</td>
      <td class="text-right font-numeric text-success">${formatVND(totalRowRec).replace('đ', '')}</td>
      <td class="text-right font-numeric text-warning">${formatVND(totalRowOvp).replace('đ', '')}</td>
      <td class="text-right font-numeric text-success debt-breakdown-net">${formatVND(totalRowNet).replace('đ', '')}</td>
    </tr>`);
    breakdownEl.innerHTML = rows.join('');
  }

  // Audit section — đối chiếu với Sổ cái THẬT (getAccountBalance), không tự so với chính mình
  if (auditEl) {
    const range = dateRange || (typeof getDebtDateRange === "function" ? getDebtDateRange() : { fromDate: "", toDate: "" });
    const fromDate = range.fromDate || "";
    const toDate = range.toDate || "";
    const rec = computeDebt131Reconciliation(allDebts, fromDate, toDate);
    const showDate = (v) => escapeDebtAuditText(typeof formatDateDisplay === "function" ? formatDateDisplay(v) : v);
    const signed = (v) => `${v < 0 ? '−' : '+'}${formatVND(Math.abs(v))}`;
    const line = (label, value, cls = '') => `<div class="debt-audit-line"><span class="debt-audit-line-label">${label}</span><span class="debt-audit-line-value font-numeric ${cls}">${value}</span></div>`;
    const diffBadge = (matched, diff, prefix = 'Lệch') => matched
      ? '<span class="badge badge-success debt-audit-match-badge">Khớp</span>'
      : `<span class="badge badge-danger debt-audit-match-badge">${prefix} ${formatVND(Math.abs(diff))}</span>`;
    const closeLabel = toDate ? `đến ${showDate(toDate)}` : 'cuối kỳ';
    const netRec = totalRec - totalRowOvp;

    let ledgerPanel;
    if (!rec.available) {
      ledgerPanel = `<div class="debt-audit-lines">${line('Sổ cái TK 131', 'Không đọc được Sổ cái', 'text-danger')}</div>`;
    } else {
      const periodLines = fromDate ? `
            ${line(`Sổ cái TK 131 đầu kỳ (trước ${showDate(fromDate)})`, formatVND(rec.ledgerOpen))}
            ${line('Công nợ chi tiết (Σ 131) đầu kỳ', formatVND(rec.detailOpen))}
            ${line('Chênh lệch đầu kỳ', `<span class="${rec.openMatched ? 'text-success' : 'text-danger'}">${formatVND(rec.openDiff)}</span>`)}` : '';
      ledgerPanel = `
          <div class="debt-audit-lines">
            ${line(`Sổ cái TK 131 (số dư ${closeLabel}, Nợ − Có)`, formatVND(rec.ledgerClose))}
            ${line('Công nợ chi tiết (Σ 131)', formatVND(rec.detailClose))}
            <div class="debt-audit-line debt-audit-line-total">
              <span class="debt-audit-line-label">Chênh lệch (Sổ cái − Chi tiết)</span>
              <span class="debt-audit-line-value debt-audit-final-value">
                <span class="font-numeric ${rec.closeMatched ? 'text-success' : 'text-danger'}">${formatVND(rec.closeDiff)}</span>
                ${diffBadge(rec.closeMatched, rec.closeDiff)}
              </span>
            </div>${periodLines}
            ${line('Số dư đầu kỳ khai báo trên Sổ cái TK 131', formatVND(rec.initialLedgerOpening))}
            ${line('Σ số dư đầu kỳ đối tác (phía 131)', formatVND(rec.partnerOpeningSum))}
            <div class="debt-audit-line">
              <span class="debt-audit-line-label">Chênh lệch số dư đầu kỳ</span>
              <span class="debt-audit-line-value debt-audit-final-value">
                <span class="font-numeric ${rec.initialOpeningMatched ? 'text-success' : 'text-danger'}">${formatVND(rec.initialOpeningDiff)}</span>
                ${rec.initialOpeningMatched ? '' : `<span class="badge badge-danger">Lệch đầu kỳ ${formatVND(Math.abs(rec.initialOpeningDiff))}</span>`}
              </span>
            </div>
            ${rec.initialOpeningMatched ? '' : `<p class="debt-alert-warning-note">Số dư đầu kỳ TK 131/331 là tổng số dư đầu kỳ từng đối tác. Lệch thường do số dư đối tác được sửa trên máy khác rồi đồng bộ về mà tổng chưa được cộng lại.</p>
            <button type="button" class="btn btn-secondary btn-sm" data-role-required="write" onclick="resyncPartnerOpeningTotals()">Cộng lại số dư đầu kỳ 131/331 theo chi tiết đối tác</button>`}
          </div>`;
    }

    auditEl.innerHTML = `
      <div class="debt-audit-grid">
        <div class="debt-audit-panel">
          <div class="debt-audit-panel-header">
            <span class="debt-audit-step">①</span>
            <span>Kiểm toán T-tài khoản 131 — đối chiếu Sổ cái</span>
          </div>${ledgerPanel}
        </div>
        <div class="debt-audit-panel">
          <div class="debt-audit-panel-header">
            <span class="debt-audit-step">②</span>
            <span>Từ Σ 131 đến KPI phải thu ròng</span>
          </div>
          <div class="debt-audit-lines">
            ${line('Công nợ chi tiết (Σ 131)', formatVND(rec.detailClose))}
            ${line('Phiếu chi cho khách hạch toán Nợ 331 (đọc là Nợ 131 theo chuẩn)', signed(rec.refund331Adj), 'text-warning')}
            ${Math.abs(rec.other331Adj) > 1 ? line('Điều chỉnh 331 (đối tác vai trò NCC / hai chiều / chưa khớp)', signed(rec.other331Adj), 'text-warning') : ''}
            ${line('KPI Tổng phải thu (Dư Nợ)', formatVND(totalRec), 'text-success')}
            ${line('− Khách trả thừa/trả trước (Dư Có)', `−${formatVND(totalRowOvp)}`, 'text-warning')}
            <div class="debt-audit-line debt-audit-line-total">
              <span class="debt-audit-line-label">= Số dư ròng phải thu (KPI)</span>
              <span class="debt-audit-line-value font-numeric text-success">${formatVND(netRec)}</span>
            </div>
          </div>
        </div>
      </div>
      ${renderOrphanPartnerRelinkBlock(rec.orphanPartnerRelinks, showDate)}
      ${renderCashAccountFixBlock(rec.cashAccountFixes, showDate)}
      ${renderBankChannelFixBlock(rec.bankChannelFixes, showDate)}
      ${renderRetailDoubleCashBlock(rec.retailDoubleCash, showDate)}
      ${renderInventoryAdjustCauseBlock(rec.inventoryAdjustCauses, showDate)}
      ${renderCashSaleReceiptSplitBlock(rec.cashSaleReceiptSplits, showDate)}
      ${renderPartnerCashWithoutDebtBlock(rec.partnerCashWithoutDebt, showDate)}
      ${renderPossibleDoubleRefundBlock(rec.possibleDoubleRefunds, showDate)}
      ${unmatchedBucket ? `
      <div class="debt-alert-warning">
        <div class="debt-alert-warning-header">
          <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path></svg>
          <span>Chứng từ chưa khớp đối tác</span>
          <span class="badge badge-danger">${(unmatchedBucket.orphanPartnerIds || []).length} mã</span>
        </div>
        <div class="debt-alert-warning-body">
          <div class="debt-audit-line"><span class="debt-audit-line-label">Dư Nợ / Dư Có của nhóm chưa khớp</span><span class="debt-audit-line-value font-numeric text-danger">${formatVND(unmatchedBucket.closingDebit || 0)} / ${formatVND(unmatchedBucket.closingCredit || 0)}</span></div>
          <p class="debt-alert-warning-note">Các mã: ${(unmatchedBucket.orphanPartnerIds || []).slice(0, 10).map(id => escapeDebtAuditText(unmatchedPartnerLabel(id))).join(", ")}${(unmatchedBucket.orphanPartnerIds || []).length > 10 ? "…" : ""} — mở tab <a href="#" onclick="switchDebtsViewTab('project'); return false;" style="color:var(--color-danger); font-weight:700;">Khách Cá Nhân</a>: dòng cảnh báo màu đỏ ở <strong>đầu bảng</strong>. Số phát sinh đã được tính vào tổng; không tự gán sang đối tác có tên gần giống.</p>
          ${unmatchedBucket.orphanOpeningBalances && unmatchedBucket.orphanOpeningBalances.length ? `<p class="debt-alert-warning-note"><strong>${unmatchedBucket.orphanOpeningBalances.length} số dư đầu kỳ còn lưu của đối tác không tồn tại:</strong> Nợ ${formatVND(unmatchedBucket.orphanOpeningDebit)} / Có ${formatVND(unmatchedBucket.orphanOpeningCredit)}. Đây là dữ liệu chưa xác minh, <strong>chưa cộng vào tổng</strong>; cần xác nhận mã đối tác và quyết định khôi phục trước khi ghi nhận.</p>` : ""}
        </div>
      </div>` : ""}`;
  }
}

// =====================================================================
// TAB: KHÁCH CÁ NHÂN — render table
// =====================================================================
function renderDebtsIndividualTable() {
  const tbody = document.getElementById('debts-individual-body');
  const paginEl = document.getElementById('debts-individual-pagination');
  const infoEl = document.getElementById('debts-individual-info');
  if (!tbody) return;

  const perPage = 30;
  const total = filteredIndividualList.length;
  const totalPages = Math.ceil(total / perPage) || 1;
  if (debtsIndividualPage > totalPages) debtsIndividualPage = totalPages;
  if (debtsIndividualPage < 1) debtsIndividualPage = 1;

  const startIdx = (debtsIndividualPage - 1) * perPage;
  const pageItems = filteredIndividualList.slice(startIdx, startIdx + perPage);

  if (infoEl) infoEl.innerText = `Hiển thị ${startIdx + 1}–${Math.min(startIdx + perPage, total)} trong số ${total} khách cá nhân (Trang ${debtsIndividualPage}/${totalPages})`;

  tbody.innerHTML = '';

  // Totals row
  let totOD = 0, totOC = 0, totDT = 0, totCT = 0, totCD = 0, totCC = 0;
  filteredIndividualList.forEach(d => { totOD += d.openingDebit || 0; totOC += d.openingCredit || 0; totDT += d.debitTrans || 0; totCT += d.creditTrans || 0; totCD += d.closingDebit || 0; totCC += d.closingCredit || 0; });
  const trTot = document.createElement('tr');
  trTot.style.fontWeight = 'bold'; trTot.style.backgroundColor = 'var(--bg-tertiary)'; trTot.style.borderBottom = '2px solid var(--border-color)';
  trTot.innerHTML = `<td></td><td></td><td style="font-weight:bold;">TỔNG CỘNG</td>
    <td style="text-align:right;" class="font-numeric">${totOD > 0 ? formatVND(totOD).replace('đ', '') : '-'}</td>
    <td style="text-align:right;" class="font-numeric">${totOC > 0 ? formatVND(totOC).replace('đ', '') : '-'}</td>
    <td style="text-align:right; color:var(--color-primary);" class="font-numeric">${totDT > 0 ? formatVND(totDT).replace('đ', '') : '-'}</td>
    <td style="text-align:right; color:var(--color-warning);" class="font-numeric">${totCT > 0 ? formatVND(totCT).replace('đ', '') : '-'}</td>
    <td style="text-align:right; color:var(--color-success);" class="font-numeric">${totCD > 0 ? formatVND(totCD).replace('đ', '') : '-'}</td>
    <td style="text-align:right; color:var(--color-warning);" class="font-numeric">${totCC > 0 ? formatVND(totCC).replace('đ', '') : '-'}</td>
    <td></td>`;
  tbody.appendChild(trTot);

  pageItems.forEach(d => {
    const tr = document.createElement('tr');
    const escapedId = escapeHtmlAttr(d.id);
    tr.className = 'clickable-row';
    tr.setAttribute('data-type', 'partner'); tr.setAttribute('data-id', escapedId);
    tr.innerHTML = `
      <td style="text-align:center;"><input type="checkbox" class="debt-checkbox" value="${escapeDebtAuditText(d.id)}"></td>
      <td style="font-weight:bold; color:var(--color-primary);">${escapeDebtAuditText(d.id)}</td>
      <td style="font-weight:600;"><a href="#" onclick="viewPartnerLedger('${escapedId}'); return false;" style="color:inherit; text-decoration:underline;">${escapeDebtAuditText(d.name)}</a></td>
      <td style="text-align:right;" class="font-numeric">${d.openingDebit > 0 ? formatVND(d.openingDebit).replace('đ', '') : '-'}</td>
      <td style="text-align:right;" class="font-numeric">${d.openingCredit > 0 ? formatVND(d.openingCredit).replace('đ', '') : '-'}</td>
      <td style="text-align:right; color:var(--color-primary);" class="font-numeric">${d.debitTrans > 0 ? formatVND(d.debitTrans).replace('đ', '') : '-'}</td>
      <td style="text-align:right; color:var(--color-warning);" class="font-numeric">${d.creditTrans > 0 ? formatVND(d.creditTrans).replace('đ', '') : '-'}</td>
      <td style="text-align:right; font-weight:700;" class="font-numeric ${d.closingDebit > 0 ? 'text-success' : ''}">${d.closingDebit > 0 ? formatVND(d.closingDebit).replace('đ', '') : '-'}</td>
      <td style="text-align:right; font-weight:700;" class="font-numeric ${d.closingCredit > 0 ? 'text-warning' : ''}">${d.closingCredit > 0 ? formatVND(d.closingCredit).replace('đ', '') : '-'}</td>
      <td style="text-align:center;">
        <div style="display:flex; gap:4px; justify-content:center;">
          <button class="btn btn-secondary btn-sm" onclick="viewPartnerLedger('${escapedId}')" style="padding:2px 8px;">Xem Sổ</button>
          <button class="btn btn-primary btn-sm" onclick="promptEditPartnerOpeningDebt('${escapedId}')" style="padding:2px 8px;">Sửa</button>
        </div>
      </td>`;
    tbody.appendChild(tr);
  });

  // Pagination
  if (paginEl) {
    if (totalPages <= 1) { paginEl.style.display = 'none'; return; }
    paginEl.style.display = 'flex';
    let html = `<span style="font-size:12px; color:var(--text-secondary); font-weight:500;">${startIdx + 1}–${Math.min(startIdx + perPage, total)} của ${total}</span><div style="display:flex; gap:4px; align-items:center;">`;
    html += `<button class="btn btn-secondary btn-sm" onclick="changeDebtsIndividualPage(1)" ${debtsIndividualPage === 1 ? 'disabled' : ''} style="padding:4px 10px; font-size:12px;">« Đầu</button>`;
    html += `<button class="btn btn-secondary btn-sm" onclick="changeDebtsIndividualPage(${debtsIndividualPage - 1})" ${debtsIndividualPage === 1 ? 'disabled' : ''} style="padding:4px 10px; font-size:12px;">‹ Trước</button>`;
    const sp = Math.max(1, debtsIndividualPage - 2), ep = Math.min(totalPages, debtsIndividualPage + 2);
    for (let p = sp; p <= ep; p++) html += `<button class="btn ${p === debtsIndividualPage ? 'btn-success' : 'btn-secondary'} btn-sm" onclick="changeDebtsIndividualPage(${p})" style="padding:4px 10px; font-size:12px;">${p}</button>`;
    html += `<button class="btn btn-secondary btn-sm" onclick="changeDebtsIndividualPage(${debtsIndividualPage + 1})" ${debtsIndividualPage === totalPages ? 'disabled' : ''} style="padding:4px 10px; font-size:12px;">Sau ›</button>`;
    html += `<button class="btn btn-secondary btn-sm" onclick="changeDebtsIndividualPage(${totalPages})" ${debtsIndividualPage === totalPages ? 'disabled' : ''} style="padding:4px 10px; font-size:12px;">Cuối »</button></div>`;
    paginEl.innerHTML = html;
  }
}

function changeDebtsIndividualPage(p) { debtsIndividualPage = p; renderDebtsIndividualTable(); }

// =====================================================================
// TAB: CÔNG TY — build grouped list + render table
// =====================================================================
function buildCompanyGroupedList(companyDebts) {
  const groups = {};
  companyDebts.forEach(d => {
    const p = (state.partners || []).find(x => x.id === d.id);
    if (!p) return;

    let key;
    let parentName;
    if (p.type === 'enterprise') {
      key = p.id;
      parentName = p.name;
    } else if (p.type === 'project') {
      const parentEnt = (state.partners || []).find(x => x.id === p.parentId && x.type === 'enterprise');
      if (parentEnt) {
        key = parentEnt.id;
        parentName = parentEnt.name;
      } else {
        // Công trình chưa có (hoặc mất) DN mẹ là một con nợ riêng: không cộng chung với
        // các công trình không liên quan khác vào một dòng "Doanh nghiệp chưa xác định".
        key = `unassigned:${p.id}`;
        parentName = `${p.name} (chưa gán DN mẹ)`;
      }
    } else {
      return;
    }

    if (!groups[key]) {
      groups[key] = { displayName: parentName, key, openingDebit: 0, openingCredit: 0, debitTrans: 0, creditTrans: 0, closingDebit: 0, closingCredit: 0,
        receivable: 0, overpaid: 0, payable: 0, supplierReceivable: 0, childIds: [], childNames: [], children: [] };
    }
    const g = groups[key];
    g.openingDebit += d.openingDebit || 0;
    g.openingCredit += d.openingCredit || 0;
    g.debitTrans += d.debitTrans || 0;
    g.creditTrans += d.creditTrans || 0;
    const parts = getDebtKpiParts(d);
    g.receivable += parts.receivable;
    g.overpaid += parts.overpaid;
    g.payable += parts.payable;
    g.supplierReceivable += parts.supplierReceivable;
    g.childIds.push(d.id);
    g.childNames.push(d.name);
    g.children.push(d);
  });

  // Các công trình cấn trừ với nhau trên 131 (công ty nợ ròng) và trên 331; không bù trừ 131 với 331.
  return Object.values(groups)
    .map(g => {
      const net131 = g.receivable - g.overpaid;
      const net331 = g.payable - g.supplierReceivable;
      g.closingDebit = Math.max(net131, 0) + Math.max(-net331, 0);
      g.closingCredit = Math.max(-net131, 0) + Math.max(net331, 0);
      return g;
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'vi'));
}

function renderDebtsCompanyGroupedTable() {
  const tbody = document.getElementById('debts-company-body');
  const paginEl = document.getElementById('debts-company-pagination');
  const infoEl = document.getElementById('debts-company-info');
  if (!tbody) return;

  const perPage = 30;
  const total = filteredCompanyGroupedList.length;
  const totalPages = Math.ceil(total / perPage) || 1;
  if (debtsCompanyPage > totalPages) debtsCompanyPage = totalPages;
  if (debtsCompanyPage < 1) debtsCompanyPage = 1;

  const startIdx = (debtsCompanyPage - 1) * perPage;
  const pageItems = filteredCompanyGroupedList.slice(startIdx, startIdx + perPage);

  // Build global cache for safe onclick — index maps to {name, childIds, children}
  _companyGroupCache = filteredCompanyGroupedList.map(g => ({ name: g.displayName, childIds: g.childIds, children: g.children }));

  if (infoEl) infoEl.innerText = `Công nợ Theo Công Ty — ${total} công ty (${startIdx + 1}–${Math.min(startIdx + perPage, total)})`;

  tbody.innerHTML = '';

  // Totals row
  let totOD = 0, totOC = 0, totDT = 0, totCT = 0, totCD = 0, totCC = 0;
  filteredCompanyGroupedList.forEach(g => { totOD += g.openingDebit || 0; totOC += g.openingCredit || 0; totDT += g.debitTrans || 0; totCT += g.creditTrans || 0; totCD += g.closingDebit || 0; totCC += g.closingCredit || 0; });
  const trTot = document.createElement('tr');
  trTot.style.fontWeight = 'bold'; trTot.style.backgroundColor = 'var(--bg-tertiary)'; trTot.style.borderBottom = '2px solid var(--border-color)';
  trTot.innerHTML = `<td style="font-weight:bold;">TỔNG CỘNG</td><td></td>
    <td style="text-align:right;" class="font-numeric">${totOD > 0 ? formatVND(totOD).replace('đ', '') : '-'}</td>
    <td style="text-align:right;" class="font-numeric">${totOC > 0 ? formatVND(totOC).replace('đ', '') : '-'}</td>
    <td style="text-align:right; color:var(--color-primary);" class="font-numeric">${totDT > 0 ? formatVND(totDT).replace('đ', '') : '-'}</td>
    <td style="text-align:right; color:var(--color-warning);" class="font-numeric">${totCT > 0 ? formatVND(totCT).replace('đ', '') : '-'}</td>
    <td style="text-align:right; color:var(--color-success);" class="font-numeric">${totCD > 0 ? formatVND(totCD).replace('đ', '') : '-'}</td>
    <td style="text-align:right; color:var(--color-warning);" class="font-numeric">${totCC > 0 ? formatVND(totCC).replace('đ', '') : '-'}</td>
    <td></td>`;
  tbody.appendChild(trTot);

  pageItems.forEach((g, localIdx) => {
    const globalIdx = startIdx + localIdx; // index into _companyGroupCache
    const countBadge = g.childIds.length > 1
      ? `<span style="display:inline-block; background:var(--color-primary); color:#fff; border-radius:9px; padding:1px 8px; font-size:11px; font-weight:700; margin-left:6px;">${g.childIds.length} công trình</span>` : '';

    // Build child IDs list safely via DOM (no encoding needed)
    const childIdHtml = g.childIds.map(id => `<span style="display:block;">• ${escapeHtmlAttr(id)}</span>`).join('');

    const tr = document.createElement('tr');
    tr.className = 'clickable-row';
    tr.innerHTML = `
      <td style="font-weight:600;">
        <a href="#" class="company-view-ledger" data-idx="${globalIdx}" style="color:inherit; text-decoration:underline; cursor:pointer;">${g.displayName}</a>
        ${countBadge}
      </td>
      <td style="text-align:center;">
        <button onclick="toggleGroupChildren(this)" style="font-size:11px; padding:2px 8px; border:1px solid var(--border-color); border-radius:4px; background:var(--bg-secondary); cursor:pointer; color:var(--text-secondary);">Xem mã</button>
        <div class="group-children" style="display:none; margin-top:6px; font-size:11px; color:var(--text-muted); line-height:1.7;">${childIdHtml}</div>
      </td>
      <td style="text-align:right; font-weight:500;" class="font-numeric">${g.openingDebit > 0 ? formatVND(g.openingDebit).replace('đ', '') : '-'}</td>
      <td style="text-align:right; font-weight:500;" class="font-numeric">${g.openingCredit > 0 ? formatVND(g.openingCredit).replace('đ', '') : '-'}</td>
      <td style="text-align:right; color:var(--color-primary); font-weight:500;" class="font-numeric">${g.debitTrans > 0 ? formatVND(g.debitTrans).replace('đ', '') : '-'}</td>
      <td style="text-align:right; color:var(--color-warning); font-weight:500;" class="font-numeric">${g.creditTrans > 0 ? formatVND(g.creditTrans).replace('đ', '') : '-'}</td>
      <td style="text-align:right; font-weight:700; color:var(--color-success);" class="font-numeric">${g.closingDebit > 0 ? formatVND(g.closingDebit).replace('đ', '') : '-'}</td>
      <td style="text-align:right; font-weight:700; color:var(--color-warning);" class="font-numeric">${g.closingCredit > 0 ? formatVND(g.closingCredit).replace('đ', '') : '-'}</td>
      <td style="text-align:center;">
        <div style="display:flex; gap:4px; justify-content:center;">
          <button class="btn btn-secondary btn-sm company-view-ledger" data-idx="${globalIdx}" style="padding:2px 8px;">Xem Sổ</button>
          <button class="btn btn-primary btn-sm company-export-excel" data-idx="${globalIdx}" style="padding:2px 8px; background:var(--color-success); border-color:var(--color-success);">Xuất Excel</button>
        </div>
      </td>`;

    // Attach click handlers safely via event listeners (no string encoding needed)
    tr.querySelectorAll('.company-view-ledger').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        const idx = parseInt(btn.dataset.idx);
        const group = _companyGroupCache[idx];
        if (group) viewLedgerByIds(group.childIds, group.name);
      });
    });
    tr.querySelector('.company-export-excel').addEventListener('click', () => {
      const idx = parseInt(tr.querySelector('.company-export-excel').dataset.idx);
      const group = _companyGroupCache[idx];
      if (group) exportCompanyToExcel(group.name, group.childIds);
    });

    // Add right-click listener to show inline child rows breakdown
    tr.style.cursor = 'context-menu';
    tr.title = 'Nhấp chuột phải để xem chi tiết công nợ từng công trình';
    tr.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      toggleCompanyChildRows(globalIdx, tr);
    });

    tbody.appendChild(tr);
  });

  // Pagination
  if (paginEl) {
    if (totalPages <= 1) { paginEl.style.display = 'none'; return; }
    paginEl.style.display = 'flex';
    let html = `<span style="font-size:12px; color:var(--text-secondary); font-weight:500;">${startIdx + 1}–${Math.min(startIdx + perPage, total)} của ${total}</span><div style="display:flex; gap:4px; align-items:center;">`;
    html += `<button class="btn btn-secondary btn-sm" onclick="changeDebtsCompanyPage(1)" ${debtsCompanyPage === 1 ? 'disabled' : ''} style="padding:4px 10px; font-size:12px;">« Đầu</button>`;
    html += `<button class="btn btn-secondary btn-sm" onclick="changeDebtsCompanyPage(${debtsCompanyPage - 1})" ${debtsCompanyPage === 1 ? 'disabled' : ''} style="padding:4px 10px; font-size:12px;">‹ Trước</button>`;
    const sp = Math.max(1, debtsCompanyPage - 2), ep = Math.min(totalPages, debtsCompanyPage + 2);
    for (let p = sp; p <= ep; p++) html += `<button class="btn ${p === debtsCompanyPage ? 'btn-success' : 'btn-secondary'} btn-sm" onclick="changeDebtsCompanyPage(${p})" style="padding:4px 10px; font-size:12px;">${p}</button>`;
    html += `<button class="btn btn-secondary btn-sm" onclick="changeDebtsCompanyPage(${debtsCompanyPage + 1})" ${debtsCompanyPage === totalPages ? 'disabled' : ''} style="padding:4px 10px; font-size:12px;">Sau ›</button>`;
    html += `<button class="btn btn-secondary btn-sm" onclick="changeDebtsCompanyPage(${totalPages})" ${debtsCompanyPage === totalPages ? 'disabled' : ''} style="padding:4px 10px; font-size:12px;">Cuối »</button></div>`;
    paginEl.innerHTML = html;
  }
}

function changeDebtsCompanyPage(p) { debtsCompanyPage = p; renderDebtsCompanyGroupedTable(); }

window.toggleCompanyChildRows = function (globalIdx, trElement) {
  const existingRow = document.getElementById(`child-row-expanded-${globalIdx}`);
  if (existingRow) {
    existingRow.remove();
    return;
  }

  // Close any other expanded child rows first
  const openedRows = document.querySelectorAll('[id^="child-row-expanded-"]');
  openedRows.forEach(r => r.remove());

  const group = _companyGroupCache[globalIdx];
  if (!group || !group.children || group.children.length === 0) return;

  const childTr = document.createElement('tr');
  childTr.id = `child-row-expanded-${globalIdx}`;
  childTr.style.backgroundColor = 'var(--bg-secondary)';

  let subRowsHtml = '';
  // Sort projects alphabetically by name
  const sortedChildren = [...group.children].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'vi'));

  sortedChildren.forEach(child => {
    subRowsHtml += `
      <tr style="border-bottom: 1px solid var(--border-color); background: var(--bg-primary);">
        <td style="padding: 8px 12px; font-weight: 500; color: var(--text-primary); text-align: left;">${escapeDebtAuditText(child.name)}</td>
        <td style="padding: 8px 12px; font-size:11px; text-align:center; font-family: monospace; color: var(--text-secondary);">${escapeDebtAuditText(child.id)}</td>
        <td style="padding: 8px 12px; text-align:right; font-family: monospace;" class="font-numeric">${child.openingDebit > 0 ? formatVND(child.openingDebit).replace('đ', '') : '-'}</td>
        <td style="padding: 8px 12px; text-align:right; font-family: monospace;" class="font-numeric">${child.openingCredit > 0 ? formatVND(child.openingCredit).replace('đ', '') : '-'}</td>
        <td style="padding: 8px 12px; text-align:right; color:var(--color-primary); font-family: monospace;" class="font-numeric">${child.debitTrans > 0 ? formatVND(child.debitTrans).replace('đ', '') : '-'}</td>
        <td style="padding: 8px 12px; text-align:right; color:var(--color-warning); font-family: monospace;" class="font-numeric">${child.creditTrans > 0 ? formatVND(child.creditTrans).replace('đ', '') : '-'}</td>
        <td style="padding: 8px 12px; text-align:right; color:var(--color-success); font-family: monospace; font-weight: 700;" class="font-numeric">${child.closingDebit > 0 ? formatVND(child.closingDebit).replace('đ', '') : '-'}</td>
        <td style="padding: 8px 12px; text-align:right; color:var(--color-warning); font-family: monospace; font-weight: 700;" class="font-numeric">${child.closingCredit > 0 ? formatVND(child.closingCredit).replace('đ', '') : '-'}</td>
        <td style="padding: 8px 12px; text-align:center;">
          <button class="btn btn-secondary btn-sm" onclick="viewPartnerLedger('${escapeHtmlAttr(child.id)}')" style="padding: 2px 8px; font-size: 10px;">Xem Sổ</button>
        </td>
      </tr>
    `;
  });

  childTr.innerHTML = `
    <td colspan="9" style="padding: 12px 24px; background: var(--bg-tertiary);">
      <div style="border: 1px solid var(--border-color); border-radius: var(--radius-md); overflow: hidden; box-shadow: var(--shadow-sm);">
        <div style="padding: 10px 16px; background: var(--bg-secondary); border-bottom: 1px solid var(--border-color); font-weight: 700; font-size: 12px; color: var(--color-primary); display:flex; align-items:center; justify-content:space-between;">
          <span>🏢 Chi tiết công nợ các công trình thuộc: <strong>${escapeDebtAuditText(group.name)}</strong></span>
          <span style="font-size:11px; font-weight:500; color:var(--text-muted);">Nhấp chuột phải lần nữa vào dòng công ty để đóng</span>
        </div>
        <table style="width:100%; border-collapse: collapse; font-size: 11px;">
          <thead>
            <tr style="background: var(--bg-secondary); border-bottom: 1px solid var(--border-color); font-weight: bold; color: var(--text-secondary);">
              <th style="padding: 8px 12px; text-align: left;">Tên công trình</th>
              <th style="padding: 8px 12px; text-align: center; width: 12%;">Mã công trình</th>
              <th style="padding: 8px 12px; text-align: right; width: 11%;">Đầu kỳ (Nợ)</th>
              <th style="padding: 8px 12px; text-align: right; width: 11%;">Đầu kỳ (Có)</th>
              <th style="padding: 8px 12px; text-align: right; width: 11%;">Phát sinh (Nợ)</th>
              <th style="padding: 8px 12px; text-align: right; width: 11%;">Phát sinh (Có)</th>
              <th style="padding: 8px 12px; text-align: right; width: 11%;">Cuối kỳ (Nợ)</th>
              <th style="padding: 8px 12px; text-align: right; width: 11%;">Cuối kỳ (Có)</th>
              <th style="padding: 8px 12px; text-align: center; width: 10%;">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            ${subRowsHtml}
          </tbody>
        </table>
      </div>
    </td>
  `;

  trElement.parentNode.insertBefore(childTr, trElement.nextSibling);
};

// =====================================================================
// XUẤT EXCEL CÔNG TY — multi-sheet workbook
// =====================================================================
function exportCompanyToExcel(companyName, childPartnerIds) {
  if (typeof XLSX === 'undefined') { showToast('Thư viện SheetJS chưa được nạp!', 'danger'); return; }
  try {
    const { fromDate, toDate } = getDebtDateRange();
    showToast(`Đang xuất Excel cho ${companyName}...`, 'info');

    // Calculate debts for child partners
    const allDebts = calculatePartnerDebts(fromDate, toDate);
    const childDebtsMap = {};
    allDebts.filter(d => childPartnerIds.includes(d.id)).forEach(d => childDebtsMap[d.id] = d);

    // Product lookup
    const productsMap = {};
    (state.products || []).forEach(p => productsMap[p.id] = p);

    // Group vouchers by partnerId
    const vouchersByPartner = {};
    childPartnerIds.forEach(id => vouchersByPartner[id] = []);
    const resolvePid = createVoucherPartnerResolver(state.partners);
    (state.vouchers || []).forEach(v => {
      const pid = resolvePid(v);
      if (!childPartnerIds.includes(pid)) return;
      const vDate = v.date || '';
      if (fromDate && vDate < fromDate) return;
      if (toDate && vDate > toDate) return;
      vouchersByPartner[pid].push(v);
    });

    // Sort child partners by name
    const childPartners = childPartnerIds
      .map(id => {
        const p = (state.partners || []).find(x => x.id === id);
        return { id, name: p ? p.name : id, address: p ? p.address || '' : '' };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'vi'));

    const wb = XLSX.utils.book_new();

    // --- Shared styles ---
    const thin = { style: 'thin', color: { rgb: 'CCCCCC' } };
    const b4 = { top: thin, bottom: thin, left: thin, right: thin };
    const hdrBg = { patternType: 'solid', fgColor: { rgb: '1F497D' } };
    const totBg = { patternType: 'solid', fgColor: { rgb: 'D9E1F2' } };
    const altBg = { patternType: 'solid', fgColor: { rgb: 'F5F8FF' } };
    const greenBg = { patternType: 'solid', fgColor: { rgb: 'E2EFDA' } };
    const fntT = { name: 'Times New Roman', sz: 13, bold: true };
    const fntH = { name: 'Times New Roman', sz: 11, bold: true, color: { rgb: 'FFFFFF' } };
    const fntHD = { name: 'Times New Roman', sz: 11, bold: true };
    const fntB = { name: 'Times New Roman', sz: 11, bold: true };
    const fntN = { name: 'Times New Roman', sz: 11 };
    const cC = { horizontal: 'center', vertical: 'center', wrapText: true };
    const cL = { horizontal: 'left', vertical: 'center', wrapText: true };
    const cR = { horizontal: 'right', vertical: 'center' };
    const numFmt = '#,##0 ;[Red](#,##0)';
    const dateFmt = 'dd/mm/yyyy';
    const formatD = s => { if (!s) return ''; const pt = s.split('-'); return `${pt[2]}/${pt[1]}/${pt[0]}`; };
    const vTypeLabel = t => ({ sales: 'Bán hàng', purchase: 'Nhập hàng', receipt: 'Phiếu thu', payment: 'Phiếu chi', sales_return: 'Hàng trả lại', purchase_return: 'Trả NCC' }[t] || t);

    // Helper to write cell
    const setCell = (ws, r, c, v, t, s, z) => {
      const key = XLSX.utils.encode_cell({ r, c });
      const cell = { v, t: t || (typeof v === 'number' ? 'n' : 's') };
      if (s) cell.s = s;
      if (z) cell.z = z;
      ws[key] = cell;
    };

    // ====================================================
    // SHEET 1: Tổng hợp các công trình
    // ====================================================
    const ws1 = {};
    const merges1 = [];
    const ncols1 = 9; // STT|Tên|Địa chỉ|Từ ngày|Đến ngày|Dư ĐK Nợ|PS Nợ|PS Có|Dư CK Nợ

    // Title
    const titlePeriod = fromDate || toDate ? ` (${fromDate ? 'Từ ' + formatD(fromDate) : ''} ${toDate ? 'đến ' + formatD(toDate) : ''})` : '';
    setCell(ws1, 0, 0, `${companyName} — TỔNG HỢP CÔNG NỢ CÁC CÔNG TRÌNH${titlePeriod}`, 's', { font: fntT, alignment: cC });
    merges1.push({ s: { r: 0, c: 0 }, e: { r: 0, c: ncols1 - 1 } });

    const headers1 = ['STT', 'Tên Công Trình', 'Địa chỉ', 'Từ ngày', 'Đến ngày', 'Dư ĐK Nợ', 'PS Nợ (Bán chịu)', 'PS Có (Thu tiền)', 'Dư CK Nợ (Còn phải thu)'];
    headers1.forEach((h, c) => setCell(ws1, 1, c, h, 's', { font: fntH, fill: hdrBg, alignment: cC, border: b4 }));

    let r1 = 2;
    let totDKNo = 0, totPSNo = 0, totPSCo = 0, totCKNo = 0;
    let hasData = false;

    childPartners.forEach((cp, idx) => {
      const d = childDebtsMap[cp.id];
      if (!d && (vouchersByPartner[cp.id] || []).length === 0) return;
      hasData = true;

      const vList = (vouchersByPartner[cp.id] || []).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
      const minDate = vList.length > 0 ? formatD(vList[0].date) : '';
      const maxDate = vList.length > 0 ? formatD(vList[vList.length - 1].date) : '';

      const od = d ? (d.openingDebit || 0) - (d.openingCredit || 0) : 0;
      const dt = d ? d.debitTrans || 0 : 0;
      const ct = d ? d.creditTrans || 0 : 0;
      const cd = od + dt - ct;

      totDKNo += od; totPSNo += dt; totPSCo += ct; totCKNo += cd;

      const bg = idx % 2 === 0 ? null : altBg;
      const bs = al => ({ font: fntN, fill: bg, alignment: al, border: b4 });

      setCell(ws1, r1, 0, idx + 1, 'n', { font: fntN, fill: bg, alignment: cC, border: b4 });
      setCell(ws1, r1, 1, cp.name, 's', bs(cL));
      setCell(ws1, r1, 2, cp.address || '', 's', bs(cL));
      setCell(ws1, r1, 3, minDate, 's', bs(cC));
      setCell(ws1, r1, 4, maxDate, 's', bs(cC));
      setCell(ws1, r1, 5, od, 'n', bs(cR), numFmt);
      setCell(ws1, r1, 6, dt, 'n', bs(cR), numFmt);
      setCell(ws1, r1, 7, ct, 'n', bs(cR), numFmt);
      setCell(ws1, r1, 8, cd, 'n', { font: fntHD, fill: cd > 0 ? greenBg : bg, alignment: cR, border: b4 }, numFmt);
      r1++;
    });

    if (!hasData) {
      setCell(ws1, r1, 0, 'Không có dữ liệu trong kỳ này.', 's', { font: fntN, alignment: cL });
      merges1.push({ s: { r: r1, c: 0 }, e: { r: r1, c: ncols1 - 1 } });
      r1++;
    }

    // Totals
    const ts1 = al => ({ font: fntB, fill: totBg, alignment: al, border: b4 });
    setCell(ws1, r1, 0, 'TỔNG CỘNG', 's', ts1(cL));
    merges1.push({ s: { r: r1, c: 0 }, e: { r: r1, c: 4 } });
    setCell(ws1, r1, 5, totDKNo, 'n', ts1(cR), numFmt);
    setCell(ws1, r1, 6, totPSNo, 'n', ts1(cR), numFmt);
    setCell(ws1, r1, 7, totPSCo, 'n', ts1(cR), numFmt);
    setCell(ws1, r1, 8, totCKNo, 'n', ts1(cR), numFmt);

    ws1['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: r1, c: ncols1 - 1 } });
    ws1['!merges'] = merges1;
    ws1['!cols'] = [{ wch: 5 }, { wch: 36 }, { wch: 30 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 16 }, { wch: 16 }, { wch: 18 }];
    ws1['!rows'] = [{ hpt: 22 }, { hpt: 24 }];
    XLSX.utils.book_append_sheet(wb, ws1, 'Tổng hợp');

    // ====================================================
    // SHEETS 2+: Chi tiết từng công trình
    // ====================================================
    const ncols2 = 10; // STT|Ngày|Số phiếu|Loại|Tên sản phẩm|ĐVT|SL|Đơn giá|%CK|Thành tiền

    childPartners.forEach(cp => {
      const vList = (vouchersByPartner[cp.id] || []).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
      if (vList.length === 0) return;

      const ws2 = {};
      const merges2 = [];

      // Sheet name: use address if available, fallback to name. Max 31 chars, sanitized.
      let nameToUse = (cp.address && cp.address.trim()) ? cp.address.trim() : cp.name;
      let sheetName = nameToUse
        .replace(/[\/\\?\*\[\]:]/g, ' ')
        .replace(/\([^)]*(?:kh|kht|ncc|dt|t\d|\d{2}\/\d{2}|\d{4})[^)]*\)/gi, '')
        .trim()
        .substring(0, 28);
      if (!sheetName) sheetName = cp.id.substring(0, 28);

      // Ensure unique sheet name
      let finalSheetName = sheetName;
      let suffix = 2;
      while (wb.SheetNames.includes(finalSheetName)) { finalSheetName = sheetName.substring(0, 25) + '_' + suffix++; }

      // Title
      setCell(ws2, 0, 0, `${cp.name} — CHI TIẾT MẶT HÀNG${titlePeriod}`, 's', { font: fntT, alignment: cC });
      merges2.push({ s: { r: 0, c: 0 }, e: { r: 0, c: ncols2 - 1 } });
      if (cp.address) {
        setCell(ws2, 1, 0, `Địa chỉ: ${cp.address}`, 's', { font: { name: 'Times New Roman', sz: 11, italic: true }, alignment: cL });
        merges2.push({ s: { r: 1, c: 0 }, e: { r: 1, c: ncols2 - 1 } });
      }

      const hdrRow = cp.address ? 2 : 1;
      const headers2 = ['STT', 'Ngày', 'Số phiếu', 'Loại phiếu', 'Tên sản phẩm', 'ĐVT', 'Số lượng', 'Đơn giá', '% CK', 'Thành tiền'];
      headers2.forEach((h, c) => setCell(ws2, hdrRow, c, h, 's', { font: fntH, fill: hdrBg, alignment: cC, border: b4 }));

      let r2 = hdrRow + 1;
      let rowIdx = 1;
      let grandTotal = 0;

      vList.forEach(v => {
        const items = v.items || [];
        if (items.length === 0) {
          // Show voucher as single line (receipt/payment)
          const isReceipt = v.type === 'receipt' || v.type === 'payment';
          const bg = rowIdx % 2 === 0 ? altBg : null;
          const bs = al => ({ font: fntN, fill: bg, alignment: al, border: b4 });
          setCell(ws2, r2, 0, rowIdx, 'n', bs(cC));
          setCell(ws2, r2, 1, formatD(v.date), 's', bs(cC));
          setCell(ws2, r2, 2, v.id, 's', bs(cC));
          setCell(ws2, r2, 3, vTypeLabel(v.type), 's', bs(cL));
          setCell(ws2, r2, 4, v.description || '', 's', { font: fntN, fill: bg, alignment: cL, border: b4 });
          merges2.push({ s: { r: r2, c: 4 }, e: { r: r2, c: 8 } });
          setCell(ws2, r2, 9, Number(v.amount ?? v.totalAmount) || 0, 'n', bs(cR), numFmt);
          rowIdx++; r2++;
          return;
        }

        // Group header for this voucher
        const vBg = { patternType: 'solid', fgColor: { rgb: 'EBF3FF' } };
        const vhs = al => ({ font: { name: 'Times New Roman', sz: 11, bold: true }, fill: vBg, alignment: al, border: b4 });
        setCell(ws2, r2, 0, '', 's', vhs(cC));
        setCell(ws2, r2, 1, formatD(v.date), 's', vhs(cC));
        setCell(ws2, r2, 2, v.id, 's', vhs(cC));
        setCell(ws2, r2, 3, vTypeLabel(v.type), 's', vhs(cL));
        setCell(ws2, r2, 4, v.description || '', 's', { font: { name: 'Times New Roman', sz: 11, bold: true, italic: true }, fill: vBg, alignment: cL, border: b4 });
        merges2.push({ s: { r: r2, c: 4 }, e: { r: r2, c: 9 } });
        r2++;

        items.forEach(item => {
          const prod = productsMap[item.productId] || {};
          const bg = rowIdx % 2 === 0 ? altBg : null;
          const bs = al => ({ font: fntN, fill: bg, alignment: al, border: b4 });
          setCell(ws2, r2, 0, rowIdx, 'n', bs(cC));
          setCell(ws2, r2, 1, formatD(v.date), 's', bs(cC));
          setCell(ws2, r2, 2, v.id, 's', bs(cC));
          setCell(ws2, r2, 3, vTypeLabel(v.type), 's', bs(cL));
          setCell(ws2, r2, 4, prod.name || item.productId || '', 's', bs(cL));
          setCell(ws2, r2, 5, prod.unit || '', 's', bs(cC));
          setCell(ws2, r2, 6, item.qty || 0, 'n', bs(cR), '#,##0.##');
          setCell(ws2, r2, 7, item.price || 0, 'n', bs(cR), numFmt);
          setCell(ws2, r2, 8, item.discount || 0, 'n', bs(cC), '0.##"%"');
          // Thành tiền sau chiết khấu, khớp cột % CK bên cạnh
          setCell(ws2, r2, 9, getVoucherLineNetAmount(item), 'n', bs(cR), numFmt);
          rowIdx++; r2++;
        });
      });
      // Tổng = phát sinh công nợ thật của các chứng từ (Nợ − Có 131/331, gồm VAT; phiếu thu,
      // hàng trả lại mang dấu âm; bán thu tiền ngay bằng 0) — cùng số với sổ chi tiết.
      vList.forEach(v => {
        const extracted = extractLedgerAmountsFromVoucher(v, "customer");
        grandTotal += extracted.debitAmount - extracted.creditAmount;
      });

      // Grand total
      const ts2 = al => ({ font: fntB, fill: totBg, alignment: al, border: b4 });
      setCell(ws2, r2, 0, 'PHÁT SINH CÔNG NỢ TRONG KỲ (Nợ − Có)', 's', ts2(cL));
      merges2.push({ s: { r: r2, c: 0 }, e: { r: r2, c: 8 } });
      setCell(ws2, r2, 9, grandTotal, 'n', ts2(cR), numFmt);

      ws2['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: r2, c: ncols2 - 1 } });
      ws2['!merges'] = merges2;
      ws2['!cols'] = [{ wch: 5 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 36 }, { wch: 7 }, { wch: 9 }, { wch: 13 }, { wch: 7 }, { wch: 16 }];
      ws2['!rows'] = [{ hpt: 22 }, { hpt: 18 }];
      XLSX.utils.book_append_sheet(wb, ws2, finalSheetName);
    });

    // Save
    const safeName = companyName.replace(/[\/\\?\*\[\]:]/g, '_').substring(0, 40);
    const outName = `CongNo_${safeName}_${getLocalDateString()}.xlsx`;
    XLSX.writeFile(wb, outName);
    showToast(`✅ Đã xuất Excel: ${outName} (${wb.SheetNames.length} sheets)`, 'success');

  } catch (err) {
    console.error('exportCompanyToExcel error:', err);
    showToast(`Lỗi xuất Excel công ty: ${err.message}`, 'danger');
  }
}

// Debts
window.filterDebts = filterDebts;
window.changeDebtsPage = changeDebtsPage;
window.toggleSelectAllDebts = toggleSelectAllDebts;
window.updateBatchDebtsUI = updateBatchDebtsUI;
window.batchDeleteDebts = batchDeleteDebts;
window.exportDebtsToExcel = exportDebtsToExcel;
window.exportDebtsToExcelDetailed = exportDebtsToExcelDetailed;
// Grouped / dual-tab
window.switchDebtsViewTab = switchDebtsViewTab;
window.renderDebtsGroupedTable = renderDebtsGroupedTable;
window.changeDebtsGroupedPage = changeDebtsGroupedPage;
window.toggleGroupChildren = toggleGroupChildren;
window.viewGroupedPartnerLedger = viewGroupedPartnerLedger;
// New tabs
window.classifyPartnerCategory = classifyPartnerCategory;
window.renderDebtOverview = renderDebtOverview;
window.computeDebt131Reconciliation = computeDebt131Reconciliation;
window.computePartnerCashWithoutDebtLines = computePartnerCashWithoutDebtLines;
window.computeCashAccountFixSuggestions = computeCashAccountFixSuggestions;
window.applyCashAccountFixes = applyCashAccountFixes;
window.computeBankChannelFixes = computeBankChannelFixes;
window.applyBankChannelFixes = applyBankChannelFixes;
window.computeRetailDoubleCashFixes = computeRetailDoubleCashFixes;
window.applyRetailDoubleCashFixes = applyRetailDoubleCashFixes;
window.computeInventoryAdjustCauseFixes = computeInventoryAdjustCauseFixes;
window.applyInventoryAdjustCauseFixes = applyInventoryAdjustCauseFixes;
window.computeCashSaleReceiptSplits = computeCashSaleReceiptSplits;
window.applyCashSaleReceiptSplits = applyCashSaleReceiptSplits;
window.computeOrphanPartnerRelinks = computeOrphanPartnerRelinks;
window.applyOrphanPartnerRelinks = applyOrphanPartnerRelinks;
window.resyncPartnerOpeningTotals = resyncPartnerOpeningTotals;
window.computePossibleDoubleRefunds = computePossibleDoubleRefunds;
window.viewUnmatchedPartnerLedger = viewUnmatchedPartnerLedger;
window.showUnmatchedPartnerIds = showUnmatchedPartnerIds;
window.renderDebtsIndividualTable = renderDebtsIndividualTable;
window.changeDebtsIndividualPage = changeDebtsIndividualPage;
window.renderDebtsCompanyGroupedTable = renderDebtsCompanyGroupedTable;
window.changeDebtsCompanyPage = changeDebtsCompanyPage;
window.buildCompanyGroupedList = buildCompanyGroupedList;
window.viewLedgerByIds = viewLedgerByIds;
window.exportCompanyToExcel = exportCompanyToExcel;

function editOrderFromLedger(voucherId, voucherType) {
  closeModal('modal-view-partner-ledger');

  if (voucherType === 'receipt' || voucherType === 'payment') {
    const editCash = voucherType === 'receipt' ? window.editReceiptVoucher : window.editPaymentVoucher;
    if (typeof editCash === 'function') editCash(voucherId);
    else showToast('Không tìm thấy chức năng sửa phiếu thu/chi!', 'danger');
  } else if (voucherType === 'sales') {
    if (typeof window.editSalesVoucher === 'function') {
      window.editSalesVoucher(voucherId);
    } else {
      showToast('Không tìm thấy chức năng sửa hóa đơn bán hàng!', 'danger');
    }
  } else if (voucherType === 'purchase') {
    if (typeof window.editPurchaseVoucher === 'function') {
      window.editPurchaseVoucher(voucherId);
    } else {
      showToast('Không tìm thấy chức năng sửa hóa đơn mua hàng!', 'danger');
    }
  } else if (voucherType === 'purchase_return') {
    if (typeof window.editPurchaseReturnVoucher === 'function') {
      window.editPurchaseReturnVoucher(voucherId);
    } else {
      showToast('Không tìm thấy chức năng sửa trả lại hàng mua!', 'danger');
    }
  } else if (voucherType === 'sales_return') {
    if (typeof window.editSalesReturnVoucher === 'function') {
      window.editSalesReturnVoucher(voucherId);
    } else {
      showToast('Không tìm thấy chức năng sửa hàng bán trả lại!', 'danger');
    }
  } else if (voucherType === 'purchase_order') {
    if (typeof window.editPurchaseOrderVoucher === 'function') {
      window.editPurchaseOrderVoucher(voucherId);
    } else {
      showToast('Không tìm thấy chức năng sửa đơn đặt hàng!', 'danger');
    }
  } else {
    showToast(`Không hỗ trợ sửa loại chứng từ: ${voucherType}`, 'warning');
  }
}
window.editOrderFromLedger = editOrderFromLedger;
window.changeDebtPeriodFilter = changeDebtPeriodFilter;

document.addEventListener("DOMContentLoaded", () => {
  const monthInput = document.getElementById("debt-month-input");
  const yearSelect = document.getElementById("debt-year-select");
  const startDateInput = document.getElementById("debt-start-date");
  const endDateInput = document.getElementById("debt-end-date");

  const today = new Date();
  const yyyy = today.getFullYear();
  const mm = String(today.getMonth() + 1).padStart(2, '0');

  if (monthInput) {
    monthInput.value = `${yyyy}-${mm}`;
  }
  if (yearSelect) {
    yearSelect.value = String(yyyy);
  }
  if (startDateInput) {
    startDateInput.value = `${yyyy}-${mm}-01`;
  }
  if (endDateInput) {
    const lastDay = new Date(yyyy, today.getMonth() + 1, 0).getDate();
    endDateInput.value = `${yyyy}-${mm}-${String(lastDay).padStart(2, '0')}`;
  }
});
