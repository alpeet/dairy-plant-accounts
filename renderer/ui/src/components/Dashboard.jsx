import { useCallback, useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
    ShoppingCart, Package, Users, TrendingUp, Wallet, Landmark, Scale,
    Boxes, AlertTriangle, ArrowRight, RefreshCw, Search, X, Milk,
    ReceiptText, Banknote, CircleDollarSign, FlaskConical, Bell, CheckCircle2
} from 'lucide-react';
import KpiCard from './KpiCard';
import CountUp from './CountUp';
import RevenueChart from './RevenueChart';
import MilkTrendChart from './MilkTrendChart';
import ExpenseDonut from './ExpenseDonut';
import { money, num } from '../format';

async function call(fn, fallback) {
    try {
        const res = await fn();
        return res && res.success ? res.data : fallback;
    } catch (e) {
        return fallback;
    }
}

function dashboardToday() {
    try {
        if (typeof window.todayBS === 'function') return window.todayBS();
        if (typeof window.today === 'function') return window.today();
    } catch (e) { /* fall through */ }
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}

function useDashboardData() {
    const [state, setState] = useState({ loading: true, error: null, data: null });

    const load = useCallback(async () => {
        setState((prev) => ({ ...prev, loading: !prev.data, error: null }));
        try {
            const [dash, milk, today] = await Promise.all([
                window.api.getDashboard(),
                call(() => window.api.getMilkSummary({ date: dashboardToday() }), null),
                call(() => window.api.getTodaySummary(), null)
            ]);
            if (!dash || !dash.success) {
                throw new Error((dash && dash.error) || 'Dashboard data could not be loaded');
            }
            setState({ loading: false, error: null, data: { d: dash.data, milk, today } });
        } catch (err) {
            setState({ loading: false, error: err.message || String(err), data: null });
        }
    }, []);

    useEffect(() => { load(); }, [load]);
    return { ...state, reload: load };
}

function SectionLink({ onClick, children }) {
    return (
        <button type="button" className="panel-link" onClick={onClick}>
            {children} <ArrowRight size={13} />
        </button>
    );
}

function go(page) {
    if (typeof window.navigateTo === 'function') window.navigateTo(page);
}

function greetingForNow() {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
}

function Balances({ d, analytics }) {
    const cashBank = analytics.cash_bank || null;
    const rows = [
        { label: 'Cash in hand', value: cashBank ? cashBank.cash : null, icon: Wallet, page: 'cash' },
        { label: 'Bank balance', value: cashBank ? cashBank.bank : null, icon: Landmark, page: 'bank' },
        { label: 'Receivable', value: d.receivables ? d.receivables.total : 0, icon: Users, page: 'receivable-payable' },
        { label: 'Payable', value: d.payables ? d.payables.total : 0, icon: Scale, page: 'receivable-payable' }
    ];
    return (
        <section className="panel">
            <header className="panel-head">
                <div>
                    <h2 className="panel-title">Balances</h2>
                    <p className="panel-sub">Live position from the ledger</p>
                </div>
                <SectionLink onClick={() => go('receivable-payable')}>Details</SectionLink>
            </header>
            <ul className="bal-list">
                {rows.map((row) => {
                    const Icon = row.icon;
                    return (
                        <li key={row.label}>
                            <button type="button" className="bal-row" onClick={() => go(row.page)}>
                                <span className="bal-icon"><Icon size={16} strokeWidth={1.9} /></span>
                                <span className="bal-label">{row.label}</span>
                                <span className={`bal-value ${Number(row.value) < 0 ? 'is-neg' : ''}`}>
                                    {row.value === null ? '—' : money(row.value)}
                                </span>
                            </button>
                        </li>
                    );
                })}
            </ul>
            {analytics.cash_bank && (
                <div className="bal-foot">
                    Total liquid position <b>{money((analytics.cash_bank.cash || 0) + (analytics.cash_bank.bank || 0))}</b>
                </div>
            )}
        </section>
    );
}

