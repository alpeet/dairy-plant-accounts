/**
 * Prarambha Account & Stock Management — Financial Reports Operations
 * ====================================================
 * Profit & Loss, Stock Statement, and other financial summary queries.
 * Used by both Electron (main.js) and Web (server.js).
 */

const accounting = require('./accounting');
const { todayBSDate } = require('../excel-import');
const round2 = accounting.round2;

/**
 * Profit & Loss Statement for a given date range (accrual basis).
 *
 * Income  = sales revenue for the period (+ Other Income rows in the
 *           Expenses register whose category is 'Income').
 *           Collection receipts are NOT income: they are cash movements
 *           against the same sales invoices — counting both double-counts.
 *
 * Expenses = COGS + operating costs.
 *
 *   COGS  = milk purchase cost (counted ONCE) + non-milk purchases.
 *           Milk Collection is the operational source of the milk bought from
 *           suppliers. When the Excel importer also left the milk lines inside
 *           a Purchase bill, that bill is linked from milk_collections
 *           (purchase_ref_id) and its milk portion is taken out of "purchases"
 *           so the same milk is never recognised twice. See
 *           accounting.getMilkCostSummary().
 *
 *   Operating = salary + other expenses + petty cash + vehicle + office
 *           expenses paid straight from the bank (recognised once — a bank row
 *           already represented in the Expenses register is not added again).
 *
 *           Cash payments to suppliers are NOT expenses: they settle purchase
 *           liabilities already counted when the purchase was booked.
 *
 * Gross profit  = sales − COGS
 * Net profit    = total income − total expenses
 *
 * @param {object} db - better-sqlite3 database instance
 * @param {object} opts - { from_date, to_date }
 * @returns {object} { income, expenses, gross_profit, net_profit, ... }
 */
