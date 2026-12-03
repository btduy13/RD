// Công nợ phải thu / phải trả tính trên đối tượng trạng thái truyền vào: không đọc biến toàn cục `state`, không chạm DOM.
// Nạp trước js/modules/debts.js. Hàm tra theo tên lúc gọi (không cần nạp trước): ensureRemainingDebt (utils.js),
// salesReturnAccount, computeAccountBalance (accounting-recalc.js), createVoucherPartnerResolver, buildPartnerDebtVoucherStats,
// suggestCashVoucherAccountFixes, suggestBankChannelFixes (accounting-engine.js), getPartnerGroupKey, getPartnerGroupDisplayName
// (partner-identity.js, có nhánh dự phòng khi thiếu). debts.js giữ các tên cũ làm lớp bọc truyền `state` vào.

const UNMATCHED_PARTNER_ID = "__UNMATCHED__";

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
function voucherDebtEntries(st, v) {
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
                    return [{ debit: typeof salesReturnAccount === "function" ? salesReturnAccount(st.accountingStandard) : "511", credit: creditAcc, amount: amt }];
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

function voucherLedgerAmounts(st, v, debtRole) {
    let debitAmount = 0;
    let creditAmount = 0;
    const offsetAccountSet = new Set();

    voucherDebtEntries(st, v).forEach(e => {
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

function priorDebtCountersFor(st, partnerId, partnerType, fromDate) {
    const prior = createEmptyDebtCounters();
    if (!fromDate) return prior;

    const resolvePid = createVoucherPartnerResolver(st.partners);
    st.vouchers.forEach(v => {
        if (resolvePid(v) !== partnerId) return;
        // Cùng điều kiện "trước kỳ" với calculatePartnerDebts: chứng từ thiếu ngày thuộc kỳ,
        // không bị tính cả vào đầu kỳ lẫn trong kỳ.
        if (!(v.date < fromDate)) return;
        voucherDebtEntries(st, v).forEach(e => accumulateDebtEntryLines(e, prior, v.type));
    });
    return prior;
}

/**
 * Nguồn dữ liệu duy nhất cho sổ chi tiết, thông báo công nợ và các file xuất.
 * Mọi nơi dùng cùng quy tắc 131/331 với calculatePartnerDebts().
 */
function partnerDebtLedger(st, matchingPartners, fromDate = "", toDate = "", debtRole = "customer") {
    const partners = Array.isArray(matchingPartners) ? matchingPartners.filter(Boolean) : [];
    const matchingIds = new Set(partners.map(item => item.id));
    let has131 = false;
    let has331 = false;
    let hasPayment331 = false;
    partners.forEach(item => {
        const op = st.partnerOpeningBalances[item.id] || { debit: 0, credit: 0 };
        if (Number(op.debit || 0) !== 0 || Number(op.credit || 0) !== 0) {
            if (item.type === "supplier") has331 = true;
            else has131 = true;
        }
    });
    const resolvePid = createVoucherPartnerResolver(st.partners);
    st.vouchers.forEach(v => {
        if (!matchingIds.has(resolvePid(v))) return;
        if (toDate && v.date > toDate) return;
        voucherDebtEntries(st, v).forEach(e => {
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
        const op = st.partnerOpeningBalances[item.id] || { debit: 0, credit: 0 };
        const prior = priorDebtCountersFor(st, item.id, item.type, fromDate);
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

    st.vouchers.forEach(v => {
        if (!matchingIds.has(resolvePid(v))) return;
        if (fromDate && v.date < fromDate) return;
        if (toDate && v.date > toDate) return;

        const periodCounters = periodByPartner.get(resolvePid(v));
        if (periodCounters) voucherDebtEntries(st, v).forEach(e => accumulateDebtEntryLines(e, periodCounters, v.type));
        const extracted = voucherLedgerAmounts(st, v, role);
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
        const op = st.partnerOpeningBalances[item.id] || { debit: 0, credit: 0 };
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

function partnerDebtBalances(st, fromDate = "", toDate = "") {
    const debts = {};
    const partnerIds = new Set();

    st.partners.forEach(p => {
        partnerIds.add(p.id);
        const opening = st.partnerOpeningBalances[p.id] || { debit: 0, credit: 0 };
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

    const resolvePid = createVoucherPartnerResolver(st.partners);
    st.vouchers.forEach(v => {
        if (toDate && v.date > toDate) return;
        if (!v.partnerId) return;
        const pid = resolvePid(v);
        if (!partnerIds.has(pid)) return;

        const d = debts[pid];
        const isPrior = fromDate && v.date < fromDate;
        voucherDebtEntries(st, v).forEach(e => {
            accumulateDebtEntryLines(e, isPrior ? d.priorCounters : d.periodCounters, v.type);
        });
    });

    // Bug B: gom chứng từ mồ côi (partnerId không khớp danh mục) vào bucket cảnh báo
    const unmatchedPrior = createEmptyDebtCounters();
    const unmatchedPeriod = createEmptyDebtCounters();
    const orphanPartnerIds = new Set();
    const unmatchedByPartner = new Map();

    st.vouchers.forEach(v => {
        if (toDate && v.date > toDate) return;
        if (partnerIds.has(resolvePid(v))) return;
        if (!isPartnerAuditVoucher(v)) return;
        // Chỉ chứng từ thật sự có dòng 131/331 (hoặc dòng suy diễn của dữ liệu cũ) mới vào nhóm
        // chưa khớp; chứng từ không phải công nợ không tạo nhóm "Chưa khớp" rỗng 0/0.
        const debtEntries = voucherDebtEntries(st, v);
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
    Object.entries(st.partnerOpeningBalances || {}).forEach(([partnerId, opening]) => {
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

// Danh sách công nợ sắp theo độ lớn số dư (lớn nhất lên đầu), cùng số dư thì theo tên.
function debtBalanceSize(row) {
  return Math.max(Number(row && row.closingDebit) || 0, Number(row && row.closingCredit) || 0);
}
function sortDebtRowsByBalance(rows) {
  return rows.sort((a, b) => debtBalanceSize(b) - debtBalanceSize(a) ||
    String(a.name || a.displayName || "").localeCompare(String(b.name || b.displayName || ""), "vi"));
}

// Tính công nợ gộp theo tên đối tác (case-insensitive)
function partnerDebtBalancesGrouped(st, fromDate = "", toDate = "") {
  const allDebts = partnerDebtBalances(st, fromDate, toDate);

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
function ledgerNetDebitBalance(st, acctCode, toDate) {
  if (typeof computeAccountBalance !== "function") return null;
  const ib = st.initialBalances && st.initialBalances[acctCode];
  const bal = Number(computeAccountBalance(st, acctCode, toDate || "")) || 0;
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

function partnerCashWithoutDebtLines(st, fromDate = "", toDate = "") {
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
  (st.partners || []).forEach(p => { if (p) { partnerNames.set(String(p.id), p.name || ""); partnersById.set(String(p.id), p); } });
  (st.vouchers || []).forEach(v => {
    if (!v || (v.type !== "receipt" && v.type !== "payment")) return;
    if (!v.partnerId) return;
    if (fromDate && v.date < fromDate) return;
    if (toDate && v.date > toDate) return;
    // Chỉ chứng từ có bút toán thật; chứng từ cũ không có entries vẫn suy ra 131/331.
    if (!Array.isArray(v.entries) || v.entries.length === 0) return;
    if (voucherDebtEntries(st, v).length > 0) return;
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

function possibleDoubleRefunds(st, allDebts, fromDate = "", toDate = "") {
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
  const resolvePid = createVoucherPartnerResolver(st.partners);
  const cashReturns = new Map();
  (st.vouchers || []).forEach(v => {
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
  (st.vouchers || []).forEach(v => {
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
function debt131Reconciliation(st, allDebts, fromDate = "", toDate = "", scanners = {}) {
  const scan = name => typeof scanners[name] === "function" ? scanners[name]() : [];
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

  const ib = st.initialBalances && st.initialBalances["131"];
  const initialLedgerOpening = ib ? (ib.type === "credit" ? -(Number(ib.balance) || 0) : (Number(ib.balance) || 0)) : 0;

  const ledgerClose = ledgerNetDebitBalance(st, "131", toDate);
  const available = ledgerClose !== null;
  const ledgerOpen = !available ? null :
    (fromDate ? ledgerNetDebitBalance(st, "131", getPreviousIsoDate(fromDate)) : initialLedgerOpening);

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
    partnerCashWithoutDebt: partnerCashWithoutDebtLines(st, fromDate, toDate),
    cashAccountFixes: cashAccountFixSuggestions(st),
    bankChannelFixes: bankChannelFixSuggestions(st),
    retailDoubleCash: scan("retailDoubleCash"),
    inventoryAdjustCauses: scan("inventoryAdjustCauses"),
    orphanPartnerRelinks: scan("orphanPartnerRelinks"),
    cashSaleReceiptSplits: scan("cashSaleReceiptSplits"),
    possibleDoubleRefunds: possibleDoubleRefunds(st, rows, fromDate, toDate)
  };
}

// Dòng đề xuất sửa tài khoản trên phiếu thu/chi theo một bộ quy tắc của accounting-engine.js (suggest(v, partner, stats)).
function cashVoucherFixRows(st, suggest) {
  const stats = buildPartnerDebtVoucherStats(st.vouchers);
  const partnersById = new Map();
  (st.partners || []).forEach(p => { if (p) partnersById.set(String(p.id), p); });
  const rows = [];
  (st.vouchers || []).forEach(v => {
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
function cashAccountFixSuggestions(st) {
  return typeof suggestCashVoucherAccountFixes === "function" ? cashVoucherFixRows(st, suggestCashVoucherAccountFixes) : [];
}

// Phiếu thu/chi ghi quỹ 111 nhưng diễn giải nêu rõ chuyển khoản/ngân hàng (suggestBankChannelFixes) → vế tiền 112.
// Tách riêng khỏi sửa TK đối ứng: áp dụng xong TK 112 chỉ đúng khi đã ghi đủ phiếu nộp tiền vào ngân hàng theo sổ phụ.
// Chỉ đọc; áp dụng qua applyBankChannelFixes() sau khi kế toán xác nhận.
function bankChannelFixSuggestions(st) {
  return typeof suggestBankChannelFixes === "function" ? cashVoucherFixRows(st, suggestBankChannelFixes) : [];
}

function companyGroupedDebts(st, companyDebts) {
  const groups = {};
  companyDebts.forEach(d => {
    const p = (st.partners || []).find(x => x.id === d.id);
    if (!p) return;

    let key;
    let parentName;
    if (p.type === 'enterprise') {
      key = p.id;
      parentName = p.name;
    } else if (p.type === 'project') {
      const parentEnt = (st.partners || []).find(x => x.id === p.parentId && x.type === 'enterprise');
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

// Khoảng ngày của bộ lọc kỳ công nợ, tính từ giá trị các ô nhập (không đọc DOM).
function debtDateRangeFor(period, monthValue, yearValue, startValue, endValue) {
    let fromDate = "";
    let toDate = "";

    if (period === "month") {
        const val = monthValue; // e.g. "2026-06"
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
        const year = yearValue;
        if (year) {
            fromDate = `${year}-01-01`;
            toDate = `${year}-12-31`;
        }
    } else if (period === "custom") {
        fromDate = startValue;
        toDate = endValue;
    }

    return { fromDate, toDate };
}

// Thẻ KPI và thống kê theo nhóm của tab Tổng quan, từ danh sách công nợ đã tính.
function debtOverviewStats(st, allDebts) {
  const cats = { individual: { rec: 0, overpaid: 0, count: 0 }, project: { rec: 0, overpaid: 0, count: 0 }, company: { rec: 0, overpaid: 0, count: 0 }, unmatched: { rec: 0, overpaid: 0, count: 0 } };
  let totalRec = 0, totalPay = 0, totalNetRec = 0, partnersWithDebt = 0, partnersOverpaid = 0;
  let totalSupplierReceivable = 0;

  const partnerMap = {};
  (st.partners || []).forEach(p => partnerMap[p.id] = p);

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
  return { cats, totalRec, totalPay, totalNetRec, partnersWithDebt, partnersOverpaid, totalSupplierReceivable, unmatchedBucket };
}

// Các dòng tổng hợp của bảng phân rã tab Tổng quan từ thống kê theo nhóm.
function debtBreakdownTotals(cats) {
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
  return { nonCompanyRec, nonCompanyOvp, nonCompanyNet, nonCompanyCount, compRec, compOvp, compNet, compCount, totalRowRec, totalRowNet, totalRowCount };
}


const DEBTS_CORE_API = {
  UNMATCHED_PARTNER_ID, isUnmatchedDebt, unmatchedPartnerLabel, isPartnerAuditVoucher, createEmptyDebtCounters,
  getDebtOpeningBasis, accumulateDebtEntryLines, hasGenuine331Activity, computeDebtSides, inferPartnerDebtRole,
  voucherDebtEntries, voucherLedgerAmounts, priorDebtCountersFor, partnerDebtLedger, debtDateRangeFor,
  partnerDebtBalances, partnerDebtBalancesGrouped, debtBalanceSize, sortDebtRowsByBalance, classifyPartnerCategory,
  isDebtKpiReceivableRow, getDebtKpiParts, getPreviousIsoDate, ledgerNetDebitBalance, CASH_NO_DEBT_NORMAL_ACCOUNTS,
  isBankPartner, classifyCashWithoutDebt, partnerCashWithoutDebtLines, getDebtAuditDayNumber, possibleDoubleRefunds,
  debt131Reconciliation, cashVoucherFixRows, cashAccountFixSuggestions, bankChannelFixSuggestions, companyGroupedDebts,
  debtOverviewStats, debtBreakdownTotals
};
if (typeof module !== "undefined" && module.exports) module.exports = DEBTS_CORE_API;
