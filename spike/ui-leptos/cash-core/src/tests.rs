use super::*;

fn entry(debit: &str, credit: &str, amount: f64) -> Entry {
    Entry { debit: debit.into(), credit: credit.into(), amount }
}

fn voucher(id: &str, kind: &str, date: &str, partner: &str, desc: &str, amount: f64, entries: Vec<Entry>) -> Voucher {
    Voucher {
        id: id.into(),
        date: date.into(),
        kind: kind.into(),
        partner_name: partner.into(),
        description: desc.into(),
        amount: Some(amount),
        entries,
        ..Default::default()
    }
}

fn sample() -> Vec<Voucher> {
    vec![
        voucher("PT10", "receipt", "2026-01-05", "Anh Tâm", "Thu tiền hàng", 1_000_000.0, vec![entry("111", "131", 1_000_000.0)]),
        voucher("PT9", "receipt", "2026-01-05", "Chị Đào", "Thu nợ", 250_000.0, vec![entry("112", "131", 250_000.0)]),
        voucher("PC2", "payment", "2026-02-01", "Công ty Rạng Đông", "Chi tiền NCC", 5_500_000.0, vec![entry("331", "111", 5_500_000.0)]),
        voucher("CT1", "general_journal", "2026-02-02", "", "Chuyển quỹ", 300_000.0, vec![entry("112", "111", 300_000.0)]),
        voucher("BH1", "sales", "2026-02-03", "Khách lẻ", "Bán hàng thu tiền mặt", 800_000.0, vec![entry("111", "511", 800_000.0), entry("131", "511", 1.0)]),
        voucher("BH2", "sales", "2026-02-03", "Khách lẻ", "Bán chịu", 900_000.0, vec![entry("131", "511", 900_000.0)]),
        voucher("BG1", "sales_quotation", "2026-02-04", "Khách", "Báo giá", 10.0, vec![entry("111", "511", 10.0)]),
        // no entries: direction by type
        voucher("PT11", "receipt", "2026-03-01", "Anh Tâm", "Phiếu thu không bút toán", 77.0, vec![]),
    ]
}

#[test]
fn funds_follow_entries_not_payment_method() {
    let mut v = voucher("PC1", "payment", "2026-01-01", "", "", 1.0, vec![entry("331", "112", 1.0)]);
    v.payment_method = "331".into();
    assert_eq!(cash_funds_of(&v), Funds { f111: false, f112: true });
    assert_eq!(cash_fund_label(&v), "Ngân hàng (112)");
    // no entry touches a fund: fall back to paymentMethod
    let mut w = voucher("PC2", "payment", "2026-01-01", "", "", 1.0, vec![]);
    w.payment_method = "111".into();
    assert_eq!(cash_funds_of(&w), Funds { f111: true, f112: false });
}

#[test]
fn direction_skips_transfers_unless_a_fund_is_chosen() {
    let transfer = voucher("CT1", "general_journal", "2026-01-01", "", "", 300.0, vec![entry("112", "111", 300.0)]);
    assert_eq!(cash_direction(&transfer, None), Direction::default());
    assert_eq!(cash_direction(&transfer, Some(Fund::F112)), Direction { receipts: 300.0, payments: 0.0 });
    assert_eq!(cash_direction(&transfer, Some(Fund::F111)), Direction { receipts: 0.0, payments: 300.0 });
}

#[test]
fn direction_without_entries_uses_type() {
    let v = voucher("PT11", "receipt", "2026-03-01", "", "", 77.0, vec![]);
    assert_eq!(cash_direction(&v, None), Direction { receipts: 77.0, payments: 0.0 });
    let e = voucher("E1", "escrow_refund_receive", "2026-03-01", "", "", 5.0, vec![]);
    assert_eq!(cash_direction(&e, None), Direction { receipts: 0.0, payments: 5.0 });
    let s = voucher("S1", "sales", "2026-03-01", "", "", 5.0, vec![]);
    assert_eq!(cash_direction(&s, None), Direction::default());
    // v.amount ?? v.totalAmount ?? 0
    let mut t = voucher("PT12", "receipt", "2026-03-01", "", "", 0.0, vec![]);
    t.amount = None;
    t.total_amount = Some(9.0);
    assert_eq!(cash_direction(&t, None).receipts, 9.0);
}