function getProfitLoss(db, { from_date, to_date } = {}) {
    // Default = current BS fiscal year to date (BS year starts in Baisakh).
    // A UTC AD "today" fallback excluded every BS row and returned an empty P&L.
    const todayBS = todayBSDate();
    const from = from_date || `${String(todayBS).slice(0, 4)}-01-01`;
    const to = to_date || todayBS;

    // ── Income Sources ──

    // Total sales (all modes)    // Sales revenue at the SAME rounding the company ledger displays per row
    // (row-rounded 2 dp sums — audit decision: aggregates = Σ round2(row)).
    const saleRows = db.prepare(
        `SELECT grand_total FROM sales WHERE date >= ? AND date <= ?
           AND COALESCE(doc_status, 'issued') <> 'cancelled'`
    ).all(from, to);
    const totalSales = {
        total: round2(saleRows.reduce((s, r) => s + round2(r.grand_total), 0)),
        count: saleRows.length
    };

    // Cash receipts from payments — reference only (cash flow), NOT income:
    // these collect against the same sales invoices counted below.
    const totalReceipts = db.prepare(`
        SELECT COALESCE(SUM(amount), 0) as total, COUNT(*) as count
        FROM payments
        WHERE date >= ? AND date <= ? AND type = 'receipt'
          AND COALESCE(doc_status, 'issued') <> 'cancelled'
    `).get(from, to);

    // ── Expense Sources ──

    // Milk purchase cost, recognised ONCE, together with the non-milk purchases
    // that are left after the milk already represented by a Milk Collection is
    // taken out of the purchase register.
    const milkCosts = accounting.getMilkCostSummary(db, { from_date: from, to_date: to });
    const totalMilkCost = { total: milkCosts.milk_cost, count: milkCosts.milk_collection_count };
    const totalPurchases = {
        total: milkCosts.non_milk_purchases,
        count: milkCosts.purchases_count,
        gross_total: milkCosts.purchases_total,
        linked_milk_excluded: milkCosts.linked_to_purchase,
        unlinked_milk_lines: milkCosts.unlinked_milk_lines
    };

    // Operating expenses — each recognised once. Also picks up office expenses
    // paid straight from the bank that never reached the Expenses register,
    // skipping any bank row the register already carries (linked by reference,
    // or by date + amount when there is no reference).
    const opEx = accounting.getExpenseSummary(db, { from_date: from, to_date: to });

    // ── Rent: its own category, carved out of the buckets that contain it ──
    // A rent voucher already sits inside other_expenses / petty_cash / typed
    // expense payments. Its amount is taken OUT of that bucket here and shown
    // once under Rent, so a rupee is never in two categories and the total does
    // not move. Advance (prepaid) rent is an asset until the month it is used:
    // only the recognised months are expense, added once — the same amount the
    // monthly report charges. The payment row itself is head 'Advance' and is
    // never counted as rent.
    const rentSources = opEx.rent_sources || { other_expenses: 0, petty_cash: 0, typed_payments: 0 };
    const prepaidRent = round2(opEx.prepaid_rent_expense || 0);
    const totalRent = round2(rentSources.other_expenses + rentSources.petty_cash
        + rentSources.typed_payments + prepaidRent);

    const totalOtherExpenses = { total: round2(opEx.other_expenses - rentSources.other_expenses), count: 0 };
    const totalPettyCash = { total: round2(opEx.petty_cash - rentSources.petty_cash), count: 0 };
    const totalSalary = { total: opEx.salary, count: 0 };
    const totalVehicle = { total: opEx.vehicle_expenses, count: 0 };
    const totalBankExpenses = { total: 0, count: 0 };
    // Typed payments that ARE genuine expenses (actual_expense +
    // advance_adjustment). Advances/loans/repayments never appear here.
    const totalTypedExpenses = {
        total: round2((opEx.typed_payment_expenses || 0) - rentSources.typed_payments),
        count: opEx.typed_payment_expense_count || 0
    };

    // Cash payments made (to suppliers/farmers) — reference only (cash flow),
    // NOT P&L expense: purchases are already expensed at invoice value.
    const totalCashPayments = db.prepare(`
        SELECT COALESCE(SUM(amount), 0) as total, COUNT(*) as count
        FROM payments
        WHERE date >= ? AND date <= ? AND type = 'payment'
          AND COALESCE(doc_status, 'issued') <> 'cancelled'
    `).get(from, to);

    // Other income rows (category 'Income' in the Expenses register)
    const totalOtherIncome = { total: opEx.other_income, count: 0 };

    // Balance-sheet movements (advances, loans, repayments) — NEVER P&L.
    // Reported for cash-flow transparency only, exactly like supplier cash
    // payments above. Actual expenses typed at entry DO reach the expense
    // summary below; these lines can never reach income or expense totals.
    const bsMovements = db.prepare(`
        SELECT transaction_type, type,
               COALESCE(SUM(amount), 0) as total, COUNT(*) as count
        FROM payments
        WHERE date >= ? AND date <= ?
          AND COALESCE(doc_status, 'issued') <> 'cancelled'
          AND transaction_type IN ('advance', 'advance_returned', 'loan_given', 'loan_received', 'loan_repayment')
        GROUP BY transaction_type, type
    `).all(from, to);
    const bsTotal = (tt) => round2(bsMovements.filter(r => r.transaction_type === tt).reduce((s, r) => s + (Number(r.total) || 0), 0));
    const bsCount = (tt) => bsMovements.filter(r => r.transaction_type === tt).reduce((s, r) => s + (Number(r.count) || 0), 0);

    // ── Build income breakdown ──
    // Receipts are shown for reference (cash flow) but excluded from income —
    // they collect against the sales already counted above.
    const income = {
        total_sales: totalSales.total,
        total_receipts: totalReceipts.total,
        total_other_income: totalOtherIncome.total,
        total_income: round2(totalSales.total + totalOtherIncome.total)
    };

    // Build expense breakdown (cash payments to suppliers are cash flow,
    // not P&L expense — purchases are already counted at invoice value)
    const expenses = {
        // Milk purchase cost — Milk Collection is the source transaction, and the
        // milk portion of any linked purchase bill is excluded from `purchases`
        // below, so this amount is recognised exactly once.
        milk_collection: { total: totalMilkCost.total, count: totalMilkCost.count },
        purchases: { total: totalPurchases.total, count: totalPurchases.count },
        // Rent first: it is the largest recurring fixed cost, and a separate
        // line makes the monthly rent easy to read at a glance.
        rent: {
            total: totalRent,
            count: opEx.rent_count || 0,
            sources: {
                other_expenses: round2(rentSources.other_expenses),
                petty_cash: round2(rentSources.petty_cash),
                typed_payments: round2(rentSources.typed_payments),
                prepaid_recognised: prepaidRent
            }
        },
        other_expenses: { total: totalOtherExpenses.total, count: totalOtherExpenses.count },
        petty_cash: { total: totalPettyCash.total, count: totalPettyCash.count },
        salary: { total: totalSalary.total, count: totalSalary.count },
        vehicle_expenses: { total: totalVehicle.total, count: totalVehicle.count },
        bank_expenses: { total: totalBankExpenses.total, count: totalBankExpenses.count },
        cash_payments: { total: totalCashPayments.total, count: totalCashPayments.count },
        typed_payment_expenses: totalTypedExpenses,
        total_expenses: round2(totalMilkCost.total + totalPurchases.total +
                       totalRent +
                       totalOtherExpenses.total +
                       totalPettyCash.total + totalSalary.total + totalVehicle.total +
                       totalBankExpenses.total + totalTypedExpenses.total
    )
    };

    // Balance-sheet movements — reference only, outside every P&L total.
    const balance_sheet_movements = {
        advances_paid: { total: bsTotal('advance'), count: bsCount('advance') },
        advances_returned: { total: bsTotal('advance_returned'), count: bsCount('advance_returned') },
        loans_given: { total: bsTotal('loan_given'), count: bsCount('loan_given') },
        loans_received: { total: bsTotal('loan_received'), count: bsCount('loan_received') },
        loan_repayments: { total: bsTotal('loan_repayment'), count: bsCount('loan_repayment') }
    };

    const cogs = round2((expenses.milk_collection.total || 0) + (expenses.purchases.total || 0));
    // Lot-basis COGS (FIFO actual cost of sold finished goods + wastage) is
    // reported alongside the purchase-basis COGS once lot tracking has begun.
    // It never changes the legacy figures — both bases stay visible.
    let lotCogs = 0; let lotCogsAvailable = false;
    try {
        const costing = require('./production_costing');
        const cut = costing.getLotCutover(db);
        if (cut && cut <= to) {
            const soldCogs = db.prepare(
                "SELECT COALESCE(SUM(lc.total_cost), 0) c FROM lot_consumptions lc WHERE lc.reference_type = 'sale' AND lc.date BETWEEN ? AND ?"
            ).get(cut > from ? cut : from, to).c;
            const wastageCogs = db.prepare(
                'SELECT COALESCE(SUM(total_cost), 0) c FROM wastage_records WHERE date BETWEEN ? AND ?'
            ).get(cut > from ? cut : from, to).c;
            lotCogs = round2(soldCogs + wastageCogs);
            lotCogsAvailable = true;
        }
    } catch (e) { /* costing module not present */ }
    const operatingExpenses = round2(expenses.total_expenses - cogs);
    const grossProfit = round2(income.total_sales - cogs);
    const netProfit = round2(income.total_income - expenses.total_expenses);

    return {
        from_date: from,
        to_date: to,
        income,
        expenses,
        balance_sheet_movements,
        cogs,
        lot_cogs: lotCogs,
        lot_cogs_available: lotCogsAvailable,
        operating_expenses: operatingExpenses,
        gross_profit: grossProfit,
        gross_profit_lot_basis: lotCogsAvailable ? round2(income.total_sales - lotCogs) : null,
        net_profit: netProfit,
        sales_count: totalSales.count,
        milk_collection_count: totalMilkCost.count,
        // Transparency: the gross purchase register and what was excluded from it.
        milk_cost_basis: {
            milk_collections: milkCosts.milk_collections,
            linked_milk_in_purchases: milkCosts.linked_to_purchase,
            unlinked_milk_lines: milkCosts.unlinked_milk_lines,
            purchases_gross: milkCosts.purchases_total,
            milk_cost: milkCosts.milk_cost,
            non_milk_purchases: milkCosts.non_milk_purchases
        },
        bank_expenses: opEx.bank_expense_rows
    };
}

