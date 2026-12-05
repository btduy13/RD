/* ==========================================================================
   LỊCH KỲ — lưới "việc × kỳ" cho 4 tab: Báo cáo kế toán, Thuế & BCTC,
   Tài sản & dự phòng, Tiền lương. Thuần, chỉ đọc, không chạm DOM.

   Model = { tab, year, rows: Row[] }
   Row   = { key, label, grain: "month"|"quarter"|"year", cells: Cell[] }
   Cell  = { status: "done"|"todo"|"warn"|"na"|"future", label, title, from, to, span, count? }

   Kỳ suy ra từ grain nên tổng span của một dòng luôn bằng 12 (12 tháng, 4 quý
   hoặc 1 năm): dòng hỏng không thể biểu diễn được. Kỳ chưa kết thúc là "future",
   trừ dòng tự khai báo trạng thái cho kỳ đang mở (open: true).
   ========================================================================== */
(function (root) {
  "use strict";

  const pad = n => String(n).padStart(2, "0");
  const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); // m: 1–12
  const ddmm = iso => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  const dmy = iso => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
  const monthOf = iso => String(iso || "").slice(0, 7);

  // Kỳ của một grain trong năm; key trùng quy ước period của buildTaxCalendar
  // ("YYYY-MM", "Qn/YYYY", "YYYY") để tra hạn nộp không phải chuyển đổi.
  function periodsFor(grain, year) {
    if (grain === "year") {
      return [{ key: String(year), label: `Năm ${year}`, from: `${year}-01-01`, to: `${year}-12-31`, span: 12, n: 1 }];
    }
    if (grain === "quarter") {
      return [1, 2, 3, 4].map(q => ({
        key: `Q${q}/${year}`, label: `Quý ${q}/${year}`,
        from: `${year}-${pad((q - 1) * 3 + 1)}-01`, to: lastDay(year, q * 3), span: 3, n: q
      }));
    }
    return Array.from({ length: 12 }, (_, i) => ({
      key: `${year}-${pad(i + 1)}`, label: `Tháng ${i + 1}/${year}`,
      from: `${year}-${pad(i + 1)}-01`, to: lastDay(year, i + 1), span: 1, n: i + 1
    }));
  }

  function mk(status, label, title, period, count) {
    const cell = { status, label, title, from: period.from, to: period.to, span: period.span };
    if (count !== undefined) cell.count = count;
    return cell;
  }

  /* ----------------------- Dữ liệu dùng chung cho mọi ô ----------------------- */

  // Một lượt quét chứng từ cho các chỉ số rẻ; chỉ số đắt (kiểm tra sổ sách, quét
  // lương, quét chứng từ mua tài sản, lịch thuế) tính lười và nhớ lại.
  function buildContext(st, year, todayISO) {
    const vouchers = (st && st.vouchers) || [];
    const prefix = `${year}-`;
    const journalCount = {};
    const closeDates = [];
    const accrualPosted = new Set();
    vouchers.forEach(v => {
      if (!v) return;
      // Bảng lương mang kỳ trong mã (BL-YYYY-MM) còn ngày chứng từ là ngày trả lương, có thể
      // rơi sang tháng sau: kỳ phải đọc từ mã.
      const sheet = /^BL-(\d{4}-\d{2})$/.exec(String(v.id || ""));
      if (sheet && sheet[1].slice(0, 5) === prefix) accrualPosted.add(sheet[1]);
      const date = String(v.date || "").slice(0, 10);
      if (date.slice(0, 5) !== prefix) return;
      const month = monthOf(date);
      if (v.type === "period_close") closeDates.push(date);
      else if (Array.isArray(v.entries) && v.entries.length) journalCount[month] = (journalCount[month] || 0) + 1;
      if (v.accrualFor) accrualPosted.add(month);
    });
    closeDates.sort();

    const memo = {};
    const once = (key, fn) => (key in memo ? memo[key] : (memo[key] = fn()));
    const countBy = (rows, dateOf) => {
      const out = {};
      (rows || []).forEach(r => {
        const month = monthOf(dateOf(r));
        if (month.slice(0, 5) === prefix) out[month] = (out[month] || 0) + 1;
      });
      return out;
    };

    // getTaxSettings() không trả prevYearRevenue; thiếu nó thì buildTaxCalendar không
    // bao giờ áp dụng miễn tạm nộp TNDN (NĐ 141/2026).
    const settings = () => once("settings", () => {
      const base = typeof root.getTaxSettings === "function" ? root.getTaxSettings() : {};
      const saved = (st && st.taxSettings) || {};
      return {
        vatPeriod: base.vatPeriod === "month" ? "month" : "quarter",
        pitPeriod: base.pitPeriod === "month" ? "month" : "quarter",
        extension245: !!base.extension245,
        prevYearRevenue: saved.prevYearRevenue || {}
      };
    });

    return {
      st, year, todayISO, journalCount, closeDates, accrualPosted, settings,
      calendar: () => once("calendar", () => {
        if (typeof root.buildTaxCalendar !== "function") return [];
        try { return root.buildTaxCalendar(year, settings()) || []; } catch (_) { return []; }
      }),
      // Null khi chưa nạp phân hệ Tổng quan: ô phân biệt "chưa kiểm tra được" với "đã cân".
      health: () => once("health", () => {
        if (typeof root.computeDashboardHealth !== "function") return null;
        try { return root.computeDashboardHealth(st, `${year}-12-31`, `${year}-01-01`) || []; } catch (_) { return null; }
      }),
      // Ngày của đề xuất trích là ngày cuối kỳ lương khi đọc được kỳ, nếu không là ngày chi
      // (book-fixes.js) — cùng trục tháng mà khối "Chi lương chưa trích" đang dùng.
      accrualCounts: () => once("accrual", () => {
        if (typeof root.computePayrollAccrualSuggestions !== "function") return {};
        try { return countBy(root.computePayrollAccrualSuggestions(), r => r.date || r.paymentDate); } catch (_) { return {}; }
      }),
      candidateCounts: () => once("candidates", () => {
        if (typeof root.faCandidateLines !== "function") return {};
        try { return countBy(root.faCandidateLines(), l => l.date); } catch (_) { return {}; }
      })
    };
  }

  // Hạn nộp lấy từ buildTaxCalendar. Phần mềm không lưu "đã nộp hay chưa", nên ô chỉ
  // nói còn hạn hay đã qua hạn: chưa đến hạn là việc cần làm, qua hạn thì không theo dõi nữa.
  function deadlineCell(ctx, period, tax, naTitle) {
    const item = (ctx.calendar() || []).find(it => it && it.tax === tax && it.period === period.key);
    if (!item) return mk("na", "–", naTitle, period);
    const extended = ctx.settings().extension245 && item.extendedDue;
    const due = extended ? item.extendedDue : item.dueDate;
    const title = `${item.label} — hạn nộp ${dmy(due)}${extended ? " (gia hạn NĐ 245/2026)" : ""}. `
      + "Phần mềm chưa lưu trạng thái đã nộp, ô này chỉ cho biết còn hạn hay đã qua hạn.";
    return mk(due >= ctx.todayISO ? "todo" : "na", `Hạn ${ddmm(due)}`, title, period);
  }

  /* ------------------------------ Dòng theo tab ------------------------------ */

  const ROWS = {
    reports: [
      {
        key: "opening", label: "Số dư đầu kỳ", grain: "year", open: true,
        cell: (ctx, p) => {
          const health = ctx.health();
          if (!health) return mk("na", "–", "Chưa nạp phần kiểm tra sổ sách của Tổng quan.", p);
          const bad = health.find(i => i && i.key === "opening-unbalanced");
          if (bad) return mk("warn", "Lệch", `${bad.title}. ${bad.detail || ""}`.trim(), p);
          // Nợ = Có nhưng vẫn còn khoản trước ngày mở sổ cần ghi lại (banner Số dư đầu kỳ): không gọi là "Cân".
          const plug = typeof root.computeOpeningBalancePlug === "function" ? root.computeOpeningBalancePlug() : null;
          const lines = (plug && Array.isArray(plug.lines)) ? plug.lines.length : 0;
          return lines
            ? mk("warn", "Xem", `Nợ bằng Có, nhưng còn ${lines} khoản trước ngày mở sổ đề xuất ghi lại số dư đầu kỳ.`, p)
            : mk("done", "Cân", "Tổng dư Nợ đầu kỳ bằng tổng dư Có.", p);
        }
      },
      {
        key: "journal", label: "Sổ Nhật ký chung", grain: "month",
        cell: (ctx, p) => {
          const n = ctx.journalCount[p.key] || 0;
          if (!n) return mk("na", "–", `${p.label} không có chứng từ nào.`, p);
          const locked = typeof root.isLockedThrough === "function" && root.isLockedThrough(ctx.st, p.key);
          return locked
            ? mk("done", String(n), `${n} chứng từ, sổ đã khóa đến hết ${dmy(p.to)}.`, p, n)
            : mk("todo", String(n), `${n} chứng từ, chưa khóa sổ đến ${dmy(p.to)}.`, p, n);
        }
      },
      {
        key: "ledger", label: "Sổ Cái", grain: "year", open: true,
        cell: (ctx, p) => mk("na", "Cả năm", "Sổ Cái hiện lập cho cả năm, chưa lọc theo tháng hay quý.", p)
      },
      {
        key: "balance", label: "Bảng Cân đối phát sinh", grain: "year", open: true,
        cell: (ctx, p) => mk("na", "Cả năm", "Bảng Cân đối phát sinh hiện lập cho cả năm, chưa lọc theo tháng hay quý.", p)
      }
    ],

    tax: [
      {
        // Kết chuyển tính dồn đến ngày chứng từ (accounting-engine.js), nên một phiếu
        // kết chuyển quý hoặc năm bao trùm luôn các tháng trước nó trong cùng năm.
        key: "close", label: "Kết chuyển cuối kỳ", grain: "quarter", // kết chuyển cộng dồn; theo quý như TNDN tạm tính
        cell: (ctx, p) => {
          const covering = ctx.closeDates.find(d => d >= p.to);
          return covering
            ? mk("done", "Xong", `Đã kết chuyển đến ${dmy(covering)}, bao trùm ${p.label.toLowerCase()}.`, p)
            : mk("todo", "Cần làm", `Chưa có chứng từ kết chuyển nào từ ${dmy(p.to)} trở đi.`, p);
        }
      },
      {
        key: "vat", label: "Tờ khai 01/GTGT",
        grain: ctx => ctx.settings().vatPeriod === "month" ? "month" : "quarter",
        cell: (ctx, p) => deadlineCell(ctx, p, "GTGT", `Lịch thuế không có hạn khai GTGT cho ${p.label.toLowerCase()}.`)
      },
      {
        key: "cit", label: "TNDN tạm tính", grain: "quarter",
        cell: (ctx, p) => deadlineCell(ctx, p, "TNDN",
          "Không phải tạm nộp TNDN: doanh thu năm trước đã nhập ≤ ngưỡng miễn thuế (NĐ 141/2026).")
      },
      {
        key: "bctc", label: "Báo cáo tài chính năm", grain: "year",
        cell: (ctx, p) => deadlineCell(ctx, p, "BCTC", "Lịch thuế không có hạn nộp BCTC cho năm này.")
      }
    ],

    assets: [
      {
        key: "pending", label: "Chứng từ chờ vào sổ", grain: "month", open: true,
        cell: (ctx, p) => {
          const n = ctx.candidateCounts()[p.key] || 0;
          return n
            ? mk("todo", String(n), `${n} chứng từ ghi Nợ 211, 213 hoặc 242 chưa lập thành tài sản.`, p, n)
            : mk("na", "–", `${p.label} không có chứng từ mua tài sản chờ vào sổ.`, p);
        }
      },
      {
        key: "dep", label: "Khấu hao / phân bổ", grain: "month", open: true,
        cell: (ctx, p) => {
          const status = typeof root.depreciationStatus === "function" ? root.depreciationStatus(ctx.st, p.key) : "na";
          if (status === "done") return mk("done", "Xong", `Đã có phiếu khấu hao KH-${p.key}.`, p);
          if (status === "todo") return mk("todo", "Cần làm", `Có tài sản cần trích ${p.label.toLowerCase()} nhưng chưa lập phiếu.`, p);
          return mk("na", "–", `${p.label} không phát sinh khấu hao.`, p);
        }
      },
      {
        key: "prov", label: "Dự phòng nợ khó đòi", grain: "year", open: true,
        cell: (ctx, p) => {
          const posted = typeof root.provisionStatus === "function" && root.provisionStatus(ctx.st, ctx.year) === "done";
          if (posted) return mk("done", "Xong", `Đã có phiếu dự phòng năm ${ctx.year}.`, p);
          if (p.to > ctx.todayISO) return mk("na", "Cuối năm", `Dự phòng nợ phải thu khó đòi lập vào cuối năm ${ctx.year}.`, p);
          return mk("todo", "Cần làm", `Chưa lập dự phòng nợ phải thu khó đòi năm ${ctx.year}.`, p);
        }
      }
    ],

    payroll: [
      {
        key: "accrual", label: "Chi lương chưa trích", grain: "month", open: true,
        cell: (ctx, p) => {
          const n = ctx.accrualCounts()[p.key] || 0;
          if (n) return mk("todo", String(n), `${n} khoản lương, BHXH đã chi mà chưa có bút toán trích chi phí ghi vào ${p.label.toLowerCase()}.`, p, n);
          if (ctx.accrualPosted.has(p.key)) return mk("done", "Xong", `Lương, BHXH của ${p.label.toLowerCase()} đã được trích chi phí.`, p);
          return mk("na", "–", `${p.label} không có khoản lương, BHXH nào cần trích.`, p);
        }
      },
      {
        key: "sheet", label: "Bảng lương", grain: "month", open: true,
        cell: (ctx, p) => {
          const sheet = ((ctx.st && ctx.st.payrolls) || []).find(x => x && x.id === p.key);
          if (!sheet) return mk("na", "–", `Chưa có bảng lương ${p.label.toLowerCase()}.`, p);
          const lines = (sheet.lines || []).length;
          return mk("done", "Xong", `Đã có bảng lương ${p.label.toLowerCase()}: ${lines} nhân viên${sheet.locked ? ", đã chốt" : ""}.`, p, lines);
        }
      },
      {
        key: "pit", label: "Tờ khai 05/KK-TNCN",
        grain: ctx => ctx.settings().pitPeriod === "month" ? "month" : "quarter",
        cell: (ctx, p) => deadlineCell(ctx, p, "TNCN", `Lịch thuế không có hạn khai TNCN cho ${p.label.toLowerCase()}.`)
      },
      {
        key: "pitYear", label: "Quyết toán 05/QTT-TNCN", grain: "year",
        cell: (ctx, p) => deadlineCell(ctx, p, "TNCN", "Lịch thuế không có hạn quyết toán TNCN cho năm này.")
      }
    ]
  };

  const PERIOD_MATRIX_TABS = Object.keys(ROWS);

  function buildPeriodMatrix(tab, st, year, todayISO) {
    const specs = ROWS[tab] || [];
    const today = String(todayISO || "").slice(0, 10);
    const y = Number(year) || Number(today.slice(0, 4)) || new Date().getUTCFullYear();
    const ctx = buildContext(st || {}, y, today);
    const rows = specs.map(spec => {
      const grain = typeof spec.grain === "function" ? spec.grain(ctx) : spec.grain;
      const cells = periodsFor(grain, y).map(period => {
        if (!spec.open && period.to > today) {
          return mk("future", "", `${spec.label} · ${period.label}: kỳ chưa kết thúc.`, period);
        }
        try { return spec.cell(ctx, period); } catch (err) {
          return mk("na", "–", `Không đọc được dữ liệu cho ${period.label}: ${(err && err.message) || err}`, period);
        }
      });
      return { key: spec.key, label: spec.label, grain, cells };
    });
    return { tab, year: y, rows };
  }

  // Khoảng năm chọn được: từ năm có chứng từ sớm nhất đến năm có chứng từ muộn nhất,
  // luôn bao gồm năm hiện tại. Sổ trống thì chỉ có năm hiện tại.
  function periodMatrixYears(st, todayISO) {
    const current = Number(String(todayISO || "").slice(0, 4)) || new Date().getUTCFullYear();
    let min = current, max = current;
    ((st && st.vouchers) || []).forEach(v => {
      const y = Number(String((v && v.date) || "").slice(0, 4));
      if (!y) return;
      if (y < min) min = y;
      if (y > max) max = y;
    });
    return { min, max, current };
  }

  const api = { buildPeriodMatrix, periodMatrixYears, periodsFor, PERIOD_MATRIX_TABS };
  Object.keys(api).forEach(k => { root[k] = api[k]; });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