#[test]
fn only_vouchers_that_touch_a_fund_are_cash_unless_native() {
    let v = sample();
    let cash: Vec<&str> = v.iter().filter(|x| is_cash_voucher(x)).map(|x| x.id.as_str()).collect();
    assert_eq!(cash, ["PT10", "PT9", "PC2", "CT1", "BH1", "PT11"]);
}

#[test]
fn search_ignores_case_and_accents_and_supports_operators() {
    let t = "PT10\tAnh Tâm\tThu tiền hàng";
    assert!(match_advanced_query(t, "tam", None));
    assert!(match_advanced_query(t, "TÂM", None));
    assert!(match_advanced_query(t, "thu tien", None)); // phrase in order
    assert!(!match_advanced_query(t, "hang thu", None)); // not in order
    assert!(match_advanced_query(t, "xyz|tam", None)); // OR
    assert!(match_advanced_query(t, "xyz, pt10", None));
    assert!(!match_advanced_query(t, "tam -hang", None)); // negation
    assert!(match_advanced_query(t, "tam -xyz", None));
    assert!(match_advanced_query("Đào\tx", "dao", None)); // đ -> d
    assert!(match_advanced_query(t, "", None));
    assert!(match_advanced_query(t, "   ", None));
}

#[test]
fn numeric_operators_and_ranges_use_the_amount() {
    let t = "PT10\tA\tB";
    assert!(match_advanced_query(t, ">100k", Some(150_000.0)));
    assert!(!match_advanced_query(t, ">100k", Some(50_000.0)));
    assert!(match_advanced_query(t, ">=1m", Some(1_000_000.0)));
    assert!(match_advanced_query(t, "<5M", Some(4_999_999.0)));
    assert!(match_advanced_query(t, "= 500", Some(500.0)));
    assert!(match_advanced_query(t, "==500", Some(500.0)));
    assert!(match_advanced_query(t, "100k-500k", Some(200_000.0)));
    assert!(!match_advanced_query(t, "100k-500k", Some(600_000.0)));
    // no numeric value: operators are plain text and match nothing here
    assert!(!match_advanced_query(t, ">100k", None));
}

#[test]
fn natural_compare_orders_digit_runs_as_numbers() {
    assert_eq!(natural_compare("PT9", "PT10"), Ordering::Less);
    assert_eq!(natural_compare("PT10", "PT9"), Ordering::Greater);
    assert_eq!(natural_compare("pt10", "PT10"), Ordering::Equal);
    assert_eq!(natural_compare("PT010", "PT10"), Ordering::Equal);
    assert_eq!(natural_compare("BH1", "PT1"), Ordering::Less);
    assert_eq!(natural_compare("PT", "PT1"), Ordering::Less);
}

#[test]
fn filter_sorts_by_date_desc_then_id_desc() {
    let idx = CashIndex::new(sample());
    let ids = idx.filter(&Filter::default());
    let order: Vec<&str> = ids.iter().map(|&i| idx.vouchers[i as usize].id.as_str()).collect();
    assert_eq!(order, ["PT11", "BH1", "CT1", "PC2", "PT10", "PT9"]);
}