/**
 * Month-by-month comparative Profit & Loss for a BS date range.
 * Same accrual basis as getProfitLoss: sales revenue (+ 'Income' category
 * rows) vs COGS (purchases + milk collections) and operating costs.
 * Collection receipts are reported per month for cash-flow reference only.
 *
 * @param {object} db - better-sqlite3 database instance
 * @param {object} opts - { from_date, to_date } (BS dates; defaults to the
 *                        current BS year start → today)
 * @returns {object} { from_date, to_date, months: [...], totals: {...} }
 */
function getProfitLossByMonth(db, { from_date, to_date } = {}) {
    const todayBS = todayBSDate();
    const from = from_date || `${String(todayBS).slice(0, 4)}-01-01`;
    const to = to_date || todayBS;

    // Every transaction table grouped by BS month prefix (YYYY-MM). Stored dates
    // are zero-padded BS strings; substr gives the month key. strftime() is not
    // usable here (BS dates like 2083-03-32 are not valid AD dates).
    const groupSum = (table, dateCol, expr, extraWhere = '') => db.prepare(`
        SELECT substr(${dateCol}, 1, 7) as ym, COALESCE(SUM(${expr}), 0) as total, COUNT(*) as count
        FROM ${table}
        WHERE ${dateCol} >= ? AND ${dateCol} <= ? AND ${dateCol} IS NOT NULL AND ${dateCol} != '' ${extraWhere}
        GROUP BY ym
    `);

    const sales = groupSum('sales', 'date', 'grand_total').all(from, to);
    const milk = groupSum('milk_collections', 'date', 'amount').all(from, to);
    const purchases = groupSum('purchases', 'date', 'grand_total').all(from, to);
    // Milk already represented by a Milk Collection: excluded from purchases so
    // the milk purchase cost is recognised once (same rule as getProfitLoss).
    const linkedMilk = accounting.getLinkedMilkByMonth(db, { from_date: from, to_date: to });
    // Milk lines still sitting on purchase bills with no linked collection.
    const unlinkedMilkLines = db.prepare(`
        SELECT substr(p.date, 1, 7) as ym, pi.product_name, pi.amount
        FROM purchase_items pi JOIN purchases p ON p.id = pi.purchase_id
        WHERE p.date >= ? AND p.date <= ?
          AND NOT EXISTS (SELECT 1 FROM milk_collections mc WHERE mc.purchase_ref_id = p.id)
    `).all(from, to);
    // Advance-head petty rows are balance-sheet money-out, never P&L (req 25).
    const petty = groupSum('petty_cash', 'date', 'amount', "AND UPPER(TRIM(COALESCE(expense_head, ''))) != 'ADVANCE'").all(from, to);
    const salary = groupSum('salary_records', 'payment_date', 'net_salary').all(from, to);
    const vehicle = groupSum('vehicle_expenses', 'date', 'total_amount').all(from, to);
    const receipts = db.prepare(`
        SELECT substr(date, 1, 7) as ym, COALESCE(SUM(amount), 0) as total, COUNT(*) as count
        FROM payments WHERE date >= ? AND date <= ? AND type = 'receipt'
          AND COALESCE(doc_status, 'issued') <> 'cancelled'
        GROUP BY ym
    `).all(from, to);
    // 'Income' rows are revenue; the rest of other_expenses are operating costs
    const otherIncome = db.prepare(`
        SELECT substr(date, 1, 7) as ym, COALESCE(SUM(amount), 0) as total, COUNT(*) as count
        FROM other_expenses WHERE date >= ? AND date <= ? AND category = 'Income' GROUP BY ym
    `).all(from, to);
    const otherExpense = db.prepare(`
        SELECT substr(date, 1, 7) as ym, COALESCE(SUM(amount), 0) as total, COUNT(*) as count
        FROM other_expenses WHERE date >= ? AND date <= ? AND category != 'Income' GROUP BY ym
    `).all(from, to);
    // Rent per month — the same carve-out getProfitLoss() applies, so the
    // monthly table and the period P&L always show the same rent.
    const rentOther = db.prepare(`
        SELECT substr(date, 1, 7) as ym, COALESCE(SUM(amount), 0) as total, COUNT(*) as count
        FROM other_expenses WHERE date >= ? AND date <= ? AND category != 'Income'
          AND ${accounting.rentExpenseSql("COALESCE(expense_head, '') || ' ' || COALESCE(description, '')")}
        GROUP BY ym
    `).all(from, to);
    const rentPetty = db.prepare(`
        SELECT substr(date, 1, 7) as ym, COALESCE(SUM(amount), 0) as total, COUNT(*) as count
        FROM petty_cash WHERE date >= ? AND date <= ?
          AND UPPER(TRIM(COALESCE(expense_head, ''))) != 'ADVANCE'
          AND ${accounting.rentExpenseSql("COALESCE(expense_head, '') || ' ' || COALESCE(description, '') || ' ' || COALESCE(paid_to, '')")}
        GROUP BY ym
    `).all(from, to);

    // Office expenses paid straight from the bank that never reached the
    // Expenses register — added once, never on top of a register row.
    const registeredRefs = new Set(
        db.prepare(`SELECT reference_no FROM other_expenses WHERE date >= ? AND date <= ? AND COALESCE(reference_no,'') != ''`)
            .all(from, to).map(r => String(r.reference_no).trim())
    );
    const registeredAmounts = new Set(
        db.prepare(`SELECT date, amount FROM other_expenses WHERE date >= ? AND date <= ?`)
            .all(from, to).map(r => `${r.date}|${Math.round((Number(r.amount) + Number.EPSILON) * 100) / 100}`)
    );
    // Bank transactions are standalone and never contribute expense rows here.
    const bankExpenseRows = [];

    const byMonth = {};   // ym -> component map
    const ensure = (ym) => {
        if (!byMonth[ym]) byMonth[ym] = {
            sales: 0, sales_count: 0, other_income: 0, receipts: 0, receipts_count: 0,
            milk: 0, purchases_gross: 0, linked_milk: 0, unlinked_milk_lines: 0, purchases: 0,
            other_expense: 0, petty: 0, salary: 0, vehicle: 0, bank_expense: 0,
            rent_other: 0, rent_petty: 0, rent_prepaid: 0, rent: 0
        };
        return byMonth[ym];
    };
    // Milk purchase cost per month = collections + any unlinked raw-milk lines;
    // purchases per month = gross purchases − linked milk − unlinked milk lines.
    const settleMonth = (m) => {
        m.milk = r2(m.milk + m.unlinked_milk_lines);
        m.purchases = Math.max(0, r2(m.purchases_gross - m.linked_milk - m.unlinked_milk_lines));
        return m;
    };
    const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
    const absorb = (rows, key, countKey) => rows.forEach(r => {
        const m = ensure(r.ym);
        m[key] = r.total;
        if (countKey) m[countKey] = r.count;
    });
    absorb(sales, 'sales', 'sales_count');
    absorb(otherIncome, 'other_income');
    absorb(receipts, 'receipts', 'receipts_count');
    absorb(milk, 'milk');
    absorb(purchases, 'purchases_gross');
    absorb(linkedMilk, 'linked_milk');
    absorb(otherExpense, 'other_expense');
    absorb(petty, 'petty');
    absorb(rentOther, 'rent_other');
    absorb(rentPetty, 'rent_petty');
    absorb(salary, 'salary');
    absorb(vehicle, 'vehicle');
    for (const row of unlinkedMilkLines) {
        if (row.ym && accounting.detectMilkLine(row.product_name)) {
            ensure(row.ym).unlinked_milk_lines = r2(ensure(row.ym).unlinked_milk_lines + (Number(row.amount) || 0));
        }
    }
    for (const row of bankExpenseRows) {
        const ym = String(row.date || '').slice(0, 7);
        if (!ym) continue;
        ensure(ym).bank_expense = r2(ensure(ym).bank_expense + (Number(row.debit) || 0));
    }

    // Advance rent used up in each month — the figure the monthly report charges.
    // Walked month by month (not from the months that already have rows) because
    // a month can contain ONLY prepaid rent, with no register voucher at all.
    try {
        const prepaid = require('./prepaid_rent');
        if (prepaid.listRecords(db).some(r => String(r.category || '').toLowerCase() === 'rent')) {
            const { bsMonthRange, shiftBSMonth } = require('../bs-calendar');
            const lastYm = String(to).slice(0, 7);
            let ym = String(from).slice(0, 7);
            for (let guard = 0; ym <= lastYm && guard < 240; guard++) {
                const range = bsMonthRange(ym);
                if (range) {
                    const used = prepaid.getPrepaidSummary(db, {
                        from_date: range.from_date, to_date: range.to_date
                    }).rent_expense || 0;
                    if (used) ensure(ym).rent_prepaid = r2(used);
                }
                ym = shiftBSMonth(ym, 1);
            }
        }
    } catch (e) { /* prepaid module absent */ }

    const BS_MONTHS = ['Baisakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin',
        'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'];

    const round2 = (n) => Math.round(n * 100) / 100;
    const months = Object.keys(byMonth).sort().map(ym => {
        const m = byMonth[ym];
        settleMonth(m);
        const income = m.sales + m.other_income;
        const cogs = round2(m.milk + m.purchases);
        // Rent is taken out of the buckets that contain it and added back once
        // as its own category, so the month's total is unchanged and rent is
        // visible on its own line.
        const monthRent = round2(m.rent_other + m.rent_petty + m.rent_prepaid);
        const opex = round2((m.other_expense - m.rent_other) + (m.petty - m.rent_petty)
            + m.salary + m.vehicle + m.bank_expense + monthRent);
        m.rent = monthRent;
        const totalExpenses = round2(cogs + opex);
        const ymNum = parseInt(ym.slice(5, 7), 10);
        return {
            ym,
            label: `${ym} (${BS_MONTHS[ymNum - 1] || ''})`.trim(),
            sales: round2(m.sales),
            sales_count: m.sales_count,
            other_income: round2(m.other_income),
            total_income: round2(income),
            milk_collection: round2(m.milk),
            purchases: round2(m.purchases),
            bank_expenses: round2(m.bank_expense),
            cogs: round2(cogs),
            gross_profit: round2(income - cogs),
            rent: round2(monthRent),
            operating_expenses: round2(opex),
            total_expenses: round2(totalExpenses),
            net_profit: round2(income - totalExpenses),
            receipts: round2(m.receipts),
            receipts_count: m.receipts_count
        };
    });

    const sum = (key) => round2(months.reduce((s, m) => s + (m[key] || 0), 0));
    const sumCount = (key) => months.reduce((s, m) => s + (m[key] || 0), 0);
    const totals = {
        sales: sum('sales'), sales_count: sumCount('sales_count'),
        other_income: sum('other_income'),
        total_income: sum('total_income'),
        cogs: sum('cogs'),
        gross_profit: sum('gross_profit'),
        rent: sum('rent'),
        operating_expenses: sum('operating_expenses'),
        total_expenses: sum('total_expenses'),
        net_profit: sum('net_profit'),
        receipts: sum('receipts'), receipts_count: sumCount('receipts_count')
    };

    return { from_date: from, to_date: to, months, totals };
}