function StockOverview({ stock, lowStock }) {
    const items = lowStock || [];
    return (
        <section className="panel">
            <header className="panel-head">
                <div>
                    <h2 className="panel-title">Stock overview</h2>
                    <p className="panel-sub">Closing balance replayed from movements</p>
                </div>
                <SectionLink onClick={() => go('stock')}>Stock</SectionLink>
            </header>
            <div className="stock-stats">
                <div className="stock-stat">
                    <span className="stock-ico"><Boxes size={16} /></span>
                    <div>
                        <span className="stock-label">Products</span>
                        <span className="stock-value">{num(stock.product_count)}</span>
                    </div>
                </div>
                <div className="stock-stat">
                    <span className="stock-ico"><CircleDollarSign size={16} /></span>
                    <div>
                        <span className="stock-label">Stock value</span>
                        <span className="stock-value">{money(stock.stock_value)}</span>
                    </div>
                </div>
            </div>
            {items.length > 0 ? (
                <div className="stock-alert">
                    <div className="stock-alert-head"><AlertTriangle size={14} /> {items.length} item(s) at or below reorder level</div>
                    <ul>
                        {items.slice(0, 4).map((item) => (
                            <li key={item.name}>
                                <span>{item.name}</span>
                                <span>{num(item.current_stock, 2)} {item.unit} <i>/ {num(item.reorder_level, 2)}</i></span>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : (
                <p className="stock-ok">All stock levels are above their reorder points.</p>
            )}
        </section>
    );
}

function RecentList({ title, rows, kind }) {
    const open = (row) => {
        if (kind === 'sale' && typeof window.viewSaleDetail === 'function') return window.viewSaleDetail(row.id);
        if (kind === 'purchase' && typeof window.viewPurchaseDetail === 'function') return window.viewPurchaseDetail(row.id);
    };
    return (
        <section className="panel">
            <header className="panel-head">
                <div>
                    <h2 className="panel-title">{title}</h2>
                    <p className="panel-sub">Latest recorded documents</p>
                </div>
                <SectionLink onClick={() => go(kind === 'sale' ? 'sales' : 'purchases')}>Open module</SectionLink>
            </header>
            {(!rows || rows.length === 0) ? (
                <p className="panel-empty">Nothing recorded yet.</p>
            ) : (
                <ul className="recent-list">
                    {rows.map((row) => (
                        <li key={`${kind}-${row.id}`}>
                            <button type="button" className="recent-row" onClick={() => open(row)}>
                                <span className="recent-main">
                                    <span className="recent-ref">{row.ref_no || `#${row.id}`}</span>
                                    <span className="recent-party">{row.party_name || '—'}</span>
                                </span>
                                <span className="recent-meta">
                                    <span className="recent-date">{row.date}</span>
                                    <span className={`chip chip-${row.status || 'unpaid'}`}>{row.status || '—'}</span>
                                </span>
                                <span className="recent-amount">{money(row.grand_total)}</span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

function QuickSearch() {
    const [query, setQuery] = useState('');
    const [result, setResult] = useState(null);
    const [busy, setBusy] = useState(false);
    const [open, setOpen] = useState(false);

    useEffect(() => {
        const q = query.trim();
        if (q.length < 2) { setResult(null); setBusy(false); return; }
        setBusy(true);
        const timer = setTimeout(async () => {
            try {
                const res = await window.api.globalSearch({ query: q });
                setResult(res && res.success ? res.data : null);
            } catch (e) {
                setResult(null);
            } finally {
                setBusy(false);
            }
        }, 320);
        return () => clearTimeout(timer);
    }, [query]);

    const rows = [];
    if (result && result.groups) {
        for (const group of result.groups) {
            for (const row of group.rows || []) {
                rows.push({ ...row, group: group.label, page: group.page, type: group.type });
                if (rows.length >= 7) break;
            }
            if (rows.length >= 7) break;
        }
    }

    const pick = (row) => {
        setOpen(false);
        if (row.type === 'sale' && typeof window.viewSaleDetail === 'function') return window.viewSaleDetail(row.id);
        if (row.type === 'purchase' && typeof window.viewPurchaseDetail === 'function') return window.viewPurchaseDetail(row.id);
        if ((row.type === 'party' || row.type === 'ledger') && typeof window.viewLedger === 'function') return window.viewLedger(row.id);
        if (row.page) go(row.page);
    };

    return (
        <div className={`quick-search ${open ? 'is-open' : ''}`}>
            <span className="qs-icon">{busy ? <RefreshCw size={15} className="spin" /> : <Search size={15} />}</span>
            <input
                type="text"
                value={query}
                placeholder="Search invoice, party, product…"
                aria-label="Global search"
                onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
                onFocus={() => setOpen(true)}
                onKeyDown={(e) => { if (e.key === 'Escape') { setQuery(''); setOpen(false); } }}
            />
            {query && (
                <button type="button" className="qs-clear" aria-label="Clear search" onClick={() => { setQuery(''); setOpen(false); }}>
                    <X size={14} />
                </button>
            )}
            {open && query.trim().length >= 2 && (
                <div className="qs-results">
                    {rows.length === 0 && !busy && <div className="qs-empty">No matches for “{query.trim()}”.</div>}
                    {rows.map((row) => (
                        <button type="button" key={`${row.type}-${row.id}`} className="qs-row" onClick={() => pick(row)}>
                            <span className="qs-row-main">
                                <b>{row.title || row.ref_no || `#${row.id}`}</b>
                                <small>{row.subtitle || row.group || ''}</small>
                            </span>
                            <span className="qs-row-amount">{row.amount != null ? money(row.amount) : ''}</span>
                        </button>
                    ))}
                    {result && result.total > rows.length && (
                        <div className="qs-more">+{result.total - rows.length} more — open the owning module</div>
                    )}
                </div>
            )}
        </div>
    );
}

function DeltaNote({ cur, prev }) {
    const c = Number(cur);
    const p = Number(prev);
    if (!Number.isFinite(c) || !Number.isFinite(p) || p === 0) return null;
    const d = ((c - p) / Math.abs(p)) * 100;
    return (
        <span className={`pulse-delta ${d > 0.05 ? 'up' : d < -0.05 ? 'down' : 'flat'}`}>
            {d > 0 ? '+' : d < 0 ? '−' : ''}{Math.abs(d).toFixed(1)}% vs yesterday
        </span>
    );
}

function DailyPulse({ d, milk, a, monthLabel }) {
    const reduce = useReducedMotion();
    const totals = a.totals || {};
    const cashBank = a.cash_bank || null;
    const ps = d.profitSnapshot || {};
    const today = (milk && milk.todayTotal) || {};
    const yesterday = (milk && milk.yesterdayTotal) || {};
    const qToday = (milk && milk.quality && milk.quality.today) || {};
    const qYesterday = (milk && milk.quality && milk.quality.yesterday) || {};
    const litersOf = (rows, key, value) => {
        const row = (rows || []).find((r) => String(r[key]).toLowerCase() === value);
        return row ? Number(row.liters) || 0 : 0;
    };
    const cow = litersOf(milk && milk.typeBreakdown, 'milk_type', 'cow');
    const buffalo = litersOf(milk && milk.typeBreakdown, 'milk_type', 'buffalo');
    const morning = litersOf(milk && milk.shiftBreakdown, 'shift', 'morning');
    const evening = litersOf(milk && milk.shiftBreakdown, 'shift', 'evening');

    const alerts = [...(d.alerts || [])];
    if (milk && Number(milk.pendingDue) > 0.005) {
        alerts.push({ key: 'milk_due', text: 'Milk payments pending', amount: milk.pendingDue, page: 'milk', tone: 'amber' });
    }

    const cash = cashBank ? Number(cashBank.cash) || 0 : null;
    const bank = cashBank ? Number(cashBank.bank) || 0 : null;
    const profitToday = Number(ps.net_profit) || 0;
    const todaySales = d.todaySales ? Number(d.todaySales.total) || 0 : 0;
    const todayPurchases = d.todayPurchases ? Number(d.todayPurchases.total) || 0 : 0;

    const fade = (i) => (reduce ? {} : {
        initial: { opacity: 0, y: 10 },
        animate: { opacity: 1, y: 0 },
        transition: { duration: 0.32, delay: i * 0.05, ease: 'easeOut' }
    });

    return (
        <div className="pulse-grid">
            <motion.button type="button" className="pulse-card tone-sky" onClick={() => go('milk')} {...fade(0)}>
                <span className="pulse-top">
                    <span className="pulse-title">Milk litres today</span>
                    <span className="kpi-icon"><Milk size={17} strokeWidth={1.9} /></span>
                </span>
                <CountUp className="pulse-figure" value={Number(today.total_liters) || 0} format={(v) => `${num(v, 1)} L`} />
                <span className="pulse-sub">Cow {num(cow, 1)} L · Buffalo {num(buffalo, 1)} L</span>
                <span className="pulse-sub">Morning {num(morning, 1)} L · Evening {num(evening, 1)} L</span>
                <DeltaNote cur={Number(today.total_liters) || 0} prev={yesterday.total_liters} />
            </motion.button>

            <motion.button type="button" className="pulse-card tone-amber" onClick={() => go('lab')} {...fade(1)}>
                <span className="pulse-top">
                    <span className="pulse-title">Milk quality today</span>
                    <span className="kpi-icon"><FlaskConical size={17} strokeWidth={1.9} /></span>
                </span>
                <span className="quality-row">
                    <span className="quality-item">
                        <span className="quality-label">FAT %</span>
                        <CountUp className="pulse-figure sm" value={qToday.avg_fat == null ? 0 : qToday.avg_fat}
                            format={(v) => (qToday.avg_fat == null ? '—' : `${num(v, 2)}%`)} />
                    </span>
                    <span className="quality-item">
                        <span className="quality-label">SNF %</span>
                        <CountUp className="pulse-figure sm" value={qToday.avg_snf == null ? 0 : qToday.avg_snf}
                            format={(v) => (qToday.avg_snf == null ? '—' : `${num(v, 2)}%`)} />
                    </span>
                </span>
                <span className="pulse-sub">Weighted by litres today</span>
                <span className="pulse-sub">
                    Yesterday FAT {qYesterday.avg_fat != null ? `${num(qYesterday.avg_fat, 2)}%` : '—'}
                    {' · '}SNF {qYesterday.avg_snf != null ? `${num(qYesterday.avg_snf, 2)}%` : '—'}
                </span>
            </motion.button>

            <motion.button type="button" className="pulse-card tone-indigo" onClick={() => go('sales')} {...fade(2)}>
                <span className="pulse-top">
                    <span className="pulse-title">Sales today</span>
                    <span className="kpi-icon"><ShoppingCart size={17} strokeWidth={1.9} /></span>
                </span>
                <CountUp className="pulse-figure" value={todaySales} format={money} />
                <span className="pulse-sub">This month {money(totals.sales || 0)}</span>
                <span className="pulse-sub">Invoices dated today</span>
            </motion.button>

            <motion.button type="button" className="pulse-card tone-emerald" onClick={() => go('purchases')} {...fade(3)}>
                <span className="pulse-top">
                    <span className="pulse-title">Purchases today</span>
                    <span className="kpi-icon"><Package size={17} strokeWidth={1.9} /></span>
                </span>
                <CountUp className="pulse-figure" value={todayPurchases} format={money} />
                <span className="pulse-sub">This month {money(totals.purchases || 0)}</span>
                <span className="pulse-sub">Purchase bills dated today</span>
            </motion.button>

            <motion.button type="button" className="pulse-card tone-emerald" onClick={() => go('cash')} {...fade(4)}>
                <span className="pulse-top">
                    <span className="pulse-title">Cash &amp; bank</span>
                    <span className="kpi-icon"><Wallet size={17} strokeWidth={1.9} /></span>
                </span>
                <span className="pulse-line">
                    <span>Cash in hand</span>
                    <b className={cash != null && cash < 0 ? 'is-neg' : ''}>{cash == null ? '—' : money(cash)}</b>
                </span>
                <span className="pulse-line">
                    <span>Bank balance</span>
                    <b className={bank != null && bank < 0 ? 'is-neg' : ''}>{bank == null ? '—' : money(bank)}</b>
                </span>
                <span className="pulse-sub">Total liquid {cashBank ? money((cash || 0) + (bank || 0)) : '—'}</span>
            </motion.button>

            <motion.button type="button" className={`pulse-card tone-${profitToday >= 0 ? 'emerald' : 'rose'}`} onClick={() => go('profit-loss')} {...fade(5)}>
                <span className="pulse-top">
                    <span className="pulse-title">Net profit today</span>
                    <span className="kpi-icon"><TrendingUp size={17} strokeWidth={1.9} /></span>
                </span>
                <CountUp className={`pulse-figure ${profitToday < 0 ? 'is-neg' : ''}`} value={profitToday} format={money} />
                <span className="pulse-sub">This month {money(totals.net_profit || 0)}</span>
                <span className="pulse-sub">{monthLabel} to date · same P&amp;L engine</span>
            </motion.button>

            <motion.div className="pulse-card tone-amber alerts-card" {...fade(6)}>
                <span className="pulse-top">
                    <span className="pulse-title">Alerts {alerts.length > 0 ? `(${alerts.length})` : ''}</span>
                    <span className="kpi-icon">{alerts.length > 0 ? <Bell size={17} strokeWidth={1.9} /> : <CheckCircle2 size={17} strokeWidth={1.9} />}</span>
                </span>
                {alerts.length === 0 ? (
                    <span className="pulse-ok"><CheckCircle2 size={14} /> No alerts today</span>
                ) : (
                    <ul className="alert-list">
                        {alerts.slice(0, 4).map((al) => (
                            <li key={al.key}>
                                <button type="button" className="alert-row" onClick={() => go(al.page)}>
                                    <AlertTriangle size={13} className={`alert-ico ${al.tone || 'amber'}`} />
                                    <span className="alert-text">{al.text}</span>
                                    {al.amount != null && <span className="alert-amt">{money(al.amount)}</span>}
                                </button>
                            </li>
                        ))}
                        {alerts.length > 4 && <li className="alert-more">+{alerts.length - 4} more</li>}
                    </ul>
                )}
            </motion.div>
        </div>
    );
}

export default function Dashboard() {
    const { loading, error, data, reload } = useDashboardData();
    const reduce = useReducedMotion();

    if (loading && !data) {
        return (
            <div className="dash-shell">
                <div className="dash-skeleton">
                    <div className="sk-row">{Array.from({ length: 4 }).map((_, i) => <div className="sk sk-kpi" key={i} />)}</div>
                    <div className="sk sk-chart" />
                </div>
            </div>
        );
    }

    if (error) {
        return (
            <div className="dash-shell">
                <div className="panel dash-error">
                    <h2 className="panel-title">Dashboard could not load</h2>
                    <p className="panel-sub">{error}</p>
                    <button type="button" className="btn btn-primary btn-sm" onClick={reload}>
                        <RefreshCw size={14} /> Retry
                    </button>
                </div>
            </div>
        );
    }

    const { d, milk, today } = data;
    const a = d.analytics || {};
    const totals = a.totals || {};
    const previous = (a.kpi && a.kpi.previous) || {};
    const rolling = (a.kpi && a.kpi.current) || {};
    const ps = d.profitSnapshot || {};
    const monthLabel = (a.month && a.month.label) || 'This month';
    const kpiLabel = 'Last 90 days';

    const kpis = [
        {
            key: 'sales',
            label: 'Total Sales',
            value: rolling.sales != null ? rolling.sales : (ps.revenue || 0),
            previous: previous.sales != null ? previous.sales : null,
            icon: ShoppingCart,
            tone: 'indigo',
            page: 'sales',
            note: kpiLabel,
            sub: `Today ${money(d.todaySales ? d.todaySales.total : 0)}`
        },
        {
            key: 'purchases',
            label: 'Total Purchases',
            value: rolling.purchases_bills != null ? rolling.purchases_bills : (d.todayPurchases ? d.todayPurchases.total : 0),
            previous: previous.purchases_bills != null ? previous.purchases_bills : null,
            icon: Package,
            tone: 'sky',
            page: 'purchases',
            note: kpiLabel,
            sub: `Today ${money(d.todayPurchases ? d.todayPurchases.total : 0)}`,
            goodWhenUp: false
        },
        {
            key: 'receivables',
            label: 'Total Receivables',
            value: d.receivables ? d.receivables.total : 0,
            previous: null,
            icon: Users,
            tone: 'amber',
            page: 'receivable-payable',
            note: 'Outstanding',
            sub: `Payable ${money(d.payables ? d.payables.total : 0)}`
        },
        {
            key: 'profit',
            label: 'Net Profit / Loss',
            value: rolling.net_profit != null ? rolling.net_profit : (ps.net_profit || 0),
            previous: previous.net_profit != null ? previous.net_profit : null,
            icon: TrendingUp,
            tone: (rolling.net_profit != null ? rolling.net_profit : ps.net_profit) >= 0 ? 'emerald' : 'rose',
            page: 'profit-loss',
            note: `${kpiLabel} · P&L`,
            sub: `OpEx ${money(ps.operating_expenses != null ? ps.operating_expenses : ps.total_expenses || 0)}`
        }
    ];

    const fade = reduce ? {} : { initial: { opacity: 0, y: 8 }, animate: { opacity: 1, y: 0 } };

    return (
        <div className="dash-shell">
            <div className="dash-toolbar dash-hero">
                <div className="dash-toolbar-text">
                    <span className="dash-eyebrow">{greetingForNow()} · {String(dashboardToday()).replace(/-/g, '/')}</span>
                    <span className="dash-hero-title">Financial overview</span>
                    <span className="dash-period">{kpiLabel} vs the previous 90 days · {monthLabel} expenses</span>
                </div>
                <div className="dash-toolbar-actions">
                    <QuickSearch />
                    <button type="button" className="btn btn-secondary btn-sm" onClick={reload} disabled={loading}>
                        <RefreshCw size={14} className={loading ? 'spin' : ''} /> Refresh
                    </button>
                </div>
            </div>

            <div className="kpi-row">
                {kpis.map((kpi, i) => <KpiCard key={kpi.key} kpi={kpi} index={i} />)}
            </div>

            <DailyPulse d={d} milk={milk} a={a} monthLabel={monthLabel} />

            <MilkTrendChart daily={a.daily} />

            <div className="dash-grid dash-grid-main">
                <RevenueChart daily={a.daily} />
                <Balances d={d} analytics={a} />
            </div>

            <div className="dash-grid dash-grid-3">
                <ExpenseDonut heads={a.expense_heads} monthLabel={monthLabel} />
                <StockOverview stock={d.stockSummary || { product_count: 0, stock_value: 0 }} lowStock={d.lowStock} />
                <TopParties d={d} />
            </div>

            <div className="dash-grid dash-grid-2">
                <RecentList title="Recent sales" rows={a.recent_sales} kind="sale" />
                <RecentList title="Recent purchases" rows={a.recent_purchases} kind="purchase" />
            </div>

            <motion.p className="dash-footnote" {...fade} transition={{ duration: reduce ? 0 : 0.4 }}>
                Figures come from the same operations modules that back Sales, Purchases, Cash &amp; Bank and the
                Profit &amp; Loss report — this screen only presents them.
            </motion.p>
        </div>
    );
}

function TopParties({ d }) {
    const topCustomer = d.topCustomer || { name: '—', total: 0 };
    const topSupplier = d.topSupplier || { name: '—', total: 0 };
    return (
        <section className="panel">
            <header className="panel-head">
                <div>
                    <h2 className="panel-title">Top performers</h2>
                    <p className="panel-sub">By lifetime invoice value</p>
                </div>
                <SectionLink onClick={() => go('parties')}>Parties</SectionLink>
            </header>
            <ul className="top-list">
                <li>
                    <span className="top-tag">Customer</span>
                    <span className="top-name">{topCustomer.name}</span>
                    <span className="top-value">{money(topCustomer.total)}</span>
                </li>
                <li>
                    <span className="top-tag alt">Supplier</span>
                    <span className="top-name">{topSupplier.name}</span>
                    <span className="top-value">{money(topSupplier.total)}</span>
                </li>
            </ul>
        </section>
    );
}