#[test]
fn type_fund_and_date_filters() {
    let idx = CashIndex::new(sample());
    let ids = |f: &Filter| -> Vec<String> { idx.filter(f).iter().map(|&i| idx.vouchers[i as usize].id.clone()).collect() };

    let receipts = Filter { kind: TypeFilter::Receipt, ..Default::default() };
    assert_eq!(ids(&receipts), ["PT11", "BH1", "PT10", "PT9"]);

    let payments = Filter { kind: TypeFilter::Payment, ..Default::default() };
    assert_eq!(ids(&payments), ["PC2"]);

    let bank = Filter { fund: Some(Fund::F112), ..Default::default() };
    assert_eq!(ids(&bank), ["CT1", "PT9"]);

    // chosen fund counts the transfer's leg: Nợ 112 is a receipt for 112
    let bank_receipts = Filter { kind: TypeFilter::Receipt, fund: Some(Fund::F112), ..Default::default() };
    assert_eq!(ids(&bank_receipts), ["CT1", "PT9"]);

    let journal = Filter { kind: TypeFilter::GeneralJournal, ..Default::default() };
    assert_eq!(ids(&journal), ["CT1"]);

    let dates = Filter { from: "2026-02-01".into(), to: "2026-02-02".into(), ..Default::default() };
    assert_eq!(ids(&dates), ["CT1", "PC2"]);
}

#[test]
fn cached_filter_equals_straight_port() {
    let v = sample();
    let idx = CashIndex::new(v.clone());
    let queries = ["", "tam", "THU TIEN", "dao", ">500k", "100k-1m", "pt10|pc2", "tam -hang", "-nothing", "đào", "  "];
    for q in queries {
        for kind in [TypeFilter::All, TypeFilter::Receipt, TypeFilter::Payment, TypeFilter::GeneralJournal] {
            for fund in [None, Some(Fund::F111), Some(Fund::F112)] {
                let f = Filter { query: q.into(), kind, fund, ..Default::default() };
                assert_eq!(idx.filter(&f), filter_uncached(&v, &f), "query {q:?} kind {kind:?} fund {fund:?}");
            }
        }
    }
}

#[test]
fn totals_follow_the_chosen_fund() {
    let idx = CashIndex::new(sample());
    let all = idx.filter(&Filter::default());
    let t = idx.totals(&all, None);
    // receipts: PT10 1.0m + PT9 250k + BH1 (111 debit 800k) + PT11 77; transfer CT1 skipped
    assert_eq!(t.receipts, 1_000_000.0 + 250_000.0 + 800_000.0 + 77.0);
    assert_eq!(t.payments, 5_500_000.0);
}

#[test]
fn money_and_dates_format_like_the_js_screen() {
    assert_eq!(format_vnd(21_113_261.0), "21.113.261\u{a0}₫");
    assert_eq!(format_vnd(-2_695_733_636.0), "-2.695.733.636\u{a0}₫");
    assert_eq!(format_vnd(0.0), "0\u{a0}₫");
    assert_eq!(format_vnd(999.0), "999\u{a0}₫");
    assert_eq!(format_vnd(1000.0), "1.000\u{a0}₫");
    assert_eq!(format_vnd(f64::NAN), "0\u{a0}₫");
    assert_eq!(display_date("2026-12-02"), "02/12/2026");
}

#[test]
fn paging_matches_render_cash_table() {
    assert_eq!(page_bounds(3595, 50, 1), Page { page: 1, total_pages: 72, start: 0, end: 50 });
    assert_eq!(page_bounds(3595, 50, 72), Page { page: 72, total_pages: 72, start: 3550, end: 3595 });
    assert_eq!(page_bounds(3595, 50, 999).page, 72);
    assert_eq!(page_bounds(0, 50, 1), Page { page: 1, total_pages: 1, start: 0, end: 0 });
}

#[test]
fn balance_uses_exact_code_and_opening_side() {
    let v = sample();
    let b = account_balance(v.iter(), Opening { balance: 150.0, credit: false }, "111");
    // opening 150 + debits (PT10 1.0m, BH1 800k, BG1 10) - credits (PC2 5.5m, CT1 300k)
    assert_eq!(b, 150.0 + 1_000_000.0 + 800_000.0 + 10.0 - 5_500_000.0 - 300_000.0);
}