/**
 * Stock Statement — current stock valuation with quantities, rates, and values.
 *
 * @param {object} db - better-sqlite3 database instance
 * @param {object} opts - { category, search }
 * @returns {object} { items[], total_value, total_products }
 */
function getStockStatement(db, { category, search } = {}) {
    let query = `
        SELECT p.*,
            COALESCE((
                SELECT balance_after FROM stock_movements
                WHERE product_id = p.id ORDER BY id DESC LIMIT 1
            ), p.opening_stock) as current_stock,
            p.rate as current_rate,
            (COALESCE((
                SELECT balance_after FROM stock_movements
                WHERE product_id = p.id ORDER BY id DESC LIMIT 1
            ), p.opening_stock) * p.rate) as stock_value
        FROM products p WHERE 1=1
    `;
    const params = [];
    if (category) {
        query += " AND p.category = ?";
        params.push(category);
    }
    if (search) {
        query += " AND (p.name LIKE ? OR p.category LIKE ?)";
        params.push(`%${search}%`, `%${search}%`);
    }
    query += " ORDER BY p.name";

    const items = db.prepare(query).all(...params);

    // ── Lot-basis value (Phase 17) ────────────────────────────────────
    // FIFO actual cost of the open lots, shown ALONGSIDE the legacy
    // master-rate value — the same dual-basis pattern as lot_cogs in the P&L.
    // Source: the ONE authoritative inventory valuation, never a second sum.
    let lotLines = new Map();
    let lotAvailable = false;
    try {
        const valuation = require('./dairy_costing').getInventoryValuation(db);
        for (const l of valuation.lines) lotLines.set(l.product_id, l);
        lotAvailable = true;
    } catch (e) { /* costing module not present in this build */ }
    const enriched = items.map(i => {
        const lot = lotLines.get(i.id);
        const lotQty = lot ? (Number(lot.lot_quantity) || 0) : 0;
        const lotValue = lot ? (Number(lot.value) || 0) : 0;
        return Object.assign({}, i, {
            // Movement replay is the correct quantity basis (the last-row
            // balance_after above is kept for legacy compatibility only).
            quantity_replay: lot ? lot.quantity : i.current_stock,
            lot_quantity: lotAvailable ? lotQty : null,
            lot_value: lotAvailable ? lotValue : null,
            lot_unit_cost: lot && lotQty > 0 ? round2(lotValue / lotQty) : null,
            valuation_basis: lotAvailable && lotQty > 0 ? 'lot (FIFO actual cost)' : 'master rate (no lots)'
        });
    });

    const totalValue = enriched.reduce((sum, i) => sum + (i.stock_value || 0), 0);
    const totalLotValue = round2(enriched.reduce((sum, i) => sum + (Number(i.lot_value) || 0), 0));
    const totalProducts = enriched.length;
    const totalQuantity = enriched.reduce((sum, i) => sum + (i.current_stock || 0), 0);

    // Get categories for filter
    const categories = db.prepare(
        "SELECT DISTINCT category FROM products WHERE category != '' ORDER BY category"
    ).all().map(r => r.category);

    return {
        items: enriched,
        total_value: totalValue,
        total_products: totalProducts,
        total_quantity: totalQuantity,
        // Lot-basis totals (null-basis products simply contribute 0) and the
        // variance against the legacy value, so neither is silently trusted.
        lot_valuation_available: lotAvailable,
        total_lot_value: lotAvailable ? totalLotValue : null,
        lot_vs_master_diff: lotAvailable ? round2(totalLotValue - totalValue) : null,
        categories
    };
}

/**
 * Daybook — full transaction listing for a date range.
 *
 * Enhanced version that also carries the money movements that touch no party
 * account:
 *   · cash deposits / bank-account deposits  → Bank DR · Cash CR  (a transfer,
 *     never income, a sale or a customer payment)
 *   · office expenses paid straight from the bank → Office Expense DR · Bank CR
 *
 * Customer receipts and supplier payments carried by bank rows are deliberately
 * left out: they are already in the Daybook through the party documents, and
 * adding them again would count the same money twice.
 */
function getEnhancedDaybook(db, { from_date, to_date } = {}) {
    const from = from_date || todayBSDate();
    const to = to_date || from;

    // Get base daybook from existing reports module
    const baseDaybook = require('./reports').getDaybook(db, { from_date: from, to_date: to });

    // Add cash deposits
    const cashDeposits = db.prepare(`
        SELECT cd.*, 'cash_deposit' as type, cd.deposit_no as ref_no
        FROM cash_deposits cd
        WHERE cd.date >= ? AND cd.date <= ? ORDER BY cd.date, cd.id
    `).all(from, to);

    const depositRefs = new Set();
    // Add cash deposit entries — a Cash → Bank transfer (Bank DR · Cash CR)
    cashDeposits.forEach(cd => {
        if (cd.deposit_no) depositRefs.add(String(cd.deposit_no).trim());
        if (cd.reference_no) depositRefs.add(String(cd.reference_no).trim());
        const m = accounting.classifyTransaction({ type: 'cash_deposit' });
        baseDaybook.entries.push({
            date: cd.date,
            ref_no: cd.deposit_no,
            transaction_type: 'Cash Deposit',
            account: cd.bank_name,
            particulars: `Bank Deposit: ${cd.bank_name}${cd.reference_no ? ' (Ref: ' + cd.reference_no + ')' : ''}`,
            debit: 0,
            credit: cd.amount,
            type: 'cash_deposit',
            id: cd.id,
            status: 'completed',
            kind: m.kind,
            debit_account: m.debit_account,
            credit_account: m.credit_account,
            is_transfer: true
        });
    });

    // Bank statement rows that are internal transfers (cash/own-account deposits)
    // or office expenses paid from the bank. Rows matching a cash_deposits record
    // are skipped so the same deposit is not listed twice.
    const bankRows = []; // Standalone bank register is excluded from this report.

    bankRows.forEach(r => {
        const isTransfer = r.is_transfer;
        const m = accounting.classifyTransaction({
            type: 'bank',
            accounting_class: r.accounting_class,
            direction: (Number(r.debit) || 0) > 0 ? 'out' : 'in'
        });
        const amount = isTransfer ? (Number(r.credit) || 0) || (Number(r.debit) || 0) : (Number(r.debit) || 0);
        baseDaybook.entries.push({
            date: r.date,
            ref_no: r.reference_no || `BNK-${r.id}`,
            transaction_type: isTransfer ? 'Cash → Bank Transfer' : 'Expense (Bank)',
            account: r.counterparty_name || r.bank_account || '',
            particulars: r.description || r.counterparty_name || '',
            // Transfer: money leaves cash (credit side). Expense: expense is a debit.
            debit: isTransfer ? 0 : amount,
            credit: isTransfer ? amount : 0,
            type: isTransfer ? 'cash_transfer' : 'bank_expense',
            id: r.id,
            status: 'completed',
            kind: m.kind,
            debit_account: m.debit_account,
            credit_account: m.credit_account,
            is_transfer: isTransfer,
            is_expense: !isTransfer
        });
    });

    // Re-sort and recalculate
    baseDaybook.entries.sort((a, b) => a.date.localeCompare(b.date) || String(a.type).localeCompare(String(b.type)));

    const totalDebit = baseDaybook.entries.reduce((s, e) => s + e.debit, 0);
    const totalCredit = baseDaybook.entries.reduce((s, e) => s + e.credit, 0);

    return {
        ...baseDaybook,
        totalDebit,
        totalCredit,
        net: totalDebit - totalCredit,
        count: baseDaybook.entries.length,
        cashDeposits: cashDeposits.length,
        bankTransfers: bankRows.filter(r => r.is_transfer).length,
        bankExpenses: bankRows.filter(r => r.is_expense).length,
        milk: baseDaybook.milk
    };
}

/**
 * Profit & Loss — drill-down for one income or expense head.
 * =========================================================
 * The P&L screen shows heads (Sales, Other Income, Rent, Salary, Other
 * Expenses, Petty Cash, Vehicle, Milk Collection, Purchases). This returns the
 * documents behind ONE head for the same period, so the operator can expand a
 * line instead of guessing what is inside it.
 *
 * Sources:
 *   · expenses come from `getExpenseRows()` — the very rows the Expense
 *     Analysis and the P&L classification already use, so a category can never
 *     mean two different things on two screens;
 *   · Sales and Other Income come from their own registers;
 *   · recognised advance rent is added as its own row (it is a month-by-month
 *     recognition, not a payment, and must appear as such in Rent's detail).
 *
 * `total` is the head's figure on the P&L and `rows_total` is what the detail
 * adds to. They differ only where the P&L carries an adjustment with no
 * document of its own (e.g. an office expense that exists solely as a bank
 * row); the difference is reported, never hidden, so the two always reconcile.
 *
 * @param {object} db
 * @param {object} opts - { head, from_date, to_date }
 * @returns {object} { head, label, kind, from_date, to_date, total, rows,
 *                     rows_total, difference, notes }
 */
const PL_HEADS = {
    sales: { kind: 'income', label: 'Sales', key: d => d && d.income.total_sales },
    other_income: { kind: 'income', label: 'Other Income', key: d => d && d.income.total_other_income },
    milk_collection: { kind: 'expense', label: 'Milk Collection', key: d => d && d.expenses.milk_collection.total },
    purchases: { kind: 'expense', label: 'Purchases (non-milk)', key: d => d && d.expenses.purchases.total },
    rent: { kind: 'expense', label: 'Rent', key: d => d && d.expenses.rent.total },
    salary: { kind: 'expense', label: 'Salary', key: d => d && d.expenses.salary.total },
    other_expenses: { kind: 'expense', label: 'Other Expenses', key: d => d && d.expenses.other_expenses.total },
    petty_cash: { kind: 'expense', label: 'Petty Cash', key: d => d && d.expenses.petty_cash.total },
    vehicle_expenses: { kind: 'expense', label: 'Vehicle Expenses', key: d => d && d.expenses.vehicle_expenses.total }
};

function getProfitLossHeadDetail(db, { head, from_date, to_date } = {}) {
    const spec = PL_HEADS[head];
    if (!spec) throw new Error('Unknown Profit & Loss head: ' + head);

    const pnl = getProfitLoss(db, { from_date, to_date });
    const from = pnl.from_date;
    const to = pnl.to_date;
    const total = round2(spec.key(pnl) || 0);
    const rows = [];
    const notes = [];

    if (head === 'sales') {
        const dateExpr = require('./accounting_dates').acctDateExpr(db, 'sales', 's');
        for (const r of db.prepare(`
            SELECT s.id, s.invoice_no, ${dateExpr} AS date, s.grand_total, s.paid_amount,
                   s.payment_mode, s.status, p.name AS party_name
              FROM sales s LEFT JOIN parties p ON p.id = s.party_id
             WHERE ${dateExpr} >= ? AND ${dateExpr} <= ?
             ORDER BY s.date, s.id`).all(from, to)) {
            rows.push({
                date: r.date, reference: r.invoice_no, party: r.party_name || '',
                description: `${r.payment_mode || ''} · ${r.status || ''}`.trim(),
                amount: round2(r.grand_total),
                paid: round2(r.paid_amount),
                source: 'sales', id: r.id
            });
        }
    } else if (head === 'other_income') {
        const incomeSql = `UPPER(TRIM(COALESCE(category, ''))) IN ('INCOME', 'OTHER INCOME', 'RENT RECEIVED', 'RENT INCOME', 'INTEREST RECEIVED')`;
        const dateExpr = require('./accounting_dates').acctDateExpr(db, 'other_expenses', 'oe');
        for (const r of db.prepare(`
            SELECT oe.id, ${dateExpr} AS date, oe.category, oe.expense_head, oe.description,
                   oe.amount, oe.paid_to
              FROM other_expenses oe
             WHERE ${dateExpr} >= ? AND ${dateExpr} <= ? AND (${incomeSql})
             ORDER BY oe.date, oe.id`).all(from, to)) {
            rows.push({
                date: r.date, reference: r.expense_head || r.category || '',
                party: r.paid_to || '', description: r.description || r.category || '',
                amount: round2(r.amount), source: 'other_expenses', id: r.id
            });
        }
    } else if (head === 'petty_cash') {
        // Built from the register itself, so every exclusion the P&L applies
        // (advance rows, supplier settlements and payroll copies already counted
        // in another module) is applied row for row — the expanded list then
        // adds up exactly to the printed line.
        const management = require('./management_reports');
        // No table alias: PETTY_DUPLICATE_SQL is written against `petty_cash`.
        const sql = `SELECT id, date, expense_head, description, amount,
                            paid_to, payment_mode, voucher_no
                       FROM petty_cash
                      WHERE date >= ? AND date <= ?
                        AND UPPER(TRIM(COALESCE(expense_head, ''))) != 'ADVANCE'
                        AND NOT ${accounting.PETTY_DUPLICATE_SQL}`;
        for (const r of db.prepare(sql).all(from, to)) {
            const category = management.normalizeExpenseCategory(r);
            if (category === 'Rent') continue;   // rent has its own head
            rows.push({
                date: r.date, reference: r.voucher_no || '',
                party: r.paid_to || '',
                description: r.description || r.expense_head || '',
                category, method: r.payment_mode || '',
                amount: round2(r.amount), source: 'petty_cash', id: r.id
            });
        }
    } else {
        const management = require('./management_reports');
        const allRows = management.getExpenseRows(db, from, to);

        // Split COGS by the register the row came from, not by its expense
        // category: the P&L's milk bucket is "collections + unlinked milk
        // lines" and its purchase bucket is "bills less their milk portion",
        // and only the source tells those apart. A category guess would put a
        // milk-named purchase bill on the wrong line.
        const filters = {
            milk_collection: r => r.kind === 'cogs' && (r.source === 'milk_collections' || r.source === 'purchase_items'),
            purchases: r => r.kind === 'cogs' && r.source === 'purchases',
            rent: r => r.category === 'Rent',
            salary: r => r.source === 'salary_records',
            other_expenses: r => r.source === 'other_expenses' && r.category !== 'Rent',
            vehicle_expenses: r => r.source === 'vehicle_expenses'
        };
        const match = filters[head] || (() => false);
        for (const r of allRows.filter(match)) {
            rows.push({
                date: r.date, reference: '', party: r.party || '',
                description: r.particular || r.category || '',
                category: r.category, method: r.method || '',
                amount: round2(r.amount), source: r.source, id: r.id
            });
        }

        // Recognised advance rent is an expense of the month it covers, not of
        // the day it was paid, so it is listed as its own recognised row.
        if (head === 'rent') {
            try {
                const prepaid = require('./prepaid_rent');
                for (const rec of prepaid.listRecords(db)) {
                    const recognised = prepaid.recognizeRecord(rec, from, to);
                    const amount = round2(recognised.period_expense || 0);
                    if (!(amount > 0.005)) continue;
                    rows.push({
                        date: rec.start_month || rec.payment_date,
                        reference: 'PREPAID',
                        party: rec.party_name || '',
                        description: `Advance rent recognised — ${rec.name}`,
                        category: 'Rent', method: 'prepaid',
                        amount, source: 'prepaid_expenses', id: rec.id
                    });
                }
            } catch (e) { /* prepaid module absent */ }
        }
    }

    rows.sort((a, b) => String(a.date).localeCompare(String(b.date)) || b.amount - a.amount);
    const rowsTotal = round2(rows.reduce((s, r) => s + r.amount, 0));

    // Anything the head carries that the detail cannot document is stated, not
    // absorbed into a row: a difference here is a real question for the books.
    const difference = round2(total - rowsTotal);
    if (Math.abs(difference) > 0.005) {
        // A positive difference is money in the head with no listed document; a
        // negative one is a listed row the head deliberately excludes (a
        // duplicate voucher already counted elsewhere). Both are stated, so the
        // expanded total always reconciles with the printed line.
        notes.push({
            label: difference > 0
                ? (head === 'rent'
                    ? 'Rent recognised elsewhere in the registers (no single voucher)'
                    : 'Included in this head without a separate document')
                : 'Listed rows already counted elsewhere (duplicate voucher) — excluded from this head',
            amount: difference
        });
    }

    return {
        head,
        label: spec.label,
        kind: spec.kind,
        from_date: from,
        to_date: to,
        total,
        rows,
        count: rows.length,
        rows_total: rowsTotal,
        difference,
        notes
    };
}

module.exports = {
    getProfitLoss,
    getProfitLossByMonth,
    getStockStatement,
    getEnhancedDaybook,
    getProfitLossHeadDetail,
    PL_HEADS
};
